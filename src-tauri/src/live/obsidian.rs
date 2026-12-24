//! Native Obsidian vault discovery & direct file operations + workspace
//! environment manifest for the Live Agent.
//!
//! Reads `%APPDATA%/Obsidian/obsidian.json` (and macOS/Linux equivalents) so the
//! Live Agent always knows the user's real Obsidian vault path(s) and top-level
//! folders — and can read, search, list, create, append, and patch Markdown
//! notes directly inside the vault in <5ms even when Obsidian MCP is offline.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const OBSIDIAN_BRIDGE_PROTOCOL: u32 = 1;
const OBSIDIAN_BRIDGE_MAX_RESPONSE_BYTES: u64 = 1024 * 1024;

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

#[derive(Debug, Clone, Default)]
struct KanbanPluginConfig {
    template_path: Option<String>,
    board_path: Option<String>,
    target_column: Option<String>,
}

fn kanban_plugin_config(root: &Path) -> KanbanPluginConfig {
    let mut out = KanbanPluginConfig::default();
    let plugins_dir = root.join(".obsidian").join("plugins");
    let Ok(rd) = fs::read_dir(&plugins_dir) else {
        return out;
    };
    let mut dirs: Vec<PathBuf> = rd.filter_map(Result::ok).map(|e| e.path()).collect();
    dirs.sort();
    for dir in dirs {
        let Ok(raw) = fs::read_to_string(dir.join("data.json")) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if value.get("kanbanNewTask").is_none() && value.get("kanbanAutoLinks").is_none() {
            continue;
        }
        if let Some(template) = value
            .pointer("/kanbanNewTask/templatePath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.template_path = Some(template.to_string());
        }
        if let Some(board) = value
            .pointer("/kanbanAutoLinks/kanbanFile")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.board_path = Some(board.to_string());
        }
        if let Some(column) = value
            .pointer("/kanbanAutoLinks/targetColumn")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.target_column = Some(column.to_string());
        }
        if out.template_path.is_some() || out.board_path.is_some() {
            break;
        }
    }
    out
}

fn render_kanban_template(mut content: String, title: &str) -> String {
    let now = chrono::Local::now();
    let today = now.format("%Y-%m-%d").to_string();
    content = content
        .replace("<% tp.file.title %>", title)
        .replace("<% tp.date.now(\"YYYY-MM-DD\") %>", &today)
        .replace("<% tp.date.now() %>", &today)
        .replace("<% tp.file.cursor() %>", "");
    while let Some(start) = content.find("<%") {
        let Some(rel_end) = content[start + 2..].find("%>") else {
            break;
        };
        let end = start + 2 + rel_end + 2;
        let token = content[start + 2..start + 2 + rel_end].to_string();
        let replacement = if token.contains("tp.file.title") {
            title.to_string()
        } else if token.contains("tp.date.now") {
            let fmt = token
                .split('"')
                .nth(1)
                .or_else(|| token.split('\'').nth(1))
                .unwrap_or("%Y-%m-%d");
            now.format(fmt).to_string()
        } else {
            String::new()
        };
        content.replace_range(start..end, &replacement);
    }
    content
}

fn sanitize_note_title(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '#' | '^' | '[' | ']'))
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        "Без названия".into()
    } else {
        trimmed.to_string()
    }
}

fn is_kanban_board_content(raw: &str) -> bool {
    raw.lines().take(16).any(|line| {
        let lower = line.trim().to_ascii_lowercase();
        lower.starts_with("kanban-plugin:") && lower.contains("board")
    })
}

fn find_board_in_vault(root: &Path) -> Option<String> {
    fn walk(root: &Path, dir: &Path, depth: usize, visited: &mut usize) -> Option<String> {
        if depth > 4 || *visited > 600 {
            return None;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return None;
        };
        let mut entries: Vec<PathBuf> = rd.filter_map(Result::ok).map(|e| e.path()).collect();
        entries.sort();
        for path in entries {
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if is_ignored_dir(name) {
                continue;
            }
            let Ok(meta) = path.metadata() else {
                continue;
            };
            if meta.is_dir() {
                if let Some(found) = walk(root, &path, depth + 1, visited) {
                    return Some(found);
                }
            } else if meta.is_file()
                && meta.len() <= MAX_SEARCH_FILE_BYTES
                && path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("md"))
            {
                *visited += 1;
                if let Ok(raw) = fs::read_to_string(&path) {
                    if is_kanban_board_content(&raw) {
                        if let Ok(rel) = path.strip_prefix(root) {
                            return Some(rel.to_string_lossy().replace('\\', "/"));
                        }
                    }
                }
            }
        }
        None
    }
    let mut visited = 0;
    walk(root, root, 0, &mut visited)
}

