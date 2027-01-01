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

fn is_valid_github_ident(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && s.chars().any(|c| c.is_ascii_alphabetic())
}

/// Extracts `(owner, repo)` from either a `github.com/owner/repo` URL or a bare
/// `owner/repo` slug (e.g. `"getpaseo/paseo"` or `"найди репозиторий getpaseo/paseo"`).
pub fn extract_github_repo_slug(query: &str) -> Option<(String, String)> {
    let lower = query.to_ascii_lowercase();
    if let Some(pos) = lower.find("github.com/") {
        let rest = &query[pos + "github.com/".len()..];
        let mut parts = rest
            .split(|c: char| c.is_whitespace() || matches!(c, '?' | '#' | ')' | ']' | ',' | ';'))
            .next()
            .unwrap_or("")
            .split('/')
            .filter(|p| !p.is_empty());
        let owner = parts.next()?.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_');
        let repo = parts
            .next()?
            .trim_end_matches(".git")
            .trim_matches(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_' | '.'));
        if is_valid_github_ident(owner) && is_valid_github_ident(repo) {
            return Some((owner.to_string(), repo.to_string()));
        }
    }

    for token in query.split_whitespace() {
        let cleaned = token.trim_matches(|c: char| {
            matches!(c, '(' | ')' | '[' | ']' | '"' | '\'' | ',' | ';' | '!' | '?' | '`')
        });
        if cleaned.contains("://") || cleaned.starts_with('/') || cleaned.contains('\\') {
            continue;
        }
        let parts: Vec<&str> = cleaned.split('/').collect();
        if parts.len() == 2 {
            let owner = parts[0];
            let repo = parts[1].trim_end_matches(".git");
            if is_valid_github_ident(owner) && is_valid_github_ident(repo) {
                // Exclude common non-repo pairs like "ru/en", "v1/v2", "ci/cd", "ui/ux"
                if owner.len() <= 2 && repo.len() <= 2 {
                    continue;
                }
                return Some((owner.to_string(), repo.to_string()));
            }
        }
    }
    None
}

/// Returns true when the query explicitly asks for a GitHub repository / open-source project.
pub fn is_github_repo_query(query: &str) -> bool {
    let lower = query.to_lowercase();
    [
        "github",
        "гитхаб",
        "репозитори",
        "repo",
        "repository",
        "git clone",
        "open source",
        "open-source",
        "опенсорс",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

/// Strips Russian/English search filler words so `api.github.com/search/repositories`
/// receives crisp repository search keywords (e.g. `"найди репозиторий paseo на гитхабе"` -> `"paseo"`).
pub fn clean_github_search_query(query: &str) -> String {
    const STOP_WORDS: &[&str] = &[
        "github", "гитхаб", "гитхабе", "гитхаба", "repo", "repository", "репозиторий",
        "репозитория", "репозитории", "найди", "поищи", "покажи", "открой", "find",
        "search", "look", "up", "for", "public", "публичный", "на", "в", "про", "о",
        "the", "a", "an", "git", "project", "проект", "ссылка", "ссылку", "url",
    ];
    let kept: Vec<&str> = query
        .split(|c: char| !c.is_alphanumeric() && !matches!(c, '-' | '_' | '.' | '/'))
        .filter(|tok| {
            let l = tok.to_lowercase();
            !l.is_empty() && !STOP_WORDS.contains(&l.as_str())
        })
        .collect();
    if kept.is_empty() {
        query.trim().to_string()
    } else {
        kept.join(" ")
    }
}

pub fn parse_github_repo_json(
    body: &Value,
    readme_excerpt: Option<&str>,
) -> Result<WebSearchResult, String> {
    let full_name = body
        .get("full_name")
        .and_then(Value::as_str)
        .ok_or_else(|| "github_invalid_repo".to_string())?;
    let html_url = body
        .get("html_url")
        .and_then(Value::as_str)
        .unwrap_or("");
    let description = body
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let stars = body.get("stargazers_count").and_then(Value::as_u64).unwrap_or(0);
    let language = body.get("language").and_then(Value::as_str).unwrap_or("unknown");
    let default_branch = body.get("default_branch").and_then(Value::as_str).unwrap_or("main");
    let updated_at = body.get("updated_at").and_then(Value::as_str).unwrap_or("");
    let homepage = body.get("homepage").and_then(Value::as_str).unwrap_or("").trim();

    let mut answer = format!(
        "GitHub repository: {full_name}\nURL: {html_url}\nStars: {stars} | Language: {language} | Branch: {default_branch}"
    );
    if !updated_at.is_empty() {
        answer.push_str(&format!(" | Updated: {updated_at}"));
    }
    if !description.is_empty() {
        answer.push_str(&format!("\nDescription: {description}"));
    }
    if !homepage.is_empty() {
        answer.push_str(&format!("\nHomepage: {homepage}"));
    }
    if let Some(readme) = readme_excerpt.map(str::trim).filter(|s| !s.is_empty()) {
        answer.push_str("\n\nREADME:\n");
        answer.push_str(&bound_text(readme, 1800));
    }

    let mut sources = Vec::new();
    if !html_url.is_empty() {
        sources.push(SearchSource {
            title: full_name.to_string(),
            url: html_url.to_string(),
        });
    }
    if homepage.starts_with("http") {
        sources.push(SearchSource {
            title: format!("{full_name} homepage"),
            url: homepage.to_string(),
        });
    }
    Ok(WebSearchResult {
        answer: bound_text(&answer, 4000),
        sources,
        provider: "github_api".into(),
    })
}

pub fn parse_github_search_json(body: &Value) -> Result<WebSearchResult, String> {
    let items = body
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| "github_empty_search".to_string())?;
    let mut lines = Vec::new();
    let mut sources = Vec::new();
    for item in items.iter().take(5) {
        let Some(full_name) = item.get("full_name").and_then(Value::as_str) else {
            continue;
        };
        let url = item.get("html_url").and_then(Value::as_str).unwrap_or("");
        let desc = item.get("description").and_then(Value::as_str).unwrap_or("").trim();
        let stars = item.get("stargazers_count").and_then(Value::as_u64).unwrap_or(0);
        let lang = item.get("language").and_then(Value::as_str).unwrap_or("-");
        lines.push(format!("- {full_name} ({stars}★, {lang}): {desc} — {url}"));
        if !url.is_empty() {
            sources.push(SearchSource {
                title: full_name.to_string(),
                url: url.to_string(),
            });
        }
    }
    if sources.is_empty() {
        return Err("github_empty_search".into());
    }
    Ok(WebSearchResult {
        answer: bound_text(&lines.join("\n"), 3500),
        sources,
        provider: "github_api".into(),
    })
}

fn apply_github_headers(req: reqwest::RequestBuilder, raw: bool) -> reqwest::RequestBuilder {
    let accept = if raw {
        "application/vnd.github.raw+json"
    } else {
        "application/vnd.github+json"
    };
    let mut req = req
        .header("Accept", accept)
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Ok(token) = std::env::var("GITHUB_TOKEN").or_else(|_| std::env::var("GH_TOKEN")) {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            req = req.bearer_auth(trimmed);
        }
    }
    req
}

async fn search_github_repo_direct(
    client: &reqwest::Client,
    owner: &str,
    repo: &str,
) -> Result<WebSearchResult, String> {
    let repo_url = format!("https://api.github.com/repos/{owner}/{repo}");
    let resp = apply_github_headers(client.get(&repo_url), false)
        .send()
        .await
        .map_err(|_| "github_network_error".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("github_http_{}", resp.status().as_u16()));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|_| "github_parse_error".to_string())?;

    let readme_url = format!("https://api.github.com/repos/{owner}/{repo}/readme");
    let readme_excerpt = match apply_github_headers(client.get(&readme_url), true).send().await {
        Ok(r) if r.status().is_success() => r.text().await.ok(),
        _ => None,
    };
    parse_github_repo_json(&body, readme_excerpt.as_deref())
}

