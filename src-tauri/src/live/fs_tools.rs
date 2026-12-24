//! Direct filesystem tools for the autonomous Live dev operator.
//!
//! Provides bounded, UTF-8-safe file reading, surgical editing, writing,
//! directory tree listing, metadata inspection, and recursive code search.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant, UNIX_EPOCH};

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
    ".pnpm-store",
    ".cache",
    "$RECYCLE.BIN",
    "System Volume Information",
    "obsidian-live-bridge",
];

fn is_ignored_dir(name: &str) -> bool {
    IGNORED_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
}

fn is_sensitive_path_raw(path: &Path) -> bool {
    // Block sensitive credential/key directories anywhere in the path
    for comp in path.components() {
        let part = comp.as_os_str().to_string_lossy().to_ascii_lowercase();
        if matches!(
            part.as_str(),
            ".ssh" | ".aws" | ".gnupg" | ".kube" | ".tempo-keys" | "obsidian-live-bridge"
        ) {
            return true;
        }
    }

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
            | ".git-credentials"
            | "id_rsa"
            | "id_ed25519"
            | "id_ecdsa"
            | "id_dsa"
            | "credentials.json"
            | "secrets.json"
            | "secrets.yaml"
            | "secrets.yml"
            | "secrets.toml"
            | "token.json"
            | "auth.json"
            | "tempo.key"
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
        Some("pem" | "key" | "p12" | "pfx" | "jks" | "kdbx" | "ppk" | "jwk" | "keystore")
    )
}