fn insert_kanban_card(
    content: &str,
    note_name: &str,
    column: Option<&str>,
) -> Result<(String, bool, String), String> {
    let link = format!("[[{note_name}]]");
    if content.contains(&link) {
        return Ok((content.to_string(), false, column.unwrap_or("").to_string()));
    }
    let lines: Vec<&str> = content.lines().collect();
    let want = column.map(str::trim).filter(|s| !s.is_empty());
    let mut target: Option<(usize, String)> = None;
    for (idx, line) in lines.iter().enumerate() {
        let Some(heading) = line.trim_start().strip_prefix("## ") else {
            continue;
        };
        let name = heading.trim();
        if let Some(want) = want {
            if name.eq_ignore_ascii_case(want) {
                target = Some((idx, name.to_string()));
                break;
            }
        } else if target.is_none() {
            target = Some((idx, name.to_string()));
        }
    }
    let Some((heading_idx, column_name)) = target else {
        let available: Vec<String> = lines
            .iter()
            .filter_map(|l| l.trim_start().strip_prefix("## ").map(|s| s.trim().to_string()))
            .collect();
        return Err(format!(
            "kanban_column_not_found: requested={:?} available={:?}",
            column.unwrap_or("first"),
            available
        ));
    };
    let mut out = String::with_capacity(content.len() + link.len() + 12);
    for (idx, line) in lines.iter().enumerate() {
        out.push_str(line);
        out.push('\n');
        if idx == heading_idx {
            out.push_str("- [ ] ");
            out.push_str(&link);
            out.push('\n');
        }
    }
    if !content.ends_with('\n') {
        out.pop();
    }
    Ok((out, true, column_name))
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct ObsidianBridgeDescriptor {
    #[serde(default)]
    protocol: u32,
    enabled: bool,
    port: u16,
    token: String,
}

fn bridge_data_root() -> Option<PathBuf> {
    if cfg!(windows) {
        let base = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("APPDATA"))?;
        return Some(PathBuf::from(base).join("Tempo").join("obsidian-live-bridge"));
    }
    if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME")?;
        return Some(
            PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Tempo")
                .join("obsidian-live-bridge"),
        );
    }
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
    Some(base.join("Tempo").join("obsidian-live-bridge"))
}

fn bridge_descriptor_path(vault_path: &Path) -> Result<PathBuf, String> {
    use sha2::{Digest, Sha256};
    let raw = vault_path.to_string_lossy().replace('\\', "/");
    let trimmed = raw.trim_end_matches('/');
    let normalized = if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed.to_string()
    };
    let digest = format!("{:x}", Sha256::digest(normalized.as_bytes()));
    let name = format!("obsidian-live-bridge-{}.json", &digest[..16]);
    let root = bridge_data_root().ok_or_else(|| "obsidian_bridge_appdata_unavailable".to_string())?;
    Ok(root.join(name))
}

fn validate_bridge_descriptor(descriptor: &ObsidianBridgeDescriptor) -> Result<(), String> {
    if !descriptor.enabled {
        return Err("obsidian_plugin_bridge_disabled".into());
    }
    if descriptor.protocol != OBSIDIAN_BRIDGE_PROTOCOL {
        return Err("obsidian_plugin_bridge_unsupported_protocol".into());
    }
    if descriptor.port == 0 {
        return Err("obsidian_plugin_bridge_invalid_port".into());
    }
    if descriptor.token.trim().len() < 16 {
        return Err("obsidian_plugin_bridge_invalid_token".into());
    }
    Ok(())
}

fn read_bridge_descriptor(vault_path: &Path) -> Result<ObsidianBridgeDescriptor, String> {
    let path = bridge_descriptor_path(vault_path)?;
    let raw = fs::read_to_string(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "obsidian_plugin_bridge_not_enabled: enable the local Tempo Live bridge in Obsidian; silent file fallback is disabled".into()
        } else {
            format!("obsidian_plugin_bridge_descriptor_unreadable: {error}")
        }
    })?;
    let descriptor: ObsidianBridgeDescriptor = serde_json::from_str(&raw)
        .map_err(|_| "obsidian_plugin_bridge_invalid_descriptor".to_string())?;
    validate_bridge_descriptor(&descriptor)?;
    Ok(descriptor)
}

fn decode_chunked_body(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut pos = 0usize;
    let mut out = Vec::new();
    loop {
        let line_end = bytes[pos..]
            .windows(2)
            .position(|w| w == b"\r\n")
            .map(|offset| pos + offset)
            .ok_or_else(|| "obsidian_plugin_bridge_invalid_response".to_string())?;
        let size_line = std::str::from_utf8(&bytes[pos..line_end])
            .map_err(|_| "obsidian_plugin_bridge_invalid_response".to_string())?;
        let size = usize::from_str_radix(size_line.split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| "obsidian_plugin_bridge_invalid_response".to_string())?;
        if size == 0 {
            return String::from_utf8(out)
                .map_err(|_| "obsidian_plugin_bridge_invalid_response".to_string());
        }
        let data_start = line_end + 2;
        let data_end = data_start.checked_add(size).ok_or("obsidian_plugin_bridge_invalid_response")?;
        if bytes.get(data_end..).is_none_or(|tail| !tail.starts_with(b"\r\n")) {
            return Err("obsidian_plugin_bridge_invalid_response".into());
        }
        out.extend_from_slice(&bytes[data_start..data_end]);
        pos = data_end + 2;
    }
}

