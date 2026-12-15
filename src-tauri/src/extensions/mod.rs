//! Tempo Extensibility Subsystem:
//! - Isolated Python / Node / Bun script plugins (`plugins/`)
//! - Modular `SKILL.md` agent skills (`skills/`)
//! - Inbound & outbound webhooks (`webhooks`)
//! - MCP server diagnostics & resource scope helpers

pub mod plugins;
pub mod skills;
pub mod webhooks;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use self::plugins::{
    discover_plugins, parse_plugin_wire_name, plugin_tool_declaration, run_script_plugin,
    scaffold_starter_plugin, DiscoveredPlugin, PluginExecResult, PluginRuntime,
};
use self::skills::{
    delete_skill, discover_skills, render_active_skills_prompt, save_skill, SkillRecord,
    DEFAULT_SKILLS_PROMPT_MAX_CHARS,
};
use self::webhooks::{
    send_outbound_webhook, InboundWebhookServer, InboundWebhookStatus, OutboundWebhook,
    OutboundWebhookResult,
};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedExtensionsState {
    #[serde(default)]
    plugin_enabled: HashMap<String, bool>,
    #[serde(default)]
    skill_enabled: HashMap<String, bool>,
    #[serde(default)]
    outbound_webhooks: Vec<OutboundWebhook>,
    #[serde(default)]
    inbound_token: Option<String>,
    #[serde(default = "default_true")]
    inbound_inject_to_live: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsOverview {
    pub plugins_dir: String,
    pub skills_dir: String,
    pub plugins: Vec<DiscoveredPlugin>,
    pub skills: Vec<SkillRecord>,
    pub outbound_webhooks: Vec<OutboundWebhook>,
    pub inbound_webhook: InboundWebhookStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerTestResult {
    pub ok: bool,
    pub server_name: String,
    pub latency_ms: u64,
    pub tools: Vec<McpToolSummary>,
    pub resources: Vec<crate::live::mcp::McpResource>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolSummary {
    pub name: String,
    pub description: String,
    pub read_only: bool,
}

pub struct ExtensionsManager {
    pub plugins_dir: PathBuf,
    pub skills_dir: PathBuf,
    state_path: PathBuf,
    state: Mutex<PersistedExtensionsState>,
    pub inbound: Arc<InboundWebhookServer>,
}

impl ExtensionsManager {
    pub fn new(data_dir: &Path) -> Self {
        let plugins_dir = data_dir.join("plugins");
        let skills_dir = data_dir.join("skills");
        let state_path = data_dir.join("extensions_state.json");
        let _ = std::fs::create_dir_all(&plugins_dir);
        let _ = std::fs::create_dir_all(&skills_dir);

        let mut persisted = std::fs::read_to_string(&state_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<PersistedExtensionsState>(&raw).ok())
            .unwrap_or_default();

        let token = persisted.inbound_token.clone().unwrap_or_else(|| {
            let fresh = format!("tempo_{}", uuid::Uuid::new_v4().simple());
            persisted.inbound_token = Some(fresh.clone());
            fresh
        });
        let inject = persisted.inbound_inject_to_live;

        let mgr = Self {
            plugins_dir,
            skills_dir,
            state_path,
            state: Mutex::new(persisted),
            inbound: Arc::new(InboundWebhookServer::new(token, inject)),
        };
        mgr.persist();
        mgr
    }

    fn persist(&self) {
        if let Ok(guard) = self.state.lock() {
            if let Ok(json) = serde_json::to_string_pretty(&*guard) {
                let _ = std::fs::write(&self.state_path, json);
            }
        }
    }

    pub fn list_plugins(&self) -> Vec<DiscoveredPlugin> {
        let enabled_map = self
            .state
            .lock()
            .map(|g| g.plugin_enabled.clone())
            .unwrap_or_default();
        discover_plugins(&self.plugins_dir, &enabled_map)
    }

    pub fn set_plugin_enabled(&self, id: &str, enabled: bool) -> Vec<DiscoveredPlugin> {
        if let Ok(mut guard) = self.state.lock() {
            guard.plugin_enabled.insert(id.to_string(), enabled);
        }
        self.persist();
        self.list_plugins()
    }

    pub fn list_skills(&self) -> Vec<SkillRecord> {
        let enabled_map = self
            .state
            .lock()
            .map(|g| g.skill_enabled.clone())
            .unwrap_or_default();
        discover_skills(&self.skills_dir, &enabled_map)
    }

    pub fn set_skill_enabled(&self, id: &str, enabled: bool) -> Vec<SkillRecord> {
        if let Ok(mut guard) = self.state.lock() {
            guard.skill_enabled.insert(id.to_string(), enabled);
        }
        self.persist();
        self.list_skills()
    }

    pub fn outbound_webhooks(&self) -> Vec<OutboundWebhook> {
        self.state
            .lock()
            .map(|g| g.outbound_webhooks.clone())
            .unwrap_or_default()
    }

    pub fn save_outbound_webhooks(&self, list: Vec<OutboundWebhook>) -> Vec<OutboundWebhook> {
        if let Ok(mut guard) = self.state.lock() {
            guard.outbound_webhooks = list.clone();
        }
        self.persist();
        list
    }

    pub fn overview(&self) -> ExtensionsOverview {
        ExtensionsOverview {
            plugins_dir: self.plugins_dir.to_string_lossy().to_string(),
            skills_dir: self.skills_dir.to_string_lossy().to_string(),
            plugins: self.list_plugins(),
            skills: self.list_skills(),
            outbound_webhooks: self.outbound_webhooks(),
            inbound_webhook: self.inbound.status(),
        }
    }

    /// Returns Gemini Live function declarations for all enabled plugins' tools.
    pub fn active_plugin_tool_declarations(&self) -> Vec<Value> {
        let mut decls = Vec::new();
        for plugin in self.list_plugins() {
            if !plugin.enabled || plugin.error.is_some() {
                continue;
            }
            for tool in &plugin.tools {
                decls.push(plugin_tool_declaration(&plugin, tool));
            }
        }
        decls
    }

    /// Returns a bounded prompt block describing all currently enabled `SKILL.md` skills.
    pub fn active_skills_prompt_section(&self) -> Option<String> {
        let skills = self.list_skills();
        render_active_skills_prompt(&skills, DEFAULT_SKILLS_PROMPT_MAX_CHARS)
    }

    /// Looks up a plugin & tool by Gemini wire name (`plugin__<id>__<tool>`).
    pub fn resolve_wire_tool(&self, wire_name: &str) -> Option<(DiscoveredPlugin, plugins::PluginToolDef)> {
        let (p_part, t_part) = parse_plugin_wire_name(wire_name)?;
        for plugin in self.list_plugins() {
            if !plugin.enabled || plugin.error.is_some() {
                continue;
            }
            if plugin.id.replace('-', "_") == p_part {
                if let Some(tool) = plugin
                    .tools
                    .iter()
                    .find(|t| t.name.replace('-', "_") == t_part)
                    .cloned()
                {
                    return Some((plugin, tool));
                }
            }
        }
        None
    }

    /// Executes a plugin tool (either isolated script runtime or outbound webhook plugin).
    pub async fn execute_plugin_tool(
        &self,
        plugin_id: &str,
        tool_name: &str,
        args: Value,
    ) -> PluginExecResult {
        let Some(plugin) = self
            .list_plugins()
            .into_iter()
            .find(|p| p.id == plugin_id)
        else {
            return PluginExecResult {
                ok: false,
                plugin_id: plugin_id.to_string(),
                tool_name: tool_name.to_string(),
                duration_ms: 0,
                output: Value::Null,
                stderr: None,
                error: Some(format!("Plugin '{plugin_id}' not found")),
            };
        };

        if plugin.runtime == PluginRuntime::Webhook {
            let started = Instant::now();
            let url = plugin.webhook_url.clone().unwrap_or_default();
            let secret = std::fs::read_to_string(Path::new(&plugin.dir).join("plugin.json"))
                .ok()
                .and_then(|raw| serde_json::from_str::<plugins::PluginManifest>(&raw).ok())
                .and_then(|m| m.webhook_secret);
            let res = send_outbound_webhook(
                &url,
                &format!("plugin.{}.{}", plugin.id, tool_name),
                &args,
                secret.as_deref(),
                plugin.timeout_ms,
            )
            .await;
            return PluginExecResult {
                ok: res.ok,
                plugin_id: plugin.id,
                tool_name: tool_name.to_string(),
                duration_ms: started.elapsed().as_millis() as u64,
                output: serde_json::from_str(&res.body).unwrap_or(Value::String(res.body)),
                stderr: None,
                error: res.error,
            };
        }

        let tool_owned = tool_name.to_string();
        tokio::task::spawn_blocking(move || run_script_plugin(&plugin, &tool_owned, &args))
            .await
            .unwrap_or_else(|e| PluginExecResult {
                ok: false,
                plugin_id: plugin_id.to_string(),
                tool_name: tool_name.to_string(),
                duration_ms: 0,
                output: Value::Null,
                stderr: None,
                error: Some(format!("plugin_worker_panicked: {e}")),
            })
    }
}

// ---------------------------------------------------------------------------
// Tauri IPC Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn ext_overview(mgr: State<'_, ExtensionsManager>) -> ExtensionsOverview {
    mgr.overview()
}

#[tauri::command]
pub fn ext_set_plugin_enabled(
    mgr: State<'_, ExtensionsManager>,
    id: String,
    enabled: bool,
) -> Vec<DiscoveredPlugin> {
    mgr.set_plugin_enabled(&id, enabled)
}

#[tauri::command]
pub fn ext_scaffold_plugin(
    mgr: State<'_, ExtensionsManager>,
    id: String,
    name: String,
    runtime: PluginRuntime,
) -> Result<Vec<DiscoveredPlugin>, String> {
    scaffold_starter_plugin(&mgr.plugins_dir, &id, &name, runtime)?;
    Ok(mgr.list_plugins())
}

#[tauri::command]
pub async fn ext_run_plugin_tool(
    mgr: State<'_, ExtensionsManager>,
    plugin_id: String,
    tool_name: String,
    args: Option<Value>,
) -> Result<PluginExecResult, String> {
    Ok(mgr
        .execute_plugin_tool(&plugin_id, &tool_name, args.unwrap_or(serde_json::json!({})))
        .await)
}

#[tauri::command]
pub fn ext_set_skill_enabled(
    mgr: State<'_, ExtensionsManager>,
    id: String,
    enabled: bool,
) -> Vec<SkillRecord> {
    mgr.set_skill_enabled(&id, enabled)
}

#[tauri::command]
pub fn ext_save_skill(
    mgr: State<'_, ExtensionsManager>,
    id: String,
    name: String,
    description: String,
    triggers: Vec<String>,
    instructions: String,
) -> Result<Vec<SkillRecord>, String> {
    save_skill(&mgr.skills_dir, &id, &name, &description, &triggers, &instructions)?;
    Ok(mgr.list_skills())
}

#[tauri::command]
pub fn ext_delete_skill(
    mgr: State<'_, ExtensionsManager>,
    id: String,
) -> Result<Vec<SkillRecord>, String> {
    delete_skill(&mgr.skills_dir, &id)?;
    Ok(mgr.list_skills())
}

#[tauri::command]
pub fn ext_save_outbound_webhooks(
    mgr: State<'_, ExtensionsManager>,
    webhooks: Vec<OutboundWebhook>,
) -> Vec<OutboundWebhook> {
    mgr.save_outbound_webhooks(webhooks)
}

#[tauri::command]
pub async fn ext_send_webhook(
    url: String,
    event: String,
    payload: Option<Value>,
    secret: Option<String>,
) -> OutboundWebhookResult {
    send_outbound_webhook(
        &url,
        &event,
        &payload.unwrap_or(serde_json::json!({})),
        secret.as_deref(),
        10_000,
    )
    .await
}

#[tauri::command]
pub async fn ext_start_inbound_webhook(
    app: AppHandle,
    mgr: State<'_, ExtensionsManager>,
    port: Option<u16>,
    inject_to_live: Option<bool>,
) -> Result<InboundWebhookStatus, String> {
    if let Some(flag) = inject_to_live {
        mgr.inbound
            .inject_to_live
            .store(flag, std::sync::atomic::Ordering::SeqCst);
        if let Ok(mut guard) = mgr.state.lock() {
            guard.inbound_inject_to_live = flag;
        }
        mgr.persist();
    }

    let app_handle = app.clone();
    mgr.inbound
        .start(port, move |record| {
            let _ = app_handle.emit("ext://webhook-event", &record);
            if record.injected_to_live {
                if let Some(live) = app_handle.try_state::<crate::live::LiveManager>() {
                    if live.is_active() {
                        let summary = format!(
                            "[Входящий webhook '{}']: {}",
                            record.hook_id,
                            serde_json::to_string(&record.payload).unwrap_or_default()
                        );
                        let clipped: String = summary.chars().take(1200).collect();
                        let app_inner = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Some(live_mgr) = app_inner.try_state::<crate::live::LiveManager>() {
                                let _ = live_mgr.inject_context(clipped).await;
                            }
                        });
                    }
                }
            }
        })
        .await
}

