//! Native Subscription Bridge for Tempo ("Paseo-style" CLI/OAuth + Web2API proxy).
//!
//! Exposes a local-only (`127.0.0.1:<port>/v1`) OpenAI-compatible HTTP server so
//! Tempo Native Chat, Live Agent, Interview Copilot, and Hermes can all talk to:
//! 1. **Installed OAuth CLIs** (`claude`, `codex`, `gemini`, `opencode`) via real
//!    headless subprocess streaming — using your Claude Pro/Max, ChatGPT Plus/Pro,
//!    or Gemini Pro subscriptions without double-paying API fees or rendering
//!    third-party WebViews.
//! 2. **User-connected local OpenAI-compatible gateways** (`CLIProxyAPI`,
//!    `gemini-web2api-go`, `ChatGPT-Web2API`, `OmniRoute`, `9Router`, or custom).
//!
//! Security invariants:
//! - Strictly binds to `127.0.0.1` (never `0.0.0.0`).
//! - Never bypasses anti-bot/CAPTCHA gates; login uses official CLI OAuth flows
//!   or the user's own local gateway.
//! - Gateway URLs are strictly validated (loopback `http://` or `https://`).

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex, RwLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const PREFERRED_PORT_START: u16 = 18790;
const PREFERRED_PORT_END: u16 = 18810;
const MAX_HTTP_BODY_BYTES: usize = 2 * 1024 * 1024; // 2 MiB
const CONFIG_FILENAME: &str = "subscription_bridge.json";
pub const BRIDGE_PROVIDER_NAME: &str = "Tempo Subscriptions";
pub const BRIDGE_LOCAL_KEY: &str = "tempo-local-bridge";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static ACTIVE_PORT: LazyLock<RwLock<Option<u16>>> = LazyLock::new(|| RwLock::new(None));
static CONFIG_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static CACHED_APP: LazyLock<RwLock<Option<AppHandle>>> = LazyLock::new(|| RwLock::new(None));

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BridgeGateway {
    pub id: String,
    pub name: String,
    /// `"cliproxyapi"` | `"gemini_web2api"` | `"chatgpt_web2api"` | `"omniroute"` | `"custom"`
    pub kind: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BridgeConfig {
    #[serde(default)]
    pub gateways: Vec<BridgeGateway>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliRunnerStatus {
    pub id: String,
    pub model_id: String,
    pub name: String,
    pub provider_label: String,
    pub binary: String,
    pub installed: bool,
    pub version: Option<String>,
    pub login_command: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStatus {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub base_url: String,
    pub enabled: bool,
    pub has_key: bool,
    pub online: bool,
    pub model_count: usize,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionBridgeStatus {
    pub running: bool,
    pub port: Option<u16>,
    pub base_url: Option<String>,
    pub clis: Vec<CliRunnerStatus>,
    pub gateways: Vec<GatewayStatus>,
    pub synced_provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeTestResult {
    pub ok: bool,
    pub model: String,
    pub reply: String,
    pub latency_ms: u64,
    pub error: Option<String>,
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join(CONFIG_FILENAME))
}

pub fn load_config(app: &AppHandle) -> BridgeConfig {
    let _g = CONFIG_LOCK.lock().unwrap();
    let Some(path) = config_path(app) else {
        return BridgeConfig::default();
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return BridgeConfig::default();
    };
    serde_json::from_str::<BridgeConfig>(&raw).unwrap_or_default()
}

pub fn save_config(app: &AppHandle, cfg: &BridgeConfig) -> Result<(), String> {
    let _g = CONFIG_LOCK.lock().unwrap();
    let Some(path) = config_path(app) else {
        return Err("bridge_config_path_unavailable".into());
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("bridge_config_serialize_failed: {e}"))?;
    std::fs::write(&path, body).map_err(|e| format!("bridge_config_write_failed: {e}"))
}

fn current_app() -> Option<AppHandle> {
    CACHED_APP.read().ok().and_then(|g| g.clone())
}

pub fn current_port() -> Option<u16> {
    ACTIVE_PORT.read().ok().and_then(|g| *g)
}

pub fn current_base_url() -> Option<String> {
    current_port().map(|p| format!("http://127.0.0.1:{p}/v1"))
}

struct CliSpec {
    id: &'static str,
    name: &'static str,
    provider_label: &'static str,
    binaries: &'static [&'static str],
    login_command: &'static str,
}

const CLI_SPECS: &[CliSpec] = &[
    CliSpec {
        id: "claude",
        name: "Claude Code CLI",
        provider_label: "Claude Pro / Max (OAuth)",
        binaries: &["claude", "claude.cmd", "claude.exe"],
        login_command: "claude login",
    },
    CliSpec {
        id: "codex",
        name: "OpenAI Codex CLI",
        provider_label: "ChatGPT Plus / Pro (OAuth)",
        binaries: &["codex", "codex.cmd", "codex.exe"],
        login_command: "codex login",
    },
    CliSpec {
        id: "gemini",
        name: "Gemini CLI",
        provider_label: "Google / Gemini Pro (OAuth)",
        binaries: &["gemini", "gemini.cmd", "gemini.exe"],
        login_command: "gemini",
    },
    CliSpec {
        id: "opencode",
        name: "OpenCode CLI",
        provider_label: "OpenCode Subscriptions",
        binaries: &["opencode", "opencode.cmd", "opencode.exe"],
        login_command: "opencode auth login",
    },
];

fn spawn_hidden_cmd(program: &str) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // `.cmd` / `.bat` shims on Windows (npm global installs) require `cmd.exe /C`
        // unless we resolve via `where`, so invoking via `cmd /C` handles both `.exe` and `.cmd`.
        let mut cmd = Command::new("cmd.exe");
        cmd.args(["/C", program]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(not(windows))]
    {
        Command::new(program)
    }
}

fn resolve_cli_binary(spec: &CliSpec) -> Option<(String, Option<String>)> {
    for bin in spec.binaries {
        let mut cmd = spawn_hidden_cmd(bin);
        cmd.arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .next()
                    .map(|l| l.trim().chars().take(64).collect::<String>())
                    .filter(|s| !s.is_empty());
                return Some(((*bin).to_string(), text));
            }
        }
    }
    None
}