fn bridge_response_body(head: &str, body: &str) -> Result<String, String> {
    let lower = head.to_ascii_lowercase();
    if lower.contains("transfer-encoding: chunked") {
        return decode_chunked_body(body);
    }
    if let Some(len) = lower
        .lines()
        .find_map(|line| line.strip_prefix("content-length:"))
        .and_then(|value| value.trim().parse::<usize>().ok())
    {
        return body
            .as_bytes()
            .get(..len)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
            .map(str::to_string)
            .ok_or_else(|| "obsidian_plugin_bridge_invalid_response".to_string());
    }
    Ok(body.to_string())
}

fn http_bridge_request_to(
    port: u16,
    token: &str,
    method: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let payload = body.map(Value::to_string).unwrap_or_default();
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(1500))
        .map_err(|_| "obsidian_plugin_bridge_unreachable: is Obsidian running with the bridge enabled?".to_string())?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|_| "obsidian_plugin_bridge_write_failed".to_string())?;
    let mut raw = Vec::new();
    stream
        .take(OBSIDIAN_BRIDGE_MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(|_| "obsidian_plugin_bridge_read_failed".to_string())?;
    if raw.len() as u64 > OBSIDIAN_BRIDGE_MAX_RESPONSE_BYTES {
        return Err("obsidian_plugin_bridge_response_too_large".into());
    }
    let text = String::from_utf8(raw).map_err(|_| "obsidian_plugin_bridge_invalid_response".to_string())?;
    let (head, raw_body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| "obsidian_plugin_bridge_invalid_response".to_string())?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| "obsidian_plugin_bridge_invalid_response".to_string())?;
    let response_body = bridge_response_body(head, raw_body)?;
    let value: Value = serde_json::from_str(&response_body)
        .map_err(|_| "obsidian_plugin_bridge_invalid_response".to_string())?;
    if (200..300).contains(&status) && value.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(value);
    }
    let code = value
        .pointer("/error/code")
        .and_then(Value::as_str)
        .unwrap_or("bridge_error");
    let message = value
        .pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("Obsidian plugin bridge request failed");
    Err(format!("obsidian_plugin_bridge_error: {code}: {message}"))
}

fn bridge_request(
    vault: &ObsidianVaultInfo,
    method: &str,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let descriptor = read_bridge_descriptor(Path::new(&vault.path))?;
    http_bridge_request_to(descriptor.port, &descriptor.token, method, path, body)
}

fn bridge_plugin_status(vault: &ObsidianVaultInfo) -> Result<Value, String> {
    bridge_request(vault, "GET", "/v1/status", None)
}

fn bridge_open_note(vault: &ObsidianVaultInfo, args: &Value) -> Result<Value, String> {
    let raw_path = args
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing_path".to_string())?;
    let (_, rel) = resolve_vault_path(Path::new(&vault.path), raw_path, true)?;
    let result = bridge_request(vault, "POST", "/v1/open-note", Some(&json!({ "path": rel })))?;
    if result.get("opened").and_then(Value::as_bool) != Some(true)
        || result.get("activeFile").and_then(Value::as_str) != Some(rel.as_str()) {
        return Err("obsidian_plugin_bridge_open_not_confirmed".into());
    }
    Ok(result)
}

fn bridge_open_new_task(vault: &ObsidianVaultInfo, args: &Value) -> Result<Value, String> {
    if args.get("command").is_some() || args.get("commandId").is_some() {
        return Err("obsidian_bridge_arbitrary_command_blocked: only commands explicitly allowed inside Obsidian may run".into());
    }
    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(500).collect::<String>());
    let body = match title {
        Some(title) => json!({ "title": title }),
        None => json!({}),
    };
    let result = bridge_request(vault, "POST", "/v1/open-new-task", Some(&body))?;
    let command_ok = result
        .get("commandId")
        .and_then(Value::as_str)
        .is_some_and(|id| !id.trim().is_empty());
    if result.get("executed").and_then(Value::as_bool) != Some(true) || !command_ok {
        return Err("obsidian_plugin_bridge_command_not_confirmed".into());
    }
    Ok(result)
}

