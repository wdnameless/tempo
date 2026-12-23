//! Native Rust client for Hindsight persistent agent memory.
//!
//! Connects Tempo Live Agent to a user's Hindsight memory server
//! (`/v1/default/banks/{bank_id}/memories/retain`, `/memories/recall`, `/reflect`, `/stats`)
//! with OS-keyring Bearer auth, redirect protection, bounded timeouts, and
//! clean formatting for system-prompt memory injection.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::types::bound_text;

const RECALL_TIMEOUT: Duration = Duration::from_secs(8);
const RETAIN_TIMEOUT: Duration = Duration::from_secs(10);
const REFLECT_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HindsightConfig {
    pub enabled: bool,
    pub base_url: String,
    pub bank_id: String,
    pub auto_recall: bool,
    pub auto_retain: bool,
}

impl HindsightConfig {
    pub fn from_settings(s: &super::types::LiveSettings) -> Self {
        Self {
            enabled: s.hindsight_enabled,
            base_url: s.hindsight_base_url.clone(),
            bank_id: s.hindsight_bank_id.clone(),
            auto_recall: !s.private_mode && s.hindsight_auto_recall,
            auto_retain: !s.private_mode && s.hindsight_auto_retain,
        }
    }
}

impl Default for HindsightConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: "http://127.0.0.1:8888".into(),
            bank_id: "tempo-user".into(),
            auto_recall: true,
            auto_retain: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HindsightMemoryItem {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HindsightStats {
    pub ok: bool,
    pub bank_id: String,
    pub base_url: String,
    pub raw: Value,
}

/// Validates a Hindsight bank ID (`[A-Za-z0-9._:-]`, no path traversal).
pub fn validate_bank_id(bank_id: &str) -> Result<String, String> {
    let trimmed = bank_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("invalid_hindsight_bank_id".into());
    }
    if trimmed.contains("..")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
    {
        return Err("invalid_hindsight_bank_id".into());
    }
    Ok(trimmed.to_string())
}

/// Builds a validated Hindsight endpoint URL for a bank operation.
pub fn build_bank_url(base_url: &str, bank_id: &str, suffix: &str) -> Result<String, String> {
    let clean_base = base_url.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(clean_base).map_err(|_| "invalid_hindsight_url".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("invalid_hindsight_scheme".into());
    }
    let safe_bank = validate_bank_id(bank_id)?;
    let encoded_bank =
        percent_encoding::utf8_percent_encode(&safe_bank, percent_encoding::NON_ALPHANUMERIC);
    let clean_suffix = suffix.trim_start_matches('/');
    Ok(format!("{clean_base}/v1/default/banks/{encoded_bank}/{clean_suffix}"))
}

fn build_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("hindsight_client_error: {e}"))
}

fn attach_auth(req: reqwest::RequestBuilder, api_key: Option<&str>) -> reqwest::RequestBuilder {
    match api_key.map(str::trim).filter(|k| !k.is_empty()) {
        Some(k) => req.bearer_auth(k),
        None => req,
    }
}

/// Normalizes Hindsight's recall response into a compact list of memory items,
/// supporting both `{"results": [...]}` and `{"memories": [...]}` shapes.
pub fn extract_recalled_items(val: &Value) -> Vec<HindsightMemoryItem> {
    let arr = val
        .get("results")
        .or_else(|| val.get("memories"))
        .or_else(|| val.get("items"))
        .and_then(Value::as_array)
        .or_else(|| val.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items.iter().take(20) {
        if let Some(s) = item.as_str() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.push(HindsightMemoryItem {
                    text: bound_text(trimmed, 400),
                    memory_type: None,
                    score: None,
                });
            }
            continue;
        }
        let text = item
            .get("text")
            .or_else(|| item.get("content"))
            .or_else(|| item.get("fact"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if text.is_empty() {
            continue;
        }
        let memory_type = item
            .get("type")
            .or_else(|| item.get("memory_type"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let score = item
            .get("score")
            .or_else(|| item.get("relevance"))
            .and_then(Value::as_f64);
        out.push(HindsightMemoryItem {
            text: bound_text(text, 400),
            memory_type,
            score,
        });
    }
    out
}

/// Formats recalled Hindsight memories as a bounded prompt section for Live start.
pub fn format_memories_for_prompt(items: &[HindsightMemoryItem], max_chars: usize) -> Option<String> {
    if items.is_empty() {
        return None;
    }
    let mut out = String::from(
        "\n\nДолговременная память Hindsight (факты о пользователе и проектах; используй как контекст, не цитируй дословно без запроса):\n",
    );
    for item in items {
        let line = match &item.memory_type {
            Some(kind) => format!("- [{kind}] {}\n", item.text),
            None => format!("- {}\n", item.text),
        };
        if out.chars().count() + line.chars().count() > max_chars {
            break;
        }
        out.push_str(&line);
    }
    Some(out)
}

/// Checks connectivity and bank statistics (`GET /v1/default/banks/{bank_id}/stats`).
pub async fn check_stats(
    cfg: &HindsightConfig,
    api_key: Option<&str>,
) -> Result<HindsightStats, String> {
    let url = build_bank_url(&cfg.base_url, &cfg.bank_id, "stats")?;
    let client = build_client(RECALL_TIMEOUT)?;
    let resp = attach_auth(client.get(&url), api_key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "hindsight_timeout".to_string()
            } else {
                "hindsight_unreachable".to_string()
            }
        })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("hindsight_http_{}", status.as_u16()));
    }
    let raw = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({ "raw": text }));
    Ok(HindsightStats {
        ok: true,
        bank_id: cfg.bank_id.clone(),
        base_url: cfg.base_url.clone(),
        raw,
    })
}

