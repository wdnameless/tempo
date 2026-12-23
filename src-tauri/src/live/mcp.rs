//! MCP stdio client + server supervisor (Tier 1 router path).
//!
//! Speaks JSON-RPC 2.0 over a child process's stdin/stdout: `initialize`,
//! `tools/list`, `tools/call`. No MCP crate dependency — the wire subset we
//! need fits in one file, and every byte stays observable in logs.
//! Notifications (`notifications/*`) and progress tokens are ignored: our
//! calls are short-lived request/response pairs, not subscriptions.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_STDERR_BYTES: usize = 2048;
pub const DEFAULT_MCP_CONTENT_MAX_CHARS: usize = 16_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum McpError {
    Spawn(String),
    Io(String),
    Protocol(String),
    Timeout,
}

impl std::fmt::Display for McpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            McpError::Spawn(e) => write!(f, "MCP spawn failed: {e}"),
            McpError::Io(e) => write!(f, "MCP IO error: {e}"),
            McpError::Protocol(e) => write!(f, "MCP protocol error: {e}"),
            McpError::Timeout => write!(f, "MCP call timed out"),
        }
    }
}

impl std::error::Error for McpError {}

/// Optional MCP 2025-03-26 tool annotations (`readOnlyHint`, `destructiveHint`).
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolAnnotations {
    #[serde(default)]
    pub read_only_hint: Option<bool>,
    #[serde(default)]
    pub destructive_hint: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct McpTool {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
    pub annotations: McpToolAnnotations,
}

/// MCP Resource descriptor returned by `resources/list`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpResource {
    pub uri: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub mime_type: Option<String>,
}

impl McpTool {
    /// Fail-closed read-only check: only tools explicitly annotated with
    /// `readOnlyHint: true` and without `destructiveHint: true` qualify for
    /// autonomous execution without confirmation cards.
    pub fn is_read_only(&self) -> bool {
        self.annotations.read_only_hint == Some(true)
            && self.annotations.destructive_hint != Some(true)
    }
}

#[derive(Debug)]
pub struct McpClient {
    // Shared so a supervisor-side cancel can kill the process while its
    // reader thread is parked on stdout: killing the child closes stdout,
    // the reader sees EOF and exits, and the channel disconnects.
    child: Arc<Mutex<Child>>,
    stdin: ChildStdin,
    // Lines of server stdout, fed by a dedicated reader thread. Every
    // roundtrip waits with `recv_timeout` against a hard deadline, so
    // initialize/tools/list/tools/call are ALL bounded by `call_timeout`
    // — including against a server that never answers. (The previous
    // blocking `read_line` had no deadline: a silent server parked the
    // thread — and anyone waiting on the supervisor lock — forever.)
    lines: mpsc::Receiver<String>,
    // Bounded tail of server stderr for actionable diagnostics on crash/init fail.
    stderr_buf: Arc<Mutex<String>>,
    next_id: AtomicU64,
    call_timeout: Duration,
}

/// On Windows, `.cmd`/`.bat` shims (like `npx`, `uvx`, npm global bins)
/// cannot be spawned directly via `Command::new("npx")` without resolving the
/// shim and running through `cmd.exe /C` (with `CREATE_NO_WINDOW`).
/// Also checks common user tool directories (`%APPDATA%\npm`, `~/.local/bin`,
/// `~/scoop/shims`, `Program Files\nodejs`) in case GUI launch inherits a trimmed PATH.
#[cfg(windows)]
fn resolve_command_windows(program: &str, args: &[String]) -> (String, Vec<String>) {
    let trimmed = program.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        let mut wrapped = Vec::with_capacity(args.len() + 2);
        wrapped.push("/C".to_string());
        wrapped.push(trimmed.to_string());
        wrapped.extend(args.iter().cloned());
        return ("cmd.exe".to_string(), wrapped);
    }
    let path = Path::new(trimmed);
    let has_sep = trimmed.contains('\\') || trimmed.contains('/');
    if !has_sep && path.extension().is_none() {
        let mut search_dirs: Vec<std::path::PathBuf> = Vec::new();
        if let Some(path_var) = std::env::var_os("PATH") {
            search_dirs.extend(std::env::split_paths(&path_var));
        }
        if let Some(appdata) = std::env::var_os("APPDATA") {
            search_dirs.push(std::path::PathBuf::from(appdata).join("npm"));
        }
        if let Some(home) = std::env::var_os("USERPROFILE") {
            let h = std::path::PathBuf::from(home);
            search_dirs.push(h.join(".local").join("bin"));
            search_dirs.push(h.join(".cargo").join("bin"));
            search_dirs.push(h.join("scoop").join("shims"));
            search_dirs.push(h.join(".bun").join("bin"));
        }
        search_dirs.push(std::path::PathBuf::from(r"C:\Program Files\nodejs"));

        for dir in search_dirs {
            let exe = dir.join(format!("{trimmed}.exe"));
            if exe.is_file() {
                return (exe.to_string_lossy().to_string(), args.to_vec());
            }
            for ext in ["cmd", "bat"] {
                let shim = dir.join(format!("{trimmed}.{ext}"));
                if shim.is_file() {
                    let mut wrapped = Vec::with_capacity(args.len() + 2);
                    wrapped.push("/C".to_string());
                    wrapped.push(shim.to_string_lossy().to_string());
                    wrapped.extend(args.iter().cloned());
                    return ("cmd.exe".to_string(), wrapped);
                }
            }
        }
    }
    (trimmed.to_string(), args.to_vec())
}

