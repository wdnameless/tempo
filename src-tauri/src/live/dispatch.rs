use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, oneshot, Mutex};

use super::fs_tools;
use super::git_tools;
use super::hermes;
use super::paseo;
use super::mcp;
use super::os::{self, classify_action, ActionClass, OsAction, WindowAction};
use super::session::{FunctionCall, SessionConfig};
use super::web;
use base64::Engine as _;

use super::types::{
    bound_text, emit_job, guard, route_tool_call, AccessLevel, CancelScope, GuardClass,
    GuardVerdict, LiveJobEvent, LiveJobKind, LiveJobRecord, LiveJobStatus, LiveJobs, LiveSettings,
    LiveState, LiveStatus, OutboundMsg, PendingOsAction, PendingTool, WorkerHandle,
};
use super::vision::{capture_frame_throttled, MonitorRect, VisionMode};

/// Abandons every `CancelScope::Abandon` pending entry and background
/// worker: confirm cards resolve `false` (their waiters answer `declined`),
/// webview calls drop (their waiters see a closed channel and stay silent —
/// the turn is over, there is nothing to re-inject into), and worker tasks
/// are aborted via Drop so no late ToolResponse lands in the next turn.
/// Survive entries are untouched.
pub(crate) async fn sweep_abandoned(
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pending_tools: &Arc<Mutex<HashMap<String, PendingTool>>>,
    workers: &Arc<Mutex<HashMap<String, WorkerHandle>>>,
    mcp: &Arc<std::sync::Mutex<mcp::McpSupervisor>>,
) {
    let mut os = pending_os.lock().await;
    let doomed: Vec<String> = os
        .iter()
        .filter(|(_, e)| e.cancel == CancelScope::Abandon)
        .map(|(id, _)| id.clone())
        .collect();
    for id in doomed {
        if let Some(entry) = os.remove(&id) {
            let _ = entry.tx.send(false);
        }
    }
    drop(os);
    // Webview entries are always Abandon (Hermes never lands here), but
    // check the flag anyway: cheaper than a second bug when that changes.
    let mut tools = pending_tools.lock().await;
    tools.retain(|_, entry| entry.cancel != CancelScope::Abandon);
    drop(tools);
    // Abort in-flight Abandon workers; Survive workers (Hermes) keep running
    // and the poller narrates them to completion.
    let mut pool = workers.lock().await;
    let doomed_workers: Vec<String> = pool
        .iter()
        .filter(|(_, h)| h.cancel == CancelScope::Abandon)
        .map(|(id, _)| id.clone())
        .collect();
    pool.retain(|_, h| h.cancel != CancelScope::Abandon);
    drop(pool);
    // Aborting the async worker does not stop a blocking MCP stdio read:
    // kill each abandoned call's own child (keyed by call id; non-MCP ids
    // are absent from the registry and unaffected).
    for id in &doomed_workers {
        mcp.lock().unwrap().kill_checked_out(id);
    }
}

/// Cancels exactly the named calls, honouring scope: Abandon entries drop
/// (confirm cards decline), Survive entries stay — the server cannot kill a
/// Hermes run it only observed. Named Abandon workers are aborted too, so a
/// cancelled MCP/OS call cannot re-inject a late ToolResponse.
pub(crate) async fn sweep_cancelled(
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pending_tools: &Arc<Mutex<HashMap<String, PendingTool>>>,
    workers: &Arc<Mutex<HashMap<String, WorkerHandle>>>,
    ids: &[String],
    mcp: &Arc<std::sync::Mutex<mcp::McpSupervisor>>,
) {
    let mut os = pending_os.lock().await;
    for id in ids {
        let abandon = os.get(id).is_some_and(|e| e.cancel == CancelScope::Abandon);
        if abandon {
            if let Some(entry) = os.remove(id) {
                let _ = entry.tx.send(false);
            }
        }
    }
    drop(os);
    let mut tools = pending_tools.lock().await;
    for id in ids {
        let abandon = tools.get(id).is_some_and(|e| e.cancel == CancelScope::Abandon);
        if abandon {
            tools.remove(id);
        }
    }
    drop(tools);
    let mut pool = workers.lock().await;
    let mut killed: Vec<String> = Vec::new();
    for id in ids {
        let abandon = pool.get(id).is_some_and(|h| h.cancel == CancelScope::Abandon);
        if abandon {
            pool.remove(id);
            killed.push(id.clone());
        }
    }
    drop(pool);
    // Wake each cancelled call's blocked stdio read (its own child only).
    for id in &killed {
        mcp.lock().unwrap().kill_checked_out(id);
    }
}

/// Grant decision for the model tool `os_look_at_screen`, pure so tests
/// cover the real rule: the model may capture a frame ONLY while the
/// user-set vision mode is Continuous. `once` from the user is a
/// one-shot IPC (`live_set_vision`) that returns Off and grants the
/// model nothing further. The model NEVER changes the vision mode —
/// including `off`, which stays user-controlled.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LookDecision {
    Capture,
    Deny(&'static str),
}

pub(crate) fn look_decision(user_mode: VisionMode, requested: VisionMode) -> LookDecision {
    match requested {
        VisionMode::Off => LookDecision::Deny("vision_mode_user_controlled"),
        VisionMode::Once | VisionMode::Continuous => {
            if user_mode == VisionMode::Continuous {
                LookDecision::Capture
            } else {
                LookDecision::Deny("vision_not_granted")
            }
        }
    }
}

/// R02 confirm gate: while any OS action awaits the human decision, the
/// model must not drive raw GUI tools behind the card's back. Pure so the
/// rule is unit-testable without a runtime.
pub(crate) fn pending_os_blocks_tool(name: &str, has_pending: bool) -> bool {
    has_pending
        && matches!(
            name,
            "os_click" | "os_move_mouse" | "os_scroll" | "os_press_keys" | "os_type_text"
        )
}

/// Answers one tool call on both channels: the model gets its ToolResponse
/// (always carrying BOTH the call `id` and the tool `name` — Gemini pairs
/// responses by id and the name keeps the transcript honest) and the UI
/// gets `live://tool-done`.
async fn respond_tool(
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    app: &AppHandle,
    call_id: &str,
    name: &str,
    result: serde_json::Value,
) {
    let ok = result.get("ok").and_then(|v| v.as_bool()).unwrap_or(true);
    let _ = outbound_tx
        .send(OutboundMsg::ToolResponse {
            id: call_id.to_string(),
            name: name.to_string(),
            result,
        })
        .await;
    let _ = app.emit("live://tool-done", serde_json::json!({ "id": call_id, "ok": ok }));
}

fn dev_guard_verdict(settings: &Arc<RwLock<LiveSettings>>, class: GuardClass) -> GuardVerdict {
    let snap = settings.read().unwrap();
    guard(snap.access_level, snap.auto_approve, class)
}

/// Removes a staged confirm entry by id (no-op when the entry is already
/// gone). Confirm workers call this after their 120 s wait resolves for
/// ANY reason (approve/decline/timeout/channel drop): an entry left
/// behind by a timeout would otherwise sit in `pending_os` forever and
/// permanently block later GUI calls via `pending_os_blocks_tool`.
async fn drop_pending_confirm(
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    call_id: &str,
) {
    pending_os.lock().await.remove(call_id);
}

/// Stages a confirm card: records the pending action (group + cancel scope
/// included) and emits `live://confirm`. Returns the receiver the spawned
/// waiter resolves on user decision or its 120 s timeout.
#[allow(clippy::too_many_arguments)]
async fn stage_confirm(
    app: &AppHandle,
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    action: OsAction,
    call_id: &str,
    group_id: &str,
    cancel: CancelScope,
    kind: &str,
    command: String,
) -> oneshot::Receiver<bool> {
    let (tx, rx) = oneshot::channel();
    pending_os.lock().await.insert(
        call_id.to_string(),
        PendingOsAction {
            action,
            tool_call_id: call_id.to_string(),
            created_at: Instant::now(),
            group_id: group_id.to_string(),
            cancel,
            tx,
        },
    );
    let _ = app.emit(
        "live://confirm",
        serde_json::json!({ "id": call_id, "kind": kind, "command": command }),
    );
    rx
}

