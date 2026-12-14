//! Real-time internet search and URL fetching for Gemini Live fact-checking.
//!
//! Primary search uses Gemini REST `generateContent` with Google Search
//! grounding (`tools: [{"google_search": {}}]`) via the user's existing Live
//! API key (in the `x-goog-api-key` header, never in URLs or logs), returning
//! a fresh grounded answer plus verified source citations.

use std::time::Duration;
use serde::Serialize;
use serde_json::Value;

use super::types::bound_text;

const SEARCH_MODEL_URL: &str =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(18);
const MAX_FETCH_BYTES: usize = 256 * 1024;
const MAX_TEXT_CHARS: usize = 6000;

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

/// Real-time web search via Gemini Google Search grounding.
pub async fn search_web(query: &str) -> Result<WebSearchResult, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("empty_query".into());
    }
    let key = crate::credentials::get_live()
        .filter(|k| !k.trim().is_empty())
        .ok_or_else(|| "no_key".to_string())?;

    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| "client_build_failed".to_string())?;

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

    let resp = client
        .post(SEARCH_MODEL_URL)
        .header("x-goog-api-key", key)
        .json(&payload)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "search_timeout".to_string()
            } else {
                "search_network_error".to_string()
            }
        })?;

    let status = resp.status();
    if !status.is_success() {
        return Err(format!("search_http_{}", status.as_u16()));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|_| "search_parse_error".to_string())?;
    parse_gemini_grounding_response(&body)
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
