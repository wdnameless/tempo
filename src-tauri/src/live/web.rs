//! Real-time internet search and URL fetching for Gemini Live fact-checking.
//!
//! Reliability pipeline:
//! - 60-second in-memory query cache to prevent redundant rate-limit burns.
//! - Primary search via Gemini REST `generateContent` with Google Search grounding, exponential backoff + `Retry-After` on HTTP 429/5xx, and multi-model rotation.
//! - Automatic DuckDuckGo HTML fallback when Gemini quota is exhausted so live voice conversations never fail on 429 errors.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use super::types::bound_text;

const GROUNDING_MODELS: &[&str] = &[
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
];
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_ATTEMPTS_PER_ENDPOINT: usize = 3;
const BASE_BACKOFF_MS: u64 = 500;
const MAX_BACKOFF_MS: u64 = 4_000;
const CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_CACHE_ENTRIES: usize = 64;
const MAX_FETCH_BYTES: usize = 256 * 1024;
const MAX_TEXT_CHARS: usize = 6000;

static SEARCH_CACHE: LazyLock<Mutex<HashMap<String, (Instant, WebSearchResult)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SearchSource {
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WebSearchResult {
    pub answer: String,
    pub sources: Vec<SearchSource>,
    pub provider: String,
}

/// Parses numeric `Retry-After` header seconds into milliseconds, clamped to
/// `MAX_BACKOFF_MS` so voice calls stay responsive.
pub fn parse_retry_after_ms(header_val: Option<&str>) -> Option<u64> {
    let raw = header_val?.trim();
    let secs: f64 = raw.parse().ok()?;
    if !secs.is_finite() || secs < 0.0 {
        return None;
    }
    let ms = (secs * 1000.0).round() as u64;
    Some(ms.min(MAX_BACKOFF_MS))
}

/// Computes exponential backoff delay for zero-based `attempt`, honoring
/// `Retry-After` when present and capping at `MAX_BACKOFF_MS`.
pub fn backoff_delay_ms(attempt: usize, retry_after_ms: Option<u64>) -> u64 {
    if let Some(ra) = retry_after_ms {
        return ra.min(MAX_BACKOFF_MS);
    }
    let shift = (attempt as u32).min(4);
    let exp = BASE_BACKOFF_MS.saturating_mul(1u64 << shift);
    // Small deterministic jitter (50..200 ms) to avoid lockstep retries.
    let jitter = ((attempt as u64 + 1) * 73) % 150 + 50;
    (exp + jitter).min(MAX_BACKOFF_MS)
}

fn is_retryable_status(status: u16) -> bool {
    status == 429 || status == 408 || (500..=599).contains(&status)
}

/// Extracts grounded answer text and source links from a Gemini
/// `generateContent` JSON response. Pure so unit tests cover it offline.
pub fn parse_gemini_grounding_response(body: &Value) -> Result<WebSearchResult, String> {
    let candidate = body
        .get("candidates")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .ok_or_else(|| "empty_search_response".to_string())?;

    let mut text_parts = Vec::new();
    if let Some(parts) = candidate
        .get("content")
        .and_then(|c| c.get("parts"))
        .and_then(Value::as_array)
    {
        for p in parts {
            if let Some(t) = p.get("text").and_then(Value::as_str) {
                let trimmed = t.trim();
                if !trimmed.is_empty() {
                    text_parts.push(trimmed.to_string());
                }
            }
        }
    }

    let mut sources = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(chunks) = candidate
        .get("groundingMetadata")
        .and_then(|g| g.get("groundingChunks"))
        .and_then(Value::as_array)
    {
        for chunk in chunks {
            let Some(web) = chunk.get("web") else {
                continue;
            };
            let Some(url) = web.get("uri").and_then(Value::as_str).map(str::trim) else {
                continue;
            };
            if url.is_empty() || !seen.insert(url.to_string()) {
                continue;
            }
            let title = web
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(url)
                .to_string();
            sources.push(SearchSource {
                title,
                url: url.to_string(),
            });
            if sources.len() >= 8 {
                break;
            }
        }
    }

    let answer = bound_text(&text_parts.join("\n"), 4000);
    if answer.is_empty() && sources.is_empty() {
        return Err("empty_search_response".to_string());
    }
    Ok(WebSearchResult {
        answer,
        sources,
        provider: "google_search".into(),
    })
}

/// Posts a Gemini grounding payload to `endpoint_url` with exponential backoff
/// and `Retry-After` retries on HTTP 429 / 5xx / transient network errors.
pub(crate) async fn post_gemini_with_retry(
    client: &reqwest::Client,
    endpoint_url: &str,
    api_key: &str,
    payload: &Value,
    max_attempts: usize,
) -> Result<WebSearchResult, String> {
    let attempts = max_attempts.max(1);
    let mut last_err = "search_failed".to_string();

    for attempt in 0..attempts {
        let resp_res = client
            .post(endpoint_url)
            .header("x-goog-api-key", api_key)
            .json(payload)
            .send()
            .await;

        match resp_res {
            Ok(resp) => {
                let status = resp.status();
                if status.is_success() {
                    let body: Value = resp
                        .json()
                        .await
                        .map_err(|_| "search_parse_error".to_string())?;
                    return parse_gemini_grounding_response(&body);
                }
                let code = status.as_u16();
                let retry_after = parse_retry_after_ms(
                    resp.headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok()),
                );
                last_err = format!("search_http_{code}");
                if is_retryable_status(code) && attempt + 1 < attempts {
                    let delay = backoff_delay_ms(attempt, retry_after);
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    continue;
                }
                return Err(last_err);
            }
            Err(e) => {
                last_err = if e.is_timeout() {
                    "search_timeout".to_string()
                } else {
                    "search_network_error".to_string()
                };
                if attempt + 1 < attempts {
                    let delay = backoff_delay_ms(attempt, None);
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                    continue;
                }
                return Err(last_err);
            }
        }
    }

    Err(last_err)
}