fn create_task_in_vault(
    vault: &ObsidianVaultInfo,
    root: &Path,
    args: &Value,
) -> Result<Value, String> {
    let raw_title = args
        .get("title")
        .or_else(|| args.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing_title".to_string())?;
    let title = sanitize_note_title(raw_title);
    let plugin = kanban_plugin_config(root);
    let requested_board = args
        .get("board")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let board_spec = requested_board
        .or_else(|| plugin.board_path.clone())
        .or_else(|| find_board_in_vault(root))
        .ok_or_else(|| "kanban_board_not_found: укажи board='1. Projects/Board.md'".to_string())?;
    let (board_full, board_rel) = resolve_vault_path(root, &board_spec, true)?;
    if !board_full.is_file() {
        return Err(format!("kanban_board_not_found: {board_rel}"));
    }
    let template_spec = args
        .get("template")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| plugin.template_path.clone());
    let template_body = if let Some(spec) = template_spec {
        let (full, rel) = resolve_vault_path(root, &spec, true)?;
        fs::read_to_string(&full).map_err(|e| format!("template_read_failed: {rel}: {e}"))?
    } else {
        format!(
            "---\nДата: {}\ntags:\n---\n## {}\n",
            chrono::Local::now().format("%Y-%m-%d"),
            title
        )
    };
    let folder_rel = args
        .get("folder")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            board_full
                .parent()
                .and_then(|p| p.strip_prefix(root).ok())
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default();
    let note_spec = if folder_rel.is_empty() {
        format!("{title}.md")
    } else {
        format!("{folder_rel}/{title}.md")
    };
    let (note_full, note_rel) = resolve_vault_path(root, &note_spec, true)?;
    let existing_note = note_full.is_file();
    if !existing_note {
        if let Some(parent) = note_full.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir_failed: {e}"))?;
        }
        let rendered = render_kanban_template(template_body, &title);
        fs::write(&note_full, rendered.as_bytes()).map_err(|e| format!("write_failed: {e}"))?;
        let verified = fs::read_to_string(&note_full)
            .map(|disk| disk == rendered)
            .unwrap_or(false);
        if !verified {
            return Err("task_note_verification_failed".into());
        }
    }
    let board_before =
        fs::read_to_string(&board_full).map_err(|e| format!("board_read_failed: {e}"))?;
    let column_arg = args.get("column").and_then(Value::as_str);
    let (board_after, link_added, column) = insert_kanban_card(&board_before, &title, column_arg)?;
    if link_added {
        fs::write(&board_full, board_after.as_bytes()).map_err(|e| format!("write_failed: {e}"))?;
        let verified = fs::read_to_string(&board_full)
            .map(|disk| disk == board_after)
            .unwrap_or(false);
        if !verified {
            return Err("kanban_board_verification_failed".into());
        }
    }
    let meta = fs::metadata(&note_full).map_err(|e| format!("verify_failed: {e}"))?;
    Ok(json!({
        "ok": true,
        "verified": true,
        "vaultName": vault.name,
        "action": "create_task",
        "title": title,
        "notePath": note_rel,
        "resolvedPath": note_full.to_string_lossy(),
        "boardPath": board_rel,
        "column": column,
        "linkAdded": link_added,
        "existingNote": existing_note,
        "diskBytes": meta.len(),
    }))
}

fn normalize_note_key(raw: &str) -> String {
    raw.trim()
        .trim_end_matches(".md")
        .trim_end_matches(".MD")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// Finds existing `.md` notes in the vault whose normalized filename or path
/// matches a misspelled/slashed path (e.g. `UX/UI Лендинга.md` -> `1. Projects/База/UXUI Лендинга.md`).
pub fn fuzzy_find_notes_in_vault(root: &Path, hint: &str, limit: usize) -> Vec<String> {
    let clean_hint = hint.replace('\\', "/");
    let full_key = normalize_note_key(&clean_hint);
    let leaf = clean_hint.rsplit('/').next().unwrap_or(&clean_hint);
    let leaf_key = normalize_note_key(leaf);
    // Also combine last 2 path segments so `UX/UI Лендинга` -> `uxuiлендинга` matches `UXUI Лендинга.md`.
    let last_two_key = {
        let segs: Vec<&str> = clean_hint.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() >= 2 {
            normalize_note_key(&format!("{}{}", segs[segs.len() - 2], segs[segs.len() - 1]))
        } else {
            leaf_key.clone()
        }
    };
    if full_key.is_empty() && leaf_key.is_empty() {
        return Vec::new();
    }

    struct FuzzyKeys<'a> {
        full: &'a str,
        leaf: &'a str,
        last_two: &'a str,
    }

    fn walk(
        root: &Path,
        dir: &Path,
        depth: usize,
        visited: &mut usize,
        keys: &FuzzyKeys<'_>,
        scored: &mut Vec<(u8, String)>,
    ) {
        if depth > 6 || *visited > 1500 {
            return;
        }
        let Ok(rd) = fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if is_ignored_dir(&name) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                walk(root, &path, depth + 1, visited, keys, scored);
            } else if meta.is_file()
                && path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("md"))
            {
                *visited += 1;
                let Ok(rel) = path.strip_prefix(root) else {
                    continue;
                };
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                let stem_key = normalize_note_key(&name);
                let rel_key = normalize_note_key(&rel_str);
                let rank = if rel_key == keys.full {
                    0
                } else if !keys.last_two.is_empty() && stem_key == keys.last_two {
                    1
                } else if !keys.leaf.is_empty() && stem_key == keys.leaf {
                    2
                } else if !keys.last_two.is_empty()
                    && (stem_key.contains(keys.last_two) || rel_key.contains(keys.last_two))
                {
                    3
                } else if keys.leaf.chars().count() >= 4
                    && (stem_key.contains(keys.leaf) || rel_key.contains(keys.leaf))
                {
                    4
                } else {
                    continue;
                };
                scored.push((rank, rel_str));
            }
        }
    }

    let mut visited = 0;
    let mut scored = Vec::new();
    let keys = FuzzyKeys {
        full: &full_key,
        leaf: &leaf_key,
        last_two: &last_two_key,
    };
    walk(root, root, 0, &mut visited, &keys, &mut scored);
    scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().map(|(_, p)| p).take(limit).collect()
}

