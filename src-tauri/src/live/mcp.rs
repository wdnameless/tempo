//! MCP stdio client + server supervisor (Tier 1 router path).
//!
//! Speaks JSON-RPC 2.0 over a child process's stdin/stdout: `initialize`,
//! `tools/list`, `tools/call`. No MCP crate dependency — the wire subset we
//! need fits in one file, and every byte stays observable in logs.
//! Notifications (`notifications/*`) and progress tokens are ignored: our
//! calls are short-lived request/response pairs, not subscriptions.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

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

#[derive(Debug, Clone)]
pub struct McpTool {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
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
    next_id: AtomicU64,
    call_timeout: Duration,
}

impl McpClient {
    /// Spawns `program args...` with piped stdio and runs `initialize`.
    pub fn spawn(
        program: &str,
        args: &[String],
        call_timeout: Duration,
    ) -> Result<Self, McpError> {
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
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
        // Reader thread: owns stdout, forwards lines. Exits on EOF (child
        // killed/exited — including via Drop) or when the receiver drops.
        let (tx, rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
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
            next_id: AtomicU64::new(1),
            call_timeout,
        };
        client.initialize()?;
        Ok(client)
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
            .map_err(|e| McpError::Io(format!("stdin write: {e}")))?;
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
                    return Err(McpError::Protocol("server closed stdout".into()))
                }
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let val: serde_json::Value = serde_json::from_str(trimmed)
                .map_err(|e| McpError::Protocol(format!("bad JSON: {e}")))?;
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
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct McpServerSpec {
    pub name: String,
    pub program: String,
    #[serde(default)]
    pub args: Vec<String>,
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
    call_timeout: Duration,
}

impl McpSupervisor {
    pub fn new(call_timeout: Duration) -> Self {
        Self {
            specs: HashMap::new(),
            clients: HashMap::new(),
            checked_out: HashMap::new(),
            call_timeout,
        }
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
        // Add new or restart changed specs.
        for spec in specs {
            let changed = match self.specs.get(&spec.name) {
                None => true,
                Some(cur) => cur.program != spec.program || cur.args != spec.args,
            };
            if changed {
                self.clients.remove(&spec.name);
                self.specs.insert(spec.name.clone(), spec.clone());
            }
        }
    }

    fn spawn_client(&mut self, name: &str) -> Result<(), McpError> {
        let spec = self
            .specs
            .get(name)
            .ok_or_else(|| McpError::Protocol(format!("unknown server: {name}")))?;
        let client = McpClient::spawn(&spec.program, &spec.args, self.call_timeout)?;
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
) -> Result<McpClient, McpError> {
    let (spec, timeout, pooled) = {
        let mut sup = pool.lock().unwrap();
        let spec = sup
            .spec_clone(server)
            .ok_or_else(|| McpError::Protocol(format!("unknown server: {server}")))?;
        let timeout = sup.call_timeout();
        let pooled = sup.take_pooled(server);
        (spec, timeout, pooled)
    };
    let client = match pooled {
        Some(c) => c,
        None => McpClient::spawn(&spec.program, &spec.args, timeout)?,
    };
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
    let mut client = acquire_client(pool, key, server)?;
    match client.list_tools() {
        Ok(tools) => {
            release_client(pool, key, server, Some(client));
            Ok(tools)
        }
        Err(e) => {
            // Drop outside the supervisor lock (kills child, reader EOFs).
            drop(client);
            release_client(pool, key, server, None);
            Err(e)
        }
    }
}

/// Keyed `tools/call`: bounded by the client's own roundtrip deadline.
/// Concurrent calls to the same server use distinct keys/clients, so
/// killing one key never disturbs a sibling call.
pub fn call_with_key(
    pool: &Arc<Mutex<McpSupervisor>>,
    key: &str,
    server: &str,
    tool: &str,
    arguments: serde_json::Value,
) -> Result<serde_json::Value, McpError> {
    let mut client = acquire_client(pool, key, server)?;
    match client.call_tool(tool, arguments) {
        Ok(content) => {
            release_client(pool, key, server, Some(client));
            Ok(content)
        }
        Err(e) => {
            drop(client);
            release_client(pool, key, server, None);
            Err(e)
        }
    }
}

/// Uppercases JSON-Schema `type` values to the Gemini declaration spelling
/// (`object`→`OBJECT`, `string`→`STRING`, …) recursively. Unknown types
/// pass through uppercased; every other key is preserved verbatim.
fn gemini_schema(v: &serde_json::Value) -> serde_json::Value {
    match v {
        serde_json::Value::Object(map) => {
            let mut out = serde_json::Map::with_capacity(map.len());
            for (k, val) in map {
                if k == "type" {
                    if let Some(t) = val.as_str() {
                        out.insert(k.clone(), serde_json::Value::String(t.to_uppercase()));
                        continue;
                    }
                }
                out.insert(k.clone(), gemini_schema(val));
            }
            serde_json::Value::Object(out)
        }
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(gemini_schema).collect())
        }
        other => other.clone(),
    }
}

/// Gemini function declaration for one discovered MCP tool:
/// `mcp__<server>__<tool>`, server description bounded, schema converted.
pub fn mcp_tool_declaration(server: &str, tool: &McpTool) -> serde_json::Value {
    let description: String = if tool.description.trim().is_empty() {
        format!("Инструмент MCP-сервера {server}: {}", tool.name)
    } else {
        tool.description.chars().take(500).collect()
    };
    let mut parameters = gemini_schema(&tool.input_schema);
    if parameters.get("type").is_none() {
        if let Some(obj) = parameters.as_object_mut() {
            obj.insert("type".into(), serde_json::Value::String("OBJECT".into()));
        }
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
        sup.add_server(McpServerSpec { name: "stub".into(), program: prog, args });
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
        });
        assert_eq!(bare["parameters"]["type"], "OBJECT");
        assert_eq!(bare["parameters"]["properties"], serde_json::json!({}));
        assert!(bare["description"].as_str().unwrap().contains("MCP"));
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
        sup.add_server(McpServerSpec { name: "silent".into(), program: prog, args: std::mem::take(&mut args) });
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
        let spec_a = McpServerSpec { name: "a".into(), program: "prog-a".into(), args: vec![] };
        let spec_b = McpServerSpec { name: "b".into(), program: "prog-b".into(), args: vec![] };
        sup.sync_servers(&[spec_a.clone(), spec_b.clone()]);
        assert!(sup.specs.contains_key("a"));
        assert!(sup.specs.contains_key("b"));
        // Removed servers vanish (no process was ever spawned: lazy).
        sup.sync_servers(std::slice::from_ref(&spec_a));
        assert!(sup.specs.contains_key("a"));
        assert!(!sup.specs.contains_key("b"));
        // Changed program restarts: spec replaced.
        let spec_a2 = McpServerSpec { name: "a".into(), program: "prog-a2".into(), args: vec![] };
        sup.sync_servers(std::slice::from_ref(&spec_a2));
        assert_eq!(sup.specs.get("a").unwrap().program, "prog-a2");
        // Empty fleet clears everything.
        sup.sync_servers(&[]);
        assert!(sup.specs.is_empty());
    }
}
