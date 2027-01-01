//! A single gate for Live calls and IPC tasks. Dependencies and user approval
//! resolve on the worker, never on the websocket reader.
use super::checkpoints::{self, CheckpointPayload};
use super::session::FunctionCall;
use super::task_ledger::{
    emit_task_updated, emit_tasks_updated, AgentTaskKind as Kind, AgentTaskRecord,
    AgentTaskStatus as Status, NewTaskInput,
};
use super::types::{
    bound_text, emit_job, route_tool_call, AccessLevel, LiveJobEvent, LiveJobKind, LiveJobRecord,
    LiveJobStatus, OutboundMsg,
};
use super::{
    desktop_act, dispatch, fs_tools, git_tools, hermes, mcp, obsidian, paseo, planner,
    self_config, LiveManager,
};
use serde_json::{json, Value};
use std::sync::{atomic::AtomicBool, Arc};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc;

pub(super) fn cancellable(name: Option<&str>) -> bool {
    matches!(name, Some("os_shell" | "os_server" | "smart_agent_run"))
}

pub(super) fn kind(name: &str) -> Option<Kind> {
    Some(match name {
        "os_shell" | "os_server" | "desktop_act" => Kind::Shell,
        "obsidian_vault" => Kind::Fs,
        "smart_agent_run" => Kind::Hermes,
        _ if name.starts_with("fs_") => Kind::Fs,
        _ if name.starts_with("git_") => Kind::Git,
        _ if name.starts_with("hermes_") => Kind::Hermes,
        _ if name.starts_with("dev_") || name == "paseo_cli" => Kind::Paseo,
        _ if name.starts_with("mcp__") => Kind::Mcp,
        _ if self_config::is_self_config_tool(name) => Kind::SelfConfig,
        _ => return None,
    })
}

fn is_obsidian_read_action(args: &Value) -> bool {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "info".into());
    matches!(
        action.as_str(),
        "active_note" | "info" | "list" | "search" | "read" | "plugin_status"
    )
}

fn needs_approval(name: &str) -> bool {
    !matches!(
        name,
        "fs_read_file"
            | "fs_list_dir"
            | "fs_search_files"
            | "fs_file_info"
            | "fs_analyze_project"
            | "git_status"
            | "git_diff"
            | "git_show"
            | "git_log"
            | "git_branches"
            | "hermes_status"
            | "dev_list_projects"
            | "dev_list_sessions"
            | "dev_inspect_session"
            | "tempo_config_get"
            | "tempo_voices_list"
            | "tempo_switch_voice"
            | "tempo_set_vision"
            | "tempo_skill_list"
            | "tempo_mcp_list"
    )
}

fn needs_approval_for_call(manager: Option<&LiveManager>, call: &FunctionCall) -> bool {
    if call.name == "obsidian_vault" && is_obsidian_read_action(&call.args) {
        return false;
    }
    if call.name == "desktop_act"
        && manager.is_some_and(|m| m.os_armed.load(std::sync::atomic::Ordering::SeqCst))
    {
        return false;
    }
    if let Some(wire) = call.name.strip_prefix("mcp__") {
        if let (Some(mgr), Some((server, tool))) = (manager, wire.split_once("__")) {
            if mgr.mcp.lock().unwrap().is_tool_read_only(server, tool) {
                return false;
            }
        }
    }
    needs_approval(&call.name)
}

fn check_access(manager: &LiveManager, call: &FunctionCall) -> Result<(), &'static str> {
    let needs_permission = needs_approval_for_call(Some(manager), call);
    let settings = manager.settings.read().unwrap();
    if needs_permission && settings.access_level == AccessLevel::Apps {
        return Err("access_denied_apps_only");
    }
    let pc_action = matches!(call.name.as_str(), "desktop_act" | "os_shell" | "os_server" | "smart_agent_run")
        || (needs_permission && !self_config::is_self_config_tool(&call.name));
    if pc_action {
        if !manager.os_armed.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("os_not_armed");
        }
        if settings.risk_policy == super::safety::RiskPolicy::Guide
            || manager.modes.read().unwrap().control_mode == super::modes::ControlMode::Guide
            || manager.scope.lock().unwrap().read_only {
            return Err("scope_read_only");
        }
    }
    Ok(())
}

/// Full access OR Turbo Mode (`auto_approve`) means the user trusts the agent
/// to run tools without per-call confirmation cards (catastrophic hard-blocks
/// remain strictly enforced by safety filters).
fn apply_full_access(input: &mut NewTaskInput, level: AccessLevel, auto_approve: bool) {
    if level == AccessLevel::Full || auto_approve {
        input.requires_approval = false;
        input.confirm_id = None;
        input.initial_status = Status::Running;
    }
}

fn format_confirm_detail(name: &str, args: &Value) -> String {
    let str_arg = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    match name {
        "obsidian_vault" => {
            let act = str_arg("action").unwrap_or("edit");
            let path = str_arg("path")
                .or_else(|| str_arg("title"))
                .or_else(|| str_arg("query"))
                .unwrap_or("vault");
            let chars = str_arg("content").map(|c| c.chars().count()).unwrap_or(0);
            if chars > 0 {
                format!("Obsidian ({act}) → {path} ({chars} симв.)")
            } else {
                format!("Obsidian ({act}) → {path}")
            }
        }
        "fs_write_file" | "fs_edit_file" => {
            let path = str_arg("path").unwrap_or("file");
            let chars = str_arg("content")
                .or_else(|| str_arg("replacement"))
                .map(|c| c.chars().count())
                .unwrap_or(0);
            format!("{name} → {path} ({chars} симв.)")
        }
        "os_shell" => {
            let cmd = str_arg("command").unwrap_or("");
            let preview: String = cmd.chars().take(180).collect();
            if cmd.chars().count() > 180 {
                format!("{preview}…")
            } else {
                preview
            }
        }
        "smart_agent_run" => {
            let goal = str_arg("goal").unwrap_or("");
            let preview: String = goal.chars().take(180).collect();
            format!("Исполнитель: {preview}")
        }
        "desktop_act" => {
            let lines = desktop_act::extract_act_lines(args);
            let first = lines.first().map(String::as_str).unwrap_or("");
            format!("GUI ({} шаг.): {first}", lines.len())
        }
        _ => {
            let mut preview = args.clone();
            if let Some(obj) = preview.as_object_mut() {
                obj.retain(|k, _| !matches!(k.as_str(), "env" | "dependsOn"));
            }
            let raw = format!("{name}: {preview}");
            let clipped: String = raw.chars().take(200).collect();
            if raw.chars().count() > 200 {
                format!("{clipped}…")
            } else {
                clipped
            }
        }
    }
}

