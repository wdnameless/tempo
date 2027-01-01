//! Chat-completion requests issued from the backend.
//!
//! Two problems with fetching from the webview:
//!
//! 1. The CSP `connect-src` list is fixed at build time, so a user pointing the
//!    app at OpenRouter, Groq, LM Studio or a local Ollama got a browser-level
//!    block that the code then swallowed and reported as a successful offline
//!    edit — the model was never called and nothing said so.
//! 2. The API key lived in the same `alarmer.json` the app exports as a backup,
//!    so "export my data" also meant "export my credentials".
//!
//! Requests therefore go out from Rust, where neither constraint exists, and the
//! key is held in the OS credential store instead of the data file.

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

static OPENCODE_SESSION_ID: LazyLock<String> =
    LazyLock::new(|| format!("tempo-{}", uuid::Uuid::new_v4()));

/// True when the endpoint belongs to OpenCode's hosted inference gateway, which
/// rejects requests without an `x-opencode-session` header (`400 MissingSessionID`).
pub(crate) fn requires_opencode_session(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|host| host == "opencode.ai" || host.ends_with(".opencode.ai"))
}

/// Attaches provider-required routing headers (such as `x-opencode-session` for
/// OpenCode Console/Go endpoints) without leaking them to unrelated hosts.
pub(crate) fn apply_provider_headers(
    request: reqwest::RequestBuilder,
    url: &str,
) -> reqwest::RequestBuilder {
    if requires_opencode_session(url) {
        request.header("x-opencode-session", OPENCODE_SESSION_ID.as_str())
    } else {
        request
    }
}

fn extract_content_value(content: Option<&serde_json::Value>) -> String {
    match content {
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| part.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(""),
        _ => String::new(),
    }
}

/// A chat message in OpenAI wire format.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// What the caller gets back, including what to show when it fails.
#[derive(Debug, Clone, Serialize)]
pub struct ChatOutcome {
    /// Raw assistant content. Empty when `error` is set.
    pub content: String,
    /// A message fit for the user, describing why no answer arrived.
    pub error: Option<String>,
}

/// Longest we wait for a model before giving up. Chat models can be slow, but
/// an unbounded wait leaves the UI spinning forever on a dead endpoint.
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);
const CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);

fn strip_think_blocks(raw: &str) -> String {
    let mut s = raw.to_string();
    while let Some(start) = s.find("<think>") {
        if let Some(end_rel) = s[start + 7..].find("</think>") {
            let end = start + 7 + end_rel + 8;
            s.replace_range(start..end, "");
        } else {
            break;
        }
    }
    s.trim().to_string()
}

