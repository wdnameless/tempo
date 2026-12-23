//! Full paginated Gemini Live catalogs.
//!
//! Models come from `GET /v1beta/models`: every model whose
//! `supportedGenerationMethods` advertises a Live/bidirectional surface is
//! offered. The two documented Live IDs (`gemini-live-1`,
//! `gemini-live-duplex-1`) are also offered as clearly marked `unconfirmed`
//! candidates when the returned catalog omits them (e.g. missing method tags).
//! Voices come from `GET /v1beta/voices?type=prebuilt`, the documented
//! programmatic way to list the prebuilt catalog (over 2,000 voices for
//! extended-library Live models). The API key travels in the
//! `x-goog-api-key` header and never appears in URLs, errors, or logs.

use serde::Serialize;
use serde_json::Value;
use std::collections::HashSet;
use std::time::Duration;

const SUPPORTED_METHOD: &str = "bidiGenerateContent";
const CATALOG_URL: &str = "https://generativelanguage.googleapis.com/v1beta/models";
const VOICES_URL: &str = "https://generativelanguage.googleapis.com/v1beta/voices";
const PAGE_SIZE: &str = "1000";
/// Hard bound so a looping token can never page forever.
const MAX_PAGES: usize = 32;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

fn is_false(value: &bool) -> bool {
    !*value
}

fn non_empty_str<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| value.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Exact advertised methods that represent a bidirectional / Live conversation
/// surface. Deliberately not substring matching: methods for translation or
/// transcription (e.g. `liveTranslate`, `transcribeLive`) are not conversation
/// Live surfaces.
fn is_live_generation_method(method: &str) -> bool {
    matches!(
        method.trim(),
        "bidiGenerateContent"
            | "bidiGenerateContentRealtimeInput"
            | "liveInteractions"
            | "bidiInteractions"
    )
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LiveModelOption {
    /// Bare model id (`models/` prefix stripped), e.g. `gemini-3.1-flash-live-preview`.
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    /// Exact context window reported by Google's `/v1beta/models` catalog, if present.
    #[serde(rename = "inputTokenLimit", skip_serializing_if = "Option::is_none")]
    pub input_token_limit: Option<u64>,
    /// True only for documented Live IDs added because the catalog omitted
    /// them (missing/unsupported method tags); never set for fetched models.
    #[serde(skip_serializing_if = "is_false")]
    pub unconfirmed: bool,
}

/// One prebuilt voice returned by `live_list_voices`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LiveVoiceOption {
    /// Voice identifier passed as `prebuiltVoiceConfig.voiceName` (e.g. `Puck`, `Fola`).
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(rename = "languageCode", skip_serializing_if = "Option::is_none")]
    pub language_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gender: Option<String>,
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
                        methods.iter().any(|m| {
                            m.as_str().is_some_and(|method| {
                                method == SUPPORTED_METHOD || is_live_generation_method(method)
                            })
                        })
                    });
                if !supported || !self.seen_ids.insert(id.to_string()) {
                    continue;
                }
                let display_name = non_empty_str(model, &["displayName", "display_name"])
                    .unwrap_or(id)
                    .to_string();
                let input_token_limit = model
                    .get("inputTokenLimit")
                    .or_else(|| model.get("input_token_limit"))
                    .and_then(Value::as_u64)
                    .filter(|&n| n > 0);
                self.out.push(LiveModelOption {
                    id: id.to_string(),
                    display_name,
                    input_token_limit,
                    unconfirmed: false,
                });
            }
        }
        let next = non_empty_str(page, &["nextPageToken", "next_page_token"]).map(str::to_string);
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

/// Page accumulator for `GET /v1beta/voices?type=prebuilt`: keeps only
/// prebuilt voices, dedupes, and rejects repeated page tokens.
#[derive(Default)]
pub struct VoiceAccumulator {
    seen_ids: HashSet<String>,
    out: Vec<LiveVoiceOption>,
    seen_tokens: HashSet<String>,
}

