//! Full paginated Gemini Live model catalog (`GET /v1beta/models`).
//!
//! The catalog is fetched, never guessed: every model whose
//! `supportedGenerationMethods` contains `bidiGenerateContent` is offered,
//! including future generations returned by the API. The API key travels in
//! the `x-goog-api-key` header and never appears in URLs, errors, or logs.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::time::Duration;

const SUPPORTED_METHOD: &str = "bidiGenerateContent";
const CATALOG_URL: &str = "https://generativelanguage.googleapis.com/v1beta/models";
const PAGE_SIZE: &str = "1000";
/// Hard bound so a looping token can never page forever.
const MAX_PAGES: usize = 32;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LiveModelOption {
    /// Bare model id (`models/` prefix stripped), e.g. `gemini-3.1-flash-live-preview`.
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    /// Exact context window reported by Google's `/v1beta/models` catalog, if present.
    #[serde(rename = "inputTokenLimit", skip_serializing_if = "Option::is_none")]
    pub input_token_limit: Option<u64>,
}

/// Page accumulator: filters by supported method, dedupes, and tracks page
/// tokens so a repeated `nextPageToken` fails instead of looping.
#[derive(Default)]
pub struct CatalogAccumulator {
    seen_ids: HashSet<String>,
    out: Vec<LiveModelOption>,
    seen_tokens: HashSet<String>,
}

impl CatalogAccumulator {
    /// Absorbs one `v1beta/models` page; returns the next page token, if any.
    pub fn absorb_page(&mut self, page: &Value) -> Result<Option<String>, String> {
        if let Some(models) = page.get("models").and_then(Value::as_array) {
            for model in models {
                let Some(raw_name) = model.get("name").and_then(Value::as_str) else {
                    continue;
                };
                let id = raw_name.strip_prefix("models/").unwrap_or(raw_name).trim();
                if id.is_empty() {
                    continue;
                }
                // Filter before dedupe: an unsupported sighting must not
                // consume the id and hide a later supported sighting.
                let supported = model
                    .get("supportedGenerationMethods")
                    .and_then(Value::as_array)
                    .is_some_and(|methods| {
                        methods.iter().any(|m| m.as_str() == Some(SUPPORTED_METHOD))
                    });
                if !supported || !self.seen_ids.insert(id.to_string()) {
                    continue;
                }
                let display_name = model
                    .get("displayName")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(id)
                    .to_string();
                let input_token_limit = model
                    .get("inputTokenLimit")
                    .and_then(Value::as_u64)
                    .filter(|&n| n > 0);
                self.out.push(LiveModelOption {
                    id: id.to_string(),
                    display_name,
                    input_token_limit,
                });
            }
        }
        let next = page
            .get("nextPageToken")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(token) = &next {
            if !self.seen_tokens.insert(token.clone()) {
                return Err("pagination_loop".to_string());
            }
        }
        Ok(next)
    }

    pub fn into_models(self) -> Vec<LiveModelOption> {
        self.out
    }
}

async fn fetch_page(
    client: &reqwest::Client,
    key: &str,
    page_token: Option<&str>,
) -> Result<Value, String> {
    let mut query: Vec<(&str, &str)> = vec![("pageSize", PAGE_SIZE)];
    if let Some(token) = page_token {
        query.push(("pageToken", token));
    }
    let resp = client
        .get(CATALOG_URL)
        .query(&query)
        .header("x-goog-api-key", key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "network_timeout"
            } else if e.is_connect() {
                "network_unreachable"
            } else {
                "network_error"
            }
            .to_string()
        })?;
    let status = resp.status();
    if !status.is_success() {
        // Status only: the body is never forwarded to IPC/logs.
        return Err(format!("http_{}", status.as_u16()));
    }
    resp.json::<Value>()
        .await
        .map_err(|_| "protocol_parse".to_string())
}

/// Fetches every page of the catalog and returns the Live-supported models.
pub async fn fetch_supported_models(key: &str) -> Result<Vec<LiveModelOption>, String> {
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| "client_build_failed".to_string())?;
    let mut acc = CatalogAccumulator::default();
    let mut page_token: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let page = fetch_page(&client, key, page_token.as_deref()).await?;
        page_token = acc.absorb_page(&page)?;
        if page_token.is_none() {
            return Ok(acc.into_models());
        }
    }
    Err("pagination_limit".to_string())
}