/// Extracts basic search results from DuckDuckGo's lightweight HTML endpoint
/// (`https://html.duckduckgo.com/html/`). Pure so tests cover it offline.
pub fn parse_duckduckgo_html(html: &str) -> Result<WebSearchResult, String> {
    let mut sources = Vec::new();
    let mut snippets = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for block in html.split("class=\"result__a\"").skip(1) {
        let href = block
            .split("href=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .unwrap_or("")
            .trim();
        let url = decode_ddg_url(href);
        let title_raw = block
            .split('>')
            .nth(1)
            .and_then(|s| s.split("</a>").next())
            .unwrap_or("");
        let title = decode_html_entities(&html_to_plain_text(title_raw));
        let snippet_raw = block
            .split("class=\"result__snippet\"")
            .nth(1)
            .and_then(|s| s.split('>').nth(1))
            .and_then(|s| s.split("</a>").next().or_else(|| s.split("</div>").next()))
            .unwrap_or("");
        let snippet = decode_html_entities(&html_to_plain_text(snippet_raw));

        if url.starts_with("http") && seen.insert(url.clone()) {
            let clean_title = if title.is_empty() { url.clone() } else { title };
            if !snippet.is_empty() {
                snippets.push(format!("- {clean_title}: {snippet}"));
            } else {
                snippets.push(format!("- {clean_title} ({url})"));
            }
            sources.push(SearchSource {
                title: clean_title,
                url,
            });
            if sources.len() >= 6 {
                break;
            }
        }
    }

    if sources.is_empty() {
        return Err("ddg_empty_results".into());
    }
    Ok(WebSearchResult {
        answer: bound_text(&snippets.join("\n"), 3500),
        sources,
        provider: "duckduckgo_fallback".into(),
    })
}

fn decode_ddg_url(raw: &str) -> String {
    if let Some(idx) = raw.find("uddg=") {
        let enc = &raw[idx + 5..];
        let enc = enc.split('&').next().unwrap_or(enc);
        if let Ok(decoded) = percent_encoding::percent_decode_str(enc).decode_utf8() {
            return decoded.into_owned();
        }
    }
    if raw.starts_with("//") {
        return format!("https:{raw}");
    }
    raw.to_string()
}

fn decode_html_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
}

async fn search_duckduckgo_fallback(
    client: &reqwest::Client,
    query: &str,
) -> Result<WebSearchResult, String> {
    let encoded = percent_encoding::utf8_percent_encode(query, percent_encoding::NON_ALPHANUMERIC);
    let url = format!("https://html.duckduckgo.com/html/?q={encoded}");
    let resp = client
        .get(&url)
        .header("Accept", "text/html")
        .send()
        .await
        .map_err(|_| "ddg_network_error".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("ddg_http_{}", resp.status().as_u16()));
    }
    let html = resp
        .text()
        .await
        .map_err(|_| "ddg_read_error".to_string())?;
    parse_duckduckgo_html(&html)
}

fn cache_get(key: &str) -> Option<WebSearchResult> {
    let mut map = SEARCH_CACHE.lock().ok()?;
    let now = Instant::now();
    map.retain(|_, (ts, _)| now.saturating_duration_since(*ts) < CACHE_TTL);
    map.get(key).map(|(_, res)| res.clone())
}

