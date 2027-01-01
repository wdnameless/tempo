//! Local Self-Learning & Adaptive User Profile for Tempo Live Agent.
//!
//! Learns continuously from user conversations with zero latency impact on the
//! voice hot path:
//! 1. **Real-time heuristic detector** (`detect_realtime_learning`): captures
//!    immediate style preferences and behavior corrections mid-session ("отвечай
//!    короче", "не создавай новый чат", "используй Helium вместо Chrome").
//! 2. **Post-session background distiller** (`learn_from_session_turns`): after
//!    each conversation ends, asynchronously extracts durable preferences,
//!    workflows, tool habits, and corrections using the user's connected LLM
//!    (falling back to local heuristics offline) and persists them to
//!    `<app_data_dir>/live_adaptive_profile.json`.
//! 3. **Built-in local recall/retain**: powers `memory_recall` and `memory_retain`
//!    out of the box even when no external Hindsight server is running.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::executor;
use super::redact;
use super::types::{bound_text, LiveSettings};

const MAX_ADAPTIVE_ITEMS: usize = 40;
const MAX_ITEM_CHARS: usize = 240;
const PROFILE_FILENAME: &str = "live_adaptive_profile.json";

static FILE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveItem {
    pub id: String,
    /// `"style"` | `"workflow"` | `"correction"` | `"tool"` | `"fact"`
    pub category: String,
    pub text: String,
    #[serde(default = "default_one")]
    pub hits: u32,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

fn default_one() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveProfile {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub items: Vec<AdaptiveItem>,
    #[serde(default)]
    pub sessions_analyzed: u32,
    #[serde(default)]
    pub corrections_learned: u32,
    #[serde(default)]
    pub last_learned_at: Option<i64>,
}

impl Default for AdaptiveProfile {
    fn default() -> Self {
        Self {
            enabled: true,
            items: Vec::new(),
            sessions_analyzed: 0,
            corrections_learned: 0,
            last_learned_at: None,
        }
    }
}

pub fn profile_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join(PROFILE_FILENAME))
}

pub fn load(app: &AppHandle) -> AdaptiveProfile {
    let _guard = FILE_LOCK.lock().unwrap();
    let Some(path) = profile_path(app) else {
        return AdaptiveProfile::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return AdaptiveProfile::default();
    };
    serde_json::from_str::<AdaptiveProfile>(&raw).unwrap_or_default()
}

