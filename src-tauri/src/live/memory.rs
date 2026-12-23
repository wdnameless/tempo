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
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub mirror_to_own_bank: bool,
    #[serde(default)]
    pub additional_banks: Vec<String>,
    #[serde(default)]
    pub recall_only_banks: Vec<String>,
    #[serde(default)]
    pub recall_budget: String,
    #[serde(default)]
    pub memory_budget: usize,
}

/// Parses comma/semicolon-separated Hindsight bank IDs, keeping only valid unique IDs.
pub fn parse_bank_list(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for part in raw.split([',', ';', '\n']) {
        if let Ok(valid) = validate_bank_id(part) {
            if !out.iter().any(|existing| existing == &valid) {
                out.push(valid);
            }
        }
    }
    out
}

impl HindsightConfig {
    pub fn from_settings(s: &super::types::LiveSettings) -> Self {
        let enabled = s.hindsight_enabled || s.memory_provider.eq_ignore_ascii_case("hindsight");
        Self {
            enabled,
            base_url: s.hindsight_base_url.clone(),
            bank_id: s.hindsight_bank_id.clone(),
            auto_recall: !s.private_mode && s.hindsight_auto_recall,
            auto_retain: !s.private_mode && s.hindsight_auto_retain,
            mode: s.hindsight_mode.clone(),
            mirror_to_own_bank: s.hindsight_mirror_to_own_bank,
            additional_banks: parse_bank_list(&s.hindsight_additional_banks),
            recall_only_banks: parse_bank_list(&s.hindsight_recall_only_banks),
            recall_budget: if s.hindsight_recall_budget.trim().is_empty() {
                "mid".into()
            } else {
                s.hindsight_recall_budget.clone()
            },
            memory_budget: (s.memory_budget as usize).clamp(400, 12_000),
        }
    }

    /// Ordered writable banks: primary `bank_id` followed by unique `additional_banks`.
    pub fn write_banks(&self) -> Vec<String> {
        let mut banks = Vec::new();
        if let Ok(primary) = validate_bank_id(&self.bank_id) {
            banks.push(primary);
        }
        for extra in &self.additional_banks {
            if !banks.iter().any(|b| b == extra) {
                banks.push(extra.clone());
            }
        }
        banks
    }

    /// Ordered recall banks: writable banks first, then unique `recall_only_banks`.
    pub fn recall_banks(&self) -> Vec<String> {
        let mut banks = self.write_banks();
        for ro in &self.recall_only_banks {
            if !banks.iter().any(|b| b == ro) {
                banks.push(ro.clone());
            }
        }
        banks
    }
}

impl Default for HindsightConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            base_url: "http://127.0.0.1:8888".into(),
            bank_id: "main".into(),
            auto_recall: true,
            auto_retain: true,
            mode: "local_external".into(),
            mirror_to_own_bank: false,
            additional_banks: Vec::new(),
            recall_only_banks: Vec::new(),
            recall_budget: "mid".into(),
            memory_budget: 2200,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CustomMemoryConfig {
    pub enabled: bool,
    pub base_url: String,
    pub recall_path: String,
    pub retain_path: String,
    pub health_path: String,
    pub auto_recall: bool,
    pub auto_retain: bool,
    pub memory_budget: usize,
}

impl CustomMemoryConfig {
    pub fn from_settings(s: &super::types::LiveSettings) -> Self {
        Self {
            enabled: s.memory_provider.eq_ignore_ascii_case("custom")
                && !s.custom_memory_url.trim().is_empty(),
            base_url: s.custom_memory_url.clone(),
            recall_path: if s.custom_memory_recall_path.trim().is_empty() {
                "/recall".into()
            } else {
                s.custom_memory_recall_path.clone()
            },
            retain_path: if s.custom_memory_retain_path.trim().is_empty() {
                "/retain".into()
            } else {
                s.custom_memory_retain_path.clone()
            },
            health_path: if s.custom_memory_health_path.trim().is_empty() {
                "/health".into()
            } else {
                s.custom_memory_health_path.clone()
            },
            auto_recall: !s.private_mode && s.hindsight_auto_recall,
            auto_retain: !s.private_mode && s.hindsight_auto_retain,
            memory_budget: (s.memory_budget as usize).clamp(400, 12_000),
        }
    }
}