fn task_input(call: &FunctionCall) -> Result<NewTaskInput, String> {
    let name = &call.name;
    let kind = kind(name).ok_or("unsupported_task_tool")?;
    let mut depends_on: Vec<String> = match call.args.get("dependsOn") {
        None => Vec::new(),
        Some(v) => serde_json::from_value(v.clone()).map_err(|_| "invalid_dependencies")?,
    };
    if depends_on.iter().any(|id| id.trim().is_empty()) {
        return Err("invalid_dependencies".into());
    }
    depends_on.sort();
    depends_on.dedup();
    let confirm = needs_approval_for_call(None, call);
    let arg = |key: &str| call.args.get(key).and_then(Value::as_str);
    let label = match kind {
        Kind::Fs => arg("path").or_else(|| arg("root")).or_else(|| arg("query")),
        Kind::Git => arg("repo_path").or_else(|| arg("dest_path")),
        Kind::SelfConfig => arg("id").or_else(|| arg("name")),
        Kind::Paseo => arg("title"),
        _ => None,
    };
    let title = label.map_or_else(|| name.clone(), |v| format!("{name}: {v}"));
    let detail = confirm.then(|| format_confirm_detail(name, &call.args));
    Ok(NewTaskInput {
        id: call.id.clone(),
        parent_id: None,
        depends_on,
        kind,
        title,
        tool_name: Some(name.clone()),
        detail,
        requires_approval: confirm,
        confirm_id: confirm.then(|| call.id.clone()),
        initial_status: if confirm {
            Status::PendingApproval
        } else {
            Status::Running
        },
    })
}

struct InFlight {
    app: AppHandle,
    id: String,
    finished: bool,
}
impl InFlight {
    fn finish(&mut self) {
        self.finished = true;
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        if !self.finished {
            let mgr = self.app.state::<LiveManager>();
            emit_tasks_updated(
                &self.app,
                &mgr.task_ledger.set_status(
                    &self.id,
                    Status::Cancelled,
                    "warn",
                    Some("Вызов прерван"),
                ),
            );
        }
    }
}