/// Blocks reading, editing, or searching secret/credential files so the live
/// voice operator cannot accidentally exfiltrate `.env` secrets or private keys
/// into the remote Gemini Live session (also resolves symlinks/junctions).
pub fn is_sensitive_path(path: &Path) -> bool {
    if is_sensitive_path_raw(path) {
        return true;
    }
    if let Ok(canon) = fs::canonicalize(path) {
        if is_sensitive_path_raw(&canon) {
            return true;
        }
    }
    false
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

fn resolve_display_path(path: &Path) -> String {
    let raw = fs::canonicalize(path)
        .or_else(|_| {
            if path.is_absolute() {
                Ok(path.to_path_buf())
            } else {
                std::env::current_dir().map(|cwd| cwd.join(path))
            }
        })
        .unwrap_or_else(|_| path.to_path_buf());
    let s = raw.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

pub fn write_file(path_str: &str, content: &str, append: bool) -> Result<Value, String> {
    let path = Path::new(path_str.trim());
    if path.as_os_str().is_empty() {
        return Err("missing_path".into());
    }
    if !path.is_absolute() {
        return Err(
            "relative_path_not_allowed: fs_write_file requires an absolute path (e.g. C:\\Users\\...\\Desktop\\file.txt). For Obsidian notes use obsidian_vault(action='write', path='Folder/Note.md', content=...) instead."
                .into(),
        );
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
        let _ = f.sync_all();
    } else {
        let mut f = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(path)
            .map_err(|e| format!("write_failed: {e}"))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("write_failed: {e}"))?;
        let _ = f.sync_all();
    }
    let meta = fs::metadata(path).map_err(|e| format!("write_verification_failed: {e}"))?;
    let expected = content.len() as u64;
    let verified = meta.is_file() && if append { meta.len() >= expected } else { meta.len() == expected };
    if !verified {
        return Err(format!(
            "write_verification_failed: expected {} bytes on disk, found {}",
            expected,
            meta.len()
        ));
    }
    Ok(json!({
        "ok": true,
        "verified": true,
        "path": path.to_string_lossy(),
        "resolvedPath": resolve_display_path(path),
        "bytes": content.len(),
        "diskBytes": meta.len(),
        "mode": if append { "append" } else { "overwrite" },
    }))
}

pub fn edit_file(path_str: &str, target: &str, replacement: &str) -> Result<Value, String> {
    let path = Path::new(path_str.trim());
    if path.as_os_str().is_empty() {
        return Err("missing_path".into());
    }
    if !path.is_absolute() {
        return Err(
            "relative_path_not_allowed: fs_edit_file requires an absolute path. For Obsidian notes use obsidian_vault(action='patch', ...) instead."
                .into(),
        );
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
    let disk_after =
        fs::read_to_string(path).map_err(|e| format!("edit_verification_failed: {e}"))?;
    if disk_after != updated {
        return Err("edit_verification_failed: file_content_mismatch".into());
    }
    Ok(json!({
        "ok": true,
        "verified": true,
        "path": path.to_string_lossy(),
        "resolvedPath": resolve_display_path(path),
        "diskBytes": disk_after.len(),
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
    let default_depth = if root.parent().is_none() { 1 } else { 2 };
    let depth_limit = max_depth.unwrap_or(default_depth).clamp(1, 4);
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

    let mut child_dirs = Vec::new();
    for entry in items {
        if out.len() >= MAX_LIST_ENTRIES {
            *truncated = true;
            break;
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
            child_dirs.push(path);
        }
    }
    for dir in child_dirs {
        if out.len() >= MAX_LIST_ENTRIES {
            *truncated = true;
            return;
        }
        collect_dir_entries(root, &dir, depth_left - 1, out, truncated);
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
    let mut timed_out = false;
    let deadline = Instant::now() + Duration::from_millis(1500);
    search_walk(
        root,
        root,
        &needle,
        ext_clean.as_deref(),
        0,
        deadline,
        &mut matches,
        &mut truncated,
        &mut timed_out,
    );
    Ok(json!({
        "ok": true,
        "root": root.to_string_lossy(),
        "query": query,
        "count": matches.len(),
        "truncated": truncated,
        "timedOut": timed_out,
        "matches": matches,
    }))
}

fn search_walk(
    root: &Path,
    dir: &Path,
    needle_lower: &str,
    ext_filter: Option<&str>,
    depth: usize,
    deadline: Instant,
    out: &mut Vec<Value>,
    truncated: &mut bool,
    timed_out: &mut bool,
) {
    if Instant::now() >= deadline {
        *truncated = true;
        *timed_out = true;
        return;
    }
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
        if Instant::now() >= deadline {
            *truncated = true;
            *timed_out = true;
            return;
        }
        if out.len() >= MAX_SEARCH_MATCHES {
            *truncated = true;
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !is_ignored_dir(&name) {
                search_walk(
                    root,
                    &path,
                    needle_lower,
                    ext_filter,
                    depth + 1,
                    deadline,
                    out,
                    truncated,
                    timed_out,
                );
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

/// Scans a project directory and produces structured context-aware analytics:
/// language breakdown (files + LOC), detected stack manifests, top-level layout,
/// and git branch/status/recent commits (best-effort, strictly read-only).
pub fn analyze_project(root_str: &str) -> Result<Value, String> {
    let root = Path::new(root_str.trim());
    if !root.is_dir() {
        return Err(format!("dir_not_found: {}", root.display()));
    }

    const MAX_FILES: usize = 4000;
    const MAX_FILE_BYTES: u64 = 512 * 1024;
    let mut lang_files: BTreeMap<String, usize> = BTreeMap::new();
    let mut lang_lines: BTreeMap<String, usize> = BTreeMap::new();
    let mut total_files = 0usize;
    let mut total_lines = 0usize;
    let mut total_bytes = 0u64;
    let mut truncated = false;

    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if path.is_dir() {
                if !is_ignored_dir(&name) {
                    stack.push(path);
                }
                continue;
            }
            if total_files >= MAX_FILES {
                truncated = true;
                break;
            }
            if is_sensitive_path(&path) {
                continue;
            }
            total_files += 1;
            let bytes_len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            total_bytes += bytes_len;
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_else(|| "other".into());
            let lang = match ext.as_str() {
                "rs" => "Rust",
                "ts" | "tsx" => "TypeScript",
                "js" | "jsx" | "mjs" | "cjs" => "JavaScript",
                "py" => "Python",
                "go" => "Go",
                "md" => "Markdown",
                "json" => "JSON",
                "toml" | "yaml" | "yml" => "Config",
                "css" | "scss" | "html" => "Web/CSS",
                "sql" => "SQL",
                _ => "Other",
            };
            *lang_files.entry(lang.to_string()).or_insert(0) += 1;
            if bytes_len <= MAX_FILE_BYTES && lang != "Other" {
                if let Ok(raw) = fs::read(&path) {
                    if !looks_binary(&raw) {
                        let lines = raw.iter().filter(|&&b| b == b'\n').count() + 1;
                        total_lines += lines;
                        *lang_lines.entry(lang.to_string()).or_insert(0) += lines;
                    }
                }
            }
        }
        if truncated {
            break;
        }
    }

    let manifest_names = [
        "Cargo.toml",
        "package.json",
        "pyproject.toml",
        "go.mod",
        "README.md",
        "CONTEXT.md",
        "docker-compose.yml",
        "Dockerfile",
    ];
    let manifests: Vec<String> = manifest_names
        .iter()
        .filter(|m| root.join(m).is_file())
        .map(|m| (*m).to_string())
        .collect();

    let mut top_level: Vec<String> = fs::read_dir(root)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| {
            let n = e.file_name().to_string_lossy().to_string();
            if e.path().is_dir() {
                format!("{n}/")
            } else {
                n
            }
        })
        .filter(|n| !is_ignored_dir(n.trim_end_matches('/')))
        .collect();
    top_level.sort();
    top_level.truncate(30);

    // Best-effort git summary (branch + dirty count + last 5 commits)
    let git_summary = if root.join(".git").exists() {
        let run_git = |args: &[&str]| -> Option<String> {
            let mut cmd = std::process::Command::new("git");
            cmd.args(args).current_dir(root);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let out = cmd.output().ok()?;
            if out.status.success() {
                Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
            } else {
                None
            }
        };
        let branch = run_git(&["rev-parse", "--abbrev-ref", "HEAD"]);
        let dirty_count = run_git(&["status", "--porcelain"])
            .map(|s| if s.is_empty() { 0 } else { s.lines().count() })
            .unwrap_or(0);
        let recent_commits: Vec<String> = run_git(&["log", "-n", "5", "--oneline"])
            .map(|s| s.lines().map(str::to_string).collect())
            .unwrap_or_default();
        Some(json!({
            "branch": branch,
            "dirtyFiles": dirty_count,
            "recentCommits": recent_commits,
        }))
    } else {
        None
    };

    let mut breakdown: Vec<Value> = lang_files
        .into_iter()
        .map(|(lang, files)| {
            let lines = lang_lines.get(&lang).copied().unwrap_or(0);
            json!({ "language": lang, "files": files, "lines": lines })
        })
        .collect();
    breakdown.sort_by(|a, b| {
        b["lines"]
            .as_u64()
            .unwrap_or(0)
            .cmp(&a["lines"].as_u64().unwrap_or(0))
    });

    Ok(json!({
        "ok": true,
        "path": root.to_string_lossy(),
        "totalFiles": total_files,
        "totalLines": total_lines,
        "totalBytes": total_bytes,
        "truncated": truncated,
        "manifests": manifests,
        "topLevel": top_level,
        "languages": breakdown,
        "git": git_summary,
    }))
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
        assert_eq!(w["verified"], true);
        assert_eq!(w["diskBytes"], 18);
        assert!(w["resolvedPath"].as_str().is_some_and(|s| s.ends_with("hello.txt")));

        let r = read_file(&p, Some(2), Some(3)).unwrap();
        assert_eq!(r["totalLines"], 3);
        assert!(r["content"].as_str().unwrap().contains("2: line2"));
        assert!(!r["content"].as_str().unwrap().contains("1: line1"));

        let e = edit_file(&p, "line2", "LINE_TWO").unwrap();
        assert_eq!(e["verified"], true);
        assert_eq!(e["replacements"], 1);
        assert!(fs::read_to_string(&file).unwrap().contains("LINE_TWO"));

        assert_eq!(edit_file(&p, "not_present", "x").unwrap_err(), "target_not_found");

        let info = file_info(&p).unwrap();
        assert_eq!(info["exists"], true);
        assert_eq!(info["isFile"], true);

        // Relative paths must be rejected so the agent can never drop files next to tempo.exe
        assert!(write_file("stray-note.md", "oops", false)
            .unwrap_err()
            .starts_with("relative_path_not_allowed"));
        assert!(edit_file("stray-note.md", "a", "b")
            .unwrap_err()
            .starts_with("relative_path_not_allowed"));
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
        assert_eq!(found["timedOut"], false);

        assert_eq!(
            read_file(&dir.path().join("src/bin.dat").to_string_lossy(), None, None).unwrap_err(),
            "binary_file_not_supported"
        );
    }

    #[test]
    fn list_dir_keeps_top_level_siblings_before_deep_children() {
        let dir = tempdir().unwrap();
        let nested = dir.path().join("aaa");
        fs::create_dir_all(&nested).unwrap();
        for i in 0..MAX_LIST_ENTRIES {
            fs::write(nested.join(format!("file_{i:03}.txt")), "x").unwrap();
        }
        fs::create_dir(dir.path().join("session logs")).unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let listed = list_dir(&root, Some(2)).unwrap();
        let paths: Vec<&str> = listed["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["path"].as_str())
            .collect();
        assert!(paths.contains(&"session logs"));
        assert!(listed["truncated"].as_bool().unwrap());
    }

    #[test]
    fn sensitive_secret_files_are_blocked_in_read_edit_write_and_search() {
        assert!(is_sensitive_path(Path::new("Tempo/Obsidian-Live-Bridge/obsidian-live-bridge-test.json")));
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

    #[test]
    fn analyze_project_summarizes_languages_and_manifests() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("Cargo.toml"), "[package]\nname = \"demo\"\n").unwrap();
        fs::write(dir.path().join("src/main.rs"), "fn main() {\n    println!(\"hi\");\n}\n").unwrap();
        fs::write(dir.path().join("src/app.ts"), "export const x = 1;\n").unwrap();

        let report = analyze_project(&dir.path().to_string_lossy()).unwrap();
        assert_eq!(report["ok"], true);
        assert!(report["totalFiles"].as_u64().unwrap() >= 3);
        assert!(report["totalLines"].as_u64().unwrap() >= 4);
        let manifests = report["manifests"].as_array().unwrap();
        assert!(manifests.iter().any(|m| m.as_str() == Some("Cargo.toml")));
        let langs = report["languages"].as_array().unwrap();
        assert!(langs.iter().any(|l| l["language"] == "Rust"));
    }
}
