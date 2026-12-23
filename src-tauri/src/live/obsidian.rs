//! Native Obsidian vault discovery & direct file operations + workspace
//! environment manifest for the Live Agent.
//!
//! Reads `%APPDATA%/Obsidian/obsidian.json` (and macOS/Linux equivalents) so the
//! Live Agent always knows the user's real Obsidian vault path(s) and top-level
//! folders — and can read, search, list, create, append, and patch Markdown
//! notes directly inside the vault in <5ms even when Obsidian MCP is offline.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Value};

const MAX_LIST_ITEMS: usize = 120;
const MAX_SEARCH_RESULTS: usize = 30;
const MAX_READ_CHARS: usize = 14_000;
const MAX_SEARCH_FILE_BYTES: u64 = 512 * 1024;

const IGNORED_VAULT_DIRS: &[&str] = &[
    ".obsidian",
    ".git",
    ".trash",
    ".makemd",
    ".opencode",
    ".pnpm-store",
    ".serena",
    ".smart-env",
    ".smtcmp_json_db",
    ".space",
    "node_modules",
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianVaultInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub open: bool,
    pub folders: Vec<String>,
}

fn is_ignored_dir(name: &str) -> bool {
    name.starts_with('.') || IGNORED_VAULT_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
}

fn obsidian_config_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA") {
            out.push(PathBuf::from(appdata).join("Obsidian").join("obsidian.json"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            out.push(
                PathBuf::from(home)
                    .join("Library")
                    .join("Application Support")
                    .join("obsidian")
                    .join("obsidian.json"),
            );
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        if let Some(cfg) = std::env::var_os("XDG_CONFIG_HOME") {
            out.push(PathBuf::from(cfg).join("obsidian").join("obsidian.json"));
        }
        if let Some(home) = std::env::var_os("HOME") {
            out.push(
                PathBuf::from(home)
                    .join(".config")
                    .join("obsidian")
                    .join("obsidian.json"),
            );
        }
    }
    out
}

fn top_level_folders(vault_root: &Path) -> Vec<String> {
    let Ok(rd) = fs::read_dir(vault_root) else {
        return Vec::new();
    };
    let mut folders: Vec<String> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if is_ignored_dir(&name) {
                return None;
            }
            e.file_type().ok().filter(|ft| ft.is_dir()).map(|_| name)
        })
        .collect();
    folders.sort();
    folders.truncate(30);
    folders
}

/// Parses Obsidian's `obsidian.json` into sorted vaults (open vaults first).
pub fn parse_obsidian_config(raw: &str) -> Vec<ObsidianVaultInfo> {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(vaults_map) = val.get("vaults").and_then(Value::as_object) else {
        return Vec::new();
    };
    let mut entries: Vec<(u64, ObsidianVaultInfo)> = Vec::new();
    for (id, entry) in vaults_map {
        let Some(path_str) = entry.get("path").and_then(Value::as_str) else {
            continue;
        };
        let path = Path::new(path_str);
        if !path.is_dir() {
            continue;
        }
        let open = entry.get("open").and_then(Value::as_bool).unwrap_or(false);
        let ts = entry.get("ts").and_then(Value::as_u64).unwrap_or(0);
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(path_str)
            .to_string();
        entries.push((
            ts,
            ObsidianVaultInfo {
                id: id.clone(),
                name,
                path: path_str.to_string(),
                open,
                folders: top_level_folders(path),
            },
        ));
    }
    entries.sort_by(|a, b| b.1.open.cmp(&a.1.open).then_with(|| b.0.cmp(&a.0)));
    entries.into_iter().map(|(_, v)| v).collect()
}

/// Discovers installed Obsidian vaults on this machine (open vault first).
pub fn discover_vaults() -> Vec<ObsidianVaultInfo> {
    for cfg_path in obsidian_config_candidates() {
        if let Ok(raw) = fs::read_to_string(&cfg_path) {
            let found = parse_obsidian_config(&raw);
            if !found.is_empty() {
                return found;
            }
        }
    }
    Vec::new()
}

