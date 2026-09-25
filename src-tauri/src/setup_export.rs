// src-tauri/src/setup_export.rs
// Tempo setup exporter: creates the versioned `tempo-setup` (v1) JSON document
// containing active alarms with resolved sounds and pomodoro preferences.
// Read-only against SQLite; never exports secrets, AI keys, tasks, notes, or chat.

use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const SETUP_FORMAT: &str = "tempo-setup";
const SETUP_VERSION: u32 = 1;
const DEFAULT_FALLBACK_SOUND: &str = "gentle";
const KNOWN_PROFILES: &[&str] = &[
    "gentle",
    "chime",
    "arpeggio",
    "bell",
    "radar",
    "energetic",
    "beep",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupAppInfo {
    pub name: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupTicks {
    pub enabled: bool,
    pub volume: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PomodoroSetup {
    pub focus_min: u32,
    pub short_rest_min: u32,
    pub long_rest_min: u32,
    pub long_break_every: u32,
    pub auto_start: bool,
    pub end_sound: Option<String>,
    pub ticks: SetupTicks,
    pub alarm_volume: f64,
    pub default_alarm_sound: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupAlarm {
    pub id: String,
    pub label: String,
    pub time: String,
    pub repeat: String,
    pub days: Vec<u32>,
    pub date: Option<String>,
    pub interval_minutes: Option<u32>,
    pub window_start: Option<String>,
    pub window_end: Option<String>,
    pub enabled: bool,
    pub sound: String,
    pub voice_prompt: Option<String>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SetupDocument {
    pub format: String,
    pub version: u32,
    pub exported_at: String,
    pub app: SetupAppInfo,
    pub pomodoro: PomodoroSetup,
    pub alarms: Vec<SetupAlarm>,
}

fn is_known_sound(sound: &str) -> bool {
    let trimmed = sound.trim();
    if trimmed.is_empty() || trimmed == "default" {
        return false;
    }
    if KNOWN_PROFILES.contains(&trimmed) {
        return true;
    }
    trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains('.')
}

fn clean_pref_string(s: &str) -> String {
    let trimmed = s.trim();
    if let Ok(serde_json::Value::String(decoded)) = serde_json::from_str::<serde_json::Value>(trimmed) {
        decoded.trim().to_string()
    } else {
        trimmed.trim_matches('"').trim().to_string()
    }
}

fn get_pref(conn: &rusqlite::Connection, key: &str, fallback_key: Option<&str>) -> Option<String> {
    if let Ok(Some(val)) = crate::storage::repo::pref_get(conn, key) {
        let trimmed = val.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(fb) = fallback_key {
        if let Ok(Some(val)) = crate::storage::repo::pref_get(conn, fb) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn get_pref_string(conn: &rusqlite::Connection, key: &str, fallback_key: Option<&str>) -> Option<String> {
    get_pref(conn, key, fallback_key)
        .map(|v| clean_pref_string(&v))
        .filter(|v| !v.is_empty())
}

fn get_pref_u32(conn: &rusqlite::Connection, key: &str, fallback_key: Option<&str>, min: u32, max: u32, default: u32) -> u32 {
    if let Some(val) = get_pref(conn, key, fallback_key) {
        let cleaned = clean_pref_string(&val);
        if let Ok(n) = cleaned.parse::<u32>() {
            return n.clamp(min, max);
        }
    }
    default
}

fn get_pref_f64(conn: &rusqlite::Connection, key: &str, fallback_key: Option<&str>, min: f64, max: f64, default: f64) -> f64 {
    if let Some(val) = get_pref(conn, key, fallback_key) {
        let cleaned = clean_pref_string(&val);
        if let Ok(n) = cleaned.parse::<f64>() {
            return n.clamp(min, max);
        }
    }
    default
}

fn get_pref_bool(conn: &rusqlite::Connection, key: &str, fallback_key: Option<&str>, default: bool) -> bool {
    if let Some(val) = get_pref(conn, key, fallback_key) {
        let cleaned = clean_pref_string(&val).to_lowercase();
        if cleaned == "true" || cleaned == "1" {
            return true;
        }
        if cleaned == "false" || cleaned == "0" {
            return false;
        }
    }
    default
}

fn resolve_default_sound(conn: &rusqlite::Connection) -> String {
    if let Some(custom_def) = get_pref_string(conn, "tempo_alarm_sound_default", None) {
        if is_known_sound(&custom_def) {
            return custom_def;
        }
    }
    if let Some(profile) = get_pref_string(conn, "tempo_alarm_sound_profile", None) {
        if is_known_sound(&profile) {
            return profile;
        }
    }
    if let Some(sp) = get_pref_string(conn, "tempo_sound_profile", Some("alarmer_sound_profile")) {
        if is_known_sound(&sp) {
            return sp;
        }
    }
    DEFAULT_FALLBACK_SOUND.to_string()
}

fn resolve_alarm_sound(conn: &rusqlite::Connection, alarm_id: &str, raw_sound: &str) -> String {
    let default_sound = resolve_default_sound(conn);

    let trimmed = clean_pref_string(raw_sound);
    if !trimmed.is_empty() && trimmed != "default" {
        if is_known_sound(&trimmed) {
            return trimmed;
        }
        return default_sound;
    }

    if !alarm_id.is_empty() {
        let override_key = format!("tempo_alarm_sound_override_{alarm_id}");
        if let Some(ov) = get_pref_string(conn, &override_key, None) {
            if is_known_sound(&ov) {
                return ov;
            }
        }
    }

    default_sound
}

#[derive(Debug, Default)]
struct TimerFileSettings {
    focus_min: Option<u32>,
    short_rest_min: Option<u32>,
    long_rest_min: Option<u32>,
    auto_start: Option<bool>,
}

fn resolve_timer_file_path() -> Option<PathBuf> {
    // 1. Portable marker check
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join(".portable").exists()
                || dir.join("portable").exists()
                || std::env::var_os("ALARMER_PORTABLE").is_some()
                || std::env::var_os("TEMPO_PORTABLE").is_some()
            {
                let p = dir.join("tempo.json");
                if p.exists() {
                    return Some(p);
                }
                let leg = dir.join("alarmer.json");
                if leg.exists() {
                    return Some(leg);
                }
                let data_p = dir.join("data").join("tempo.json");
                if data_p.exists() {
                    return Some(data_p);
                }
                let data_leg = dir.join("data").join("alarmer.json");
                if data_leg.exists() {
                    return Some(data_leg);
                }
                return Some(p);
            }
        }
    }

    // 2. Standard OS data dir
    #[cfg(target_os = "windows")]
    {
        if let Ok(app_data) = std::env::var("APPDATA") {
            let tempo_path = PathBuf::from(&app_data).join("Tempo").join("tempo.json");
            if tempo_path.exists() {
                return Some(tempo_path);
            }
            let legacy_path = PathBuf::from(&app_data).join("Alarmer").join("alarmer.json");
            if legacy_path.exists() {
                return Some(legacy_path);
            }
            return Some(tempo_path);
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Ok(home) = std::env::var("HOME") {
            let tempo_path = PathBuf::from(&home).join(".config").join("Tempo").join("tempo.json");
            if tempo_path.exists() {
                return Some(tempo_path);
            }
            let legacy_path = PathBuf::from(&home).join(".config").join("Alarmer").join("alarmer.json");
            if legacy_path.exists() {
                return Some(legacy_path);
            }
            return Some(tempo_path);
        }
    }

    None
}

fn read_timer_file(path: &Path) -> Option<TimerFileSettings> {
    if !path.exists() {
        return None;
    }
    let contents = std::fs::read_to_string(path).ok()?;
    let map = serde_json::from_str::<serde_json::Map<String, Value>>(&contents).ok()?;

    let settings = map
        .get("tempo_pomodoro_settings")
        .or_else(|| map.get("alarmer_pomodoro_settings"))
        .or_else(|| map.get("alarmer_block_settings"))?;

    let focus_min = settings
        .get("focusMin")
        .and_then(|v| v.as_u64())
        .map(|v| (v as u32).clamp(10, 120));

    let short_rest_min = settings
        .get("shortRestMin")
        .or_else(|| settings.get("restMin"))
        .and_then(|v| v.as_u64())
        .map(|v| (v as u32).clamp(1, 30));

    let long_rest_min = settings
        .get("longRestMin")
        .and_then(|v| v.as_u64())
        .map(|v| (v as u32).clamp(5, 60));

    let auto_start = settings
        .get("autoStart")
        .and_then(|v| v.as_bool());

    Some(TimerFileSettings {
        focus_min,
        short_rest_min,
        long_rest_min,
        auto_start,
    })
}

/// Builds the setup document from a database connection, version string, and optional timer state file path.
pub fn build_setup_document_internal(
    conn: &rusqlite::Connection,
    app_version: &str,
    timer_path: Option<&Path>,
) -> Result<String, String> {
    let resolved_path = timer_path.map(PathBuf::from).or_else(resolve_timer_file_path);
    let timer_settings = resolved_path.as_deref().and_then(read_timer_file);

    let focus_min = timer_settings
        .as_ref()
        .and_then(|ts| ts.focus_min)
        .unwrap_or_else(|| {
            get_pref_u32(conn, "tempo_focus_minutes", Some("alarmer_block_focus_min"), 10, 120, 50)
        });

    let short_rest_min = timer_settings
        .as_ref()
        .and_then(|ts| ts.short_rest_min)
        .unwrap_or_else(|| {
            get_pref_u32(conn, "tempo_short_break_minutes", Some("alarmer_block_rest_min"), 1, 30, 10)
        });

    let long_rest_min = timer_settings
        .as_ref()
        .and_then(|ts| ts.long_rest_min)
        .unwrap_or_else(|| {
            get_pref_u32(conn, "tempo_long_break_minutes", Some("alarmer_long_break_min"), 5, 60, 20)
        });

    let auto_start = timer_settings
        .as_ref()
        .and_then(|ts| ts.auto_start)
        .unwrap_or_else(|| {
            if let Some(ps) = get_pref(conn, "tempo_pomodoro_settings", None) {
                if let Ok(v) = serde_json::from_str::<Value>(&ps) {
                    v.get("autoStart").and_then(|b| b.as_bool()).unwrap_or(false)
                } else {
                    false
                }
            } else {
                get_pref_bool(conn, "tempo_auto_start", None, false)
            }
        });

    let long_break_every = get_pref_u32(conn, "tempo_long_break_every", Some("alarmer_long_break_every"), 1, 12, 4);

    let end_sound = get_pref_string(conn, "tempo_end_sound", Some("alarmer_end_sound"))
        .or_else(|| Some("chime".to_string()));

    let ticks_enabled = get_pref_bool(conn, "tempo_countdown_ticks", Some("alarmer_countdown_ticks"), true);

    let ticks_volume = get_pref_f64(conn, "tempo_click_volume", Some("alarmer_click_volume"), 0.0, 1.0, 0.5);

    let alarm_volume = get_pref_f64(conn, "tempo_alarm_volume", Some("alarmer_alarm_volume"), 0.0, 1.0, 0.8);

    let default_alarm_sound = resolve_default_sound(conn);

    let raw_alarms = crate::storage::repo::list(conn, "alarms", false)?;
    let mut alarms = Vec::with_capacity(raw_alarms.len());

    for item in raw_alarms {
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let label = item.get("label").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let time = item.get("time").and_then(|v| v.as_str()).unwrap_or("00:00").to_string();
        let repeat = item.get("repeat").and_then(|v| v.as_str()).unwrap_or("daily").to_string();

        let enabled = match item.get("enabled") {
            Some(Value::Bool(b)) => *b,
            Some(Value::Number(n)) => n.as_i64() == Some(1),
            Some(Value::String(s)) => s == "1" || s == "true",
            _ => true,
        };

        let raw_sound = item.get("sound").and_then(|v| v.as_str()).unwrap_or("");
        let sound = resolve_alarm_sound(conn, &id, raw_sound);

        let voice_prompt = item.get("voice_prompt").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string());
        let note = item.get("note").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string());

        let days = if repeat == "days" {
            match item.get("days") {
                Some(Value::Array(arr)) => arr.iter().filter_map(|d| d.as_u64().map(|n| n as u32)).collect(),
                Some(Value::String(s)) => {
                    serde_json::from_str::<Vec<u32>>(s).unwrap_or_default()
                }
                _ => Vec::new(),
            }
        } else {
            Vec::new()
        };

        let date = if repeat == "date" {
            item.get("date").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string())
        } else {
            None
        };

        let interval_minutes = if repeat == "interval" {
            item.get("interval_minutes")
                .and_then(|v| v.as_u64().map(|n| n as u32))
                .filter(|m| *m > 0)
        } else {
            None
        };

        let window_start = if repeat == "interval" {
            item.get("window_start").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string())
        } else {
            None
        };

        let window_end = if repeat == "interval" {
            item.get("window_end").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string())
        } else {
            None
        };

        alarms.push(SetupAlarm {
            id,
            label,
            time,
            repeat,
            days,
            date,
            interval_minutes,
            window_start,
            window_end,
            enabled,
            sound,
            voice_prompt,
            note,
        });
    }

    let doc = SetupDocument {
        format: SETUP_FORMAT.to_string(),
        version: SETUP_VERSION,
        exported_at: chrono::Utc::now().to_rfc3339(),
        app: SetupAppInfo {
            name: "Tempo".to_string(),
            version: app_version.to_string(),
        },
        pomodoro: PomodoroSetup {
            focus_min,
            short_rest_min,
            long_rest_min,
            long_break_every,
            auto_start,
            end_sound,
            ticks: SetupTicks {
                enabled: ticks_enabled,
                volume: ticks_volume,
            },
            alarm_volume,
            default_alarm_sound,
        },
        alarms,
    };

    serde_json::to_string(&doc).map_err(|e| format!("Serialization error: {e}"))
}

/// Собирает документ tempo-setup v1 из БД. Только чтение.
pub fn build_setup_document_from_conn(conn: &rusqlite::Connection, app_version: &str) -> Result<String, String> {
    build_setup_document_internal(conn, app_version, None)
}

/// Собирает документ tempo-setup v1 из БД. Только чтение.
pub fn build_setup_document(app: &tauri::AppHandle) -> Result<String, String> {
    let version = app.package_info().version.to_string();
    crate::storage::with_db(app, |conn| build_setup_document_from_conn(conn, &version))
}

/// Сохраняет документ через диалог ОС. Err("cancelled") — пользователь закрыл диалог.
#[tauri::command]
pub async fn setup_export_save(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name("tempo-setup.json")
        .add_filter("JSON", &["json"])
        .save_file(move |file_path| {
            let res = file_path.map(|p| p.to_string());
            let _ = tx.send(res);
        });

    let chosen = rx.await.map_err(|e| format!("Dialog cancelled or failed: {e}"))?;
    if let Some(path) = chosen {
        let content = build_setup_document(&app)?;
        std::fs::write(&path, content).map_err(|e| format!("Failed to write export file '{path}': {e}"))?;
        Ok(Some(path))
    } else {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_test_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE preferences (
                key TEXT PRIMARY KEY,
                value TEXT,
                updated_at TEXT
            );
            CREATE TABLE alarms (
                id TEXT PRIMARY KEY,
                label TEXT,
                time TEXT,
                days TEXT,
                repeat TEXT,
                enabled INTEGER,
                sound TEXT,
                voice_prompt TEXT,
                note TEXT,
                date TEXT,
                interval_minutes INTEGER,
                window_start TEXT,
                window_end TEXT,
                updated_at TEXT,
                deleted_at TEXT
            );
            "#,
        ).unwrap();
        conn
    }

    #[test]
    fn test_build_setup_document_format_and_version() {
        let conn = setup_test_db();
        conn.execute(
            "INSERT INTO preferences (key, value) VALUES ('tempo_alarm_sound_profile', '\"beep\"')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO alarms (id, label, time, repeat, enabled, sound, deleted_at) VALUES ('a1', 'Test', '08:00', 'daily', 1, 'default', NULL)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO alarms (id, label, time, repeat, enabled, sound, deleted_at) VALUES ('a2_deleted', 'Deleted', '09:00', 'daily', 1, 'chime', '2026-09-25T10:00:00Z')",
            [],
        ).unwrap();

        let json_str = build_setup_document_from_conn(&conn, "0.23.12").unwrap();
        let doc: SetupDocument = serde_json::from_str(&json_str).unwrap();

        assert_eq!(doc.format, "tempo-setup");
        assert_eq!(doc.version, 1);
        assert_eq!(doc.app.name, "Tempo");
        assert_eq!(doc.app.version, "0.23.12");
        assert_eq!(doc.alarms.len(), 1);
        assert_eq!(doc.alarms[0].id, "a1");
        // Must resolve sound, not "default"
        assert_eq!(doc.alarms[0].sound, "beep");

        // Verify no secret keys or aiSettings
        assert!(!json_str.contains("aiSettings"));
        assert!(!json_str.contains("apiKey"));
        assert!(!json_str.contains("a2_deleted"));
    }

    #[test]
    fn test_override_sound_resolution() {
        let conn = setup_test_db();
        conn.execute(
            "INSERT INTO preferences (key, value) VALUES ('tempo_alarm_sound_profile', '\"beep\"')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO preferences (key, value) VALUES ('tempo_alarm_sound_override_a1', '\"radar\"')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO alarms (id, label, time, repeat, enabled, sound, deleted_at) VALUES ('a1', 'Test Override', '08:00', 'daily', 1, 'default', NULL)",
            [],
        ).unwrap();

        let json_str = build_setup_document_from_conn(&conn, "0.23.12").unwrap();
        let doc: SetupDocument = serde_json::from_str(&json_str).unwrap();

        assert_eq!(doc.alarms[0].sound, "radar");
    }

    #[test]
    fn test_quoted_json_preferences_sound_resolution() {
        let conn = setup_test_db();
        // Tempo stores preferences through JSON.stringify, so values have quotes in SQLite
        conn.execute(
            "INSERT INTO preferences (key, value) VALUES ('tempo_alarm_sound_default', '\"beep\"')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO preferences (key, value) VALUES ('tempo_alarm_sound_profile', '\"beep\"')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO preferences (key, value) VALUES ('tempo_end_sound', '\"chime\"')",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO alarms (id, label, time, repeat, enabled, sound, deleted_at) VALUES ('a_quoted', 'Quoted Test', '10:00', 'daily', 1, 'default', NULL)",
            [],
        ).unwrap();

        let json_str = build_setup_document_from_conn(&conn, "0.23.12").unwrap();
        let doc: SetupDocument = serde_json::from_str(&json_str).unwrap();

        assert_eq!(doc.pomodoro.default_alarm_sound, "beep", "default alarm sound must be beep, not gentle");
        assert_eq!(doc.pomodoro.end_sound, Some("chime".to_string()), "endSound must be chime without quotes");
        assert_eq!(doc.alarms[0].sound, "beep", "alarm sound must be resolved to beep, not gentle");
    }

    #[test]
    fn test_timer_state_file_resolution() {
        let conn = setup_test_db();
        let temp_dir = std::env::temp_dir().join(format!("tempo_test_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let timer_file = temp_dir.join("tempo.json");

        let timer_content = r#"{
            "tempo_pomodoro_settings": {
                "autoStart": true,
                "focusMin": 35,
                "shortRestMin": 7,
                "longRestMin": 25
            }
        }"#;
        std::fs::write(&timer_file, timer_content).unwrap();

        let json_str = build_setup_document_internal(&conn, "0.23.12", Some(&timer_file)).unwrap();
        let doc: SetupDocument = serde_json::from_str(&json_str).unwrap();

        assert_eq!(doc.pomodoro.auto_start, true, "autoStart must be true from timer state file");
        assert_eq!(doc.pomodoro.focus_min, 35, "focusMin must match state file");
        assert_eq!(doc.pomodoro.short_rest_min, 7, "shortRestMin must match state file");
        assert_eq!(doc.pomodoro.long_rest_min, 25, "longRestMin must match state file");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
