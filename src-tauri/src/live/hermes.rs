//! Hermes Agent gateway client and key resolution.

use std::path::PathBuf;
use std::time::Duration;
use serde::{Deserialize, Serialize};

pub const DEFAULT_BASE_URL: &str = "http://127.0.0.1:8642";
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HermesError {
    Unreachable,
    Unauthorized,
    Rejected(String),
    Timeout,
}

impl std::fmt::Display for HermesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HermesError::Unreachable => write!(f, "Hermes gateway unreachable"),
            HermesError::Unauthorized => write!(f, "Hermes gateway unauthorized"),
            HermesError::Rejected(msg) => write!(f, "Hermes gateway rejected: {msg}"),
            HermesError::Timeout => write!(f, "Hermes gateway timeout"),
        }
    }
}

impl std::error::Error for HermesError {}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HermesRun {
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HermesRunStatus {
    pub status: String,
    #[serde(default)]
    pub output: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

impl HermesRunStatus {
    pub fn is_terminal(&self) -> bool {
        matches!(
            self.status.as_str(),
            "completed" | "failed" | "cancelled" | "interrupted"
        )
    }

    pub fn is_completed(&self) -> bool {
        self.status == "completed"
    }
}

#[derive(Debug, Clone)]
pub struct OpenRun {
    pub run_id: String,
    pub prompt: String,
}

/// Parses an env file content for a given key, stripping quotes and whitespace.
pub fn parse_env_for_key(content: &str, key_name: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == key_name {
                let mut val = v.trim();
                if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
                    || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
                {
                    val = &val[1..val.len() - 1];
                }
                let s = val.trim();
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            }
        }
    }
    None
}

/// Resolves the Hermes API key from `%LOCALAPPDATA%/hermes/.env` (or environment).
pub fn resolve_key() -> Result<String, HermesError> {
    if let Some(path) = hermes_env_file_path() {
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Some(key) = parse_env_for_key(&content, "API_SERVER_KEY") {
                return Ok(key);
            }
        }
    }
    if let Ok(key) = std::env::var("API_SERVER_KEY") {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    Err(HermesError::Unauthorized)
}

fn hermes_env_file_path() -> Option<PathBuf> {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local_app_data).join("hermes").join(".env");
        if p.exists() {
            return Some(p);
        }
    }
    if let Ok(user_profile) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(&user_profile)
            .join("AppData")
            .join("Local")
            .join("hermes")
            .join(".env");
        if p.exists() {
            return Some(p);
        }
        let p2 = PathBuf::from(&user_profile).join(".hermes").join(".env");
        if p2.exists() {
            return Some(p2);
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let p = PathBuf::from(&home).join(".hermes").join(".env");
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn map_reqwest_error(err: reqwest::Error) -> HermesError {
    if err.is_timeout() {
        HermesError::Timeout
    } else {
        HermesError::Unreachable
    }
}

fn http_client(timeout: Duration) -> Result<reqwest::Client, HermesError> {
    reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(map_reqwest_error)
}

async fn send_request(
    client: reqwest::RequestBuilder,
    key: &str,
) -> Result<reqwest::Response, HermesError> {
    let mut req = client;
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let resp = req.send().await.map_err(map_reqwest_error)?;
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(HermesError::Unauthorized);
    }
    Ok(resp)
}

async fn check_success(resp: reqwest::Response) -> Result<reqwest::Response, HermesError> {
    let status = resp.status();
    if status.is_success() {
        Ok(resp)
    } else {
        let text = resp.text().await.unwrap_or_default();
        let summary: String = text.chars().take(200).collect();
        Err(HermesError::Rejected(format!("HTTP {status}: {summary}")))
    }
}

pub async fn dispatch(
    key: &str,
    base: &str,
    input: &str,
    session_id: Option<&str>,
) -> Result<HermesRun, HermesError> {
    dispatch_with_timeout(key, base, input, session_id, DEFAULT_TIMEOUT).await
}