/// Validates and joins a custom HTTP memory endpoint URL.
pub fn build_custom_url(base_url: &str, path: &str) -> Result<String, String> {
    let clean_base = base_url.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(clean_base).map_err(|_| "invalid_memory_url".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("invalid_memory_scheme".into());
    }
    let clean_path = path.trim().trim_start_matches('/');
    if clean_path.is_empty() {
        Ok(clean_base.to_string())
    } else {
        Ok(format!("{clean_base}/{clean_path}"))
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

/// Stores a new memory fact/event into Hindsight (`POST .../memories/retain`),
/// writing to primary `bank_id` and any configured `additional_banks` (never `recall_only_banks`).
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
    let banks = cfg.write_banks();
    if banks.is_empty() {
        return Err("invalid_hindsight_bank_id".into());
    }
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
    let mut primary_resp = None;
    let mut written_banks = Vec::new();
    for (idx, bank_id) in banks.iter().enumerate() {
        let url = build_bank_url(&cfg.base_url, bank_id, "memories/retain")?;
        let resp = attach_auth(client.post(&url).json(&body), api_key)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    "hindsight_timeout".to_string()
                } else {
                    "hindsight_unreachable".to_string()
                }
            });
        match resp {
            Ok(r) if r.status().is_success() => {
                let text = r.text().await.unwrap_or_default();
                let parsed =
                    serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({ "status": "ok" }));
                if primary_resp.is_none() {
                    primary_resp = Some(parsed);
                }
                written_banks.push(bank_id.clone());
            }
            Ok(r) => {
                if idx == 0 {
                    return Err(format!("hindsight_http_{}", r.status().as_u16()));
                }
            }
            Err(e) => {
                if idx == 0 {
                    return Err(e);
                }
            }
        }
    }
    Ok(json!({
        "ok": true,
        "bankId": cfg.bank_id,
        "writtenBanks": written_banks,
        "response": primary_resp.unwrap_or_else(|| json!({ "status": "ok" })),
    }))
}

/// Recalls relevant memories from Hindsight (`POST .../memories/recall`) across
/// primary, additional, and recall-only banks in priority order.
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
    let effective_budget = budget
        .filter(|b| !b.trim().is_empty())
        .unwrap_or_else(|| {
            if cfg.recall_budget.trim().is_empty() {
                "mid"
            } else {
                cfg.recall_budget.as_str()
            }
        });
    let budget_val = match effective_budget.trim().to_lowercase().as_str() {
        "low" => "low",
        "high" => "high",
        _ => "mid",
    };
    let banks = cfg.recall_banks();
    if banks.is_empty() {
        return Err("invalid_hindsight_bank_id".into());
    }
    let client = build_client(RECALL_TIMEOUT)?;
    let body = json!({
        "query": trimmed,
        "budget": budget_val,
    });
    let mut merged: Vec<HindsightMemoryItem> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (idx, bank_id) in banks.iter().enumerate() {
        let url = build_bank_url(&cfg.base_url, bank_id, "memories/recall")?;
        let resp = attach_auth(client.post(&url).json(&body), api_key)
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    "hindsight_timeout".to_string()
                } else {
                    "hindsight_unreachable".to_string()
                }
            });
        match resp {
            Ok(r) if r.status().is_success() => {
                let text = r.text().await.unwrap_or_default();
                if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
                    for item in extract_recalled_items(&parsed) {
                        let key = item.text.trim().to_lowercase();
                        if seen.insert(key) {
                            merged.push(item);
                        }
                    }
                } else if idx == 0 {
                    return Err("hindsight_invalid_json".to_string());
                }
            }
            Ok(r) => {
                if idx == 0 {
                    return Err(format!("hindsight_http_{}", r.status().as_u16()));
                }
            }
            Err(e) => {
                if idx == 0 {
                    return Err(e);
                }
            }
        }
    }
    Ok(merged)
}

