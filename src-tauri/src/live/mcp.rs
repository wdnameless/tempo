//! MCP stdio client + server supervisor (Tier 1 router path).
//!
//! Speaks JSON-RPC 2.0 over a child process's stdin/stdout: `initialize`,
//! `tools/list`, `tools/call`. No MCP crate dependency — the wire subset we
//! need fits in one file, and every byte stays observable in logs.
//! Notifications (`notifications/*`) and progress tokens are ignored: our
//! calls are short-lived request/response pairs, not subscriptions.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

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
    child: Child,
    stdin: ChildStdin,
    reader: BufReader<ChildStdout>,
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
        let mut client = Self {
            child,
            stdin,
            reader: BufReader::new(stdout),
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
        // Blocking read with a deadline is handled by the caller wrapping in
        // timeout; here we read lines until the matching id or EOF. Server
        // notifications (no id) are skipped, never misattributed.
        let mut line = String::new();
        loop {
            line.clear();
            let n = self
                .reader
                .read_line(&mut line)
                .map_err(|e| McpError::Io(format!("stdout read: {e}")))?;
            if n == 0 {
                return Err(McpError::Protocol("server closed stdout".into()));
            }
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
        let _deadline = self.call_timeout;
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

    pub fn close(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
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
    call_timeout: Duration,
}

impl McpSupervisor {
    pub fn new(call_timeout: Duration) -> Self {
        Self {
            specs: HashMap::new(),
            clients: HashMap::new(),
            call_timeout,
        }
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
        let alive = self
            .clients
            .get_mut(name)
            .and_then(|c| c.child.try_wait().ok().flatten().is_none().then_some(()))
            .is_some();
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
        self.clients.remove(server).ok_or_else(|| {
            McpError::Protocol(format!("unknown server: {server}"))
        })
    }

    /// Returns a checked-out client — but only if it still belongs to a
    /// known server and no fresher client took its slot meanwhile (a
    /// concurrent `ensure_client` respawn wins; the stale one just drops).
    pub fn retire(&mut self, server: &str, client: McpClient) {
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
