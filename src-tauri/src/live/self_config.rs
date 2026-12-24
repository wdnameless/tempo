//! Autonomous agent self-configuration & self-improvement (Epic 3).
//!
//! Gives the Gemini Live operator direct, zero-Hermes control over its own
//! Tempo settings, `SKILL.md` skills, and MCP server fleet through the local
//! filesystem and Tauri backend — with fail-closed validation, pre-mutation
//! rollback snapshots, hot MCP tool refresh (`push_tool_update`), and
//! frontend preference sync (`live://config-updated`, `ext://skills-updated`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc;

use crate::extensions::skills::{save_skill, SkillRecord};
#[cfg(test)]
use crate::extensions::skills::discover_skills;
use crate::extensions::ExtensionsManager;

use super::checkpoints::{capture_skill_before, CheckpointPayload};
use super::commands::push_tool_update;
use super::fs_tools::is_sensitive_path;
use super::manager::LiveManager;
use super::mcp::{self, McpClient, McpServerSpec, McpSupervisor};
use super::types::{
    clamp_speech_rate, AccessLevel, ExecutorMode, ExecutorProvider, InterruptionMode, LiveSettings,
    OutboundMsg, VoiceTransport,
};

const MAX_SNAPSHOTS: usize = 30;
const MCP_PROBE_TIMEOUT: Duration = Duration::from_secs(25);

pub fn is_self_config_tool(name: &str) -> bool {
    matches!(
        name,
        "tempo_config_get"
            | "tempo_config_update"
            | "tempo_voices_list"
            | "tempo_switch_voice"
            | "tempo_set_speech_rate"
            | "tempo_set_vision"
            | "tempo_skill_list"
            | "tempo_skill_install"
            | "tempo_skill_toggle"
            | "tempo_skill_delete"
            | "tempo_skill_run"
            | "tempo_mcp_list"
            | "tempo_mcp_register"
            | "tempo_mcp_remove"
            | "tempo_mcp_test"
    )
}

