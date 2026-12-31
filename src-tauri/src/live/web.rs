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
) -> Result<serde_json::Value, String> {
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");
    let thumbnail_url = format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg");

    let mut title = String::new();
    let mut author = String::new();
    let oembed_url = format!(
        "https://www.youtube.com/oembed?url={}&format=json",
        percent_encoding::utf8_percent_encode(&watch_url, percent_encoding::NON_ALPHANUMERIC)
    );
    if let Ok(resp) = client.get(&oembed_url).send().await {
        if resp.status().is_success() {
            if let Ok(meta) = resp.json::<Value>().await {
                if let Some(t) = meta.get("title").and_then(Value::as_str) {
                    title = t.trim().to_string();
                }
                if let Some(a) = meta.get("author_name").and_then(Value::as_str) {
                    author = a.trim().to_string();
                }
            }
        }
    }

    let mut description = String::new();
    let mut transcript = String::new();

    if let Ok(resp) = client
        .get(&watch_url)
        .header("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8")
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
                if let Some(d) = desc_opt {
                    description = bound_text(&d, 3500);
                }
                if let Some(cap_url) = cap_url_opt {
                    if let Ok(cap_resp) = client.get(&cap_url).send().await {
                        if cap_resp.status().is_success() {
                            if let Ok(xml) = cap_resp.text().await {
                                transcript = parse_youtube_captions_xml(&xml);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut combined = String::new();
    if !title.is_empty() {
        combined.push_str(&format!("Видео: {title}\n"));
    }
    if !author.is_empty() {
        combined.push_str(&format!("Канал: {author}\n"));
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
    }

    Ok(serde_json::json!({
        "ok": !title.is_empty() || !description.is_empty() || !transcript.is_empty(),
        "kind": "youtube_video",
        "status": 200,
        "videoId": video_id,
        "url": original_url,
        "title": title,
        "author": author,
        "thumbnailUrl": thumbnail_url,
        "description": description,
        "transcript": transcript,
        "text": bound_text(&combined, MAX_TEXT_CHARS),
    }))
}

/// Fetches a public `http://` or `https://` URL and returns readable text.
/// Automatically extracts title, description, thumbnail, and captions for YouTube videos.
pub async fn fetch_url(url: &str) -> Result<serde_json::Value, String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("invalid_url_scheme".into());
    }
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Tempo-Assistant/1.0")
        .build()
        .map_err(|_| "client_build_failed".to_string())?;

    if let Some(video_id) = extract_youtube_video_id(trimmed) {
        return fetch_youtube_video(&client, &video_id, trimmed).await;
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
}