/// Extracts the active note title from an Obsidian desktop window title such as
/// `"UXUI Лендинга - OBSIDIAN SPACE - Obsidian v1.8.9"`.
pub fn parse_obsidian_window_title(window_title: &str, vault_name: &str) -> Option<String> {
    let trimmed = window_title.trim();
    if !trimmed.to_ascii_lowercase().contains("obsidian") {
        return None;
    }
    let parts: Vec<&str> = trimmed.split(" - ").map(str::trim).filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    // Format is usually `<Note Title> - <Vault Name> - Obsidian vX.Y.Z` or `<Note Title> - Obsidian vX.Y.Z`.
    if !vault_name.is_empty() && parts.len() >= 3 && !parts[1].eq_ignore_ascii_case(vault_name) {
        // Still allow if the vault name is a substring (case-insensitive), otherwise skip unrelated vault.
        if !parts[1].to_ascii_lowercase().contains(&vault_name.to_ascii_lowercase()) {
            return None;
        }
    }
    let note_title = parts[0].trim();
    if note_title.is_empty() || note_title.eq_ignore_ascii_case("obsidian") {
        return None;
    }
    Some(note_title.to_string())
}

fn find_active_note_in_vault(vault: &ObsidianVaultInfo, root: &Path) -> Result<Value, String> {
    let mut candidate_titles: Vec<String> = Vec::new();
    if let Some(fg) = super::os::get_foreground_window_info() {
        if fg.process.to_ascii_lowercase().contains("obsidian")
            || fg.title.to_ascii_lowercase().contains("obsidian")
        {
            candidate_titles.push(fg.title);
        }
    }
    for title in super::os::list_open_windows() {
        if title.to_ascii_lowercase().contains("obsidian") && !candidate_titles.contains(&title) {
            candidate_titles.push(title);
        }
    }
    let mut note_title: Option<String> = None;
    let mut matched_window: Option<String> = None;
    for win_title in &candidate_titles {
        if let Some(t) = parse_obsidian_window_title(win_title, &vault.name) {
            note_title = Some(t);
            matched_window = Some(win_title.clone());
            break;
        }
    }
    let Some(title) = note_title else {
        return Ok(json!({
            "ok": false,
            "error": "obsidian_active_window_not_found",
            "vaultName": vault.name,
            "hint": "Окно Obsidian с открытой заметкой не найдено. Используй action='search' или action='list'."
        }));
    };
    let matches = fuzzy_find_notes_in_vault(root, &title, 5);
    let primary = matches.first().cloned();
    let preview = primary.as_ref().and_then(|rel| {
        let full = root.join(rel);
        fs::read_to_string(&full).ok().map(|raw| {
            let has_divider = raw.lines().any(|l| l.trim() == "---");
            let snippet: String = raw.chars().take(800).collect();
            (snippet, has_divider, raw.len())
        })
    });
    Ok(json!({
        "ok": primary.is_some(),
        "vaultName": vault.name,
        "windowTitle": matched_window,
        "activeNoteTitle": title,
        "path": primary,
        "matches": matches,
        "hasDivider": preview.as_ref().map(|p| p.1).unwrap_or(false),
        "existingBytes": preview.as_ref().map(|p| p.2).unwrap_or(0),
        "contentPreview": preview.as_ref().map(|p| p.0.clone()),
    }))
}