#[tauri::command]
pub async fn live_list_models() -> Result<Vec<LiveModelOption>, String> {
    let key = match crate::credentials::get_live() {
        Some(k) if !k.trim().is_empty() => k,
        _ => return Err("no_key".to_string()),
    };
    fetch_supported_models(&key).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn absorb_all(pages: &[Value]) -> Result<Vec<String>, String> {
        let mut acc = CatalogAccumulator::default();
        let mut token: Option<String> = None;
        for page in pages {
            token = acc.absorb_page(page)?;
        }
        assert_eq!(token, None);
        Ok(acc.into_models().into_iter().map(|m| m.id).collect())
    }

    #[test]
    fn paging_follows_tokens_filters_methods_dedupes_and_includes_new_generations() {
        let page1 = json!({
            "models": [
                {"name": "models/gemini-3.1-flash-live-preview", "displayName": "Gemini 3.1 Flash Live",
                 "inputTokenLimit": 128000,
                 "supportedGenerationMethods": ["generateContent", "bidiGenerateContent"]},
                {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/gemini-4-live", "inputTokenLimit": 1048576, "supportedGenerationMethods": ["bidiGenerateContent"]}
            ],
            "nextPageToken": "tok-2"
        });
        let page2 = json!({
            "models": [
                {"name": "models/gemini-3.1-flash-live-preview", "supportedGenerationMethods": ["bidiGenerateContent"]},
                {"name": "models/gemini-3.1-flash-live-preview", "supportedGenerationMethods": ["bidiGenerateContent"]},
                {"name": "models/", "supportedGenerationMethods": ["bidiGenerateContent"]},
                {"supportedGenerationMethods": ["bidiGenerateContent"]}
            ]
        });
        let mut acc = CatalogAccumulator::default();
        assert_eq!(acc.absorb_page(&page1).unwrap(), Some("tok-2".to_string()));
        assert_eq!(acc.absorb_page(&page2).unwrap(), None);
        let models = acc.into_models();
        let ids: Vec<String> = models.iter().map(|m| m.id.clone()).collect();
        assert_eq!(ids, ["gemini-3.1-flash-live-preview", "gemini-4-live"]);
        assert_eq!(models[0].input_token_limit, Some(128_000));
        assert_eq!(models[1].input_token_limit, Some(1_048_576));
    }

    #[test]
    fn unsupported_sighting_does_not_consume_id_before_supported_one() {
        // Regression: dedupe used to run before the supported filter, so a
        // model first listed without bidiGenerateContent was dropped even
        // when a later page listed it as supported.
        let ids = absorb_all(&[
            json!({"models": [{"name": "models/gemini-4-live", "supportedGenerationMethods": ["generateContent"]}]}),
            json!({"models": [{"name": "models/gemini-4-live", "supportedGenerationMethods": ["bidiGenerateContent"]}]}),
        ])
        .expect("pages absorb");
        assert_eq!(ids, ["gemini-4-live"]);
    }

    #[test]
    fn repeated_page_token_is_a_loop_error_not_an_infinite_page() {
        let mut acc = CatalogAccumulator::default();
        let page = json!({"models": [], "nextPageToken": "tok-again"});
        assert_eq!(
            acc.absorb_page(&page).unwrap(),
            Some("tok-again".to_string())
        );
        assert_eq!(acc.absorb_page(&page), Err("pagination_loop".to_string()));
    }

    #[test]
    fn empty_and_methodless_pages_yield_no_models() {
        let ids = absorb_all(&[
            json!({"models": [{"name": "models/gemini-2.5-flash"}]}),
            json!({}),
        ])
        .expect("pages absorb");
        assert!(ids.is_empty());
    }

    /// Opt-in real catalog probe: prints only supported model IDs, opens no
    /// Live session. `rustls` needs its ring provider installed outside
    /// `run()` (same init as `lib.rs`), otherwise reqwest panics.
    /// Run: cargo test --manifest-path src-tauri/Cargo.toml live::models -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn list_models_print_supported_ids() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let key = match crate::credentials::get_live() {
            Some(k) if !k.trim().is_empty() => k,
            _ => panic!("list_models_print_supported_ids failed: missing_credential"),
        };
        match fetch_supported_models(&key).await {
            Ok(models) => {
                for model in &models {
                    println!("{}", model.id);
                }
            }
            Err(code) => panic!("list_models_print_supported_ids failed: {code}"),
        }
    }
}