pub(super) async fn schedule(
    manager: &LiveManager,
    group: &str,
    call: &FunctionCall,
    reply: Option<&mpsc::Sender<OutboundMsg>>,
) -> Result<AgentTaskRecord, String> {
    let epoch = manager.gui_epoch.load(std::sync::atomic::Ordering::SeqCst);
    let mut input = task_input(call)?;
    if !needs_approval_for_call(Some(manager), call) {
        input.requires_approval = false;
        input.confirm_id = None;
        input.initial_status = Status::Running;
    }
    let (access_level, auto_approve) = {
        let s = manager.settings.read().unwrap();
        (s.access_level, s.auto_approve)
    };
    apply_full_access(&mut input, access_level, auto_approve);
    check_access(manager, call)?;
    let task = {
        let _read = manager.task_ledger.rollback.try_read().map_err(|_| "rollback_in_progress")?;
        manager.task_ledger.register(input)?
    };
    emit_task_updated(&manager.app, &task);
    // Keep approval cancellable, but don't abandon a blocking write between
    // mutating the resource and sealing its checkpoint.
    let mut active = InFlight {
        app: manager.app.clone(),
        id: task.id.clone(),
        finished: false,
    };
    let mut request = call.clone();
    if let Some(obj) = request.args.as_object_mut() {
        obj.remove("dependsOn");
    }
    let reply = reply.cloned();
    let (_, scope) = route_tool_call(&call.name);
    dispatch::spawn_tool_worker(&manager.workers, &call.id, group, scope, async move {
        let tool_started = std::time::Instant::now();
        let mgr = active.app.state::<LiveManager>();
        let ledger = &mgr.task_ledger;
        let id = &request.id;
        let status = ledger.wait_until_ready(id).await;
        if status == Some(Status::PendingApproval) {
            if let Some(t) = ledger
                .get(id)
                .filter(|r| r.status == Status::PendingApproval)
            {
                let kind = match request.name.as_str() {
                    "obsidian_vault" => "obsidian",
                    "fs_write_file" | "fs_edit_file" => "files",
                    "smart_agent_run" => "agent",
                    "desktop_act" => "desktop",
                    "dev_start_task" | "paseo_cli" => "dev_task",
                    "dev_send_followup" => "dev_followup",
                    "dev_stop_session" => "dev_stop",
                    _ => "shell",
                };
                let _ = active.app.emit(
                    "live://confirm",
                    json!({"id":id,"kind":kind,"category":kind,"describe":t.detail,"command":t.detail}),
                );
            }
            if tokio::time::timeout(Duration::from_secs(120), ledger.wait_for_decision(id))
                .await
                .is_err()
            {
                let _ = mgr.decide_task(id, false);
            }
        }
        let mut result = if ledger.get(id).is_some_and(|t| t.status == Status::Running) {
            let result = if checkpointed(&request.name) {
                let lock = ledger.mutation.clone().lock_owned().await;
                let app = active.app.clone();
                let call = request.clone();
                let channel = reply.clone();
                let mutation = tokio::spawn(async move {
                    let mgr = app.state::<LiveManager>();
                    let _lock = lock;
                    let result = run(&mgr, &call, channel.as_ref(), epoch).await;
                    let (status, level, msg) = match &result {
                        Ok(v) if v.get("ok").and_then(Value::as_bool).unwrap_or_else(|| v.get("error").is_none()) => {
                            (Status::Completed, "info", "Выполнено")
                        }
                        Ok(v) => (
                            Status::Failed,
                            "error",
                            v["error"]
                                .as_str()
                                .or_else(|| v["stderr"].as_str())
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or("Ошибка выполнения"),
                        ),
                        Err(e) => (Status::Failed, "error", e.as_str()),
                    };
                    emit_tasks_updated(&app, &mgr.task_ledger.set_status(&call.id, status, level, Some(msg)));
                    result
                });
                active.finished = true;
                mutation.await.unwrap_or_else(|_| Err("mutation_panicked".into()))
            } else if cancellable(Some(&request.name)) {
                tokio::select! {
                    biased;
                    _ = ledger.wait_until_stopped(id) => Err("cancelled".into()),
                    result = run(&mgr, &request, reply.as_ref(), epoch) => result,
                }
            } else {
                run(&mgr, &request, reply.as_ref(), epoch).await
            };
            result.unwrap_or_else(|e| json!({"ok":false,"error":e}))
        } else {
            json!({"ok":false,"error":"declined"})
        };
        let ok = result
            .get("ok")
            .and_then(Value::as_bool)
            .unwrap_or_else(|| result.get("error").is_none());
        if matches!(request.name.as_str(), "os_shell" | "os_server")
            || (request.name == "smart_agent_run" && result["error"] == "cancelled") {
            let status = if result["error"] == "cancelled" { "cancelled" } else if ok { "completed" } else { "failed" };
            let message = result["error"].as_str().or_else(|| result["url"].as_str()).or_else(|| result["summary"].as_str())
                .unwrap_or(if ok { "Выполнено" } else { "Ошибка выполнения" });
            let _ = mgr.app.emit("live://job", json!({
                "id": id, "kind": if request.name == "smart_agent_run" { "hermes" } else { "shell" },
                "label": request.name, "status": status, "message": bound_text(message, 320)
            }));
        }
        super::flight_log::timed(
            "tool",
            if ok { "done" } else { "error" },
            if ok { "info" } else { "warn" },
            tool_started.elapsed().as_millis() as u64,
            json!({
                "id": id,
                "name": request.name,
                "args": request.args,
                "ok": ok,
                "error": result.get("error").cloned().unwrap_or(Value::Null),
                "verified": result.get("verified").cloned().unwrap_or(Value::Null),
            }),
        );
        if ledger.get(id).is_some_and(|t| t.job_id.is_none() && !t.status.is_terminal()) {
            let (status, level, msg) = if ok {
                (Status::Completed, "info", "Выполнено")
            } else {
                (
                    Status::Failed,
                    "error",
                    result["error"]
                        .as_str()
                        .or_else(|| result["stderr"].as_str())
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or("Ошибка выполнения"),
                )
            };
            emit_tasks_updated(
                &active.app,
                &ledger.set_status(id, status, level, Some(msg)),
            );
        }
        let app = active.app.clone();
        active.finish();
        if result["error"] == "response_already_claimed" {
            return;
        }
        if result["_skipToolResponse"].as_bool() == Some(true) {
            let _ = app.emit(
                "live://tool-done",
                json!({ "id": id, "name": request.name, "ok": ok }),
            );
            return;
        }
        if let Some(tx) = reply {
            let inline_img = result
                .as_object_mut()
                .and_then(|obj| obj.remove("_inlineImageB64"))
                .and_then(|v| v.as_str().map(str::to_string));
            if let Some(obj) = result.as_object_mut() {
                obj.insert("taskId".into(), json!(id));
            }
            dispatch::respond_tool_rich(
                &tx,
                &app,
                id,
                &request.name,
                result,
                inline_img.map(|img| (img, epoch)),
                false,
            )
            .await;
        }
    })
    .await;
    Ok(task)
}

fn extract_fs_path(args: &Value) -> &str {
    for key in [
        "path",
        "file_path",
        "filepath",
        "file",
        "target_path",
        "dir_path",
        "directory",
        "folder",
        "root",
        "search_directory",
    ] {
        if let Some(s) = args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            return s;
        }
    }
    ""
}

fn checkpointed(name: &str) -> bool {
    matches!(name, "fs_write_file" | "fs_edit_file" | "git_checkout" | "git_commit")
        || self_config::is_self_config_write(name)
}

