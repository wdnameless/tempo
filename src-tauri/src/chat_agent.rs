//! Universal Any-Model Chat Agent with Dynamic Tool Discovery.
//!
//! Brings Live Agent's real desktop, file, web, YouTube, and CLI-discovery tools
//! directly into Chat for ANY connected model (OmniRoute, TaskFit, OpenCode,
//! OpenAI, Anthropic-compatible gateways, Ollama, LM Studio).

use std::collections::HashSet;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::ai::apply_provider_headers;
use crate::live::{fs_tools, os, types::bound_text, web};

const AGENT_TIMEOUT: Duration = Duration::from_secs(50);
const AGENT_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_AGENT_STEPS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatAccessLevel {
    /// Read-only web, YouTube, files, window listing, CLI discovery.
    Read,
    /// Full catalog; mutating PC/file/shell actions pause for user confirmation.
    Ask,
    /// Autonomous PC, file, shell, web, YouTube, and dynamic tool execution.
    Full,
}

impl ChatAccessLevel {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "full" | "auto" => Self::Full,
            "ask" | "confirm" => Self::Ask,
            _ => Self::Read,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAgentHistoryItem {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAgentToolStep {
    pub tool: String,
    pub args_preview: String,
    pub ok: bool,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingChatToolCall {
    pub tool: String,
    pub arguments: Value,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAgentResponse {
    pub reply: String,
    pub steps: Vec<ChatAgentToolStep>,
    pub pending_action: Option<PendingChatToolCall>,
    pub discovered_tools: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDescriptor {
    pub name: &'static str,
    pub pack: &'static str,
    pub mutating: bool,
    pub description: &'static str,
    pub keywords: &'static [&'static str],
}

fn tool_catalog() -> Vec<ToolDescriptor> {
    vec![
        ToolDescriptor {
            name: "discover_tools",
            pack: "meta",
            mutating: false,
            description: "Search Tempo's tool registry and installed Windows CLIs to dynamically connect tools needed for a task (e.g. youtube, web, files, shell, apps, windows, media).",
            keywords: &["tool", "discover", "find", "инструмент", "подключ", "найди", "cli"],
        },
        ToolDescriptor {
            name: "youtube_analyze",
            pack: "youtube",
            mutating: false,
            description: "Analyze a YouTube video URL: fetch title, channel, description, chapters, and timestamped subtitles. Supports `?t=...` timestamp windowing AND full-transcript keyword search via `query`.",
            keywords: &["youtube", "youtu.be", "видео", "ролик", "ютуб", "субтитр", "таймкод", "video"],
        },
        ToolDescriptor {
            name: "web_fetch",
            pack: "web",
            mutating: false,
            description: "Fetch readable text content from any public http(s) URL (articles, docs, GitHub pages, YouTube links).",
            keywords: &["http", "https", "url", "ссылк", "сайт", "страниц", "article", "fetch"],
        },
        ToolDescriptor {
            name: "web_search",
            pack: "web",
            mutating: false,
            description: "Search the live internet (and GitHub repositories) for current facts, docs, releases, or news.",
            keywords: &["search", "google", "найди", "поищи", "интернет", "github", "новости", "документац"],
        },
        ToolDescriptor {
            name: "os_list_windows",
            pack: "pc",
            mutating: false,
            description: "List currently open desktop windows on this Windows PC.",
            keywords: &["окн", "window", "открыт", "приложен", "экран", "комп", "пк"],
        },
        ToolDescriptor {
            name: "os_launch_app",
            pack: "pc",
            mutating: true,
            description: "Open an application, file, folder, or URL on the user's Windows PC (e.g. notepad, calc, code, chrome, https://...).",
            keywords: &["открой", "запусти", "open", "launch", "start", "приложен", "браузер", "комп", "пк"],
        },
        ToolDescriptor {
            name: "os_focus_window",
            pack: "pc",
            mutating: true,
            description: "Bring an open window matching `title` to the foreground.",
            keywords: &["переключи", "фокус", "активируй", "focus", "window", "окно"],
        },
        ToolDescriptor {
            name: "os_volume",
            pack: "pc",
            mutating: true,
            description: "Adjust system speaker volume up or down (`delta` from -50 to +50).",
            keywords: &["громк", "звук", "тише", "громче", "volume", "mute"],
        },
        ToolDescriptor {
            name: "os_shell",
            pack: "pc",
            mutating: true,
            description: "Run a Windows PowerShell command and return bounded stdout/stderr (for automation, git, python, system inspection, installing tools).",
            keywords: &["powershell", "cmd", "terminal", "shell", "команд", "скрипт", "терминал", "комп", "пк", "систем", "процесс"],
        },
        ToolDescriptor {
            name: "fs_list",
            pack: "files",
            mutating: false,
            description: "List files and folders inside a directory path on the PC.",
            keywords: &["файл", "папк", "директори", "каталог", "disk", "file", "folder", "dir", "desktop", "downloads"],
        },
        ToolDescriptor {
            name: "fs_read",
            pack: "files",
            mutating: false,
            description: "Read text lines from a file on the PC (blocks sensitive credential paths automatically).",
            keywords: &["прочитай", "файл", "read", "file", "код", "лог", "документ"],
        },
        ToolDescriptor {
            name: "fs_search",
            pack: "files",
            mutating: false,
            description: "Search for text or filenames recursively inside a folder on the PC.",
            keywords: &["найди файл", "поиск по файлам", "grep", "search", "file", "папк"],
        },
        ToolDescriptor {
            name: "fs_write",
            pack: "files",
            mutating: true,
            description: "Create, overwrite, or append text to a file on the PC.",
            keywords: &["сохрани файл", "запиши", "создай файл", "write", "save", "file"],
        },
    ]
}

fn openai_schema_for(name: &str) -> Option<Value> {
    let schema = match name {
        "discover_tools" => json!({
            "type": "function",
            "function": {
                "name": "discover_tools",
                "description": "Search available Tempo PC/web/file/YouTube tools and installed Windows CLIs to mount for the current task.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "What capability or app you need (e.g. 'youtube', 'files', 'shell', 'git', 'windows')" }
                    },
                    "required": ["query"]
                }
            }
        }),
        "youtube_analyze" => json!({
            "type": "function",
            "function": {
                "name": "youtube_analyze",
                "description": "Fetch title, description, chapters, and timestamped subtitles of a YouTube video. Pass `query` to search inside the entire video transcript for specific topics/terms.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string", "description": "Full YouTube video URL (preserves ?t=... timestamp)" },
                        "query": { "type": "string", "description": "Optional keywords to search across the full transcript (e.g. 'метод пятёрки')" }
                    },
                    "required": ["url"]
                }
            }
        }),
        "web_fetch" => json!({
            "type": "function",
            "function": {
                "name": "web_fetch",
                "description": "Fetch readable text content from a public http(s) URL.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string", "description": "The http:// or https:// URL to fetch" }
                    },
                    "required": ["url"]
                }
            }
        }),
        "web_search" => json!({
            "type": "function",
            "function": {
                "name": "web_search",
                "description": "Search the internet or GitHub for current information.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "Search query" }
                    },
                    "required": ["query"]
                }
            }
        }),
        "os_list_windows" => json!({
            "type": "function",
            "function": {
                "name": "os_list_windows",
                "description": "List open desktop windows on the Windows PC.",
                "parameters": { "type": "object", "properties": {} }
            }
        }),
        "os_launch_app" => json!({
            "type": "function",
            "function": {
                "name": "os_launch_app",
                "description": "Launch an app, executable, folder, or URL on Windows.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "App name, path, or URL (e.g. 'notepad', 'calc', 'https://youtube.com')" },
                        "args": { "type": "array", "items": { "type": "string" }, "description": "Optional command-line arguments" }
                    },
                    "required": ["name"]
                }
            }
        }),
        "os_focus_window" => json!({
            "type": "function",
            "function": {
                "name": "os_focus_window",
                "description": "Focus an open window whose title matches `title`.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "title": { "type": "string", "description": "Substring of the window title" }
                    },
                    "required": ["title"]
                }
            }
        }),
        "os_volume" => json!({
            "type": "function",
            "function": {
                "name": "os_volume",
                "description": "Adjust Windows volume by delta (-50 to +50).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "delta": { "type": "integer", "description": "Volume change step, e.g. 10 or -15" }
                    },
                    "required": ["delta"]
                }
            }
        }),
        "os_shell" => json!({
            "type": "function",
            "function": {
                "name": "os_shell",
                "description": "Execute a Windows PowerShell command and return output.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "PowerShell command to run" },
                        "cwd": { "type": "string", "description": "Optional working directory" }
                    },
                    "required": ["command"]
                }
            }
        }),
        "fs_list" => json!({
            "type": "function",
            "function": {
                "name": "fs_list",
                "description": "List files and subdirectories in a folder.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Folder path on disk" },
                        "maxDepth": { "type": "integer", "description": "Optional depth (1-3)" }
                    },
                    "required": ["path"]
                }
            }
        }),
        "fs_read" => json!({
            "type": "function",
            "function": {
                "name": "fs_read",
                "description": "Read a text file from disk.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "File path" },
                        "startLine": { "type": "integer" },
                        "endLine": { "type": "integer" }
                    },
                    "required": ["path"]
                }
            }
        }),
        "fs_search" => json!({
            "type": "function",
            "function": {
                "name": "fs_search",
                "description": "Search for a text pattern inside files under a directory.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "root": { "type": "string", "description": "Root directory path" },
                        "query": { "type": "string", "description": "Text to search for" },
                        "extension": { "type": "string", "description": "Optional file extension filter" }
                    },
                    "required": ["root", "query"]
                }
            }
        }),
        "fs_write" => json!({
            "type": "function",
            "function": {
                "name": "fs_write",
                "description": "Write or append content to a file on disk.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Target file path" },
                        "content": { "type": "string", "description": "File contents" },
                        "append": { "type": "boolean", "description": "Append instead of overwrite" }
                    },
                    "required": ["path", "content"]
                }
            }
        }),
        _ => return None,
    };
    Some(schema)
}