async fn search_github_repositories(
    client: &reqwest::Client,
    query: &str,
) -> Result<WebSearchResult, String> {
    let cleaned = clean_github_search_query(query);
    if cleaned.is_empty() {
        return Err("github_empty_query".into());
    }
    let encoded =
        percent_encoding::utf8_percent_encode(&cleaned, percent_encoding::NON_ALPHANUMERIC);
    let url = format!("https://api.github.com/search/repositories?q={encoded}&per_page=5");
    let resp = apply_github_headers(client.get(&url), false)
        .send()
        .await
        .map_err(|_| "github_network_error".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("github_http_{}", resp.status().as_u16()));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|_| "github_parse_error".to_string())?;
    parse_github_search_json(&body)
}

/// Real-time web search with GitHub API repo discovery, caching, exponential
/// backoff on HTTP 429/5xx, model rotation, and automatic DuckDuckGo fallback.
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

    // Fast-path 1: Explicit GitHub `owner/repo` slug or URL (e.g. `getpaseo/paseo`).
    if let Some((owner, repo)) = extract_github_repo_slug(trimmed) {
        if let Ok(gh) = search_github_repo_direct(&client, &owner, &repo).await {
            cache_put(cache_key, gh.clone());
            return Ok(gh);
        }
    }

    // Fast-path 2: Explicit GitHub / open-source repo search intent.
    if is_github_repo_query(trimmed) {
        if let Ok(gh) = search_github_repositories(&client, trimmed).await {
            cache_put(cache_key, gh.clone());
            return Ok(gh);
        }
    }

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

    // Final fallback: GitHub repository search when DDG is CAPTCHA-blocked or empty.
    if let Ok(gh) = search_github_repositories(&client, trimmed).await {
        cache_put(cache_key, gh.clone());
        return Ok(gh);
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

/// Extracts an 11-character YouTube video ID from standard watch, short, mobile,
/// shorts, or embed URLs. Pure so tests cover it offline.
pub fn extract_youtube_video_id(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let candidate = if host == "youtu.be" || host.ends_with(".youtu.be") {
        parsed.path_segments()?.next()?.to_string()
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        let segs: Vec<&str> = parsed.path_segments()?.filter(|s| !s.is_empty()).collect();
        if segs.first().copied() == Some("watch") {
            parsed
                .query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())?
        } else if matches!(segs.first().copied(), Some("shorts" | "embed" | "live")) {
            segs.get(1)?.to_string()
        } else {
            return None;
        }
    } else {
        return None;
    };
    let clean = candidate.trim();
    if clean.len() == 11
        && clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        Some(clean.to_string())
    } else {
        None
    }
}

