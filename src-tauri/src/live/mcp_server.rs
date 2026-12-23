//! Opt-in local-only (`127.0.0.1`) MCP server exposing TEMPO's guarded Windows desktop
//! primitives to external coding/autonomous agents (Claude Code, Codex, OpenCode, Hermes).
//!
//! Security invariants:
//! - Disabled by default (`mcp_server_enabled = false`).
//! - Binds strictly to `127.0.0.1` (never `0.0.0.0`).
//! - Never bypasses TEMPO's `os_armed`, `VisionMode::Continuous`, `ControlMode::Drive`,
//!   `desktop_stopped`, or `gui_epoch` guards — external agents cannot self-approve.

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::modes::ControlMode;

pub const DEFAULT_MCP_SERVER_PORT: u16 = 47832;
const MAX_HTTP_BODY_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct McpServerPolicy {
    pub os_armed: bool,
    pub vision_granted: bool,
    pub control_mode: ControlMode,
    pub desktop_stopped: bool,
}

/// Returns the MCP tool declarations exposed by TEMPO's opt-in local desktop server.
pub fn tempo_mcp_tool_list() -> Value {
    json!([
        {
            "name": "tempo_observe",
            "description": "Inspect current foreground window Set-of-Mark (SoM) interactive controls on Windows (requires Vision enabled in TEMPO).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "maxMarks": { "type": "integer", "description": "Max marks (1..48)" }
                }
            }
        },
        {
            "name": "tempo_ui_tree",
            "description": "Read the native Windows UI Automation control tree of the foreground window (requires Vision enabled in TEMPO).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Optional substring filter" }
                }
            }
        },
        {
            "name": "tempo_annotate",
            "description": "Draw a non-intrusive click-through highlight box or label on screen (safe in both Guide and Drive modes).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "w": { "type": "integer" },
                    "h": { "type": "integer" },
                    "text": { "type": "string" }
                },
                "required": ["x", "y"]
            }
        },
        {
            "name": "tempo_click_mark",
            "description": "Click a numbered Set-of-Mark badge from tempo_observe (requires Drive mode + PC Control armed + Vision enabled in TEMPO).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "markId": { "type": "integer" },
                    "button": { "type": "string", "enum": ["left", "right", "middle"] },
                    "count": { "type": "integer" }
                },
                "required": ["markId"]
            }
        },
        {
            "name": "tempo_verify_focus",
            "description": "Read the currently focused Windows UIA element (password values are always redacted).",
            "inputSchema": { "type": "object", "properties": {} }
        }
    ])
}

/// Pure policy gate evaluated before executing any MCP tool call from an external agent.
pub fn check_mcp_tool_policy(tool_name: &str, policy: McpServerPolicy) -> Result<(), &'static str> {
    if policy.desktop_stopped {
        return Err("desktop_stopped");
    }
    match tool_name {
        "tempo_observe" | "tempo_ui_tree" => {
            if !policy.vision_granted {
                return Err("vision_not_granted");
            }
            Ok(())
        }
        "tempo_annotate" | "tempo_verify_focus" => Ok(()),
        "tempo_click_mark" => {
            if !policy.vision_granted {
                return Err("vision_not_granted");
            }
            if policy.control_mode != ControlMode::Drive {
                return Err("guide_mode_click_blocked");
            }
            if !policy.os_armed {
                return Err("os_not_armed");
            }
            Ok(())
        }
        _ => Err("unknown_mcp_tool"),
    }
}

/// Pure JSON-RPC 2.0 dispatcher for protocol handshake, tool listing, and policy-checked calls.
pub fn handle_mcp_jsonrpc<F>(req: &Value, policy: McpServerPolicy, execute_tool: F) -> Value
where
    F: FnOnce(&str, &Value) -> Value,
{
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");

    match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "serverInfo": {
                    "name": "tempo-desktop-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "capabilities": {
                    "tools": {}
                }
            }
        }),
        "notifications/initialized" | "ping" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": tempo_mcp_tool_list()
            }
        }),
        "tools/call" => {
            let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            if let Err(code) = check_mcp_tool_policy(name, policy) {
                return json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "isError": true,
                        "content": [{
                            "type": "text",
                            "text": json!({ "ok": false, "error": code }).to_string()
                        }]
                    }
                });
            }
            let payload = execute_tool(name, &args);
            let is_err = payload.get("ok").and_then(Value::as_bool) == Some(false);
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "isError": is_err,
                    "content": [{
                        "type": "text",
                        "text": payload.to_string()
                    }]
                }
            })
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("method_not_found: {method}")
            }
        }),
    }
}