pub fn detect_clis() -> Vec<CliRunnerStatus> {
    CLI_SPECS
        .iter()
        .map(|spec| {
            let found = resolve_cli_binary(spec);
            CliRunnerStatus {
                id: spec.id.to_string(),
                model_id: format!("cli/{}", spec.id),
                name: spec.name.to_string(),
                provider_label: spec.provider_label.to_string(),
                binary: found
                    .as_ref()
                    .map(|(b, _)| b.clone())
                    .unwrap_or_else(|| spec.binaries[0].to_string()),
                installed: found.is_some(),
                version: found.and_then(|(_, v)| v),
                login_command: spec.login_command.to_string(),
            }
        })
        .collect()
}

/// Formats OpenAI `messages` array into a clean, bounded prompt string suitable
/// for headless CLI invocation (`claude -p`, `codex exec`, `gemini -p`, `opencode run`).
pub fn format_messages_for_cli(messages: &[Value]) -> String {
    let mut system_parts = Vec::new();
    let mut turns = Vec::new();
    for msg in messages {
        let role = msg.get("role").and_then(Value::as_str).unwrap_or("user");
        let content = match msg.get("content") {
            Some(Value::String(s)) => s.trim().to_string(),
            Some(Value::Array(arr)) => arr
                .iter()
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
                .trim()
                .to_string(),
            _ => String::new(),
        };
        if content.is_empty() {
            continue;
        }
        if role == "system" {
            system_parts.push(content);
        } else {
            let label = if role == "assistant" { "Assistant" } else { "User" };
            turns.push(format!("{label}: {content}"));
        }
    }

    let mut out = String::new();
    if !system_parts.is_empty() {
        out.push_str("System instructions:\n");
        out.push_str(&system_parts.join("\n"));
        out.push_str("\n\n");
    }
    if turns.len() == 1 && system_parts.is_empty() {
        return turns[0]
            .strip_prefix("User: ")
            .unwrap_or(&turns[0])
            .to_string();
    }
    // Keep the most recent 16 turns so CLI arguments stay fast and focused.
    let start = turns.len().saturating_sub(16);
    out.push_str(&turns[start..].join("\n\n"));
    out
}

/// Routes a requested model ID into either a native CLI runner or an upstream gateway.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ModelRoute {
    Cli(String),
    Gateway { gateway_id: String, upstream_model: String },
}