/// Unescapes a JSON string literal slice starting right after the opening `"`.
fn read_json_string_after_quote(slice: &str) -> Option<String> {
    let mut raw = String::from("\"");
    let mut escaped = false;
    for ch in slice.chars() {
        raw.push(ch);
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            return serde_json::from_str::<String>(&raw).ok();
        }
    }
    None
}

/// Extracts `(title, short_description, caption_url)` from a YouTube watch page HTML.
pub fn extract_youtube_player_fields(html: &str) -> (Option<String>, Option<String>, Option<String>) {
    let description = html
        .find("\"shortDescription\":\"")
        .and_then(|idx| read_json_string_after_quote(&html[idx + "\"shortDescription\":\"".len()..]));

    let title = html
        .find("\"videoDetails\":{\"videoId\"")
        .and_then(|start| {
            let sub = &html[start..(start + 4000).min(html.len())];
            sub.find("\"title\":\"")
                .and_then(|i| read_json_string_after_quote(&sub[i + "\"title\":\"".len()..]))
        });

    let mut preferred_caption: Option<(u8, String)> = None;
    if let Some(cap_start) = html.find("\"captionTracks\":[") {
        let cap_slice = &html[cap_start..(cap_start + 16_000).min(html.len())];
        let mut cursor = 0usize;
        while let Some(rel) = cap_slice[cursor..].find("\"baseUrl\":\"") {
            let abs = cursor + rel + "\"baseUrl\":\"".len();
            if let Some(url) = read_json_string_after_quote(&cap_slice[abs..]) {
                let obj_end = cap_slice[abs..]
                    .find('}')
                    .map(|i| abs + i)
                    .unwrap_or_else(|| (abs + 400).min(cap_slice.len()));
                let tail = &cap_slice[abs..obj_end];
                let priority = if tail.contains("\"languageCode\":\"ru\"") {
                    3
                } else if tail.contains("\"languageCode\":\"en\"") {
                    2
                } else {
                    1
                };
                if preferred_caption
                    .as_ref()
                    .is_none_or(|(best, _)| priority > *best)
                {
                    preferred_caption = Some((priority, url));
                }
            }
            cursor = abs;
        }
    }

    (title, description, preferred_caption.map(|(_, u)| u))
}

/// Extracts an optional timestamp in seconds from a YouTube URL (`?t=7158s`,
/// `?t=7158`, `?t=1h59m18s`, `&start=7158`).
pub fn extract_youtube_timestamp_secs(url: &str) -> Option<u64> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    let raw = parsed
        .query_pairs()
        .find(|(k, _)| k == "t" || k == "start")
        .map(|(_, v)| v.into_owned())?;
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() {
        return None;
    }
    if let Ok(n) = s.trim_end_matches('s').parse::<u64>() {
        return Some(n);
    }
    let mut total: u64 = 0;
    let mut num = String::new();
    let mut matched = false;
    for ch in s.chars() {
        if ch.is_ascii_digit() {
            num.push(ch);
        } else {
            let val: u64 = num.parse().ok()?;
            num.clear();
            matched = true;
            match ch {
                'h' => total = total.saturating_add(val.saturating_mul(3600)),
                'm' => total = total.saturating_add(val.saturating_mul(60)),
                's' => total = total.saturating_add(val),
                _ => return None,
            }
        }
    }
    if !num.is_empty() {
        if let Ok(val) = num.parse::<u64>() {
            total = total.saturating_add(val);
            matched = true;
        }
    }
    if matched { Some(total) } else { None }
}

