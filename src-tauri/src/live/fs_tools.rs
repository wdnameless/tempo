//! Direct filesystem tools for the autonomous Live dev operator.
//!
//! Provides bounded, UTF-8-safe file reading, surgical editing, writing,
//! directory tree listing, metadata inspection, and recursive code search.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde_json::{json, Value};

use super::types::bound_text;

const MAX_READ_LINES: usize = 400;
const MAX_READ_CHARS: usize = 16_000;
const MAX_LIST_ENTRIES: usize = 200;
const MAX_SEARCH_MATCHES: usize = 50;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024; // 1 MiB per file

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".tmp",
    "__pycache__",
    ".venv",
    "venv",
];

fn is_ignored_dir(name: &str) -> bool {
    IGNORED_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
}

/// Blocks reading, editing, or searching secret/credential files so the live
/// voice operator cannot accidentally exfiltrate `.env` secrets or private keys
/// into the remote Gemini Live session.
pub fn is_sensitive_path(path: &Path) -> bool {
    let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = file_name.to_ascii_lowercase();
    if lower == ".env" || lower.starts_with(".env.") {
        let allowed_template = matches!(
            lower.as_str(),
            ".env.example" | ".env.sample" | ".env.template" | ".env.dist" | ".env.schema"
        );
        return !allowed_template;
    }
    if matches!(
        lower.as_str(),
        ".npmrc"
            | ".netrc"
            | ".pypirc"
            | "id_rsa"
            | "id_ed25519"
            | "id_ecdsa"
            | "id_dsa"
            | "credentials.json"
            | "secrets.json"
            | "secrets.yaml"
            | "secrets.yml"
            | "secrets.toml"
    ) {
        return true;
    }
    if lower.starts_with("service-account") && lower.ends_with(".json") {
        return true;
    }
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("pem" | "key" | "p12" | "pfx" | "jks")
    )
}

fn looks_binary(bytes: &[u8]) -> bool {
    let probe = &bytes[..bytes.len().min(4096)];
    probe.contains(&0)
}

pub fn read_file(
    path_str: &str,
    start_line: Option<usize>,
    end_line: Option<usize>,
) -> Result<Value, String> {
    let path = Path::new(path_str.trim());
    if path.as_os_str().is_empty() {
        return Err("missing_path".into());
    }
    if is_sensitive_path(path) {
        return Err("sensitive_file_blocked".into());
    }
    if !path.is_file() {
        return Err(format!("file_not_found: {}", path.display()));
    }
    let bytes = fs::read(path).map_err(|e| format!("read_failed: {e}"))?;
    if looks_binary(&bytes) {
        return Err("binary_file_not_supported".into());
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let total_lines = lines.len();

    let start = start_line.unwrap_or(1).max(1);
    let default_end = (start + MAX_READ_LINES - 1).min(total_lines.max(1));
    let end = end_line
        .unwrap_or(default_end)
        .min(total_lines)
        .min(start.saturating_add(MAX_READ_LINES - 1));

    let mut out = String::new();
    let mut truncated = end < total_lines;
    if start <= total_lines && total_lines > 0 {
        for (idx, line) in lines[(start - 1)..end].iter().enumerate() {
            let line_no = start + idx;
            let formatted = format!("{line_no}: {line}\n");
            if out.chars().count() + formatted.chars().count() > MAX_READ_CHARS {
                truncated = true;
                break;
            }
            out.push_str(&formatted);
        }
    }

    Ok(json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "totalLines": total_lines,
        "startLine": start,
        "endLine": end,
        "truncated": truncated,
        "content": out,
    }))
}

pub fn write_file(path_str: &str, content: &str, append: bool) -> Result<Value, String> {
    let path = Path::new(path_str.trim());
    if path.as_os_str().is_empty() {
        return Err("missing_path".into());
    }
    if is_sensitive_path(path) {
        return Err("sensitive_file_blocked".into());
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir_failed: {e}"))?;
        }
    }
    if append {
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| format!("write_failed: {e}"))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("write_failed: {e}"))?;
    } else {
        fs::write(path, content.as_bytes()).map_err(|e| format!("write_failed: {e}"))?;
    }
    Ok(json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "bytes": content.len(),
        "mode": if append { "append" } else { "overwrite" },
    }))
}