/// Checks connectivity of a Custom HTTP memory provider.
pub async fn custom_check_health(
    cfg: &CustomMemoryConfig,
    api_key: Option<&str>,
) -> Result<HindsightStats, String> {
    let url = build_custom_url(&cfg.base_url, &cfg.health_path)?;
    let client = build_client(RECALL_TIMEOUT)?;
    let resp = attach_auth(client.get(&url), api_key)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "custom_memory_timeout".to_string()
            } else {
                "custom_memory_unreachable".to_string()
            }
        })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("custom_memory_http_{}", status.as_u16()));
    }
    let raw = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({ "raw": text }));
    Ok(HindsightStats {
        ok: true,
        bank_id: "custom".into(),
        base_url: cfg.base_url.clone(),
        raw,
    })
}

/// Recalls memories from a Custom HTTP memory provider (`POST {base_url}{recall_path}`).
pub async fn custom_recall(
    cfg: &CustomMemoryConfig,
    api_key: Option<&str>,
    query: &str,
    budget: Option<&str>,
) -> Result<Vec<HindsightMemoryItem>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("empty_recall_query".into());
    }
    let url = build_custom_url(&cfg.base_url, &cfg.recall_path)?;
    let client = build_client(RECALL_TIMEOUT)?;
    let resp = attach_auth(
        client.post(&url).json(&json!({
            "query": trimmed,
            "budget": budget.unwrap_or("mid"),
        })),
        api_key,
    )
    .send()
    .await
    .map_err(|e| {
        if e.is_timeout() {
            "custom_memory_timeout".to_string()
        } else {
            "custom_memory_unreachable".to_string()
        }
    })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("custom_memory_http_{}", status.as_u16()));
    }
    let parsed: Value =
        serde_json::from_str(&text).map_err(|_| "custom_memory_invalid_json".to_string())?;
    Ok(extract_recalled_items(&parsed))
}

/// Stores a memory item in a Custom HTTP memory provider (`POST {base_url}{retain_path}`).
pub async fn custom_retain(
    cfg: &CustomMemoryConfig,
    api_key: Option<&str>,
    content: &str,
    tags: &[String],
    context: Option<&str>,
) -> Result<Value, String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("empty_memory_content".into());
    }
    let url = build_custom_url(&cfg.base_url, &cfg.retain_path)?;
    let client = build_client(RETAIN_TIMEOUT)?;
    let resp = attach_auth(
        client.post(&url).json(&json!({
            "content": trimmed,
            "tags": tags,
            "context": context.unwrap_or("tempo-live"),
        })),
        api_key,
    )
    .send()
    .await
    .map_err(|e| {
        if e.is_timeout() {
            "custom_memory_timeout".to_string()
        } else {
            "custom_memory_unreachable".to_string()
        }
    })?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("custom_memory_http_{}", status.as_u16()));
    }
    let parsed = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({ "status": "ok" }));
    Ok(json!({ "ok": true, "provider": "custom", "response": parsed }))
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

    #[test]
    fn parses_multi_bank_priority_and_custom_urls() {
        let s = super::super::types::LiveSettings {
            memory_provider: "hindsight".into(),
            hindsight_bank_id: "main".into(),
            hindsight_additional_banks: "work, main, ../bad, research".into(),
            hindsight_recall_only_banks: "archive, work, notes".into(),
            memory_budget: 2200,
            ..Default::default()
        };
        let cfg = HindsightConfig::from_settings(&s);
        assert!(cfg.enabled);
        assert_eq!(cfg.write_banks(), vec!["main", "work", "research"]);
        assert_eq!(
            cfg.recall_banks(),
            vec!["main", "work", "research", "archive", "notes"]
        );
        assert_eq!(
            build_custom_url("https://memory.example.com/", "/recall").unwrap(),
            "https://memory.example.com/recall"
        );
        assert!(build_custom_url("ftp://bad.host", "/recall").is_err());
    }
}