impl VoiceAccumulator {
    /// Absorbs one `v1beta/voices` page; returns the next page token, if any.
    pub fn absorb_page(&mut self, page: &Value) -> Result<Option<String>, String> {
        if let Some(voices) = page.get("voices").and_then(Value::as_array) {
            for voice in voices {
                let kind = non_empty_str(voice, &["type"]).map(str::to_ascii_lowercase);
                // Requested `type=prebuilt`; still drop custom voices if the
                // service ever mixes them into the response.
                if kind.is_some_and(|k| k != "prebuilt") {
                    continue;
                }
                let Some(raw_id) = non_empty_str(voice, &["id"]) else {
                    continue;
                };
                let id = raw_id.strip_prefix("voices/").unwrap_or(raw_id).trim();
                if id.is_empty() || !self.seen_ids.insert(id.to_string()) {
                    continue;
                }
                let display_name = non_empty_str(voice, &["displayName", "display_name"])
                    .unwrap_or(id)
                    .to_string();
                self.out.push(LiveVoiceOption {
                    id: id.to_string(),
                    display_name,
                    description: non_empty_str(voice, &["description"]).map(str::to_string),
                    language_code: non_empty_str(voice, &["languageCode", "language_code"])
                        .map(str::to_string),
                    accent: non_empty_str(voice, &["accent"]).map(str::to_string),
                    gender: non_empty_str(voice, &["gender"]).map(str::to_string),
                });
            }
        }
        let next = non_empty_str(page, &["nextPageToken", "next_page_token"]).map(str::to_string);
        if let Some(token) = &next {
            if !self.seen_tokens.insert(token.clone()) {
                return Err("pagination_loop".to_string());
            }
        }
        Ok(next)
    }

    pub fn into_voices(self) -> Vec<LiveVoiceOption> {
        self.out
    }
}

async fn send_catalog_get(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    query: &[(&str, &str)],
) -> Result<Value, String> {
    let resp = client
        .get(url)
        .query(query)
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

async fn fetch_page(
    client: &reqwest::Client,
    key: &str,
    page_token: Option<&str>,
) -> Result<Value, String> {
    let mut query: Vec<(&str, &str)> = vec![("pageSize", PAGE_SIZE)];
    if let Some(token) = page_token {
        query.push(("pageToken", token));
    }
    send_catalog_get(client, CATALOG_URL, key, &query).await
}

async fn fetch_voice_page(
    client: &reqwest::Client,
    key: &str,
    page_token: Option<&str>,
) -> Result<Value, String> {
    let mut query: Vec<(&str, &str)> = vec![("page_size", PAGE_SIZE), ("type", "prebuilt")];
    if let Some(token) = page_token {
        query.push(("page_token", token));
    }
    send_catalog_get(client, VOICES_URL, key, &query).await
}

fn build_catalog_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|_| "client_build_failed".to_string())
}

/// Documented public Live model IDs that must remain selectable even if the
/// `/v1beta/models` response omits them or lacks their method tags.
const DOCUMENTED_LIVE_MODELS: &[(&str, &str)] = &[
    ("gemini-live-1", "Gemini Live 1"),
    ("gemini-live-duplex-1", "Gemini Live Duplex 1"),
];

/// Appends documented Live IDs that the fetched catalog omitted, clearly
/// marked `unconfirmed` (never overwrites a confirmed fetched entry).
pub fn with_documented_candidates(mut models: Vec<LiveModelOption>) -> Vec<LiveModelOption> {
    for (id, display_name) in DOCUMENTED_LIVE_MODELS {
        if models.iter().any(|m| m.id == *id) {
            continue;
        }
        models.push(LiveModelOption {
            id: (*id).to_string(),
            display_name: format!("{display_name} (documented candidate, unconfirmed)"),
            input_token_limit: None,
            unconfirmed: true,
        });
    }
    models
}

/// Fetches every page of the catalog and returns the Live-supported models,
/// plus documented candidates when the catalog omitted them.
pub async fn fetch_supported_models(key: &str) -> Result<Vec<LiveModelOption>, String> {
    let client = build_catalog_client()?;
    let mut acc = CatalogAccumulator::default();
    let mut page_token: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let page = fetch_page(&client, key, page_token.as_deref()).await?;
        page_token = acc.absorb_page(&page)?;
        if page_token.is_none() {
            return Ok(with_documented_candidates(acc.into_models()));
        }
    }
    Err("pagination_limit".to_string())
}

