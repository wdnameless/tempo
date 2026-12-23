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
        Some(raw) => {
            let cleaned = raw
                .strip_prefix("Bearer ")
                .or_else(|| raw.strip_prefix("bearer "))
                .or_else(|| raw.strip_prefix("BEARER "))
                .unwrap_or(raw)
                .trim();
            if cleaned.is_empty() {
                req
            } else {
                req.bearer_auth(cleaned)
            }
        }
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

/// Checks connectivity and bank statistics (`GET /v1/default/banks/{bank_id}/stats`),
/// falling back to `/health` or a lightweight recall probe for Hindsight deployments
/// behind reverse proxies where `/stats` is disabled or mapped differently.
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
    if status.is_success() {
        let raw = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| json!({ "raw": text }));
        return Ok(HindsightStats {
            ok: true,
            bank_id: cfg.bank_id.clone(),
            base_url: cfg.base_url.clone(),
            raw,
        });
    }
    if matches!(status.as_u16(), 404 | 405) {
        if let Ok(health_url) = build_custom_url(&cfg.base_url, "/health") {
            if let Ok(h_resp) = attach_auth(client.get(&health_url), api_key).send().await {
                if h_resp.status().is_success() {
                    let h_text = h_resp.text().await.unwrap_or_default();
                    let raw = serde_json::from_str::<Value>(&h_text)
                        .unwrap_or_else(|_| json!({ "health": h_text }));
                    return Ok(HindsightStats {
                        ok: true,
                        bank_id: cfg.bank_id.clone(),
                        base_url: cfg.base_url.clone(),
                        raw,
                    });
                }
            }
        }
        if let Ok(items) = recall(cfg, api_key, "ping", Some("low")).await {
            return Ok(HindsightStats {
                ok: true,
                bank_id: cfg.bank_id.clone(),
                base_url: cfg.base_url.clone(),
                raw: json!({ "probe": "recall", "items": items.len() }),
            });
        }
    }
    Err(format!("hindsight_http_{}", status.as_u16()))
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

/// Parsed external or local memory configuration imported from Hermes or a config/memory file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportedMemoryConfig {
    pub provider: String,
    pub source: String,
    pub base_url: Option<String>,
    pub bank_id: Option<String>,
    pub api_key: Option<String>,
    pub local_file_path: Option<String>,
    pub recall_budget: Option<String>,
}

fn normalize_hindsight_url(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == ',')
        .trim_end_matches('/');
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return None;
    }
    let stripped = trimmed
        .strip_suffix("/mcp")
        .or_else(|| trimmed.strip_suffix("/v1"))
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    reqwest::Url::parse(stripped).ok()?;
    Some(stripped.to_string())
}

fn strip_quotes(raw: &str) -> String {
    raw.trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .trim()
        .to_string()
}