fn build_mcp_command(
    program: &str,
    args: &[String],
    cwd: Option<&str>,
    env: &HashMap<String, String>,
) -> Command {
    #[cfg(windows)]
    let (prog, final_args) = resolve_command_windows(program, args);
    #[cfg(not(windows))]
    let (prog, final_args) = (program.to_string(), args.to_vec());

    let mut cmd = Command::new(&prog);
    cmd.args(&final_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.current_dir(dir);
    }
    if !env.is_empty() {
        cmd.envs(env);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

impl McpClient {
    /// Spawns `program args...` with piped stdio and runs `initialize`.
    pub fn spawn(
        program: &str,
        args: &[String],
        call_timeout: Duration,
    ) -> Result<Self, McpError> {
        Self::spawn_with_options(program, args, None, &HashMap::new(), call_timeout)
    }

    /// Spawns a configured server spec (supporting `cwd`, `env`, Windows
    /// `.cmd` shims, `CREATE_NO_WINDOW`, and bounded stderr diagnostics).
    pub fn spawn_spec(spec: &McpServerSpec, call_timeout: Duration) -> Result<Self, McpError> {
        Self::spawn_with_options(
            &spec.program,
            &spec.args,
            spec.cwd.as_deref(),
            &spec.env,
            call_timeout,
        )
    }

    pub fn spawn_with_options(
        program: &str,
        args: &[String],
        cwd: Option<&str>,
        env: &HashMap<String, String>,
        call_timeout: Duration,
    ) -> Result<Self, McpError> {
        let mut child = build_mcp_command(program, args, cwd, env)
            .spawn()
            .map_err(|e| McpError::Spawn(format!("{program}: {e}")))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| McpError::Spawn("no stdin pipe".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| McpError::Spawn("no stdout pipe".into()))?;
        let stderr = child.stderr.take();
        let stderr_buf = Arc::new(Mutex::new(String::new()));
        if let Some(mut err_pipe) = stderr {
            let buf_ref = Arc::clone(&stderr_buf);
            std::thread::spawn(move || {
                let mut chunk = [0u8; 512];
                loop {
                    match err_pipe.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let piece = String::from_utf8_lossy(&chunk[..n]);
                            if let Ok(mut guard) = buf_ref.lock() {
                                guard.push_str(&piece);
                                if guard.len() > MAX_STDERR_BYTES {
                                    let mut cut = guard.len() - MAX_STDERR_BYTES;
                                    while !guard.is_char_boundary(cut) {
                                        cut += 1;
                                    }
                                    guard.drain(..cut);
                                }
                            }
                        }
                    }
                }
            });
        }
        // Reader thread: owns stdout, forwards JSON-RPC messages (supporting BOTH
        // standard NDJSON lines AND LSP-style `Content-Length: N\r\n\r\n{...}` framing).
        // Exits on EOF (child killed/exited — including via Drop) or when receiver drops.
        let (tx, rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Some(len_str) = trimmed
                            .strip_prefix("Content-Length:")
                            .or_else(|| trimmed.strip_prefix("content-length:"))
                        {
                            if let Ok(content_len) = len_str.trim().parse::<usize>() {
                                // Drain remaining headers until blank line
                                loop {
                                    let mut hdr = String::new();
                                    match reader.read_line(&mut hdr) {
                                        Ok(0) | Err(_) => return,
                                        Ok(_) if hdr.trim().is_empty() => break,
                                        Ok(_) => continue,
                                    }
                                }
                                if content_len > 0 && content_len <= 16 * 1024 * 1024 {
                                    let mut body = vec![0u8; content_len];
                                    if reader.read_exact(&mut body).is_err() {
                                        break;
                                    }
                                    let msg = String::from_utf8_lossy(&body).into_owned();
                                    if tx.send(msg).is_err() {
                                        break;
                                    }
                                }
                                continue;
                            }
                        }
                        if tx.send(line.clone()).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        let mut client = Self {
            child: Arc::new(Mutex::new(child)),
            stdin,
            lines: rx,
            stderr_buf,
            next_id: AtomicU64::new(1),
            call_timeout,
        };
        client.initialize()?;
        Ok(client)
    }

    fn stderr_suffix(&self) -> String {
        let tail = self
            .stderr_buf
            .lock()
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        if tail.is_empty() {
            String::new()
        } else {
            let compact: String = tail.chars().take(400).collect();
            format!(" (stderr: {compact})")
        }
    }

    fn roundtrip(
        &mut self,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, McpError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        let line = serde_json::to_string(&req)
            .map_err(|e| McpError::Protocol(format!("serialize: {e}")))?;
        writeln!(self.stdin, "{line}")
            .and_then(|_| self.stdin.flush())
            .map_err(|e| McpError::Io(format!("stdin write: {e}{}", self.stderr_suffix())))?;
        // Bounded wait: one deadline for the whole roundtrip, spent across
        // skipped notifications. Server notifications (no/mismatched id)
        // are skipped, never misattributed — but they cannot extend the
        // deadline (a flooding server still times out).
        let deadline = Instant::now() + self.call_timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let line = match self.lines.recv_timeout(remaining) {
                Ok(l) => l,
                Err(mpsc::RecvTimeoutError::Timeout) => return Err(McpError::Timeout),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(McpError::Protocol(format!(
                        "server closed stdout{}",
                        self.stderr_suffix()
                    )))
                }
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            // Real-world MCP servers (e.g. `npx -y mcp-obsidian`, Node/Python CLIs)
            // occasionally emit startup logs or warnings to stdout before JSON-RPC.
            // Ignore non-JSON lines (recording them into stderr_buf for diagnostics)
            // instead of aborting the roundtrip immediately.
            if !trimmed.starts_with('{') {
                if let Ok(mut guard) = self.stderr_buf.lock() {
                    if !guard.is_empty() {
                        guard.push('\n');
                    }
                    guard.push_str(trimmed);
                    if guard.len() > MAX_STDERR_BYTES {
                        let mut cut = guard.len() - MAX_STDERR_BYTES;
                        while !guard.is_char_boundary(cut) {
                            cut += 1;
                        }
                        guard.drain(..cut);
                    }
                }
                continue;
            }
            let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
                continue;
            };
            // Answer server-initiated JSON-RPC requests (`ping`, `roots/list`) so
            // strict MCP servers don't stall waiting for a client reply.
            if let (Some(req_id), Some(req_method)) = (val.get("id"), val.get("method").and_then(|m| m.as_str())) {
                if val.get("result").is_none() && val.get("error").is_none() {
                    let reply_result = if req_method == "roots/list" {
                        serde_json::json!({ "roots": [] })
                    } else {
                        serde_json::json!({})
                    };
                    let reply = serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": reply_result,
                    });
                    if let Ok(s) = serde_json::to_string(&reply) {
                        let _ = writeln!(self.stdin, "{s}").and_then(|_| self.stdin.flush());
                    }
                    continue;
                }
            }
            if val.get("id").and_then(|v| v.as_u64()) != Some(id) {
                continue; // notification or another in-flight call; not ours
            }
            if let Some(err) = val.get("error") {
                return Err(McpError::Protocol(format!("server error: {err}")));
            }
            return val
                .get("result")
                .cloned()
                .ok_or_else(|| McpError::Protocol("missing result".into()));
        }
    }

    fn initialize(&mut self) -> Result<(), McpError> {
        self.roundtrip(
            "initialize",
            serde_json::json!({
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "tempo-live", "version": env!("CARGO_PKG_VERSION")},
            }),
        )?;
        // Post-init notification per spec; fire-and-forget (no id, no reply).
        let _ = writeln!(self.stdin, "{{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}}");
        let _ = self.stdin.flush();
        Ok(())
    }

    pub fn list_tools(&mut self) -> Result<Vec<McpTool>, McpError> {
        let result = self.roundtrip("tools/list", serde_json::json!({}))?;
        let tools = result
            .get("tools")
            .and_then(|t| t.as_array())
            .ok_or_else(|| McpError::Protocol("tools/list: missing tools[]".into()))?;
        tools
            .iter()
            .map(|t| {
                Ok(McpTool {
                    name: t
                        .get("name")
                        .and_then(|n| n.as_str())
                        .ok_or_else(|| McpError::Protocol("tool without name".into()))?
                        .to_string(),
                    description: t
                        .get("description")
                        .and_then(|d| d.as_str())
                        .unwrap_or("")
                        .to_string(),
                    input_schema: t
                        .get("inputSchema")
                        .cloned()
                        .unwrap_or(serde_json::json!({"type": "object"})),
                    annotations: t
                        .get("annotations")
                        .cloned()
                        .and_then(|a| serde_json::from_value::<McpToolAnnotations>(a).ok())
                        .unwrap_or_default(),
                })
            })
            .collect()
    }

    pub fn call_tool(
        &mut self,
        name: &str,
        arguments: serde_json::Value,
    ) -> Result<serde_json::Value, McpError> {
        let result = self.roundtrip(
            "tools/call",
            serde_json::json!({"name": name, "arguments": arguments}),
        )?;
        if result.get("isError").and_then(|v| v.as_bool()) == Some(true) {
            return Err(McpError::Protocol(format!("tool error: {result}")));
        }
        Ok(result
            .get("content")
            .cloned()
            .unwrap_or(serde_json::Value::Null))
    }

    /// Queries `resources/list` for context scopes exposed by the MCP server.
    pub fn list_resources(&mut self) -> Result<Vec<McpResource>, McpError> {
        let result = self.roundtrip("resources/list", serde_json::json!({}))?;
        let Some(arr) = result.get("resources").and_then(|r| r.as_array()) else {
            return Ok(Vec::new());
        };
        let mut out = Vec::with_capacity(arr.len());
        for item in arr {
            let Some(uri) = item.get("uri").and_then(|v| v.as_str()) else {
                continue;
            };
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(uri)
                .to_string();
            let description = item
                .get("description")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let mime_type = item
                .get("mimeType")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            out.push(McpResource {
                uri: uri.to_string(),
                name,
                description,
                mime_type,
            });
        }
        Ok(out)
    }

    /// Reads one MCP resource by URI via `resources/read`.
    pub fn read_resource(&mut self, uri: &str) -> Result<serde_json::Value, McpError> {
        let result = self.roundtrip("resources/read", serde_json::json!({ "uri": uri }))?;
        Ok(result
            .get("contents")
            .cloned()
            .unwrap_or(result))
    }

    /// Shared handle to the child process, for supervisor-side termination
    /// of a checked-out client whose blocking read is parked.
    pub fn child_handle(&self) -> Arc<Mutex<Child>> {
        Arc::clone(&self.child)
    }

    pub fn is_alive(&self) -> bool {
        matches!(self.child.lock().unwrap().try_wait(), Ok(None))
    }

    /// Terminates the child. Safe to call from another thread while a
    /// `roundtrip` read is parked: the read observes EOF and errors out.
    pub fn terminate(&self) {
        let mut child = self.child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }

    pub fn close(&mut self) {
        self.terminate();
    }
}

impl Drop for McpClient {
    fn drop(&mut self) {
        self.close();
    }
}

/// Server entry: how to spawn one MCP sidecar. Serde so the whole fleet
/// rides inside `LiveSettings` (Slice D edits it via `live_settings_set`).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSpec {
    pub name: String,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub env: HashMap<String, String>,
    /// Optional explicit allow-list of tool names on this server considered
    /// read-only (supplements MCP `annotations.readOnlyHint == true`).
    #[serde(default, alias = "read_only_tools", skip_serializing_if = "Vec::is_empty")]
    pub read_only_tools: Vec<String>,
}

impl McpServerSpec {
    pub fn simple(name: impl Into<String>, program: impl Into<String>, args: Vec<String>) -> Self {
        Self {
            name: name.into(),
            program: program.into(),
            args,
            cwd: None,
            env: HashMap::new(),
            read_only_tools: Vec::new(),
        }
    }
}

pub struct McpSupervisor {
    specs: HashMap<String, McpServerSpec>,
    clients: HashMap<String, McpClient>,
    /// Child-process handles of clients currently checked out to a blocking
    /// thread, keyed by CALLER-SUPPLIED call key (tool call id for calls,
    /// discovery key for `tools/list`; legacy `checkout()` uses the server
    /// name). Keying by call id isolates concurrent calls to the same
    /// server: cancelling one kills only its own child, never a sibling's.
    checked_out: HashMap<String, Arc<Mutex<Child>>>,
    /// Discovered read-only flags keyed by wire tool name (`mcp__server__tool`).
    discovered_read_only: HashMap<String, bool>,
    call_timeout: Duration,
}