/// Selects the initial dynamic tool set for a prompt so models stay focused and fast
/// while keeping `discover_tools` always mounted to expand capabilities on demand.
pub fn select_initial_tools(prompt: &str, access: ChatAccessLevel) -> Vec<String> {
    let lower = prompt.to_lowercase();
    let mut chosen: Vec<String> = vec!["discover_tools".into()];
    let mut seen: HashSet<String> = chosen.iter().cloned().collect();

    let mut add = |name: &str| {
        if seen.insert(name.to_string()) {
            chosen.push(name.to_string());
        }
    };

    // Always mount web + YouTube when links or research cues appear
    if lower.contains("youtube.com")
        || lower.contains("youtu.be")
        || lower.contains("ютуб")
        || lower.contains("видео")
        || lower.contains("ролик")
    {
        add("youtube_analyze");
    }
    if lower.contains("http://") || lower.contains("https://") || lower.contains("ссылк") {
        add("web_fetch");
    }
    add("web_search");

    // Mount matching packs from catalog by keyword or in Full/Ask mode
    for desc in tool_catalog() {
        if desc.mutating && access == ChatAccessLevel::Read {
            continue;
        }
        let kw_hit = desc.keywords.iter().any(|k| lower.contains(k));
        if kw_hit || (access == ChatAccessLevel::Full && matches!(desc.pack, "pc" | "files")) {
            add(desc.name);
        }
    }

    chosen
}