/// Parses Hindsight URL, Bearer key, and bank ID from YAML, TOML, JSON, or `.env` text.
pub fn parse_hindsight_config_text(content: &str) -> (Option<String>, Option<String>, Option<String>, Option<String>) {
    let mut url: Option<String> = None;
    let mut key: Option<String> = None;
    let mut bank: Option<String> = None;
    let mut budget: Option<String> = None;

    // 1. JSON support
    if let Ok(v) = serde_json::from_str::<Value>(content) {
        let hs = v.get("hindsight").unwrap_or(&v);
        if let Some(u) = hs
            .get("api_url")
            .or_else(|| hs.get("apiUrl"))
            .or_else(|| hs.get("base_url"))
            .or_else(|| hs.get("baseUrl"))
            .or_else(|| hs.get("url"))
            .and_then(Value::as_str)
            .and_then(normalize_hindsight_url)
        {
            url = Some(u);
        }
        if let Some(k) = hs
            .get("api_key")
            .or_else(|| hs.get("apiKey"))
            .or_else(|| hs.get("token"))
            .and_then(Value::as_str)
            .map(strip_quotes)
            .filter(|s| !s.is_empty())
        {
            key = Some(k);
        }
        if let Some(b) = hs
            .get("bank_id")
            .or_else(|| hs.get("bankId"))
            .and_then(Value::as_str)
            .and_then(|s| validate_bank_id(s).ok())
        {
            bank = Some(b);
        }
        if let Some(rb) = hs
            .get("recall_budget")
            .or_else(|| hs.get("recallBudget"))
            .and_then(Value::as_str)
        {
            budget = Some(rb.trim().to_ascii_lowercase());
        }
        if url.is_some() || key.is_some() || bank.is_some() {
            return (url, key, bank, budget);
        }
    }

    // 2. Line-oriented YAML / TOML / `.env` parser (handles Hermes `mcp_servers.hindsight`
    //    with `mcp-remote <url>` + `Authorization=Bearer <token>` as well as `HINDSIGHT_*` keys).
    let mut in_hindsight_block = false;
    let mut hindsight_indent: usize = 0;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = raw_line.len() - raw_line.trim_start().len();

        if in_hindsight_block && indent <= hindsight_indent && !trimmed.starts_with('-') {
            in_hindsight_block = false;
        }
        if trimmed == "hindsight:" || trimmed == "[hindsight]" || trimmed.ends_with(".hindsight]") {
            in_hindsight_block = true;
            hindsight_indent = indent;
            continue;
        }

        // Direct env/key=value or yaml key: value matches
        let lower = trimmed.to_ascii_lowercase();
        if let Some(rest) = trimmed
            .strip_prefix("HINDSIGHT_API_URL=")
            .or_else(|| trimmed.strip_prefix("HINDSIGHT_BASE_URL="))
            .or_else(|| trimmed.strip_prefix("HINDSIGHT_URL="))
        {
            if let Some(u) = normalize_hindsight_url(rest) {
                url = Some(u);
            }
            continue;
        }
        if let Some(rest) = trimmed
            .strip_prefix("HINDSIGHT_API_KEY=")
            .or_else(|| trimmed.strip_prefix("HINDSIGHT_TOKEN="))
        {
            let k = strip_quotes(rest);
            if !k.is_empty() {
                key = Some(k);
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("HINDSIGHT_BANK_ID=") {
            if let Ok(b) = validate_bank_id(&strip_quotes(rest)) {
                bank = Some(b);
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("HINDSIGHT_RECALL_BUDGET=") {
            budget = Some(strip_quotes(rest).to_ascii_lowercase());
            continue;
        }

        // Inside a `hindsight:` YAML / `[hindsight]` TOML block:
        if in_hindsight_block {
            // Hermes `mcp-remote` list item URL: `- https://memory..../mcp`
            let item = trimmed.trim_start_matches('-').trim();
            if url.is_none() && (item.starts_with("http://") || item.starts_with("https://")) {
                if let Some(u) = normalize_hindsight_url(item) {
                    url = Some(u);
                }
                continue;
            }
            // Hermes `Authorization=Bearer <token>` or `Authorization: Bearer <token>`
            if let Some(idx) = item.to_ascii_lowercase().find("bearer ") {
                let candidate = strip_quotes(&item[idx + 7..]);
                if !candidate.is_empty() {
                    key = Some(candidate);
                }
                continue;
            }
            if let Some((k_part, v_part)) = item.split_once(':').or_else(|| item.split_once('=')) {
                let k_norm = k_part.trim().to_ascii_lowercase();
                let v_clean = strip_quotes(v_part);
                match k_norm.as_str() {
                    "api_url" | "base_url" | "url" => {
                        if let Some(u) = normalize_hindsight_url(&v_clean) {
                            url = Some(u);
                        }
                    }
                    "api_key" | "token" => {
                        if !v_clean.is_empty() {
                            key = Some(v_clean);
                        }
                    }
                    "bank_id" | "bank" => {
                        if let Ok(b) = validate_bank_id(&v_clean) {
                            bank = Some(b);
                        }
                    }
                    "recall_budget" | "budget" => {
                        if matches!(v_clean.to_ascii_lowercase().as_str(), "low" | "mid" | "high") {
                            budget = Some(v_clean.to_ascii_lowercase());
                        }
                    }
                    _ => {}
                }
            }
        } else if lower.contains("hindsight") && lower.contains("http") {
            for word in trimmed.split_whitespace() {
                if let Some(u) = normalize_hindsight_url(word) {
                    if url.is_none() {
                        url = Some(u);
                    }
                }
            }
        }
    }

    (url, key, bank, budget)
}

/// Safely reads a local memory markdown/text file bounded to `max_chars`.
pub fn read_local_memory_file(path: &str, max_chars: usize) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("empty_memory_file_path".into());
    }
    let p = std::path::Path::new(trimmed);
    let file_name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if file_name == ".env"
        || file_name.starts_with(".env.")
        || file_name.ends_with(".key")
        || file_name.ends_with(".pem")
    {
        return Err("refused_secret_file_as_memory".into());
    }
    let raw = std::fs::read_to_string(p).map_err(|e| format!("memory_file_read_failed: {e}"))?;
    let trimmed_body = raw.trim();
    if trimmed_body.is_empty() {
        return Err("memory_file_empty".into());
    }
    Ok(bound_text(trimmed_body, max_chars.clamp(400, 12_000)))
}

/// Formats a local memory file (`MEMORY.md` etc.) as a bounded prompt section.
pub fn format_local_memory_for_prompt(path: &str, content: &str, max_chars: usize) -> Option<String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return None;
    }
    let name = std::path::Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("memory");
    let body = bound_text(trimmed, max_chars.clamp(400, 12_000));
    Some(format!(
        "\n\nПодключённая база знаний / файл памяти ({name}; используй как верифицированный контекст):\n{body}\n"
    ))
}