pub fn is_self_config_write(name: &str) -> bool {
    matches!(
        name,
        "tempo_config_update"
            | "tempo_set_speech_rate"
            | "tempo_skill_install"
            | "tempo_skill_toggle"
            | "tempo_skill_delete"
            | "tempo_mcp_register"
            | "tempo_mcp_remove"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfConfigSnapshot {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub created_at_ms: u64,
    pub before: Value,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Persists a pre-mutation JSON snapshot in `checkpoints_dir`, keeping at most
/// `MAX_SNAPSHOTS` newest snapshots (foundation for Epic 2 state rollback).
pub fn write_snapshot(
    checkpoints_dir: &Path,
    kind: &str,
    label: &str,
    before: Value,
) -> Result<SelfConfigSnapshot, String> {
    std::fs::create_dir_all(checkpoints_dir)
        .map_err(|e| format!("checkpoint_dir_failed: {e}"))?;
    let ts = now_ms();
    let short_uuid = uuid::Uuid::new_v4().simple().to_string();
    let id = format!("snap_{ts}_{}", &short_uuid[..8]);
    let snap = SelfConfigSnapshot {
        id: id.clone(),
        kind: kind.to_string(),
        label: label.to_string(),
        created_at_ms: ts,
        before,
    };
    let path = checkpoints_dir.join(format!("{id}.json"));
    let body = serde_json::to_string_pretty(&snap)
        .map_err(|e| format!("checkpoint_serialize_failed: {e}"))?;
    std::fs::write(&path, body).map_err(|e| format!("checkpoint_write_failed: {e}"))?;

    // Trim oldest snapshots past the ring cap.
    if let Ok(rd) = std::fs::read_dir(checkpoints_dir) {
        let mut files: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
            .collect();
        if files.len() > MAX_SNAPSHOTS {
            files.sort();
            let drop_count = files.len() - MAX_SNAPSHOTS;
            for old in files.into_iter().take(drop_count) {
                let _ = std::fs::remove_file(old);
            }
        }
    }

    Ok(snap)
}

fn checkpoints_dir_for(app: &AppHandle) -> PathBuf {
    if let Some(ext) = app.try_state::<ExtensionsManager>() {
        if let Some(parent) = ext.skills_dir.parent() {
            return parent.join("checkpoints").join("self_config");
        }
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("tempo"))
        .join("checkpoints")
        .join("self_config")
}

/// Applies a validated self-config patch to `LiveSettings`. Refuses silent
/// `autoApprove` escalation (that bypass remains strictly user-toggled in UI).
pub fn apply_config_patch(settings: &mut LiveSettings, patch: &Value) -> Result<Vec<String>, String> {
    if patch.get("autoApprove").is_some() || patch.get("auto_approve").is_some() {
        return Err("auto_approve_ui_only".into());
    }

    let mut updated = Vec::new();
    if let Some(m) = patch.get("model").and_then(|v| v.as_str()).map(str::trim) {
        if m.is_empty() {
            return Err("empty_model".into());
        }
        settings.model = m.to_string();
        updated.push("model".into());
    }
    if let Some(v) = patch.get("voice").and_then(|v| v.as_str()).map(str::trim) {
        if v.is_empty() {
            return Err("empty_voice".into());
        }
        settings.voice = v.to_string();
        updated.push("voice".into());
    }
    if let Some(l) = patch.get("language").and_then(|v| v.as_str()).map(str::trim) {
        if l.is_empty() {
            return Err("empty_language".into());
        }
        settings.language = l.to_string();
        updated.push("language".into());
    }
    if let Some(vol) = patch
        .get("volume")
        .or_else(|| patch.get("agentVolume"))
        .and_then(|v| v.as_f64())
    {
        if !vol.is_finite() {
            return Err("invalid_volume".into());
        }
        settings.volume = (vol as f32).clamp(0.0, 1.5);
        updated.push("volume".into());
    }
    if let Some(rate) = patch
        .get("speechRate")
        .or_else(|| patch.get("speech_rate"))
        .or_else(|| patch.get("speed"))
        .and_then(|v| v.as_f64())
    {
        if !rate.is_finite() {
            return Err("invalid_speech_rate".into());
        }
        settings.speech_rate = clamp_speech_rate(rate as f32);
        updated.push("speechRate".into());
    }
    if let Some(al) = patch
        .get("accessLevel")
        .or_else(|| patch.get("access_level"))
        .and_then(|v| v.as_str())
    {
        settings.access_level = AccessLevel::parse(al)?;
        updated.push("accessLevel".into());
    }
    if let Some(ms) = patch
        .get("endpointingMs")
        .or_else(|| patch.get("endpointing_ms"))
        .and_then(|v| v.as_u64())
    {
        settings.endpointing_ms = ms.min(5000);
        updated.push("endpointingMs".into());
    }
    if let Some(im) = patch
        .get("interruptionMode")
        .or_else(|| patch.get("interruption_mode"))
        .and_then(|v| v.as_str())
    {
        settings.interruption_mode = InterruptionMode::parse(im)?;
        updated.push("interruptionMode".into());
    }
    if let Some(em) = patch
        .get("executorMode")
        .or_else(|| patch.get("executor_mode"))
        .and_then(|v| v.as_str())
    {
        settings.executor_mode = ExecutorMode::parse(em)?;
        updated.push("executorMode".into());
    }
    if let Some(ep) = patch
        .get("executorProvider")
        .or_else(|| patch.get("executor_provider"))
        .and_then(|v| v.as_str())
    {
        settings.executor_provider = ExecutorProvider::parse(ep)?;
        updated.push("executorProvider".into());
    }
    if let Some(url) = patch
        .get("executorBaseUrl")
        .or_else(|| patch.get("executor_base_url"))
        .and_then(|v| v.as_str())
        .map(str::trim)
    {
        if !url.is_empty() {
            settings.executor_base_url = url.to_string();
            updated.push("executorBaseUrl".into());
        }
    }
    if let Some(m) = patch
        .get("executorModel")
        .or_else(|| patch.get("executor_model"))
        .and_then(|v| v.as_str())
        .map(str::trim)
    {
        if m.is_empty() {
            return Err("empty_executor_model".into());
        }
        settings.executor_model = m.to_string();
        updated.push("executorModel".into());
    }
    if let Some(vad) = patch
        .get("vadSilenceMs")
        .or_else(|| patch.get("vad_silence_ms"))
        .and_then(|v| v.as_u64())
    {
        settings.vad_silence_ms = (vad as u32).clamp(300, 3000);
        updated.push("vadSilenceMs".into());
    }
    for (camel, snake, target) in [
        ("frameDedup", "frame_dedup", &mut settings.frame_dedup),
        ("postActionScreenshot", "post_action_screenshot", &mut settings.post_action_screenshot),
        ("takeoverGuard", "takeover_guard", &mut settings.takeover_guard),
        ("smoothMouse", "smooth_mouse", &mut settings.smooth_mouse),
        ("parkWindowOnClick", "park_window_on_click", &mut settings.park_window_on_click),
        ("ocrGrounding", "ocr_grounding", &mut settings.ocr_grounding),
        ("fastLocalCommands", "fast_local_commands", &mut settings.fast_local_commands),
        ("speechGatedVision", "speech_gated_vision", &mut settings.speech_gated_vision),
        ("globalEscapeStop", "global_escape_stop", &mut settings.global_escape_stop),
        ("autoOpenHud", "auto_open_hud", &mut settings.auto_open_hud),
        ("hindsightEnabled", "hindsight_enabled", &mut settings.hindsight_enabled),
        ("hindsightAutoRecall", "hindsight_auto_recall", &mut settings.hindsight_auto_recall),
        ("hindsightAutoRetain", "hindsight_auto_retain", &mut settings.hindsight_auto_retain),
        ("headphonesMode", "headphones_mode", &mut settings.headphones_mode),
    ] {
        if let Some(b) = patch.get(camel).or_else(|| patch.get(snake)).and_then(|v| v.as_bool()) {
            *target = b;
            updated.push(camel.into());
        }
    }
    if let Some(vt) = patch
        .get("voiceTransport")
        .or_else(|| patch.get("voice_transport"))
        .and_then(|v| v.as_str())
    {
        settings.voice_transport = VoiceTransport::parse(vt)?;
        updated.push("voiceTransport".into());
    }
    if let Some(cp) = patch
        .get("coderProvider")
        .or_else(|| patch.get("coder_provider"))
        .and_then(|v| v.as_str())
        .map(str::trim)
    {
        settings.coder_provider = cp.to_string();
        updated.push("coderProvider".into());
    }
    if let Some(cm) = patch
        .get("coderModel")
        .or_else(|| patch.get("coder_model"))
        .and_then(|v| v.as_str())
        .map(str::trim)
    {
        settings.coder_model = cm.to_string();
        updated.push("coderModel".into());
    }
    if let Some(ci) = patch
        .get("customInstructions")
        .or_else(|| patch.get("custom_instructions"))
        .and_then(|v| v.as_str())
    {
        settings.custom_instructions = ci.chars().take(3000).collect();
        updated.push("customInstructions".into());
    }
    if let Some(url) = patch
        .get("hindsightBaseUrl")
        .or_else(|| patch.get("hindsight_base_url"))
        .and_then(|v| v.as_str())
        .map(str::trim)
    {
        settings.hindsight_base_url = url.to_string();
        updated.push("hindsightBaseUrl".into());
    }
    if let Some(bank) = patch
        .get("hindsightBankId")
        .or_else(|| patch.get("hindsight_bank_id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
    {
        super::memory::validate_bank_id(bank)?;
        settings.hindsight_bank_id = bank.to_string();
        updated.push("hindsightBankId".into());
    }

    if updated.is_empty() {
        return Err("no_valid_config_fields".into());
    }
    Ok(updated)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledSkillInfo {
    pub id: String,
    pub path: String,
    pub imported_from: Option<String>,
}

/// Installs or overwrites `<skills_dir>/<id>/SKILL.md` either from inline
/// `instructions` or by importing a local markdown file (`source_path`).
pub fn install_skill_from_args(skills_dir: &Path, args: &Value) -> Result<InstalledSkillInfo, String> {
    let id = args
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing_skill_id".to_string())?;

    let source_path = args
        .get("source_path")
        .or_else(|| args.get("sourcePath"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let name_arg = args
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let desc_arg = args
        .get("description")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    let triggers: Vec<String> = args
        .get("triggers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let (instructions, imported_from) = if let Some(src) = source_path {
        let p = Path::new(src);
        if is_sensitive_path(p) {
            return Err("sensitive_file_blocked".into());
        }
        if !p.is_file() {
            return Err(format!("source_file_not_found: {src}"));
        }
        let raw = std::fs::read_to_string(p).map_err(|e| format!("source_read_failed: {e}"))?;
        if raw.trim().is_empty() {
            return Err("empty_source_file".into());
        }
        // If the source already has YAML frontmatter and no explicit overrides
        // were given, preserve it verbatim in `<skills_dir>/<id>/SKILL.md`.
        let trimmed = raw.trim_start_matches('\u{feff}');
        if trimmed.starts_with("---") && name_arg.is_none() && desc_arg.is_empty() && triggers.is_empty() {
            let clean_id = crate::extensions::plugins::sanitize_ident(id)
                .ok_or_else(|| "invalid_skill_id".to_string())?;
            let skill_dir = skills_dir.join(&clean_id);
            std::fs::create_dir_all(&skill_dir)
                .map_err(|e| format!("Failed to create skill directory: {e}"))?;
            let md_path = skill_dir.join("SKILL.md");
            std::fs::write(&md_path, trimmed)
                .map_err(|e| format!("Failed to write SKILL.md: {e}"))?;
            return Ok(InstalledSkillInfo {
                id: clean_id,
                path: md_path.to_string_lossy().to_string(),
                imported_from: Some(src.to_string()),
            });
        }
        (raw, Some(src.to_string()))
    } else {
        let body = args
            .get("instructions")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "missing_instructions_or_source_path".to_string())?;
        (body.to_string(), None)
    };

    let display_name = name_arg.unwrap_or(id);
    let md_path = save_skill(skills_dir, id, display_name, desc_arg, &triggers, &instructions)?;
    let clean_id = crate::extensions::plugins::sanitize_ident(id).unwrap_or_else(|| id.to_string());
    Ok(InstalledSkillInfo {
        id: clean_id,
        path: md_path.to_string_lossy().to_string(),
        imported_from,
    })
}

/// Validates and constructs an `McpServerSpec` from tool arguments.
pub fn parse_mcp_spec_from_args(args: &Value) -> Result<McpServerSpec, String> {
    let name = args
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing_server_name".to_string())?;
    if name.contains("__") {
        return Err("invalid_mcp_server_name_double_underscore".into());
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("invalid_mcp_server_name_chars".into());
    }

    let program = args
        .get("program")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "missing_program".to_string())?;

    let cli_args: Vec<String> = args
        .get("args")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();

    let cwd = args
        .get("cwd")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    // Object form (stored configs, direct callers) plus KEY=VALUE array form.
    // The array exists because Gemini function schemas cannot express a
    // free-form string map, so the agent-facing declarations pass env as a
    // string list. Values keep everything after the first '=' verbatim.
    let mut env = HashMap::new();
    match args.get("env") {
        Some(Value::Object(obj)) => {
            for (k, v) in obj {
                if let Some(val) = v.as_str() {
                    if !k.trim().is_empty() {
                        env.insert(k.trim().to_string(), val.to_string());
                    }
                }
            }
        }
        Some(Value::Array(arr)) => {
            for item in arr.iter().filter_map(|x| x.as_str()) {
                if let Some((k, v)) = item.split_once('=') {
                    if !k.trim().is_empty() {
                        env.insert(k.trim().to_string(), v.to_string());
                    }
                }
            }
        }
        _ => {}
    }

    let read_only_tools: Vec<String> = args
        .get("readOnlyTools")
        .or_else(|| args.get("read_only_tools"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    Ok(McpServerSpec {
        name: name.to_string(),
        program: program.to_string(),
        args: cli_args,
        cwd,
        env,
        read_only_tools,
    })
}

/// Inserts or updates an MCP server entry inside `LiveSettings`.
/// Redacts all MCP server environment values before exposing config/servers to the LLM
/// so API tokens or credentials in `mcp_servers[].env` never leak into model context or logs.
pub(crate) fn redact_mcp_servers(servers: &[McpServerSpec]) -> Vec<McpServerSpec> {
    servers
        .iter()
        .map(|s| {
            let mut copy = s.clone();
            for val in copy.env.values_mut() {
                if !val.is_empty() {
                    *val = "[REDACTED]".into();
                }
            }
            copy
        })
        .collect()
}

/// Returns `true` if an existing server with the same name was replaced.
pub fn upsert_mcp_in_settings(settings: &mut LiveSettings, spec: McpServerSpec) -> bool {
    if let Some(existing) = settings.mcp_servers.iter_mut().find(|s| s.name == spec.name) {
        *existing = spec;
        true
    } else {
        settings.mcp_servers.push(spec);
        false
    }
}

/// Removes an MCP server entry by name from `LiveSettings`.
pub fn remove_mcp_from_settings(settings: &mut LiveSettings, name: &str) -> Option<McpServerSpec> {
    let idx = settings.mcp_servers.iter().position(|s| s.name == name)?;
    Some(settings.mcp_servers.remove(idx))
}

async fn probe_mcp_spec(spec: McpServerSpec) -> Result<(u64, Vec<mcp::McpTool>, Vec<mcp::McpResource>), String> {
    let started = Instant::now();
    let joined = tokio::time::timeout(
        MCP_PROBE_TIMEOUT,
        tokio::task::spawn_blocking(move || {
            let mut client = McpClient::spawn_spec(&spec, Duration::from_secs(10))?;
            let tools = client.list_tools()?;
            let resources = client.list_resources().unwrap_or_default();
            client.close();
            Ok::<_, mcp::McpError>((tools, resources))
        }),
    )
    .await;

    let latency_ms = started.elapsed().as_millis() as u64;
    match joined {
        Ok(Ok(Ok((tools, resources)))) => Ok((latency_ms, tools, resources)),
        Ok(Ok(Err(e))) => Err(e.to_string()),
        Ok(Err(_)) => Err("mcp_probe_panicked".into()),
        Err(_) => Err("mcp_probe_timeout".into()),
    }
}

fn save_checkpoint(
    app: &AppHandle,
    task_id: &str,
    name: &str,
    mut payload: CheckpointPayload,
    expected: Value,
) -> Result<String, String> {
    payload.seal()?;
    let mgr = app.state::<LiveManager>();
    let rec = mgr.checkpoints.insert(task_id, name, payload);
    mgr.task_ledger
        .attach_checkpoint(task_id, rec.id.clone(), Some(expected));
    Ok(rec.id)
}
fn ensure_current(current: &LiveSettings, before: &LiveSettings) -> Result<(), String> {
    if json!(current) != json!(before) {
        return Err("external_modification_detected".into());
    }
    Ok(())
}

/// Resolves an installed skill by id (exact) or display name
/// (case-insensitive) for `tempo_skill_run`.
fn resolve_skill<'a>(skills: &'a [SkillRecord], want: &str) -> Option<&'a SkillRecord> {
    skills
        .iter()
        .find(|s| s.id == want)
        .or_else(|| skills.iter().find(|s| s.name.eq_ignore_ascii_case(want)))
}

/// Executes any `tempo_config_*`, `tempo_skill_*`, or `tempo_mcp_*` tool call.
pub async fn execute_self_config_tool(
    app: &AppHandle,
    settings: &Arc<RwLock<LiveSettings>>,
    mcp: &Arc<StdMutex<McpSupervisor>>,
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    name: &str,
    args: &Value,
    task_id: &str,
) -> Result<Value, String> {
    match name {
        "tempo_config_get" => {
            let mut snap = settings.read().unwrap().clone();
            snap.mcp_servers = redact_mcp_servers(&snap.mcp_servers);
            let (skills_dir, plugins_dir, skills_count, enabled_skills) =
                if let Some(ext) = app.try_state::<ExtensionsManager>() {
                    let skills = ext.list_skills();
                    let enabled = skills.iter().filter(|s| s.enabled).count();
                    (
                        Some(ext.skills_dir.to_string_lossy().to_string()),
                        Some(ext.plugins_dir.to_string_lossy().to_string()),
                        skills.len(),
                        enabled,
                    )
                } else {
                    (None, None, 0, 0)
                };
            Ok(json!({
                "ok": true,
                "settings": snap,
                "skillsDir": skills_dir,
                "pluginsDir": plugins_dir,
                "skillsCount": skills_count,
                "enabledSkillsCount": enabled_skills,
            }))
        }

        "tempo_set_vision" => {
            use base64::Engine as _;
            let raw_mode = args
                .get("mode")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("continuous");
            let mode = match raw_mode.to_ascii_lowercase().as_str() {
                "off" | "false" | "disable" | "stop" => super::vision::VisionMode::Off,
                _ => super::vision::VisionMode::Continuous,
            };
            let mgr = app
                .try_state::<LiveManager>()
                .ok_or_else(|| "live_manager_unavailable".to_string())?;
            let epoch = mgr
                .gui_epoch
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                .saturating_add(1);
            {
                let mut vm = mgr.vision_mode.write().unwrap();
                *vm = mode;
            }
            if mode == super::vision::VisionMode::Off {
                *mgr.last_monitor.write().unwrap() = None;
                super::vision::drop_cached_frame();
            } else {
                mgr.vision_wake.notify_one();
            }
            mgr.emit_state();
            push_tool_update(&mgr).await;

            let mut frame_attached = false;
            if mode == super::vision::VisionMode::Continuous {
                let target_mon = *mgr.vision_target.read().unwrap();
                if let Ok(Ok(frame)) = tokio::task::spawn_blocking(move || {
                    super::vision::capture_frame_fresh(target_mon)
                })
                .await
                {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
                    *mgr.last_monitor.write().unwrap() = Some(frame.monitor);
                    if outbound_tx
                        .send(OutboundMsg::OneShotVideo(b64, epoch))
                        .await
                        .is_ok()
                    {
                        frame_attached = true;
                    }
                }
            }

            Ok(json!({
                "ok": true,
                "verified": true,
                "mode": if mode == super::vision::VisionMode::Continuous { "continuous" } else { "off" },
                "screenStreaming": mode == super::vision::VisionMode::Continuous,
                "frameAttached": frame_attached,
            }))
        }

        "tempo_set_speech_rate" => {
            let settings_before = settings.read().unwrap().clone();
            let raw_rate = args
                .get("rate")
                .or_else(|| args.get("speed"))
                .or_else(|| args.get("speechRate"))
                .or_else(|| args.get("speech_rate"));
            let delta = args.get("delta").and_then(Value::as_f64);
            let requested = if let Some(value) = raw_rate {
                if let Some(n) = value.as_f64() {
                    if !n.is_finite() {
                        return Err("invalid_speech_rate".into());
                    }
                    if args.get("relative").and_then(Value::as_bool).unwrap_or(false) {
                        settings_before.speech_rate as f64 + n
                    } else {
                        n
                    }
                } else if let Some(text) = value.as_str() {
                    let lower = text.trim().to_lowercase();
                    match lower.as_str() {
                        "faster" | "fast" | "быстрее" | "быстро" | "ускорься" => {
                            settings_before.speech_rate as f64 + 0.2
                        }
                        "slower" | "slow" | "медленнее" | "медленно" => {
                            settings_before.speech_rate as f64 - 0.2
                        }
                        "normal" | "default" | "обычно" | "обычная" | "сброс" | "reset" => 1.0,
                        other => other
                            .trim_end_matches('x')
                            .parse::<f64>()
                            .map_err(|_| "invalid_speech_rate".to_string())?,
                    }
                } else {
                    return Err("invalid_speech_rate".into());
                }
            } else if let Some(delta) = delta {
                if !delta.is_finite() {
                    return Err("invalid_speech_rate".into());
                }
                settings_before.speech_rate as f64 + delta
            } else {
                return Err("missing_speech_rate".into());
            };
            if !requested.is_finite() {
                return Err("invalid_speech_rate".into());
            }
            let rate = clamp_speech_rate(requested as f32);
            let before = serde_json::to_value(&settings_before).unwrap_or(Value::Null);
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "config",
                "tempo_set_speech_rate",
                before,
            )
            .ok()
            .map(|s| s.id);
            let next_settings = {
                let mut guard = settings.write().unwrap();
                ensure_current(&guard, &settings_before)?;
                guard.speech_rate = rate;
                guard.clone()
            };
            let checkpoint_id = save_checkpoint(
                app,
                task_id,
                name,
                CheckpointPayload::LiveConfig {
                    settings_before: Box::new(settings_before.clone()),
                },
                serde_json::to_value(&next_settings).map_err(|e| e.to_string())?,
            )?;
            let mut applied_live = false;
            if let Some(mgr) = app.try_state::<LiveManager>() {
                if let Some(sess) = mgr.inner.lock().await.as_ref() {
                    sess.playback.set_speed(rate);
                    applied_live = true;
                }
                mgr.emit_state();
                push_tool_update(&mgr).await;
            }
            let _ = app.emit("live://config-updated", &next_settings);
            Ok(json!({
                "ok": true,
                "verified": true,
                "speechRate": rate,
                "previousSpeechRate": settings_before.speech_rate,
                "appliedLive": applied_live,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
            }))
        }

        "tempo_voices_list" => {
            let current = settings.read().unwrap().clone();
            let query = args.get("query").and_then(Value::as_str);
            let gender = args.get("gender").and_then(Value::as_str);
            let language = args.get("language").and_then(Value::as_str);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(15)
                .clamp(1, 50);
            let (kind, catalog) = super::models::voices_for_model(&current.model).await;
            let total_available = catalog.len();
            let matches = super::models::search_voices(&catalog, query, gender, language, limit);
            Ok(json!({
                "ok": true,
                "model": current.model,
                "catalogKind": kind.as_str(),
                "currentVoice": current.voice,
                "totalAvailable": total_available,
                "returned": matches.len(),
                "voices": matches,
            }))
        }

        "tempo_switch_voice" => {
            let requested = args
                .get("voice")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if requested.is_empty() {
                return Err("missing_voice".into());
            }
            let settings_before = settings.read().unwrap().clone();
            let (kind, catalog) = super::models::voices_for_model(&settings_before.model).await;
            let canonical = match super::models::resolve_voice_for_model(
                &settings_before.model,
                requested,
                &catalog,
            ) {
                Ok(v) => v,
                Err((reason, suggestions)) => {
                    return Ok(json!({
                        "ok": false,
                        "error": reason,
                        "catalogKind": kind.as_str(),
                        "suggestions": suggestions,
                        "hint": "Вызови tempo_voices_list, чтобы подобрать доступный голос для текущей модели.",
                    }));
                }
            };
            if canonical == settings_before.voice {
                return Ok(json!({
                    "ok": true,
                    "voice": canonical,
                    "unchanged": true,
                    "message": "Этот голос уже активен.",
                }));
            }
            let before = serde_json::to_value(&settings_before).unwrap_or(Value::Null);
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "config",
                "tempo_switch_voice",
                before,
            )
            .ok()
            .map(|s| s.id);
            let mut next_settings = settings_before.clone();
            next_settings.voice = canonical.clone();
            {
                let mut guard = settings.write().unwrap();
                ensure_current(&guard, &settings_before)?;
                *guard = next_settings.clone();
            }
            let checkpoint_id = save_checkpoint(
                app,
                task_id,
                name,
                CheckpointPayload::LiveConfig {
                    settings_before: Box::new(settings_before.clone()),
                },
                serde_json::to_value(&next_settings).map_err(|e| e.to_string())?,
            )?;
            let _ = app.emit("live://config-updated", &next_settings);

            let mut hot_swapped = false;
            if next_settings.voice_transport != VoiceTransport::LocalStt
                && outbound_tx
                    .send(OutboundMsg::HotSwapVoice {
                        voice: canonical.clone(),
                        announce: true,
                        prev_voice: settings_before.voice.clone(),
                    })
                    .await
                    .is_ok()
            {
                hot_swapped = true;
            }
            Ok(json!({
                "ok": true,
                "voice": canonical,
                "previousVoice": settings_before.voice,
                "hotSwapped": hot_swapped,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
                "_skipToolResponse": hot_swapped,
            }))
        }

        "tempo_config_update" => {
            let settings_before = settings.read().unwrap().clone();
            let before = serde_json::to_value(&settings_before).unwrap_or(Value::Null);
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "config",
                "tempo_config_update",
                before,
            )
            .ok()
            .map(|s| s.id);
            let mut next_settings = settings_before.clone();
            let updated_fields = apply_config_patch(&mut next_settings, args)?;
            let voice_changed = updated_fields.iter().any(|f| f == "voice")
                && next_settings.voice != settings_before.voice;
            let model_changed = updated_fields.iter().any(|f| f == "model")
                && next_settings.model != settings_before.model;
            if voice_changed && !model_changed {
                let (_, catalog) = super::models::voices_for_model(&next_settings.model).await;
                if let Ok(canonical) = super::models::resolve_voice_for_model(
                    &next_settings.model,
                    &next_settings.voice,
                    &catalog,
                ) {
                    next_settings.voice = canonical;
                }
            }
            {
                let mut guard = settings.write().unwrap();
                ensure_current(&guard, &settings_before)?;
                *guard = next_settings.clone();
            }
            let checkpoint_id = save_checkpoint(app,task_id,name,CheckpointPayload::LiveConfig { settings_before: Box::new(settings_before.clone()) },serde_json::to_value(&next_settings).map_err(|e|e.to_string())?)?;

            let live_volume = updated_fields.iter().any(|f| f == "volume");
            let live_speed = updated_fields.iter().any(|f| f == "speechRate");
            if live_volume || live_speed {
                if let Some(mgr) = app.try_state::<LiveManager>() {
                    if let Some(sess) = mgr.inner.lock().await.as_ref() {
                        if live_volume {
                            sess.playback.set_volume(next_settings.volume);
                        }
                        if live_speed {
                            sess.playback.set_speed(next_settings.speech_rate);
                        }
                    }
                    mgr.emit_state();
            push_tool_update(&mgr).await;
                }
            }
            let _ = app.emit("live://config-updated", &next_settings);

            let mut hot_swapped = false;
            if voice_changed
                && !model_changed
                && next_settings.voice_transport != VoiceTransport::LocalStt
                && outbound_tx
                    .send(OutboundMsg::HotSwapVoice {
                        voice: next_settings.voice.clone(),
                        announce: true,
                        prev_voice: settings_before.voice.clone(),
                    })
                    .await
                    .is_ok()
            {
                hot_swapped = true;
            }
            Ok(json!({
                "ok": true,
                "updatedFields": updated_fields,
                "settings": next_settings,
                "hotSwappedVoice": hot_swapped,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
                "_skipToolResponse": hot_swapped,
            }))
        }

        "tempo_skill_list" => {
            let ext = app
                .try_state::<ExtensionsManager>()
                .ok_or_else(|| "extensions_manager_unavailable".to_string())?;
            let skills: Vec<Value> = ext
                .list_skills()
                .into_iter()
                .map(|s| {
                    json!({
                        "id": s.id,
                        "name": s.name,
                        "description": s.description,
                        "enabled": s.enabled,
                        "triggers": s.triggers,
                        "path": s.path,
                    })
                })
                .collect();
            Ok(json!({
                "ok": true,
                "skillsDir": ext.skills_dir.to_string_lossy(),
                "count": skills.len(),
                "skills": skills,
            }))
        }

        "tempo_skill_install" => {
            let ext = app
                .try_state::<ExtensionsManager>()
                .ok_or_else(|| "extensions_manager_unavailable".to_string())?;
            let id_raw = args.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
            let before_skill = ext
                .list_skills()
                .into_iter()
                .find(|s| s.id == id_raw);
            let enabled_before = before_skill.as_ref().map(|s| s.enabled).unwrap_or(false);
            let skill_chk_payload = capture_skill_before(&ext.skills_dir, id_raw, enabled_before, true)?;
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "skill",
                &format!("tempo_skill_install:{id_raw}"),
                serde_json::to_value(&before_skill).unwrap_or(Value::Null),
            )
            .ok()
            .map(|s| s.id);

            let installed = install_skill_from_args(&ext.skills_dir, args)?;
            let enable = args.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
            let skills = ext.set_skill_enabled(&installed.id, enable);
            let checkpoint_id = save_checkpoint(app,task_id,name,skill_chk_payload,json!(skills.iter().find(|s|s.id == installed.id).map(|s|s.enabled)))?;
            let _ = app.emit("ext://skills-updated", &skills);

            // Inject active skill context into the running Live session so the
            // agent can apply it right away without restarting the call.
            if enable {
                if let Some(rec) = skills.iter().find(|s| s.id == installed.id) {
                    let snippet: String = rec.instructions.chars().take(1200).collect();
                    let note = format!(
                        "[Система] Установлен и активирован скилл '{}' ({}):\n{}",
                        rec.name, rec.id, snippet
                    );
                    let _ = outbound_tx.send(OutboundMsg::ContextInject(note)).await;
                }
            }

            Ok(json!({
                "ok": true,
                "skill": installed,
                "enabled": enable,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
            }))
        }

        "tempo_skill_toggle" => {
            let ext = app
                .try_state::<ExtensionsManager>()
                .ok_or_else(|| "extensions_manager_unavailable".to_string())?;
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing_skill_id".to_string())?;
            let enabled = args
                .get("enabled")
                .and_then(|v| v.as_bool())
                .ok_or_else(|| "missing_enabled_bool".to_string())?;
            let existing = ext
                .list_skills()
                .into_iter()
                .find(|s| s.id == id)
                .ok_or_else(|| format!("skill_not_found: {id}"))?;
            let skill_chk_payload = capture_skill_before(&ext.skills_dir, id, existing.enabled, false)?;
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "skill",
                &format!("tempo_skill_toggle:{id}"),
                json!({ "id": id, "enabled": existing.enabled }),
            )
            .ok()
            .map(|s| s.id);
            let skills = ext.set_skill_enabled(id, enabled);
            let checkpoint_id = save_checkpoint(app,task_id,name,skill_chk_payload,json!(skills.iter().find(|s|s.id == id).map(|s|s.enabled)))?;
            let _ = app.emit("ext://skills-updated", &skills);
            Ok(json!({
                "ok": true,
                "id": id,
                "enabled": enabled,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
            }))
        }

        "tempo_skill_delete" => {
            let ext = app
                .try_state::<ExtensionsManager>()
                .ok_or_else(|| "extensions_manager_unavailable".to_string())?;
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing_skill_id".to_string())?;
            let before_skill = ext.list_skills().into_iter().find(|s| s.id == id);
            let enabled_before = before_skill.as_ref().map(|s| s.enabled).unwrap_or(true);
            let skill_chk_payload = capture_skill_before(&ext.skills_dir, id, enabled_before, false)?;
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "skill",
                &format!("tempo_skill_delete:{id}"),
                serde_json::to_value(&before_skill).unwrap_or(Value::Null),
            )
            .ok()
            .map(|s| s.id);
            // Only delete the captured markdown, never adjacent scripts or assets.
            let path = &before_skill.as_ref().ok_or("skill_not_found")?.path;
            std::fs::remove_file(path).map_err(|e|e.to_string())?;
            let skills = ext.list_skills();
            let checkpoint_id = save_checkpoint(app,task_id,name,skill_chk_payload,json!(skills.iter().find(|s|s.id == id).map(|s|s.enabled)))?;
            let _ = app.emit("ext://skills-updated", &skills);
            Ok(json!({
                "ok": true,
                "deleted": id,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
            }))
        }

        "tempo_skill_run" => {
            let ext = app
                .try_state::<ExtensionsManager>()
                .ok_or_else(|| "extensions_manager_unavailable".to_string())?;
            let want = args
                .get("skill")
                .or_else(|| args.get("id"))
                .or_else(|| args.get("name"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing_skill_id_or_name".to_string())?;
            let task = args
                .get("task")
                .or_else(|| args.get("input"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("")
                .to_string();
            let skills = ext.list_skills();
            let found = resolve_skill(&skills, want);
            let Some(skill) = found else {
                let available: Vec<String> = skills
                    .iter()
                    .filter(|s| s.enabled)
                    .map(|s| s.id.clone())
                    .collect();
                return Ok(json!({
                    "ok": false,
                    "error": format!("skill_not_found: {want}"),
                    "availableSkills": available,
                    "hint": "Установи скилл через tempo_skill_install, затем повтори вызов.",
                }));
            };
            if !skill.enabled {
                return Ok(json!({
                    "ok": false,
                    "error": format!("skill_disabled: {}", skill.id),
                    "hint": "Включи скилл через tempo_skill_toggle, затем повтори вызов.",
                }));
            }
            // Voice sessions have bounded context: inline the head, point at
            // the file for the rest (the model reads it with fs_read_file).
            const INLINE_LIMIT: usize = 12_000;
            let truncated = skill.instructions.len() > INLINE_LIMIT;
            let inline: String = skill.instructions.chars().take(INLINE_LIMIT).collect();
            Ok(json!({
                "ok": true,
                "id": skill.id,
                "name": skill.name,
                "description": skill.description,
                "triggers": skill.triggers,
                "skillFile": skill.path,
                "truncated": truncated,
                "task": task,
                "instructions": inline,
                "directive": "Это активный скилл Tempo. Следуй его инструкциям СЕЙЧАС, используя свои инструменты (shell, файлы, web). Не пересказывай инструкцию — выполни задачу и верни результат по контракту скилла.",
            }))
        }

        "tempo_mcp_list" => {
            let servers = redact_mcp_servers(&settings.read().unwrap().mcp_servers);
            let (discovered, status_map): (Vec<String>, serde_json::Map<String, Value>) = app
                .try_state::<LiveManager>()
                .map(|mgr| {
                    let mut names: Vec<String> = mgr.mcp_tools.read().unwrap().keys().cloned().collect();
                    names.sort();
                    let mut st = serde_json::Map::new();
                    for (srv, res) in mgr.mcp_status.read().unwrap().iter() {
                        match res {
                            Ok(tools) => {
                                st.insert(srv.clone(), json!({ "ok": true, "toolCount": tools.len(), "tools": tools }));
                            }
                            Err(err) => {
                                st.insert(srv.clone(), json!({ "ok": false, "error": err }));
                            }
                        }
                    }
                    (names, st)
                })
                .unwrap_or_default();
            Ok(json!({
                "ok": true,
                "servers": servers,
                "discoveredTools": discovered,
                "mcpStatus": status_map,
            }))
        }

        "tempo_mcp_test" => {
            let spec = if args.get("program").and_then(|v| v.as_str()).is_some() {
                parse_mcp_spec_from_args(args)?
            } else {
                let target_name = args
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "missing_server_name_or_program".to_string())?;
                settings
                    .read()
                    .unwrap()
                    .mcp_servers
                    .iter()
                    .find(|s| s.name == target_name)
                    .cloned()
                    .ok_or_else(|| format!("mcp_server_not_found: {target_name}"))?
            };

            let (latency_ms, tools, resources) = probe_mcp_spec(spec.clone()).await?;
            let tool_summaries: Vec<Value> = tools
                .iter()
                .map(|t| {
                    json!({
                        "name": t.name,
                        "wireName": format!("mcp__{}__{}", spec.name, t.name),
                        "readOnly": t.is_read_only() || spec.read_only_tools.iter().any(|r| r == &t.name),
                        "description": t.description.chars().take(160).collect::<String>(),
                    })
                })
                .collect();
            Ok(json!({
                "ok": true,
                "server": spec.name,
                "latencyMs": latency_ms,
                "toolCount": tool_summaries.len(),
                "tools": tool_summaries,
                "resourceCount": resources.len(),
            }))
        }

        "tempo_mcp_register" => {
            let spec = parse_mcp_spec_from_args(args)?;
            let test_first = args
                .get("test_first")
                .or_else(|| args.get("testFirst"))
                .and_then(|v| v.as_bool())
                .unwrap_or(true);

            let probed_tools = if test_first {
                let (latency_ms, tools, _resources) = probe_mcp_spec(spec.clone()).await?;
                Some((latency_ms, tools))
            } else {
                None
            };

            let settings_before = settings.read().unwrap().clone();
            let before = serde_json::to_value(&settings_before.mcp_servers).unwrap_or(Value::Null);
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "mcp",
                &format!("tempo_mcp_register:{}", spec.name),
                before,
            )
            .ok()
            .map(|s| s.id);

            let (replaced, next_settings) = {
                let mut guard = settings.write().unwrap();
                ensure_current(&guard, &settings_before)?;
                let was_existing = upsert_mcp_in_settings(&mut guard, spec.clone());
                (was_existing, guard.clone())
            };
            let checkpoint_id = save_checkpoint(app,task_id,name,CheckpointPayload::LiveConfig { settings_before: Box::new(settings_before) },serde_json::to_value(&next_settings).map_err(|e|e.to_string())?)?;

            // Hot-register in supervisor without disturbing sibling servers.
            {
                let mut sup = mcp.lock().unwrap();
                sup.upsert_server(spec.clone());
                if let Some((_, ref tools)) = probed_tools {
                    sup.record_discovered_tools(&spec.name, tools);
                }
            }

            let mut registered_tool_names: Vec<String> = Vec::new();
            if let Some(mgr) = app.try_state::<LiveManager>() {
                let prefix = format!("mcp__{}__", spec.name);
                {
                    let mut map = mgr.mcp_tools.write().unwrap();
                    map.retain(|k, _| !k.starts_with(&prefix));
                    if let Some((_, ref tools)) = probed_tools {
                        for tool in tools {
                            let decl = mcp::mcp_tool_declaration(&spec.name, tool);
                            if let Some(wire) = decl.get("name").and_then(|n| n.as_str()) {
                                registered_tool_names.push(wire.to_string());
                                map.insert(wire.to_string(), decl);
                            }
                        }
                    }
                }
                push_tool_update(&mgr).await;
            }

            let _ = app.emit("live://config-updated", &next_settings);
            Ok(json!({
                "ok": true,
                "server": spec.name,
                "replaced": replaced,
                "hotReloaded": true,
                "probeLatencyMs": probed_tools.as_ref().map(|(ms, _)| *ms),
                "discoveredTools": registered_tool_names,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
            }))
        }

        "tempo_mcp_remove" => {
            let target = args
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "missing_server_name".to_string())?;

            let settings_before = settings.read().unwrap().clone();
            let before = serde_json::to_value(&settings_before.mcp_servers).unwrap_or(Value::Null);
            let snapshot_id = write_snapshot(
                &checkpoints_dir_for(app),
                "mcp",
                &format!("tempo_mcp_remove:{target}"),
                before,
            )
            .ok()
            .map(|s| s.id);

            let (removed, next_settings) = {
                let mut guard = settings.write().unwrap();
                ensure_current(&guard, &settings_before)?;
                let prev = remove_mcp_from_settings(&mut guard, target);
                (prev, guard.clone())
            };
            if removed.is_none() {
                return Err(format!("mcp_server_not_found: {target}"));
            }

            let checkpoint_id = save_checkpoint(app,task_id,name,CheckpointPayload::LiveConfig { settings_before: Box::new(settings_before) },serde_json::to_value(&next_settings).map_err(|e|e.to_string())?)?;
            mcp.lock().unwrap().remove_server(target);
            if let Some(mgr) = app.try_state::<LiveManager>() {
                let prefix = format!("mcp__{target}__");
                mgr.mcp_tools.write().unwrap().retain(|k, _| !k.starts_with(&prefix));
                push_tool_update(&mgr).await;
            }

            let _ = app.emit("live://config-updated", &next_settings);
            Ok(json!({
                "ok": true,
                "removed": target,
                "snapshotId": snapshot_id,
                "checkpointId": checkpoint_id,
            }))
        }

        _ => Err(format!("unknown_self_config_tool: {name}")),
    }
}

/// Lists all saved skills directly from a directory (helper for unit tests).
#[cfg(test)]
fn list_skills_in(dir: &Path) -> Vec<crate::extensions::skills::SkillRecord> {
    discover_skills(dir, &HashMap::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn config_patch_updates_allowed_fields_and_blocks_auto_approve_escalation() {
        let mut s = LiveSettings::default();
        let fields = apply_config_patch(
            &mut s,
            &json!({
                "voice": "Kore",
                "language": "en-US",
                "accessLevel": "full",
                "endpointingMs": 1200,
                "interruptionMode": "local",
                "volume": 1.25,
                "speechRate": 1.2
            }),
        )
        .unwrap();
        assert_eq!(s.voice, "Kore");
        assert_eq!(s.language, "en-US");
        assert_eq!(s.access_level, AccessLevel::Full);
        assert_eq!(s.endpointing_ms, 1200);
        assert_eq!(s.interruption_mode, InterruptionMode::Local);
        assert!((s.volume - 1.25).abs() < 0.001);
        assert!((s.speech_rate - 1.2).abs() < 0.001);
        assert_eq!(fields.len(), 7);

        // Silent self-escalation of autoApprove must fail closed.
        let err = apply_config_patch(&mut s, &json!({ "autoApprove": true })).unwrap_err();
        assert_eq!(err, "auto_approve_ui_only");
        assert!(!s.auto_approve);
    }

    #[test]
    fn skill_install_inline_and_file_import_with_secret_guard() {
        let dir = tempdir().unwrap();
        let skills_dir = dir.path().join("skills");

        // Inline installation
        let res = install_skill_from_args(
            &skills_dir,
            &json!({
                "id": "code-review",
                "name": "Code Review",
                "description": "Checks diffs carefully",
                "triggers": ["review", "diff"],
                "instructions": "Always inspect error handling and tests."
            }),
        )
        .unwrap();
        assert_eq!(res.id, "code-review");
        assert!(Path::new(&res.path).is_file());

        let found = list_skills_in(&skills_dir);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "Code Review");
        assert!(found[0].instructions.contains("error handling"));

        // Local file import preserving frontmatter
        let ext_md = dir.path().join("imported.md");
        std::fs::write(
            &ext_md,
            "---\nname: Git Audit\ndescription: Audits git history\ntriggers: [git, audit]\n---\n\nCheck git log first.\n",
        )
        .unwrap();
        let imported = install_skill_from_args(
            &skills_dir,
            &json!({
                "id": "git-audit",
                "source_path": ext_md.to_string_lossy()
            }),
        )
        .unwrap();
        assert_eq!(imported.id, "git-audit");
        assert!(imported.imported_from.is_some());
        let all = list_skills_in(&skills_dir);
        assert_eq!(all.len(), 2);
        assert!(all.iter().any(|s| s.id == "git-audit" && s.name == "Git Audit"));

        // Sensitive file import is blocked
        let secret = dir.path().join(".env");
        std::fs::write(&secret, "SECRET=123\n").unwrap();
        let err = install_skill_from_args(
            &skills_dir,
            &json!({ "id": "leak", "source_path": secret.to_string_lossy() }),
        )
        .unwrap_err();
        assert_eq!(err, "sensitive_file_blocked");
    }

    #[test]
    fn mcp_spec_validation_upsert_and_remove() {
        let spec = parse_mcp_spec_from_args(&json!({
            "name": "git_local",
            "program": "uvx",
            "args": ["mcp-server-git", "--repository", "D:/WORK/TEMPO"],
            "cwd": "D:/WORK/TEMPO",
            "env": { "PYTHONUTF8": "1" },
            "readOnlyTools": ["git_status", "git_diff"]
        }))
        .unwrap();
        assert_eq!(spec.name, "git_local");
        assert_eq!(spec.read_only_tools, vec!["git_status", "git_diff"]);

        // KEY=VALUE array form for agent calls (Gemini schemas lack free-form maps)
        let arr_spec = parse_mcp_spec_from_args(&json!({
            "name": "obsidian",
            "program": "npx",
            "args": ["-y", "mcp-obsidian"],
            "env": ["OBSIDIAN_API_KEY=secret", "VERBOSE=1", "  SPACED = kept verbatim ", "NOEQUALS"]
        }))
        .unwrap();
        assert_eq!(arr_spec.env.get("OBSIDIAN_API_KEY").map(String::as_str), Some("secret"));
        assert_eq!(arr_spec.env.get("VERBOSE").map(String::as_str), Some("1"));
        assert_eq!(arr_spec.env.get("SPACED").map(String::as_str), Some(" kept verbatim "));
        assert!(!arr_spec.env.contains_key("NOEQUALS"));

        // Double underscore corrupts wire name mcp__<server>__<tool>
        assert!(parse_mcp_spec_from_args(&json!({
            "name": "bad__srv",
            "program": "node"
        }))
        .is_err());

        let mut settings = LiveSettings::default();
        assert!(!upsert_mcp_in_settings(&mut settings, spec.clone()));
        assert_eq!(settings.mcp_servers.len(), 1);
        assert!(upsert_mcp_in_settings(&mut settings, spec));
        assert_eq!(settings.mcp_servers.len(), 1);
        assert!(remove_mcp_from_settings(&mut settings, "git_local").is_some());
        assert!(settings.mcp_servers.is_empty());
    }

    #[test]
    fn redact_mcp_servers_masks_synthetic_env_secrets() {
        let mut env = HashMap::new();
        env.insert("API_TOKEN".into(), "sk-synthetic-secret-99999".into());
        let spec = McpServerSpec {
            name: "demo".into(),
            program: "npx".into(),
            args: vec![],
            cwd: None,
            env,
            read_only_tools: vec![],
        };
        let redacted = redact_mcp_servers(&[spec]);
        assert_eq!(redacted[0].env.get("API_TOKEN").map(String::as_str), Some("[REDACTED]"));
        let serialized = serde_json::to_string(&redacted).unwrap();
        assert!(!serialized.contains("sk-synthetic-secret-99999"));
    }

    #[test]
    fn skill_run_resolves_by_id_or_name_case_insensitive() {
        let skills = vec![
            SkillRecord {
                id: "last30days".into(),
                name: "Last 30 Days".into(),
                description: "d".into(),
                path: "/tmp/x/SKILL.md".into(),
                enabled: true,
                triggers: vec![],
                instructions: "body".into(),
                updated_at_ms: 0,
            },
        ];
        assert_eq!(resolve_skill(&skills, "last30days").unwrap().id, "last30days");
        assert_eq!(resolve_skill(&skills, "Last 30 Days").unwrap().id, "last30days");
        assert_eq!(resolve_skill(&skills, "LAST 30 DAYS").unwrap().id, "last30days");
        assert!(resolve_skill(&skills, "nope").is_none());
        assert!(resolve_skill(&[], "last30days").is_none());
    }

    #[test]
    fn snapshot_ring_caps_at_max_snapshots() {
        let dir = tempdir().unwrap();
        for i in 0..(MAX_SNAPSHOTS + 5) {
            let snap = write_snapshot(dir.path(), "config", &format!("edit-{i}"), json!({ "i": i }))
                .unwrap();
            assert!(snap.id.starts_with("snap_"));
        }
        let count = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("json"))
            .count();
        assert_eq!(count, MAX_SNAPSHOTS);
    }
}