impl McpSupervisor {
    pub fn new(call_timeout: Duration) -> Self {
        Self {
            specs: HashMap::new(),
            clients: HashMap::new(),
            checked_out: HashMap::new(),
            discovered_read_only: HashMap::new(),
            call_timeout,
        }
    }

    /// Records read-only classification from `tools/list` annotations for one server.
    pub fn record_discovered_tools(&mut self, server: &str, tools: &[McpTool]) {
        let prefix = format!("mcp__{server}__");
        self.discovered_read_only.retain(|k, _| !k.starts_with(&prefix));
        for tool in tools {
            self.discovered_read_only
                .insert(format!("{prefix}{}", tool.name), tool.is_read_only());
        }
    }

    /// Fail-closed read-only check for an MCP tool call: returns `true` only if
    /// the tool is explicitly listed in `spec.read_only_tools` OR was discovered
    /// with `annotations.readOnlyHint == true` (and not `destructiveHint == true`).
    pub fn is_tool_read_only(&self, server: &str, tool: &str) -> bool {
        if let Some(spec) = self.specs.get(server) {
            if spec.read_only_tools.iter().any(|t| t == tool) {
                return true;
            }
        }
        let key = format!("mcp__{server}__{tool}");
        self.discovered_read_only.get(&key).copied().unwrap_or(false)
    }

    /// Configured server names (explicit user config only), sorted for a
    /// deterministic discovery order.
    pub fn server_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.specs.keys().cloned().collect();
        names.sort();
        names
    }

    /// Kills the process checked out under `key` (a call id or discovery
    /// key), waking its reader thread via stdout EOF. Returns `false`
    /// when nothing is checked out under that key — then there is
    /// nothing to stop. Only THAT call's child dies; sibling calls to
    /// the same server keep their own processes.
    pub fn kill_checked_out(&mut self, key: &str) -> bool {
        match self.checked_out.remove(key) {
            Some(handle) => {
                let mut child = handle.lock().unwrap();
                let _ = child.kill();
                let _ = child.wait();
                true
            }
            None => false,
        }
    }

    /// Kills every checked-out child (session stop/interruption cleanup).
    /// Brief by construction: no blocking stdio roundtrip holds this
    /// supervisor's lock in the keyed call/discovery paths, so draining
    /// the registry cannot deadlock against a parked reader.
    pub fn kill_all_checked_out(&mut self) -> usize {
        let handles: Vec<Arc<Mutex<Child>>> = self.checked_out.drain().map(|(_, h)| h).collect();
        let n = handles.len();
        for h in handles {
            let mut child = h.lock().unwrap();
            let _ = child.kill();
            let _ = child.wait();
        }
        n
    }

    /// Clone of a server spec (brief lock in callers). `None` = not
    /// configured by the user.
    pub fn spec_clone(&self, server: &str) -> Option<McpServerSpec> {
        self.specs.get(server).cloned()
    }

    /// Removes the pooled client for `server` if one is alive (brief
    /// lock). Dead pooled clients are dropped (killed), never handed out.
    pub fn take_pooled(&mut self, server: &str) -> Option<McpClient> {
        let client = self.clients.remove(server)?;
        if client.is_alive() {
            Some(client)
        } else {
            drop(client);
            None
        }
    }

    /// Returns a client to the pool if the server is still configured
    /// and the slot is free (brief lock). Otherwise the client drops
    /// (its child is killed / respawns on next use).
    pub fn return_pooled(&mut self, server: &str, client: McpClient) {
        if self.specs.contains_key(server) && !self.clients.contains_key(server) {
            self.clients.insert(server.to_string(), client);
        }
    }

    /// Registers a checked-out child's handle under a call key (brief lock).
    pub fn register_checkout(&mut self, key: &str, handle: Arc<Mutex<Child>>) {
        self.checked_out.insert(key.to_string(), handle);
    }

    /// Removes a checked-out registration (brief lock).
    pub fn unregister_checkout(&mut self, key: &str) {
        self.checked_out.remove(key);
    }

    /// Current per-call timeout, so the dispatcher can bound the
    /// `spawn_blocking` wrapper without duplicating the constant.
    pub fn call_timeout(&self) -> Duration {
        self.call_timeout
    }

    /// Registers a server spec. The process spawns lazily on first use so a
    /// missing binary never breaks session start — only that server's calls.
    pub fn add_server(&mut self, spec: McpServerSpec) {
        self.specs.insert(spec.name.clone(), spec);
    }

    /// Hot-registers or replaces a single server without touching sibling
    /// servers (used by `tempo_mcp_register` during an active Live session).
    pub fn upsert_server(&mut self, spec: McpServerSpec) {
        let name = spec.name.clone();
        self.clients.remove(&name);
        let prefix = format!("mcp__{name}__");
        self.discovered_read_only.retain(|k, _| !k.starts_with(&prefix));
        self.specs.insert(name, spec);
    }

    /// Hot-removes a single server without touching sibling servers (used by
    /// `tempo_mcp_remove`). Drops any pooled client and clears read-only cache.
    pub fn remove_server(&mut self, name: &str) -> bool {
        self.clients.remove(name);
        let prefix = format!("mcp__{name}__");
        self.discovered_read_only.retain(|k, _| !k.starts_with(&prefix));
        self.specs.remove(name).is_some()
    }

    /// Reconciles the fleet with settings: adds new specs, drops removed
    /// ones (killing their processes), restarts changed ones. Called on
    /// `live_settings_set` while no session runs, and on `start()` before
    /// the loop spawns — never mid-turn, so no call loses its client.
    pub fn sync_servers(&mut self, specs: &[McpServerSpec]) {
        let mut wanted: HashMap<String, &McpServerSpec> = HashMap::new();
        for spec in specs {
            wanted.insert(spec.name.clone(), spec);
        }
        // Drop removed servers (clients die with them via Drop).
        self.clients.retain(|name, _| wanted.contains_key(name));
        self.specs.retain(|name, _| wanted.contains_key(name));
        self.discovered_read_only.retain(|wire, _| {
            wire.strip_prefix("mcp__")
                .and_then(|rest| rest.split_once("__"))
                .is_some_and(|(srv, _)| wanted.contains_key(srv))
        });
        // Add new or restart changed specs.
        for spec in specs {
            let changed = match self.specs.get(&spec.name) {
                None => true,
                Some(cur) => {
                    cur.program != spec.program
                        || cur.args != spec.args
                        || cur.cwd != spec.cwd
                        || cur.env != spec.env
                        || cur.read_only_tools != spec.read_only_tools
                }
            };
            if changed {
                self.clients.remove(&spec.name);
                let prefix = format!("mcp__{}__", spec.name);
                self.discovered_read_only.retain(|k, _| !k.starts_with(&prefix));
                self.specs.insert(spec.name.clone(), spec.clone());
            }
        }
    }

    fn spawn_client(&mut self, name: &str) -> Result<(), McpError> {
        let spec = self
            .specs
            .get(name)
            .ok_or_else(|| McpError::Protocol(format!("unknown server: {name}")))?
            .clone();
        let client = McpClient::spawn_spec(&spec, self.call_timeout)?;
        self.clients.insert(name.to_string(), client);
        Ok(())
    }

    fn ensure_client(&mut self, name: &str) -> Result<&mut McpClient, McpError> {
        if !self.clients.contains_key(name) {
            self.spawn_client(name)?;
        }
        // Re-check liveness: a dead child respawns transparently on next call.
        let alive = self.clients.get(name).is_some_and(|c| c.is_alive());
        if !alive {
            self.clients.remove(name);
            self.spawn_client(name)?;
        }
        self.clients
            .get_mut(name)
            .ok_or_else(|| McpError::Protocol(format!("unknown server: {name}")))
    }

    /// `true` when the server answers `tools/list`. Spawns on demand.
    pub fn health(&mut self, name: &str) -> bool {
        self.ensure_client(name)
            .and_then(|c| c.list_tools())
            .is_ok()
    }

    /// Force-restarts a server process (drops the client; next use respawns).
    pub fn restart(&mut self, name: &str) {
        self.clients.remove(name);
    }

    /// Checks out an owned client for off-thread use. The dispatcher moves
    /// this into `spawn_blocking` so the blocking stdio read never parks the
    /// voice loop; the client returns via [`Self::retire`].
    pub fn checkout(&mut self, server: &str) -> Result<McpClient, McpError> {
        self.ensure_client(server)?;
        let client = self.clients.remove(server).ok_or_else(|| {
            McpError::Protocol(format!("unknown server: {server}"))
        })?;
        self.checked_out.insert(server.to_string(), client.child_handle());
        Ok(client)
    }

    /// Lists one server's tools via checkout/list/retire. On error the
    /// client is dropped (killed), never retired: a desynced stream must
    /// respawn on next use, same rule as a failed call.
    pub fn discover_tools(&mut self, server: &str) -> Result<Vec<McpTool>, McpError> {
        let mut client = self.checkout(server)?;
        match client.list_tools() {
            Ok(tools) => {
                self.retire(server, client);
                Ok(tools)
            }
            Err(e) => Err(e),
        }
    }

    /// Returns a checked-out client — but only if it still belongs to a
    /// known server and no fresher client took its slot meanwhile (a
    /// concurrent `ensure_client` respawn wins; the stale one just drops).
    pub fn retire(&mut self, server: &str, client: McpClient) {
        // Drop our checked-out handle registration (only if it is still
        // this client's child — a fresher checkout may have replaced it).
        let ours = self
            .checked_out
            .get(server)
            .is_some_and(|h| Arc::ptr_eq(h, &client.child_handle()));
        if ours {
            self.checked_out.remove(server);
        }
        if self.specs.contains_key(server) && !self.clients.contains_key(server) {
            self.clients.insert(server.to_string(), client);
        }
    }

    pub fn call_tool(
        &mut self,
        server: &str,
        tool: &str,
        arguments: serde_json::Value,
    ) -> Result<serde_json::Value, McpError> {
        let client = self.ensure_client(server)?;
        client.call_tool(tool, arguments)
    }

    pub fn list_tools(&mut self, server: &str) -> Result<Vec<McpTool>, McpError> {
        let client = self.ensure_client(server)?;
        client.list_tools()
    }
}