pub fn resolve_model_route(model: &str, gateways: &[BridgeGateway]) -> Option<ModelRoute> {
    let trimmed = model.trim();
    if let Some(cli_id) = trimmed.strip_prefix("cli/") {
        let clean = cli_id.trim().to_ascii_lowercase();
        if CLI_SPECS.iter().any(|s| s.id == clean) {
            return Some(ModelRoute::Cli(clean));
        }
        return None;
    }
    if let Some((gw_id, rest)) = trimmed.split_once('/') {
        if gateways.iter().any(|g| g.enabled && g.id == gw_id) && !rest.trim().is_empty() {
            return Some(ModelRoute::Gateway {
                gateway_id: gw_id.to_string(),
                upstream_model: rest.trim().to_string(),
            });
        }
    }
    // Fallback: route bare model ID to the first enabled gateway if one exists.
    if let Some(first_gw) = gateways.iter().find(|g| g.enabled) {
        return Some(ModelRoute::Gateway {
            gateway_id: first_gw.id.clone(),
            upstream_model: trimmed.to_string(),
        });
    }
    None
}

fn build_cli_command(cli_id: &str) -> Result<(Command, bool), String> {
    // Returns (Command, needs_stdin_prompt). Passing prompts via stdin avoids
    // Windows 8191-char command-line limits and shell escaping issues!
    match cli_id {
        "claude" => {
            let mut cmd = spawn_hidden_cmd("claude");
            cmd.args(["-p", "--output-format", "text"]);
            Ok((cmd, true))
        }
        "codex" => {
            let mut cmd = spawn_hidden_cmd("codex");
            cmd.args(["exec", "-"]);
            Ok((cmd, true))
        }
        "gemini" => {
            let mut cmd = spawn_hidden_cmd("gemini");
            cmd.args(["-p", ""]);
            Ok((cmd, true))
        }
        "opencode" => {
            let mut cmd = spawn_hidden_cmd("opencode");
            cmd.args(["run"]);
            Ok((cmd, true))
        }
        other => Err(format!("unsupported_cli_runner: {other}")),
    }
}

/// Runs a headless OAuth CLI and streams chunks through `tx` as stdout arrives.
async fn run_cli_streaming(
    cli_id: String,
    prompt: String,
    tx: tokio::sync::mpsc::UnboundedSender<Result<String, String>>,
) {
    let tx_inner = tx.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let (mut cmd, use_stdin) = build_cli_command(&cli_id)?;
        cmd.stdin(if use_stdin { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("cli_spawn_failed ({cli_id}): {e}"))?;

        if use_stdin {
            if let Some(mut stdin) = child.stdin.take() {
                use std::io::Write;
                let _ = stdin.write_all(prompt.as_bytes());
                let _ = stdin.write_all(b"\n");
            }
        }

        let Some(stdout) = child.stdout.take() else {
            return Err("cli_stdout_unavailable".into());
        };
        let reader = BufReader::new(stdout);
        let mut emitted_any = false;
        for line_res in reader.lines() {
            match line_res {
                Ok(line) => {
                    let chunk = if emitted_any {
                        format!("\n{line}")
                    } else {
                        line
                    };
                    emitted_any = true;
                    if tx_inner.send(Ok(chunk)).is_err() {
                        let _ = child.kill();
                        return Ok(());
                    }
                }
                Err(e) => {
                    let _ = tx_inner.send(Err(format!("cli_read_error: {e}")));
                    break;
                }
            }
        }

        let status = child.wait().map_err(|e| format!("cli_wait_error: {e}"))?;
        if !status.success() && !emitted_any {
            let mut err_buf = String::new();
            if let Some(mut stderr) = child.stderr.take() {
                use std::io::Read;
                let _ = stderr.read_to_string(&mut err_buf);
            }
            let clean_err = err_buf.trim();
            return Err(if clean_err.is_empty() {
                format!("cli_exited_with_{:?}", status.code())
            } else {
                format!("cli_error ({cli_id}): {}", &clean_err[..clean_err.len().min(300)])
            });
        }
        Ok(())
    })
    .await;

    match res {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            let _ = tx.send(Err(e));
        }
        Err(_) => {
            let _ = tx.send(Err("cli_task_panicked".into()));
        }
    }
}