fn select_vault(vault_hint: Option<&str>) -> Result<ObsidianVaultInfo, String> {
    let vaults = discover_vaults();
    if vaults.is_empty() {
        return Err("obsidian_vault_not_found: no Obsidian vault registered in obsidian.json".into());
    }
    if let Some(hint) = vault_hint.map(str::trim).filter(|s| !s.is_empty()) {
        let lower = hint.to_ascii_lowercase();
        if let Some(v) = vaults.iter().find(|v| {
            v.name.to_ascii_lowercase() == lower
                || v.path.to_ascii_lowercase() == lower
                || v.id.eq_ignore_ascii_case(hint)
        }) {
            return Ok(v.clone());
        }
    }
    Ok(vaults.into_iter().next().unwrap())
}

/// Resolves a vault-relative note path safely inside `vault_root`.
/// Rejects `..` traversal or paths escaping the vault, strips accidental leading
/// vault-root prefixes, and optionally appends `.md` for note paths.
pub fn resolve_vault_path(
    vault_root: &Path,
    raw_path: &str,
    ensure_md: bool,
) -> Result<(PathBuf, String), String> {
    let mut trimmed = raw_path.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("missing_path".into());
    }

    // If the model passed an absolute path inside this vault, strip the vault prefix gracefully.
    let vault_norm = vault_root
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string();
    let lower_trimmed = trimmed.to_ascii_lowercase();
    let lower_vault = vault_norm.to_ascii_lowercase();
    if lower_trimmed.starts_with(&format!("{lower_vault}/")) {
        trimmed = trimmed[vault_norm.len() + 1..].to_string();
    } else if Path::new(&trimmed).is_absolute() {
        return Err(format!(
            "path_outside_obsidian_vault: use a path relative to vault root '{}', e.g. 'Projects/Note.md'",
            vault_root.display()
        ));
    }

    let trimmed = trimmed.trim_start_matches('/');
    if trimmed.is_empty() {
        return Err("missing_path".into());
    }

    let rel_str = if ensure_md && Path::new(trimmed).extension().is_none() {
        format!("{trimmed}.md")
    } else {
        trimmed.to_string()
    };

    let rel = Path::new(&rel_str);
    let mut clean_rel = PathBuf::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.eq_ignore_ascii_case(".obsidian") || s.eq_ignore_ascii_case(".git") {
                    return Err("obsidian_internal_dir_blocked".into());
                }
                clean_rel.push(seg);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("path_traversal_blocked".into());
            }
        }
    }
    if clean_rel.as_os_str().is_empty() {
        return Err("missing_path".into());
    }

    let full = vault_root.join(&clean_rel);
    if super::fs_tools::is_sensitive_path(&full) {
        return Err("sensitive_file_blocked".into());
    }
    let display_rel = clean_rel.to_string_lossy().replace('\\', "/");
    Ok((full, display_rel))
}

