//! Structured, privacy-safe JSONL Flight Recorder for the Live Voice Agent.
//!
//! Captures millisecond-accurate diagnostic telemetry for every Live session
//! (session lifecycle, WS closes/errors, transcripts, tool calls & results,
//! `desktop_act` UIA/OCR/Vision/click/patch timings, `TakeoverGuard` aborts,
//! MCP errors, Smart Planner steps, and WGC/vision events) into:
//!   `<app_data_dir>/logs/live-agent-YYYY-MM-DD.jsonl`
//!
//! Security & hygiene invariants:
//! - Redacts API keys, Bearer tokens, passwords, secret fields, and inline
//!   audio/image base64 blobs before anything touches disk.
//! - Caps individual files at 5 MiB (rotating to `.prev.jsonl`) and prunes
//!   files beyond the 10 newest logs so disk usage stays strictly bounded.
//! - Best-effort append: logging NEVER panics or stalls the voice hot path.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::Local;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MiB per daily file
const MAX_LOG_FILES: usize = 10;
const MAX_STRING_CHARS: usize = 1200;

static LOG_DIR: LazyLock<RwLock<Option<PathBuf>>> = LazyLock::new(|| RwLock::new(None));
static SESSION_ID: LazyLock<RwLock<String>> = LazyLock::new(|| RwLock::new("boot".to_string()));
static WRITE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

/// Initializes the Flight Recorder log directory under `<app_data_dir>/logs`
/// and prunes old log files beyond `MAX_LOG_FILES`.
pub fn init(app: &AppHandle) {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| fallback_log_dir())
        .join("logs");
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut guard) = LOG_DIR.write() {
        *guard = Some(dir.clone());
    }
    prune_old_logs(&dir);
}

fn fallback_log_dir() -> PathBuf {
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return PathBuf::from(local).join("Tempo").join("logs");
    }
    std::env::temp_dir().join("tempo-logs")
}

/// Returns the active logs directory (`<app_data_dir>/logs`).
pub fn log_dir() -> PathBuf {
    if let Ok(guard) = LOG_DIR.read() {
        if let Some(ref p) = *guard {
            return p.clone();
        }
    }
    fallback_log_dir()
}

/// Returns today's active JSONL log file path.
pub fn current_log_path() -> PathBuf {
    let date = Local::now().format("%Y-%m-%d");
    log_dir().join(format!("live-agent-{date}.jsonl"))
}

/// Sets a short session correlation ID attached to every subsequent log entry.
pub fn set_session_id(id: &str) {
    let clean: String = id.chars().take(16).collect();
    if let Ok(mut guard) = SESSION_ID.write() {
        *guard = if clean.is_empty() {
            "none".to_string()
        } else {
            clean
        };
    }
}

fn current_session_id() -> String {
    SESSION_ID
        .read()
        .map(|s| s.clone())
        .unwrap_or_else(|_| "none".into())
}

fn is_sensitive_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k.contains("password")
        || k.contains("passwd")
        || k.contains("secret")
        || k.contains("token")
        || k.contains("api_key")
        || k.contains("apikey")
        || k.contains("authorization")
        || k.contains("bearer")
        || k.contains("cookie")
        || k.contains("credential")
        || k.contains("private_key")
}

fn is_binary_blob_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k.contains("imageb64")
        || k.contains("image_b64")
        || k.contains("audiob64")
        || k.contains("audio_b64")
        || k == "jpeg"
        || k == "pcm"
}

/// Redacts secrets (query keys, Bearer tokens, common provider key prefixes)
/// and bounds string length safely on UTF-8 character boundaries.
pub fn sanitize_str(raw: &str) -> String {
    let mut s = super::session::redact_secret(raw);

    // Redact Bearer <token> anywhere in the string
    let lower = s.to_ascii_lowercase();
    if let Some(pos) = lower.find("bearer ") {
        let rest = &s[pos + 7..];
        let end = rest
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | '}'))
            .unwrap_or(rest.len());
        let mut rebuilt = String::with_capacity(s.len());
        rebuilt.push_str(&s[..pos + 7]);
        rebuilt.push_str("[REDACTED]");
        rebuilt.push_str(&rest[end..]);
        s = rebuilt;
    }

    // Redact common API key prefixes (Google AIza..., OpenAI sk-..., GitHub ghp_/github_pat_...)
    for prefix in ["AIza", "sk-", "ghp_", "github_pat_", "xoxb-", "xoxp-"] {
        while let Some(idx) = s.find(prefix) {
            let after = &s[idx + prefix.len()..];
            let token_len = after
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                .count();
            if token_len < 12 {
                break;
            }
            let mut rebuilt = String::with_capacity(s.len());
            rebuilt.push_str(&s[..idx]);
            rebuilt.push_str(prefix);
            rebuilt.push_str("[REDACTED]");
            rebuilt.push_str(&after[token_len..]);
            s = rebuilt;
        }
    }

    if s.chars().count() > MAX_STRING_CHARS {
        let mut out: String = s.chars().take(MAX_STRING_CHARS).collect();
        out.push('…');
        out
    } else {
        s
    }
}