async fn fetch_gateway_models(gw: &BridgeGateway) -> (bool, Vec<String>) {
    let base = gw.base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return (false, Vec::new());
    }
    let url = if base.ends_with("/models") {
        base.to_string()
    } else {
        format!("{base}/models")
    };
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .connect_timeout(Duration::from_secs(2))
        .build()
    else {
        return (false, Vec::new());
    };
    let mut req = client.get(&url);
    if !gw.api_key.trim().is_empty() {
        req = req.bearer_auth(gw.api_key.trim());
    }
    let Ok(resp) = req.send().await else {
        return (false, Vec::new());
    };
    if !resp.status().is_success() {
        return (false, Vec::new());
    }
    let Ok(val) = resp.json::<Value>().await else {
        return (true, Vec::new());
    };
    let mut models = Vec::new();
    let arr = val
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| val.as_array());
    if let Some(items) = arr {
        for item in items.iter().take(200) {
            if let Some(id) = item
                .get("id")
                .and_then(Value::as_str)
                .or_else(|| item.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                models.push(id.to_string());
            }
        }
    }
    (true, models)
}

/// Starts the local-only (`127.0.0.1`) OpenAI-compatible Subscription Bridge server.
/// Dynamically selects the first available port in `18790..=18810` (or ephemeral `:0`).
pub fn start_bridge_server(app: AppHandle) {
    if let Ok(mut g) = CACHED_APP.write() {
        *g = Some(app.clone());
    }
    tauri::async_runtime::spawn(async move {
        let mut listener = None;
        for port in PREFERRED_PORT_START..=PREFERRED_PORT_END {
            if let Ok(l) = TcpListener::bind(("127.0.0.1", port)).await {
                listener = Some(l);
                break;
            }
        }
        let listener = match listener {
            Some(l) => l,
            None => match TcpListener::bind(("127.0.0.1", 0)).await {
                Ok(l) => l,
                Err(e) => {
                    eprintln!("[subscription_bridge] failed to bind localhost port: {e}");
                    return;
                }
            },
        };
        let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        if let Ok(mut g) = ACTIVE_PORT.write() {
            *g = Some(bound_port);
        }
        // Auto-register / keep `Tempo Subscriptions` synced in `providers.rs` so it
        // appears immediately inside the Model Picker across Chat, Interview, and Live.
        let app_sync = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = subscription_bridge_sync_provider(app_sync).await;
        });

        loop {
            match listener.accept().await {
                Ok((stream, _addr)) => {
                    let app_conn = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = handle_http_connection(stream, app_conn).await;
                    });
                }
                Err(_) => {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        }
    });
}

#[derive(Debug)]
struct ParsedHttpRequest {
    method: String,
    path: String,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Result<ParsedHttpRequest, String> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if buf.len() > 64 * 1024 {
            return Err("headers_too_large".into());
        }
        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|e| format!("read_err: {e}"))?;
        if n == 0 {
            return Err("eof".into());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
    };

    let head = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = head.lines();
    let req_line = lines.next().ok_or("missing_request_line")?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_ascii_uppercase();
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/").to_string();

    let mut content_length: usize = 0;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().unwrap_or(0);
            }
        }
    }
    if content_length > MAX_HTTP_BODY_BYTES {
        return Err("body_too_large".into());
    }

    let body_start = header_end + 4;
    let mut body = buf[body_start..].to_vec();
    while body.len() < content_length {
        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|e| format!("body_read_err: {e}"))?;
        if n == 0 {
            break;
        }
        let take = (content_length - body.len()).min(n);
        body.extend_from_slice(&chunk[..take]);
    }
    body.truncate(content_length);

    Ok(ParsedHttpRequest { method, path, body })
}