async fn run(
    mgr: &LiveManager,
    call: &FunctionCall,
    tx: Option<&mpsc::Sender<OutboundMsg>>,
    epoch: u64,
) -> Result<Value, String> {
    let name = call.name.as_str();
    let args = &call.args;
    let id = &call.id;
    let app = &mgr.app;
    let mutating = checkpointed(name);
    mgr.check_desktop(epoch)?;
    check_access(mgr, call)?;
    if name == "obsidian_vault" {
        let c_args = (*args).clone();
        let res = tokio::task::spawn_blocking(move || obsidian::execute_obsidian_tool(&c_args))
            .await
            .map_err(|_| "obsidian_task_panicked")??;
        return finish(mgr, call, res, None);
    }
    if name == "desktop_act" {
        let lines = desktop_act::extract_act_lines(&args);
        match desktop_act::execute_desktop_act(mgr, &lines, epoch).await {
            Ok((mut res, inline_b64)) => {
                if let (Some(img), Some(obj)) = (inline_b64, res.as_object_mut()) {
                    obj.insert("_inlineImageB64".into(), json!(img));
                }
                return finish(mgr, call, res, None);
            }
            Err(err) => {
                if matches!(
                    err.as_str(),
                    "user_took_control"
                        | "desktop_cancelled"
                        | "os_not_armed"
                        | "scope_read_only"
                        | "access_denied_apps_only"
                        | "cancelled"
                ) {
                    return Err(err);
                }
                return Ok(json!({
                    "ok": false,
                    "error": err,
                    "hint": "desktop_act failed. Pass `lines` as a JSON array of strings, e.g. [\"open \\\"chrome\\\"\", \"click 500 830\", \"type \\\"prompt\\\"\", \"press enter\"] or [\"click @\\\"Button\\\"\"]. Retry immediately with a corrected tool call in THIS turn (or call `smart_agent_run(goal=...)` for multi-step browser/UI tasks). NEVER promise verbally to fix it without issuing a tool call."
                }));
            }
        }
    }
    if name == "smart_agent_run" {
        let goal = args
            .get("goal")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let context = args.get("context").and_then(Value::as_str).map(str::to_string);
        let res = planner::run_smart_agent(mgr, &goal, context.as_deref(), epoch, id).await?;
        return finish(mgr, call, res, None);
    }
    if self_config::is_self_config_tool(name) {
        let channel = match tx {
            Some(tx) => tx.clone(),
            None => mgr
                .outbound_tx
                .lock()
                .await
                .clone()
                .ok_or("session_not_active")?,
        };
        return self_config::execute_self_config_tool(
            app,
            &mgr.settings,
            &mgr.mcp,
            &channel,
            name,
            args,
            id,
        )
        .await;
    }
    if name.starts_with("fs_") {
        let exec_name = call.name.clone();
        let c_args = (*args).clone();
        let task = tokio::task::spawn_blocking(move || {
            let path = extract_fs_path(&c_args);
            let mut checkpoint = if mutating {
                if fs_tools::is_sensitive_path(std::path::Path::new(path)) {
                    return Err("sensitive_file_blocked".to_string());
                }
                Some(checkpoints::capture_file_before(path)?)
            } else {
                None
            };
            let res = match exec_name.as_str() {
                "fs_read_file" => fs_tools::read_file(
                    path,
                    c_args
                        .get("start_line")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as usize),
                    c_args
                        .get("end_line")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as usize),
                ),
                "fs_write_file" => fs_tools::write_file(
                    path,
                    c_args.get("content").and_then(|v| v.as_str()).unwrap_or(""),
                    c_args
                        .get("append")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false),
                ),
                "fs_edit_file" => fs_tools::edit_file(
                    path,
                    c_args.get("target").and_then(|v| v.as_str()).unwrap_or(""),
                    c_args
                        .get("replacement")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                ),
                "fs_list_dir" => fs_tools::list_dir(
                    path,
                    c_args
                        .get("max_depth")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as usize),
                ),
                "fs_search_files" => fs_tools::search_files(
                    c_args
                        .get("root")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(path),
                    c_args
                        .get("query")
                        .or_else(|| c_args.get("match_pattern"))
                        .or_else(|| c_args.get("pattern"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    c_args.get("extension").and_then(|v| v.as_str()),
                ),
                "fs_file_info" => fs_tools::file_info(path),
                "fs_analyze_project" => fs_tools::analyze_project(path),
                _ => Err("unknown_fs_tool".into()),
            }?;
            if let Some(cp) = &mut checkpoint {
                cp.seal()?;
            }
            Ok::<_, String>((res, checkpoint))
        });
        let (res, checkpoint) = task.await.map_err(|_| "fs_task_panicked")??;
        return finish(mgr, call, res, checkpoint);
    }
    if name.starts_with("git_") {
        let c_args = args;
        let mut checkpoint = if mutating {
            let path = args["repo_path"]
                .as_str()
                .ok_or("missing_repo_path")?
                .to_string();
            let op = if name == "git_commit" {
                "commit"
            } else {
                "checkout"
            };
            Some(
                tokio::task::spawn_blocking(move || checkpoints::capture_git_before(&path, op))
                    .await
                    .map_err(|_| "git_capture_panicked")??,
            )
        } else {
            None
        };
        let res = match name {
            "git_status" => {
                git_tools::status(
                    c_args
                        .get("repo_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                )
                .await
            }
            "git_diff" => {
                git_tools::diff(
                    c_args
                        .get("repo_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    c_args
                        .get("staged")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false),
                    c_args.get("path").and_then(|v| v.as_str()),
                    c_args
                        .get("stat_only")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false),
                )
                .await
            }
            "git_show" => {
                git_tools::show(
                    c_args
                        .get("repo_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    c_args.get("rev").and_then(|v| v.as_str()).unwrap_or(""),
                    c_args.get("path").and_then(|v| v.as_str()),
                )
                .await
            }
            "git_log" => {
                git_tools::log(
                    c_args
                        .get("repo_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    c_args
                        .get("limit")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as usize),
                )
                .await
            }
            "git_branches" => {
                git_tools::branches(
                    c_args
                        .get("repo_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                )
                .await
            }
            "git_clone" => {
                git_tools::clone_repo(
                    c_args.get("url").and_then(|v| v.as_str()).unwrap_or(""),
                    c_args
                        .get("dest_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    c_args
                        .get("depth")
                        .and_then(|v| v.as_u64())
                        .map(|n| n as u32),
                )
                .await
            }
            "git_checkout" => {
                git_tools::checkout(
                    c_args
                        .get("repo_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    c_args.get("branch").and_then(|v| v.as_str()).unwrap_or(""),
                    c_args
                        .get("create")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false),
                )
                .await
            }
            "git_commit" => {
                let paths = c_args.get("paths").and_then(|v| v.as_array()).map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect::<Vec<_>>()
                });
                git_tools::commit(
                    c_args
                        .get("repo_path")
                        .and_then(|v| v.as_str())
                        .unwrap_or(""),
                    c_args.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                    paths,
                )
                .await
            }
            _ => Err("unknown_git_tool".into()),
        }?;
        if res["ok"] == false {
            return Ok(res);
        }
        if let Some(mut cp) = checkpoint.take() {
            checkpoint = Some(
                tokio::task::spawn_blocking(move || {
                    cp.seal()?;
                    Ok::<_, String>(cp)
                })
                .await
                .map_err(|_| "git_seal_panicked")??,
            );
        }
        return finish(mgr, call, res, checkpoint);
    }
    if matches!(name, "os_shell" | "os_server") {
        match (name, args.get("action").and_then(Value::as_str)) {
            ("os_shell", None | Some("shell" | "os_shell")) => {
                let cmd = args["command"].as_str().ok_or("missing_command")?;
                if super::safety::is_catastrophic_command(cmd) {
                    return Err("safety_blocked".into());
                }
            }
            ("os_server", Some("start_server" | "stop_server" | "status")) => {}
            _ => return Err("invalid_process_action".into()),
        }
        return Ok(super::processes::execute(mgr, id, args, epoch, true).await);
    }
    if matches!(name, "hermes_cli" | "paseo_cli") {
        let cli_args: Vec<String> =
            serde_json::from_value(args["args"].clone()).map_err(|_| "invalid_args")?;
        if cli_args.is_empty() {
            return Err("missing_args".into());
        }
        if name == "paseo_cli" {
            return Ok(json!({"ok":true,"verified":true,"output":paseo::run_cli_args(&cli_args).await?}));
        }
        let cwd = args
            .get("cwd")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let stdin_text = args
            .get("stdin")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        return hermes::run_cli(
            &cli_args,
            cwd.as_deref(),
            stdin_text,
            Duration::from_secs(120),
        )
        .await
        .map_err(|e| e.to_string());
    }

    if name == "hermes_status" {
        let run_id = args["run_id"].as_str().ok_or("missing run_id")?;
        let res = match hermes::resolve_key() {
            Ok(key) => match hermes::status(&key, hermes::DEFAULT_BASE_URL, run_id).await {
                Ok(st) => serde_json::json!({
                    "ok": true,
                    "status": st.status,
                    "output": st.output,
                    "error": st.error
                }),
                Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
            },
            Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
        };
        return Ok(res);
    }
    if name == "hermes_dispatch" || name == "hermes_task" {
        // hermes_task carries {task, context?}; hermes_dispatch carries
        // {input, session_id?}. Both land in one composed Hermes input.
        let input = if name == "hermes_task" {
            match args.get("task").and_then(|v| v.as_str()) {
                Some(t) => {
                    let ctx = args.get("context").and_then(|v| v.as_str()).unwrap_or("");
                    if ctx.trim().is_empty() {
                        t.to_string()
                    } else {
                        format!("{t}\n\nContext: {ctx}")
                    }
                }
                None => {
                    return Err("missing task".into());
                }
            }
        } else {
            match args.get("input").and_then(|v| v.as_str()) {
                Some(s) => s.to_string(),
                None => {
                    return Err("missing input".into());
                }
            }
        };
        // Bounded job label from the raw user task (before the operator
        // profile is prepended): the UI shows it, prompts stay private
        // to the confirm card and the gateway call.
        let job_label = format!("Hermes: {}", bound_text(input.trim(), 60));
        // Operator profile rides every dispatch so Hermes always works
        // under the same rules (cli-anything preference, RU status lines).
        let input = hermes::compose_input(&input);
        let session_id = args
            .get("session_id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        // Prefer HTTP gateway for async run_id + SSE progress; if the
        // gateway is unavailable or rejects, automatically fall back to
        // direct `hermes.exe chat --query-file - --oneshot --quiet`.
        let gateway_attempt = match hermes::resolve_key() {
            Ok(key) => hermes::dispatch(
                &key,
                hermes::DEFAULT_BASE_URL,
                &input,
                session_id.as_deref(),
            )
            .await
            .map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        };
        let res = match gateway_attempt {
            Ok(run) => {
                let run_id = run.run_id.clone();
                mgr.task_ledger.bind_job(id, &run_id);
                mgr.open_hermes_runs.lock().await.insert(
                    run_id.clone(),
                    hermes::OpenRun {
                        run_id: run_id.clone(),
                        prompt: input.clone(),
                    },
                );
                mgr.jobs.lock().await.insert(
                    run_id.clone(),
                    LiveJobRecord {
                        id: run_id.clone(),
                        kind: LiveJobKind::Hermes,
                        label: job_label.clone(),
                        server: None,
                        tool_name: call.name.clone(),
                        responded: Arc::new(AtomicBool::new(true)),
                    },
                );
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: run_id.clone(),
                        kind: LiveJobKind::Hermes,
                        label: job_label,
                        status: LiveJobStatus::Running,
                        message: None,
                    },
                );
                serde_json::json!({
                    "ok": true,
                    "completed": false,
                    "state": "started_in_background",
                    "run_id": run_id,
                    "via": "gateway",
                    "reportHint": "Hermes task was ONLY STARTED in the background and is NOT finished yet. Tell the user it has been launched; do NOT claim completion until a final result arrives."
                })
            }
            Err(gateway_err) => {
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: id.clone(),
                        kind: LiveJobKind::Hermes,
                        label: job_label.clone(),
                        status: LiveJobStatus::Running,
                        message: Some("CLI fallback".into()),
                    },
                );
                match hermes::dispatch_cli_oneshot(&input, None).await {
                    Ok(cli_res) => {
                        let ok = cli_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                        emit_job(
                            app,
                            &LiveJobEvent {
                                id: id.clone(),
                                kind: LiveJobKind::Hermes,
                                label: job_label,
                                status: if ok {
                                    LiveJobStatus::Completed
                                } else {
                                    LiveJobStatus::Failed
                                },
                                message: if ok {
                                    None
                                } else {
                                    cli_res
                                        .get("stderr")
                                        .and_then(|v| v.as_str())
                                        .map(|s| bound_text(s, 160))
                                },
                            },
                        );
                        serde_json::json!({
                            "ok": ok,
                            "via": "hermes_cli",
                            "output": cli_res.get("stdout").cloned().unwrap_or(serde_json::Value::Null),
                            "stderr": cli_res.get("stderr").cloned().unwrap_or(serde_json::Value::Null),
                            "gatewayError": gateway_err,
                        })
                    }
                    Err(cli_err) => {
                        let combined = format!("{gateway_err}; cli: {cli_err}");
                        emit_job(
                            app,
                            &LiveJobEvent {
                                id: id.clone(),
                                kind: LiveJobKind::Hermes,
                                label: job_label,
                                status: LiveJobStatus::Failed,
                                message: Some(bound_text(&combined, 160)),
                            },
                        );
                        serde_json::json!({ "ok": false, "error": combined })
                    }
                }
            }
        };
        return Ok(res);
    }

    if matches!(
        name,
        "dev_list_projects" | "dev_list_sessions" | "dev_inspect_session"
    ) {
        let res = match name {
            "dev_list_projects" => match paseo::list_projects().await {
                Ok(v) => serde_json::json!({ "ok": true, "projects": v }),
                Err(e) => serde_json::json!({ "ok": false, "error": e }),
            },
            "dev_list_sessions" => {
                let limit = args.get("limit").and_then(|v| v.as_u64()).unwrap_or(10) as usize;
                match paseo::list_sessions(limit).await {
                    Ok(v) => serde_json::json!({ "ok": true, "sessions": v }),
                    Err(e) => serde_json::json!({ "ok": false, "error": e }),
                }
            }
            _ => match args
                .get("session_id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                None => serde_json::json!({ "ok": false, "error": "missing session_id" }),
                Some(id) => match paseo::inspect_session(id).await {
                    Ok(d) => {
                        let mut val = serde_json::json!({ "ok": true, "session": d });
                        if args
                            .get("include_logs")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false)
                        {
                            val["logs"] = serde_json::json!(paseo::session_logs_tail(id, 1500)
                                .await
                                .unwrap_or_default());
                        }
                        val
                    }
                    Err(e) => serde_json::json!({ "ok": false, "error": e }),
                },
            },
        };
        return Ok(res);
    }
    if name == "dev_start_task" {
        let tier_raw = args
            .get("tier")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let req = paseo::DevTaskRequest {
            project_path: args
                .get("project_path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string(),
            title: args
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string(),
            tier: if matches!(tier_raw, "T0" | "T1" | "T2" | "T3") {
                tier_raw.to_string()
            } else {
                "T1".to_string()
            },
            goal: args
                .get("goal")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string(),
            context: args
                .get("context")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            constraints: args
                .get("constraints")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            acceptance: args
                .get("acceptance")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            use_worktree: args
                .get("use_worktree")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            provider: args
                .get("provider")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .or_else(|| {
                    let configured = mgr.settings.read().unwrap().coder_provider.trim().to_string();
                    if configured.is_empty() || configured.eq_ignore_ascii_case("auto") {
                        None
                    } else {
                        Some(configured)
                    }
                }),
        };
        let missing = [
            ("project_path", &req.project_path),
            ("title", &req.title),
            ("goal", &req.goal),
        ]
        .into_iter()
        .find(|(_, v)| v.is_empty())
        .map(|(n, _)| n);
        if let Some(f) = missing {
            return Err(format!("missing {f}"));
        }
        let job_label = format!("OMP: {}", bound_text(req.title.trim(), 60));
        let res = match paseo::start_dev_task(&req).await {
            Ok(started) => {
                let agent_id = started.agent_id.clone();
                let title = started.title.clone().unwrap_or_else(|| req.title.clone());
                let project_path = started
                    .cwd
                    .clone()
                    .unwrap_or_else(|| req.project_path.clone());
                mgr.task_ledger.bind_job(id, &agent_id);
                mgr.open_paseo_runs.lock().await.insert(
                    agent_id.clone(),
                    paseo::OpenPaseoRun {
                        agent_id: agent_id.clone(),
                        title: title.clone(),
                        project_path: project_path.clone(),
                    },
                );
                mgr.jobs.lock().await.insert(
                    agent_id.clone(),
                    LiveJobRecord {
                        id: agent_id.clone(),
                        kind: LiveJobKind::Paseo,
                        label: job_label.clone(),
                        server: None,
                        tool_name: call.name.clone(),
                        responded: Arc::new(AtomicBool::new(true)),
                    },
                );
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: agent_id.clone(),
                        kind: LiveJobKind::Paseo,
                        label: job_label,
                        status: LiveJobStatus::Running,
                        message: None,
                    },
                );
                serde_json::json!({
                    "ok": true,
                    "completed": false,
                    "state": "started_in_background",
                    "agent_id": agent_id,
                    "status": started.status,
                    "title": title,
                    "project_path": project_path,
                    "reportHint": "Dev task was ONLY STARTED in the background and is NOT finished yet. Tell the user it has been launched; do NOT claim completion until the session finishes."
                })
            }
            Err(e) => {
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: id.clone(),
                        kind: LiveJobKind::Paseo,
                        label: job_label,
                        status: LiveJobStatus::Failed,
                        message: Some(bound_text(&e, 160)),
                    },
                );
                serde_json::json!({ "ok": false, "error": e })
            }
        };
        return Ok(res);
    }

    if name == "dev_send_followup" {
        let session_id = args
            .get("session_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let message = args
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let behavior_raw = args
            .get("behavior")
            .and_then(|v| v.as_str())
            .unwrap_or("steer")
            .trim();
        if session_id.is_empty() || message.is_empty() {
            return Err("missing session_id or message".into());
        }
        if !matches!(behavior_raw, "steer" | "queue" | "interrupt") {
            return Err("invalid_behavior".into());
        }
        let behavior = behavior_raw.to_string();
        let job_label = format!("OMP: {}", bound_text(&message, 60));
        let res = match paseo::send_followup(&session_id, &message, &behavior).await {
            Ok(v) => {
                mgr.task_ledger.bind_job(id, &session_id);
                let title = {
                    let mut runs = mgr.open_paseo_runs.lock().await;
                    runs.entry(session_id.clone())
                        .or_insert_with(|| paseo::OpenPaseoRun {
                            agent_id: session_id.clone(),
                            title: bound_text(&message, 80),
                            project_path: String::new(),
                        })
                        .title
                        .clone()
                };
                mgr.jobs.lock().await.insert(
                    session_id.clone(),
                    LiveJobRecord {
                        id: session_id.clone(),
                        kind: LiveJobKind::Paseo,
                        label: format!("OMP: {}", bound_text(&title, 60)),
                        server: None,
                        tool_name: call.name.clone(),
                        responded: Arc::new(AtomicBool::new(true)),
                    },
                );
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: session_id.clone(),
                        kind: LiveJobKind::Paseo,
                        label: job_label,
                        status: LiveJobStatus::Running,
                        message: None,
                    },
                );
                serde_json::json!({
                    "ok": true,
                    "completed": false,
                    "state": "started_in_background",
                    "agent_id": session_id,
                    "session_id": session_id,
                    "result": v,
                    "reportHint": "Follow-up was sent to the background session; it is NOT finished yet. Wait for the completion update before reporting done."
                })
            }
            Err(e) => {
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: id.clone(),
                        kind: LiveJobKind::Paseo,
                        label: job_label,
                        status: LiveJobStatus::Failed,
                        message: Some(bound_text(&e, 160)),
                    },
                );
                serde_json::json!({ "ok": false, "error": e })
            }
        };
        return Ok(res);
    }

    if name == "dev_stop_session" {
        let session_id = args
            .get("session_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if session_id.is_empty() {
            return Err("missing session_id".into());
        }
        let job_label = format!("OMP: {}", bound_text(&session_id, 40));
        let res = match paseo::stop_session(&session_id).await {
            Ok(()) => {
                mgr.open_paseo_runs.lock().await.remove(&session_id);
                let label = mgr
                    .jobs
                    .lock()
                    .await
                    .remove(&session_id)
                    .map(|r| r.label)
                    .unwrap_or_else(|| job_label.clone());
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: session_id.clone(),
                        kind: LiveJobKind::Paseo,
                        label,
                        status: LiveJobStatus::Cancelled,
                        message: None,
                    },
                );
                serde_json::json!({ "ok": true, "session_id": session_id })
            }
            Err(e) => {
                emit_job(
                    app,
                    &LiveJobEvent {
                        id: id.clone(),
                        kind: LiveJobKind::Paseo,
                        label: job_label,
                        status: LiveJobStatus::Failed,
                        message: Some(bound_text(&e, 160)),
                    },
                );
                serde_json::json!({ "ok": false, "error": e })
            }
        };
        return Ok(res);
    }

    if let Some(wire) = name.strip_prefix("mcp__") {
        let (server, tool) = wire.split_once("__").ok_or("malformed_mcp_name")?;
        let mcp = &mgr.mcp;
        let jobs = &mgr.jobs;
        let call_id = id;
        let read_only = mcp.lock().unwrap().is_tool_read_only(server, tool);
        let lease = if read_only { None } else { Some(mgr.acquire_desktop(epoch)?) };
        let owner = app.clone();
        let timeout = mcp.lock().unwrap().call_timeout();
        let mcp_pool = Arc::clone(mcp);
        let server_name = server.to_string();
        let tool_name = tool.to_string();
        let args_clone = (*args).clone();
        let job_label = format!("mcp: {server}::{}", bound_text(tool, 40));
        mgr.task_ledger.bind_job(id, id);
        jobs.lock().await.insert(
            call_id.clone(),
            LiveJobRecord {
                id: call_id.clone(),
                kind: LiveJobKind::Mcp,
                label: job_label.clone(),
                server: Some(server.to_string()),
                tool_name: name.to_string(),
                responded: Arc::new(AtomicBool::new(false)),
            },
        );
        emit_job(
            app,
            &LiveJobEvent {
                id: call_id.clone(),
                kind: LiveJobKind::Mcp,
                label: job_label.clone(),
                status: LiveJobStatus::Running,
                message: None,
            },
        );
        // Keyed call on the blocking pool: the supervisor lock is
        // never held across spawn/call, the client's own roundtrip
        // deadline bounds initialize+call, and registration under
        // THIS call id lets cancel/timeout kill only this child.
        // A missing binary answers `mcp_unavailable` from the thread.
        let call_key = id.clone();
        let call_res = tokio::task::spawn_blocking(move || {
            let _lease = lease;
            if let Err(error) = owner.state::<LiveManager>().check_desktop(epoch) {
                return Err(json!({"ok":false,"error":error}));
            }
            match mcp::call_with_key(&mcp_pool, &call_key, &server_name, &tool_name, args_clone) {
                Ok(content) => Ok(content),
                Err(mcp::McpError::Protocol(e)) if e.starts_with("unknown server") => Err(
                    serde_json::json!({ "ok": false, "error": "mcp_not_configured", "server": server_name }),
                ),
                Err(mcp::McpError::Timeout) => {
                    Err(serde_json::json!({ "ok": false, "error": "mcp_timeout" }))
                }
                Err(mcp::McpError::Spawn(e)) => Err(
                    serde_json::json!({ "ok": false, "error": format!("mcp_unavailable: {e}") }),
                ),
                Err(e) => {
                    Err(serde_json::json!({ "ok": false, "error": format!("mcp_error: {e}") }))
                }
            }
        });
        let res = match tokio::time::timeout(timeout, call_res).await {
            Ok(Ok(Ok(content))) => {
                let (bounded, truncated, total_chars) =
                    mcp::bound_mcp_content(content, mcp::DEFAULT_MCP_CONTENT_MAX_CHARS);
                if truncated {
                    serde_json::json!({
                        "ok": true,
                        "content": bounded,
                        "truncated": true,
                        "totalChars": total_chars,
                    })
                } else {
                    serde_json::json!({ "ok": true, "content": bounded })
                }
            }
            Ok(Ok(Err(early))) => early,
            Ok(Err(_)) => serde_json::json!({ "ok": false, "error": "mcp_call_failed" }),
            Err(_) => {
                // Async timeout fired first: kill THIS call's child
                // (client roundtrips are also internally bounded).
                // Sibling calls on the same server are untouched.
                mcp.lock().unwrap().kill_checked_out(id);
                serde_json::json!({ "ok": false, "error": "mcp_timeout" })
            }
        };
        // Exactly-one terminal response: claim via the record. If
        // a user cancel claimed first (or already untracked the
        // job), it owns the response + job event — stay silent.
        let claimed = mgr
            .jobs
            .lock()
            .await
            .remove(id)
            .is_some_and(|rec| rec.claim_response());
        if claimed {
            let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            emit_job(
                app,
                &LiveJobEvent {
                    id: id.clone(),
                    kind: LiveJobKind::Mcp,
                    label: job_label,
                    status: if ok {
                        LiveJobStatus::Completed
                    } else {
                        LiveJobStatus::Failed
                    },
                    message: if ok {
                        None
                    } else {
                        Some(bound_text(
                            res.get("error")
                                .and_then(|e| e.as_str())
                                .unwrap_or("mcp_error"),
                            160,
                        ))
                    },
                },
            );
            return Ok(res);
        }
        return Err("response_already_claimed".into());
    }
    Err("unknown_task_tool".into())
}