fn cache_put(key: String, val: WebSearchResult) {
    if let Ok(mut map) = SEARCH_CACHE.lock() {
        if map.len() >= MAX_CACHE_ENTRIES {
            let now = Instant::now();
            map.retain(|_, (ts, _)| now.saturating_duration_since(*ts) < CACHE_TTL);
            if map.len() >= MAX_CACHE_ENTRIES {
                if let Some(oldest_k) = map
                    .iter()
                    .min_by_key(|(_, (ts, _))| *ts)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_k);
                }
            }
        }
        map.insert(key, (Instant::now(), val));
    }
}

/// Real-time web search with caching, exponential backoff on HTTP 429/5xx,
/// model rotation, and automatic DuckDuckGo fallback.
pub async fn search_web(query: &str) -> Result<WebSearchResult, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("empty_query".into());
    }
    let cache_key = trimmed.to_ascii_lowercase();
    if let Some(hit) = cache_get(&cache_key) {
        return Ok(hit);
    }

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent("Tempo-Live-Assistant/1.0")
        .build()
        .map_err(|_| "client_build_failed".to_string())?;

    let mut last_err = "no_key".to_string();
    if let Some(key) = crate::credentials::get_live().filter(|k| !k.trim().is_empty()) {
        let payload = serde_json::json!({
            "contents": [{
                "role": "user",
                "parts": [{
                    "text": format!(
                        "Ответь кратко, точно и по фактам на запрос на основе актуального поиска в интернете. Укажи даты/версии, если они важны.\nЗапрос: {trimmed}"
                    )
                }]
            }],
            "tools": [{ "google_search": {} }]
        });

        for model in GROUNDING_MODELS {
            let endpoint = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            );
            match post_gemini_with_retry(
                &client,
                &endpoint,
                &key,
                &payload,
                MAX_ATTEMPTS_PER_ENDPOINT,
            )
            .await
            {
                Ok(res) => {
                    cache_put(cache_key, res.clone());
                    return Ok(res);
                }
                Err(e) => {
                    last_err = e;
                    // Rotate to next grounding model on 429 / 5xx / 404 (retired model)
                    if !(last_err.contains("429")
                        || last_err.contains("404")
                        || last_err.contains("50")
                        || last_err.contains("timeout"))
                    {
                        break;
                    }
                }
            }
        }
    }

    // Fallback: DuckDuckGo HTML search so dialogue never crashes on 429 limits.
    if let Ok(ddg) = search_duckduckgo_fallback(&client, trimmed).await {
        cache_put(cache_key, ddg.clone());
        return Ok(ddg);
    }

    Err(last_err)
}

/// Strips `<script>`, `<style>`, and HTML tags into compact readable text.
pub fn html_to_plain_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len().min(MAX_TEXT_CHARS));
    let mut in_tag = false;
    let mut tag_buf = String::new();
    let mut skip_tag: Option<&'static str> = None;
    let mut last_ws = true;

    for c in html.chars() {
        if in_tag {
            if c == '>' {
                in_tag = false;
                let lower = tag_buf.trim().to_ascii_lowercase();
                if let Some(active) = skip_tag {
                    if lower.starts_with(&format!("/{active}")) {
                        skip_tag = None;
                    }
                } else if lower == "script" || lower.starts_with("script ") {
                    skip_tag = Some("script");
                } else if lower == "style" || lower.starts_with("style ") {
                    skip_tag = Some("style");
                }
                tag_buf.clear();
                if skip_tag.is_none() && !last_ws {
                    out.push(' ');
                    last_ws = true;
                }
            } else if tag_buf.len() < 32 {
                tag_buf.push(c);
            }
            continue;
        }
        if c == '<' {
            in_tag = true;
            tag_buf.clear();
            continue;
        }
        if skip_tag.is_some() {
            continue;
        }
        if c.is_whitespace() {
            if !last_ws {
                out.push(' ');
                last_ws = true;
            }
        } else {
            out.push(c);
            last_ws = false;
        }
        if out.chars().count() >= MAX_TEXT_CHARS {
            break;
        }
    }
    out.trim().to_string()
}