async fn write_json_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    payload: &Value,
) -> Result<(), String> {
    let body = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: application/json; charset=utf-8\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Headers: Authorization, Content-Type\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(header.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stream.write_all(&body).await.map_err(|e| e.to_string())?;
    let _ = stream.flush().await;
    Ok(())
}

async fn write_sse_headers(stream: &mut TcpStream) -> Result<(), String> {
    let header = "HTTP/1.1 200 OK\r\n\
                  Content-Type: text/event-stream; charset=utf-8\r\n\
                  Cache-Control: no-cache\r\n\
                  Access-Control-Allow-Origin: *\r\n\
                  Connection: close\r\n\r\n";
    stream
        .write_all(header.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    let _ = stream.flush().await;
    Ok(())
}

async fn handle_http_connection(mut stream: TcpStream, app: AppHandle) -> Result<(), String> {
    let req = tokio::time::timeout(Duration::from_secs(15), read_http_request(&mut stream))
        .await
        .map_err(|_| "http_read_timeout".to_string())??;

    if req.method == "OPTIONS" {
        return write_json_response(&mut stream, 200, "OK", &json!({ "ok": true })).await;
    }

    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/health") | ("GET", "/") => {
            let port = current_port();
            write_json_response(
                &mut stream,
                200,
                "OK",
                &json!({
                    "ok": true,
                    "service": "tempo-subscription-bridge",
                    "port": port,
                    "baseUrl": current_base_url(),
                }),
            )
            .await
        }
        ("GET", "/v1/models") | ("GET", "/models") => {
            let clis = tokio::task::spawn_blocking(detect_clis)
                .await
                .unwrap_or_default();
            let cfg = load_config(&app);
            let mut data = Vec::new();
            let created = Utc::now().timestamp();
            for cli in clis.into_iter().filter(|c| c.installed) {
                data.push(json!({
                    "id": cli.model_id,
                    "object": "model",
                    "created": created,
                    "owned_by": cli.provider_label,
                }));
            }
            for gw in cfg.gateways.iter().filter(|g| g.enabled) {
                let (online, models) = fetch_gateway_models(gw).await;
                if online {
                    for m in models {
                        data.push(json!({
                            "id": format!("{}/{m}", gw.id),
                            "object": "model",
                            "created": created,
                            "owned_by": gw.name,
                        }));
                    }
                }
            }
            write_json_response(
                &mut stream,
                200,
                "OK",
                &json!({ "object": "list", "data": data }),
            )
            .await
        }
        ("POST", "/v1/chat/completions") | ("POST", "/chat/completions") => {
            let payload: Value = match serde_json::from_slice(&req.body) {
                Ok(v) => v,
                Err(e) => {
                    return write_json_response(
                        &mut stream,
                        400,
                        "Bad Request",
                        &json!({ "error": { "message": format!("Invalid JSON: {e}") } }),
                    )
                    .await;
                }
            };
            let model = payload
                .get("model")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let want_stream = payload
                .get("stream")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let messages = payload
                .get("messages")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();

            let cfg = load_config(&app);
            let Some(route) = resolve_model_route(&model, &cfg.gateways) else {
                return write_json_response(
                    &mut stream,
                    404,
                    "Not Found",
                    &json!({ "error": { "message": format!("Unknown bridge model: {model}") } }),
                )
                .await;
            };

            match route {
                ModelRoute::Cli(cli_id) => {
                    let prompt = format_messages_for_cli(&messages);
                    let req_id = format!("chatcmpl-{}", &uuid::Uuid::new_v4().to_string()[..12]);
                    let created = Utc::now().timestamp();
                    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
                    tauri::async_runtime::spawn(run_cli_streaming(cli_id, prompt, tx));

                    if want_stream {
                        write_sse_headers(&mut stream).await?;
                        while let Some(item) = rx.recv().await {
                            match item {
                                Ok(delta) => {
                                    let ev = json!({
                                        "id": req_id,
                                        "object": "chat.completion.chunk",
                                        "created": created,
                                        "model": model,
                                        "choices": [{
                                            "index": 0,
                                            "delta": { "role": "assistant", "content": delta },
                                            "finish_reason": Value::Null
                                        }]
                                    });
                                    let line = format!("data: {ev}\n\n");
                                    if stream.write_all(line.as_bytes()).await.is_err() {
                                        break;
                                    }
                                    let _ = stream.flush().await;
                                }
                                Err(err_msg) => {
                                    let ev = json!({
                                        "id": req_id,
                                        "object": "chat.completion.chunk",
                                        "created": created,
                                        "model": model,
                                        "choices": [{
                                            "index": 0,
                                            "delta": { "content": format!("\n[Bridge error: {err_msg}]") },
                                            "finish_reason": "stop"
                                        }]
                                    });
                                    let _ = stream.write_all(format!("data: {ev}\n\n").as_bytes()).await;
                                    break;
                                }
                            }
                        }
                        let done = json!({
                            "id": req_id,
                            "object": "chat.completion.chunk",
                            "created": created,
                            "model": model,
                            "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }]
                        });
                        let _ = stream
                            .write_all(format!("data: {done}\n\ndata: [DONE]\n\n").as_bytes())
                            .await;
                        let _ = stream.flush().await;
                        Ok(())
                    } else {
                        let mut full = String::new();
                        let mut err_out: Option<String> = None;
                        while let Some(item) = rx.recv().await {
                            match item {
                                Ok(chunk) => full.push_str(&chunk),
                                Err(e) => {
                                    err_out = Some(e);
                                    break;
                                }
                            }
                        }
                        if let Some(e) = err_out {
                            return write_json_response(
                                &mut stream,
                                502,
                                "Bad Gateway",
                                &json!({ "error": { "message": e } }),
                            )
                            .await;
                        }
                        write_json_response(
                            &mut stream,
                            200,
                            "OK",
                            &json!({
                                "id": req_id,
                                "object": "chat.completion",
                                "created": created,
                                "model": model,
                                "choices": [{
                                    "index": 0,
                                    "message": { "role": "assistant", "content": full.trim() },
                                    "finish_reason": "stop"
                                }]
                            }),
                        )
                        .await
                    }
                }
                ModelRoute::Gateway {
                    gateway_id,
                    upstream_model,
                } => {
                    let Some(gw) = cfg.gateways.iter().find(|g| g.id == gateway_id) else {
                        return write_json_response(
                            &mut stream,
                            404,
                            "Not Found",
                            &json!({ "error": { "message": "gateway_not_found" } }),
                        )
                        .await;
                    };
                    let mut fwd = payload.clone();
                    fwd["model"] = json!(upstream_model);
                    let base = gw.base_url.trim().trim_end_matches('/');
                    let url = if base.ends_with("/chat/completions") {
                        base.to_string()
                    } else {
                        format!("{base}/chat/completions")
                    };
                    let client = reqwest::Client::builder()
                        .timeout(Duration::from_secs(180))
                        .build()
                        .map_err(|e| e.to_string())?;
                    let mut req_builder = client.post(&url).json(&fwd);
                    if !gw.api_key.trim().is_empty() {
                        req_builder = req_builder.bearer_auth(gw.api_key.trim());
                    }
                    let resp = match req_builder.send().await {
                        Ok(r) => r,
                        Err(e) => {
                            return write_json_response(
                                &mut stream,
                                502,
                                "Bad Gateway",
                                &json!({ "error": { "message": format!("Upstream gateway unreachable: {e}") } }),
                            )
                            .await;
                        }
                    };
                    let status = resp.status();
                    if !status.is_success() {
                        let txt = resp.text().await.unwrap_or_default();
                        return write_json_response(
                            &mut stream,
                            status.as_u16(),
                            "Upstream Error",
                            &json!({ "error": { "message": txt } }),
                        )
                        .await;
                    }
                    if want_stream {
                        write_sse_headers(&mut stream).await?;
                        let mut bytes_stream = resp.bytes_stream();
                        while let Some(chunk_res) = bytes_stream.next().await {
                            let Ok(bytes) = chunk_res else { break };
                            if stream.write_all(&bytes).await.is_err() {
                                break;
                            }
                            let _ = stream.flush().await;
                        }
                        Ok(())
                    } else {
                        let body_val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
                        write_json_response(&mut stream, 200, "OK", &body_val).await
                    }
                }
            }
        }
        _ => {
            write_json_response(
                &mut stream,
                404,
                "Not Found",
                &json!({ "error": { "message": "not_found" } }),
            )
            .await
        }
    }
}