/// Imports external Hindsight config from Hermes (`~/.hermes/config.yaml` + `.env`)
/// or from a user-selected config/memory file path.
pub fn import_memory_config(path: Option<&str>) -> Result<ImportedMemoryConfig, String> {
    if let Some(raw_path) = path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = std::path::Path::new(raw_path);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if matches!(ext.as_str(), "md" | "txt") {
            let _ = read_local_memory_file(raw_path, 4000)?;
            return Ok(ImportedMemoryConfig {
                provider: "local_file".into(),
                source: raw_path.to_string(),
                base_url: None,
                bank_id: None,
                api_key: None,
                local_file_path: Some(raw_path.to_string()),
                recall_budget: None,
            });
        }
        let body = std::fs::read_to_string(p).map_err(|e| format!("config_read_failed: {e}"))?;
        let (url, key, bank, budget) = parse_hindsight_config_text(&body);
        if url.is_none() && key.is_none() && bank.is_none() {
            return Err("no_hindsight_config_found_in_file".into());
        }
        return Ok(ImportedMemoryConfig {
            provider: "hindsight".into(),
            source: raw_path.to_string(),
            base_url: url,
            bank_id: bank.or_else(|| Some("main".into())),
            api_key: key,
            local_file_path: None,
            recall_budget: budget,
        });
    }

    // Auto-discover Hermes config on this machine (`~/.hermes/config.yaml`, `~/.hermes/.env`, `~/.hindsight/config.toml`).
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(std::path::PathBuf::from)
        .map_err(|_| "home_dir_not_found".to_string())?;
    let candidates = [
        home.join(".hermes").join("config.yaml"),
        home.join(".hermes").join(".env"),
        home.join(".hindsight").join("config.toml"),
    ];
    let mut url: Option<String> = None;
    let mut key: Option<String> = None;
    let mut bank: Option<String> = None;
    let mut budget: Option<String> = None;
    let mut sources: Vec<String> = Vec::new();

    for cand in &candidates {
        if let Ok(body) = std::fs::read_to_string(cand) {
            let (u, k, b, rb) = parse_hindsight_config_text(&body);
            let mut hit = false;
            if url.is_none() && u.is_some() {
                url = u;
                hit = true;
            }
            if key.is_none() && k.is_some() {
                key = k;
                hit = true;
            }
            if bank.is_none() && b.is_some() {
                bank = b;
                hit = true;
            }
            if budget.is_none() && rb.is_some() {
                budget = rb;
                hit = true;
            }
            if hit {
                sources.push(cand.display().to_string());
            }
        }
    }

    if url.is_none() && key.is_none() {
        return Err("hermes_hindsight_config_not_found".into());
    }

    Ok(ImportedMemoryConfig {
        provider: "hindsight".into(),
        source: sources.join(" + "),
        base_url: url,
        bank_id: bank.or_else(|| Some("main".into())),
        api_key: key,
        local_file_path: None,
        recall_budget: budget,
    })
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

    #[test]
    fn parses_hermes_yaml_mcp_hindsight_and_env_configs() {
        let yaml = r#"
mcp_servers:
  hindsight:
    command: cmd.exe
    args:
      - mcp-remote
      - https://memory.example.test/mcp
      - --headers
      - Authorization=Bearer hs_sec_test_token_123
memory:
  provider: hindsight
"#;
        let (url, key, bank, _) = parse_hindsight_config_text(yaml);
        assert_eq!(url.as_deref(), Some("https://memory.example.test"));
        assert_eq!(key.as_deref(), Some("hs_sec_test_token_123"));
        assert_eq!(bank, None);

        let env_txt = "HINDSIGHT_API_URL=https://hs.local:8888/\nHINDSIGHT_API_KEY=secret42\nHINDSIGHT_BANK_ID=main\n";
        let (u2, k2, b2, _) = parse_hindsight_config_text(env_txt);
        assert_eq!(u2.as_deref(), Some("https://hs.local:8888"));
        assert_eq!(k2.as_deref(), Some("secret42"));
        assert_eq!(b2.as_deref(), Some("main"));
    }
}