/// Searches the tool registry + installed local CLIs for dynamic tool attachment.
pub fn discover_tools_for_query(query: &str, access: ChatAccessLevel) -> (Vec<String>, Value) {
    let lower = query.to_lowercase();
    let terms: Vec<&str> = lower.split_whitespace().filter(|w| w.len() >= 2).collect();
    let mut matched_names = Vec::new();
    let mut matched_info = Vec::new();

    for desc in tool_catalog() {
        if desc.mutating && access == ChatAccessLevel::Read {
            continue;
        }
        let hay = format!(
            "{} {} {} {}",
            desc.name,
            desc.pack,
            desc.description.to_lowercase(),
            desc.keywords.join(" ")
        );
        let hit = terms.is_empty() || terms.iter().any(|t| hay.contains(t));
        if hit {
            matched_names.push(desc.name.to_string());
            matched_info.push(json!({
                "name": desc.name,
                "pack": desc.pack,
                "mutating": desc.mutating,
                "description": desc.description,
            }));
        }
    }

    let cli_info = os::cli_anything_discover(if query.trim().is_empty() { None } else { Some(query) });
    (
        matched_names,
        json!({
            "mountedTools": matched_info,
            "localCliDiscovery": cli_info,
        }),
    )
}

fn is_mutating_tool(name: &str) -> bool {
    tool_catalog()
        .iter()
        .find(|d| d.name == name)
        .is_some_and(|d| d.mutating)
}

fn strip_think_blocks(raw: &str) -> String {
    let mut s = raw.to_string();
    while let Some(start) = s.find("<think>") {
        if let Some(end_rel) = s[start + 7..].find("</think>") {
            let end = start + 7 + end_rel + 8;
            s.replace_range(start..end, "");
        } else {
            break;
        }
    }
    s.trim().to_string()
}