/// Asks an OpenAI-compatible endpoint for a completion.
///
/// Returns `ChatOutcome` rather than a hard error: a failed request is a normal
/// outcome the UI must report, not an exception to swallow and paper over with
/// a canned local reply.
pub(crate) async fn send_chat_completion(
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: Vec<ChatMessage>,
    json_object: bool,
) -> ChatOutcome {
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let key = api_key.trim();

    if key.is_empty() {
        return ChatOutcome {
            content: String::new(),
            error: Some("auth: Не задан API-ключ. Откройте «Настройки → Нейросеть».".into()),
        };
    }

    let client = match reqwest::Client::builder()
        .timeout(TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
    {
        Ok(client) => client,
        Err(e) => {
            return ChatOutcome {
                content: String::new(),
                error: Some(format!("offline: Не удалось создать HTTP-клиент: {e}")),
            }
        }
    };

    let mut use_json_format = json_object;
    let mut retried_without_json = false;
    let (status, text) = loop {
        let mut body = serde_json::json!({
            "model": model,
            "messages": messages,
            "temperature": 0.3,
        });
        if use_json_format {
            body["response_format"] = serde_json::json!({ "type": "json_object" });
        }

        let request = client
            .post(&url)
            .header("Content-Type", "application/json")
            .bearer_auth(key)
            .json(&body);
        let response = match apply_provider_headers(request, &url).send().await {
            Ok(response) => response,
            Err(e) => {
                return ChatOutcome {
                    content: String::new(),
                    error: Some(if e.is_timeout() {
                        format!("timeout: Модель не ответила за {} с ({url}).", TIMEOUT.as_secs())
                    } else if e.is_connect() {
                        format!("offline: Не удалось подключиться к {url}. Проверьте Base URL и сеть.")
                    } else {
                        format!("offline: Ошибка сети: {e}")
                    }),
                }
            }
        };

        let status = response.status();
        let text = response.text().await.unwrap_or_default();

        // Some OpenAI-compatible gateways/models reject `response_format: json_object`
        // with HTTP 400/422; retry once cleanly without it instead of failing the chat turn.
        if !status.is_success()
            && use_json_format
            && !retried_without_json
            && matches!(status.as_u16(), 400 | 422)
        {
            use_json_format = false;
            retried_without_json = true;
            continue;
        }
        break (status, text);
    };

    if !status.is_success() {
        let lower = text.to_ascii_lowercase();
        let detail = if lower.contains("<!doctype html") || lower.contains("<html") {
            format!("Шлюз провайдера временно недоступен ({status})")
        } else {
            serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|v| {
                    v.pointer("/error/message")
                        .and_then(|m| m.as_str())
                        .map(str::to_string)
                })
                .unwrap_or_else(|| text.chars().take(300).collect())
        };

        let prefix = if status.as_u16() == 401 || status.as_u16() == 403 {
            "auth"
        } else {
            "model"
        };
        return ChatOutcome {
            content: String::new(),
            error: Some(format!("{prefix}: Модель вернула ошибку {status}: {detail}")),
        };
    }

    let parsed: serde_json::Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(e) => {
            return ChatOutcome {
                content: String::new(),
                error: Some(format!("model: Ответ модели не является JSON: {e}")),
            }
        }
    };

    let primary = extract_content_value(parsed.pointer("/choices/0/message/content"));
    let cleaned = strip_think_blocks(&primary);
    let content = if !cleaned.is_empty() {
        cleaned
    } else {
        // Reasoning models (e.g. OpenCode free models) occasionally place text in reasoning_content
        let fallback = extract_content_value(
            parsed
                .pointer("/choices/0/message/reasoning_content")
                .or_else(|| parsed.pointer("/choices/0/message/reasoning")),
        );
        strip_think_blocks(&fallback)
    };

    if content.trim().is_empty() {
        return ChatOutcome {
            content: String::new(),
            error: Some("model: Модель вернула пустой ответ.".into()),
        };
    }

    ChatOutcome { content, error: None }
}

pub async fn complete(
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: Vec<ChatMessage>,
) -> ChatOutcome {
    send_chat_completion(base_url, api_key, model, messages, true).await
}