/// Starts a loopback-only HTTP JSON-RPC endpoint on `127.0.0.1:{port}` until `shutdown` fires.
#[allow(dead_code)]
pub async fn serve_loopback_mcp(
    port: u16,
    policy_fn: impl Fn() -> McpServerPolicy + Send + Sync + 'static,
    exec_fn: impl Fn(&str, &Value) -> Value + Send + Sync + 'static,
    mut shutdown: tokio::sync::oneshot::Receiver<()>,
) -> Result<(), String> {
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .map_err(|e| format!("mcp_server_bind_failed: {e}"))?;
    let policy_fn = std::sync::Arc::new(policy_fn);
    let exec_fn = std::sync::Arc::new(exec_fn);

    loop {
        tokio::select! {
            _ = &mut shutdown => break,
            accepted = listener.accept() => {
                let Ok((mut stream, _)) = accepted else { continue; };
                let p_fn = std::sync::Arc::clone(&policy_fn);
                let e_fn = std::sync::Arc::clone(&exec_fn);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; MAX_HTTP_BODY_BYTES];
                    let Ok(n) = stream.read(&mut buf).await else { return; };
                    if n == 0 { return; }
                    let raw = String::from_utf8_lossy(&buf[..n]);
                    let body = raw.split("\r\n\r\n").nth(1).unwrap_or("").trim();
                    let resp_json = match serde_json::from_str::<Value>(body) {
                        Ok(req) => handle_mcp_jsonrpc(&req, p_fn(), |name, args| e_fn(name, args)),
                        Err(_) => json!({
                            "jsonrpc": "2.0",
                            "id": Value::Null,
                            "error": { "code": -32700, "message": "parse_error" }
                        }),
                    };
                    let body_str = resp_json.to_string();
                    let http = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body_str.len(),
                        body_str
                    );
                    let _ = stream.write_all(http.as_bytes()).await;
                });
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_handshake_lists_tools_and_enforces_guide_and_arm_policies() {
        let guide_policy = McpServerPolicy {
            os_armed: true,
            vision_granted: true,
            control_mode: ControlMode::Guide,
            desktop_stopped: false,
        };

        let init = handle_mcp_jsonrpc(&json!({"jsonrpc":"2.0","id":1,"method":"initialize"}), guide_policy, |_, _| json!({}));
        assert_eq!(init["result"]["serverInfo"]["name"], json!("tempo-desktop-mcp"));

        let list = handle_mcp_jsonrpc(&json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}), guide_policy, |_, _| json!({}));
        assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 5);

        // In Guide mode, tempo_click_mark MUST be blocked even when os_armed=true
        let blocked = handle_mcp_jsonrpc(
            &json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"tempo_click_mark","arguments":{"markId":1}}}),
            guide_policy,
            |_, _| panic!("must not execute blocked tool"),
        );
        assert_eq!(blocked["result"]["isError"], json!(true));
        assert!(blocked["result"]["content"][0]["text"].as_str().unwrap().contains("guide_mode_click_blocked"));

        // In Guide mode, tempo_annotate IS allowed
        let ok = handle_mcp_jsonrpc(
            &json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"tempo_annotate","arguments":{"x":100,"y":200}}}),
            guide_policy,
            |name, _| json!({"ok": true, "tool": name}),
        );
        assert_eq!(ok["result"]["isError"], json!(false));

        // In Drive mode without os_armed, tempo_click_mark is blocked with os_not_armed
        let unarmed_drive = McpServerPolicy {
            os_armed: false,
            vision_granted: true,
            control_mode: ControlMode::Drive,
            desktop_stopped: false,
        };
        assert_eq!(check_mcp_tool_policy("tempo_click_mark", unarmed_drive), Err("os_not_armed"));

        // Unknown method returns -32601
        let missing = handle_mcp_jsonrpc(&json!({"jsonrpc":"2.0","id":5,"method":"bogus"}), guide_policy, |_, _| json!({}));
        assert_eq!(missing["error"]["code"], json!(-32601));
    }
}