/// Parses a fallback JSON tool call `{"tool_call":{"name":"...","arguments":{...}}}`
/// emitted by models that do not support native OpenAI `tool_calls`.
pub fn parse_fallback_tool_call(text: &str) -> Option<(String, Value)> {
    let cleaned = text.trim();
    let candidate = if let Some(start) = cleaned.find("{\"tool_call\"") {
        &cleaned[start..]
    } else if let Some(start) = cleaned.find("{\n  \"tool_call\"") {
        &cleaned[start..]
    } else {
        return None;
    };

    // Find matching closing brace
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escaped = false;
    let mut end_idx = None;
    for (i, ch) in candidate.char_indices() {
        if in_str {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    end_idx = Some(i + 1);
                    break;
                }
            }
            _ => {}
        }
    }
    let slice = &candidate[..end_idx?];
    let val: Value = serde_json::from_str(slice).ok()?;
    let tc = val.get("tool_call")?;
    let name = tc.get("name")?.as_str()?.trim().to_string();
    let args = tc.get("arguments").cloned().unwrap_or_else(|| json!({}));
    if name.is_empty() {
        None
    } else {
        Some((name, args))
    }
}

async fn execute_chat_tool(
    app: &AppHandle,
    name: &str,
    args: &Value,
    access: ChatAccessLevel,
) -> (bool, Value, String) {
    match name {
        "discover_tools" => {
            let query = args.get("query").and_then(Value::as_str).unwrap_or("");
            let (names, payload) = discover_tools_for_query(query, access);
            (
                true,
                payload,
                format!("Найдено инструментов: {}", names.len()),
            )
        }
        "youtube_analyze" => {
            let url = args.get("url").and_then(Value::as_str).unwrap_or("");
            let query = args.get("query").and_then(Value::as_str);
            match web::analyze_youtube_video(url, query).await {
                Ok(v) => {
                    let title = v.get("title").and_then(Value::as_str).unwrap_or("YouTube");
                    let segs = v.get("segmentCount").and_then(Value::as_u64).unwrap_or(0);
                    let summary = format!("{title} ({segs} сегм. субтитров)");
                    (true, v, summary)
                }
                Err(e) => (false, json!({ "error": e }), format!("Ошибка YouTube: {e}")),
            }
        }
        "web_fetch" => {
            let url = args.get("url").and_then(Value::as_str).unwrap_or("");
            match web::fetch_url(url).await {
                Ok(v) => (true, v, format!("Загружена страница: {}", bound_text(url, 60))),
                Err(e) => (false, json!({ "error": e }), format!("Ошибка загрузки: {e}")),
            }
        }
        "web_search" => {
            let query = args.get("query").and_then(Value::as_str).unwrap_or("");
            match web::search_web(query).await {
                Ok(res) => {
                    let cnt = res.sources.len();
                    let val = serde_json::to_value(&res).unwrap_or_else(|_| json!({}));
                    (true, val, format!("Найдено источников: {cnt}"))
                }
                Err(e) => (false, json!({ "error": e }), format!("Ошибка поиска: {e}")),
            }
        }
        "os_list_windows" => {
            let wins = os::list_open_windows();
            let count = wins.len();
            (true, json!({ "windows": wins }), format!("Открыто окон: {count}"))
        }
        "os_launch_app" => {
            let target = args.get("name").and_then(Value::as_str).unwrap_or("").trim();
            let launch_args: Vec<String> = args
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            let action = os::OsAction::LaunchApp {
                name: target.to_string(),
                args: launch_args,
            };
            match os::execute_with_access(action, app, None, access == ChatAccessLevel::Full) {
                Ok(v) => (true, v, format!("Запущено: {target}")),
                Err(e) => (false, json!({ "error": e.message }), format!("Ошибка запуска: {}", e.message)),
            }
        }
        "os_focus_window" => {
            let title = args.get("title").and_then(Value::as_str).unwrap_or("").trim();
            let action = os::OsAction::FocusWindow {
                title: title.to_string(),
            };
            match os::execute_with_access(action, app, None, access == ChatAccessLevel::Full) {
                Ok(v) => (true, v, format!("Активировано окно: {title}")),
                Err(e) => (false, json!({ "error": e.message }), format!("Ошибка окна: {}", e.message)),
            }
        }
        "os_volume" => {
            let delta = args.get("delta").and_then(Value::as_i64).unwrap_or(0).clamp(-50, 50) as i32;
            let action = os::OsAction::Volume { delta };
            match os::execute_with_access(action, app, None, access == ChatAccessLevel::Full) {
                Ok(v) => (true, v, format!("Громкость изменена на {delta:+}")),
                Err(e) => (false, json!({ "error": e.message }), format!("Ошибка громкости: {}", e.message)),
            }
        }
        "os_shell" => {
            let command = args.get("command").and_then(Value::as_str).unwrap_or("").trim();
            let cwd = args.get("cwd").and_then(Value::as_str).map(String::from);
            let action = os::OsAction::Shell {
                command: command.to_string(),
                shell: Some("powershell".into()),
                cwd,
            };
            match os::execute_with_access(action, app, None, access == ChatAccessLevel::Full) {
                Ok(v) => (true, v, format!("Выполнена команда: {}", bound_text(command, 48))),
                Err(e) => (false, json!({ "error": e.message }), format!("Ошибка PowerShell: {}", e.message)),
            }
        }
        "fs_list" => {
            let path = args.get("path").and_then(Value::as_str).unwrap_or("");
            let depth = args.get("maxDepth").and_then(Value::as_u64).map(|d| d.min(3) as usize);
            match fs_tools::list_dir(path, depth) {
                Ok(v) => (true, v, format!("Папка: {}", bound_text(path, 50))),
                Err(e) => (false, json!({ "error": e }), format!("Ошибка списка: {e}")),
            }
        }
        "fs_read" => {
            let path = args.get("path").and_then(Value::as_str).unwrap_or("");
            let start = args.get("startLine").and_then(Value::as_u64).map(|n| n as usize);
            let end = args.get("endLine").and_then(Value::as_u64).map(|n| n as usize);
            match fs_tools::read_file(path, start, end) {
                Ok(v) => (true, v, format!("Прочитан файл: {}", bound_text(path, 50))),
                Err(e) => (false, json!({ "error": e }), format!("Ошибка чтения: {e}")),
            }
        }
        "fs_search" => {
            let root = args.get("root").and_then(Value::as_str).unwrap_or("");
            let query = args.get("query").and_then(Value::as_str).unwrap_or("");
            let ext = args.get("extension").and_then(Value::as_str);
            match fs_tools::search_files(root, query, ext) {
                Ok(v) => (true, v, format!("Поиск «{query}»")),
                Err(e) => (false, json!({ "error": e }), format!("Ошибка поиска: {e}")),
            }
        }
        "fs_write" => {
            let path = args.get("path").and_then(Value::as_str).unwrap_or("");
            let content = args.get("content").and_then(Value::as_str).unwrap_or("");
            let append = args.get("append").and_then(Value::as_bool).unwrap_or(false);
            match fs_tools::write_file(path, content, append) {
                Ok(v) => (true, v, format!("Записан файл: {}", bound_text(path, 50))),
                Err(e) => (false, json!({ "error": e }), format!("Ошибка записи: {e}")),
            }
        }
        other => (
            false,
            json!({ "error": format!("unknown_tool: {other}") }),
            format!("Неизвестный инструмент: {other}"),
        ),
    }
}