pub fn edit_file(path_str: &str, target: &str, replacement: &str) -> Result<Value, String> {
    let path = Path::new(path_str.trim());
    if path.as_os_str().is_empty() {
        return Err("missing_path".into());
    }
    if is_sensitive_path(path) {
        return Err("sensitive_file_blocked".into());
    }
    if target.is_empty() {
        return Err("empty_target".into());
    }
    let content = fs::read_to_string(path).map_err(|e| format!("read_failed: {e}"))?;
    let matches = content.matches(target).count();
    if matches == 0 {
        return Err("target_not_found".into());
    }
    let updated = content.replace(target, replacement);
    fs::write(path, updated.as_bytes()).map_err(|e| format!("write_failed: {e}"))?;
    Ok(json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "replacements": matches,
    }))
}

pub fn file_info(path_str: &str) -> Result<Value, String> {
    let path = Path::new(path_str.trim());
    if path.as_os_str().is_empty() {
        return Err("missing_path".into());
    }
    if !path.exists() {
        return Ok(json!({
            "ok": true,
            "path": path.to_string_lossy(),
            "exists": false,
        }));
    }
    let meta = fs::metadata(path).map_err(|e| format!("stat_failed: {e}"))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    Ok(json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "exists": true,
        "isFile": meta.is_file(),
        "isDir": meta.is_dir(),
        "bytes": meta.len(),
        "modifiedMs": modified_ms,
    }))
}

pub fn list_dir(path_str: &str, max_depth: Option<usize>) -> Result<Value, String> {
    let root = Path::new(path_str.trim());
    if !root.is_dir() {
        return Err(format!("dir_not_found: {}", root.display()));
    }
    let depth_limit = max_depth.unwrap_or(2).clamp(1, 4);
    let mut entries = Vec::new();
    let mut truncated = false;
    collect_dir_entries(root, root, depth_limit, &mut entries, &mut truncated);
    Ok(json!({
        "ok": true,
        "path": root.to_string_lossy(),
        "count": entries.len(),
        "truncated": truncated,
        "entries": entries,
    }))
}