#[tauri::command]
pub fn ext_stop_inbound_webhook(mgr: State<'_, ExtensionsManager>) -> InboundWebhookStatus {
    mgr.inbound.stop();
    mgr.inbound.status()
}

#[tauri::command]
pub fn ext_open_dir(
    app: AppHandle,
    mgr: State<'_, ExtensionsManager>,
    kind: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = match kind.as_str() {
        "skills" => &mgr.skills_dir,
        _ => &mgr.plugins_dir,
    };
    let _ = std::fs::create_dir_all(dir);
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("Failed to open directory: {e}"))
}

/// Spawns a configured MCP server, executes `initialize`, `tools/list`, and
/// best-effort `resources/list`, then terminates the temporary probe process cleanly.
#[tauri::command]
pub async fn ext_test_mcp_server(
    spec: crate::live::mcp::McpServerSpec,
) -> McpServerTestResult {
    let started = Instant::now();
    let server_name = spec.name.clone();
    let res = tokio::task::spawn_blocking(move || {
        let mut client =
            crate::live::mcp::McpClient::spawn_spec(&spec, Duration::from_secs(10))?;
        let tools = client.list_tools()?;
        let resources = client.list_resources().unwrap_or_default();
        client.close();
        Ok::<_, crate::live::mcp::McpError>((tools, resources))
    })
    .await;

    let latency_ms = started.elapsed().as_millis() as u64;
    match res {
        Ok(Ok((tools, resources))) => McpServerTestResult {
            ok: true,
            server_name,
            latency_ms,
            tools: tools
                .into_iter()
                .map(|t| McpToolSummary {
                    read_only: t.is_read_only(),
                    name: t.name,
                    description: t.description,
                })
                .collect(),
            resources,
            error: None,
        },
        Ok(Err(e)) => McpServerTestResult {
            ok: false,
            server_name,
            latency_ms,
            tools: vec![],
            resources: vec![],
            error: Some(e.to_string()),
        },
        Err(e) => McpServerTestResult {
            ok: false,
            server_name,
            latency_ms,
            tools: vec![],
            resources: vec![],
            error: Some(format!("mcp_probe_panicked: {e}")),
        },
    }
}