fn format_hms(secs: u64) -> String {
    let h = secs / 3600;
    let m = (secs % 3600) / 60;
    let s = secs % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

fn decode_xml_entities_deep(s: &str) -> String {
    let once = decode_html_entities(s)
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&#x27;", "'")
        .replace("&amp;#39;", "'");
    decode_html_entities(&once)
}

/// Parses YouTube captions from JSON3, classic `<text start="...">` XML, srv3 `<p t="...">` XML,
/// or WebVTT into `(start_seconds, clean_text)` segments.
pub fn parse_youtube_caption_segments(raw: &str) -> Vec<(u64, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    // 1. JSON3 format (`{"events":[{"tStartMs":...,"segs":[{"utf8":"..."}]}]}`)
    if trimmed.starts_with('{') {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if let Some(events) = val.get("events").and_then(Value::as_array) {
                let mut out = Vec::new();
                for ev in events {
                    let start_ms = ev.get("tStartMs").and_then(Value::as_u64).unwrap_or(0);
                    let Some(segs) = ev.get("segs").and_then(Value::as_array) else {
                        continue;
                    };
                    let mut line = String::new();
                    for seg in segs {
                        if let Some(t) = seg.get("utf8").and_then(Value::as_str) {
                            line.push_str(t);
                        }
                    }
                    let clean = line
                        .replace('\n', " ")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ");
                    if !clean.is_empty() {
                        out.push((start_ms / 1000, clean));
                    }
                }
                if !out.is_empty() {
                    return out;
                }
            }
        }
    }

    // 2. Classic timedtext XML (`<text start="12.34" ...>`)
    if trimmed.contains("<text") {
        let mut out = Vec::new();
        for seg in trimmed.split("<text").skip(1) {
            let Some((attrs, body)) = seg.split_once('>') else {
                continue;
            };
            let Some(inner) = body.split("</text>").next() else {
                continue;
            };
            let start_secs = attrs
                .split("start=\"")
                .nth(1)
                .and_then(|s| s.split('"').next())
                .and_then(|n| n.parse::<f64>().ok())
                .map(|f| f.max(0.0).floor() as u64)
                .unwrap_or(0);
            let clean = decode_xml_entities_deep(&html_to_plain_text(inner))
                .replace('\n', " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !clean.is_empty() {
                out.push((start_secs, clean));
            }
        }
        if !out.is_empty() {
            return out;
        }
    }

    // 3. srv3 XML (`<p t="7158200" d="...">...`)
    if trimmed.contains("<p ") && trimmed.contains("t=\"") {
        let mut out = Vec::new();
        for seg in trimmed.split("<p ").skip(1) {
            let Some((attrs, body)) = seg.split_once('>') else {
                continue;
            };
            let Some(inner) = body.split("</p>").next() else {
                continue;
            };
            let start_ms = attrs
                .split("t=\"")
                .nth(1)
                .and_then(|s| s.split('"').next())
                .and_then(|n| n.parse::<u64>().ok())
                .unwrap_or(0);
            let clean = decode_xml_entities_deep(&html_to_plain_text(inner))
                .replace('\n', " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !clean.is_empty() {
                out.push((start_ms / 1000, clean));
            }
        }
        if !out.is_empty() {
            return out;
        }
    }

    // 4. WebVTT (`01:59:18.000 --> 01:59:22.000`)
    if trimmed.contains("-->") {
        let mut out: Vec<(u64, String)> = Vec::new();
        let mut cur_secs: Option<u64> = None;
        for line in trimmed.lines() {
            let l = line.trim();
            if l.contains("-->") {
                let start_part = l.split("-->").next().unwrap_or("").trim();
                let parts: Vec<u64> = start_part
                    .split('.')
                    .next()
                    .unwrap_or("")
                    .split(':')
                    .filter_map(|p| p.parse::<u64>().ok())
                    .collect();
                cur_secs = match parts.as_slice() {
                    [h, m, s] => Some(h * 3600 + m * 60 + s),
                    [m, s] => Some(m * 60 + s),
                    _ => None,
                };
                continue;
            }
            if l.is_empty() || l.starts_with("WEBVTT") || l.starts_with("Kind:") || l.starts_with("Language:") {
                continue;
            }
            if let Some(ts) = cur_secs {
                let clean = decode_xml_entities_deep(&html_to_plain_text(l))
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if !clean.is_empty() && out.last().map(|(_, prev)| prev.as_str()) != Some(clean.as_str()) {
                    out.push((ts, clean));
                }
            }
        }
        return out;
    }

    Vec::new()
}