fn finish(
    mgr: &LiveManager,
    call: &FunctionCall,
    mut value: Value,
    checkpoint: Option<CheckpointPayload>,
) -> Result<Value, String> {
    if let Some(cp) = checkpoint {
        let rec = mgr.checkpoints.insert(&call.id, &call.name, cp);
        mgr.task_ledger
            .attach_checkpoint(&call.id, rec.id.clone(), None);
        value["checkpointId"] = json!(rec.id);
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::task_ledger::TaskLedger;

    #[tokio::test]
    async fn cancelled_server_stops_waiter_and_cancels_dependents() {
        let ledger = TaskLedger::new();
        let mut call = FunctionCall { id: "server".into(), name: "os_server".into(), args: json!({"port":3000}) };
        let mut input = task_input(&call).unwrap();
        apply_full_access(&mut input, AccessLevel::Full, true);
        assert!(ledger.register(input).unwrap().cancellable);
        call.id = "dependent".into();
        call.args = json!({"dependsOn":["server"]});
        assert_eq!(ledger.register(task_input(&call).unwrap()).unwrap().status, Status::Blocked);
        let stopped = ledger.wait_until_stopped("server");
        ledger.set_status("server", Status::Cancelled, "warn", None);
        tokio::time::timeout(Duration::from_secs(1), stopped).await.unwrap();
        assert_eq!(ledger.get("dependent").unwrap().status, Status::Cancelled);
    }

    #[tokio::test]
    async fn dispatch_waits_for_dependency_then_approval_and_never_leaks_env() {
        let ledger = TaskLedger::new();
        let mut call = FunctionCall { id: "read".into(), name: "fs_read_file".into(), args: json!({"path":"a.txt"}) };
        ledger.register(task_input(&call).unwrap()).unwrap();
        call.id = "child".into();
        call.name = "tempo_mcp_register".into();
        call.args = json!({"dependsOn":["read"],"name":"test","env":{"PRIVATE":"hidden"}});
        let child = ledger.register(task_input(&call).unwrap()).unwrap();
        assert_eq!(child.status, Status::Blocked);
        assert!(!child.detail.unwrap().contains("hidden"));
        assert!(ledger.decide("child", true).is_empty());
        ledger.set_status("read", Status::Completed, "info", None);
        assert_eq!(ledger.wait_until_ready("child").await, Some(Status::PendingApproval));
        assert!(ledger.decide("child", true)[0].status == Status::Running);
        ledger.wait_for_decision("child").await;
        for tool in ["os_shell", "hermes_dispatch", "dev_start_task", "mcp__test__run", "git_commit", "fs_edit_file", "tempo_skill_run"] {
            call.name = tool.to_string();
            assert!(task_input(&call).unwrap().requires_approval);
        }
        // Full access OR Turbo Mode (`auto_approve`) runs without per-call approval.
        for level in [AccessLevel::Ask, AccessLevel::Apps] {
            let mut input = task_input(&call).unwrap();
            apply_full_access(&mut input, level, false);
            assert!(input.requires_approval);
            assert_eq!(input.initial_status, Status::PendingApproval);
        }
        let mut turbo_input = task_input(&call).unwrap();
        apply_full_access(&mut turbo_input, AccessLevel::Ask, true);
        assert!(!turbo_input.requires_approval);
        assert_eq!(turbo_input.initial_status, Status::Running);

        let mut input = task_input(&call).unwrap();
        apply_full_access(&mut input, AccessLevel::Full, false);
        assert!(!input.requires_approval);
        assert_eq!(input.initial_status, Status::Running);

        // `obsidian_vault(action="active_note")` is read-only and never requires approval.
        let active_call = FunctionCall {
            id: "obs-active".into(),
            name: "obsidian_vault".into(),
            args: json!({ "action": "active_note" }),
        };
        assert!(!needs_approval_for_call(None, &active_call));

        // Confirm detail for obsidian_vault is compact and human-readable (never 2KB raw JSON).
        let huge_obs = format_confirm_detail(
            "obsidian_vault",
            &json!({
                "action": "append_after_divider",
                "path": "1. Projects/База/UXUI Лендинга.md",
                "content": "a".repeat(2000),
            }),
        );
        assert!(huge_obs.contains("Obsidian (append_after_divider)"));
        assert!(huge_obs.contains("UXUI Лендинга.md"));
        assert!(huge_obs.len() < 160);
        call.args = json!({"dependsOn": "read"});
        assert!(task_input(&call).is_err());
    }
}