pub async fn dispatch_with_timeout(
    key: &str,
    base: &str,
    input: &str,
    session_id: Option<&str>,
    timeout: Duration,
) -> Result<HermesRun, HermesError> {
    let url = format!("{}/v1/runs", base.trim_end_matches('/'));
    let mut body = serde_json::json!({ "input": input });
    if let Some(sid) = session_id {
        body["session_id"] = serde_json::json!(sid);
    }

    let client = http_client(timeout)?;
    let resp = send_request(client.post(&url).json(&body), key).await?;
    let resp = check_success(resp).await?;
    let run: HermesRun = resp
        .json()
        .await
        .map_err(|e| HermesError::Rejected(format!("invalid JSON in run response: {e}")))?;
    if run.run_id.trim().is_empty() {
        return Err(HermesError::Rejected("empty run_id returned by gateway".into()));
    }
    Ok(run)
}

pub async fn status(
    key: &str,
    base: &str,
    run_id: &str,
) -> Result<HermesRunStatus, HermesError> {
    status_with_timeout(key, base, run_id, DEFAULT_TIMEOUT).await
}

pub async fn status_with_timeout(
    key: &str,
    base: &str,
    run_id: &str,
    timeout: Duration,
) -> Result<HermesRunStatus, HermesError> {
    let url = format!("{}/v1/runs/{}", base.trim_end_matches('/'), run_id);
    let client = http_client(timeout)?;
    let resp = send_request(client.get(&url), key).await?;
    let resp = check_success(resp).await?;
    let st: HermesRunStatus = resp
        .json()
        .await
        .map_err(|e| HermesError::Rejected(format!("invalid JSON in status response: {e}")))?;
    Ok(st)
}

/// Operator profile shipped to Hermes with every dispatch (see the .md).
pub const OPERATOR_PROFILE: &str = include_str!("hermes_operator_profile.md");

/// Prefixes the operator profile to the task text. Both dispatch arms go
/// through here so Hermes always gets the same operating rules.
pub fn compose_input(task: &str) -> String {
    format!("{OPERATOR_PROFILE}\n---\nTask from Tempo voice:\n{task}")
}

/// One narratable progress event from the run SSE stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HermesProgress {
    pub kind: HermesProgressKind,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HermesProgressKind {
    ToolStarted,
    ToolCompleted,
    Reasoning,
}

/// Parses one SSE `data:` payload into a progress event. Returns None for
/// heartbeats and unknown event shapes — the stream must never break the pump.
pub fn parse_progress_event(event_type: &str, data: &str) -> Option<HermesProgress> {
    let kind = match event_type {
        "tool.started" => HermesProgressKind::ToolStarted,
        "tool.completed" => HermesProgressKind::ToolCompleted,
        "reasoning.available" => HermesProgressKind::Reasoning,
        _ => return None,
    };
    let text = serde_json::from_str::<serde_json::Value>(data)
        .ok()
        .and_then(|v| {
            v.get("text")
                .or_else(|| v.get("summary"))
                .or_else(|| v.get("name"))
                .and_then(|t| t.as_str())
                .map(|s| s.to_string())
        })
        .filter(|s| !s.trim().is_empty())?;
    Some(HermesProgress { kind, text })
}

/// Subscribes to a run's SSE event stream, forwarding narratable progress to
/// the returned channel. Ends when the run terminates or the stream breaks —
/// the status poller remains the completion fallback either way.
pub async fn subscribe_progress(
    key: &str,
    base: &str,
    run_id: &str,
) -> Result<tokio::sync::mpsc::Receiver<HermesProgress>, HermesError> {
    let url = format!("{}/v1/runs/{}/events", base.trim_end_matches('/'), run_id);
    let client = http_client(Duration::from_secs(300))?;
    let resp = send_request(client.get(&url).header("Accept", "text/event-stream"), key).await?;
    let resp = check_success(resp).await?;
    let (tx, rx) = tokio::sync::mpsc::channel(32);
    tauri::async_runtime::spawn(async move {
        use futures_util::StreamExt;
        let mut stream = resp.bytes_stream();
        let mut buf = String::new();
        let mut event_type = String::new();
        let mut data = String::new();
        // Chunks split anywhere, so lines are reassembled in `buf` and each
        // blank line flushes one event. A dead receiver ends the task.
        'read: while let Some(chunk) = stream.next().await {
            let Ok(bytes) = chunk else { continue };
            let Ok(text) = std::str::from_utf8(&bytes) else { continue };
            buf.push_str(text);
            while let Some(pos) = buf.find('\n') {
                let line: String = buf.drain(..=pos).collect();
                let line = line.trim_end();
                if line.is_empty() {
                    if !event_type.is_empty() && !data.is_empty() {
                        if let Some(p) = parse_progress_event(&event_type, &data) {
                            if tx.send(p).await.is_err() {
                                break 'read;
                            }
                        }
                    }
                    event_type.clear();
                    data.clear();
                    continue;
                }
                if let Some(rest) = line.strip_prefix("event:") {
                    event_type = rest.trim().to_string();
                } else if let Some(rest) = line.strip_prefix("data:") {
                    if !data.is_empty() {
                        data.push('\n');
                    }
                    data.push_str(rest.trim_start());
                }
            }
        }
    });
    Ok(rx)
}