/// Plain-text completion without JSON object formatting constraint.
pub async fn complete_plain(
    base_url: &str,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
) -> ChatOutcome {
    let mut messages = Vec::new();
    if !system_prompt.trim().is_empty() {
        messages.push(ChatMessage {
            role: "system".into(),
            content: system_prompt.to_string(),
        });
    }
    messages.push(ChatMessage {
        role: "user".into(),
        content: user_prompt.to_string(),
    });
    send_chat_completion(base_url, api_key, model, messages, false).await
}
/// Queries a provider's full model catalog (`GET /models`, with automatic `/v1/models` fallback).
pub async fn list_models(base_url: &str, api_key: &str) -> Result<Vec<String>, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let key = api_key.trim();

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .connect_timeout(std::time::Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
    {
        Ok(c) => c,
        Err(e) => return Err(format!("Не удалось создать HTTP-клиент: {e}")),
    };

    let mut candidates = vec![format!("{trimmed}/models")];
    if !trimmed.ends_with("/v1") && !trimmed.ends_with("/v1beta") {
        candidates.push(format!("{trimmed}/v1/models"));
    }

    let mut last_err = String::from("Не удалось получить список моделей");
    for candidate in candidates {
        let parsed_url = match reqwest::Url::parse(&candidate) {
            Ok(u) => u,
            Err(e) => return Err(format!("Некорректный адрес: {e}")),
        };
        let native_gemini = parsed_url.host_str() == Some("generativelanguage.googleapis.com")
            && matches!(parsed_url.path(), "/v1/models" | "/v1beta/models");
        let mut req = apply_provider_headers(client.get(parsed_url), &candidate);
        if !key.is_empty() {
            req = if native_gemini {
                req.header("x-goog-api-key", key)
            } else {
                req.bearer_auth(key)
            };
        }

        let response = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                last_err = format!("Ошибка сети: {e}");
                continue;
            }
        };
        if !response.status().is_success() {
            last_err = format!("Статус ответа: {}", response.status());
            continue;
        }
        let parsed: serde_json::Value = match response.json().await {
            Ok(v) => v,
            Err(e) => {
                last_err = format!("Ошибка парсинга списка моделей: {e}");
                continue;
            }
        };
        let models = catalog_models(&parsed);
        if !models.is_empty() {
            return Ok(models);
        }
        return Ok(Vec::new());
    }

    Err(last_err)
}

fn catalog_models(parsed: &serde_json::Value) -> Vec<String> {
    let items: Option<&Vec<serde_json::Value>> = parsed
        .get("data")
        .and_then(|v| v.as_array().or_else(|| v.get("models").and_then(|m| m.as_array())))
        .or_else(|| parsed.get("models").and_then(|v| v.as_array()))
        .or_else(|| parsed.as_array());

    let Some(items) = items else {
        return Vec::new();
    };

    let mut models: Vec<String> = items
        .iter()
        .filter_map(|item| {
            if let Some(s) = item.as_str() {
                return Some((s, false));
            }
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                return Some((id, false));
            }
            if let Some(model) = item.get("model").and_then(|v| v.as_str()) {
                return Some((model, false));
            }
            if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                return Some((name, true));
            }
            None
        })
        .map(|(raw, strip_prefix)| {
            let trimmed = raw.trim();
            if strip_prefix {
                trimmed.strip_prefix("models/").unwrap_or(trimmed).trim()
            } else {
                trimmed
            }
        })
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .collect();
    models.sort_unstable();
    models.dedup();
    models
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLocalGateway {
    pub name: String,
    pub base_url: String,
    pub models: Vec<String>,
}

/// Probes common local OpenAI-compatible AI aggregators/gateways in parallel
/// (OmniRoute, CLIProxyAPI, 9Router, Ollama, LM Studio) with a fast 700ms timeout.
#[tauri::command]
pub async fn providers_discover_local() -> Vec<DiscoveredLocalGateway> {
    let probes: Vec<(&'static str, &'static str)> = vec![
        ("OmniRoute / 9Router", "http://127.0.0.1:20128/v1"),
        ("CLIProxyAPI", "http://127.0.0.1:8317/v1"),
        ("Ollama", "http://127.0.0.1:11434/v1"),
        ("LM Studio", "http://127.0.0.1:1234/v1"),
        ("Local Gateway (3000)", "http://127.0.0.1:3000/v1"),
        ("Local Gateway (8080)", "http://127.0.0.1:8080/v1"),
    ];

    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(800))
        .connect_timeout(Duration::from_millis(450))
        .redirect(reqwest::redirect::Policy::none())
        .build()
    else {
        return Vec::new();
    };

    let mut handles = Vec::with_capacity(probes.len());
    for (name, base_url) in probes {
        let client = client.clone();
        handles.push(tokio::spawn(async move {
            let url = format!("{base_url}/models");
            let resp = client.get(&url).send().await.ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let parsed: serde_json::Value = resp.json().await.ok()?;
            let models = catalog_models(&parsed);
            if models.is_empty() {
                return None;
            }
            Some(DiscoveredLocalGateway {
                name: name.to_string(),
                base_url: base_url.to_string(),
                models,
            })
        }));
    }

    let mut found = Vec::new();
    for handle in handles {
        if let Ok(Some(gw)) = handle.await {
            found.push(gw);
        }
    }
    found
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelLatency {
    pub id: String,
    pub latency_ms: Option<u64>,
    pub samples: u32,
    pub error: Option<String>,
}

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const PROBE_MAX_MODELS: usize = 24;
const PROBE_CONCURRENCY: usize = 4;
const PROBE_SAMPLES: u32 = 2;