fn find_synced_provider_id() -> Option<String> {
    let base = current_base_url()?;
    let list = crate::providers::providers_list().ok()?;
    list.into_iter()
        .find(|p| p.name == BRIDGE_PROVIDER_NAME || p.base_url == base)
        .map(|p| p.id)
}

#[tauri::command]
pub async fn subscription_bridge_status(app: AppHandle) -> SubscriptionBridgeStatus {
    let clis = tokio::task::spawn_blocking(detect_clis)
        .await
        .unwrap_or_default();
    let cfg = load_config(&app);
    let mut gateways = Vec::with_capacity(cfg.gateways.len());
    for gw in cfg.gateways {
        let (online, models) = if gw.enabled {
            fetch_gateway_models(&gw).await
        } else {
            (false, Vec::new())
        };
        gateways.push(GatewayStatus {
            id: gw.id,
            name: gw.name,
            kind: gw.kind,
            base_url: gw.base_url,
            enabled: gw.enabled,
            has_key: !gw.api_key.trim().is_empty(),
            online,
            model_count: models.len(),
            models: models.into_iter().take(40).collect(),
        });
    }
    SubscriptionBridgeStatus {
        running: current_port().is_some(),
        port: current_port(),
        base_url: current_base_url(),
        clis,
        gateways,
        synced_provider_id: find_synced_provider_id(),
    }
}

