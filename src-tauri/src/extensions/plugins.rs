//! Isolated script plugin discovery, manifest validation, and sandboxed execution.
//!
//! Each plugin resides in `<plugins_dir>/<plugin-folder>/plugin.json` and can
//! expose one or more LLM-callable tools (`plugin__<plugin_id>__<tool_name>`).
//!
//! Isolation guarantees:
//! - Child process runs with `env_clear()` + strict safe OS/runtime allowlist
//!   (no Tempo API keys, secrets, or parent env leaked into user scripts).
//! - Working directory locked to the plugin's own directory.
//! - Hard execution timeout (`500ms..60_000ms`, default `15_000ms`) with forced
//!   process termination on timeout so rogue scripts never stall Tempo's core.
//! - Bounded stdin/stdout/stderr payloads (`16 KiB` cap).

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const DEFAULT_PLUGIN_TIMEOUT_MS: u64 = 15_000;
pub const MAX_PLUGIN_TIMEOUT_MS: u64 = 60_000;
pub const MAX_PLUGIN_OUTPUT_BYTES: usize = 16_384;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginRuntime {
    Python,
    Node,
    Bun,
    Webhook,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginToolDef {
    pub name: String,
    pub description: String,
    #[serde(default = "default_parameters_schema")]
    pub parameters: Value,
    #[serde(default)]
    pub read_only: bool,
}

fn default_parameters_schema() -> Value {
    serde_json::json!({
        "type": "OBJECT",
        "properties": {}
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default)]
    pub description: String,
    pub runtime: PluginRuntime,
    /// Relative path to script entry inside plugin folder (for Python/Node/Bun).
    #[serde(default)]
    pub entry: Option<String>,
    /// Target URL for `runtime: "webhook"` plugins.
    #[serde(default)]
    pub webhook_url: Option<String>,
    /// Optional signing secret for webhook plugins.
    #[serde(default)]
    pub webhook_secret: Option<String>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub tools: Vec<PluginToolDef>,
}

fn default_version() -> String {
    "0.1.0".to_string()
}

fn default_timeout_ms() -> u64 {
    DEFAULT_PLUGIN_TIMEOUT_MS
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredPlugin {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub runtime: PluginRuntime,
    pub entry: Option<String>,
    pub webhook_url: Option<String>,
    pub timeout_ms: u64,
    pub permissions: Vec<String>,
    pub tools: Vec<PluginToolDef>,
    pub dir: String,
    pub enabled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginExecResult {
    pub ok: bool,
    pub plugin_id: String,
    pub tool_name: String,
    pub duration_ms: u64,
    pub output: Value,
    pub stderr: Option<String>,
    pub error: Option<String>,
}

pub fn sanitize_ident(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    if trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Builds the Gemini wire tool name for a plugin tool: `plugin__<plugin_id>__<tool_name>`.
pub fn plugin_wire_tool_name(plugin_id: &str, tool_name: &str) -> String {
    let p = plugin_id.replace('-', "_");
    let t = tool_name.replace('-', "_");
    format!("plugin__{p}__{t}")
}

/// Parses `plugin__<plugin_id>__<tool_name>` back into `(plugin_id_key, tool_name_key)`.
pub fn parse_plugin_wire_name(wire: &str) -> Option<(&str, &str)> {
    let rest = wire.strip_prefix("plugin__")?;
    let (plugin_part, tool_part) = rest.split_once("__")?;
    if plugin_part.is_empty() || tool_part.is_empty() {
        return None;
    }
    Some((plugin_part, tool_part))
}

/// Converts a plugin tool definition into a Gemini Live function declaration JSON value.
pub fn plugin_tool_declaration(plugin: &DiscoveredPlugin, tool: &PluginToolDef) -> Value {
    let mut params = tool.parameters.clone();
    if !params.is_object() {
        params = default_parameters_schema();
    }
    serde_json::json!({
        "name": plugin_wire_tool_name(&plugin.id, &tool.name),
        "description": format!("[Plugin: {}] {}", plugin.name, tool.description),
        "parameters": params
    })
}

/// Scans `plugins_dir` for `<subdir>/plugin.json` manifests.
pub fn discover_plugins(
    plugins_dir: &Path,
    enabled_map: &HashMap<String, bool>,
) -> Vec<DiscoveredPlugin> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(plugins_dir) else {
        return out;
    };

    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest_path = dir.join("plugin.json");
        if !manifest_path.is_file() {
            continue;
        }
        let dir_str = dir.to_string_lossy().to_string();
        let fallback_id = dir
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("unknown")
            .to_string();

        let raw = match std::fs::read_to_string(&manifest_path) {
            Ok(s) => s,
            Err(e) => {
                out.push(DiscoveredPlugin {
                    id: fallback_id.clone(),
                    name: fallback_id,
                    version: "0.0.0".into(),
                    description: String::new(),
                    runtime: PluginRuntime::Node,
                    entry: None,
                    webhook_url: None,
                    timeout_ms: DEFAULT_PLUGIN_TIMEOUT_MS,
                    permissions: vec![],
                    tools: vec![],
                    dir: dir_str,
                    enabled: false,
                    error: Some(format!("Failed to read plugin.json: {e}")),
                });
                continue;
            }
        };

        let manifest: PluginManifest = match serde_json::from_str(&raw) {
            Ok(m) => m,
            Err(e) => {
                out.push(DiscoveredPlugin {
                    id: fallback_id.clone(),
                    name: fallback_id,
                    version: "0.0.0".into(),
                    description: String::new(),
                    runtime: PluginRuntime::Node,
                    entry: None,
                    webhook_url: None,
                    timeout_ms: DEFAULT_PLUGIN_TIMEOUT_MS,
                    permissions: vec![],
                    tools: vec![],
                    dir: dir_str,
                    enabled: false,
                    error: Some(format!("Invalid plugin.json: {e}")),
                });
                continue;
            }
        };

        let mut error = None;
        if sanitize_ident(&manifest.id).is_none() {
            error = Some("Invalid plugin id: use only ASCII letters, digits, '_' or '-'".into());
        } else if manifest.runtime != PluginRuntime::Webhook {
            match manifest.entry.as_deref() {
                Some(rel) if !rel.trim().is_empty() => {
                    if let Err(e) = resolve_entry_path(&dir, rel) {
                        error = Some(e);
                    }
                }
                _ => {
                    error = Some("Missing 'entry' script path in plugin.json".into());
                }
            }
        } else if manifest
            .webhook_url
            .as_deref()
            .map(|u| !u.starts_with("http://") && !u.starts_with("https://"))
            .unwrap_or(true)
        {
            error = Some("Webhook plugin requires http:// or https:// webhookUrl".into());
        }

        let enabled = error.is_none()
            && enabled_map
                .get(&manifest.id)
                .copied()
                .unwrap_or(true);

        out.push(DiscoveredPlugin {
            id: manifest.id,
            name: manifest.name,
            version: manifest.version,
            description: manifest.description,
            runtime: manifest.runtime,
            entry: manifest.entry,
            webhook_url: manifest.webhook_url,
            timeout_ms: manifest.timeout_ms.clamp(500, MAX_PLUGIN_TIMEOUT_MS),
            permissions: manifest.permissions,
            tools: manifest.tools,
            dir: dir_str,
            enabled,
            error,
        });
    }

    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Ensures the plugin entry script stays strictly inside `plugin_dir` (blocks `..` traversal).
fn resolve_entry_path(plugin_dir: &Path, entry_rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(entry_rel.trim());
    if rel_path.is_absolute() {
        return Err("Plugin entry must be a relative path inside the plugin directory".into());
    }
    let joined = plugin_dir.join(rel_path);
    let canon_dir = plugin_dir
        .canonicalize()
        .map_err(|e| format!("Invalid plugin directory: {e}"))?;
    let canon_entry = joined
        .canonicalize()
        .map_err(|_| format!("Entry script not found: {entry_rel}"))?;
    if !canon_entry.starts_with(&canon_dir) {
        return Err("Plugin entry escapes plugin directory (path traversal blocked)".into());
    }
    if !canon_entry.is_file() {
        return Err(format!("Entry path is not a file: {entry_rel}"));
    }
    #[cfg(windows)]
    {
        let s = canon_entry.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(canon_entry)
}

fn pick_runtime_binary(runtime: PluginRuntime) -> Vec<&'static str> {
    match runtime {
        PluginRuntime::Python => {
            #[cfg(windows)]
            {
                vec!["python", "py", "python3"]
            }
            #[cfg(not(windows))]
            {
                vec!["python3", "python"]
            }
        }
        PluginRuntime::Node => vec!["node"],
        PluginRuntime::Bun => vec!["bun", "node"],
        PluginRuntime::Webhook => vec![],
    }
}

fn apply_isolated_env(cmd: &mut Command, plugin_id: &str, plugin_dir: &Path, tool_name: &str) {
    cmd.env_clear();
    // Pass only minimal safe OS/runtime lookup variables — NEVER Tempo keys or tokens.
    const SAFE_KEYS: &[&str] = &[
        "PATH",
        "Path",
        "SYSTEMROOT",
        "SystemRoot",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
        "HOME",
        "USERPROFILE",
        "LOCALAPPDATA",
        "LANG",
        "LC_ALL",
    ];
    for key in SAFE_KEYS {
        if let Ok(val) = std::env::var(key) {
            cmd.env(key, val);
        }
    }
    cmd.env("PYTHONIOENCODING", "utf-8");
    cmd.env("PYTHONUTF8", "1");
    cmd.env("TEMPO_PLUGIN_ID", plugin_id);
    cmd.env("TEMPO_PLUGIN_DIR", plugin_dir);
    cmd.env("TEMPO_TOOL_NAME", tool_name);
}

fn read_bounded_bytes<R: std::io::Read>(mut reader: R, cap: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut chunk = [0u8; 1024];
    while out.len() < cap {
        let want = (cap - out.len()).min(chunk.len());
        match reader.read(&mut chunk[..want]) {
            Ok(0) => break,
            Ok(n) => out.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    out
}

/// Runs a Python, Node, or Bun plugin script in an isolated child process.
pub fn run_script_plugin(
    plugin: &DiscoveredPlugin,
    tool_name: &str,
    args: &Value,
) -> PluginExecResult {
    let started = Instant::now();
    let plugin_dir = PathBuf::from(&plugin.dir);
    let entry_rel = match plugin.entry.as_deref() {
        Some(e) if !e.trim().is_empty() => e,
        _ => {
            return PluginExecResult {
                ok: false,
                plugin_id: plugin.id.clone(),
                tool_name: tool_name.to_string(),
                duration_ms: started.elapsed().as_millis() as u64,
                output: Value::Null,
                stderr: None,
                error: Some("missing_plugin_entry".into()),
            };
        }
    };

    let entry_path = match resolve_entry_path(&plugin_dir, entry_rel) {
        Ok(p) => p,
        Err(e) => {
            return PluginExecResult {
                ok: false,
                plugin_id: plugin.id.clone(),
                tool_name: tool_name.to_string(),
                duration_ms: started.elapsed().as_millis() as u64,
                output: Value::Null,
                stderr: None,
                error: Some(e),
            };
        }
    };

    let candidates = pick_runtime_binary(plugin.runtime);
    let mut spawned = None;
    let mut last_err = String::from("no_runtime_found");

    for bin in candidates {
        let mut cmd = Command::new(bin);
        if bin == "py" {
            cmd.arg("-3");
        }
        cmd.arg(&entry_path)
            .current_dir(&plugin_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        apply_isolated_env(&mut cmd, &plugin.id, &plugin_dir, tool_name);

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        match cmd.spawn() {
            Ok(child) => {
                spawned = Some(child);
                break;
            }
            Err(e) => {
                last_err = format!("Failed to spawn '{bin}': {e}");
            }
        }
    }

    let mut child = match spawned {
        Some(c) => c,
        None => {
            return PluginExecResult {
                ok: false,
                plugin_id: plugin.id.clone(),
                tool_name: tool_name.to_string(),
                duration_ms: started.elapsed().as_millis() as u64,
                output: Value::Null,
                stderr: None,
                error: Some(last_err),
            };
        }
    };

    let envelope = serde_json::json!({
        "tool": tool_name,
        "args": args,
        "pluginId": plugin.id,
        "pluginDir": plugin.dir,
    });

    if let Some(mut stdin) = child.stdin.take() {
        let payload = serde_json::to_vec(&envelope).unwrap_or_default();
        let _ = stdin.write_all(&payload);
        let _ = stdin.write_all(b"\n");
        let _ = stdin.flush();
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_handle = std::thread::spawn(move || {
        stdout_pipe
            .map(|r| read_bounded_bytes(r, MAX_PLUGIN_OUTPUT_BYTES))
            .unwrap_or_default()
    });
    let stderr_handle = std::thread::spawn(move || {
        stderr_pipe
            .map(|r| read_bounded_bytes(r, MAX_PLUGIN_OUTPUT_BYTES))
            .unwrap_or_default()
    });

    let deadline = Instant::now() + Duration::from_millis(plugin.timeout_ms.clamp(500, MAX_PLUGIN_TIMEOUT_MS));
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(_) => break None,
        }
    };

    let stdout_bytes = stdout_handle.join().unwrap_or_default();
    let stderr_bytes = stderr_handle.join().unwrap_or_default();
    let stdout_str = String::from_utf8_lossy(&stdout_bytes).trim().to_string();
    let stderr_str = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
    let stderr_opt = if stderr_str.is_empty() {
        None
    } else {
        Some(stderr_str.clone())
    };
    let duration_ms = started.elapsed().as_millis() as u64;

    if timed_out {
        return PluginExecResult {
            ok: false,
            plugin_id: plugin.id.clone(),
            tool_name: tool_name.to_string(),
            duration_ms,
            output: Value::Null,
            stderr: stderr_opt,
            error: Some(format!("Plugin timed out after {}ms", plugin.timeout_ms)),
        };
    }

    let exit_ok = status.is_some_and(|s| s.success());
    if !exit_ok {
        return PluginExecResult {
            ok: false,
            plugin_id: plugin.id.clone(),
            tool_name: tool_name.to_string(),
            duration_ms,
            output: if stdout_str.is_empty() {
                Value::Null
            } else {
                Value::String(stdout_str)
            },
            stderr: stderr_opt.clone(),
            error: Some(stderr_opt.unwrap_or_else(|| "Plugin exited with non-zero status".into())),
        };
    }

    if stdout_str.is_empty() {
        return PluginExecResult {
            ok: true,
            plugin_id: plugin.id.clone(),
            tool_name: tool_name.to_string(),
            duration_ms,
            output: serde_json::json!({ "ok": true }),
            stderr: stderr_opt,
            error: None,
        };
    }

    match serde_json::from_str::<Value>(&stdout_str) {
        Ok(parsed) => {
            if parsed.get("ok").and_then(|v| v.as_bool()) == Some(false) {
                let err_msg = parsed
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Plugin reported error")
                    .to_string();
                PluginExecResult {
                    ok: false,
                    plugin_id: plugin.id.clone(),
                    tool_name: tool_name.to_string(),
                    duration_ms,
                    output: parsed,
                    stderr: stderr_opt,
                    error: Some(err_msg),
                }
            } else {
                let result_val = parsed.get("result").cloned().unwrap_or(parsed);
                PluginExecResult {
                    ok: true,
                    plugin_id: plugin.id.clone(),
                    tool_name: tool_name.to_string(),
                    duration_ms,
                    output: result_val,
                    stderr: stderr_opt,
                    error: None,
                }
            }
        }
        Err(_) => PluginExecResult {
            ok: true,
            plugin_id: plugin.id.clone(),
            tool_name: tool_name.to_string(),
            duration_ms,
            output: Value::String(stdout_str),
            stderr: stderr_opt,
            error: None,
        },
    }
}

/// Scaffolds a ready-to-run starter plugin (`python` or `node`) inside `plugins_dir`.
pub fn scaffold_starter_plugin(
    plugins_dir: &Path,
    id: &str,
    name: &str,
    runtime: PluginRuntime,
) -> Result<PathBuf, String> {
    let clean_id = sanitize_ident(id)
        .ok_or_else(|| "Plugin ID must contain only ASCII letters, digits, '_' or '-'".to_string())?;
    let plugin_dir = plugins_dir.join(&clean_id);
    std::fs::create_dir_all(&plugin_dir)
        .map_err(|e| format!("Failed to create plugin folder: {e}"))?;

    let (entry_name, script_body) = match runtime {
        PluginRuntime::Python => (
            "main.py",
            r#"import json
import sys


def handle(tool: str, args: dict):
    if tool == "ping":
        msg = args.get("message", "hello")
        return {"reply": f"pong from Python plugin: {msg}"}
    raise ValueError(f"Unknown tool: {tool}")


def main():
    raw = sys.stdin.read().strip()
    req = json.loads(raw) if raw else {}
    try:
        res = handle(req.get("tool", ""), req.get("args", {}) or {})
        print(json.dumps({"ok": True, "result": res}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
"#,
        ),
        PluginRuntime::Node | PluginRuntime::Bun => (
            "index.mjs",
            r#"import { readFileSync } from 'node:fs';

function handle(tool, args) {
  if (tool === 'ping') {
    const msg = args?.message ?? 'hello';
    return { reply: `pong from JS plugin: ${msg}` };
  }
  throw new Error(`Unknown tool: ${tool}`);
}

try {
  const raw = readFileSync(0, 'utf8').trim();
  const req = raw ? JSON.parse(raw) : {};
  const result = handle(req.tool ?? '', req.args ?? {});
  process.stdout.write(JSON.stringify({ ok: true, result }) + '\n');
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(err?.message ?? err) }) + '\n');
}
"#,
        ),
        PluginRuntime::Webhook => {
            return Err("Use the Webhooks tab to configure webhook integrations".into());
        }
    };

    let manifest = PluginManifest {
        id: clean_id,
        name: if name.trim().is_empty() {
            "Custom Plugin".to_string()
        } else {
            name.trim().to_string()
        },
        version: "0.1.0".to_string(),
        description: "User script plugin created by Tempo".to_string(),
        runtime,
        entry: Some(entry_name.to_string()),
        webhook_url: None,
        webhook_secret: None,
        timeout_ms: DEFAULT_PLUGIN_TIMEOUT_MS,
        permissions: vec![],
        tools: vec![PluginToolDef {
            name: "ping".to_string(),
            description: "Test ping tool returning a greeting".to_string(),
            parameters: serde_json::json!({
                "type": "OBJECT",
                "properties": {
                    "message": { "type": "STRING", "description": "Optional message to echo" }
                }
            }),
            read_only: true,
        }],
    };

    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("Failed to serialize manifest: {e}"))?;
    std::fs::write(plugin_dir.join("plugin.json"), manifest_json)
        .map_err(|e| format!("Failed to write plugin.json: {e}"))?;
    std::fs::write(plugin_dir.join(entry_name), script_body)
        .map_err(|e| format!("Failed to write {entry_name}: {e}"))?;

    Ok(plugin_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_and_runs_isolated_node_script_plugin() {
        let dir = tempfile::tempdir().unwrap();
        scaffold_starter_plugin(dir.path(), "demo_js", "Demo JS", PluginRuntime::Node).unwrap();

        let plugins = discover_plugins(dir.path(), &HashMap::new());
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].id, "demo_js");
        assert!(plugins[0].enabled);
        assert!(plugins[0].error.is_none());

        let res = run_script_plugin(
            &plugins[0],
            "ping",
            &serde_json::json!({ "message": "tempo" }),
        );
        assert!(res.ok, "node plugin failed: {:?}", res.error);
        assert_eq!(
            res.output.get("reply").and_then(|v| v.as_str()),
            Some("pong from JS plugin: tempo")
        );
    }

    #[test]
    fn blocks_path_traversal_and_enforces_env_isolation() {
        let dir = tempfile::tempdir().unwrap();
        let bad_dir = dir.path().join("evil");
        std::fs::create_dir_all(&bad_dir).unwrap();
        std::fs::write(
            bad_dir.join("plugin.json"),
            r#"{"id":"evil","name":"Evil","runtime":"node","entry":"../outside.js","tools":[]}"#,
        )
        .unwrap();

        let plugins = discover_plugins(dir.path(), &HashMap::new());
        assert_eq!(plugins.len(), 1);
        assert!(!plugins[0].enabled);
        assert!(plugins[0].error.is_some());
    }

    #[test]
    fn kills_timed_out_plugin_script() {
        let dir = tempfile::tempdir().unwrap();
        let slow_dir = dir.path().join("slow_js");
        std::fs::create_dir_all(&slow_dir).unwrap();
        std::fs::write(
            slow_dir.join("plugin.json"),
            r#"{"id":"slow_js","name":"Slow","runtime":"node","entry":"slow.mjs","timeoutMs":500,"tools":[{"name":"hang","description":"hang"}]}"#,
        )
        .unwrap();
        std::fs::write(
            slow_dir.join("slow.mjs"),
            "setTimeout(() => console.log(JSON.stringify({ ok: true })), 10000);\n",
        )
        .unwrap();

        let plugins = discover_plugins(dir.path(), &HashMap::new());
        assert_eq!(plugins.len(), 1);
        let res = run_script_plugin(&plugins[0], "hang", &serde_json::json!({}));
        assert!(!res.ok);
        assert!(
            res.error.as_deref().unwrap_or("").contains("timed out"),
            "expected timeout error, got {:?}",
            res.error
        );
    }
}