/// Spawns a tool worker into the call-id-keyed pool (Slice C C1). The worker
/// runs `fut` to completion, re-injects nothing itself (each future ends in
/// `respond_tool`), then self-removes from the pool — but only if the pooled
/// handle is still its own task (same-id retry replaces the handle, and the
/// stale task's cleanup must not evict the fresh one). Registration holds
/// the pool lock across spawn+insert, so an instant body can never slip its
/// self-remove between the two and strand a dead handle in the map.
pub(crate) async fn spawn_tool_worker<F>(
    workers: &Arc<Mutex<HashMap<String, WorkerHandle>>>,
    call_id: &str,
    group_id: &str,
    cancel: CancelScope,
    fut: F,
) where
    F: Future<Output = ()> + Send + 'static,
{
    use tauri::async_runtime::JoinHandle as TauriJoinHandle;
    let pool = Arc::clone(workers);
    let id = call_id.to_string();
    let cleanup_id = id.clone();
    let mut guard = workers.lock().await;
    let task = tauri::async_runtime::spawn(async move {
        fut.await;
        // Self-cleanup: evict only if the pooled entry is still THIS task.
        // A same-id retry may have replaced the handle meanwhile; comparing
        // task ids keeps the fresh worker alive. `forget` skips the Drop
        // abort — the task already finished, there is nothing to cancel.
        let mut pool = pool.lock().await;
        let stale = match pool.get(&cleanup_id) {
            Some(h) => matches!(&h.task, TauriJoinHandle::Tokio(t) if t.id() == tokio::task::id()),
            None => false,
        };
        if stale {
            if let Some(h) = pool.remove(&cleanup_id) {
                std::mem::forget(h);
            }
        }
    });
    guard.insert(
        id,
        WorkerHandle { group_id: group_id.to_string(), cancel, task },
    );
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn handle_incoming_tool_calls(
    app: &AppHandle,
    function_calls: Vec<FunctionCall>,
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    pending_tools: &Arc<Mutex<HashMap<String, PendingTool>>>,
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    open_hermes_runs: &Arc<Mutex<HashMap<String, hermes::OpenRun>>>,
    open_paseo_runs: &Arc<Mutex<HashMap<String, paseo::OpenPaseoRun>>>,
    os_armed: &Arc<AtomicBool>,
    awaiting_arm: &Arc<AtomicBool>,
    vision_mode: &Arc<RwLock<VisionMode>>,
    last_monitor: &Arc<RwLock<Option<MonitorRect>>>,
    session_cfg: &SessionConfig,
    settings: &Arc<RwLock<LiveSettings>>,
    mcp: &Arc<std::sync::Mutex<mcp::McpSupervisor>>,
    workers: &Arc<Mutex<HashMap<String, WorkerHandle>>>,
    extra_tools: &Arc<RwLock<HashMap<String, serde_json::Value>>>,
    vision_target: &Arc<RwLock<Option<u32>>>,
    jobs: &Arc<Mutex<LiveJobs>>,
) {
    // so parallel calls share a unit (Slice C re-triggers the group once).
    let group_id = uuid::Uuid::new_v4().to_string();
    for call in function_calls {
        let call_id = call.id.clone();
        let name = call.name.clone();
        let args = call.args.clone();
        let (_tier, cancel) = route_tool_call(&name);
        if name.starts_with("fs_") {
            let is_write = matches!(name.as_str(), "fs_write_file" | "fs_edit_file");
            let access_level = settings.read().unwrap().access_level;
            if is_write && access_level == AccessLevel::Apps {
                respond_tool(
                    outbound_tx,
                    app,
                    &call_id,
                    &name,
                    serde_json::json!({ "ok": false, "error": "access_denied_apps_only" }),
                )
                .await;
                continue;
            }
            let full_access = access_level == AccessLevel::Full;
            let armed = os_armed.load(Ordering::SeqCst);
            let needs_confirm = is_write && !(full_access && armed);
            let rx = if needs_confirm {
                let preview = format!(
                    "{name}: {}",
                    args.get("path").and_then(|v| v.as_str()).unwrap_or("")
                );
                stage_confirm(
                    app,
                    pending_os,
                    OsAction::Shell { command: preview.clone(), shell: None, cwd: None },
                    &call_id,
                    &group_id,
                    cancel,
                    "shell",
                    preview,
                )
                .await
            } else {
                let (tx, rx) = oneshot::channel();
                let _ = tx.send(true);
                rx
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let c_args = args.clone();
            let pending_cleanup = Arc::clone(pending_os);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let approved = matches!(tokio::time::timeout(Duration::from_secs(120), rx).await, Ok(Ok(true)));
                drop_pending_confirm(&pending_cleanup, &c_id).await;
                if !approved {
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "declined" })).await;
                    return;
                }
                let exec_name = c_name.clone();
                let task = tokio::task::spawn_blocking(move || match exec_name.as_str() {
                    "fs_read_file" => fs_tools::read_file(
                        c_args.get("path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("start_line").and_then(|v| v.as_u64()).map(|n| n as usize),
                        c_args.get("end_line").and_then(|v| v.as_u64()).map(|n| n as usize),
                    ),
                    "fs_write_file" => fs_tools::write_file(
                        c_args.get("path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("content").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("append").and_then(|v| v.as_bool()).unwrap_or(false),
                    ),
                    "fs_edit_file" => fs_tools::edit_file(
                        c_args.get("path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("target").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("replacement").and_then(|v| v.as_str()).unwrap_or(""),
                    ),
                    "fs_list_dir" => fs_tools::list_dir(
                        c_args.get("path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("max_depth").and_then(|v| v.as_u64()).map(|n| n as usize),
                    ),
                    "fs_search_files" => fs_tools::search_files(
                        c_args.get("root").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("query").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("extension").and_then(|v| v.as_str()),
                    ),
                    "fs_file_info" => fs_tools::file_info(
                        c_args.get("path").and_then(|v| v.as_str()).unwrap_or(""),
                    ),
                    _ => Err("unknown_fs_tool".into()),
                });
                let res = match tokio::time::timeout(Duration::from_secs(20), task).await {
                    Ok(Ok(Ok(v))) => v,
                    Ok(Ok(Err(e))) => serde_json::json!({ "ok": false, "error": e }),
                    Ok(Err(_)) => serde_json::json!({ "ok": false, "error": "fs_task_panicked" }),
                    Err(_) => serde_json::json!({ "ok": false, "error": "fs_timeout" }),
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name.starts_with("git_") {
            let is_write = matches!(name.as_str(), "git_clone" | "git_checkout" | "git_commit");
            let access_level = settings.read().unwrap().access_level;
            if is_write && access_level == AccessLevel::Apps {
                respond_tool(
                    outbound_tx,
                    app,
                    &call_id,
                    &name,
                    serde_json::json!({ "ok": false, "error": "access_denied_apps_only" }),
                )
                .await;
                continue;
            }
            let full_access = access_level == AccessLevel::Full;
            let armed = os_armed.load(Ordering::SeqCst);
            let needs_confirm = is_write && !(full_access && armed);
            let rx = if needs_confirm {
                let preview = format!("{name}: {}", bound_text(&args.to_string(), 200));
                stage_confirm(
                    app,
                    pending_os,
                    OsAction::Shell { command: preview.clone(), shell: None, cwd: None },
                    &call_id,
                    &group_id,
                    cancel,
                    "shell",
                    preview,
                )
                .await
            } else {
                let (tx, rx) = oneshot::channel();
                let _ = tx.send(true);
                rx
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let c_args = args.clone();
            let pending_cleanup = Arc::clone(pending_os);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let approved = matches!(tokio::time::timeout(Duration::from_secs(120), rx).await, Ok(Ok(true)));
                drop_pending_confirm(&pending_cleanup, &c_id).await;
                if !approved {
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "declined" })).await;
                    return;
                }
                let res = match c_name.as_str() {
                    "git_status" => git_tools::status(
                        c_args.get("repo_path").and_then(|v| v.as_str()).unwrap_or(""),
                    ).await,
                    "git_diff" => git_tools::diff(
                        c_args.get("repo_path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("staged").and_then(|v| v.as_bool()).unwrap_or(false),
                        c_args.get("path").and_then(|v| v.as_str()),
                        c_args.get("stat_only").and_then(|v| v.as_bool()).unwrap_or(false),
                    ).await,
                    "git_show" => git_tools::show(
                        c_args.get("repo_path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("rev").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("path").and_then(|v| v.as_str()),
                    ).await,
                    "git_log" => git_tools::log(
                        c_args.get("repo_path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("limit").and_then(|v| v.as_u64()).map(|n| n as usize),
                    ).await,
                    "git_branches" => git_tools::branches(
                        c_args.get("repo_path").and_then(|v| v.as_str()).unwrap_or(""),
                    ).await,
                    "git_clone" => git_tools::clone_repo(
                        c_args.get("url").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("dest_path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("depth").and_then(|v| v.as_u64()).map(|n| n as u32),
                    ).await,
                    "git_checkout" => git_tools::checkout(
                        c_args.get("repo_path").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("branch").and_then(|v| v.as_str()).unwrap_or(""),
                        c_args.get("create").and_then(|v| v.as_bool()).unwrap_or(false),
                    ).await,
                    "git_commit" => {
                        let paths = c_args.get("paths").and_then(|v| v.as_array()).map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                .collect::<Vec<_>>()
                        });
                        git_tools::commit(
                            c_args.get("repo_path").and_then(|v| v.as_str()).unwrap_or(""),
                            c_args.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                            paths,
                        ).await
                    }
                    _ => Err("unknown_git_tool".into()),
                };
                let payload = match res {
                    Ok(v) => v,
                    Err(e) => serde_json::json!({ "ok": false, "error": e }),
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, payload).await;
            })
            .await;
            continue;
        }
        if name == "web_search" {
            let query = match args.get("query").and_then(|v| v.as_str()).map(str::trim) {
                Some(q) if !q.is_empty() => q.to_string(),
                _ => {
                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing_query" })).await;
                    continue;
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let res = match web::search_web(&query).await {
                    Ok(r) => serde_json::json!({
                        "ok": true,
                        "answer": r.answer,
                        "sources": r.sources,
                        "provider": r.provider,
                    }),
                    Err(e) => serde_json::json!({ "ok": false, "error": e }),
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "web_fetch" {
            let url = match args.get("url").and_then(|v| v.as_str()).map(str::trim) {
                Some(u) if !u.is_empty() => u.to_string(),
                _ => {
                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing_url" })).await;
                    continue;
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let res = match web::fetch_url(&url).await {
                    Ok(v) => v,
                    Err(e) => serde_json::json!({ "ok": false, "error": e }),
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "hermes_cli" {
            let cli_args: Vec<String> = args
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            if cli_args.is_empty() {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing_args" })).await;
                continue;
            }
            let cwd = args.get("cwd").and_then(|v| v.as_str()).map(|s| s.to_string());
            let stdin_text = args.get("stdin").and_then(|v| v.as_str()).map(|s| s.to_string());
            let verdict = {
                let snap = settings.read().unwrap();
                guard(snap.access_level, snap.auto_approve, GuardClass::Hermes)
            };
            if verdict == GuardVerdict::Deny {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "access_denied_apps_only" })).await;
                continue;
            }
            let cmd_preview = format!("hermes {}", cli_args.join(" "));
            let rx = match verdict {
                GuardVerdict::Deny => unreachable!(),
                GuardVerdict::Allow => {
                    let (tx, rx) = oneshot::channel();
                    let _ = tx.send(true);
                    rx
                }
                GuardVerdict::Confirm => {
                    stage_confirm(
                        app,
                        pending_os,
                        OsAction::Shell { command: cmd_preview.clone(), shell: None, cwd: cwd.clone() },
                        &call_id,
                        &group_id,
                        cancel,
                        "shell",
                        cmd_preview.clone(),
                    )
                    .await
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let pending_cleanup = Arc::clone(pending_os);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let approved = matches!(tokio::time::timeout(Duration::from_secs(120), rx).await, Ok(Ok(true)));
                drop_pending_confirm(&pending_cleanup, &c_id).await;
                let res = if approved {
                    match hermes::run_cli(&cli_args, cwd.as_deref(), stdin_text, Duration::from_secs(120)).await {
                        Ok(v) => v,
                        Err(e) => serde_json::json!({ "ok": false, "error": e }),
                    }
                } else {
                    serde_json::json!({ "ok": false, "error": "declined" })
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "paseo_cli" {
            let cli_args: Vec<String> = args
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            if cli_args.is_empty() {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing_args" })).await;
                continue;
            }
            let is_readonly = matches!(
                cli_args.first().map(String::as_str),
                Some("ls" | "project" | "inspect" | "logs" | "host")
            );
            let verdict = if is_readonly {
                GuardVerdict::Allow
            } else {
                let snap = settings.read().unwrap();
                guard(snap.access_level, snap.auto_approve, GuardClass::Hermes)
            };
            if verdict == GuardVerdict::Deny {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "access_denied_apps_only" })).await;
                continue;
            }
            let cmd_preview = format!("paseo {}", cli_args.join(" "));
            let rx = match verdict {
                GuardVerdict::Deny => unreachable!(),
                GuardVerdict::Allow => {
                    let (tx, rx) = oneshot::channel();
                    let _ = tx.send(true);
                    rx
                }
                GuardVerdict::Confirm => {
                    stage_confirm(
                        app,
                        pending_os,
                        OsAction::Shell { command: cmd_preview.clone(), shell: None, cwd: None },
                        &call_id,
                        &group_id,
                        cancel,
                        "dev_task",
                        cmd_preview.clone(),
                    )
                    .await
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let pending_cleanup = Arc::clone(pending_os);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let approved = matches!(tokio::time::timeout(Duration::from_secs(120), rx).await, Ok(Ok(true)));
                drop_pending_confirm(&pending_cleanup, &c_id).await;
                let res = if approved {
                    match paseo::run_cli_args(&cli_args).await {
                        Ok(output) => serde_json::json!({ "ok": true, "output": output }),
                        Err(e) => serde_json::json!({ "ok": false, "error": e }),
                    }
                } else {
                    serde_json::json!({ "ok": false, "error": "declined" })
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "hermes_status" {
            let run_id = match args.get("run_id").and_then(|v| v.as_str()) {
                Some(s) => s.to_string(),
                None => {
                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing run_id" })).await;
                    continue;
                }
            };

            let res = match hermes::resolve_key() {
                Ok(key) => {
                    match hermes::status(&key, hermes::DEFAULT_BASE_URL, &run_id).await {
                        Ok(st) => serde_json::json!({
                            "ok": true,
                            "status": st.status,
                            "output": st.output,
                            "error": st.error
                        }),
                        Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
                    }
                }
                Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
            };

            respond_tool(outbound_tx, app, &call_id, &name, res).await;
            continue;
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
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing task" })).await;
                        continue;
                    }
                }
            } else {
                match args.get("input").and_then(|v| v.as_str()) {
                    Some(s) => s.to_string(),
                    None => {
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing input" })).await;
                        continue;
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
            let session_id = args.get("session_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let verdict = {
                let snap = settings.read().unwrap();
                guard(snap.access_level, snap.auto_approve, GuardClass::Hermes)
            };
            if verdict == GuardVerdict::Deny {
                emit_job(app, &LiveJobEvent {
                    id: call_id.clone(),
                    kind: LiveJobKind::Hermes,
                    label: job_label.clone(),
                    status: LiveJobStatus::Failed,
                    message: Some("access_denied_apps_only".into()),
                });
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "access_denied_apps_only" })).await;
                continue;
            }
            let rx = match verdict {
                GuardVerdict::Deny => unreachable!("denied above"),
                GuardVerdict::Allow => {
                    let (tx, rx) = oneshot::channel();
                    let _ = tx.send(true);
                    rx
                }
                GuardVerdict::Confirm => {
                    stage_confirm(
                        app,
                        pending_os,
                        OsAction::Shell { command: input.clone(), shell: None, cwd: None },
                        &call_id,
                        &group_id,
                        cancel,
                        "shell",
                        format!("hermes: {input}"),
                    )
                    .await
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let open_runs = Arc::clone(open_hermes_runs);
            let pending_cleanup = Arc::clone(pending_os);
            let jobs_cleanup = Arc::clone(jobs);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let timeout = tokio::time::timeout(Duration::from_secs(120), rx).await;
                let approved = match timeout {
                    Ok(Ok(appr)) => appr,
                    _ => false,
                };
                // Timeout/decline/drop must not strand the staged entry.
                drop_pending_confirm(&pending_cleanup, &c_id).await;

                if !approved {
                    emit_job(&app_h, &LiveJobEvent {
                        id: c_id.clone(),
                        kind: LiveJobKind::Hermes,
                        label: job_label,
                        status: LiveJobStatus::Cancelled,
                        message: Some("declined".into()),
                    });
                    let res = serde_json::json!({ "ok": false, "error": "declined" });
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
                    return;
                }

                // Prefer HTTP gateway for async run_id + SSE progress; if the
                // gateway is unavailable or rejects, automatically fall back to
                // direct `hermes.exe chat --query-file - --oneshot --quiet`.
                let gateway_attempt = match hermes::resolve_key() {
                    Ok(key) => {
                        hermes::dispatch(&key, hermes::DEFAULT_BASE_URL, &input, session_id.as_deref())
                            .await
                            .map_err(|e| e.to_string())
                    }
                    Err(e) => Err(e.to_string()),
                };
                let res = match gateway_attempt {
                    Ok(run) => {
                        let run_id = run.run_id.clone();
                        open_runs.lock().await.insert(
                            run_id.clone(),
                            hermes::OpenRun {
                                run_id: run_id.clone(),
                                prompt: input.clone(),
                            },
                        );
                        jobs_cleanup.lock().await.insert(
                            run_id.clone(),
                            LiveJobRecord {
                                id: run_id.clone(),
                                kind: LiveJobKind::Hermes,
                                label: job_label.clone(),
                                server: None,
                                tool_name: c_name.clone(),
                                responded: Arc::new(AtomicBool::new(true)),
                            },
                        );
                        emit_job(&app_h, &LiveJobEvent {
                            id: run_id.clone(),
                            kind: LiveJobKind::Hermes,
                            label: job_label,
                            status: LiveJobStatus::Running,
                            message: None,
                        });
                        serde_json::json!({ "ok": true, "run_id": run_id, "via": "gateway" })
                    }
                    Err(gateway_err) => {
                        emit_job(&app_h, &LiveJobEvent {
                            id: c_id.clone(),
                            kind: LiveJobKind::Hermes,
                            label: job_label.clone(),
                            status: LiveJobStatus::Running,
                            message: Some("CLI fallback".into()),
                        });
                        match hermes::dispatch_cli_oneshot(&input, None).await {
                            Ok(cli_res) => {
                                let ok = cli_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                                emit_job(&app_h, &LiveJobEvent {
                                    id: c_id.clone(),
                                    kind: LiveJobKind::Hermes,
                                    label: job_label,
                                    status: if ok { LiveJobStatus::Completed } else { LiveJobStatus::Failed },
                                    message: if ok {
                                        None
                                    } else {
                                        cli_res.get("stderr").and_then(|v| v.as_str()).map(|s| bound_text(s, 160))
                                    },
                                });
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
                                emit_job(&app_h, &LiveJobEvent {
                                    id: c_id.clone(),
                                    kind: LiveJobKind::Hermes,
                                    label: job_label,
                                    status: LiveJobStatus::Failed,
                                    message: Some(bound_text(&combined, 160)),
                                });
                                serde_json::json!({ "ok": false, "error": combined })
                            }
                        }
                    }
                };

                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }

        if matches!(
            name.as_str(),
            "dev_list_projects" | "dev_list_sessions" | "dev_inspect_session"
        ) {
            // Read-only dev tools: DevSafe always allows (still goes
            // through the single guard decision point).
            if dev_guard_verdict(settings, GuardClass::DevSafe) != GuardVerdict::Allow {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "access_denied" })).await;
                continue;
            }
            let res = match name.as_str() {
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
                            if args.get("include_logs").and_then(|v| v.as_bool()).unwrap_or(false) {
                                val["logs"] = serde_json::json!(
                                    paseo::session_logs_tail(id, 1500).await.unwrap_or_default()
                                );
                            }
                            val
                        }
                        Err(e) => serde_json::json!({ "ok": false, "error": e }),
                    },
                },
            };
            respond_tool(outbound_tx, app, &call_id, &name, res).await;
            continue;
        }

        if name == "dev_start_task" {
            let tier_raw = args.get("tier").and_then(|v| v.as_str()).unwrap_or("").trim();
            let req = paseo::DevTaskRequest {
                project_path: args.get("project_path").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                title: args.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                tier: if matches!(tier_raw, "T0" | "T1" | "T2" | "T3") { tier_raw.to_string() } else { "T1".to_string() },
                goal: args.get("goal").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                context: args.get("context").and_then(|v| v.as_str()).map(|s| s.to_string()),
                constraints: args.get("constraints").and_then(|v| v.as_str()).map(|s| s.to_string()),
                acceptance: args.get("acceptance").and_then(|v| v.as_str()).map(|s| s.to_string()),
                use_worktree: args.get("use_worktree").and_then(|v| v.as_bool()).unwrap_or(false),
                provider: args.get("provider").and_then(|v| v.as_str()).map(|s| s.to_string()),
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
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": format!("missing {f}") })).await;
                continue;
            }
            let job_label = format!("OMP: {}", bound_text(req.title.trim(), 60));
            let verdict = dev_guard_verdict(settings, GuardClass::DevWrite);
            if verdict == GuardVerdict::Deny {
                emit_job(app, &LiveJobEvent {
                    id: call_id.clone(), kind: LiveJobKind::Paseo, label: job_label.clone(),
                    status: LiveJobStatus::Failed, message: Some("access_denied_apps_only".into()),
                });
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "access_denied_apps_only" })).await;
                continue;
            }
            let preview = paseo::format_confirm_preview(&req);
            let rx = match verdict {
                GuardVerdict::Deny => unreachable!("denied above"),
                GuardVerdict::Allow => {
                    let (tx, rx) = oneshot::channel();
                    let _ = tx.send(true);
                    rx
                }
                GuardVerdict::Confirm => {
                    stage_confirm(app, pending_os, OsAction::Shell { command: preview.clone(), shell: None, cwd: None }, &call_id, &group_id, cancel, "dev_task", preview).await
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let pending_cleanup = Arc::clone(pending_os);
            let open_runs = Arc::clone(open_paseo_runs);
            let jobs_cleanup = Arc::clone(jobs);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let approved = matches!(tokio::time::timeout(Duration::from_secs(120), rx).await, Ok(Ok(true)));
                drop_pending_confirm(&pending_cleanup, &c_id).await;
                if !approved {
                    emit_job(&app_h, &LiveJobEvent {
                        id: c_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                        status: LiveJobStatus::Cancelled, message: Some("declined".into()),
                    });
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "declined" })).await;
                    return;
                }
                let res = match paseo::start_dev_task(&req).await {
                    Ok(started) => {
                        let agent_id = started.agent_id.clone();
                        let title = started.title.clone().unwrap_or_else(|| req.title.clone());
                        let project_path = started.cwd.clone().unwrap_or_else(|| req.project_path.clone());
                        open_runs.lock().await.insert(agent_id.clone(), paseo::OpenPaseoRun {
                            agent_id: agent_id.clone(), title: title.clone(), project_path: project_path.clone(),
                        });
                        jobs_cleanup.lock().await.insert(agent_id.clone(), LiveJobRecord {
                            id: agent_id.clone(), kind: LiveJobKind::Paseo,
                            label: job_label.clone(), server: None, tool_name: c_name.clone(),
                            responded: Arc::new(AtomicBool::new(true)),
                        });
                        emit_job(&app_h, &LiveJobEvent {
                            id: agent_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                            status: LiveJobStatus::Running, message: None,
                        });
                        serde_json::json!({ "ok": true, "agent_id": agent_id, "status": started.status, "title": title, "project_path": project_path })
                    }
                    Err(e) => {
                        emit_job(&app_h, &LiveJobEvent {
                            id: c_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                            status: LiveJobStatus::Failed, message: Some(bound_text(&e, 160)),
                        });
                        serde_json::json!({ "ok": false, "error": e })
                    }
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }

        if name == "dev_send_followup" {
            let session_id = args.get("session_id").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let message = args.get("message").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let behavior_raw = args.get("behavior").and_then(|v| v.as_str()).unwrap_or("steer").trim();
            if session_id.is_empty() || message.is_empty() {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing session_id or message" })).await;
                continue;
            }
            if !matches!(behavior_raw, "steer" | "queue" | "interrupt") {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "invalid_behavior" })).await;
                continue;
            }
            let behavior = behavior_raw.to_string();
            let job_label = format!("OMP: {}", bound_text(&message, 60));
            let verdict = dev_guard_verdict(settings, GuardClass::DevWrite);
            if verdict == GuardVerdict::Deny {
                emit_job(app, &LiveJobEvent {
                    id: call_id.clone(), kind: LiveJobKind::Paseo, label: job_label.clone(),
                    status: LiveJobStatus::Failed, message: Some("access_denied_apps_only".into()),
                });
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "access_denied_apps_only" })).await;
                continue;
            }
            let preview: String = format!("Сессия: {session_id}\nПоведение: {behavior}\n\n{message}").chars().take(1800).collect();
            let rx = match verdict {
                GuardVerdict::Deny => unreachable!("denied above"),
                GuardVerdict::Allow => {
                    let (tx, rx) = oneshot::channel();
                    let _ = tx.send(true);
                    rx
                }
                GuardVerdict::Confirm => {
                    stage_confirm(app, pending_os, OsAction::Shell { command: preview.clone(), shell: None, cwd: None }, &call_id, &group_id, cancel, "dev_followup", preview).await
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let pending_cleanup = Arc::clone(pending_os);
            let open_runs = Arc::clone(open_paseo_runs);
            let jobs_cleanup = Arc::clone(jobs);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let approved = matches!(tokio::time::timeout(Duration::from_secs(120), rx).await, Ok(Ok(true)));
                drop_pending_confirm(&pending_cleanup, &c_id).await;
                if !approved {
                    emit_job(&app_h, &LiveJobEvent {
                        id: c_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                        status: LiveJobStatus::Cancelled, message: Some("declined".into()),
                    });
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "declined" })).await;
                    return;
                }
                let res = match paseo::send_followup(&session_id, &message, &behavior).await {
                    Ok(v) => {
                        let title = {
                            let mut runs = open_runs.lock().await;
                            runs.entry(session_id.clone())
                                .or_insert_with(|| paseo::OpenPaseoRun {
                                    agent_id: session_id.clone(),
                                    title: bound_text(&message, 80),
                                    project_path: String::new(),
                                })
                                .title
                                .clone()
                        };
                        jobs_cleanup.lock().await.insert(session_id.clone(), LiveJobRecord {
                            id: session_id.clone(), kind: LiveJobKind::Paseo,
                            label: format!("OMP: {}", bound_text(&title, 60)), server: None,
                            tool_name: c_name.clone(), responded: Arc::new(AtomicBool::new(true)),
                        });
                        emit_job(&app_h, &LiveJobEvent {
                            id: session_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                            status: LiveJobStatus::Running, message: None,
                        });
                        serde_json::json!({ "ok": true, "agent_id": session_id, "session_id": session_id, "result": v })
                    }
                    Err(e) => {
                        emit_job(&app_h, &LiveJobEvent {
                            id: c_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                            status: LiveJobStatus::Failed, message: Some(bound_text(&e, 160)),
                        });
                        serde_json::json!({ "ok": false, "error": e })
                    }
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }

        if name == "dev_stop_session" {
            let session_id = args.get("session_id").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            if session_id.is_empty() {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "missing session_id" })).await;
                continue;
            }
            let job_label = format!("OMP: {}", bound_text(&session_id, 40));
            let verdict = dev_guard_verdict(settings, GuardClass::DevWrite);
            if verdict == GuardVerdict::Deny {
                emit_job(app, &LiveJobEvent {
                    id: call_id.clone(), kind: LiveJobKind::Paseo, label: job_label.clone(),
                    status: LiveJobStatus::Failed, message: Some("access_denied_apps_only".into()),
                });
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "access_denied_apps_only" })).await;
                continue;
            }
            let rx = match verdict {
                GuardVerdict::Deny => unreachable!("denied above"),
                GuardVerdict::Allow => {
                    let (tx, rx) = oneshot::channel();
                    let _ = tx.send(true);
                    rx
                }
                GuardVerdict::Confirm => {
                    let cmd = format!("Остановить сессию разработки: {session_id}");
                    stage_confirm(app, pending_os, OsAction::Shell { command: cmd.clone(), shell: None, cwd: None }, &call_id, &group_id, cancel, "dev_stop", cmd).await
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let pending_cleanup = Arc::clone(pending_os);
            let open_runs = Arc::clone(open_paseo_runs);
            let jobs_cleanup = Arc::clone(jobs);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let approved = matches!(tokio::time::timeout(Duration::from_secs(120), rx).await, Ok(Ok(true)));
                drop_pending_confirm(&pending_cleanup, &c_id).await;
                if !approved {
                    emit_job(&app_h, &LiveJobEvent {
                        id: c_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                        status: LiveJobStatus::Cancelled, message: Some("declined".into()),
                    });
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "declined" })).await;
                    return;
                }
                let res = match paseo::stop_session(&session_id).await {
                    Ok(()) => {
                        open_runs.lock().await.remove(&session_id);
                        let label = jobs_cleanup.lock().await.remove(&session_id)
                            .map(|r| r.label).unwrap_or_else(|| job_label.clone());
                        emit_job(&app_h, &LiveJobEvent {
                            id: session_id.clone(), kind: LiveJobKind::Paseo, label,
                            status: LiveJobStatus::Cancelled, message: None,
                        });
                        serde_json::json!({ "ok": true, "session_id": session_id })
                    }
                    Err(e) => {
                        emit_job(&app_h, &LiveJobEvent {
                            id: c_id.clone(), kind: LiveJobKind::Paseo, label: job_label,
                            status: LiveJobStatus::Failed, message: Some(bound_text(&e, 160)),
                        });
                        serde_json::json!({ "ok": false, "error": e })
                    }
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }

        if name == "os_list_windows" {
            let windows = os::list_open_windows();
            let res = serde_json::json!({ "ok": true, "windows": windows });
            respond_tool(outbound_tx, app, &call_id, &name, res).await;
            continue;
        }
        if name.starts_with("plugin__") {
            let app_h = app.clone();
            let out_tx = outbound_tx.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let args_val = args.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let Some(ext) = app_h.try_state::<crate::extensions::ExtensionsManager>() else {
                    respond_tool(
                        &out_tx,
                        &app_h,
                        &c_id,
                        &c_name,
                        serde_json::json!({ "ok": false, "error": "extensions_not_initialized" }),
                    )
                    .await;
                    return;
                };
                let Some((plugin, tool)) = ext.resolve_wire_tool(&c_name) else {
                    respond_tool(
                        &out_tx,
                        &app_h,
                        &c_id,
                        &c_name,
                        serde_json::json!({ "ok": false, "error": "plugin_tool_not_found" }),
                    )
                    .await;
                    return;
                };
                let exec = ext.execute_plugin_tool(&plugin.id, &tool.name, args_val).await;
                let res = serde_json::json!({
                    "ok": exec.ok,
                    "pluginId": exec.plugin_id,
                    "tool": exec.tool_name,
                    "durationMs": exec.duration_ms,
                    "output": exec.output,
                    "error": exec.error,
                });
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "mcp_list_resources" {
            let server = args
                .get("server")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let mcp_pool = Arc::clone(mcp);
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                if server.is_empty() {
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "missing_server" })).await;
                    return;
                }
                let key = format!("res-list:{c_id}");
                let srv = server.clone();
                let res = match tokio::task::spawn_blocking(move || mcp::list_resources_with_key(&mcp_pool, &key, &srv)).await {
                    Ok(Ok(resources)) => serde_json::json!({ "ok": true, "server": server, "resources": resources }),
                    Ok(Err(e)) => serde_json::json!({ "ok": false, "error": e.to_string() }),
                    Err(e) => serde_json::json!({ "ok": false, "error": format!("worker_failed: {e}") }),
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "mcp_read_resource" {
            let server = args
                .get("server")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let uri = args
                .get("uri")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let mcp_pool = Arc::clone(mcp);
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                if server.is_empty() || uri.is_empty() {
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "missing_server_or_uri" })).await;
                    return;
                }
                let key = format!("res-read:{c_id}");
                let srv = server.clone();
                let u = uri.clone();
                let res = match tokio::task::spawn_blocking(move || mcp::read_resource_with_key(&mcp_pool, &key, &srv, &u)).await {
                    Ok(Ok(contents)) => {
                        let bounded = mcp::bound_mcp_content(contents, mcp::DEFAULT_MCP_CONTENT_MAX_CHARS);
                        serde_json::json!({ "ok": true, "server": server, "uri": uri, "contents": bounded })
                    }
                    Ok(Err(e)) => serde_json::json!({ "ok": false, "error": e.to_string() }),
                    Err(e) => serde_json::json!({ "ok": false, "error": format!("worker_failed: {e}") }),
                };
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "webhook_send" {
            let url = args.get("url").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            let event = args.get("event").and_then(|v| v.as_str()).unwrap_or("tempo.event").trim().to_string();
            let payload = args.get("payload").cloned().unwrap_or_else(|| serde_json::json!({}));
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let res = crate::extensions::webhooks::send_outbound_webhook(&url, &event, &payload, None, 10_000).await;
                respond_tool(
                    &out_tx,
                    &app_h,
                    &c_id,
                    &c_name,
                    serde_json::json!({
                        "ok": res.ok,
                        "status": res.status,
                        "body": res.body,
                        "error": res.error,
                    }),
                )
                .await;
            })
            .await;
            continue;
        }
        if name.starts_with("mcp__") {
            // Tier 1: `mcp__server__tool`. The client is blocking stdio, so
            // it runs on spawn_blocking; checkout/retire keeps the process
            // alive across calls while never parking the voice loop.
            let parts: Vec<&str> = name.splitn(3, "__").collect();
            let (server, tool) = match parts.as_slice() {
                [_, s, t] => (*s, *t),
                _ => {
                    emit_job(app, &LiveJobEvent {
                        id: call_id.clone(),
                        kind: LiveJobKind::Mcp,
                        label: bound_text(&name, 80),
                        status: LiveJobStatus::Failed,
                        message: Some("malformed_mcp_name".into()),
                    });
                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "malformed_mcp_name" })).await;
                    continue;
                }
            };
            // Read-only MCP tools (explicitly annotated `readOnlyHint: true`
            // without `destructiveHint: true`, or allow-listed in `readOnlyTools`)
            // run autonomously under `McpRead`. All other MCP tools fail closed
            // to `GuardClass::Mcp` (confirm at `ask`/`apps`, allow at `full`/auto_approve).
            let is_read_only = mcp.lock().unwrap().is_tool_read_only(server, tool);
            let verdict = {
                let snap = settings.read().unwrap();
                let class = if is_read_only {
                    GuardClass::McpRead
                } else {
                    GuardClass::Mcp
                };
                guard(snap.access_level, snap.auto_approve, class)
            };
            if verdict == GuardVerdict::Deny {
                emit_job(app, &LiveJobEvent {
                    id: call_id.clone(),
                    kind: LiveJobKind::Mcp,
                    label: format!("mcp: {server}::{}", bound_text(tool, 40)),
                    status: LiveJobStatus::Failed,
                    message: Some("mcp_denied".into()),
                });
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "mcp_denied" })).await;
                continue;
            }
            // Confirm stages the card NOW (fast: insert + emit only) but the
            // decision is awaited INSIDE the worker below — awaiting here
            // would park the WebSocket read loop for up to 120 s (R03).
            let rx_opt = match verdict {
                GuardVerdict::Deny => unreachable!("denied above"),
                GuardVerdict::Allow => None,
                GuardVerdict::Confirm => Some(
                    stage_confirm(
                        app,
                        pending_os,
                        OsAction::Shell { command: format!("mcp: {server}::{tool}"), shell: None, cwd: None },
                        &call_id,
                        &group_id,
                        cancel,
                        "shell",
                        format!("mcp: {server}::{tool}"),
                    )
                    .await,
                ),
            };
            let timeout = mcp.lock().unwrap().call_timeout();
            let mcp_pool = Arc::clone(mcp);
            let server_name = server.to_string();
            let tool_name = tool.to_string();
            let args_clone = args.clone();
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let pending_cleanup = Arc::clone(pending_os);
            let jobs_cleanup = Arc::clone(jobs);
            let mcp_kill = Arc::clone(mcp);
            let job_label = format!("mcp: {server}::{}", bound_text(tool, 40));
            // Registered before the confirm wait so `live_cancel_job` can
            // stop the call while the card is still on screen (cancellation
            // before launch: the worker below then sees the claim taken /
            // record gone and stays silent; the cancel owns the response).
            jobs.lock().await.insert(
                call_id.clone(),
                LiveJobRecord {
                    id: call_id.clone(),
                    kind: LiveJobKind::Mcp,
                    label: job_label.clone(),
                    server: Some(server.to_string()),
                    tool_name: name.clone(),
                    responded: Arc::new(AtomicBool::new(false)),
                },
            );
            emit_job(app, &LiveJobEvent {
                id: call_id.clone(),
                kind: LiveJobKind::Mcp,
                label: job_label.clone(),
                status: LiveJobStatus::Running,
                message: None,
            });
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                if let Some(rx) = rx_opt {
                    let timeout = tokio::time::timeout(Duration::from_secs(120), rx).await;
                    let approved = matches!(timeout, Ok(Ok(true)));
                    // Timeout/decline/drop must not strand the staged entry.
                    drop_pending_confirm(&pending_cleanup, &c_id).await;
                    if !approved {
                        // Claim-gated: if a user cancel already claimed
                        // (record may be gone or claim spent), it owns the
                        // terminal response — stay silent here.
                        let claimed = jobs_cleanup
                            .lock()
                            .await
                            .remove(&c_id)
                            .is_some_and(|rec| rec.claim_response());
                        if claimed {
                            emit_job(&app_h, &LiveJobEvent {
                                id: c_id.clone(),
                                kind: LiveJobKind::Mcp,
                                label: job_label,
                                status: LiveJobStatus::Cancelled,
                                message: Some("declined".into()),
                            });
                            respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({ "ok": false, "error": "declined" })).await;
                        }
                        return;
                    }
                }
                // Keyed call on the blocking pool: the supervisor lock is
                // never held across spawn/call, the client's own roundtrip
                // deadline bounds initialize+call, and registration under
                // THIS call id lets cancel/timeout kill only this child.
                // A missing binary answers `mcp_unavailable` from the thread.
                let call_key = c_id.clone();
                let call_res = tokio::task::spawn_blocking(move || {
                    match mcp::call_with_key(&mcp_pool, &call_key, &server_name, &tool_name, args_clone) {
                        Ok(content) => Ok(content),
                        Err(mcp::McpError::Protocol(e)) if e.starts_with("unknown server") => {
                            Err(serde_json::json!({ "ok": false, "error": "mcp_not_configured", "server": server_name }))
                        }
                        Err(mcp::McpError::Timeout) => {
                            Err(serde_json::json!({ "ok": false, "error": "mcp_timeout" }))
                        }
                        Err(mcp::McpError::Spawn(e)) => {
                            Err(serde_json::json!({ "ok": false, "error": format!("mcp_unavailable: {e}") }))
                        }
                        Err(e) => Err(serde_json::json!({ "ok": false, "error": format!("mcp_error: {e}") })),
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
                        mcp_kill.lock().unwrap().kill_checked_out(&c_id);
                        serde_json::json!({ "ok": false, "error": "mcp_timeout" })
                    }
                };
                // Exactly-one terminal response: claim via the record. If
                // a user cancel claimed first (or already untracked the
                // job), it owns the response + job event — stay silent.
                let claimed = jobs_cleanup
                    .lock()
                    .await
                    .remove(&c_id)
                    .is_some_and(|rec| rec.claim_response());
                if claimed {
                    let ok = res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    emit_job(&app_h, &LiveJobEvent {
                        id: c_id.clone(),
                        kind: LiveJobKind::Mcp,
                        label: job_label,
                        status: if ok { LiveJobStatus::Completed } else { LiveJobStatus::Failed },
                        message: if ok {
                            None
                        } else {
                            Some(bound_text(
                                res.get("error").and_then(|e| e.as_str()).unwrap_or("mcp_error"),
                                160,
                            ))
                        },
                    });
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
                }
            })
            .await;
            continue;
        }
        if name == "os_list_clis" {
            let res = os::discover_cli_tools();
            respond_tool(outbound_tx, app, &call_id, &name, res).await;
            continue;
        }
        if name == "os_list_apps" {
            let allowlist = os::load_allowlist(app);
            let mut allowed: Vec<String> = allowlist.keys().cloned().collect();
            allowed.sort();
            let res = serde_json::json!({ "ok": true, "apps": allowed });
            respond_tool(outbound_tx, app, &call_id, &name, res).await;
            continue;
        }
        if name == "tempo_command" || name == "tempo_context" || extra_tools.read().unwrap().contains_key(&name) {
            // Webview-hosted call: builtins (`tempo_*`) plus Slice D dynamic
            // registrations. Unknown names never reach here — the registry
            // lookup fails closed and the call falls to unknown_tool below.
            let (tx, rx) = oneshot::channel();
            pending_tools.lock().await.insert(
                call_id.clone(),
                PendingTool { group_id: group_id.clone(), cancel, tx },
            );
            let _ = app.emit(
                "live://tool",
                serde_json::json!({
                    "id": call_id,
                    "name": name,
                    "args": args
                }),
            );

            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            let pending_cleanup = Arc::clone(pending_tools);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                // Bounded wait (B3): a webview tool that never answers must
                // not hang Gemini forever. On timeout, remove the pending
                // entry and send a named error response — only if the
                // entry was still ours to remove (a result that raced in
                // via `live_tool_result` already owns the response).
                // Channel-closed (sweep/stop dropped the sender) stays
                // silent: the turn is over, nothing waits for an answer.
                match tokio::time::timeout(Duration::from_secs(120), rx).await {
                    Ok(Ok(res)) => {
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
                    }
                    Ok(Err(_)) => {}
                    Err(_) => {
                        let still_pending = pending_cleanup.lock().await.remove(&c_id).is_some();
                        if still_pending {
                            let res = serde_json::json!({
                                "ok": false,
                                "error": "tool_timeout",
                                "name": c_name.clone(),
                            });
                            respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
                        }
                    }
                }
            })
            .await;
        } else if name.starts_with("os_") {
            // `os_look_at_screen` is handled here, NOT via parse/classify/
            // execute. The pure `look_decision` is the grant rule: capture
            // only while the USER mode is Continuous; the model never
            // changes the mode (not even to off). Success means a real
            // frame was captured AND sent.
            if name == "os_look_at_screen" {
                let requested = VisionMode::parse(
                    args.get("mode").and_then(|v| v.as_str()).unwrap_or("once"),
                );
                let requested = match requested {
                    Ok(m) => m,
                    Err(e) => {
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": e })).await;
                        continue;
                    }
                };
                let user_mode = *vision_mode.read().unwrap();
                match look_decision(user_mode, requested) {
                    LookDecision::Deny(code) => {
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": code })).await;
                    }
                    LookDecision::Capture => {
                        let target = *vision_target.read().unwrap();
                        match capture_frame_throttled(target) {
                            Ok(frame) => {
                                *last_monitor.write().unwrap() = Some(frame.monitor);
                                let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
                                if outbound_tx.send(OutboundMsg::Video(b64)).await.is_err() {
                                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "session_closed" })).await;
                                } else {
                                    // Success only now: a real frame is on
                                    // the wire. Mode untouched (user-owned).
                                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": true })).await;
                                }
                            }
                            Err(_) => {
                                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "capture_failed" })).await;
                            }
                        }
                    }
                }
                continue;
            }
            // R02: a pending confirm card blocks model-driven GUI tools.
            // Answer `confirm_pending` without executing or staging anything.
            if pending_os_blocks_tool(&name, !pending_os.lock().await.is_empty()) {
                let res = serde_json::json!({ "ok": false, "error": "confirm_pending" });
                respond_tool(outbound_tx, app, &call_id, &name, res).await;
                continue;
            }
            // OS tool call executed in Rust
            let action_res = parse_os_action(&name, &args, vision_mode);
            let action = match action_res {
                Ok(a) => a,
                Err(e) => {
                    let res = serde_json::json!({ "ok": false, "error": e });
                    respond_tool(outbound_tx, app, &call_id, &name, res).await;
                    continue;
                }
            };

            let fg = os::get_foreground_window_info();
            let class = classify_action(&action, fg.as_ref());
            let full_access = settings.read().unwrap().access_level == AccessLevel::Full;

            // In Full PC Control mode (user explicitly enabled PC control + full
            // access), allow `os_shell` to run directly on a bounded 30s worker
            // instead of blocking every PowerShell/CLI-Anything command on a card.
            let direct_shell = matches!(action, OsAction::Shell { .. })
                && full_access
                && os_armed.load(Ordering::SeqCst);

            match class {
                ActionClass::Safe => {
                    let mon = *last_monitor.read().unwrap();
                    let exec_res = os::execute_with_access(action, app, mon.as_ref(), full_access)
                        .unwrap_or_else(|e| serde_json::json!({ "ok": false, "error": e.message }));
                    respond_tool(outbound_tx, app, &call_id, &name, exec_res).await;
                }
                ActionClass::Armed => {
                    if !os_armed.load(Ordering::SeqCst) {
                        awaiting_arm.store(true, Ordering::SeqCst);
                        let _ = app.emit(
                            "live://state",
                            LiveStatus {
                                state: LiveState::Listening,
                                model: session_cfg.model.clone(),
                                vision: *vision_mode.read().unwrap(),
                                os_armed: os_armed.load(Ordering::SeqCst),
                                awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                since_ms: None,
                                error: None,
                            },
                        );
                        let res = serde_json::json!({ "ok": false, "error": "os_not_armed" });
                        respond_tool(outbound_tx, app, &call_id, &name, res).await;
                    } else {
                        let mon = *last_monitor.read().unwrap();
                        let exec_res =
                            os::execute_with_access(action, app, mon.as_ref(), full_access)
                                .unwrap_or_else(|e| {
                                    serde_json::json!({ "ok": false, "error": e.message })
                                });
                        respond_tool(outbound_tx, app, &call_id, &name, exec_res).await;
                    }
                }
                ActionClass::Confirm if direct_shell => {
                    let out_tx = outbound_tx.clone();
                    let app_h = app.clone();
                    let c_id = call_id.clone();
                    let c_name = name.clone();
                    let mon = *last_monitor.read().unwrap();
                    spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                        let app_bg = app_h.clone();
                        let exec_task = tokio::task::spawn_blocking(move || {
                            os::execute_with_access(action, &app_bg, mon.as_ref(), true)
                        });
                        let res = match tokio::time::timeout(Duration::from_secs(30), exec_task).await {
                            Ok(Ok(Ok(v))) => v,
                            Ok(Ok(Err(e))) => serde_json::json!({ "ok": false, "error": e.message }),
                            Ok(Err(_)) => serde_json::json!({ "ok": false, "error": "shell_task_panicked" }),
                            Err(_) => serde_json::json!({ "ok": false, "error": "shell_timeout_30s" }),
                        };
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
                    })
                    .await;
                }
                ActionClass::Confirm => {
                    let kind_str = match &action {
                        OsAction::Shell { .. } => "shell",
                        OsAction::WindowAction {
                            action: WindowAction::Close,
                            ..
                        } => "window-close",
                        OsAction::RecycleFile { .. } => "recycle-file",
                        _ => "shell",
                    };
                    let cmd_str = match &action {
                        OsAction::Shell { command, .. } => command.clone(),
                        OsAction::WindowAction { title, .. } => title.clone(),
                        OsAction::RecycleFile { path } => path.clone(),
                        OsAction::TypeText { text } => text.clone(),
                        OsAction::PressKeys { keys } => keys.join("+"),
                        _ => String::new(),
                    };
                    let rx = stage_confirm(
                        app,
                        pending_os,
                        action.clone(),
                        &call_id,
                        &group_id,
                        cancel,
                        kind_str,
                        cmd_str,
                    )
                    .await;
                    let out_tx = outbound_tx.clone();
                    let app_h = app.clone();
                    let c_id = call_id.clone();
                    let c_name = name.clone();
                    let pending_cleanup = Arc::clone(pending_os);
                    let mon = *last_monitor.read().unwrap();
                    spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                        let timeout = tokio::time::timeout(Duration::from_secs(120), rx).await;
                        let approved = match timeout {
                            Ok(Ok(appr)) => appr,
                            _ => false, // 120 s elapsed or channel dropped -> decline
                        };
                        // Timeout/decline/drop must not strand the staged
                        // entry (it would block later GUI calls forever).
                        drop_pending_confirm(&pending_cleanup, &c_id).await;
                        let res = if approved {
                            let app_bg = app_h.clone();
                            let exec_task = tokio::task::spawn_blocking(move || {
                                os::execute_with_access(action, &app_bg, mon.as_ref(), full_access)
                            });
                            match tokio::time::timeout(Duration::from_secs(30), exec_task).await {
                                Ok(Ok(Ok(v))) => v,
                                Ok(Ok(Err(e))) => serde_json::json!({ "ok": false, "error": e.message }),
                                Ok(Err(_)) => serde_json::json!({ "ok": false, "error": "exec_task_panicked" }),
                                Err(_) => serde_json::json!({ "ok": false, "error": "exec_timeout_30s" }),
                            }
                        } else {
                            serde_json::json!({ "ok": false, "error": "declined" })
                        };
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
                    })
                    .await;
                }
            }
        } else {
            // Unknown tool (model hallucination, typo, removed tool): answer
            // explicitly — Gemini waits for a ToolResponse per call_id, and
            // silence here hangs the turn forever.
            respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "unknown_tool", "name": name.clone() })).await;
        }
    }
}