/// Formats parsed caption segments into a bounded, timestamp-annotated transcript.
/// - When `query_hint` is provided, finds keyword matches anywhere in the video and
///   extracts rich context windows around them.
/// - When `target_secs` is provided (e.g. `?t=7158s`), focuses around `[t-180s .. t+600s]`.
/// - Otherwise returns the full transcript up to `max_chars` with `[MM:SS]` markers.
pub fn format_caption_window(
    segments: &[(u64, String)],
    target_secs: Option<u64>,
    query_hint: Option<&str>,
    max_chars: usize,
) -> String {
    if segments.is_empty() {
        return String::new();
    }

    let render_slice = |slice: &[(u64, String)], limit: usize| -> String {
        let mut out = String::new();
        let mut last_mark: Option<u64> = None;
        for (ts, text) in slice {
            let need_mark = last_mark.is_none_or(|m| ts.saturating_sub(m) >= 30);
            if need_mark {
                if !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(&format!("[{}] ", format_hms(*ts)));
                last_mark = Some(*ts);
            } else if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(text);
            if out.chars().count() >= limit {
                break;
            }
        }
        bound_text(&out, limit)
    };

    // Priority 1: Keyword search across the full transcript
    if let Some(q) = query_hint.map(str::trim).filter(|s| !s.is_empty()) {
        let terms: Vec<String> = q
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.chars().count() >= 3)
            .map(|w| w.to_string())
            .collect();
        if !terms.is_empty() {
            let mut hit_indices: Vec<usize> = Vec::new();
            for (idx, (_, txt)) in segments.iter().enumerate() {
                let lower = txt.to_lowercase();
                if terms.iter().any(|term| lower.contains(term.as_str())) {
                    if hit_indices.last().is_none_or(|&prev| idx.saturating_sub(prev) > 20) {
                        hit_indices.push(idx);
                    }
                    if hit_indices.len() >= 4 {
                        break;
                    }
                }
            }
            if !hit_indices.is_empty() {
                let per_window = (max_chars / hit_indices.len()).max(1800);
                let mut blocks = Vec::new();
                for hit in hit_indices {
                    let hit_ts = segments[hit].0;
                    let start_t = hit_ts.saturating_sub(60);
                    let end_t = hit_ts.saturating_add(180);
                    let window: Vec<(u64, String)> = segments
                        .iter()
                        .filter(|(t, _)| *t >= start_t && *t <= end_t)
                        .cloned()
                        .collect();
                    blocks.push(format!(
                        "--- Фрагмент около {} ---\n{}",
                        format_hms(hit_ts),
                        render_slice(&window, per_window)
                    ));
                }
                return bound_text(&blocks.join("\n\n"), max_chars);
            }
        }
    }

    // Priority 2: Timestamp window around `?t=...`
    if let Some(target) = target_secs {
        let start_t = target.saturating_sub(180);
        let end_t = target.saturating_add(600);
        let window: Vec<(u64, String)> = segments
            .iter()
            .filter(|(t, _)| *t >= start_t && *t <= end_t)
            .cloned()
            .collect();
        if !window.is_empty() {
            return format!(
                "Фрагмент вокруг таймкода {} (окно {}–{}):\n{}",
                format_hms(target),
                format_hms(start_t),
                format_hms(end_t),
                render_slice(&window, max_chars)
            );
        }
    }

    // Default: full transcript from start up to max_chars
    render_slice(segments, max_chars)
}