async fn probe_once(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    model: &str,
    stream_response: bool,
) -> Result<u64, String> {
    let mut request = apply_provider_headers(
        client
            .post(url)
            .header("Content-Type", "application/json")
            .json(&serde_json::json!({
                "model": model,
                "messages": [{"role": "user", "content": "Reply with OK."}],
                "max_tokens": 4,
                "stream": stream_response,
            })),
        url,
    );
    if !key.trim().is_empty() {
        request = request.bearer_auth(key.trim());
    }
    let started = Instant::now();
    let response = request.send().await.map_err(|_| "probe_failed".to_string())?;
    if !response.status().is_success() {
        return Err(format!("http_{}", response.status().as_u16()));
    }
    if stream_response {
        let mut body = response.bytes_stream();
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|_| "probe_failed".to_string())?;
            if !chunk.is_empty() {
                return Ok(started.elapsed().as_millis().max(1) as u64);
            }
        }
        return Err("empty_response".into());
    }
    let bytes = response.bytes().await.map_err(|_| "probe_failed".to_string())?;
    if bytes.is_empty() {
        return Err("empty_response".into());
    }
    Ok(started.elapsed().as_millis().max(1) as u64)
}

async fn probe_model(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    model: &str,
    samples: u32,
) -> ModelLatency {
    let mut times = Vec::new();
    let mut last_error = None;
    for _ in 0..samples {
        match probe_once(client, url, key, model, true).await {
            Ok(ms) => times.push(ms),
            Err(error) if error.starts_with("http_400") || error.starts_with("http_422") => {
                match probe_once(client, url, key, model, false).await {
                    Ok(ms) => times.push(ms),
                    Err(fallback_error) => last_error = Some(fallback_error),
                }
            }
            Err(error) => last_error = Some(error),
        }
    }
    let latency_ms = if times.is_empty() {
        None
    } else {
        Some(times.iter().sum::<u64>() / times.len() as u64)
    };
    ModelLatency {
        id: model.to_owned(),
        latency_ms,
        samples: times.len() as u32,
        error: if latency_ms.is_some() { None } else { last_error },
    }
}