pub fn save(app: &AppHandle, profile: &AdaptiveProfile) -> Result<(), String> {
    let _guard = FILE_LOCK.lock().unwrap();
    let Some(path) = profile_path(app) else {
        return Err("adaptive_profile_path_unavailable".into());
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let json = serde_json::to_string_pretty(profile)
        .map_err(|e| format!("adaptive_profile_serialize_failed: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &json).map_err(|e| format!("adaptive_profile_write_failed: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, &json).map_err(|e| format!("adaptive_profile_write_failed: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn normalize_category(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "style" | "tone" => "style",
        "workflow" | "habit" | "process" => "workflow",
        "correction" | "fix" | "rule" => "correction",
        "tool" | "app" | "browser" => "tool",
        _ => "fact",
    }
}

fn token_set(text: &str) -> HashSet<String> {
    text.to_lowercase()
        .replace('ё', "е")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|tok| tok.chars().count() >= 3)
        .map(str::to_string)
        .collect()
}

fn is_near_duplicate(a: &str, b: &str) -> bool {
    let na = a.trim().to_lowercase().replace('ё', "е");
    let nb = b.trim().to_lowercase().replace('ё', "е");
    if na == nb || na.contains(&nb) || nb.contains(&na) {
        return true;
    }
    let ta = token_set(&na);
    let tb = token_set(&nb);
    if ta.is_empty() || tb.is_empty() {
        return false;
    }
    let inter = ta.intersection(&tb).count();
    let min_len = ta.len().min(tb.len());
    min_len >= 2 && (inter * 100 / min_len) >= 70
}

fn category_priority(cat: &str) -> u32 {
    match cat {
        "style" => 5,
        "correction" => 4,
        "workflow" => 3,
        "tool" => 2,
        _ => 1,
    }
}

/// Inserts or reinforces a learned item with secret scrubbing, near-duplicate
/// merging, and bounded eviction. Returns `true` if the profile changed.
pub fn upsert_item(
    profile: &mut AdaptiveProfile,
    category: &str,
    raw_text: &str,
    source: &str,
) -> bool {
    let scrubbed = redact::scrub_secrets(raw_text);
    let clean = scrubbed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let clean = bound_text(clean.trim(), MAX_ITEM_CHARS);
    if clean.chars().count() < 8 {
        return false;
    }
    let cat = normalize_category(category);
    let now = Utc::now().timestamp_millis();

    if let Some(existing) = profile
        .items
        .iter_mut()
        .find(|item| is_near_duplicate(&item.text, &clean))
    {
        existing.hits = existing.hits.saturating_add(1);
        existing.updated_at = now;
        if category_priority(cat) > category_priority(&existing.category) {
            existing.category = cat.to_string();
        }
        // Keep the slightly more descriptive phrasing when reinforced by LLM distillation.
        if source == "post_session" && clean.chars().count() > existing.text.chars().count() {
            existing.text = clean;
        }
        profile.last_learned_at = Some(now);
        return true;
    }

    let id = format!("ap-{}", &uuid::Uuid::new_v4().to_string()[..8]);
    profile.items.push(AdaptiveItem {
        id,
        category: cat.to_string(),
        text: clean,
        hits: 1,
        source: source.to_string(),
        created_at: now,
        updated_at: now,
    });
    if cat == "correction" {
        profile.corrections_learned = profile.corrections_learned.saturating_add(1);
    }
    profile.last_learned_at = Some(now);

    if profile.items.len() > MAX_ADAPTIVE_ITEMS {
        profile.items.sort_by(|a, b| {
            let sa = a.hits.saturating_mul(10) + category_priority(&a.category) * 3;
            let sb = b.hits.saturating_mul(10) + category_priority(&b.category) * 3;
            sb.cmp(&sa).then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        profile.items.truncate(MAX_ADAPTIVE_ITEMS);
    }
    true
}

/// Zero-latency real-time heuristic detector: spots explicit user style requests
/// and behavior corrections directly from spoken utterances so the agent adapts
/// immediately without waiting for post-session reflection.
pub fn detect_realtime_learning(user_text: &str) -> Option<(&'static str, String)> {
    let trimmed = user_text.trim();
    let len = trimmed.chars().count();
    if !(12..=220).contains(&len) {
        return None;
    }
    let low = trimmed.to_lowercase().replace('ё', "е");
    // Ignore pure questions (usually not standing rules).
    if trimmed.ends_with('?') && !low.contains("всегда") && !low.contains("короче") {
        return None;
    }

    const STYLE_CONCISE: &[&str] = &[
        "отвечай короче",
        "говори короче",
        "покороче",
        "без воды",
        "меньше болтай",
        "не болтай",
        "не объясняй долго",
        "будь лаконичнее",
        "сразу к делу",
        "меньше слов",
        "answer shorter",
        "be more concise",
        "less talking",
    ];
    if STYLE_CONCISE.iter().any(|p| low.contains(p)) {
        return Some((
            "style",
            "Отвечать максимально кратко и без воды — сразу выполнять действие и коротко подтверждать итог.".into(),
        ));
    }

    const STYLE_DETAILED: &[&str] = &[
        "объясняй подробнее",
        "рассказывай подробнее",
        "давай более подробные ответы",
        "explain in more detail",
    ];
    if STYLE_DETAILED.iter().any(|p| low.contains(p)) {
        return Some((
            "style",
            "Давать развёрнутые, структурированные объяснения с деталями.".into(),
        ));
    }

    const CORRECTION_MARKERS: &[&str] = &[
        "не создавай новый чат",
        "не переключай вкладку",
        "не трогай эту вкладку",
        "не открывай отдельно",
        "не нажимай туда",
        "больше так не делай",
        "никогда не делай",
        "всегда сначала",
        "всегда используй",
        "используй вместо",
        "на будущее:",
        "на будущее ",
        "запомни что я",
        "запомни, что я",
        "я обычно работаю в",
        "мой основной браузер",
        "мне удобнее когда",
        "dont open a new chat",
        "don't open a new chat",
        "always use ",
        "never do ",
    ];
    if CORRECTION_MARKERS.iter().any(|p| low.contains(p)) {
        let cat = if low.contains("браузер") || low.contains("обычно работаю") || low.contains("всегда используй") {
            "tool"
        } else if low.contains("мне удобнее") || low.contains("всегда сначала") {
            "workflow"
        } else {
            "correction"
        };
        return Some((cat, bound_text(trimmed, 180)));
    }

    None
}

/// Immediately records a real-time detected correction/preference into the
/// on-disk profile and notifies the UI. Safe to call in a background task.
pub fn record_realtime_utterance(app: &AppHandle, user_text: &str) -> Option<AdaptiveItem> {
    let (cat, learned) = detect_realtime_learning(user_text)?;
    let mut profile = load(app);
    if !profile.enabled {
        return None;
    }
    if upsert_item(&mut profile, cat, &learned, "auto_correction") {
        let item = profile.items.iter().find(|i| is_near_duplicate(&i.text, &learned)).cloned();
        if save(app, &profile).is_ok() {
            let _ = app.emit("live://adaptive-profile-updated", &profile);
        }
        return item;
    }
    None
}

/// Local keyword + weight search over the adaptive profile, powering
/// `memory_recall` even when external Hindsight is disabled or offline.
pub fn recall_local(profile: &AdaptiveProfile, query: &str, limit: usize) -> Vec<Value> {
    let q_tokens = token_set(query);
    let mut scored: Vec<(i64, &AdaptiveItem)> = profile
        .items
        .iter()
        .map(|item| {
            let i_tokens = token_set(&item.text);
            let overlap = if q_tokens.is_empty() {
                1
            } else {
                q_tokens.intersection(&i_tokens).count() as i64
            };
            let score = overlap * 100
                + (item.hits as i64) * 15
                + (category_priority(&item.category) as i64) * 5;
            (score, item)
        })
        .filter(|(score, _)| q_tokens.is_empty() || *score >= 100)
        .collect();

    if scored.is_empty() && !profile.items.is_empty() {
        scored = profile
            .items
            .iter()
            .map(|item| ((item.hits as i64) * 15 + (category_priority(&item.category) as i64) * 5, item))
            .collect();
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.updated_at.cmp(&a.1.updated_at)));
    scored
        .into_iter()
        .take(limit.clamp(1, 12))
        .map(|(score, item)| {
            json!({
                "id": item.id,
                "category": item.category,
                "text": item.text,
                "hits": item.hits,
                "source": item.source,
                "score": score,
            })
        })
        .collect()
}

/// Renders a compact, high-signal system-prompt section summarizing what the
/// agent has learned about the user's style, habits, tools, and corrections.
pub fn format_for_prompt(profile: &AdaptiveProfile, max_chars: usize) -> Option<String> {
    if !profile.enabled || profile.items.is_empty() {
        return None;
    }
    let mut items = profile.items.clone();
    items.sort_by(|a, b| {
        let sa = category_priority(&a.category) * 20 + a.hits.min(10) * 8;
        let sb = category_priority(&b.category) * 20 + b.hits.min(10) * 8;
        sb.cmp(&sa).then_with(|| b.updated_at.cmp(&a.updated_at))
    });

    let mut out = String::from(
        "\n\n## АДАПТАЦИЯ ПОД ПОЛЬЗОВАТЕЛЯ (выучено автоматически из вашего общения — соблюдай естественно)\n",
    );
    let cap = max_chars.clamp(300, 2400);
    for item in items.iter().take(18) {
        let tag = match item.category.as_str() {
            "style" => "Стиль",
            "correction" => "Поправка",
            "workflow" => "Процесс",
            "tool" => "Инструменты",
            _ => "Факт",
        };
        let line = format!("- [{tag}] {}\n", item.text);
        if out.chars().count() + line.chars().count() > cap {
            break;
        }
        out.push_str(&line);
    }
    Some(out)
}

const DISTILL_SYSTEM_PROMPT: &str = "\
You are a concise personalization memory distiller for a desktop voice assistant.
Analyze the short conversation transcript between User and Assistant and extract ONLY durable, reusable insights about the User that will make future sessions faster, smarter, and better adapted:
- style: preferred response length, tone, language habits
- correction: mistakes the user corrected so the assistant never repeats them
- workflow: recurring multi-step habits or how the user likes tasks done
- tool: preferred browsers, apps, models, folders, or services
- fact: durable personal/project context mentioned by the user

Rules:
- Return ONLY valid JSON: {\"items\": [{\"category\": \"style|correction|workflow|tool|fact\", \"text\": \"short Russian rule/insight (max 140 chars)\"}]}
- Return 0 to 4 items. Skip transient one-off requests (e.g. a specific image prompt).
- Do NOT duplicate items already listed under EXISTING PROFILE.
- Never include passwords, API keys, or secrets.";

fn parse_distilled_items(raw: &str) -> Vec<(String, String)> {
    let cleaned = executor::strip_json_fences(raw);
    let Ok(val) = serde_json::from_str::<Value>(cleaned) else {
        return Vec::new();
    };
    let Some(arr) = val.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .take(5)
        .filter_map(|entry| {
            let cat = entry.get("category").and_then(Value::as_str).unwrap_or("fact");
            let text = entry.get("text").and_then(Value::as_str)?.trim();
            if text.chars().count() < 8 {
                return None;
            }
            Some((normalize_category(cat).to_string(), bound_text(text, 180)))
        })
        .collect()
}

/// Runs asynchronously after a Live session finishes (never blocks stop/voice).
/// Uses the user's connected LLM to distill durable habits/corrections from
/// the conversation, with automatic local-heuristic fallback if offline.
pub async fn learn_from_session_turns(
    app: AppHandle,
    settings: LiveSettings,
    turns: Vec<(String, String)>,
) {
    if settings.private_mode || turns.len() < 4 {
        return;
    }
    let mut profile = load(&app);
    if !profile.enabled {
        return;
    }

    // 1. Fast local heuristic pass over user turns (always works offline).
    let mut added = 0usize;
    for (role, text) in &turns {
        if role == "user" {
            if let Some((cat, learned)) = detect_realtime_learning(text) {
                if upsert_item(&mut profile, cat, &learned, "auto_correction") {
                    added += 1;
                }
            }
        }
    }

    // 2. Background LLM distillation using the user's connected provider.
    let mut transcript = String::new();
    for (role, text) in turns.iter().rev().take(24).collect::<Vec<_>>().into_iter().rev() {
        let speaker = if role == "user" { "User" } else { "Assistant" };
        let clean = redact::scrub_secrets(text);
        let line = format!("{speaker}: {}\n", bound_text(clean.trim(), 240));
        if transcript.chars().count() + line.chars().count() > 4200 {
            break;
        }
        transcript.push_str(&line);
    }

    let existing_summary: String = profile
        .items
        .iter()
        .take(15)
        .map(|i| format!("- [{}] {}", i.category, i.text))
        .collect::<Vec<_>>()
        .join("\n");

    let user_prompt = format!(
        "EXISTING PROFILE:\n{}\n\nCONVERSATION:\n{}",
        if existing_summary.is_empty() {
            "(empty)".into()
        } else {
            existing_summary
        },
        transcript
    );

    if let Ok(Ok(raw)) = tokio::time::timeout(
        std::time::Duration::from_secs(18),
        executor::call_planner_json(&settings, DISTILL_SYSTEM_PROMPT, &user_prompt),
    )
    .await
    {
        for (cat, text) in parse_distilled_items(&raw) {
            if upsert_item(&mut profile, &cat, &text, "post_session") {
                added += 1;
            }
        }
    }

    profile.sessions_analyzed = profile.sessions_analyzed.saturating_add(1);
    if save(&app, &profile).is_ok() {
        let _ = app.emit("live://adaptive-profile-updated", &profile);
        super::flight_log::info(
            "learning",
            "session_distilled",
            json!({
                "turns": turns.len(),
                "itemsLearned": added,
                "totalItems": profile.items.len(),
                "sessionsAnalyzed": profile.sessions_analyzed,
            }),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_realtime_style_and_correction_phrases() {
        let style = detect_realtime_learning("Отвечай короче пожалуйста, без воды").unwrap();
        assert_eq!(style.0, "style");

        let corr = detect_realtime_learning("Не создавай новый чат, просто перегенерируй здесь").unwrap();
        assert_eq!(corr.0, "correction");

        let tool = detect_realtime_learning("Мой основной браузер это Helium, открывай ссылки там").unwrap();
        assert_eq!(tool.0, "tool");

        assert!(detect_realtime_learning("Привет").is_none());
        assert!(detect_realtime_learning("Какая сегодня погода?").is_none());
    }

    #[test]
    fn upserts_deduplicates_and_formats_prompt() {
        let mut p = AdaptiveProfile::default();
        assert!(upsert_item(&mut p, "style", "Отвечай коротко и без воды", "auto_correction"));
        assert!(upsert_item(&mut p, "style", "Отвечай коротко и без воды, сразу к делу", "post_session"));
        assert_eq!(p.items.len(), 1);
        assert_eq!(p.items[0].hits, 2);

        assert!(upsert_item(&mut p, "tool", "Основной браузер пользователя — Helium", "post_session"));
        let block = format_for_prompt(&p, 1200).unwrap();
        assert!(block.contains("АДАПТАЦИЯ ПОД ПОЛЬЗОВАТЕЛЯ"));
        assert!(block.contains("[Стиль]"));
        assert!(block.contains("[Инструменты]"));

        let hits = recall_local(&p, "браузер Helium", 5);
        assert!(!hits.is_empty());
        assert!(hits[0]["text"].as_str().unwrap().contains("Helium"));
    }

    #[test]
    fn parses_distilled_json_with_fences() {
        let raw = "```json\n{\"items\":[{\"category\":\"correction\",\"text\":\"Не переключать вкладки без спроса\"},{\"category\":\"style\",\"text\":\"Предпочитает короткие ответы\"}]}\n```";
        let items = parse_distilled_items(raw);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].0, "correction");
        assert_eq!(items[1].0, "style");
    }
}