#[tauri::command]
pub async fn subscription_bridge_save_gateway(
    app: AppHandle,
    mut gateway: BridgeGateway,
) -> Result<SubscriptionBridgeStatus, String> {
    gateway.name = gateway.name.trim().to_string();
    gateway.base_url = crate::providers::validate_url(&gateway.base_url)?;
    if gateway.name.is_empty() || gateway.name.len() > 80 {
        return Err("gateway_name_invalid".into());
    }
    if gateway.id.trim().is_empty() {
        let slug: String = gateway
            .kind
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        gateway.id = if slug.is_empty() {
            format!("gw-{}", &uuid::Uuid::new_v4().to_string()[..6])
        } else {
            slug.to_ascii_lowercase()
        };
    }

    let mut cfg = load_config(&app);
    if let Some(existing) = cfg.gateways.iter_mut().find(|g| g.id == gateway.id) {
        if gateway.api_key.trim().is_empty() {
            gateway.api_key = existing.api_key.clone();
        }
        *existing = gateway;
    } else {
        cfg.gateways.push(gateway);
    }
    save_config(&app, &cfg)?;
    Ok(subscription_bridge_status(app).await)
}

#[tauri::command]
pub async fn subscription_bridge_remove_gateway(
    app: AppHandle,
    id: String,
) -> Result<SubscriptionBridgeStatus, String> {
    let mut cfg = load_config(&app);
    cfg.gateways.retain(|g| g.id != id);
    save_config(&app, &cfg)?;
    Ok(subscription_bridge_status(app).await)
}

/// Registers (or updates) `Tempo Subscriptions` inside `providers.rs` pointing
/// at our active local OpenAI-compatible bridge (`http://127.0.0.1:<port>/v1`),
/// making all OAuth CLIs and Web2API gateways immediately usable across Chat,
/// Interview, Live Agent, and Hermes.
#[tauri::command]
pub async fn subscription_bridge_sync_provider(
    app: AppHandle,
) -> Result<crate::providers::Profile, String> {
    let base_url = current_base_url().ok_or("bridge_not_running")?;
    let status = subscription_bridge_status(app).await;
    let default_model = status
        .clis
        .iter()
        .find(|c| c.installed)
        .map(|c| c.model_id.clone())
        .or_else(|| {
            status
                .gateways
                .iter()
                .find(|g| g.online && !g.models.is_empty())
                .map(|g| format!("{}/{}", g.id, g.models[0]))
        })
        .unwrap_or_else(|| "cli/claude".into());

    let existing_id = find_synced_provider_id().unwrap_or_default();
    let profile = crate::providers::Profile {
        id: existing_id,
        name: BRIDGE_PROVIDER_NAME.into(),
        base_url,
        model: default_model,
    };
    crate::providers::provider_save(profile, BRIDGE_LOCAL_KEY.into())
}