pub async fn probe_models(
    base_url: &str,
    api_key: &str,
    models: Vec<String>,
    samples: Option<u32>,
) -> Vec<ModelLatency> {
    let mut seen = HashSet::new();
    let ids: Vec<String> = models
        .into_iter()
        .map(|id| id.trim().to_owned())
        .filter(|id| {
            !id.is_empty()
                && id.len() <= 256
                && !id.chars().any(char::is_control)
                && seen.insert(id.clone())
        })
        .take(PROBE_MAX_MODELS)
        .collect();
    let samples = samples.unwrap_or(PROBE_SAMPLES).clamp(1, 3);
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(PROBE_TIMEOUT)
        .connect_timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build();
    let client = match client {
        Ok(client) => client,
        Err(_) => {
            return ids
                .into_iter()
                .map(|id| ModelLatency {
                    id,
                    latency_ms: None,
                    samples: 0,
                    error: Some("client_error".into()),
                })
                .collect()
        }
    };
    let futures = ids.into_iter().enumerate().map(|(index, id)| {
        let client = client.clone();
        let url = url.clone();
        let key = api_key.to_owned();
        async move { (index, probe_model(&client, &url, &key, &id, samples).await) }
    });
    let mut probed = stream::iter(futures)
        .buffer_unordered(PROBE_CONCURRENCY)
        .collect::<Vec<_>>()
        .await;
    probed.sort_by_key(|(index, _)| *index);
    probed.into_iter().map(|(_, latency)| latency).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_empty_key_fails_before_any_request_is_made() {
        // Pointing at a port nothing listens on proves no request was attempted.
        let outcome = complete("http://127.0.0.1:1", "  ", "gpt-4o-mini", vec![]).await;

        assert!(outcome.content.is_empty());
        assert!(outcome.error.unwrap().contains("API-ключ"));
    }

    #[tokio::test]
    async fn an_unreachable_endpoint_is_reported_not_hidden() {
        let outcome = complete("http://127.0.0.1:1", "sk-test", "gpt-4o-mini", vec![]).await;

        let error = outcome.error.expect("an unreachable host must be reported");
        assert!(outcome.content.is_empty());
        assert!(!error.is_empty());
    }

    #[test]
    fn the_chat_message_serialises_to_the_openai_shape() {
        let json = serde_json::to_string(&ChatMessage {
            role: "user".into(),
            content: "привет".into(),
        })
        .unwrap();

        assert!(json.contains("\"role\":\"user\""));
        assert!(json.contains("\"content\":\"привет\""));
    }

    #[test]
    fn catalogs_normalize_native_names_but_preserve_openai_ids() {
        let openai = serde_json::json!({"data": [
            {"id":" o3 "}, {"id":"models/custom"}, {"id":"o3"}, {"id":" "}, {}
        ]});
        assert_eq!(catalog_models(&openai), ["models/custom", "o3"]);
        let gemini = serde_json::json!({"models": [
            {"name":"models/gemini-pro"}, {"name":"models/"}, {"name":"gemini-pro"}
        ]});
        assert_eq!(catalog_models(&gemini), ["gemini-pro"]);
    }

    #[tokio::test]
    async fn list_models_unreachable_endpoint_fails_gracefully() {
        let res = list_models("http://127.0.0.1:1", "sk-test").await;
        assert!(res.is_err());
    }

    #[tokio::test]
    async fn probe_models_reports_unreachable_without_panicking() {
        let result = probe_models("http://127.0.0.1:1", "", vec!["test-model".into()], Some(1)).await;
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].id, "test-model");
        assert!(result[0].latency_ms.is_none());
        assert_eq!(result[0].samples, 0);
        assert!(result[0].error.is_some());
    }

    #[test]
    fn probe_candidates_are_unique_trimmed_and_bounded() {
        let ids: Vec<String> = (0..30).map(|index| format!("model-{index}")).collect();
        let mut seen = HashSet::new();
        let bounded: Vec<String> = ids
            .into_iter()
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty() && seen.insert(id.clone()))
            .take(PROBE_MAX_MODELS)
            .collect();
        assert_eq!(bounded.len(), PROBE_MAX_MODELS);
    }

    #[test]
    fn detects_opencode_hosts_for_session_header() {
        assert!(requires_opencode_session("https://opencode.ai/zen/v1/chat/completions"));
        assert!(requires_opencode_session("https://api.opencode.ai/v1/chat/completions"));
        assert!(requires_opencode_session("https://OPENCODE.AI/go/v1/models"));
        assert!(!requires_opencode_session("https://notopencode.ai/v1/chat/completions"));
        assert!(!requires_opencode_session("https://api.openai.com/v1/chat/completions"));
        assert!(!requires_opencode_session("not-a-url"));
    }

    #[test]
    fn extracts_string_and_multipart_message_content() {
        assert_eq!(
            extract_content_value(Some(&serde_json::json!("hello"))),
            "hello"
        );
        assert_eq!(
            extract_content_value(Some(&serde_json::json!([
                {"type": "text", "text": "part 1 "},
                {"type": "text", "text": "part 2"}
            ]))),
            "part 1 part 2"
        );
        assert_eq!(extract_content_value(None), "");
    }
}