/// Parses Innertube `/youtubei/v1/player` JSON for `(title, author, description, best_caption_url)`.
pub fn parse_innertube_player_json(
    body: &Value,
) -> (Option<String>, Option<String>, Option<String>, Option<String>) {
    let details = body.get("videoDetails");
    let title = details
        .and_then(|d| d.get("title"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let author = details
        .and_then(|d| d.get("author"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let description = details
        .and_then(|d| d.get("shortDescription"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut best: Option<(u8, String)> = None;
    if let Some(tracks) = body
        .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
        .and_then(Value::as_array)
    {
        for track in tracks {
            let Some(url) = track.get("baseUrl").and_then(Value::as_str) else {
                continue;
            };
            let lang = track
                .get("languageCode")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let is_manual = track.get("kind").and_then(Value::as_str) != Some("asr");
            let base_score: u8 = if lang.starts_with("ru") {
                6
            } else if lang.starts_with("en") {
                4
            } else {
                2
            };
            let score = base_score + u8::from(is_manual);
            if best.as_ref().is_none_or(|(b, _)| score > *b) {
                best = Some((score, url.to_string()));
            }
        }
    }

    (title, author, description, best.map(|(_, u)| u))
}

async fn fetch_youtube_innertube(
    client: &reqwest::Client,
    video_id: &str,
) -> Option<(Option<String>, Option<String>, Option<String>, Option<String>)> {
    let payload = serde_json::json!({
        "videoId": video_id,
        "context": {
            "client": {
                "clientName": "ANDROID",
                "clientVersion": "20.10.38",
                "androidSdkVersion": 30,
                "hl": "ru",
                "gl": "RU"
            }
        }
    });
    let resp = client
        .post("https://www.youtube.com/youtubei/v1/player?prettyPrint=false")
        .header("Content-Type", "application/json")
        .header(
            "User-Agent",
            "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip",
        )
        .json(&payload)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().await.ok()?;
    Some(parse_innertube_player_json(&body))
}

async fn fetch_youtube_captions_ytdlp(video_id: &str) -> Option<Vec<(u64, String)>> {
    let vid = video_id.to_string();
    let res = tokio::time::timeout(
        Duration::from_secs(14),
        tokio::task::spawn_blocking(move || {
            let tmp_dir = std::env::temp_dir().join(format!(
                "tempo-yt-{}-{}",
                vid,
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            ));
            let _ = std::fs::create_dir_all(&tmp_dir);
            let url = format!("https://www.youtube.com/watch?v={vid}");
            let out_tmpl = tmp_dir.join("sub").to_string_lossy().into_owned();

            let mut cmd = std::process::Command::new("yt-dlp");
            cmd.args([
                "--skip-download",
                "--write-auto-sub",
                "--write-sub",
                "--sub-lang",
                "ru,en",
                "--sub-format",
                "vtt",
                "--no-warnings",
                "--quiet",
                "-o",
                &out_tmpl,
                &url,
            ]);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }

            let mut parsed = None;
            if let Ok(status) = cmd.status() {
                if status.success() {
                    if let Ok(entries) = std::fs::read_dir(&tmp_dir) {
                        let mut vtt_files: Vec<std::path::PathBuf> = entries
                            .flatten()
                            .map(|e| e.path())
                            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("vtt"))
                            .collect();
                        vtt_files.sort_by_key(|p| {
                            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                            if name.contains(".ru.") { 0 } else if name.contains(".en.") { 1 } else { 2 }
                        });
                        if let Some(first) = vtt_files.first() {
                            if let Ok(raw) = std::fs::read_to_string(first) {
                                let segs = parse_youtube_caption_segments(&raw);
                                if !segs.is_empty() {
                                    parsed = Some(segs);
                                }
                            }
                        }
                    }
                }
            }
            let _ = std::fs::remove_dir_all(&tmp_dir);
            parsed
        }),
    )
    .await;
    res.ok().and_then(|r| r.ok()).flatten()
}

/// Extracts readable transcript lines from YouTube timedtext XML.
pub fn parse_youtube_captions_xml(xml: &str) -> String {
    let mut parts = Vec::new();
    for seg in xml.split("<text").skip(1) {
        let Some((_, body)) = seg.split_once('>') else {
            continue;
        };
        let Some(inner) = body.split("</text>").next() else {
            continue;
        };
        let decoded = decode_html_entities(inner)
            .replace('\n', " ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !decoded.is_empty() {
            parts.push(decoded);
        }
    }
    bound_text(&parts.join(" "), 4500)
}

async fn fetch_youtube_video(
    client: &reqwest::Client,
    video_id: &str,
    original_url: &str,
    query_hint: Option<&str>,
) -> Result<serde_json::Value, String> {
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    let thumbnail_url = format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg");
    let target_secs = extract_youtube_timestamp_secs(original_url);

    let mut title = String::new();
    let mut author = String::new();
    let mut description = String::new();
    let mut caption_url: Option<String> = None;

    // Stage 1: Innertube ANDROID player API (most reliable for title, description & captionTracks)
    if let Some((t, a, d, cap)) = fetch_youtube_innertube(client, video_id).await {
        if let Some(v) = t { title = v; }
        if let Some(v) = a { author = v; }
        if let Some(v) = d { description = bound_text(&v, 4000); }
        caption_url = cap;
    }

    // Stage 2: oEmbed fallback for title/author if still empty
    if title.is_empty() || author.is_empty() {
        let oembed_url = format!(
            "https://www.youtube.com/oembed?url={}&format=json",
            percent_encoding::utf8_percent_encode(&watch_url, percent_encoding::NON_ALPHANUMERIC)
        );
        if let Ok(resp) = client.get(&oembed_url).send().await {
            if resp.status().is_success() {
                if let Ok(meta) = resp.json::<Value>().await {
                    if title.is_empty() {
                        if let Some(t) = meta.get("title").and_then(Value::as_str) {
                            title = t.trim().to_string();
                        }
                    }
                    if author.is_empty() {
                        if let Some(a) = meta.get("author_name").and_then(Value::as_str) {
                            author = a.trim().to_string();
                        }
                    }
                }
            }
        }
    }

    // Stage 3: Watch page HTML fallback (with consent cookie) if captions or description still missing
    if caption_url.is_none() || description.is_empty() {
        if let Ok(resp) = client
            .get(&watch_url)
            .header("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8")
            .header("Cookie", "CONSENT=YES+cb.20210328-17-p0.en+FX+417")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    let cap = bytes.len().min(2 * 1024 * 1024);
                    let html = String::from_utf8_lossy(&bytes[..cap]);
                    let (html_title, desc_opt, cap_url_opt) = extract_youtube_player_fields(&html);
                    if title.is_empty() {
                        if let Some(ht) = html_title {
                            title = ht;
                        }
                    }
                    if description.is_empty() {
                        if let Some(d) = desc_opt {
                            description = bound_text(&d, 4000);
                        }
                    }
                    if caption_url.is_none() {
                        caption_url = cap_url_opt;
                    }
                }
            }
        }
    }

    // Stage 4: Fetch and parse caption segments (prefer json3 for exact ms timestamps, fallback to raw url)
    let mut segments: Vec<(u64, String)> = Vec::new();
    if let Some(ref cap_url) = caption_url {
        let json3_url = if cap_url.contains("fmt=") {
            cap_url.clone()
        } else if cap_url.contains('?') {
            format!("{cap_url}&fmt=json3")
        } else {
            format!("{cap_url}?fmt=json3")
        };
        for candidate in [&json3_url, cap_url] {
            if let Ok(cap_resp) = client.get(candidate).send().await {
                if cap_resp.status().is_success() {
                    if let Ok(body) = cap_resp.text().await {
                        let parsed = parse_youtube_caption_segments(&body);
                        if !parsed.is_empty() {
                            segments = parsed;
                            break;
                        }
                    }
                }
            }
        }
    }

    // Stage 5: Optional local `yt-dlp` fallback if YouTube blocked direct caption HTTP
    if segments.is_empty() {
        if let Some(ytdlp_segs) = fetch_youtube_captions_ytdlp(video_id).await {
            segments = ytdlp_segs;
        }
    }

    let transcript = format_caption_window(&segments, target_secs, query_hint, 12_000);

    let mut combined = String::new();
    if !title.is_empty() {
        combined.push_str(&format!("Видео: {title}\n"));
    }
    if !author.is_empty() {
        combined.push_str(&format!("Канал: {author}\n"));
    }
    if let Some(ts) = target_secs {
        combined.push_str(&format!("Таймкод ссылки: {} ({ts}s)\n", format_hms(ts)));
    }
    combined.push_str(&format!("Ссылка: {watch_url}\nОбложка: {thumbnail_url}\n"));
    if !description.is_empty() {
        combined.push_str("\nОписание видео:\n");
        combined.push_str(&description);
        combined.push('\n');
    }
    if !transcript.is_empty() {
        combined.push_str("\nСубтитры / расшифровка:\n");
        combined.push_str(&transcript);
    } else {
        combined.push_str("\nПримечание: субтитры для этого видео не найдены (возможно отключены автором).");
    }

    Ok(serde_json::json!({
        "ok": !title.is_empty() || !description.is_empty() || !transcript.is_empty(),
        "kind": "youtube_video",
        "status": 200,
        "videoId": video_id,
        "url": original_url,
        "timestampSecs": target_secs,
        "segmentCount": segments.len(),
        "title": title,
        "author": author,
        "thumbnailUrl": thumbnail_url,
        "description": description,
        "transcript": transcript,
        "text": bound_text(&combined, 16_500),
    }))
}

/// Public YouTube analyzer with optional keyword search across the full transcript.
pub async fn analyze_youtube_video(
    url: &str,
    query: Option<&str>,
) -> Result<serde_json::Value, String> {
    let video_id = extract_youtube_video_id(url.trim())
        .ok_or_else(|| "invalid_youtube_url".to_string())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(18))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .map_err(|_| "client_build_failed".to_string())?;
    fetch_youtube_video(&client, &video_id, url.trim(), query).await
}