/// Acquires a client for one keyed operation WITHOUT holding the
/// supervisor lock across spawn/initialize: the lock is taken only to
/// read the spec and take a pooled client, released while the new
/// client's bounded initialize runs, then taken briefly to register the
/// kill handle. A silent/hanging server therefore blocks nobody else's
/// supervisor access beyond `call_timeout`, and timeout/cancel can kill
/// through the registry immediately.
fn acquire_client(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
) -> Result<(McpClient, bool), McpError> {
    let (spec, timeout, pooled) = {
        let mut sup = pool.lock().unwrap();
        let spec = sup
            .spec_clone(server)
            .ok_or_else(|| McpError::Protocol(format!("unknown server: {server}")))?;
        let timeout = sup.call_timeout();
        let pooled = sup.take_pooled(server);
        (spec, timeout, pooled)
    };
    let (client, was_pooled) = match pooled {
        Some(c) => (c, true),
        None => (McpClient::spawn_spec(&spec, timeout)?, false),
    };
    pool.lock().unwrap().register_checkout(key, client.child_handle());
    Ok((client, was_pooled))
}

fn spawn_fresh_client(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
) -> Result<McpClient, McpError> {
    let (spec, timeout) = {
        let sup = pool.lock().unwrap();
        let spec = sup
            .spec_clone(server)
            .ok_or_else(|| McpError::Protocol(format!("unknown server: {server}")))?;
        (spec, sup.call_timeout())
    };
    let client = McpClient::spawn_spec(&spec, timeout)?;
    pool.lock().unwrap().register_checkout(key, client.child_handle());
    Ok(client)
}

fn release_client(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
    client: Option<McpClient>,
) {
    let mut sup = pool.lock().unwrap();
    sup.unregister_checkout(key);
    if let Some(c) = client {
        sup.return_pooled(server, c);
    }
}

/// Keyed `tools/list`: bounded by the client's own roundtrip deadline.
pub fn discover_with_key(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
) -> Result<Vec<McpTool>, McpError> {
    let (mut client, was_pooled) = acquire_client(pool, key, server)?;
    match client.list_tools() {
        Ok(tools) => {
            release_client(pool, key, server, Some(client));
            Ok(tools)
        }
        Err(e) => {
            drop(client);
            release_client(pool, key, server, None);
            if was_pooled {
                let mut fresh = spawn_fresh_client(pool, key, server)?;
                match fresh.list_tools() {
                    Ok(tools) => {
                        release_client(pool, key, server, Some(fresh));
                        return Ok(tools);
                    }
                    Err(e2) => {
                        drop(fresh);
                        release_client(pool, key, server, None);
                        return Err(e2);
                    }
                }
            }
            Err(e)
        }
    }
}

/// Keyed `tools/call`: bounded by the client's own roundtrip deadline.
/// If a pooled client died or desynced between discovery and execution (common
/// with stdio servers like Obsidian MCP), transparently respawns once and retries.
pub fn call_with_key(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
    tool: &str,
    arguments: serde_json::Value,
) -> Result<serde_json::Value, McpError> {
    let (mut client, was_pooled) = acquire_client(pool, key, server)?;
    match client.call_tool(tool, arguments.clone()) {
        Ok(content) => {
            release_client(pool, key, server, Some(client));
            Ok(content)
        }
        Err(e) => {
            drop(client);
            release_client(pool, key, server, None);
            // Retry once on a fresh server instance if the failure came from a
            // previously pooled process (e.g. closed pipe / transient hang).
            if was_pooled && !matches!(&e, McpError::Protocol(msg) if msg.starts_with("tool error:") || msg.starts_with("server error:")) {
                let mut fresh = spawn_fresh_client(pool, key, server)?;
                match fresh.call_tool(tool, arguments) {
                    Ok(content) => {
                        release_client(pool, key, server, Some(fresh));
                        return Ok(content);
                    }
                    Err(e2) => {
                        drop(fresh);
                        release_client(pool, key, server, None);
                        return Err(e2);
                    }
                }
            }
            Err(e)
        }
    }
}

/// Keyed `resources/list` for an MCP server.
pub fn list_resources_with_key(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
) -> Result<Vec<McpResource>, McpError> {
    let (mut client, was_pooled) = acquire_client(pool, key, server)?;
    match client.list_resources() {
        Ok(resources) => {
            release_client(pool, key, server, Some(client));
            Ok(resources)
        }
        Err(e) => {
            drop(client);
            release_client(pool, key, server, None);
            if was_pooled {
                let mut fresh = spawn_fresh_client(pool, key, server)?;
                match fresh.list_resources() {
                    Ok(resources) => {
                        release_client(pool, key, server, Some(fresh));
                        return Ok(resources);
                    }
                    Err(e2) => {
                        drop(fresh);
                        release_client(pool, key, server, None);
                        return Err(e2);
                    }
                }
            }
            Err(e)
        }
    }
}

/// Keyed `resources/read` for an MCP server resource URI.
pub fn read_resource_with_key(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
    uri: &str,
) -> Result<serde_json::Value, McpError> {
    let (mut client, was_pooled) = acquire_client(pool, key, server)?;
    match client.read_resource(uri) {
        Ok(contents) => {
            release_client(pool, key, server, Some(client));
            Ok(contents)
        }
        Err(e) => {
            drop(client);
            release_client(pool, key, server, None);
            if was_pooled {
                let mut fresh = spawn_fresh_client(pool, key, server)?;
                match fresh.read_resource(uri) {
                    Ok(contents) => {
                        release_client(pool, key, server, Some(fresh));
                        return Ok(contents);
                    }
                    Err(e2) => {
                        drop(fresh);
                        release_client(pool, key, server, None);
                        return Err(e2);
                    }
                }
            }
            Err(e)
        }
    }
}

/// Resolves a local JSON Pointer `#/...` against `root` (e.g. `#/$defs/Foo`).
fn resolve_json_pointer<'a>(root: &'a serde_json::Value, pointer: &str) -> Option<&'a serde_json::Value> {
    let rest = pointer.strip_prefix("#/")?;
    let mut cur = root;
    for raw_seg in rest.split('/') {
        let seg = raw_seg.replace("~1", "/").replace("~0", "~");
        cur = cur.get(&seg)?;
    }
    Some(cur)
}