/// Stores a new memory fact/event into Hindsight (`POST .../memories/retain`).
pub async fn retain(
    cfg: &HindsightConfig,
    api_key: Option<&str>,
    content: &str,
    tags: &[String],
    context: Option<&str>,
) -> Result<Value, String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("empty_memory_content".into());
    }
    let url = build_bank_url(&cfg.base_url, &cfg.bank_id, "memories/retain")?;
    let client = build_client(RETAIN_TIMEOUT)?;
    let mut body = json!({
        "content": trimmed,
        "items": [{
            "content": trimmed,
            "context": context.unwrap_or("tempo-live"),
            "tags": tags,
        }],
        "tags": tags,
    });
    if let Some(ctx) = context.map(str::trim).filter(|c| !c.is_empty()) {
        body["context"] = json!(ctx);
    }
    let resp = attach_auth(client.post(&url).json(&body), api_key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "hindsight_timeout".to_string()
            } else {
                "hindsight_unreachable".to_string()
            }
        })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("hindsight_http_{}", status.as_u16()));
    }
    let parsed = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({ "status": "ok" }));
    Ok(json!({
        "ok": true,
        "bankId": cfg.bank_id,
        "response": parsed,
    }))
}

/// Recalls relevant memories from Hindsight (`POST .../memories/recall`).
pub async fn recall(
    cfg: &HindsightConfig,
    api_key: Option<&str>,
    query: &str,
    budget: Option<&str>,
) -> Result<Vec<HindsightMemoryItem>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("empty_recall_query".into());
    }
    let budget_val = match budget.unwrap_or("mid").trim().to_lowercase().as_str() {
        "low" => "low",
        "high" => "high",
        _ => "mid",
    };
    let url = build_bank_url(&cfg.base_url, &cfg.bank_id, "memories/recall")?;
    let client = build_client(RECALL_TIMEOUT)?;
    let body = json!({
        "query": trimmed,
        "budget": budget_val,
    });
    let resp = attach_auth(client.post(&url).json(&body), api_key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "hindsight_timeout".to_string()
            } else {
                "hindsight_unreachable".to_string()
            }
        })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("hindsight_http_{}", status.as_u16()));
    }
    let parsed: Value =
        serde_json::from_str(&text).map_err(|_| "hindsight_invalid_json".to_string())?;
    Ok(extract_recalled_items(&parsed))
}

/// Runs higher-order reflection over Hindsight's memory graph (`POST .../reflect`).
pub async fn reflect(
    cfg: &HindsightConfig,
    api_key: Option<&str>,
    prompt: &str,
    budget: Option<&str>,
) -> Result<String, String> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return Err("empty_reflect_prompt".into());
    }
    let budget_val = match budget.unwrap_or("mid").trim().to_lowercase().as_str() {
        "low" => "low",
        "high" => "high",
        _ => "mid",
    };
    let url = build_bank_url(&cfg.base_url, &cfg.bank_id, "reflect")?;
    let client = build_client(REFLECT_TIMEOUT)?;
    let body = json!({
        "prompt": trimmed,
        "query": trimmed,
        "budget": budget_val,
    });
    let resp = attach_auth(client.post(&url).json(&body), api_key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "hindsight_timeout".to_string()
            } else {
                "hindsight_unreachable".to_string()
            }
        })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("hindsight_http_{}", status.as_u16()));
    }
    let parsed: Value =
        serde_json::from_str(&text).map_err(|_| "hindsight_invalid_json".to_string())?;
    let answer = parsed
        .get("text")
        .or_else(|| parsed.get("answer"))
        .or_else(|| parsed.get("reflection"))
        .or_else(|| parsed.get("content"))
        .and_then(Value::as_str)
        .unwrap_or(&text);
    Ok(bound_text(answer, 2400))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_bank_id_and_builds_safe_urls() {
        assert_eq!(validate_bank_id("tempo-user:main").unwrap(), "tempo-user:main");
        assert!(validate_bank_id("../escape").is_err());
        assert!(validate_bank_id("bad/slash").is_err());
        assert!(validate_bank_id("   ").is_err());

        let u = build_bank_url("http://127.0.0.1:8888/", "user-1", "memories/recall").unwrap();
        assert_eq!(u, "http://127.0.0.1:8888/v1/default/banks/user%2D1/memories/recall");
        assert!(build_bank_url("ftp://localhost:8888", "user-1", "stats").is_err());
    }

    #[test]
    fn extracts_and_formats_recalled_memories() {
        let payload = json!({
            "results": [
                { "text": "User builds Tempo in Rust + Tauri", "type": "world", "score": 0.94 },
                { "content": "Prefers clippy strict lint", "memory_type": "preference" },
                "Plain string memory"
            ]
        });
        let items = extract_recalled_items(&payload);
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].memory_type.as_deref(), Some("world"));
        assert_eq!(items[1].text, "Prefers clippy strict lint");
        assert_eq!(items[2].text, "Plain string memory");

        let block = format_memories_for_prompt(&items, 1200).unwrap();
        assert!(block.contains("Hindsight"));
        assert!(block.contains("[world] User builds Tempo"));
    }
}