/// Inserts `content` cleanly after the note's divider (`---`), preserving YAML
/// frontmatter and any template header above the divider.
fn merge_after_divider(existing: &str, content: &str) -> String {
    let clean_content = content.trim_start_matches('\n');
    let lines: Vec<&str> = existing.lines().collect();
    // Skip leading YAML frontmatter (`---` on line 0 .. closing `---`) to find body divider,
    // or fall back to the closing frontmatter `---` if that's the only divider.
    let mut divider_idx: Option<usize> = None;
    let start_scan = if lines.first().map(|l| l.trim()) == Some("---") {
        lines
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, l)| l.trim() == "---")
            .map(|(i, _)| {
                divider_idx = Some(i);
                i + 1
            })
            .unwrap_or(1)
    } else {
        0
    };
    if let Some((body_div, _)) = lines
        .iter()
        .enumerate()
        .skip(start_scan)
        .rfind(|(_, l)| l.trim() == "---")
    {
        divider_idx = Some(body_div);
    }

    if let Some(idx) = divider_idx {
        let head = lines[..=idx].join("\n");
        let tail = lines[idx + 1..].join("\n");
        let tail_trimmed = tail.trim();
        if tail_trimmed.is_empty() {
            format!("{head}\n\n{clean_content}\n")
        } else {
            format!("{head}\n\n{tail_trimmed}\n\n{clean_content}\n")
        }
    } else if existing.trim().is_empty() {
        format!("{clean_content}\n")
    } else {
        format!("{}\n\n---\n\n{clean_content}\n", existing.trim_end())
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
        "active_note" => find_active_note_in_vault(vault, root),
        "read" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_path".to_string())?;
            let (full, rel) = resolve_vault_path(root, raw_path, true)?;
            if !full.is_file() {
                let suggestions = fuzzy_find_notes_in_vault(root, raw_path, 5);
                if !suggestions.is_empty() {
                    return Err(format!(
                        "note_not_found_in_vault: {rel}; did you mean: {:?}",
                        suggestions
                    ));
                }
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
                "hasDivider": raw.lines().any(|l| l.trim() == "---"),
                "content": content,
            }))
        }
        "write" | "append" | "append_after_divider" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_path".to_string())?;
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| "missing_content".to_string())?;
            let after_divider = action == "append_after_divider"
                || args
                    .get("afterDivider")
                    .or_else(|| args.get("after_divider"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
            let append = action == "append"
                || after_divider
                || args.get("append").and_then(Value::as_bool).unwrap_or(false);
            let allow_create = args
                .get("create")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let allow_overwrite = args
                .get("overwrite")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let (full, rel) = resolve_vault_path(root, raw_path, true)?;

            // Guard 1: `append` / `append_after_divider` must NOT silently create a
            // phantom folder/file when the path has a typo or `/` in a title (e.g.
            // `UX/UI Лендинга.md` vs real `UXUI Лендинга.md`). Return fuzzy matches instead.
            if append && !full.is_file() && !allow_create {
                let suggestions = fuzzy_find_notes_in_vault(root, raw_path, 5);
                return Ok(json!({
                    "ok": false,
                    "verified": false,
                    "error": "note_not_found_for_append",
                    "requestedPath": rel,
                    "suggestions": suggestions,
                    "hint": "Файл не существует: append не создаёт фантомные файлы. Выбери точный путь из suggestions (или вызови action='active_note' / 'search'), либо передай create=true если нужен новый файл."
                }));
            }

            // Guard 2: `write` must NOT silently wipe an existing non-empty note
            // (destroying YAML frontmatter / template headers above `---`).
            if !append && full.is_file() && !allow_overwrite {
                let existing = fs::read_to_string(&full).unwrap_or_default();
                if !existing.trim().is_empty() {
                    let preview: String = existing.chars().take(600).collect();
                    return Ok(json!({
                        "ok": false,
                        "verified": false,
                        "error": "note_already_exists_use_append_or_patch",
                        "path": rel,
                        "existingBytes": existing.len(),
                        "hasDivider": existing.lines().any(|l| l.trim() == "---"),
                        "existingPreview": preview,
                        "hint": "Заметка уже существует и не пуста! Чтобы сохранить шаблон и структуру до черты ---, используй action='append_after_divider', action='append' или action='patch'. Передай overwrite=true только если пользователь явно просил перезаписать весь файл."
                    }));
                }
            }

            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("mkdir_failed: {e}"))?;
            }
            if after_divider && full.is_file() {
                let existing =
                    fs::read_to_string(&full).map_err(|e| format!("read_failed: {e}"))?;
                let merged = merge_after_divider(&existing, content);
                fs::write(&full, merged.as_bytes()).map_err(|e| format!("write_failed: {e}"))?;
                let meta = fs::metadata(&full).map_err(|e| format!("verify_failed: {e}"))?;
                return Ok(json!({
                    "ok": true,
                    "verified": true,
                    "vaultName": vault.name,
                    "path": rel,
                    "resolvedPath": full.to_string_lossy(),
                    "diskBytes": meta.len(),
                    "mode": "append_after_divider",
                }));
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
        "create_task" | "task" => create_task_in_vault(vault, root, args),
        "plugin_status" => bridge_plugin_status(vault),
        "open_note" => bridge_open_note(vault, args),
        "open_new_task" => bridge_open_new_task(vault, args),
        other => Err(format!(
            "unknown_obsidian_action: {other} (expected info | list | search | read | write | append | patch | create_task | plugin_status | open_note | open_new_task)"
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
            "  ПРАВИЛО OBSIDIAN: Когда пользователь просит записать/найти/прочитать в Obsidian (Обсидиан/волт), используй `mcp__obsidian__*` (если подключён ниже) ИЛИ нативный инструмент `obsidian_vault(action=..., path='Папка/Имя.md', content=...)`. Для новой задачи/карточки на Kanban-доске ОБЯЗАТЕЛЬНО вызывай `obsidian_vault(action='create_task', title='...')`: он создаёт заметку по шаблону и добавляет ссылку в колонку одним вызовом. НИКОГДА не используй `tempo_create_note` для Obsidian и НИКОГДА не вызывай `fs_write_file` с относительным путём!"
                .into(),
        );
        let kanban = kanban_plugin_config(Path::new(&primary.path));
        if kanban.board_path.is_some() || kanban.template_path.is_some() {
            let board = kanban.board_path.as_deref().unwrap_or("(авто-поиск по vault)");
            let template = kanban.template_path.as_deref().unwrap_or("(встроенный)");
            let column = kanban.target_column.as_deref().unwrap_or("первая колонка");
            lines.push(format!(
                "- Obsidian Kanban: доска `{board}`, шаблон `{template}`, колонка `{column}`. Для готовой карточки — `obsidian_vault(action='create_task', title='...')`. Для просьбы открыть форму через интерфейс — `open_new_task`, без записи на диск."
            ));
        }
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
    fn create_task_uses_plugin_template_and_board_without_duplicates() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join(".obsidian/plugins/obsimind-ecosystem")).unwrap();
        fs::create_dir_all(root.join("1. Projects")).unwrap();
        fs::create_dir_all(root.join("0. Files/Templates")).unwrap();
        fs::write(
            root.join(".obsidian/plugins/obsimind-ecosystem/data.json"),
            json!({
                "kanbanNewTask": { "templatePath": "0. Files/Templates/Task.md" },
                "kanbanAutoLinks": {
                    "kanbanFile": "1. Projects/MOC - Projects.md",
                    "targetColumn": "Идея"
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            root.join("0. Files/Templates/Task.md"),
            "---\nДата: <% tp.date.now(\"YYYY-MM-DD\") %>\n---\n## <% tp.file.title %>\n<% tp.file.cursor() %>\n",
        )
        .unwrap();
        fs::write(
            root.join("1. Projects/MOC - Projects.md"),
            "---\nkanban-plugin: board\n---\n\n## Идея\n- [ ] [[Old]]\n\n## Готово\n",
        )
        .unwrap();
        let vault = ObsidianVaultInfo {
            id: "v1".into(),
            name: "TestVault".into(),
            path: root.to_string_lossy().to_string(),
            open: true,
            folders: vec!["1. Projects".into()],
        };
        let first = execute_in_vault(
            &vault,
            &json!({ "action": "create_task", "title": "Финансовая схема" }),
        )
        .unwrap();
        assert_eq!(first["verified"], true);
        assert_eq!(first["notePath"], "1. Projects/Финансовая схема.md");
        assert_eq!(first["linkAdded"], true);
        let note = fs::read_to_string(root.join("1. Projects/Финансовая схема.md")).unwrap();
        assert!(note.contains("## Финансовая схема"));
        assert!(!note.contains("<%"));
        let board = fs::read_to_string(root.join("1. Projects/MOC - Projects.md")).unwrap();
        assert!(board.contains("## Идея\n- [ ] [[Финансовая схема]]\n- [ ] [[Old]]"));
        let second = execute_in_vault(
            &vault,
            &json!({ "action": "create_task", "title": "Финансовая схема" }),
        )
        .unwrap();
        assert_eq!(second["existingNote"], true);
        assert_eq!(second["linkAdded"], false);
        let matches = fs::read_dir(root.join("1. Projects"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains("Финансовая схема"))
            .count();
        assert_eq!(matches, 1);
    }

    fn start_bridge_server(
        status: &'static str,
        body: Value,
    ) -> (u16, std::sync::mpsc::Receiver<String>, std::thread::JoinHandle<()>) {
        use std::net::TcpListener;
        use std::sync::mpsc;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = mpsc::channel();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let header_end = loop {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    panic!("client closed before headers");
                }
                raw.extend_from_slice(&buf[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos;
                }
            };
            let head = String::from_utf8_lossy(&raw[..header_end]).to_string();
            let content_len = head
                .to_ascii_lowercase()
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            let total = header_end + 4 + content_len;
            while raw.len() < total {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
            }
            tx.send(String::from_utf8_lossy(&raw[..total.min(raw.len())]).to_string()).unwrap();
            let payload = body.to_string();
            let response = format!(
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                payload.len()
            );
            stream.write_all(response.as_bytes()).unwrap();
        });
        (port, rx, handle)
    }

    #[test]
    fn bridge_http_client_authorizes_and_surfaces_plugin_errors() {
        let token = "0123456789abcdef0123456789abcdef";
        let (port, rx, handle) = start_bridge_server("200 OK", json!({ "ok": true, "protocol": 1 }));
        let ok = http_bridge_request_to(port, token, "GET", "/v1/status", None).unwrap();
        assert_eq!(ok["protocol"], 1);
        let request = rx.recv().unwrap();
        assert!(request.starts_with("GET /v1/status HTTP/1.1"));
        assert!(request.contains(&format!("Authorization: Bearer {token}")));
        handle.join().unwrap();

        let (port, rx, handle) = start_bridge_server(
            "409 Conflict",
            json!({ "ok": false, "error": { "code": "new_task_command_unavailable", "message": "missing" } }),
        );
        let err = http_bridge_request_to(port, token, "POST", "/v1/open-new-task", Some(&json!({}))).unwrap_err();
        assert!(err.contains("obsidian_plugin_bridge_error: new_task_command_unavailable"));
        assert!(rx.recv().unwrap().contains("POST /v1/open-new-task HTTP/1.1"));
        handle.join().unwrap();
    }

    #[test]
    fn bridge_actions_are_scoped_and_never_fall_back_to_files() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let vault = ObsidianVaultInfo {
            id: "v".into(),
            name: "v".into(),
            path: root.to_string_lossy().to_string(),
            open: true,
            folders: vec![],
        };
        let err = execute_in_vault(&vault, &json!({ "action": "open_new_task", "title": "X" })).unwrap_err();
        assert!(err.contains("obsidian_plugin_bridge_not_enabled"), "{err}");
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);

        let err = execute_in_vault(&vault, &json!({ "action": "open_note", "path": "../outside.md" })).unwrap_err();
        assert_eq!(err, "path_traversal_blocked");
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);

        let err = execute_in_vault(
            &vault,
            &json!({ "action": "open_new_task", "commandId": "evil:run" }),
        )
        .unwrap_err();
        assert!(err.contains("arbitrary_command_blocked"), "{err}");
        assert_eq!(fs::read_dir(root).unwrap().count(), 0);
    }

    #[test]
    fn bridge_descriptor_path_is_stable_and_outside_vault() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let descriptor = bridge_descriptor_path(root).unwrap();
        assert!(!descriptor.starts_with(root));
        assert!(descriptor
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("obsidian-live-bridge-"));
        assert_eq!(descriptor, bridge_descriptor_path(root).unwrap());
    }

    #[test]
    fn bridge_descriptor_validation_rejects_unsafe_configs() {
        let valid = ObsidianBridgeDescriptor {
            protocol: OBSIDIAN_BRIDGE_PROTOCOL,
            enabled: true,
            port: 4567,
            token: "a".repeat(32),
        };
        assert!(validate_bridge_descriptor(&valid).is_ok());
        let disabled = ObsidianBridgeDescriptor { enabled: false, ..valid.clone() };
        assert_eq!(validate_bridge_descriptor(&disabled).unwrap_err(), "obsidian_plugin_bridge_disabled");
        let weak = ObsidianBridgeDescriptor { token: "short".into(), ..valid.clone() };
        assert_eq!(validate_bridge_descriptor(&weak).unwrap_err(), "obsidian_plugin_bridge_invalid_token");
        let wrong_protocol = ObsidianBridgeDescriptor { protocol: 2, ..valid };
        assert_eq!(
            validate_bridge_descriptor(&wrong_protocol).unwrap_err(),
            "obsidian_plugin_bridge_unsupported_protocol"
        );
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

    #[test]
    fn append_refuses_phantom_slashed_path_and_suggests_real_note() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("1. Projects/База")).unwrap();
        let real_note = root.join("1. Projects/База/UXUI Лендинга.md");
        fs::write(&real_note, "---\nstatus: idea\n---\n## UXUI Лендинга\n---\n").unwrap();
        let vault = ObsidianVaultInfo {
            id: "v1".into(),
            name: "OBSIDIAN SPACE".into(),
            path: root.to_string_lossy().to_string(),
            open: true,
            folders: vec!["1. Projects".into()],
        };

        // 1. Slashed typo `UX/UI Лендинга.md` must NOT create phantom `UX/` folder!
        let bad_append = execute_in_vault(
            &vault,
            &json!({ "action": "append", "path": "1. Projects/База/UX/UI Лендинга.md", "content": "test" }),
        )
        .unwrap();
        assert_eq!(bad_append["ok"], false);
        assert_eq!(bad_append["error"], "note_not_found_for_append");
        assert!(!root.join("1. Projects/База/UX").exists());
        let suggestions = bad_append["suggestions"].as_array().unwrap();
        assert!(suggestions.iter().any(|v| v.as_str() == Some("1. Projects/База/UXUI Лендинга.md")));

        // 2. `write` on existing non-empty note without overwrite=true must refuse to wipe template!
        let blocked_write = execute_in_vault(
            &vault,
            &json!({ "action": "write", "path": "1. Projects/База/UXUI Лендинга.md", "content": "wiped" }),
        )
        .unwrap();
        assert_eq!(blocked_write["ok"], false);
        assert_eq!(blocked_write["error"], "note_already_exists_use_append_or_patch");
        assert_eq!(blocked_write["hasDivider"], true);
        assert!(fs::read_to_string(&real_note).unwrap().contains("status: idea"));

        // 3. `append_after_divider` preserves frontmatter + divider and appends cleanly below `---`.
        let appended = execute_in_vault(
            &vault,
            &json!({ "action": "append_after_divider", "path": "1. Projects/База/UXUI Лендинга.md", "content": "### Новый блок\n- Пункт 1" }),
        )
        .unwrap();
        assert_eq!(appended["ok"], true);
        let final_body = fs::read_to_string(&real_note).unwrap();
        assert!(final_body.contains("status: idea"));
        assert!(final_body.contains("## UXUI Лендинга\n---\n\n### Новый блок\n- Пункт 1"));

        // 4. Window title parser extracts open note title from Obsidian window.
        assert_eq!(
            parse_obsidian_window_title("UXUI Лендинга - OBSIDIAN SPACE - Obsidian v1.8.9", "OBSIDIAN SPACE"),
            Some("UXUI Лендинга".into())
        );
    }
}