/// Fetches every page of the prebuilt voice catalog.
pub async fn fetch_supported_voices(key: &str) -> Result<Vec<LiveVoiceOption>, String> {
    let client = build_catalog_client()?;
    let mut acc = VoiceAccumulator::default();
    let mut page_token: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let page = fetch_voice_page(&client, key, page_token.as_deref()).await?;
        page_token = acc.absorb_page(&page)?;
        if page_token.is_none() {
            return Ok(acc.into_voices());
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

#[tauri::command]
pub async fn live_list_voices() -> Result<Vec<LiveVoiceOption>, String> {
    let key = match crate::credentials::get_live() {
        Some(k) if !k.trim().is_empty() => k,
        _ => return Err("no_key".to_string()),
    };
    fetch_supported_voices(&key).await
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

    fn absorb_voices(pages: &[Value]) -> Result<Vec<LiveVoiceOption>, String> {
        let mut acc = VoiceAccumulator::default();
        let mut token: Option<String> = None;
        for page in pages {
            token = acc.absorb_page(page)?;
        }
        assert_eq!(token, None);
        Ok(acc.into_voices())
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
    fn live_one_and_duplex_are_discovered_by_exact_live_methods() {
        let page = json!({
            "models": [
                {"name": "models/gemini-live-1", "displayName": "Gemini Live 1",
                 "supportedGenerationMethods": ["bidiGenerateContent"]},
                {"name": "models/gemini-live-duplex-1", "displayName": "Gemini Live Duplex 1",
                 "supportedGenerationMethods": ["liveInteractions"]},
                {"name": "models/gemini-4-live", "displayName": "Gemini 4 Live",
                 "supportedGenerationMethods": ["bidiGenerateContent"]},
                {"name": "models/gemini-4-pro", "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/text-embedding-004", "supportedGenerationMethods": ["embedContent"]}
            ]
        });
        let ids = absorb_all(&[page]).expect("page absorbs");
        assert_eq!(
            ids,
            ["gemini-live-1", "gemini-live-duplex-1", "gemini-4-live"]
        );
    }

    #[test]
    fn non_live_and_translate_transcribe_methods_are_never_offered() {
        assert!(!is_live_generation_method("generateContent"));
        assert!(!is_live_generation_method("embedContent"));
        assert!(!is_live_generation_method("countTokens"));
        assert!(!is_live_generation_method("liveTranslate"));
        assert!(!is_live_generation_method("liveTranslation"));
        assert!(!is_live_generation_method("transcribeLive"));
        assert!(!is_live_generation_method("liveTranscription"));
        assert!(is_live_generation_method("bidiGenerateContent"));
        assert!(is_live_generation_method("liveInteractions"));
        assert!(is_live_generation_method("bidiGenerateContentRealtimeInput"));
    }

    #[test]
    fn documented_live_ids_are_injected_as_unconfirmed_only_when_omitted() {
        // Catalog omitted both (or listed them without a supported method).
        let mut acc = CatalogAccumulator::default();
        acc.absorb_page(&json!({
            "models": [
                {"name": "models/gemini-4-live", "displayName": "Gemini 4 Live",
                 "supportedGenerationMethods": ["bidiGenerateContent"]},
                {"name": "models/gemini-live-1", "displayName": "Gemini Live 1",
                 "supportedGenerationMethods": ["generateContent"]},
                {"name": "models/gemini-live-duplex-1", "supportedGenerationMethods": ["liveTranslate"]}
            ]
        }))
        .expect("page absorbs");
        let models = with_documented_candidates(acc.into_models());
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["gemini-4-live", "gemini-live-1", "gemini-live-duplex-1"]);
        assert!(!models[0].unconfirmed);
        let live1 = &models[1];
        assert!(live1.unconfirmed);
        assert!(live1.display_name.contains("unconfirmed"));
        assert_eq!(live1.input_token_limit, None);
        let duplex = &models[2];
        assert!(duplex.unconfirmed);
        assert!(duplex.display_name.contains("unconfirmed"));
    }

    #[test]
    fn confirmed_documented_live_ids_are_not_duplicated_or_marked() {
        let models = with_documented_candidates(vec![
            LiveModelOption {
                id: "gemini-live-1".into(),
                display_name: "Gemini Live 1".into(),
                input_token_limit: Some(1_048_576),
                unconfirmed: false,
            },
            LiveModelOption {
                id: "gemini-live-duplex-1".into(),
                display_name: "Gemini Live Duplex 1".into(),
                input_token_limit: None,
                unconfirmed: false,
            },
        ]);
        assert_eq!(models.len(), 2);
        assert!(models.iter().all(|m| !m.unconfirmed));
        assert_eq!(models[0].display_name, "Gemini Live 1");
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

    #[test]
    fn voices_page_filters_prebuilt_dedupes_pages_and_maps_both_casings() {
        let page1 = json!({
            "voices": [
                {"type": "replicated", "id": "voice_abc123", "displayName": "My Clone"},
                {"type": "prebuilt", "id": "Puck", "displayName": "Puck",
                 "description": "Lively male", "languageCode": "en-US", "accent": "American", "gender": "male"},
                {"type": "prebuilt", "id": "Kore", "display_name": "Kore", "description": "Firm female",
                 "language_code": "en-US"}
            ],
            "next_page_token": "v-tok-2"
        });
        let page2 = json!({
            "voices": [
                {"type": "PREBUILT", "id": "Puck", "displayName": "Puck"},
                {"type": "prebuilt", "id": "voices/Fola"},
                {"type": "prebuilt", "id": ""},
                {"type": "prebuilt"}
            ]
        });
        let voices = absorb_voices(&[page1, page2]).expect("pages absorb");
        let ids: Vec<&str> = voices.iter().map(|v| v.id.as_str()).collect();
        assert_eq!(ids, ["Puck", "Kore", "Fola"]);
        assert_eq!(voices[0].description.as_deref(), Some("Lively male"));
        assert_eq!(voices[0].language_code.as_deref(), Some("en-US"));
        assert_eq!(voices[0].accent.as_deref(), Some("American"));
        assert_eq!(voices[0].gender.as_deref(), Some("male"));
        // Missing displayName falls back to the id, never empty.
        assert_eq!(voices[2].display_name, "Fola");
    }

    #[test]
    fn voices_repeated_page_token_is_a_loop_error() {
        let mut acc = VoiceAccumulator::default();
        let page = json!({"voices": [], "nextPageToken": "tok-again"});
        assert_eq!(
            acc.absorb_page(&page).unwrap(),
            Some("tok-again".to_string())
        );
        assert_eq!(acc.absorb_page(&page), Err("pagination_loop".to_string()));
    }

    #[test]
    fn empty_voice_pages_yield_no_voices() {
        let voices = absorb_voices(&[json!({"voices": []}), json!({})]).expect("pages absorb");
        assert!(voices.is_empty());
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
                    println!("{} confirmed={}", model.id, !model.unconfirmed);
                }
            }
            Err(code) => panic!("list_models_print_supported_ids failed: {code}"),
        }
    }

    /// Opt-in probe for the prebuilt voice catalog (count + first ids only).
    #[tokio::test]
    #[ignore]
    async fn list_voices_print_count() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let key = match crate::credentials::get_live() {
            Some(k) if !k.trim().is_empty() => k,
            _ => panic!("list_voices_print_count failed: missing_credential"),
        };
        match fetch_supported_voices(&key).await {
            Ok(voices) => {
                assert!(!voices.is_empty(), "voice catalog had no prebuilt voices");
                println!("count={}", voices.len());
                for voice in voices.iter().take(10) {
                    println!("{}", voice.id);
                }
            }
            Err(code) => panic!("list_voices_print_count failed: {code}"),
        }
    }
}