fn resolve_chat_endpoint(
    provider_id: Option<&str>,
    fallback_base_url: Option<&str>,
    fallback_model: Option<&str>,
) -> Result<(String, String, String), String> {
    if let Some(pid) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
        let profiles = crate::providers::providers_list()?;
        let profile = profiles
            .into_iter()
            .find(|p| p.id == pid)
            .ok_or_else(|| "provider_not_found".to_string())?;
        let (base_url, key) = crate::providers::resolve(pid)?;
        let model = fallback_model
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .unwrap_or(&profile.model)
            .to_string();
        return Ok((base_url, key, model));
    }

    let base_url = fallback_base_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("https://api.openai.com/v1")
        .to_string();
    let key = crate::credentials::get().unwrap_or_default();
    let model = fallback_model
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or("gpt-4o-mini")
        .to_string();

    if key.trim().is_empty() && !crate::live::executor::is_local_endpoint(&base_url) {
        return Err("auth: Не задан API-ключ. Откройте «Настройки → ИИ».".into());
    }
    Ok((base_url, key, model))
}

#[tauri::command]
pub fn chat_agent_list_tools() -> Vec<ToolDescriptor> {
    tool_catalog()
}

/// Runs a multi-step tool-capable Chat Agent turn using ANY connected model.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn chat_agent_run(
    app: AppHandle,
    run_id: String,
    prompt: String,
    history: Vec<ChatAgentHistoryItem>,
    access_level: String,
    provider_id: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    approved_tool: Option<PendingChatToolCall>,
) -> Result<ChatAgentResponse, String> {
    let access = ChatAccessLevel::parse(&access_level);
    let (resolved_base, api_key, resolved_model) = match resolve_chat_endpoint(
        provider_id.as_deref(),
        base_url.as_deref(),
        model.as_deref(),
    ) {
        Ok(v) => v,
        Err(e) => {
            return Ok(ChatAgentResponse {
                reply: String::new(),
                steps: vec![],
                pending_action: None,
                discovered_tools: vec![],
                error: Some(e),
            });
        }
    };

    let client = reqwest::Client::builder()
        .timeout(AGENT_TIMEOUT)
        .connect_timeout(AGENT_CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("agent_client_error: {e}"))?;

    let mut active_tools = select_initial_tools(&prompt, access);
    let mut steps: Vec<ChatAgentToolStep> = Vec::new();
    let mut discovered_tools: Vec<String> = Vec::new();

    let system_prompt = format!(
        "Ты — умный системный ассистент Tempo на Windows (режим доступа: {:?}). \
         У тебя есть реальные инструменты для анализа YouTube (с поиском по всем субтитрам и таймкодам), \
         поиска в интернете, чтения/записи файлов, запуска приложений и выполнения команд на ПК. \
         Если для задачи не хватает инструмента — сначала вызови `discover_tools`. \
         Если пользователь дал ссылку на YouTube — ВСЕГДА вызывай `youtube_analyze` (и передавай `query`, если он ищет конкретную тему/термин в видео). \
         Если модель не поддерживает нативные function calls, ты можешь вызвать инструмент, вернув строго JSON: \
         {{\"tool_call\":{{\"name\":\"имя_инструмента\",\"arguments\":{{...}}}}}}. \
         Отвечай ясно, структурированно и на языке пользователя (обычно русский), опираясь только на реальные результаты инструментов.",
        access
    );

    let mut messages: Vec<Value> = vec![json!({ "role": "system", "content": system_prompt })];
    for item in history.iter().rev().take(12).rev() {
        let role = if item.role == "assistant" { "assistant" } else { "user" };
        messages.push(json!({ "role": role, "content": bound_text(&item.content, 4000) }));
    }
    messages.push(json!({ "role": "user", "content": prompt }));

    // If user just approved a previously gated mutating tool call, execute it first
    if let Some(approved) = approved_tool {
        let _ = app.emit(
            "chat://agent-step",
            json!({ "runId": run_id, "tool": approved.tool, "status": "running", "summary": "Выполняю подтверждённое действие…" }),
        );
        let (ok, output, summary) =
            execute_chat_tool(&app, &approved.tool, &approved.arguments, ChatAccessLevel::Full).await;
        steps.push(ChatAgentToolStep {
            tool: approved.tool.clone(),
            args_preview: bound_text(&approved.arguments.to_string(), 140),
            ok,
            summary: summary.clone(),
        });
        let _ = app.emit(
            "chat://agent-step",
            json!({ "runId": run_id, "tool": approved.tool, "status": if ok { "done" } else { "error" }, "summary": summary }),
        );
        messages.push(json!({
            "role": "user",
            "content": format!(
                "[Результат подтверждённого инструмента {}]\n{}",
                approved.tool,
                bound_text(&output.to_string(), 12_000)
            )
        }));
    }

    let endpoint = format!("{}/chat/completions", resolved_base.trim_end_matches('/'));
    let mut use_native_tools = true;

    for _step_idx in 0..MAX_AGENT_STEPS {
        let tool_schemas: Vec<Value> = active_tools
            .iter()
            .filter_map(|n| openai_schema_for(n))
            .collect();

        let mut body = json!({
            "model": resolved_model,
            "messages": messages,
            "temperature": 0.25,
        });
        if use_native_tools && !tool_schemas.is_empty() {
            body["tools"] = Value::Array(tool_schemas);
            body["tool_choice"] = json!("auto");
        }

        let mut req = apply_provider_headers(
            client
                .post(&endpoint)
                .header("Content-Type", "application/json")
                .json(&body),
            &endpoint,
        );
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key.trim());
        }

        let resp = match req.send().await {
            Ok(r) => r,
            Err(e) => {
                let msg = if e.is_timeout() {
                    "Таймаут ответа от модели (50с).".to_string()
                } else {
                    format!("Ошибка сети: {e}")
                };
                return Ok(ChatAgentResponse {
                    reply: String::new(),
                    steps,
                    pending_action: None,
                    discovered_tools,
                    error: Some(msg),
                });
            }
        };

        let status = resp.status();
        let raw_body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            // If gateway rejects native `tools` field, silently fall back to JSON tool-call protocol
            if use_native_tools && matches!(status.as_u16(), 400 | 422) {
                use_native_tools = false;
                continue;
            }
            let lower = raw_body.to_ascii_lowercase();
            let err_msg = if lower.contains("<!doctype html") || lower.contains("<html") {
                format!("Провайдер временно недоступен (HTTP {}).", status.as_u16())
            } else {
                format!("HTTP {}: {}", status.as_u16(), bound_text(&raw_body, 280))
            };
            return Ok(ChatAgentResponse {
                reply: String::new(),
                steps,
                pending_action: None,
                discovered_tools,
                error: Some(err_msg),
            });
        }

        let parsed: Value = match serde_json::from_str(&raw_body) {
            Ok(v) => v,
            Err(_) => {
                return Ok(ChatAgentResponse {
                    reply: String::new(),
                    steps,
                    pending_action: None,
                    discovered_tools,
                    error: Some("Провайдер вернул некорректный JSON.".into()),
                });
            }
        };

        let Some(msg) = parsed.pointer("/choices/0/message") else {
            return Ok(ChatAgentResponse {
                reply: String::new(),
                steps,
                pending_action: None,
                discovered_tools,
                error: Some("Пустой ответ от модели.".into()),
            });
        };

        // 1. Check native OpenAI `tool_calls`
        let native_calls = msg
            .get("tool_calls")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        if !native_calls.is_empty() {
            messages.push(msg.clone());
            for tc in native_calls {
                let tc_id = tc
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("call_1")
                    .to_string();
                let fn_name = tc
                    .pointer("/function/name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let raw_args = tc.pointer("/function/arguments");
                let args: Value = match raw_args {
                    Some(Value::String(s)) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
                    Some(v) => v.clone(),
                    None => json!({}),
                };

                if is_mutating_tool(&fn_name) && access == ChatAccessLevel::Read {
                    let blocked = json!({ "error": "access_denied_read_only", "hint": "Переключите режим доступа внизу чата на «С подтверждением» или «Полный доступ»." });
                    messages.push(json!({ "role": "tool", "tool_call_id": tc_id, "content": blocked.to_string() }));
                    continue;
                }
                if is_mutating_tool(&fn_name) && access == ChatAccessLevel::Ask {
                    return Ok(ChatAgentResponse {
                        reply: format!("Модель хочет выполнить действие на ПК: `{fn_name}`. Подтвердите запуск."),
                        steps,
                        pending_action: Some(PendingChatToolCall {
                            tool: fn_name.clone(),
                            arguments: args,
                            reason: format!("Вызов инструмента {fn_name}"),
                        }),
                        discovered_tools,
                        error: None,
                    });
                }

                let _ = app.emit(
                    "chat://agent-step",
                    json!({ "runId": run_id, "tool": fn_name, "status": "running", "summary": "Выполняю…" }),
                );
                let (ok, output, summary) = execute_chat_tool(&app, &fn_name, &args, access).await;
                if fn_name == "discover_tools" {
                    if let Some(arr) = output.get("mountedTools").and_then(Value::as_array) {
                        for item in arr {
                            if let Some(n) = item.get("name").and_then(Value::as_str) {
                                if !active_tools.iter().any(|a| a == n) {
                                    active_tools.push(n.to_string());
                                    discovered_tools.push(n.to_string());
                                }
                            }
                        }
                    }
                }
                steps.push(ChatAgentToolStep {
                    tool: fn_name.clone(),
                    args_preview: bound_text(&args.to_string(), 140),
                    ok,
                    summary: summary.clone(),
                });
                let _ = app.emit(
                    "chat://agent-step",
                    json!({ "runId": run_id, "tool": fn_name, "status": if ok { "done" } else { "error" }, "summary": summary }),
                );
                messages.push(json!({
                    "role": "tool",
                    "tool_call_id": tc_id,
                    "content": bound_text(&output.to_string(), 14_000)
                }));
            }
            continue;
        }

        // Extract text content (stripping <think> and falling back to reasoning_content)
        let mut content = msg
            .get("content")
            .and_then(Value::as_str)
            .map(strip_think_blocks)
            .unwrap_or_default();
        if content.is_empty() {
            if let Some(r) = msg
                .get("reasoning_content")
                .or_else(|| msg.get("reasoning"))
                .and_then(Value::as_str)
            {
                content = strip_think_blocks(r);
            }
        }

        // 2. Check JSON fallback tool call for models without native `tool_calls`
        if let Some((fn_name, args)) = parse_fallback_tool_call(&content) {
            if is_mutating_tool(&fn_name) && access == ChatAccessLevel::Ask {
                return Ok(ChatAgentResponse {
                    reply: format!("Модель хочет выполнить действие на ПК: `{fn_name}`. Подтвердите запуск."),
                    steps,
                    pending_action: Some(PendingChatToolCall {
                        tool: fn_name,
                        arguments: args,
                        reason: "Требуется подтверждение".into(),
                    }),
                    discovered_tools,
                    error: None,
                });
            }
            if is_mutating_tool(&fn_name) && access == ChatAccessLevel::Read {
                messages.push(json!({ "role": "assistant", "content": content }));
                messages.push(json!({ "role": "user", "content": "[Доступ ограничен: включите режим «С подтверждением» или «Полный доступ»]" }));
                continue;
            }

            let _ = app.emit(
                "chat://agent-step",
                json!({ "runId": run_id, "tool": fn_name, "status": "running", "summary": "Выполняю…" }),
            );
            let (ok, output, summary) = execute_chat_tool(&app, &fn_name, &args, access).await;
            if fn_name == "discover_tools" {
                if let Some(arr) = output.get("mountedTools").and_then(Value::as_array) {
                    for item in arr {
                        if let Some(n) = item.get("name").and_then(Value::as_str) {
                            if !active_tools.iter().any(|a| a == n) {
                                active_tools.push(n.to_string());
                                discovered_tools.push(n.to_string());
                            }
                        }
                    }
                }
            }
            steps.push(ChatAgentToolStep {
                tool: fn_name.clone(),
                args_preview: bound_text(&args.to_string(), 140),
                ok,
                summary: summary.clone(),
            });
            let _ = app.emit(
                "chat://agent-step",
                json!({ "runId": run_id, "tool": fn_name, "status": if ok { "done" } else { "error" }, "summary": summary }),
            );
            messages.push(json!({ "role": "assistant", "content": content }));
            messages.push(json!({
                "role": "user",
                "content": format!("[Результат {}]\n{}", fn_name, bound_text(&output.to_string(), 14_000))
            }));
            continue;
        }

        return Ok(ChatAgentResponse {
            reply: content,
            steps,
            pending_action: None,
            discovered_tools,
            error: None,
        });
    }

    Ok(ChatAgentResponse {
        reply: "Достигнут лимит шагов агента (8). Посмотрите выполненные действия выше.".into(),
        steps,
        pending_action: None,
        discovered_tools,
        error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_tool_router_mounts_youtube_and_respects_access_level() {
        let yt_read = select_initial_tools(
            "проанализируй ролик https://www.youtube.com/watch?v=7y40uE1PzWY&t=7158s",
            ChatAccessLevel::Read,
        );
        assert!(yt_read.contains(&"discover_tools".to_string()));
        assert!(yt_read.contains(&"youtube_analyze".to_string()));
        assert!(yt_read.contains(&"web_fetch".to_string()));
        assert!(!yt_read.contains(&"os_shell".to_string()));

        let pc_full = select_initial_tools("открой блокнот и проверь файлы", ChatAccessLevel::Full);
        assert!(pc_full.contains(&"os_launch_app".to_string()));
        assert!(pc_full.contains(&"os_shell".to_string()));
        assert!(pc_full.contains(&"fs_list".to_string()));
    }

    #[test]
    fn fallback_tool_call_parser_extracts_nested_json() {
        let raw = r#"Думаю... {"tool_call":{"name":"youtube_analyze","arguments":{"url":"https://youtu.be/abc12345678","query":"метод пятёрки"}}}"#;
        let (name, args) = parse_fallback_tool_call(raw).expect("must parse");
        assert_eq!(name, "youtube_analyze");
        assert_eq!(args["query"], "метод пятёрки");
    }

    #[test]
    fn dynamic_discovery_filters_by_query_and_access() {
        let (names_read, _) = discover_tools_for_query("youtube видео", ChatAccessLevel::Read);
        assert!(names_read.contains(&"youtube_analyze".to_string()));
        assert!(!names_read.contains(&"os_shell".to_string()));

        let (names_full, _) = discover_tools_for_query("shell powershell", ChatAccessLevel::Full);
        assert!(names_full.contains(&"os_shell".to_string()));
    }
}