fn list_vault_dir(vault_root: &Path, subdir: Option<&str>) -> Result<Value, String> {
    let target = match subdir.map(str::trim).filter(|s| !s.is_empty() && *s != "/" && *s != ".") {
        Some(sub) => {
            let (full, _) = resolve_vault_path(vault_root, sub, false)?;
            full
        }
        None => vault_root.to_path_buf(),
    };
    if !target.is_dir() {
        return Err(format!("folder_not_found_in_vault: {}", target.display()));
    }
    let mut folders = Vec::new();
    let mut notes = Vec::new();
    let rd = fs::read_dir(&target).map_err(|e| format!("read_dir_failed: {e}"))?;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_ignored_dir(&name) {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        let rel = entry
            .path()
            .strip_prefix(vault_root)
            .unwrap_or(&entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        if ft.is_dir() {
            folders.push(rel);
        } else if ft.is_file() {
            notes.push(rel);
        }
    }
    folders.sort();
    notes.sort();
    let truncated = folders.len() + notes.len() > MAX_LIST_ITEMS;
    folders.truncate(MAX_LIST_ITEMS / 2);
    notes.truncate(MAX_LIST_ITEMS);
    Ok(json!({
        "ok": true,
        "vaultPath": vault_root.to_string_lossy(),
        "folder": subdir.unwrap_or(""),
        "folders": folders,
        "notes": notes,
        "truncated": truncated,
    }))
}

fn search_vault_walk(
    vault_root: &Path,
    dir: &Path,
    needle_lower: &str,
    depth: usize,
    out: &mut Vec<Value>,
) {
    if depth > 6 || out.len() >= MAX_SEARCH_RESULTS {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= MAX_SEARCH_RESULTS {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if is_ignored_dir(&name) {
            continue;
        }
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            search_vault_walk(vault_root, &path, needle_lower, depth + 1, out);
            continue;
        }
        if !ft.is_file() {
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        if !matches!(ext.as_deref(), Some("md" | "txt" | "canvas")) {
            continue;
        }
        let rel = path
            .strip_prefix(vault_root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if rel.to_ascii_lowercase().contains(needle_lower) {
            out.push(json!({ "path": rel, "matchType": "filename" }));
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&path) {
            for (idx, line) in content.lines().enumerate() {
                if line.to_ascii_lowercase().contains(needle_lower) {
                    let snippet: String = line.trim().chars().take(180).collect();
                    out.push(json!({
                        "path": rel,
                        "matchType": "content",
                        "line": idx + 1,
                        "snippet": snippet,
                    }));
                    break;
                }
            }
        }
    }
}

/// Executes the unified `obsidian_vault` tool against a vault root.
pub fn execute_in_vault(vault: &ObsidianVaultInfo, args: &Value) -> Result<Value, String> {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "info".into());
    let root = Path::new(&vault.path);

    match action.as_str() {
        "info" => Ok(json!({
            "ok": true,
            "vaultName": vault.name,
            "vaultPath": vault.path,
            "open": vault.open,
            "folders": vault.folders,
        })),
        "list" => {
            let folder = args
                .get("folder")
                .or_else(|| args.get("path"))
                .and_then(Value::as_str);
            list_vault_dir(root, folder)
        }
        "search" => {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing_query".to_string())?;
            let needle = query.to_ascii_lowercase();
            let mut matches = Vec::new();
            search_vault_walk(root, root, &needle, 0, &mut matches);
            Ok(json!({
                "ok": true,
                "vaultName": vault.name,
                "vaultPath": vault.path,
                "query": query,
                "count": matches.len(),
                "matches": matches,
            }))
        }
        "read" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_path".to_string())?;
            let (full, rel) = resolve_vault_path(root, raw_path, true)?;
            if !full.is_file() {
                return Err(format!("note_not_found_in_vault: {rel}"));
            }
            let raw = fs::read_to_string(&full).map_err(|e| format!("read_failed: {e}"))?;
            let total_chars = raw.chars().count();
            let truncated = total_chars > MAX_READ_CHARS;
            let content: String = raw.chars().take(MAX_READ_CHARS).collect();
            Ok(json!({
                "ok": true,
                "vaultName": vault.name,
                "path": rel,
                "resolvedPath": full.to_string_lossy(),
                "totalChars": total_chars,
                "truncated": truncated,
                "content": content,
            }))
        }
        "write" | "append" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_path".to_string())?;
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_content".to_string())?;
            let append = action == "append"
                || args.get("append").and_then(Value::as_bool).unwrap_or(false);
            let (full, rel) = resolve_vault_path(root, raw_path, true)?;
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("mkdir_failed: {e}"))?;
            }
            let payload = if append && full.is_file() && !content.starts_with('\n') {
                format!("\n{content}")
            } else {
                content.to_string()
            };
            if append {
                let mut f = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&full)
                    .map_err(|e| format!("write_failed: {e}"))?;
                f.write_all(payload.as_bytes())
                    .map_err(|e| format!("write_failed: {e}"))?;
                let _ = f.sync_all();
            } else {
                let mut f = OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(&full)
                    .map_err(|e| format!("write_failed: {e}"))?;
                f.write_all(payload.as_bytes())
                    .map_err(|e| format!("write_failed: {e}"))?;
                let _ = f.sync_all();
            }
            let meta = fs::metadata(&full).map_err(|e| format!("verify_failed: {e}"))?;
            let verified = meta.is_file()
                && if append {
                    meta.len() >= payload.len() as u64
                } else {
                    meta.len() == payload.len() as u64
                };
            if !verified {
                return Err("write_verification_failed".into());
            }
            Ok(json!({
                "ok": true,
                "verified": true,
                "vaultName": vault.name,
                "path": rel,
                "resolvedPath": full.to_string_lossy(),
                "diskBytes": meta.len(),
                "mode": if append { "append" } else { "write" },
            }))
        }
        "patch" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_path".to_string())?;
            let target = args
                .get("target")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing_target".to_string())?;
            let replacement = args
                .get("replacement")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_replacement".to_string())?;
            let (full, rel) = resolve_vault_path(root, raw_path, true)?;
            let before = fs::read_to_string(&full).map_err(|e| format!("read_failed: {e}"))?;
            let matches = before.matches(target).count();
            if matches == 0 {
                return Err("target_not_found".into());
            }
            let after = before.replace(target, replacement);
            fs::write(&full, after.as_bytes()).map_err(|e| format!("write_failed: {e}"))?;
            let verified = fs::read_to_string(&full)
                .map(|disk| disk == after)
                .unwrap_or(false);
            if !verified {
                return Err("patch_verification_failed".into());
            }
            Ok(json!({
                "ok": true,
                "verified": true,
                "vaultName": vault.name,
                "path": rel,
                "resolvedPath": full.to_string_lossy(),
                "replacements": matches,
            }))
        }
        other => Err(format!(
            "unknown_obsidian_action: {other} (expected info | list | search | read | write | append | patch)"
        )),
    }
}