/// Sanitizes an arbitrary JSON Schema (Draft-07/2020-12 from real MCP servers
/// like `server-filesystem` or `mcp-server-git`) into the strict subset Gemini
/// Live API accepts in `functionDeclarations`.
///
/// Drops unsupported keywords (`$schema`, `additionalProperties`, `default`,
/// `title`, `$defs`, `minimum`, `maximum`, `pattern`, `format`, …) that
/// otherwise trigger WebSocket close `1007 Invalid JSON payload`, resolves
/// local `$ref`, flattens `anyOf`/`oneOf` and union `type: ["string", "null"]`,
/// and ensures `OBJECT` has `properties` and `ARRAY` has `items`.
fn sanitize_gemini_schema(
    root: &serde_json::Value,
    node: &serde_json::Value,
    depth: usize,
) -> serde_json::Value {
    if depth > 8 {
        return serde_json::json!({ "type": "STRING" });
    }
    let Some(map) = node.as_object() else {
        return serde_json::json!({ "type": "STRING" });
    };

    // 1. Resolve local `$ref` first, preserving outer description if present.
    if let Some(ref_str) = map.get("$ref").and_then(|v| v.as_str()) {
        if let Some(target) = resolve_json_pointer(root, ref_str) {
            let mut resolved = sanitize_gemini_schema(root, target, depth + 1);
            if let Some(desc) = map.get("description").and_then(|v| v.as_str()) {
                if let Some(obj) = resolved.as_object_mut() {
                    obj.entry("description".to_string())
                        .or_insert_with(|| serde_json::Value::String(desc.chars().take(500).collect()));
                }
            }
            return resolved;
        }
    }

    // 2. Flatten `anyOf` / `oneOf` into first non-null branch + `nullable: true`.
    for combinator in ["anyOf", "oneOf"] {
        if let Some(variants) = map.get(combinator).and_then(|v| v.as_array()) {
            let mut has_null = false;
            let mut chosen: Option<&serde_json::Value> = None;
            for item in variants {
                let is_null = item.get("type").and_then(|t| t.as_str()) == Some("null");
                if is_null {
                    has_null = true;
                } else if chosen.is_none() {
                    chosen = Some(item);
                }
            }
            let mut base = match chosen {
                Some(v) => sanitize_gemini_schema(root, v, depth + 1),
                None => serde_json::json!({ "type": "STRING" }),
            };
            if let Some(obj) = base.as_object_mut() {
                if has_null {
                    obj.insert("nullable".into(), serde_json::Value::Bool(true));
                }
                if let Some(desc) = map.get("description").and_then(|v| v.as_str()) {
                    obj.entry("description".to_string())
                        .or_insert_with(|| serde_json::Value::String(desc.chars().take(500).collect()));
                }
            }
            return base;
        }
    }

    let mut out = serde_json::Map::new();
    let mut nullable = map.get("nullable").and_then(|v| v.as_bool()).unwrap_or(false);

    // 3. Normalize `type` (string or union array like ["string", "null"]).
    let mut normalized_type: Option<String> = None;
    if let Some(t) = map.get("type") {
        if let Some(s) = t.as_str() {
            let upper = s.to_ascii_uppercase();
            if upper == "NULL" {
                nullable = true;
            } else {
                normalized_type = Some(upper);
            }
        } else if let Some(arr) = t.as_array() {
            for entry in arr {
                if let Some(s) = entry.as_str() {
                    let upper = s.to_ascii_uppercase();
                    if upper == "NULL" {
                        nullable = true;
                    } else if normalized_type.is_none() {
                        normalized_type = Some(upper);
                    }
                }
            }
        }
    }

    // 4. Copy allow-listed fields only.
    if let Some(desc) = map.get("description").and_then(|v| v.as_str()) {
        if !desc.trim().is_empty() {
            out.insert(
                "description".into(),
                serde_json::Value::String(desc.chars().take(500).collect()),
            );
        }
    }

    if let Some(enum_arr) = map.get("enum").and_then(|v| v.as_array()) {
        let strings: Vec<serde_json::Value> = enum_arr
            .iter()
            .filter_map(|v| v.as_str().map(|s| serde_json::Value::String(s.to_string())))
            .collect();
        if !strings.is_empty() {
            out.insert("enum".into(), serde_json::Value::Array(strings));
            if normalized_type.is_none() {
                normalized_type = Some("STRING".into());
            }
        }
    } else if let Some(c) = map.get("const").and_then(|v| v.as_str()) {
        out.insert("enum".into(), serde_json::json!([c]));
        if normalized_type.is_none() {
            normalized_type = Some("STRING".into());
        }
    }

    let mut sanitized_props: Option<serde_json::Map<String, serde_json::Value>> = None;
    if let Some(props) = map.get("properties").and_then(|v| v.as_object()) {
        let mut p_out = serde_json::Map::with_capacity(props.len());
        for (k, v) in props {
            p_out.insert(k.clone(), sanitize_gemini_schema(root, v, depth + 1));
        }
        sanitized_props = Some(p_out);
    }

    if let Some(items) = map.get("items") {
        let item_schema = if let Some(arr) = items.as_array() {
            arr.first()
                .map(|first| sanitize_gemini_schema(root, first, depth + 1))
                .unwrap_or_else(|| serde_json::json!({ "type": "STRING" }))
        } else {
            sanitize_gemini_schema(root, items, depth + 1)
        };
        out.insert("items".into(), item_schema);
    }

    let final_type = normalized_type.unwrap_or_else(|| {
        if sanitized_props.is_some() {
            "OBJECT".into()
        } else if out.contains_key("items") {
            "ARRAY".into()
        } else {
            "STRING".into()
        }
    });
    // Gemini only accepts STRING, NUMBER, INTEGER, BOOLEAN, ARRAY, OBJECT.
    let final_type = match final_type.as_str() {
        "STRING" | "NUMBER" | "INTEGER" | "BOOLEAN" | "ARRAY" | "OBJECT" => final_type,
        _ => "STRING".into(),
    };
    out.insert("type".into(), serde_json::Value::String(final_type.clone()));

    if nullable {
        out.insert("nullable".into(), serde_json::Value::Bool(true));
    }

    if final_type == "OBJECT" {
        let props_map = sanitized_props.unwrap_or_default();
        if let Some(req) = map.get("required").and_then(|v| v.as_array()) {
            let valid_req: Vec<serde_json::Value> = req
                .iter()
                .filter_map(|v| v.as_str())
                .filter(|k| props_map.contains_key(*k))
                .map(|k| serde_json::Value::String(k.to_string()))
                .collect();
            if !valid_req.is_empty() {
                out.insert("required".into(), serde_json::Value::Array(valid_req));
            }
        }
        out.insert("properties".into(), serde_json::Value::Object(props_map));
    } else if final_type == "ARRAY" && !out.contains_key("items") {
        out.insert("items".into(), serde_json::json!({ "type": "STRING" }));
    }

    serde_json::Value::Object(out)
}

/// Converts an MCP tool JSON Schema into a Gemini-compatible schema object.
fn gemini_schema(v: &serde_json::Value) -> serde_json::Value {
    sanitize_gemini_schema(v, v, 0)
}

/// Bounds an MCP `tools/call` content payload to `max_chars` characters so huge
/// files or git diffs cannot blow up Gemini Live's real-time audio WebSocket.
/// Returns `(bounded_content, was_truncated, total_chars)`.
pub fn bound_mcp_content(
    content: serde_json::Value,
    max_chars: usize,
) -> (serde_json::Value, bool, usize) {
    match content {
        serde_json::Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            let mut used = 0usize;
            let mut total = 0usize;
            let mut truncated = false;
            for item in items {
                if let Some(obj) = item.as_object() {
                    if let Some(text) = obj.get("text").and_then(|v| v.as_str()) {
                        let chars = text.chars().count();
                        total = total.saturating_add(chars);
                        if used >= max_chars {
                            truncated = true;
                            continue;
                        }
                        let remaining = max_chars - used;
                        if chars > remaining {
                            let mut cloned = obj.clone();
                            let sliced: String = text.chars().take(remaining).collect();
                            cloned.insert(
                                "text".into(),
                                serde_json::Value::String(format!("{sliced}…")),
                            );
                            out.push(serde_json::Value::Object(cloned));
                            used = max_chars;
                            truncated = true;
                        } else {
                            used += chars;
                            out.push(serde_json::Value::Object(obj.clone()));
                        }
                        continue;
                    }
                }
                let serialized = item.to_string();
                let chars = serialized.chars().count();
                total = total.saturating_add(chars);
                if used + chars <= max_chars {
                    used += chars;
                    out.push(item);
                } else {
                    truncated = true;
                }
            }
            (serde_json::Value::Array(out), truncated, total)
        }
        serde_json::Value::String(s) => {
            let total = s.chars().count();
            if total > max_chars {
                let sliced: String = s.chars().take(max_chars).collect();
                (serde_json::Value::String(format!("{sliced}…")), true, total)
            } else {
                (serde_json::Value::String(s), false, total)
            }
        }
        other => {
            let s = other.to_string();
            let total = s.chars().count();
            if total > max_chars {
                let sliced: String = s.chars().take(max_chars).collect();
                (
                    serde_json::json!([{ "type": "text", "text": format!("{sliced}…") }]),
                    true,
                    total,
                )
            } else {
                (other, false, total)
            }
        }
    }
}

/// Gemini function declaration for one discovered MCP tool:
/// `mcp__<server>__<tool>`, server description bounded, schema sanitized.
pub fn mcp_tool_declaration(server: &str, tool: &McpTool) -> serde_json::Value {
    let description: String = if tool.description.trim().is_empty() {
        format!("Инструмент MCP-сервера {server}: {}", tool.name)
    } else {
        tool.description.chars().take(500).collect()
    };
    let mut parameters = gemini_schema(&tool.input_schema);
    if parameters.get("type").and_then(|v| v.as_str()) != Some("OBJECT") {
        parameters = serde_json::json!({ "type": "OBJECT", "properties": {} });
    }
    if parameters.get("properties").is_none() {
        if let Some(obj) = parameters.as_object_mut() {
            obj.insert(
                "properties".into(),
                serde_json::Value::Object(serde_json::Map::new()),
            );
        }
    }
    serde_json::json!({
        "name": format!("mcp__{server}__{}", tool.name),
        "description": description,
        "parameters": parameters,
    })
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        let inner = &t[1..t.len() - 1];
        if t.starts_with('"') {
            return inner.replace("\\\"", "\"").replace("\\\\", "\\");
        }
        return inner.replace("''", "'");
    }
    t.to_string()
}