/// Reads one `[0, 1000]` grid coordinate. Accepts integers (the declared
/// wire type) and whole-valued floats the model sometimes emits (`500.0`);
/// anything else is `None`, never a silent zero.
pub(crate) fn parse_grid_coord(v: Option<&serde_json::Value>) -> Option<i32> {
    let v = v?;
    if let Some(n) = v.as_i64() {
        return Some(n.clamp(0, 1000) as i32);
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() {
            return Some((f.round() as i64).clamp(0, 1000) as i32);
        }
    }
    None
}

pub(crate) fn parse_os_action(
    name: &str,
    args: &serde_json::Value,
    // Deliberately unused: parsing must never mutate session state. The
    // one arm that used to write here (`os_look_at_screen` setting the
    // vision mode) was the model self-grant bug — look is intercepted in
    // `handle_incoming_tool_calls` behind the user vision grant.
    _vision_mode: &Arc<RwLock<VisionMode>>,
) -> Result<OsAction, String> {
    match name {
        "os_list_apps" | "os_list_clis" => Err("handled_directly".into()),
        "os_launch_app" => {
            let app_name = args
                .get("name")
                .and_then(|v| v.as_str())
                .ok_or("missing name")?;
            let launch_args = args
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            Ok(OsAction::LaunchApp {
                name: app_name.to_string(),
                args: launch_args,
            })
        }
        "os_list_windows" => Err("handled_directly".into()),
        "os_focus_window" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .ok_or("missing title")?;
            // An empty query matches the first titled window downstream —
            // refuse it here instead of acting on an arbitrary window.
            if title.trim().is_empty() {
                return Err("empty title".into());
            }
            Ok(OsAction::FocusWindow {
                title: title.to_string(),
            })
        }
        "os_window_action" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .ok_or("missing title")?;
            if title.trim().is_empty() {
                return Err("empty title".into());
            }
            let act_str = args
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or("missing action")?;
            let action = match act_str.to_lowercase().as_str() {
                "minimize" => WindowAction::Minimize,
                "restore" | "unminimize" => WindowAction::Restore,
                "maximize" => WindowAction::Maximize,
                "close" => WindowAction::Close,
                _ => return Err("invalid window action".into()),
            };
            Ok(OsAction::WindowAction {
                title: title.to_string(),
                action,
            })
        }
        "os_type_text" => {
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or("missing text")?;
            Ok(OsAction::TypeText {
                text: text.to_string(),
            })
        }
        "os_press_keys" => {
            let keys_arr = args
                .get("keys")
                .and_then(|v| v.as_array())
                .ok_or("missing keys")?;
            let keys: Vec<String> = keys_arr
                .iter()
                .filter_map(|k| k.as_str().map(|s| s.to_string()))
                .collect();
            Ok(OsAction::PressKeys { keys })
        }
        "os_click" => {
            let x = parse_grid_coord(args.get("x")).ok_or("missing x")?;
            let y = parse_grid_coord(args.get("y")).ok_or("missing y")?;
            let btn_str = args
                .get("button")
                .and_then(|v| v.as_str())
                .unwrap_or("left");
            let button = match btn_str {
                "right" => os::Button::Right,
                "middle" => os::Button::Middle,
                _ => os::Button::Left,
            };
            Ok(OsAction::Click { x, y, button })
        }
        "os_move_mouse" => {
            let x = parse_grid_coord(args.get("x")).ok_or("missing x")?;
            let y = parse_grid_coord(args.get("y")).ok_or("missing y")?;
            Ok(OsAction::MoveMouse { x, y })
        }
        "os_scroll" => {
            let dx = args.get("dx").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let dy = args.get("dy").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            Ok(OsAction::Scroll { dx, dy })
        }
        "os_volume" => {
            let delta = args
                .get("delta")
                .and_then(|v| v.as_i64())
                .ok_or("missing delta")? as i32;
            Ok(OsAction::Volume { delta })
        }
        "os_lock_screen" => Ok(OsAction::LockScreen),
        "os_recycle_file" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or("missing path")?;
            Ok(OsAction::RecycleFile {
                path: path.to_string(),
            })
        }
        "os_shell" => {
            let command = args
                .get("command")
                .and_then(|v| v.as_str())
                .ok_or("missing command")?;
            let shell = args
                .get("shell")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let cwd = args
                .get("cwd")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            Ok(OsAction::Shell {
                command: command.to_string(),
                shell,
                cwd,
            })
        }
        "os_look_at_screen" => {
            let mode_str = args
                .get("mode")
                .and_then(|v| v.as_str())
                .unwrap_or("once");
            let mode = VisionMode::parse(mode_str)?;
            // No state write here: the caller intercepts this tool behind
            // the user vision grant and sends a real frame itself.
            Ok(OsAction::LookAtScreen { mode })
        }
        _ => Err("unknown_tool".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_grid_coord_accepts_int_and_whole_float() {
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(500))), Some(500));
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(500.0))), Some(500));
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(499.6))), Some(500));
        // Clamps, never wraps or errors on range.
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(-5))), Some(0));
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(1200))), Some(1000));
        // Garbage is None, never a silent zero.
        assert_eq!(parse_grid_coord(Some(&serde_json::json!("500"))), None);
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(null))), None);
        assert_eq!(parse_grid_coord(None), None);
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(f64::NAN))), None);
    }

    #[test]
    fn test_look_decision_requires_user_continuous_and_never_model_mode() {
        use super::LookDecision::*;
        // User Continuous: model capture allowed (once or continuous ask).
        assert_eq!(look_decision(VisionMode::Continuous, VisionMode::Once), Capture);
        assert_eq!(look_decision(VisionMode::Continuous, VisionMode::Continuous), Capture);
        // User Off (incl. after a one-shot IPC returned Off): model gets
        // nothing — no unlimited frames, no escalation to Continuous.
        assert_eq!(look_decision(VisionMode::Off, VisionMode::Once), Deny("vision_not_granted"));
        assert_eq!(look_decision(VisionMode::Off, VisionMode::Continuous), Deny("vision_not_granted"));
        // Model can never change the mode in either direction.
        assert_eq!(look_decision(VisionMode::Continuous, VisionMode::Off), Deny("vision_mode_user_controlled"));
        assert_eq!(look_decision(VisionMode::Off, VisionMode::Off), Deny("vision_mode_user_controlled"));
    }

    #[test]
    fn test_parse_look_at_screen_does_not_grant_vision() {
        // Regression: parsing the model tool used to flip `vision_mode`
        // (model self-grant) and execution reported success with no frame.
        let mode = Arc::new(RwLock::new(VisionMode::Off));
        let action = parse_os_action(
            "os_look_at_screen",
            &serde_json::json!({"mode": "continuous"}),
            &mode,
        )
        .unwrap();
        assert!(matches!(
            action,
            OsAction::LookAtScreen { mode: VisionMode::Continuous }
        ));
        assert_eq!(
            *mode.read().unwrap(),
            VisionMode::Off,
            "parse must not turn vision on"
        );
        // Empty window queries are refused, never matched against the
        // first titled window.
        assert!(parse_os_action(
            "os_focus_window",
            &serde_json::json!({"title": "  "}),
            &mode
        )
        .is_err());
        assert!(parse_os_action(
            "os_window_action",
            &serde_json::json!({"title": "", "action": "minimize"}),
            &mode
        )
        .is_err());
    }

    #[test]
    fn test_parse_window_action_restore_is_distinct_from_maximize() {
        let mode = Arc::new(RwLock::new(VisionMode::Off));
        for act in ["restore", "Restore", "unminimize"] {
            let action = parse_os_action(
                "os_window_action",
                &serde_json::json!({"title": "темпа", "action": act}),
                &mode,
            )
            .unwrap();
            assert_eq!(
                action,
                OsAction::WindowAction {
                    title: "темпа".into(),
                    action: WindowAction::Restore,
                },
                "{act}"
            );
        }
        let restore = OsAction::WindowAction {
            title: "Tempo".into(),
            action: WindowAction::Restore,
        };
        assert_eq!(classify_action(&restore, None), ActionClass::Armed);
        assert!(parse_os_action(
            "os_window_action",
            &serde_json::json!({"title": "Tempo", "action": "bogus"}),
            &mode
        )
        .is_err());
    }

    #[test]
    fn test_parse_os_click_uses_grid() {
        let mode = Arc::new(RwLock::new(VisionMode::Off));
        let action = parse_os_action(
            "os_click",
            &serde_json::json!({"x": 250, "y": 750, "button": "right"}),
            &mode,
        )
        .unwrap();
        assert!(matches!(
            action,
            OsAction::Click { x: 250, y: 750, button: os::Button::Right }
        ));
        let action = parse_os_action("os_move_mouse", &serde_json::json!({"x": 1, "y": 2}), &mode).unwrap();
        assert!(matches!(action, OsAction::MoveMouse { x: 1, y: 2 }));
        assert!(parse_os_action("os_click", &serde_json::json!({"x": 1}), &mode).is_err());
    }

    /// Two pending OS entries sharing one group: `"h"` survives interruption
    /// (Hermes-backed), `"o"` is abandoned. Also seeds the workers pool with
    /// a Survive worker (`"hw"`) and an Abandon worker (`"ow"`) so sweep
    /// tests observe the abort path. Returns the maps plus both receivers
    /// so tests can observe the decline.
    async fn sweep_fixture() -> (
        Arc<Mutex<HashMap<String, PendingOsAction>>>,
        Arc<Mutex<HashMap<String, PendingTool>>>,
        Arc<Mutex<HashMap<String, WorkerHandle>>>,
        oneshot::Receiver<bool>,
        oneshot::Receiver<bool>,
    ) {
        let pending_os: Arc<Mutex<HashMap<String, PendingOsAction>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let pending_tools: Arc<Mutex<HashMap<String, PendingTool>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let workers: Arc<Mutex<HashMap<String, WorkerHandle>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (tx_h, rx_h) = oneshot::channel();
        pending_os.lock().await.insert(
            "h".into(),
            PendingOsAction {
                action: OsAction::Shell { command: "hermes: x".into(), shell: None, cwd: None },
                tool_call_id: "h".into(),
                created_at: Instant::now(),
                group_id: "g".into(),
                cancel: CancelScope::Survive,
                tx: tx_h,
            },
        );
        let (tx_o, rx_o) = oneshot::channel();
        pending_os.lock().await.insert(
            "o".into(),
            PendingOsAction {
                action: OsAction::Shell { command: "rm x".into(), shell: None, cwd: None },
                tool_call_id: "o".into(),
                created_at: Instant::now(),
                group_id: "g".into(),
                cancel: CancelScope::Abandon,
                tx: tx_o,
            },
        );
        (pending_os, pending_tools, workers, rx_h, rx_o)
    }

    /// Seeds one Survive (`"hw"`) and one Abandon (`"ow"`) worker via the
    /// real spawner. Returns the gate senders: dropping them would resolve
    /// `gate.await` with `Err`, finish both tasks and self-remove them from
    /// the pool before the sweep even runs — the exact flake this guards.
    async fn seed_workers(
        workers: &Arc<Mutex<HashMap<String, WorkerHandle>>>,
    ) -> Vec<oneshot::Sender<()>> {
        let mut keeps = Vec::new();
        for (id, scope) in [("hw", CancelScope::Survive), ("ow", CancelScope::Abandon)] {
            let (keep, gate) = oneshot::channel::<()>();
            let (started_tx, started_rx) = oneshot::channel::<()>();
            spawn_tool_worker(workers, id, "g", scope, async move {
                let _ = started_tx.send(());
                let _ = gate.await;
            })
            .await;
            started_rx.await.unwrap();
            keeps.push(keep);
        }
        keeps
    }

    #[tokio::test]
    async fn test_sweep_abandoned_keeps_survivors() {
        let (pending_os, pending_tools, workers, rx_h, rx_o) = sweep_fixture().await;
        let (tx_t, _rx_t) = oneshot::channel();
        pending_tools.lock().await.insert(
            "t".into(),
            PendingTool { group_id: "g".into(), cancel: CancelScope::Abandon, tx: tx_t },
        );
        let _keeps = seed_workers(&workers).await;
        let mcp = Arc::new(std::sync::Mutex::new(mcp::McpSupervisor::new(Duration::from_secs(5))));
        sweep_abandoned(&pending_os, &pending_tools, &workers, &mcp).await;
        // Survivor stays pending; abandoned entries resolve `false`.
        assert!(pending_os.lock().await.contains_key("h"));
        assert!(!pending_os.lock().await.contains_key("o"));
        assert!(pending_tools.lock().await.is_empty());
        assert!(!rx_o.await.unwrap());
        drop(rx_h);
        let pool = workers.lock().await;
        assert!(pool.contains_key("hw"));
        assert!(!pool.contains_key("ow"));
    }

    #[tokio::test]
    async fn test_sweep_cancelled_honours_scope() {
        let (pending_os, pending_tools, workers, _rx_h, rx_o) = sweep_fixture().await;
        let _keeps = seed_workers(&workers).await;
        let mcp = Arc::new(std::sync::Mutex::new(mcp::McpSupervisor::new(Duration::from_secs(5))));
        sweep_cancelled(&pending_os, &pending_tools, &workers, &["h".to_string(), "o".to_string(), "hw".to_string(), "ow".to_string()], &mcp).await;
        // The server cannot kill a Hermes run it only observed.
        assert!(pending_os.lock().await.contains_key("h"));
        assert!(!pending_os.lock().await.contains_key("o"));
        assert!(!rx_o.await.unwrap());
        // Named Abandon worker aborted, Survive worker untouched.
        let pool = workers.lock().await;
        assert!(pool.contains_key("hw"));
        assert!(!pool.contains_key("ow"));
    }

    #[tokio::test]
    async fn test_worker_pool_registers_self_removes_and_aborts() {
        // tauri::async_runtime::spawn lazily creates a global Tokio runtime,
        // so pool mechanics are testable without a Tauri app handle.
        let workers: Arc<Mutex<HashMap<String, WorkerHandle>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (done_tx, done_rx) = oneshot::channel::<()>();
        let (gate_tx, gate_rx) = oneshot::channel::<()>();
        spawn_tool_worker(&workers, "w1", "g1", CancelScope::Abandon, async move {
            // Gate first: without it the body completes instantly and the
            // worker self-removes before the registration assert below runs.
            let _ = gate_rx.await;
            let _ = done_tx.send(());
        })
        .await;
        // Registered synchronously at spawn; the gate keeps it alive.
        assert!(workers.lock().await.contains_key("w1"));
        drop(gate_tx);
        // Body ran, then the worker self-removed.
        done_rx.await.unwrap();
        for _ in 0..100 {
            if !workers.lock().await.contains_key("w1") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(!workers.lock().await.contains_key("w1"));
        // Abort path: removing a live handle drops it, Drop aborts the task.
        let (gate2_tx, gate2_rx) = oneshot::channel::<()>();
        let (started_tx, started_rx) = oneshot::channel::<()>();
        spawn_tool_worker(&workers, "w2", "g1", CancelScope::Abandon, async move {
            let _ = started_tx.send(());
            let _ = gate2_rx.await;
        })
        .await;
        started_rx.await.unwrap();
        assert!(workers.lock().await.contains_key("w2"));
        let handle = workers.lock().await.remove("w2");
        assert!(handle.is_some());
        drop(handle);
        drop(gate2_tx);
        // Re-insert under the same id replaces the old handle (Drop aborts
        // the stale task) — a retry never leaves orphaned double-workers.
        let (d2_tx, d2_rx) = oneshot::channel::<()>();
        spawn_tool_worker(&workers, "w2", "g1", CancelScope::Abandon, async move {
            let _ = d2_tx.send(());
        })
        .await;
        d2_rx.await.unwrap();
        for _ in 0..100 {
            if !workers.lock().await.contains_key("w2") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(!workers.lock().await.contains_key("w2"));
    }

    #[test]
    fn test_pending_os_blocks_gui_tools_only() {
        for name in ["os_click", "os_move_mouse", "os_scroll", "os_press_keys", "os_type_text"] {
            assert!(pending_os_blocks_tool(name, true), "{name} must wait for confirm");
            assert!(!pending_os_blocks_tool(name, false), "{name} must run with empty pending");
        }
        for name in ["os_shell", "os_launch_app", "os_focus_window", "os_volume", "os_lock_screen", "os_look_at_screen"] {
            assert!(!pending_os_blocks_tool(name, true), "{name} is not a gated GUI tool");
        }
    }
}