/// Fetches a public `http://` or `https://` URL and returns readable text.
/// Automatically extracts title, description, thumbnail, and captions for YouTube videos.
pub async fn fetch_url(url: &str) -> Result<serde_json::Value, String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("invalid_url_scheme".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(18))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .map_err(|_| "client_build_failed".to_string())?;

    if let Some(video_id) = extract_youtube_video_id(trimmed) {
        return fetch_youtube_video(&client, &video_id, trimmed, None).await;
    }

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

    #[test]
    fn extracts_github_repo_slugs_from_bare_and_url_queries() {
        assert_eq!(
            extract_github_repo_slug("найди публичный репозиторий getpaseo/paseo"),
            Some(("getpaseo".into(), "paseo".into()))
        );
        assert_eq!(
            extract_github_repo_slug("https://github.com/walidboulanouar/freefall.git"),
            Some(("walidboulanouar".into(), "freefall".into()))
        );
        assert_eq!(extract_github_repo_slug("переведи ru/en текст"), None);
        assert!(is_github_repo_query("найди репозиторий paseo на гитхабе"));
        assert_eq!(clean_github_search_query("найди репозиторий paseo на гитхабе"), "paseo");
    }

    #[test]
    fn parses_github_repo_and_search_responses() {
        let repo_json = serde_json::json!({
            "full_name": "getpaseo/paseo",
            "html_url": "https://github.com/getpaseo/paseo",
            "description": "Orchestrate coding agents across workspaces",
            "stargazers_count": 1420,
            "language": "TypeScript",
            "default_branch": "main"
        });
        let res = parse_github_repo_json(&repo_json, Some("# Paseo\nMulti-agent orchestrator"))
            .expect("should parse repo");
        assert_eq!(res.provider, "github_api");
        assert_eq!(res.sources[0].url, "https://github.com/getpaseo/paseo");
        assert!(res.answer.contains("1420"));
        assert!(res.answer.contains("Multi-agent orchestrator"));

        let search_json = serde_json::json!({
            "items": [{
                "full_name": "getpaseo/paseo",
                "html_url": "https://github.com/getpaseo/paseo",
                "description": "Agent orchestrator",
                "stargazers_count": 1420,
                "language": "TypeScript"
            }]
        });
        let sres = parse_github_search_json(&search_json).expect("should parse search");
        assert_eq!(sres.provider, "github_api");
        assert_eq!(sres.sources[0].title, "getpaseo/paseo");
    }

    #[test]
    fn extracts_youtube_video_ids_across_url_variants() {
        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10"),
            Some("dQw4w9WgXcQ".into())
        );
        assert_eq!(
            extract_youtube_video_id("https://youtu.be/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".into())
        );
        assert_eq!(
            extract_youtube_video_id("https://youtube.com/shorts/abcDEF123_-"),
            Some("abcDEF123_-".into())
        );
        assert_eq!(extract_youtube_video_id("https://example.com/watch?v=dQw4w9WgXcQ"), None);
    }

    #[test]
    fn parses_youtube_player_fields_and_captions_xml() {
        let html = r#"..."videoDetails":{"videoId":"abc12345678","title":"Full Body Workout"},"shortDescription":"1. Push-ups 3x15\n2. Squats 3x20","captionTracks":[{"baseUrl":"https://yt.example/en","languageCode":"en"},{"baseUrl":"https://yt.example/ru","languageCode":"ru"}]..."#;
        let (title, desc, cap) = extract_youtube_player_fields(html);
        assert_eq!(title.as_deref(), Some("Full Body Workout"));
        assert_eq!(desc.as_deref(), Some("1. Push-ups 3x15\n2. Squats 3x20"));
        assert_eq!(cap.as_deref(), Some("https://yt.example/ru"));

        let xml = r#"<transcript><text start="0">Начинаем с разминки &amp; приседаний</text><text start="5">Три подхода по 15</text></transcript>"#;
        assert_eq!(
            parse_youtube_captions_xml(xml),
            "Начинаем с разминки & приседаний Три подхода по 15"
        );
    }

    #[test]
    fn youtube_timestamp_innertube_json3_and_windowing_work_for_long_videos() {
        assert_eq!(
            extract_youtube_timestamp_secs("https://www.youtube.com/watch?v=7y40uE1PzWY&t=7158s"),
            Some(7158)
        );
        assert_eq!(
            extract_youtube_timestamp_secs("https://youtu.be/7y40uE1PzWY?t=1h59m18s"),
            Some(7158)
        );

        let innertube = serde_json::json!({
            "videoDetails": {
                "title": "Интервью про продуктивность",
                "author": "Channel",
                "shortDescription": "Таймкоды: 1:59:18 Метод пятёрки"
            },
            "captions": {
                "playerCaptionsTracklistRenderer": {
                    "captionTracks": [
                        { "baseUrl": "https://yt.example/en", "languageCode": "en", "kind": "asr" },
                        { "baseUrl": "https://yt.example/ru", "languageCode": "ru" }
                    ]
                }
            }
        });
        let (title, author, desc, cap) = parse_innertube_player_json(&innertube);
        assert_eq!(title.as_deref(), Some("Интервью про продуктивность"));
        assert_eq!(author.as_deref(), Some("Channel"));
        assert!(desc.unwrap().contains("Метод пятёрки"));
        assert_eq!(cap.as_deref(), Some("https://yt.example/ru"));

        let json3 = r#"{"events":[{"tStartMs":10000,"segs":[{"utf8":"Привет всем"}]},{"tStartMs":7158000,"segs":[{"utf8":"Сейчас расскажу про метод пятёрки"}]}]}"#;
        let segs = parse_youtube_caption_segments(json3);
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[1].0, 7158);

        let by_ts = format_caption_window(&segs, Some(7158), None, 4000);
        assert!(by_ts.contains("01:59:18"));
        assert!(by_ts.contains("метод пятёрки"));
        assert!(!by_ts.contains("Привет всем"));

        let by_query = format_caption_window(&segs, None, Some("метод пятёрки"), 4000);
        assert!(by_query.contains("метод пятёрки"));
    }
}