/// Parses standard JSON (`mcpServers` / `servers` / array) or YAML (`mcp_servers:`)
/// MCP configuration files into Tempo `McpServerSpec` entries.
/// Supports Claude Desktop, Cursor, VS Code, Windsurf, and generic `mcp.json` / `.yaml` files.
pub fn parse_mcp_servers_config(raw: &str) -> Result<Vec<McpServerSpec>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty_mcp_config".into());
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: serde_json::Value =
            serde_json::from_str(trimmed).map_err(|e| format!("invalid_mcp_json: {e}"))?;
        let mut specs = Vec::new();
        let mut push_entry = |name: &str, obj: &serde_json::Map<String, serde_json::Value>| {
            if obj.get("enabled").and_then(|v| v.as_bool()) == Some(false)
                || obj.get("disabled").and_then(|v| v.as_bool()) == Some(true)
            {
                return;
            }
            let clean_name = name.trim();
            let program = obj
                .get("command")
                .or_else(|| obj.get("program"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("");
            if clean_name.is_empty() || clean_name.contains("__") || program.is_empty() {
                return;
            }
            let args: Vec<String> = obj
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|a| a.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let cwd = obj
                .get("cwd")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let mut env = HashMap::new();
            if let Some(env_map) = obj.get("env").and_then(|v| v.as_object()) {
                for (k, v) in env_map {
                    if let Some(s) = v.as_str() {
                        env.insert(k.trim().to_string(), s.to_string());
                    }
                }
            }
            specs.push(McpServerSpec {
                name: clean_name.to_string(),
                program: program.to_string(),
                args,
                cwd,
                env,
                read_only_tools: Vec::new(),
            });
        };

        if let Some(arr) = val.as_array() {
            for item in arr {
                if let Some(obj) = item.as_object() {
                    if let Some(name) = obj.get("name").and_then(|v| v.as_str()) {
                        push_entry(name, obj);
                    }
                }
            }
        } else if let Some(root) = val.as_object() {
            let map = root
                .get("mcpServers")
                .or_else(|| root.get("mcp_servers"))
                .or_else(|| root.get("servers"))
                .and_then(|v| v.as_object())
                .unwrap_or(root);
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for k in keys {
                if let Some(obj) = map.get(k).and_then(|v| v.as_object()) {
                    push_entry(k, obj);
                }
            }
        }
        return Ok(specs);
    }

    Ok(parse_yaml_mcp_servers(raw))
}