/// Recursively sanitizes JSON payloads before writing to disk.
pub fn sanitize_value(val: &Value) -> Value {
    match val {
        Value::String(s) => Value::String(sanitize_str(s)),
        Value::Array(arr) => {
            let capped: Vec<Value> = arr.iter().take(40).map(sanitize_value).collect();
            Value::Array(capped)
        }
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                if is_sensitive_key(k) {
                    out.insert(k.clone(), Value::String("[REDACTED]".into()));
                } else if is_binary_blob_key(k) {
                    let len = v.as_str().map(str::len).unwrap_or(0);
                    out.insert(k.clone(), Value::String(format!("[BLOB {len} bytes]")));
                } else {
                    out.insert(k.clone(), sanitize_value(v));
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn prune_old_logs(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, SystemTime)> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let name = p.file_name()?.to_str()?;
            if name.starts_with("live-agent-") && name.ends_with(".jsonl") {
                let mtime = e
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .unwrap_or(UNIX_EPOCH);
                Some((p, mtime))
            } else {
                None
            }
        })
        .collect();

    if files.len() <= MAX_LOG_FILES {
        return;
    }
    files.sort_by_key(|a| std::cmp::Reverse(a.1));
    for (old_path, _) in files.into_iter().skip(MAX_LOG_FILES) {
        let _ = fs::remove_file(old_path);
    }
}

fn append_line_to_path(path: &Path, line: &str) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() >= MAX_LOG_FILE_BYTES {
            let prev = path.with_extension("prev.jsonl");
            let _ = fs::rename(path, prev);
        }
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}

/// Core structured event writer. Never panics or blocks indefinitely.
pub fn record(category: &str, event: &str, level: &str, duration_ms: Option<u64>, data: Value) {
    let now = Local::now();
    let ts_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    let mut entry = Map::with_capacity(8);
    entry.insert("ts".into(), json!(now.format("%H:%M:%S%.3f").to_string()));
    entry.insert("tsMs".into(), json!(ts_ms));
    entry.insert("session".into(), json!(current_session_id()));
    entry.insert("level".into(), json!(level));
    entry.insert("cat".into(), json!(category));
    entry.insert("event".into(), json!(event));
    if let Some(ms) = duration_ms {
        entry.insert("ms".into(), json!(ms));
    }
    if !data.is_null() {
        entry.insert("data".into(), sanitize_value(&data));
    }

    let line = Value::Object(entry).to_string();
    let path = current_log_path();
    if let Ok(_guard) = WRITE_LOCK.lock() {
        append_line_to_path(&path, &line);
    }
}

pub fn info(category: &str, event: &str, data: Value) {
    record(category, event, "info", None, data);
}

pub fn warn(category: &str, event: &str, data: Value) {
    record(category, event, "warn", None, data);
}

pub fn error(category: &str, event: &str, data: Value) {
    record(category, event, "error", None, data);
}

pub fn timed(category: &str, event: &str, level: &str, duration_ms: u64, data: Value) {
    record(category, event, level, Some(duration_ms), data);
}

/// Reads the most recent `limit` (clamped 1..=500) JSONL diagnostic entries
/// from today's (or newest existing) log file.
pub fn read_recent_entries(limit: usize) -> Result<Vec<Value>, String> {
    let max_items = limit.clamp(1, 500);
    let mut path = current_log_path();
    if !path.is_file() {
        // Fall back to the newest existing live-agent-*.jsonl file in the log dir
        let dir = log_dir();
        if let Ok(entries) = fs::read_dir(&dir) {
            let mut newest: Option<(PathBuf, SystemTime)> = None;
            for e in entries.flatten() {
                let p = e.path();
                let is_live = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("live-agent-") && n.ends_with(".jsonl"));
                if !is_live {
                    continue;
                }
                let mtime = e
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .unwrap_or(UNIX_EPOCH);
                if newest.as_ref().is_none_or(|(_, t)| mtime > *t) {
                    newest = Some((p, mtime));
                }
            }
            if let Some((p, _)) = newest {
                path = p;
            }
        }
    }
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("read_log_failed: {e}"))?;
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(max_items);
    let parsed: Vec<Value> = lines[start..]
        .iter()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect();
    Ok(parsed)
}

/// Deletes all `live-agent-*.jsonl` diagnostic files and returns the count removed.
pub fn clear_logs() -> Result<usize, String> {
    let dir = log_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(0);
    };
    let mut removed = 0usize;
    let _guard = WRITE_LOCK.lock().ok();
    for e in entries.flatten() {
        let p = e.path();
        let is_live = p
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("live-agent-") && n.ends_with(".jsonl"));
        if is_live && fs::remove_file(&p).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_redacts_secrets_keys_bearer_and_blobs() {
        let raw = json!({
            "apiKey": "secret-123",
            "authorization": "Bearer super_secret_token_999",
            "note": "Call https://x.test?key=AIzaSyAbCdEfGhIjKlMnOpQrStUv and Bearer my_tok_abc123456789",
            "_inlineImageB64": "AAAAABBBBBCCCCC",
            "safe": "click @\"Новая задача\""
        });
        let clean = sanitize_value(&raw);
        assert_eq!(clean["apiKey"], "[REDACTED]");
        assert_eq!(clean["authorization"], "[REDACTED]");
        assert_eq!(clean["_inlineImageB64"], "[BLOB 15 bytes]");
        assert_eq!(clean["safe"], "click @\"Новая задача\"");
        let note = clean["note"].as_str().unwrap();
        assert!(!note.contains("AbCdEfGhIjKl"));
        assert!(!note.contains("my_tok_abc123456789"));
        assert!(note.contains("[REDACTED]"));
    }

    #[test]
    fn append_and_read_jsonl_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("live-agent-test.jsonl");
        let line = json!({"ts":"12:00:00.000","cat":"desktop_act","event":"click","ok":true}).to_string();
        append_line_to_path(&file, &line);
        let content = fs::read_to_string(&file).unwrap();
        assert_eq!(content.lines().count(), 1);
        let parsed: Value = serde_json::from_str(content.lines().next().unwrap()).unwrap();
        assert_eq!(parsed["cat"], "desktop_act");
        assert_eq!(parsed["ok"], true);
    }
}