/// Opens a visible system terminal with the official OAuth login command for
/// the selected CLI (`claude login`, `codex login`, `gemini`, `opencode auth login`).
#[tauri::command]
pub fn subscription_bridge_login_cli(cli_id: String) -> Result<String, String> {
    let spec = CLI_SPECS
        .iter()
        .find(|s| s.id == cli_id.trim().to_ascii_lowercase())
        .ok_or("unknown_cli")?;
    #[cfg(windows)]
    {
        let ps_cmd = format!(
            "Write-Host 'Tempo Subscription Bridge — {}' -ForegroundColor Cyan; {}",
            spec.name, spec.login_command
        );
        Command::new("powershell.exe")
            .args(["-NoExit", "-Command", &ps_cmd])
            .spawn()
            .map_err(|e| format!("terminal_launch_failed: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        return Err(format!("Run `{}` in your terminal to sign in.", spec.login_command));
    }
    Ok(spec.login_command.to_string())
}

#[tauri::command]
pub async fn subscription_bridge_test_model(model: String) -> BridgeTestResult {
    let started = Instant::now();
    let Some(base_url) = current_base_url() else {
        return BridgeTestResult {
            ok: false,
            model,
            reply: String::new(),
            latency_ms: 0,
            error: Some("bridge_not_running".into()),
        };
    };
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
    else {
        return BridgeTestResult {
            ok: false,
            model,
            reply: String::new(),
            latency_ms: 0,
            error: Some("client_error".into()),
        };
    };
    let url = format!("{base_url}/chat/completions");
    let body = json!({
        "model": model,
        "messages": [{ "role": "user", "content": "Reply with one word: OK" }],
        "stream": false
    });
    match client
        .post(&url)
        .bearer_auth(BRIDGE_LOCAL_KEY)
        .json(&body)
        .send()
        .await
    {
        Ok(resp) => {
            let status = resp.status();
            let val = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
            if status.is_success() {
                let reply = val["choices"][0]["message"]["content"]
                    .as_str()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                BridgeTestResult {
                    ok: !reply.is_empty(),
                    model,
                    reply,
                    latency_ms: started.elapsed().as_millis() as u64,
                    error: None,
                }
            } else {
                let err = val["error"]["message"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("http_{}", status.as_u16()));
                BridgeTestResult {
                    ok: false,
                    model,
                    reply: String::new(),
                    latency_ms: started.elapsed().as_millis() as u64,
                    error: Some(err),
                }
            }
        }
        Err(e) => BridgeTestResult {
            ok: false,
            model,
            reply: String::new(),
            latency_ms: started.elapsed().as_millis() as u64,
            error: Some(e.to_string()),
        },
    }
}

#[allow(dead_code)]
pub fn bridge_app_handle() -> Option<AppHandle> {
    current_app()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_messages_cleanly_for_cli() {
        let msgs = vec![
            json!({ "role": "system", "content": "Be concise" }),
            json!({ "role": "user", "content": "Hello" }),
            json!({ "role": "assistant", "content": "Hi!" }),
            json!({ "role": "user", "content": "2+2?" }),
        ];
        let prompt = format_messages_for_cli(&msgs);
        assert!(prompt.contains("System instructions:\nBe concise"));
        assert!(prompt.contains("User: Hello"));
        assert!(prompt.contains("Assistant: Hi!"));
        assert!(prompt.contains("User: 2+2?"));

        let single = vec![json!({ "role": "user", "content": "Ping" })];
        assert_eq!(format_messages_for_cli(&single), "Ping");
    }

    #[test]
    fn routes_cli_and_gateway_models_accurately() {
        let gateways = vec![BridgeGateway {
            id: "cliproxyapi".into(),
            name: "CLIProxyAPI".into(),
            kind: "cliproxyapi".into(),
            base_url: "http://127.0.0.1:8317/v1".into(),
            api_key: String::new(),
            enabled: true,
        }];
        assert_eq!(
            resolve_model_route("cli/claude", &gateways),
            Some(ModelRoute::Cli("claude".into()))
        );
        assert_eq!(
            resolve_model_route("cli/gemini", &gateways),
            Some(ModelRoute::Cli("gemini".into()))
        );
        assert_eq!(resolve_model_route("cli/unknown", &gateways), None);
        assert_eq!(
            resolve_model_route("cliproxyapi/gemini-2.5-pro", &gateways),
            Some(ModelRoute::Gateway {
                gateway_id: "cliproxyapi".into(),
                upstream_model: "gemini-2.5-pro".into(),
            })
        );
        assert_eq!(
            resolve_model_route("claude-sonnet-4-6", &gateways),
            Some(ModelRoute::Gateway {
                gateway_id: "cliproxyapi".into(),
                upstream_model: "claude-sonnet-4-6".into(),
            })
        );
    }
}