/// Parses a YAML `mcp_servers:` block into Tempo `McpServerSpec` entries.
/// Skips entries with `enabled: false`, entries lacking `command`, and names containing `__`.
pub fn parse_yaml_mcp_servers(yaml_text: &str) -> Vec<McpServerSpec> {
    let mut specs = Vec::new();
    let mut in_mcp_block = false;
    let mut cur_name: Option<String> = None;
    let mut cur_program = String::new();
    let mut cur_args: Vec<String> = Vec::new();
    let mut cur_cwd: Option<String> = None;
    let mut cur_env: HashMap<String, String> = HashMap::new();
    let mut cur_enabled = true;
    let mut sub_section: Option<&str> = None; // "args" | "env"

    let flush = |specs: &mut Vec<McpServerSpec>,
                 name: &mut Option<String>,
                 program: &mut String,
                 args: &mut Vec<String>,
                 cwd: &mut Option<String>,
                 env: &mut HashMap<String, String>,
                 enabled: &mut bool| {
        if let Some(n) = name.take() {
            let clean_name = n.trim().to_string();
            let clean_prog = program.trim().to_string();
            if *enabled
                && !clean_name.is_empty()
                && !clean_name.contains("__")
                && !clean_prog.is_empty()
            {
                specs.push(McpServerSpec {
                    name: clean_name,
                    program: clean_prog,
                    args: std::mem::take(args),
                    cwd: cwd.take(),
                    env: std::mem::take(env),
                    read_only_tools: Vec::new(),
                });
            }
        }
        program.clear();
        args.clear();
        *cwd = None;
        env.clear();
        *enabled = true;
    };

    for raw_line in yaml_text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = raw_line.len() - raw_line.trim_start_matches(' ').len();

        if indent == 0 {
            if trimmed == "mcp_servers:" || trimmed.starts_with("mcp_servers:") {
                in_mcp_block = true;
                continue;
            }
            if in_mcp_block {
                flush(
                    &mut specs,
                    &mut cur_name,
                    &mut cur_program,
                    &mut cur_args,
                    &mut cur_cwd,
                    &mut cur_env,
                    &mut cur_enabled,
                );
                in_mcp_block = false;
            }
            continue;
        }
        if !in_mcp_block {
            continue;
        }

        // Indent 2: server name (`  obsidian:`)
        if indent == 2 && trimmed.ends_with(':') && !trimmed.starts_with('-') {
            flush(
                &mut specs,
                &mut cur_name,
                &mut cur_program,
                &mut cur_args,
                &mut cur_cwd,
                &mut cur_env,
                &mut cur_enabled,
            );
            cur_name = Some(unquote_yaml_scalar(trimmed.trim_end_matches(':')));
            sub_section = None;
            continue;
        }

        if cur_name.is_none() {
            continue;
        }

        // Indent 4: server properties (`    command:`, `    args:`, `    env:`, `    cwd:`, `    enabled:`)
        if indent == 4 && !trimmed.starts_with('-') {
            sub_section = None;
            if let Some((k, v)) = trimmed.split_once(':') {
                let key = k.trim();
                let val = v.trim();
                match key {
                    "command" | "program" => cur_program = unquote_yaml_scalar(val),
                    "cwd" => {
                        let s = unquote_yaml_scalar(val);
                        if !s.is_empty() {
                            cur_cwd = Some(s);
                        }
                    }
                    "enabled" => cur_enabled = !val.eq_ignore_ascii_case("false"),
                    "args" => {
                        if val.starts_with('[') && val.ends_with(']') {
                            for item in val[1..val.len() - 1].split(',') {
                                let s = unquote_yaml_scalar(item);
                                if !s.is_empty() {
                                    cur_args.push(s);
                                }
                            }
                        } else {
                            sub_section = Some("args");
                        }
                    }
                    "env" => {
                        sub_section = Some("env");
                    }
                    _ => {}
                }
            }
            continue;
        }

        // Indent >= 6: items under `args:` or `env:`
        if indent >= 6 {
            match sub_section {
                Some("args") => {
                    if let Some(rest) = trimmed.strip_prefix('-') {
                        let s = unquote_yaml_scalar(rest);
                        if !s.is_empty() {
                            cur_args.push(s);
                        }
                    }
                }
                Some("env") => {
                    if let Some((k, v)) = trimmed.split_once(':') {
                        let ek = unquote_yaml_scalar(k);
                        let ev = unquote_yaml_scalar(v);
                        if !ek.is_empty() {
                            cur_env.insert(ek, ev);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    flush(
        &mut specs,
        &mut cur_name,
        &mut cur_program,
        &mut cur_args,
        &mut cur_cwd,
        &mut cur_env,
        &mut cur_enabled,
    );
    specs
}

/// Reads a user-selected MCP configuration file (`.json`, `.yaml`, `.yml`)
/// and returns parsed MCP server specs.
pub fn load_mcp_servers_from_file(path: &str) -> Result<Vec<McpServerSpec>, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("missing_mcp_config_path".into());
    }
    let p = Path::new(trimmed);
    if !p.is_file() {
        return Err(format!("mcp_config_not_found: {}", p.display()));
    }
    let raw = std::fs::read_to_string(p)
        .map_err(|e| format!("read_mcp_config_failed: {e}"))?;
    parse_mcp_servers_config(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Stub MCP server: a tiny shell loop answering initialize/list/call.
    /// Uses `cmd /C` on Windows, `sh -c` elsewhere — no Python needed.
    fn stub_argv() -> (String, Vec<String>) {
        let script = r#"
import sys, json
for line in sys.stdin:
    line = line.strip()
    if not line: continue
    try: req = json.loads(line)
    except Exception: continue
    if 'id' not in req: continue
    m = req.get('method', '')
    rid = req['id']
    if m == 'initialize':
        res = {"protocolVersion": "2024-11-05", "capabilities": {}, "serverInfo": {"name": "stub"}}
    elif m == 'tools/list':
        res = {"tools": [{"name": "echo", "description": "echo back", "inputSchema": {"type": "object"}}]}
    elif m == 'tools/call':
        res = {"content": [{"type": "text", "text": "echo:" + json.dumps(req['params']['arguments'])}]}
    else:
        res = None
    if res is None:
        out = {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "nope"}}
    else:
        out = {"jsonrpc": "2.0", "id": rid, "result": res}
    sys.stdout.write(json.dumps(out) + "\n")
    sys.stdout.flush()
"#;
        if cfg!(windows) {
            (
                "python".to_string(),
                vec!["-c".to_string(), script.to_string()],
            )
        } else {
            (
                "python3".to_string(),
                vec!["-c".to_string(), script.to_string()],
            )
        }
    }
    /// Spawns the stub server, or `None` when python is missing (skip, don't fail).
    fn stub_client() -> Option<McpClient> {
        let (prog, args) = stub_argv();
        match McpClient::spawn(&prog, &args, Duration::from_secs(5)) {
            Ok(c) => Some(c),
            Err(McpError::Spawn(_)) => None,
            Err(e) => panic!("unexpected: {e}"),
        }
    }

    /// Supervisor with the stub server registered (still lazy: no process
    /// until first use).
    fn stub_supervisor() -> McpSupervisor {
        let (prog, args) = stub_argv();
        let mut sup = McpSupervisor::new(Duration::from_secs(5));
        sup.add_server(McpServerSpec::simple("stub", prog, args));
        sup
    }
    #[test]
    fn test_spawn_and_list_tools_over_stdio() {
        let Some(mut client) = stub_client() else {
            return;
        };
        let tools = client.list_tools().expect("list");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo");
    }

    #[test]
    fn test_call_tool_roundtrip() {
        let Some(mut client) = stub_client() else {
            return;
        };
        let out = client
            .call_tool("echo", serde_json::json!({"a": 1}))
            .expect("call");
        let text = out[0].get("text").and_then(|t| t.as_str()).unwrap();
        assert!(text.contains("\"a\": 1"), "got: {text}");
    }

    #[test]
    fn test_unknown_method_is_protocol_error() {
        let Some(mut client) = stub_client() else {
            return;
        };
        let err = client
            .roundtrip("nope/missing", serde_json::json!({}))
            .unwrap_err();
        assert!(matches!(err, McpError::Protocol(_)), "got: {err}");
    }

    #[test]
    fn test_missing_binary_is_spawn_error() {
        let err = McpClient::spawn(
            "tempo-definitely-no-such-binary-xyz",
            &[],
            Duration::from_secs(2),
        )
        .unwrap_err();
        assert!(matches!(err, McpError::Spawn(_)), "got: {err}");
    }

    #[test]
    fn test_supervisor_lazy_spawn_and_restart() {
        let mut sup = stub_supervisor();
        // No process until first use.
        assert!(!sup.clients.contains_key("stub"));
        if !sup.health("stub") {
            return; // no python on box: skip, don't fail
        }
        assert!(sup.clients.contains_key("stub"));
        sup.restart("stub");
        assert!(!sup.clients.contains_key("stub"));
        assert!(sup.health("stub"), "respawn after restart");
    }

    #[test]
    fn test_checkout_and_retire_roundtrip() {
        let mut sup = stub_supervisor();
        let mut client = match sup.checkout("stub") {
            Ok(c) => c,
            Err(McpError::Spawn(_)) => return, // no python: skip
            Err(e) => panic!("unexpected: {e}"),
        };
        // Checked out: slot empty, client still answers off-supervisor.
        assert!(!sup.clients.contains_key("stub"));
        let out = client
            .call_tool("echo", serde_json::json!({"a": 1}))
            .expect("call on checked-out client");
        assert!(out[0].get("text").and_then(|t| t.as_str()).unwrap().contains("\"a\": 1"));
        sup.retire("stub", client);
        assert!(sup.clients.contains_key("stub"));
        // Retiring to an unknown server drops the client, no phantom slot.
        let mut sup2 = stub_supervisor();
        let Ok(stray) = sup2.checkout("stub") else { return };
        sup2.retire("ghost", stray);
        assert!(!sup2.clients.contains_key("ghost"));
        assert!(!sup2.clients.contains_key("stub"));
    }

    #[test]
    fn test_mcp_tool_declaration_converts_schema_types() {
        let tool = McpTool {
            name: "read_file".into(),
            description: "reads".into(),
            input_schema: serde_json::json!({
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "limit": {"type": "integer"},
                    "tags": {"type": "array", "items": {"type": "string"}}
                },
                "required": ["path"]
            }),
            annotations: McpToolAnnotations::default(),
        };
        let d = mcp_tool_declaration("fs", &tool);
        assert_eq!(d["name"], "mcp__fs__read_file");
        assert_eq!(d["description"], "reads");
        assert_eq!(d["parameters"]["type"], "OBJECT");
        assert_eq!(d["parameters"]["properties"]["path"]["type"], "STRING");
        assert_eq!(d["parameters"]["properties"]["limit"]["type"], "INTEGER");
        assert_eq!(d["parameters"]["properties"]["tags"]["type"], "ARRAY");
        assert_eq!(d["parameters"]["properties"]["tags"]["items"]["type"], "STRING");
        assert_eq!(d["parameters"]["required"], serde_json::json!(["path"]));
        // Missing schema pieces get safe defaults, never a bare declaration.
        let bare = mcp_tool_declaration("s", &McpTool {
            name: "t".into(),
            description: String::new(),
            input_schema: serde_json::json!({}),
            annotations: McpToolAnnotations::default(),
        });
        assert_eq!(bare["parameters"]["type"], "OBJECT");
        assert_eq!(bare["parameters"]["properties"], serde_json::json!({}));
        assert!(bare["description"].as_str().unwrap().contains("MCP"));
    }

    #[test]
    fn test_gemini_schema_sanitizes_unsupported_keywords_refs_and_unions() {
        let tool = McpTool {
            name: "search".into(),
            description: "search repo".into(),
            input_schema: serde_json::json!({
                "$schema": "http://json-schema.org/draft-07/schema#",
                "title": "SearchArgs",
                "type": "object",
                "additionalProperties": false,
                "$defs": {
                    "Filter": {
                        "type": "object",
                        "additionalProperties": false,
                        "properties": {
                            "ext": { "type": ["string", "null"], "default": "rs" }
                        }
                    }
                },
                "properties": {
                    "query": { "type": "string", "minLength": 1, "pattern": ".*" },
                    "mode": { "anyOf": [ { "type": "string", "enum": ["regex", "literal"] }, { "type": "null" } ] },
                    "filter": { "$ref": "#/$defs/Filter", "description": "optional filter" },
                    "raw_list": { "type": "array" }
                },
                "required": ["query", "nonexistent_field"]
            }),
            annotations: McpToolAnnotations {
                read_only_hint: Some(true),
                destructive_hint: Some(false),
            },
        };
        assert!(tool.is_read_only());
        let d = mcp_tool_declaration("git", &tool);
        let params = &d["parameters"];
        assert!(params.get("$schema").is_none());
        assert!(params.get("additionalProperties").is_none());
        assert!(params.get("title").is_none());
        assert!(params.get("$defs").is_none());
        assert_eq!(params["required"], serde_json::json!(["query"]));
        let props = &params["properties"];
        assert!(props["query"].get("minLength").is_none());
        assert!(props["query"].get("pattern").is_none());
        assert_eq!(props["mode"]["type"], "STRING");
        assert_eq!(props["mode"]["nullable"], true);
        assert_eq!(props["mode"]["enum"], serde_json::json!(["regex", "literal"]));
        assert_eq!(props["filter"]["type"], "OBJECT");
        assert_eq!(props["filter"]["description"], "optional filter");
        assert_eq!(props["filter"]["properties"]["ext"]["type"], "STRING");
        assert_eq!(props["filter"]["properties"]["ext"]["nullable"], true);
        assert!(props["filter"]["properties"]["ext"].get("default").is_none());
        assert_eq!(props["raw_list"]["items"]["type"], "STRING");
    }

    #[test]
    fn test_read_only_classification_fail_closed_and_allowlist() {
        let mut sup = McpSupervisor::new(Duration::from_secs(5));
        let mut spec = McpServerSpec::simple("fs", "node", vec![]);
        spec.read_only_tools = vec!["list_dir".into()];
        sup.add_server(spec);
        sup.record_discovered_tools(
            "fs",
            &[
                McpTool {
                    name: "read_file".into(),
                    description: String::new(),
                    input_schema: serde_json::json!({}),
                    annotations: McpToolAnnotations {
                        read_only_hint: Some(true),
                        destructive_hint: None,
                    },
                },
                McpTool {
                    name: "write_file".into(),
                    description: String::new(),
                    input_schema: serde_json::json!({}),
                    annotations: McpToolAnnotations::default(),
                },
                McpTool {
                    name: "weird_destructive".into(),
                    description: String::new(),
                    input_schema: serde_json::json!({}),
                    annotations: McpToolAnnotations {
                        read_only_hint: Some(true),
                        destructive_hint: Some(true),
                    },
                },
            ],
        );
        assert!(sup.is_tool_read_only("fs", "read_file"));
        assert!(sup.is_tool_read_only("fs", "list_dir"));
        assert!(!sup.is_tool_read_only("fs", "write_file"));
        assert!(!sup.is_tool_read_only("fs", "weird_destructive"));
        assert!(!sup.is_tool_read_only("fs", "unknown_tool"));
    }

    #[test]
    fn test_bound_mcp_content_truncates_oversized_text() {
        let big = "a".repeat(250);
        let payload = serde_json::json!([
            { "type": "text", "text": big },
            { "type": "text", "text": "second block" }
        ]);
        let (bounded, truncated, total) = bound_mcp_content(payload, 100);
        assert!(truncated);
        assert_eq!(total, 262);
        let arr = bounded.as_array().unwrap();
        assert_eq!(arr.len(), 1);
        let text = arr[0]["text"].as_str().unwrap();
        assert!(text.ends_with('…'));
        assert!(text.chars().count() <= 101);
    }

    #[test]
    fn test_discover_tools_via_supervisor() {
        let mut sup = stub_supervisor();
        match sup.discover_tools("stub") {
            Ok(tools) => {
                assert_eq!(tools.len(), 1);
                assert_eq!(tools[0].name, "echo");
                // Roundtrip back through the declaration builder.
                let d = mcp_tool_declaration("stub", &tools[0]);
                assert_eq!(d["name"], "mcp__stub__echo");
            }
            Err(McpError::Spawn(_)) => return, // no python on box: skip
            Err(e) => panic!("unexpected: {e}"),
        }
        // Unknown server is a bounded protocol error, not a panic.
        assert!(matches!(
            sup.discover_tools("ghost"),
            Err(McpError::Protocol(_))
        ));
        assert!(!sup.kill_checked_out("ghost"));
    }

    /// Silent fixture: reads stdin forever, never answers (not even
    /// `initialize`). Proves bounded reads without a real hanging server.
    fn silent_supervisor() -> McpSupervisor {
        let script = "import sys\nfor _ in sys.stdin:\n    pass\n";
        let (prog, mut args) = if cfg!(windows) {
            ("python".to_string(), vec!["-c".to_string(), script.to_string()])
        } else {
            ("python3".to_string(), vec!["-c".to_string(), script.to_string()])
        };
        let mut sup = McpSupervisor::new(Duration::from_secs(2));
        sup.add_server(McpServerSpec::simple("silent", prog, std::mem::take(&mut args)));
        sup
    }

    #[test]
    fn test_silent_server_times_out_bounded_and_unregisters() {
        // No python on box: spawn fails fast, skip instead of failing.
        let sup = Arc::new(Mutex::new(silent_supervisor()));
        let started = std::time::Instant::now();
        let res = call_with_key(&sup, "call-silent", "silent", "echo", serde_json::json!({}));
        if matches!(res, Err(McpError::Spawn(_))) {
            return; // no python on box: skip, don't fail
        }
        assert!(
            matches!(res, Err(McpError::Timeout)),
            "silent server must hit the bounded deadline, got: {res:?}"
        );
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "initialize against a silent server must be bounded, took {:?}",
            started.elapsed()
        );
        // Registration cleaned up: nothing left to kill for that key.
        assert!(!sup.lock().unwrap().kill_checked_out("call-silent"));
    }

    #[test]
    fn test_kill_checked_out_does_not_kill_sibling() {
        let Some(c1) = stub_client() else { return };
        let Some(mut c2) = stub_client() else { return };
        let mut sup = McpSupervisor::new(Duration::from_secs(5));
        sup.register_checkout("k1", c1.child_handle());
        sup.register_checkout("k2", c2.child_handle());
        assert!(sup.kill_checked_out("k1"));
        assert!(!c1.is_alive(), "killed call's child must be dead");
        assert!(c2.is_alive(), "sibling call on same server must survive");
        let out = c2
            .call_tool("echo", serde_json::json!({"a": 1}))
            .expect("sibling still answers after k1 kill");
        assert!(out[0].get("text").and_then(|t| t.as_str()).unwrap().contains("\"a\": 1"));
        assert!(sup.kill_checked_out("k2"));
        assert!(!c2.is_alive());
    }

    #[test]
    fn test_sync_servers_adds_drops_restarts() {
        let mut sup = McpSupervisor::new(Duration::from_secs(5));
        let spec_a = McpServerSpec::simple("a", "prog-a", vec![]);
        let spec_b = McpServerSpec::simple("b", "prog-b", vec![]);
        sup.sync_servers(&[spec_a.clone(), spec_b.clone()]);
        assert!(sup.specs.contains_key("a"));
        assert!(sup.specs.contains_key("b"));
        // Removed servers vanish (no process was ever spawned: lazy).
        sup.sync_servers(std::slice::from_ref(&spec_a));
        assert!(sup.specs.contains_key("a"));
        assert!(!sup.specs.contains_key("b"));
        // Changed program restarts: spec replaced.
        let spec_a2 = McpServerSpec::simple("a", "prog-a2", vec![]);
        sup.sync_servers(std::slice::from_ref(&spec_a2));
        assert_eq!(sup.specs.get("a").unwrap().program, "prog-a2");
        // Empty fleet clears everything.
        sup.sync_servers(&[]);
        assert!(sup.specs.is_empty());
    }

    #[test]
    fn test_sdk_mcp_server_tools_and_resources_roundtrip() {
        let server_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("sdk")
            .join("examples")
            .join("test-mcp-server.mjs");
        assert!(server_path.is_file(), "SDK test MCP server must exist");

        let spec = McpServerSpec::simple(
            "tempo_demo",
            "node",
            vec![server_path.to_string_lossy().to_string()],
        );
        let mut client = McpClient::spawn_spec(&spec, Duration::from_secs(10))
            .expect("spawn SDK test MCP server");

        let tools = client.list_tools().expect("tools/list");
        assert!(tools.iter().any(|t| t.name == "echo" && t.is_read_only()));
        assert!(tools.iter().any(|t| t.name == "system_time" && t.is_read_only()));

        let echo_res = client
            .call_tool("echo", serde_json::json!({ "message": "tempo-mcp-ok" }))
            .expect("tools/call echo");
        assert!(echo_res.to_string().contains("tempo-mcp-ok"));

        let resources = client.list_resources().expect("resources/list");
        assert!(resources.iter().any(|r| r.uri == "tempo://mcp/status"));
        assert!(resources.iter().any(|r| r.uri == "tempo://mcp/readme"));

        let status_body = client
            .read_resource("tempo://mcp/status")
            .expect("resources/read");
        assert!(status_body.to_string().contains("tempo-test-mcp-server"));
        client.close();
    }

    #[test]
    fn test_mcp_tolerates_stdout_banner_content_length_and_server_ping() {
        let script = r#"
const readline = require('readline');
// Emit non-JSON banner on stdout before JSON-RPC (common in real Node/Obsidian MCP servers)
process.stdout.write("Obsidian MCP server booting...\n");
const rl = readline.createInterface({ input: process.stdin });
function sendFramed(obj) {
  const s = JSON.stringify(obj);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(s, 'utf8')}\r\n\r\n${s}`);
}
let pinged = false;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (!msg.method) return;
  if (msg.method === 'initialize') {
    sendFramed({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'obsidian-sim' } } });
  } else if (msg.method === 'tools/list') {
    if (!pinged) {
      pinged = true;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'roots/list', params: {} }) + "\n");
    }
    process.stdout.write("non-json debug note\n");
    sendFramed({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'search_notes', description: 'search', inputSchema: { type: 'object' } }] } });
  }
});
"#;
        let spec = McpServerSpec::simple("obsidian_sim", "node", vec!["-e".into(), script.into()]);
        let mut client = McpClient::spawn_spec(&spec, Duration::from_secs(8))
            .expect("spawn simulated banner/framed MCP server");
        let tools = client.list_tools().expect("list_tools over framed + banner stdout");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "search_notes");
        client.close();
    }

    #[test]
    fn parses_standard_json_and_yaml_mcp_server_configs() {
        let json_cfg = r#"{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
      "env": { "LOG_LEVEL": "info" }
    },
    "off_server": {
      "command": "node",
      "args": ["x.js"],
      "disabled": true
    }
  }
}"#;
        let json_specs = parse_mcp_servers_config(json_cfg).unwrap();
        assert_eq!(json_specs.len(), 1);
        assert_eq!(json_specs[0].name, "filesystem");
        assert_eq!(json_specs[0].program, "npx");
        assert_eq!(json_specs[0].args.len(), 3);
        assert_eq!(
            json_specs[0].env.get("LOG_LEVEL").map(String::as_str),
            Some("info")
        );

        let yaml = r#"
mcp_servers:
  obsidian:
    command: cmd.exe
    args:
      - /c
      - npx
      - -y
      - mcp-remote@latest
      - https://127.0.0.1:27124/mcp/
      - --header
      - "Authorization: Bearer tok-123"
    env:
      NODE_EXTRA_CA_CERTS: C:\Users\Test\ca.pem
    enabled: true
  disabled_srv:
    command: node
    args: ["a.js"]
    enabled: false
memory:
  provider: hindsight
"#;
        let specs = parse_mcp_servers_config(yaml).unwrap();
        assert_eq!(specs.len(), 1);
        assert_eq!(specs[0].name, "obsidian");
        assert_eq!(specs[0].program, "cmd.exe");
        assert_eq!(specs[0].args.len(), 7);
        assert_eq!(specs[0].args[6], "Authorization: Bearer tok-123");
        assert_eq!(
            specs[0].env.get("NODE_EXTRA_CA_CERTS").map(String::as_str),
            Some(r"C:\Users\Test\ca.pem")
        );
    }
}