fn collect_dir_entries(
    root: &Path,
    dir: &Path,
    depth_left: usize,
    out: &mut Vec<Value>,
    truncated: &mut bool,
) {
    if out.len() >= MAX_LIST_ENTRIES {
        *truncated = true;
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<_> = rd.flatten().collect();
    items.sort_by_key(|e| e.file_name());

    for entry in items {
        if out.len() >= MAX_LIST_ENTRIES {
            *truncated = true;
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = path.is_dir();
        if is_dir && is_ignored_dir(&name) {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let bytes = if is_dir {
            0
        } else {
            entry.metadata().map(|m| m.len()).unwrap_or(0)
        };
        out.push(json!({
            "path": rel,
            "kind": if is_dir { "dir" } else { "file" },
            "bytes": bytes,
        }));
        if is_dir && depth_left > 1 {
            collect_dir_entries(root, &path, depth_left - 1, out, truncated);
        }
    }
}

pub fn search_files(
    root_str: &str,
    query: &str,
    extension_filter: Option<&str>,
) -> Result<Value, String> {
    let root = Path::new(root_str.trim());
    if !root.is_dir() {
        return Err(format!("dir_not_found: {}", root.display()));
    }
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Err("empty_query".into());
    }
    let ext_clean = extension_filter
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let mut matches = Vec::new();
    let mut truncated = false;
    search_walk(
        root,
        root,
        &needle,
        ext_clean.as_deref(),
        0,
        &mut matches,
        &mut truncated,
    );
    Ok(json!({
        "ok": true,
        "root": root.to_string_lossy(),
        "query": query,
        "count": matches.len(),
        "truncated": truncated,
        "matches": matches,
    }))
}

fn search_walk(
    root: &Path,
    dir: &Path,
    needle_lower: &str,
    ext_filter: Option<&str>,
    depth: usize,
    out: &mut Vec<Value>,
    truncated: &mut bool,
) {
    if depth > 8 || out.len() >= MAX_SEARCH_MATCHES {
        if out.len() >= MAX_SEARCH_MATCHES {
            *truncated = true;
        }
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<_> = rd.flatten().collect();
    items.sort_by_key(|e| e.file_name());

    for entry in items {
        if out.len() >= MAX_SEARCH_MATCHES {
            *truncated = true;
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !is_ignored_dir(&name) {
                search_walk(root, &path, needle_lower, ext_filter, depth + 1, out, truncated);
            }
            continue;
        }
        if is_sensitive_path(&path) {
            continue;
        }
        if let Some(ext) = ext_filter {
            let matches_ext = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case(ext));
            if !matches_ext {
                continue;
            }
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if size == 0 || size > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if looks_binary(&bytes) {
            continue;
        }
        let content = String::from_utf8_lossy(&bytes);
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        for (idx, line) in content.lines().enumerate() {
            if line.to_lowercase().contains(needle_lower) {
                out.push(json!({
                    "path": rel,
                    "line": idx + 1,
                    "text": bound_text(line.trim(), 200),
                }));
                if out.len() >= MAX_SEARCH_MATCHES {
                    *truncated = true;
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn write_read_edit_and_info_roundtrip() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("nested").join("hello.txt");
        let p = file.to_string_lossy().to_string();

        let w = write_file(&p, "line1\nline2\nline3\n", false).unwrap();
        assert_eq!(w["ok"], true);

        let r = read_file(&p, Some(2), Some(3)).unwrap();
        assert_eq!(r["totalLines"], 3);
        assert!(r["content"].as_str().unwrap().contains("2: line2"));
        assert!(!r["content"].as_str().unwrap().contains("1: line1"));

        let e = edit_file(&p, "line2", "LINE_TWO").unwrap();
        assert_eq!(e["replacements"], 1);
        assert!(fs::read_to_string(&file).unwrap().contains("LINE_TWO"));

        assert_eq!(edit_file(&p, "not_present", "x").unwrap_err(), "target_not_found");

        let info = file_info(&p).unwrap();
        assert_eq!(info["exists"], true);
        assert_eq!(info["isFile"], true);
    }

    #[test]
    fn list_dir_and_search_skip_ignored_dirs_and_binary_files() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".git")).unwrap();
        fs::create_dir_all(dir.path().join("node_modules/pkg")).unwrap();
        fs::create_dir_all(dir.path().join("src")).unwrap();

        fs::write(dir.path().join(".git/secret.txt"), "needle_token").unwrap();
        fs::write(dir.path().join("node_modules/pkg/index.js"), "needle_token").unwrap();
        fs::write(dir.path().join("src/main.rs"), "fn main() { let x = \"needle_token\"; }\n").unwrap();
        fs::write(dir.path().join("src/bin.dat"), b"\x00\x01needle_token\x00").unwrap();

        let root = dir.path().to_string_lossy().to_string();
        let listed = list_dir(&root, Some(3)).unwrap();
        let paths: Vec<&str> = listed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["path"].as_str())
            .collect();
        assert!(paths.contains(&"src/main.rs"));
        assert!(!paths.iter().any(|p| p.contains(".git") || p.contains("node_modules")));

        let found = search_files(&root, "needle_token", Some("rs")).unwrap();
        assert_eq!(found["count"], 1);
        assert_eq!(found["matches"][0]["path"], "src/main.rs");
        assert_eq!(found["matches"][0]["line"], 1);

        assert_eq!(
            read_file(&dir.path().join("src/bin.dat").to_string_lossy(), None, None).unwrap_err(),
            "binary_file_not_supported"
        );
    }

    #[test]
    fn sensitive_secret_files_are_blocked_in_read_edit_write_and_search() {
        let dir = tempdir().unwrap();
        let env_file = dir.path().join(".env");
        let env_example = dir.path().join(".env.example");
        let key_file = dir.path().join("server.pem");
        let ssh_key = dir.path().join("id_rsa");

        fs::write(&env_file, "API_KEY=super_secret_token\n").unwrap();
        fs::write(&env_example, "API_KEY=your_key_here\n").unwrap();
        fs::write(&key_file, "-----BEGIN PRIVATE KEY-----\n").unwrap();
        fs::write(&ssh_key, "private_ssh_material\n").unwrap();

        assert_eq!(
            read_file(&env_file.to_string_lossy(), None, None).unwrap_err(),
            "sensitive_file_blocked"
        );
        assert_eq!(
            edit_file(&env_file.to_string_lossy(), "super", "x").unwrap_err(),
            "sensitive_file_blocked"
        );
        assert_eq!(
            write_file(&env_file.to_string_lossy(), "x", false).unwrap_err(),
            "sensitive_file_blocked"
        );
        assert_eq!(
            read_file(&key_file.to_string_lossy(), None, None).unwrap_err(),
            "sensitive_file_blocked"
        );
        assert_eq!(
            read_file(&ssh_key.to_string_lossy(), None, None).unwrap_err(),
            "sensitive_file_blocked"
        );

        // Template `.env.example` stays readable for documentation/debugging.
        let example = read_file(&env_example.to_string_lossy(), None, None).unwrap();
        assert_eq!(example["ok"], true);
        assert!(example["content"].as_str().unwrap().contains("your_key_here"));

        // Recursive search skips `.env` secrets completely.
        let found = search_files(&dir.path().to_string_lossy(), "super_secret_token", None).unwrap();
        assert_eq!(found["count"], 0);
    }
}