/// Fetches a public `http://` or `https://` URL and returns readable text.
pub async fn fetch_url(url: &str) -> Result<serde_json::Value, String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("invalid_url_scheme".into());
    }
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent("Tempo-Live-Assistant/1.0")
        .build()
        .map_err(|_| "client_build_failed".to_string())?;

    let resp = client
        .get(trimmed)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "fetch_timeout".to_string()
            } else {
                "fetch_network_error".to_string()
            }
        })?;
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let bytes = resp.bytes().await.map_err(|_| "fetch_read_error".to_string())?;
    let slice = if bytes.len() > MAX_FETCH_BYTES {
        &bytes[..MAX_FETCH_BYTES]
    } else {
        &bytes[..]
    };
    let raw = String::from_utf8_lossy(slice);
    let text = if content_type.contains("html") || raw.trim_start().starts_with('<') {
        html_to_plain_text(&raw)
    } else {
        bound_text(&raw, MAX_TEXT_CHARS)
    };

    Ok(serde_json::json!({
        "ok": (200..400).contains(&status),
        "status": status,
        "url": final_url,
        "text": text,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gemini_grounding_answer_and_dedupes_sources() {
        let payload = serde_json::json!({
            "candidates": [{
                "content": {
                    "parts": [{ "text": "CLI-Anything turns desktop software into agent-native CLIs." }]
                },
                "groundingMetadata": {
                    "groundingChunks": [
                        { "web": { "uri": "https://github.com/HKUDS/CLI-Anything", "title": "HKUDS/CLI-Anything" } },
                        { "web": { "uri": "https://github.com/HKUDS/CLI-Anything", "title": "Duplicate" } },
                        { "web": { "uri": "https://clianything.cc/", "title": "" } }
                    ]
                }
            }]
        });
        let res = parse_gemini_grounding_response(&payload).expect("should parse");
        assert!(res.answer.contains("CLI-Anything"));
        assert_eq!(res.sources.len(), 2);
        assert_eq!(res.sources[0].title, "HKUDS/CLI-Anything");
        assert_eq!(res.sources[1].title, "https://clianything.cc/");
    }

    #[test]
    fn backoff_delay_respects_retry_after_and_caps_ceiling() {
        assert_eq!(parse_retry_after_ms(Some("2")), Some(2000));
        assert_eq!(parse_retry_after_ms(Some("99")), Some(MAX_BACKOFF_MS));
        assert_eq!(parse_retry_after_ms(Some("invalid")), None);

        assert_eq!(backoff_delay_ms(0, Some(150)), 150);
        let d0 = backoff_delay_ms(0, None);
        let d1 = backoff_delay_ms(1, None);
        let d2 = backoff_delay_ms(2, None);
        assert!(d0 >= BASE_BACKOFF_MS && d1 > d0 && d2 > d1 && d2 <= MAX_BACKOFF_MS);
    }

    #[tokio::test]
    async fn post_gemini_with_retry_recovers_from_429_and_503() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for attempt in 0..3 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let resp = match attempt {
                    0 => "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
                    1 => "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
                    _ => {
                        let body = r#"{"candidates":[{"content":{"parts":[{"text":"Recovered after 429"}]}}]}"#;
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        )
                    }
                };
                socket.write_all(resp.as_bytes()).await.unwrap();
                let _ = socket.shutdown().await;
            }
        });

        let client = reqwest::Client::new();
        let url = format!("http://{addr}/generateContent");
        let res = post_gemini_with_retry(&client, &url, "test-key", &serde_json::json!({}), 3)
            .await
            .expect("should recover on 3rd attempt");
        assert_eq!(res.answer, "Recovered after 429");
        server.await.unwrap();
    }

    #[test]
    fn parses_duckduckgo_html_results() {
        let html = r##"
          <div class="result">
            <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2FHKUDS%2FCLI-Anything&rut=1">HKUDS/CLI-Anything</a>
            <a class="result__snippet" href="#">Agent-native CLI wrapper &amp; harness</a>
          </div>
        "##;
        let res = parse_duckduckgo_html(html).expect("should parse ddg html");
        assert_eq!(res.provider, "duckduckgo_fallback");
        assert_eq!(res.sources.len(), 1);
        assert_eq!(res.sources[0].url, "https://github.com/HKUDS/CLI-Anything");
        assert!(res.answer.contains("Agent-native CLI wrapper & harness"));
    }

    #[test]
    fn html_to_plain_text_strips_scripts_styles_and_tags() {
        let html = "<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Hello</h1><p>Tempo <b>Live</b></p></body></html>";
        assert_eq!(html_to_plain_text(html), "Hello Tempo Live");
    }

    #[tokio::test]
    async fn fetch_url_rejects_non_http_schemes() {
        let err = fetch_url("file:///C:/Windows/win.ini").await.unwrap_err();
        assert_eq!(err, "invalid_url_scheme");
    }
}