pub async fn stop(
    key: &str,
    base: &str,
    run_id: &str,
) -> Result<(), HermesError> {
    stop_with_timeout(key, base, run_id, DEFAULT_TIMEOUT).await
}

pub async fn stop_with_timeout(
    key: &str,
    base: &str,
    run_id: &str,
    timeout: Duration,
) -> Result<(), HermesError> {
    let url = format!("{}/v1/runs/{}/stop", base.trim_end_matches('/'), run_id);
    let client = http_client(timeout)?;
    let resp = send_request(client.post(&url).json(&serde_json::json!({})), key).await?;
    check_success(resp).await?;
    Ok(())
}

/// Locates the `hermes` CLI binary on Windows (`%LOCALAPPDATA%\hermes\bin\hermes.exe`,
/// `%USERPROFILE%\.local\bin\hermes.exe`, or `PATH`).
pub fn discover_hermes_cli() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("hermes").join("bin").join("hermes.exe"));
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(home).join(".local").join("bin").join("hermes.exe"));
    }
    for c in candidates {
        if c.is_file() {
            return Some(c);
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in ["hermes.exe", "hermes.cmd", "hermes"] {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// Runs `hermes` CLI directly (with `CREATE_NO_WINDOW`, optional `cwd`,
/// optional stdin payload, and bounded timeout + output).
pub async fn run_cli(
    args: &[String],
    cwd: Option<&str>,
    stdin_text: Option<String>,
    timeout: Duration,
) -> Result<serde_json::Value, String> {
    let bin = discover_hermes_cli().ok_or_else(|| "hermes_cli_not_found".to_string())?;
    let args_owned = args.to_vec();
    let cwd_owned = cwd.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    let blocked = tokio::task::spawn_blocking(move || {
        use std::io::Write;
        let mut cmd = std::process::Command::new(&bin);
        cmd.args(&args_owned)
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        if stdin_text.is_some() {
            cmd.stdin(std::process::Stdio::piped());
        } else {
            cmd.stdin(std::process::Stdio::null());
        }
        if let Some(dir) = cwd_owned {
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("hermes_cli_spawn_failed: {e}"))?;
        if let Some(payload) = stdin_text {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(payload.as_bytes());
            }
        }
        child
            .wait_with_output()
            .map_err(|e| format!("hermes_cli_wait_failed: {e}"))
    });

    let output = match tokio::time::timeout(timeout, blocked).await {
        Err(_) => return Err("hermes_cli_timeout".into()),
        Ok(Err(_)) => return Err("hermes_cli_panicked".into()),
        Ok(Ok(Err(e))) => return Err(e),
        Ok(Ok(Ok(o))) => o,
    };

    let stdout = super::types::bound_text(&String::from_utf8_lossy(&output.stdout), 8000);
    let stderr = super::types::bound_text(&String::from_utf8_lossy(&output.stderr), 4000);
    let ok = output.status.success();
    let code = output.status.code().unwrap_or(-1);
    let mut payload = serde_json::json!({
        "ok": ok,
        "verified": ok,
        "exitCode": code,
        "stdout": stdout,
        "stderr": stderr,
    });
    if !ok {
        payload["error"] = serde_json::json!(format!("hermes_cli_exit_{code}"));
    }
    Ok(payload)
}

/// Runs a oneshot Hermes task directly via `hermes chat --query-file - --oneshot --quiet`
/// (fallback when the HTTP gateway is unavailable or rejects a request).
pub async fn dispatch_cli_oneshot(
    prompt: &str,
    cwd: Option<&str>,
) -> Result<serde_json::Value, String> {
    let mut args = vec![
        "chat".to_string(),
        "--query-file".to_string(),
        "-".to_string(),
        "--oneshot".to_string(),
        "--quiet".to_string(),
    ];
    if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--in".to_string());
        args.push(dir.to_string());
    }
    run_cli(&args, cwd, Some(prompt.to_string()), Duration::from_secs(180)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn spawn_mock_server<F>(handler: F) -> (String, std::thread::JoinHandle<()>)
    where
        F: FnOnce(std::net::TcpStream) + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().expect("local addr");
        let base_url = format!("http://127.0.0.1:{}", addr.port());
        let handle = std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                handler(stream);
            }
        });
        (base_url, handle)
    }

    fn respond_mock(mut stream: std::net::TcpStream, status_line: &str, body: &str) {
        let mut buf = [0u8; 1024];
        let _ = stream.read(&mut buf);
        let resp = format!(
            "{status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.flush();
    }

    #[test]
    fn test_parse_env_key() {
        let raw = r#"
# Comment line
FOO=bar
API_SERVER_KEY=sk_test_key_12345
ANOTHER_VAR="hello"
"#;
        assert_eq!(
            parse_env_for_key(raw, "API_SERVER_KEY"),
            Some("sk_test_key_12345".to_string())
        );

        let quoted = "API_SERVER_KEY=\"sk_quoted_key\"\n";
        assert_eq!(
            parse_env_for_key(quoted, "API_SERVER_KEY"),
            Some("sk_quoted_key".to_string())
        );

        let single_quoted = "API_SERVER_KEY='sk_single_quoted'\n";
        assert_eq!(
            parse_env_for_key(single_quoted, "API_SERVER_KEY"),
            Some("sk_single_quoted".to_string())
        );

        let missing = "OTHER_KEY=123\n";
        assert_eq!(parse_env_for_key(missing, "API_SERVER_KEY"), None);

        let empty = "API_SERVER_KEY=\n";
        assert_eq!(parse_env_for_key(empty, "API_SERVER_KEY"), None);
    }

    #[test]
    fn test_status_terminal_mapping() {
        let completed = HermesRunStatus {
            status: "completed".into(),
            output: Some("done".into()),
            error: None,
        };
        assert!(completed.is_terminal());
        assert!(completed.is_completed());

        let failed = HermesRunStatus {
            status: "failed".into(),
            output: None,
            error: Some("crash".into()),
        };
        assert!(failed.is_terminal());
        assert!(!failed.is_completed());

        let cancelled = HermesRunStatus {
            status: "cancelled".into(),
            output: None,
            error: None,
        };
        assert!(cancelled.is_terminal());
        assert!(!cancelled.is_completed());

        let interrupted = HermesRunStatus {
            status: "interrupted".into(),
            output: None,
            error: None,
        };
        assert!(interrupted.is_terminal());
        assert!(!interrupted.is_completed());

        let running = HermesRunStatus {
            status: "running".into(),
            output: None,
            error: None,
        };
        assert!(!running.is_terminal());
        assert!(!running.is_completed());

        let waiting = HermesRunStatus {
            status: "waiting_for_approval".into(),
            output: None,
            error: None,
        };
        assert!(!waiting.is_terminal());
        assert!(!waiting.is_completed());
    }

    #[tokio::test]
    async fn test_dispatch_202_parse() {
        let (base, server) = spawn_mock_server(|stream| {
            respond_mock(stream, "HTTP/1.1 202 Accepted", r#"{"run_id":"run_abc123"}"#);
        });

        let run = dispatch("secret_key", &base, "test prompt", Some("sess_1"))
            .await
            .expect("dispatch should succeed");
        assert_eq!(run.run_id, "run_abc123");
        let _ = server.join();
    }

    #[tokio::test]
    async fn test_status_mock_response() {
        let (base, server) = spawn_mock_server(|stream| {
            respond_mock(
                stream,
                "HTTP/1.1 200 OK",
                r#"{"status":"completed","output":"All tasks done!"}"#,
            );
        });

        let st = status("secret_key", &base, "run_abc123")
            .await
            .expect("status should succeed");
        assert_eq!(st.status, "completed");
        assert_eq!(st.output, Some("All tasks done!".into()));
        assert!(st.is_terminal());
        assert!(st.is_completed());
        let _ = server.join();
    }

    #[tokio::test]
    async fn test_unreachable_error() {
        let err = dispatch("secret_key", "http://127.0.0.1:1", "test prompt", None)
            .await
            .unwrap_err();
        assert_eq!(err, HermesError::Unreachable);
    }

    #[tokio::test]
    async fn test_timeout_error() {
        let (base, server) = spawn_mock_server(|_stream| {
            std::thread::sleep(Duration::from_millis(150));
        });

        let err = dispatch_with_timeout(
            "secret_key",
            &base,
            "test prompt",
            None,
            Duration::from_millis(30),
        )
        .await
        .unwrap_err();
        assert_eq!(err, HermesError::Timeout);
        let _ = server.join();
    }

    #[tokio::test]
    async fn test_unauthorized_error() {
        let (base, server) = spawn_mock_server(|stream| {
            respond_mock(stream, "HTTP/1.1 401 Unauthorized", "");
        });

        let err = dispatch("bad_key", &base, "test prompt", None)
            .await
            .unwrap_err();
        assert_eq!(err, HermesError::Unauthorized);
        let _ = server.join();
    }

    #[tokio::test]
    async fn test_stop_mock_success() {
        let (base, server) = spawn_mock_server(|stream| {
            respond_mock(stream, "HTTP/1.1 200 OK", "");
        });

        stop("secret_key", &base, "run_abc123")
            .await
            .expect("stop should succeed");
        let _ = server.join();
    }

    #[test]
    fn test_compose_input_prefixes_profile() {
        assert!(!OPERATOR_PROFILE.trim().is_empty());
        let composed = compose_input("do the thing");
        assert!(composed.starts_with(OPERATOR_PROFILE));
        assert!(composed.ends_with("do the thing"));
    }

    #[test]
    fn test_parse_progress_event_shapes() {
        let p = parse_progress_event("tool.started", r#"{"name":"read_file"}"#).unwrap();
        assert_eq!(p.kind, HermesProgressKind::ToolStarted);
        assert_eq!(p.text, "read_file");
        let p = parse_progress_event("tool.completed", r#"{"summary":"wrote 3 files"}"#).unwrap();
        assert_eq!(p.kind, HermesProgressKind::ToolCompleted);
        assert_eq!(p.text, "wrote 3 files");
        let p = parse_progress_event("reasoning.available", r#"{"text":"checking…"}"#).unwrap();
        assert_eq!(p.kind, HermesProgressKind::Reasoning);
        // Unknown events and empty payloads never break the pump.
        assert!(parse_progress_event("ping", "{}").is_none());
        assert!(parse_progress_event("tool.started", "{}").is_none());
        assert!(parse_progress_event("tool.started", "not json").is_none());
    }

    #[tokio::test]
    async fn test_subscribe_progress_streams_events() {
        let body = "event: tool.started\ndata: {\"name\":\"read_file\"}\n\nevent: reasoning.available\ndata: {\"text\":\"checking\"}\n\n";
        let (base, server) = spawn_mock_server(move |mut stream| {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        });

        let mut rx = subscribe_progress("secret_key", &base, "run_x")
            .await
            .expect("subscribe");
        let first = rx.recv().await.expect("first event");
        assert_eq!(first.kind, HermesProgressKind::ToolStarted);
        assert_eq!(first.text, "read_file");
        let second = rx.recv().await.expect("second event");
        assert_eq!(second.kind, HermesProgressKind::Reasoning);
        // Stream end closes the channel.
        assert!(rx.recv().await.is_none());
        let _ = server.join();
    }
}