/// Entrypoint for the Live `obsidian_vault` tool.
pub fn execute_obsidian_tool(args: &Value) -> Result<Value, String> {
    let vault_hint = args.get("vault").and_then(Value::as_str);
    let vault = select_vault(vault_hint)?;
    execute_in_vault(&vault, args)
}

/// Builds a concise, grounded environment manifest injected into the Live Agent
/// system prompt at session start: current date/time, user directories, Obsidian
/// vault(s) with folder structure, and connected/failed MCP servers & exact tool names.
pub fn build_environment_manifest(
    mcp_status: &HashMap<String, Result<Vec<String>, String>>,
) -> String {
    let mut lines: Vec<String> = Vec::new();
    lines.push("\n\n## СРЕДА ПОЛЬЗОВАТЕЛЯ (ФАКТЫ, ПРОВЕРЕННЫЕ СИСТЕМОЙ)".into());

    let now = chrono::Local::now();
    lines.push(format!(
        "- Текущая локальная дата и время: {} ({})",
        now.format("%Y-%m-%d %H:%M"),
        now.format("%A")
    ));

    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let h = PathBuf::from(home);
        let desktop = h.join("Desktop");
        let docs = h.join("Documents");
        lines.push(format!(
            "- Домашняя папка: {} (Рабочий стол: {}, Документы: {})",
            h.display(),
            desktop.display(),
            docs.display()
        ));
    }

    let vaults = discover_vaults();
    if let Some(primary) = vaults.first() {
        let folder_list = if primary.folders.is_empty() {
            "(корень)".to_string()
        } else {
            primary.folders.iter().take(18).cloned().collect::<Vec<_>>().join(", ")
        };
        lines.push(format!(
            "- Активный Obsidian Vault: «{}» по пути `{}` | Папки верхнего уровня: {}",
            primary.name, primary.path, folder_list
        ));
        lines.push(
            "  ПРАВИЛО OBSIDIAN: Когда пользователь просит записать/найти/прочитать в Obsidian (Обсидиан/волт), используй `mcp__obsidian__*` (если подключён ниже) ИЛИ нативный инструмент `obsidian_vault(action=..., path='Папка/Имя.md', content=...)`. НИКОГДА не используй `tempo_create_note` для Obsidian и НИКОГДА не вызывай `fs_write_file` с относительным путём!"
                .into(),
        );
    }

    if mcp_status.is_empty() {
        lines.push("- MCP-серверы не настроены: не вызывай `mcp__*`, для Obsidian используй нативный `obsidian_vault`.".into());
    }

    if !mcp_status.is_empty() {
        let mut servers: Vec<&String> = mcp_status.keys().collect();
        servers.sort();
        let mut connected = Vec::new();
        let mut failed = Vec::new();
        for srv in servers {
            match &mcp_status[srv] {
                Ok(tools) => {
                    let preview: Vec<String> = tools.iter().take(12).cloned().collect();
                    let extra = if tools.len() > 12 {
                        format!(" (+{} ещё)", tools.len() - 12)
                    } else {
                        String::new()
                    };
                    connected.push(format!("`{srv}` ({} тулов: {}{extra})", tools.len(), preview.join(", ")));
                }
                Err(err) => {
                    failed.push(format!("`{srv}` (ошибка подключения: {err})"));
                }
            }
        }
        if !connected.is_empty() {
            lines.push(format!("- Подключённые MCP-серверы (активно используй их!): {}", connected.join("; ")));
        }
        if !failed.is_empty() {
            lines.push(format!(
                "- MCP-серверы НЕ запустились при старте: {}. Не выдумывай их вызовы; для Obsidian используй нативный `obsidian_vault` и при запросе честно сообщи причину ошибки MCP.",
                failed.join("; ")
            ));
        }
    }

    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn resolves_vault_paths_and_blocks_escape() {
        let dir = tempdir().unwrap();
        let root = dir.path();

        let (full, rel) = resolve_vault_path(root, "1. Projects/Tempo Plan", true).unwrap();
        assert_eq!(rel, "1. Projects/Tempo Plan.md");
        assert_eq!(full, root.join("1. Projects").join("Tempo Plan.md"));

        // Absolute path inside the vault is normalized cleanly
        let inside_abs = root.join("Journal").join("2026-12-23.md");
        let (_, rel2) = resolve_vault_path(root, &inside_abs.to_string_lossy(), true).unwrap();
        assert_eq!(rel2, "Journal/2026-12-23.md");

        // Escape attempts and internal dirs are blocked
        assert!(resolve_vault_path(root, "../outside.md", true).is_err());
        assert!(resolve_vault_path(root, ".obsidian/app.json", false).is_err());
        assert!(resolve_vault_path(root, "C:\\Windows\\system32\\evil.md", true).is_err());
    }

    #[test]
    fn write_append_read_search_patch_and_list_inside_vault() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("1. Projects")).unwrap();
        fs::create_dir_all(dir.path().join(".obsidian")).unwrap();
        fs::write(dir.path().join(".obsidian/secret.md"), "hidden").unwrap();

        let vault = ObsidianVaultInfo {
            id: "v1".into(),
            name: "TestVault".into(),
            path: dir.path().to_string_lossy().to_string(),
            open: true,
            folders: vec!["1. Projects".into()],
        };

        let w = execute_in_vault(
            &vault,
            &json!({ "action": "write", "path": "1. Projects/Roadmap", "content": "# Roadmap\n- Alpha" }),
        )
        .unwrap();
        assert_eq!(w["verified"], true);
        assert_eq!(w["path"], "1. Projects/Roadmap.md");

        let a = execute_in_vault(
            &vault,
            &json!({ "action": "append", "path": "1. Projects/Roadmap.md", "content": "- Beta" }),
        )
        .unwrap();
        assert_eq!(a["verified"], true);

        let r = execute_in_vault(&vault, &json!({ "action": "read", "path": "1. Projects/Roadmap" })).unwrap();
        assert!(r["content"].as_str().unwrap().contains("- Alpha\n- Beta"));

        let p = execute_in_vault(
            &vault,
            &json!({ "action": "patch", "path": "1. Projects/Roadmap.md", "target": "- Beta", "replacement": "- Beta (done)" }),
        )
        .unwrap();
        assert_eq!(p["verified"], true);

        let s = execute_in_vault(&vault, &json!({ "action": "search", "query": "Beta (done)" })).unwrap();
        assert_eq!(s["count"], 1);
        assert_eq!(s["matches"][0]["path"], "1. Projects/Roadmap.md");

        let l = execute_in_vault(&vault, &json!({ "action": "list", "folder": "1. Projects" })).unwrap();
        assert_eq!(l["notes"][0], "1. Projects/Roadmap.md");
    }

    #[test]
    fn parse_obsidian_config_sorts_open_vault_first() {
        let dir1 = tempdir().unwrap();
        let dir2 = tempdir().unwrap();
        let raw = json!({
            "vaults": {
                "old": { "path": dir1.path().to_string_lossy(), "ts": 100, "open": false },
                "cur": { "path": dir2.path().to_string_lossy(), "ts": 200, "open": true }
            }
        })
        .to_string();
        let parsed = parse_obsidian_config(&raw);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "cur");
        assert!(parsed[0].open);
    }
}
