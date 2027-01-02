use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, oneshot, Mutex};

use super::annotate::{self, AnnotateKind, AnnotatePayload};
use super::cdp;
use super::context;
use super::escape_hook::EscapeHookGuard;
use super::executor;
use super::grounding;
use super::mcp;
use super::memory::{self, HindsightConfig};
use super::os::{self, classify_action, ActionClass, ExecuteOptions, GuiStep, OsAction, WindowAction};
use super::session::{FunctionCall, SessionConfig};
use super::som;
use super::telemetry::emit_tool_action_log;
use super::uia;
use super::web;
use base64::Engine as _;

use super::types::{
    route_tool_call, AccessLevel, CancelScope, ExecutorMode, LiveSettings, LiveState, LiveStatus,
    OutboundMsg, PendingOsAction, PendingTool, WorkerHandle,
};
use super::vision::{
    capture_frame_fresh, capture_frame_throttled, drop_cached_frame, observe_frame,
    target_monitor_rect, FrameFingerprint, MonitorRect, VisionMode,
};

/// Canonical single-source list of built-in TEMPO webview-hosted direct tools (A1–A4).
pub(crate) const TEMPO_WEBVIEW_TOOL_NAMES: &[&str] = &[
    "tempo_command",
    "tempo_context",
    "tempo_create_note",
    "tempo_notes_search",
    "tempo_notes_read",
    "tempo_notes_update",
    "tempo_notes_open",
    "tempo_notes_delete",
    "tempo_alarms_list",
    "tempo_alarms_manage",
    "tempo_timer",
    "tempo_navigate",
    "tempo_recordings",
    "tempo_stats",
];

pub(super) async fn request_webview_tool(
    app: &AppHandle,
    id: &str,
    name: &str,
    args: &serde_json::Value,
    group_id: &str,
    cancel: CancelScope,
) -> Result<oneshot::Receiver<serde_json::Value>, &'static str> {
    let manager = app.state::<super::LiveManager>();
    let (tx, rx) = oneshot::channel();
    let mut pending = manager.pending_tools.lock().await;
    pending.retain(|_, entry| !entry.tx.is_closed());
    if pending.contains_key(id) {
        return Err("duplicate_tool_call");
    }
    pending.insert(id.to_owned(), PendingTool { group_id: group_id.to_owned(), cancel, tx });
    if app.emit("live://tool", serde_json::json!({ "id": id, "name": name, "args": args })).is_err() {
        pending.remove(id);
        return Err("tool_host_unavailable");
    }
    Ok(rx)
}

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

fn find_element_context_valid(
    expected_target: Option<u32>,
    expected_epoch: u64,
    current_target: Option<u32>,
    current_epoch: u64,
    current_vision: VisionMode,
) -> bool {
    current_vision == VisionMode::Continuous
        && current_target == expected_target
        && current_epoch == expected_epoch
}

/// R02 confirm gate: while any OS action awaits the human decision, the
/// model must not drive raw GUI tools behind the card's back. Pure so the
/// rule is unit-testable without a runtime.
pub(crate) fn pending_os_blocks_tool(name: &str, has_pending: bool) -> bool {
    has_pending
        && matches!(
            name,
            "os_click"
                | "os_click_mark"
                | "os_fill_field"
                | "os_click_element"
                | "os_move_mouse"
                | "os_scroll"
                | "os_press_keys"
                | "os_type_text"
                | "os_gui_batch"
                | "os_delegate_gui"
        )
}

pub(crate) const MAX_DELEGATE_GUI_STEPS: usize = 8;

pub(crate) fn build_delegate_loop_prompt(task: &str, history: &[String]) -> String {
    if history.is_empty() {
        return task.to_string();
    }
    format!(
        "{task}\n\nAlready executed steps (observe the fresh screenshot; do not repeat an uncertain action):\n{}",
        history.join("\n")
    )
}

pub(crate) fn delegate_result_continues(
    step: &GuiStep,
    result: &serde_json::Value,
) -> Result<(), String> {
    const STOP_CODES: &[&str] = &[
        "user_took_control",
        "user_moved_mouse",
        "user_pressed_key",
        "escape_pressed",
        "cancelled",
        "session_paused",
        "desktop_busy",
        "duplicate_action",
        "repeated_action_paused",
        "exec_task_panicked",
    ];
    let failure = result
        .get("error")
        .and_then(|v| v.as_str())
        .or_else(|| result.get("reason").and_then(|v| v.as_str()))
        .unwrap_or("");
    if STOP_CODES.contains(&failure) {
        return Err(failure.to_string());
    }
    if result["ok"] == true && result["verified"] != false && result["verification"] != "failed" {
        return Ok(());
    }
    if matches!(step, GuiStep::Move { .. }) && failure == "cursor_mismatch" {
        return Ok(());
    }
    let mutating = super::safety::is_mutating(&OsAction::GuiBatch { steps: vec![step.clone()] });
    if mutating {
        return Err(if failure.is_empty() {
            "ambiguous_mutation".to_string()
        } else {
            failure.to_string()
        });
    }
    Ok(())
}

pub(crate) fn delegate_safety_stop(
    class: ActionClass,
    safety: super::safety::Decision,
    armed: bool,
) -> Option<&'static str> {
    use super::safety::Decision;
    if safety == Decision::Block {
        return Some("safety_blocked");
    }
    if class == ActionClass::Confirm {
        return Some("terminal_confirm_required");
    }
    if safety == Decision::Confirm && (class != ActionClass::Armed || armed) {
        return Some("approval_required");
    }
    if class == ActionClass::Armed && !armed {
        return Some("os_not_armed");
    }
    None
}

async fn delegate_stop_code(
    app: &AppHandle,
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    epoch: u64,
) -> Option<&'static str> {
    if let Err(code) = app.state::<super::manager::LiveManager>().check_desktop(epoch) {
        return Some(code);
    }
    if app.state::<super::manager::LiveManager>().task_ledger.has_pending()
        || !pending_os.lock().await.is_empty()
    {
        return Some("confirm_pending");
    }
    None
}

/// Answers one tool call on both channels: the model gets its ToolResponse
/// (always carrying BOTH the call `id` and the tool `name` — Gemini pairs
/// responses by id and the name keeps the transcript honest) and the UI
/// gets `live://tool-done`.
pub(super) async fn respond_tool(
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    app: &AppHandle,
    call_id: &str,
    name: &str,
    result: serde_json::Value,
) {
    respond_tool_rich(outbound_tx, app, call_id, name, result, None, false).await;
}

const REFUSED_TURNS_LIMIT: u32 = 3;

#[derive(Debug, Default)]
pub(super) struct RefusalStreakTracker {
    last: Option<(String, String)>,
    streak: u32,
}

impl RefusalStreakTracker {
    pub(super) fn reset(&mut self) {
        *self = Self::default();
    }

    fn record(&mut self, name: &str, error: Option<&str>) -> u32 {
        let Some(error) = error else {
            self.reset();
            return 0;
        };
        if matches!(error, "duplicate_action" | "duplicate_action_skipped" | "desktop_busy" | "cancelled" | "confirm_pending" | "session_paused" | "user_took_control") {
            return 0;
        }
        if !self.last.as_ref().is_some_and(|(tool, reason)| tool == name && reason == error) {
            self.last = Some((name.to_owned(), error.to_owned()));
            self.streak = 0;
        }
        self.streak = self.streak.saturating_add(1);
        self.streak
    }
}

pub(crate) fn apply_refusal_loop_breaker(result: &mut serde_json::Value, streak: u32) -> bool {
    if streak < REFUSED_TURNS_LIMIT {
        return false;
    }
    if let Some(obj) = result.as_object_mut() {
        obj.insert("refusedTurnsLimitReached".into(), serde_json::json!(true));
        obj.insert("consecutiveFailures".into(), serde_json::json!(streak));
        obj.insert(
            "stopHint".into(),
            serde_json::json!(
                "The same tool failed repeatedly for this step. Do not repeat that operation. The session is NOT locked. Inspect the current state, use a different permitted method or ask one specific question. Follow the user's next request normally."
            ),
        );
        return true;
    }
    false
}

pub(crate) fn tool_done_verified(ok: bool, result: &serde_json::Value) -> bool {
    ok && (result.get("verified").and_then(serde_json::Value::as_bool) == Some(true)
        || result.get("fieldVerified").and_then(serde_json::Value::as_bool) == Some(true))
}

/// Annotates a failed tool response so Gemini Live cannot gloss over errors
/// and hallucinate success.
pub(crate) fn enrich_tool_failure_payload(result: &mut serde_json::Value, ok: bool) {
    if ok {
        return;
    }
    if let Some(obj) = result.as_object_mut() {
        obj.insert("actionFailed".into(), serde_json::json!(true));
        obj.entry("mustReportFailure".to_string()).or_insert_with(|| {
            serde_json::json!(
                "THIS TOOL CALL FAILED. Do NOT claim the action succeeded. Report the actual error to the user or try a verified alternative."
            )
        });
    }
}

/// Snapshot of visible GUI & foreground state before/after a mutating OS action.
#[derive(Debug, Clone, Default)]
pub(crate) struct GuiActionSnapshot {
    pub fg_title: Option<String>,
    pub fg_process: Option<String>,
    pub fingerprint: Option<FrameFingerprint>,
}

impl GuiActionSnapshot {
    fn from_fg_and_fp(
        fg: Option<&os::ForegroundWindowInfo>,
        fingerprint: Option<FrameFingerprint>,
    ) -> Self {
        Self {
            fg_title: fg.map(|f| f.title.clone()),
            fg_process: fg.map(|f| f.process.clone()),
            fingerprint,
        }
    }
}

/// Computes a structured post-action GUI verification summary comparing
/// foreground window + screen pixel fingerprint before vs after an action.
pub(crate) fn build_gui_verification(
    before: &GuiActionSnapshot,
    after: &GuiActionSnapshot,
) -> serde_json::Value {
    let foreground_changed =
        before.fg_title != after.fg_title || before.fg_process != after.fg_process;
    let screen_changed = match (&before.fingerprint, &after.fingerprint) {
        (Some(a), Some(b)) => Some(a.is_meaningfully_different(b)),
        _ => None,
    };
    let state_unchanged = !foreground_changed && screen_changed == Some(false);
    serde_json::json!({
        "foregroundChanged": foreground_changed,
        "screenChanged": screen_changed,
        "stateUnchanged": state_unchanged,
        "beforeWindow": before.fg_title,
        "beforeProcess": before.fg_process,
        "afterWindow": after.fg_title,
        "afterProcess": after.fg_process,
    })
}

/// Attaches `verification` metadata to an OS GUI tool result and flags
/// `stateUnchanged: true` whenever neither screen pixels nor foreground window
/// changed after a supposedly successful GUI action.
pub(crate) fn annotate_gui_verification(
    result: &mut serde_json::Value,
    before: &GuiActionSnapshot,
    after: &GuiActionSnapshot,
) {
    let verification = build_gui_verification(before, after);
    let ok = result.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    let state_unchanged = verification
        .get("stateUnchanged")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let confirmed_change = verification
        .get("foregroundChanged")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || verification
            .get("screenChanged")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

    if let Some(obj) = result.as_object_mut() {
        if let Some(verdict @ ("verified" | "failed" | "unknown")) =
            obj.get("verification").and_then(serde_json::Value::as_str)
        {
            let verified = ok && verdict == "verified";
            obj.insert("verified".into(), verified.into());
            obj.insert("visualEvidence".into(), verification);
            return;
        }
        obj.insert("verification".into(), verification);
        if ok && state_unchanged {
            obj.insert("stateUnchanged".into(), serde_json::json!(true));
            obj.insert("verified".into(), serde_json::json!(false));
            obj.insert(
                "verificationNote".into(),
                serde_json::json!(
                    "GUI and foreground window did NOT visually change after this action. Do NOT tell the user it succeeded — inspect with os_ui_tree or os_get_context and verify first."
                ),
            );
        } else if ok && confirmed_change {
            obj.entry("verified".to_string())
                .or_insert_with(|| serde_json::json!(true));
        }
    }
}

/// Feeds a settled GUI action into the per-revision pointer-progress tracker
/// and annotates the tool result when two pointer attempts in a row left the
/// observable state unchanged.
pub(crate) fn note_pointer_progress(
    app: &AppHandle,
    action: &OsAction,
    result: &mut serde_json::Value,
    revision: u64,
) {
    if !super::safety::is_pointer_action(action) {
        return;
    }
    let Some(manager) = app.try_state::<super::manager::LiveManager>() else {
        return;
    };
    let changed = result
        .get("verification")
        .and_then(|v| v.get("stateUnchanged"))
        .and_then(|v| v.as_bool())
        .map(|unchanged| !unchanged);
    let step = manager.action_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let mut progress = manager.progress.lock().unwrap();
    let streak = progress.observe(
        revision,
        step,
        true,
        changed,
        super::progress::ControlReadback::Unknown,
    );
    let stalled = progress.stalled(revision);
    drop(progress);
    if let Some(obj) = result.as_object_mut() {
        if streak > 0 {
            obj.insert("unchangedPointerAttempts".into(), serde_json::json!(streak));
        }
        if stalled {
            obj.insert("stalled".into(), serde_json::json!(true));
            obj.insert(
                "stalledHint".into(),
                serde_json::json!(
                    "Два подряд указательных действия не изменили состояние. Верните управление пользователю: остановитесь, объясните, что не изменилось, и спросите, что делать дальше."
                ),
            );
        }
    }
}

/// Answers a tool call with an optional inline post-action JPEG screenshot and
/// optional `SILENT` scheduling (suppresses redundant model chatter on completed
/// one-shot actions).
pub(super) async fn respond_tool_rich(
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    app: &AppHandle,
    call_id: &str,
    name: &str,
    mut result: serde_json::Value,
    image_b64: Option<(String, u64)>,
    silent: bool,
) {
    let ok = result
        .get("ok")
        .and_then(|v| v.as_bool())
        .unwrap_or_else(|| result.get("error").is_none());
    let state_unchanged = result
        .get("stateUnchanged")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    enrich_tool_failure_payload(&mut result, ok);
    let error = (!ok).then(|| result["error"].as_str().unwrap_or("failed").to_string());
    let streak = app
        .state::<super::LiveManager>()
        .refusals
        .lock()
        .unwrap()
        .record(name, error.as_deref());
    let loop_broken = apply_refusal_loop_breaker(&mut result, streak);
    let verified = tool_done_verified(ok, &result);
    if super::task_runner::kind(name).is_none() {
        super::flight_log::record(
            "tool",
            if ok { "done" } else { "error" },
            if ok { "info" } else { "warn" },
            None,
            serde_json::json!({
                "id": call_id,
                "name": name,
                "ok": ok,
                "error": error.clone().unwrap_or_default(),
                "code": result.get("code").cloned().unwrap_or(serde_json::Value::Null),
            }),
        );
    }
    let effective_silent = if !ok || loop_broken || state_unchanged {
        false
    } else {
        silent
    };
    let _ = outbound_tx
        .send(OutboundMsg::ToolResponse {
            id: call_id.to_string(),
            name: name.to_string(),
            result,
            image_b64,
            silent: effective_silent,
        })
        .await;
    let _ = app.emit(
        "live://tool-done",
        serde_json::json!({
            "id": call_id,
            "ok": ok,
            "verified": verified,
            "refusedTurnsLimitReached": loop_broken,
        }),
    );
}

/// True for OS actions that mutate visible screen state and therefore benefit
/// from an immediate inline post-action screenshot in the `toolResponse`.
fn benefits_from_post_action_frame(action: &OsAction) -> bool {
    matches!(
        action,
        OsAction::Click { .. }
            | OsAction::ClickAtCursor { .. }
            | OsAction::TypeText { .. }
            | OsAction::PressKeys { .. }
            | OsAction::Scroll { .. }
            | OsAction::FocusWindow { .. }
            | OsAction::LaunchApp { .. }
            | OsAction::WindowAction { .. }
            | OsAction::GuiBatch { .. }
    )
}

fn build_execute_options(
    settings: &LiveSettings,
    monitor_id: Option<u32>,
    gui_epoch: &Arc<AtomicU64>,
) -> ExecuteOptions {
    ExecuteOptions {
        full_access: settings.access_level == AccessLevel::Full || settings.auto_approve,
        takeover_guard: settings.takeover_guard,
        smooth_mouse: settings.smooth_mouse,
        park_window_on_click: settings.park_window_on_click,
        monitor_id,
        epoch: Some(Arc::clone(gui_epoch)),
        expected_epoch: gui_epoch.load(Ordering::SeqCst),
        skip_dedup: false,
    }
}

/// Captures a fresh post-action JPEG frame + fingerprint (after a brief UI settle delay)
/// when `post_action_screenshot` is enabled and the user granted Continuous vision.
async fn capture_post_action_frame(
    settings: &LiveSettings,
    vision_mode: &Arc<RwLock<VisionMode>>,
    vision_target: &Arc<RwLock<Option<u32>>>,
    last_monitor: &Arc<RwLock<Option<MonitorRect>>>,
    action: &OsAction,
    exec_res: &serde_json::Value,
    gui_epoch: &AtomicU64,
) -> (Option<(String, u64)>, Option<FrameFingerprint>) {
    if !settings.post_action_screenshot
        || !benefits_from_post_action_frame(action)
        || !exec_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false)
        || *vision_mode.read().unwrap() != VisionMode::Continuous
    {
        return (None, None);
    }
    let epoch = gui_epoch.load(Ordering::SeqCst);
    let target = *vision_target.read().unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    if gui_epoch.load(Ordering::SeqCst) != epoch
        || *vision_mode.read().unwrap() != VisionMode::Continuous
    {
        return (None, None);
    }
    drop_cached_frame();
    let captured = tokio::task::spawn_blocking(move || capture_frame_fresh(target)).await;
    match captured {
        Ok(Ok(frame)) => {
            let mut last = last_monitor.write().unwrap();
            if gui_epoch.load(Ordering::SeqCst) != epoch {
                return (None, None);
            }
            *last = Some(frame.monitor);
            drop(last);
            (
                Some((
                    base64::engine::general_purpose::STANDARD.encode(&frame.jpeg),
                    epoch,
                )),
                Some(frame.fingerprint),
            )
        }
        _ => (None, None),
    }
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
    safety: Option<&super::safety::RiskVerdict>,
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
        serde_json::json!({
            "id": call_id,
            "kind": kind,
            "command": command,
            "category": safety.map(|v| v.category.as_str()).unwrap_or(kind),
            "reason": safety.map(|v| v.reason.as_str()).unwrap_or(""),
            "describe": command,
            "alternatives": ["reobserve", "point", "clarify"],
        }),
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

#[cfg(windows)]
fn is_own_process_foreground() -> bool {
    unsafe {
        let hwnd = windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow();
        if hwnd.is_null() {
            return false;
        }
        let mut pid: u32 = 0;
        windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd, &mut pid);
        pid != 0 && pid == std::process::id()
    }
}

#[cfg(not(windows))]
fn is_own_process_foreground() -> bool {
    false
}

/// If Tempo's own window or HUD accidentally holds focus when the agent runs an
/// OS targeting or typing tool, restores focus to the previous external window.
async fn ensure_external_foreground(app: &AppHandle) {
    if is_own_process_foreground() {
        if let Some(mgr) = app.try_state::<super::manager::LiveManager>() {
            if mgr.focus_tracker.restore_previous() {
                tokio::time::sleep(Duration::from_millis(35)).await;
            }
        }
    }
}

async fn run_field_input(app: &AppHandle, request: &uia::FillRequest) -> serde_json::Value {
    let owner = app.clone();
    let request = request.clone();
    let task = tokio::task::spawn_blocking(move || {
        uia::fill_field(&owner.state::<super::LiveManager>(), &request)
    });
    let error = match tokio::time::timeout(Duration::from_secs(6), task).await {
        Ok(Ok(Ok(result))) => return result,
        Ok(Ok(Err(error))) => error,
        Ok(Err(_)) => "field_worker_failed".to_string(),
        Err(_) => "field_timeout".to_string(),
    };
    if matches!(error.as_str(), "user_moved_mouse" | "user_pressed_key" | "escape_pressed") {
        app.state::<super::LiveManager>()
            .gui_epoch
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let _ = app.emit("live://takeover", serde_json::json!({"ok":false,"error":"user_took_control","reason":error}));
    }
    serde_json::json!({"ok":false,"verified":false,"error":error,"hint":"Inspect os_ui_tree(query='input') and use id:<AutomationId> for a unique field. Do not retry unverified input blindly."})
}

struct LocatedTarget {
    x: i32,
    y: i32,
    phys: Option<(i32, i32)>,
    source: &'static str,
    activated_via_uia: bool,
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn handle_incoming_tool_calls(
    app: &AppHandle,
    function_calls: Vec<FunctionCall>,
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    pending_tools: &Arc<Mutex<HashMap<String, PendingTool>>>,
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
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
    gui_epoch: &Arc<AtomicU64>,
) {
    let manager = app.state::<super::manager::LiveManager>();
    let batch_epoch = gui_epoch.load(Ordering::SeqCst);
    let group_id = uuid::Uuid::new_v4().to_string();
    for call in function_calls {
        super::flight_log::info(
            "tool",
            "call",
            serde_json::json!({
                "id": call.id,
                "name": call.name,
                "args": call.args,
            }),
        );
        let is_webview_tool = TEMPO_WEBVIEW_TOOL_NAMES.contains(&call.name.as_str())
            || extra_tools.read().unwrap().contains_key(&call.name);
        if !is_webview_tool && call.name != "live_stay_silent" {
            let _ = app.emit(
                "live://tool",
                serde_json::json!({
                    "id": call.id,
                    "name": call.name,
                    "args": call.args,
                    "backendHandled": true,
                }),
            );
        }
        if let Err(error) = manager.check_desktop(batch_epoch) {
            respond_tool(outbound_tx, app, &call.id, &call.name, serde_json::json!({"ok":false,"error":error})).await;
            continue;
        }
        if super::task_runner::kind(&call.name).is_some() {
            let manager = app.state::<super::manager::LiveManager>();
            if let Err(e) = super::task_runner::schedule(&manager, &group_id, &call, Some(outbound_tx)).await {
                respond_tool(outbound_tx, app, &call.id, &call.name, serde_json::json!({"ok":false,"error":e})).await;
            }
            continue;
        }
        let FunctionCall { id: call_id, name, args } = call;
        let (_, cancel) = route_tool_call(&name);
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
        if name == "os_list_windows" {
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let windows = tokio::task::spawn_blocking(os::list_open_windows)
                    .await
                    .unwrap_or_default();
                let res = serde_json::json!({ "ok": true, "windows": windows });
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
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
        if name == "os_list_clis" {
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let res = tokio::task::spawn_blocking(os::discover_cli_tools)
                    .await
                    .unwrap_or_else(|_| serde_json::json!({ "ok": false, "error": "cli_scan_panicked" }));
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "cli_anything_discover" {
            let query = args.get("app").and_then(|v| v.as_str()).map(String::from);
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let c_name = name.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let res = tokio::task::spawn_blocking(move || {
                    os::cli_anything_discover(query.as_deref())
                })
                .await
                .unwrap_or_else(|_| serde_json::json!({ "ok": false, "error": "cli_discover_panicked" }));
                respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
            })
            .await;
            continue;
        }
        if name == "live_stay_silent" {
            let raw_reason = args
                .get("reason")
                .and_then(|v| v.as_str())
                .unwrap_or("side_talk");
            let category = super::ambient_filter::FilterCategory::parse_reason(raw_reason);
            if let Some(mgr) = app.try_state::<super::manager::LiveManager>() {
                if let Some(sess) = mgr.inner.lock().await.as_ref() {
                    sess.playback.flush_for("stay_silent");
                }
                mgr.telemetry.inc_ambient_filtered();
                mgr.telemetry.emit(app, false);
            }
            let _ = app.emit(
                "live://ambient-filtered",
                serde_json::json!({
                    "category": category,
                    "reason": raw_reason,
                    "label": category.label_ru(),
                }),
            );
            emit_tool_action_log(
                app, &call_id,
                "filtered",
                "Фильтр смыслов",
                category.label_ru(),
                "ambient_filter",
                0,
                true,
            );
            respond_tool_rich(
                outbound_tx,
                app,
                &call_id,
                &name,
                serde_json::json!({
                    "ok": true,
                    "staySilent": true,
                    "category": category,
                }),
                None,
                true,
            )
            .await;
            continue;
        }
        if name == "live_narration_mode" {
            let enable = args.get("enable").and_then(|v| v.as_bool()).unwrap_or(false);
            let topic = args
                .get("topic")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Повествование")
                .to_string();
            let file_path = args
                .get("file_path")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let chunk_chars = args
                .get("chunk_chars")
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
                .unwrap_or(super::types::NarrationState::DEFAULT_CHUNK_CHARS);

            let res = if let Some(mgr) = app.try_state::<super::manager::LiveManager>() {
                let mut n = mgr.narration.lock().unwrap();
                if enable {
                    n.active = true;
                    n.topic = topic.clone();
                    n.file_path = file_path.clone();
                    n.file_char_offset = 0;
                    n.chunk_chars = chunk_chars;
                    n.segments_delivered = 0;
                    n.max_segments = super::types::NarrationState::DEFAULT_MAX_SEGMENTS;
                    let chunk_res = if n.file_path.is_some() {
                        n.read_next_file_chunk()
                    } else {
                        Ok(None)
                    };
                    match chunk_res {
                        Ok(first_chunk) => {
                            let _ = app.emit(
                                "live://narration",
                                serde_json::json!({ "active": true, "topic": topic, "segment": 1 }),
                            );
                            serde_json::json!({
                                "ok": true,
                                "active": true,
                                "topic": topic,
                                "firstChunk": first_chunk,
                                "instruction": "Начинай плавное, подробное повествование/чтение сразу. После окончания фрагмента Tempo сам автоматически передаст тебе сигнал продолжения, пока пользователь не перебьёт или не скажет стоп."
                            })
                        }
                        Err(e) => {
                            n.stop();
                            serde_json::json!({ "ok": false, "error": e })
                        }
                    }
                } else {
                    n.stop();
                    let _ = app.emit(
                        "live://narration",
                        serde_json::json!({ "active": false, "topic": n.topic, "segment": n.segments_delivered }),
                    );
                    serde_json::json!({ "ok": true, "active": false })
                }
            } else {
                serde_json::json!({ "ok": false, "error": "manager_unavailable" })
            };
            respond_tool(outbound_tx, app, &call_id, &name, res).await;
            continue;
        }
        if name == "session_pin_rule" {
            let rule_text = args
                .get("rule")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("");
            let permanent = args
                .get("permanent")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let res = if rule_text.is_empty() {
                serde_json::json!({ "ok": false, "error": "empty_rule" })
            } else if let Some(mgr) = app.try_state::<super::manager::LiveManager>() {
                let now_ms = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64;
                let list = {
                    let mut rules = mgr.session_rules.lock().unwrap();
                    if !rules
                        .iter()
                        .any(|r| r.text.eq_ignore_ascii_case(rule_text))
                    {
                        let next_num = rules.len() + 1;
                        rules.push(super::types::PinnedRule {
                            id: format!("rule-{next_num}"),
                            text: super::types::bound_text(rule_text, 240),
                            created_at_ms: now_ms,
                        });
                    }
                    rules.clone()
                };
                let _ = app.emit("live://rules-updated", &list);
                let mut saved_permanently = false;
                if permanent {
                    if let Ok((all_rules, added)) = mgr.append_persistent_user_rule(rule_text) {
                        saved_permanently = true;
                        let _ = app.emit(
                            "live://user-rule-saved",
                            serde_json::json!({
                                "rule": rule_text,
                                "allRules": all_rules,
                                "added": added,
                            }),
                        );
                    }
                }
                serde_json::json!({
                    "ok": true,
                    "verified": true,
                    "pinned": rule_text,
                    "permanent": saved_permanently,
                    "savedToUserRules": saved_permanently,
                    "rules": list,
                })
            } else {
                serde_json::json!({ "ok": false, "error": "manager_unavailable" })
            };
            respond_tool(outbound_tx, app, &call_id, &name, res).await;
            continue;
        }
        if name == "session_list_rules" {
            let list = app
                .try_state::<super::manager::LiveManager>()
                .map(|m| m.session_rules.lock().unwrap().clone())
                .unwrap_or_default();
            respond_tool(
                outbound_tx,
                app,
                &call_id,
                &name,
                serde_json::json!({ "ok": true, "rules": list }),
            )
            .await;
            continue;
        }
        if name == "session_clear_rule" {
            let id = args.get("id").and_then(|v| v.as_str()).map(str::trim);
            let clear_all = args
                .get("clear_all")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let list = if let Some(mgr) = app.try_state::<super::manager::LiveManager>() {
                let mut rules = mgr.session_rules.lock().unwrap();
                if clear_all {
                    rules.clear();
                } else if let Some(target_id) = id.filter(|s| !s.is_empty()) {
                    rules.retain(|r| r.id != target_id);
                }
                let snap = rules.clone();
                drop(rules);
                let _ = app.emit("live://rules-updated", &snap);
                snap
            } else {
                Vec::new()
            };
            respond_tool(
                outbound_tx,
                app,
                &call_id,
                &name,
                serde_json::json!({ "ok": true, "rules": list }),
            )
            .await;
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
        if TEMPO_WEBVIEW_TOOL_NAMES.contains(&name.as_str()) || extra_tools.read().unwrap().contains_key(&name) {
            // Replay cached result if this exact call_id already completed in this session
            // (protects against redelivery creating duplicate notes/items).
            if let Some(cached) = app
                .try_state::<super::LiveManager>()
                .and_then(|mgr| mgr.lookup_completed_tool(&call_id))
            {
                respond_tool(outbound_tx, app, &call_id, &name, cached).await;
                continue;
            }
            let rx = match request_webview_tool(app, &call_id, &name, &args, &group_id, cancel).await {
                Ok(rx) => rx,
                Err(error) => {
                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":error})).await;
                    continue;
                }
            };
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
                        if let Some(mgr) = app_h.try_state::<super::LiveManager>() {
                            mgr.record_completed_tool(&c_id, res.clone());
                        }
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
                        let epoch = gui_epoch.load(Ordering::SeqCst);
                        match tokio::task::spawn_blocking(move || observe_frame(target, super::observation::RECENT)).await {
                            Ok(Ok(frame)) => {
                                if gui_epoch.load(Ordering::SeqCst) != epoch
                                    || *vision_mode.read().unwrap() != VisionMode::Continuous
                                    || *vision_target.read().unwrap() != target {
                                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":"live_context_changed"})).await;
                                    continue;
                                }
                                *last_monitor.write().unwrap() = Some(frame.monitor);
                                let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
                                if outbound_tx.send(OutboundMsg::Video(b64, epoch)).await.is_err() {
                                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "session_closed" })).await;
                                } else {
                                    // Success only now: a real frame is on
                                    // the wire. Mode untouched (user-owned).
                                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": true })).await;
                                }
                            }
                            _ => {
                                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({ "ok": false, "error": "capture_failed" })).await;
                            }
                        }
                    }
                }
                continue;
            }
            if matches!(
                name.as_str(),
                "os_ui_tree" | "os_look_marked" | "os_click_mark" | "os_find_element" | "os_delegate_gui" | "os_copy_region"
            )
                && *vision_mode.read().unwrap() != VisionMode::Continuous {
                respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":"vision_not_granted"})).await;
                continue;
            }
            // `os_ui_tree`: zero-cost native Windows UI Automation tree of the foreground window.
            if name == "os_ui_tree" {
                let query = args
                    .get("query")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                let mon_ref = Arc::clone(last_monitor);
                let epoch = gui_epoch.load(Ordering::SeqCst);
                let epoch_ref = Arc::clone(gui_epoch);
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    let started = Instant::now();
                    ensure_external_foreground(&app_h).await;
                    if is_own_process_foreground() {
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":"external_focus_unavailable"})).await;
                        return;
                    }
                    let mon = *mon_ref.read().unwrap();
                    let res = tokio::task::spawn_blocking(move || {
                        let mut snap = uia::inspect_foreground_uia(mon, None)?;
                        uia::filter_tree(&mut snap, query.as_deref(), 250);
                        let table = uia::format_element_table(&snap, 120);
                        Ok::<_, String>((snap, table))
                    })
                    .await;
                    if epoch_ref.load(Ordering::SeqCst) != epoch {
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":"live_context_changed"})).await;
                        return;
                    }
                    match res {
                        Ok(Ok((snap, table))) => {
                            *mon_ref.write().unwrap() = Some(snap.monitor);
                            if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                mgr.telemetry.inc_uia_hit();
                                mgr.telemetry.emit(&app_h, false);
                            }
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "uia",
                                "UI Automation",
                                &format!("{} ({} controls)", snap.window_title, snap.controls.len()),
                                "uia",
                                started.elapsed().as_millis() as u64,
                                true,
                            );
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": true, "table": table, "uia": snap }),
                            )
                            .await;
                        }
                        Ok(Err(e)) => {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": e }),
                            )
                            .await;
                        }
                        Err(_) => {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": "uia_panicked" }),
                            )
                            .await;
                        }
                    }
                })
                .await;
                continue;
            }
            // `os_look_marked`: Set-of-Mark (SoM) UIA numbered overlay + optional 2x ROI crop.
            if name == "os_look_marked" {
                let roi_x = args.get("roiX").or_else(|| args.get("roi_x")).and_then(|v| v.as_i64()).map(|n| n as i32);
                let roi_y = args.get("roiY").or_else(|| args.get("roi_y")).and_then(|v| v.as_i64()).map(|n| n as i32);
                let roi_span = args.get("roiSpan").or_else(|| args.get("roi_span")).and_then(|v| v.as_i64()).unwrap_or(260) as i32;
                let max_marks = args.get("maxMarks").or_else(|| args.get("max_marks")).and_then(|v| v.as_u64()).unwrap_or(36) as usize;
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                let mon_ref = Arc::clone(last_monitor);
                let target_mon = *vision_target.read().unwrap();
                let epoch = gui_epoch.load(Ordering::SeqCst);
                let epoch_ref = Arc::clone(gui_epoch);
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    let started = Instant::now();
                    let res = tokio::task::spawn_blocking(move || {
                        let frame = capture_frame_fresh(target_mon).map_err(|e| e.message)?;
                        if let (Some(rx), Some(ry)) = (roi_x, roi_y) {
                            let (zoomed, w, h) = som::crop_roi_2x(&frame.jpeg, rx, ry, roi_span)?;
                            return Ok::<_, String>((frame.monitor, String::new(), Vec::new(), zoomed, true, w, h));
                        }
                        let uia_snap = uia::inspect_foreground_uia(Some(frame.monitor), Some(120))
                            .unwrap_or(uia::UiaTreeSnapshot {
                                window_title: String::new(),
                                count: 0,
                                truncated: false,
                                elapsed_ms: 0,
                                monitor: frame.monitor,
                                controls: Vec::new(),
                            });
                        let marks = som::build_marks(&uia_snap.controls, max_marks);
                        let annotated = som::render_som_overlay(&frame.jpeg, &marks)?;
                        Ok((frame.monitor, uia_snap.window_title, marks, annotated, false, frame.width, frame.height))
                    })
                    .await;
                    if epoch_ref.load(Ordering::SeqCst) != epoch {
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":"live_context_changed"})).await;
                        return;
                    }
                    match res {
                        Ok(Ok((mon, win_title, marks, jpeg, is_roi, w, h))) => {
                            *mon_ref.write().unwrap() = Some(mon);
                            let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
                            let legend = if is_roi {
                                String::new()
                            } else {
                                let leg = som::format_som_legend(&marks);
                                if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                    mgr.som_cache.lock().unwrap().store(som::SomSnapshot {
                                        epoch,
                                        monitor: mon,
                                        window_title: win_title.clone(),
                                        marks: marks.clone(),
                                        captured_at: Instant::now(),
                                    });
                                    mgr.telemetry.inc_uia_hit();
                                    mgr.telemetry.emit(&app_h, false);
                                }
                                leg
                            };
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "som",
                                if is_roi { "ROI 2x Zoom" } else { "Set-of-Mark" },
                                &if is_roi {
                                    format!("ROI {w}x{h}")
                                } else {
                                    format!("{} ({} marks)", win_title, marks.len())
                                },
                                "uia",
                                started.elapsed().as_millis() as u64,
                                true,
                            );
                            respond_tool_rich(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({
                                    "ok": true,
                                    "mode": if is_roi { "roi_2x" } else { "som" },
                                    "windowTitle": win_title,
                                    "markCount": marks.len(),
                                    "marks": marks,
                                    "legend": legend,
                                    "epoch": epoch,
                                }),
                                Some((b64, epoch)),
                                false,
                            )
                            .await;
                        }
                        Ok(Err(e)) => {
                            respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":e})).await;
                        }
                        Err(_) => {
                            respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":"som_panicked"})).await;
                        }
                    }
                })
                .await;
                continue;
            }
            // `os_click_mark`: precision click on a numbered Set-of-Mark badge from the latest `os_look_marked`.
            if name == "os_click_mark" {
                if !os_armed.load(Ordering::SeqCst) {
                    respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":"os_not_armed"})).await;
                    continue;
                }
                let mark_id = match args.get("markId").or_else(|| args.get("mark_id")).and_then(|v| v.as_u64()) {
                    Some(id) if id >= 1 && id <= som::MAX_SOM_MARKS as u64 => id as u32,
                    _ => {
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":"invalid_mark_id"})).await;
                        continue;
                    }
                };
                let btn = match args.get("button").and_then(|v| v.as_str()).unwrap_or("left") {
                    "right" => os::Button::Right,
                    "middle" => os::Button::Middle,
                    _ => os::Button::Left,
                };
                let count = args.get("count").and_then(|v| v.as_u64()).unwrap_or(1).clamp(1, 3) as u8;
                let epoch = gui_epoch.load(Ordering::SeqCst);
                let resolved = app
                    .try_state::<super::manager::LiveManager>()
                    .map(|mgr| mgr.som_cache.lock().unwrap().resolve(mark_id, epoch))
                    .unwrap_or(Err("som_manager_unavailable"));
                let (mark, mon) = match resolved {
                    Ok(pair) => pair,
                    Err(err_code) => {
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":err_code})).await;
                        continue;
                    }
                };
                // Skydive/Freefall Guide mode: show highlight box instead of clicking!
                let is_guide = app
                    .try_state::<super::manager::LiveManager>()
                    .is_some_and(|mgr| mgr.modes.read().unwrap().control_mode == super::modes::ControlMode::Guide);
                if is_guide {
                    let _ = annotate::show_annotation(
                        app,
                        Some(&mon),
                        AnnotatePayload {
                            kind: AnnotateKind::Box,
                            x: (mark.x - mark.w / 2).clamp(0, 1000),
                            y: (mark.y - mark.h / 2).clamp(0, 1000),
                            w: mark.w.max(20),
                            h: mark.h.max(20),
                            text: format!("[{}] {}", mark.id, mark.name),
                            ttl_ms: 6000,
                            tag_id: None,
                            color: None,
                            step_num: None,
                        },
                    );
                    respond_tool(
                        outbound_tx,
                        app,
                        &call_id,
                        &name,
                        serde_json::json!({
                            "ok": true,
                            "mode": "guide",
                            "annotatedOnly": true,
                            "markId": mark.id,
                            "targetName": mark.name,
                            "hint": "Режим Guide: элемент подсвечен на экране без клика."
                        }),
                    )
                    .await;
                    continue;
                }
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                let cfg_snap = settings.read().unwrap().clone();
                let epoch_ref = Arc::clone(gui_epoch);
                let mon_ref = Arc::clone(last_monitor);
                let target_mon = *vision_target.read().unwrap();
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    let started = Instant::now();
                    let action = OsAction::Click {
                        x: mark.x,
                        y: mark.y,
                        button: btn,
                        count,
                    };
                    let _esc = EscapeHookGuard::arm(&app_h, cfg_snap.global_escape_stop, Arc::clone(&epoch_ref));
                    let mut exec_opts = build_execute_options(&cfg_snap, target_mon, &epoch_ref);
                    exec_opts.expected_epoch = epoch;
                    let app_for_run = app_h.clone();
                    let res = tokio::task::spawn_blocking(move || {
                        let expect = super::verify::Expectation::before(&action, &app_for_run, Some(&mon));
                        let mut out = match os::execute_with_options(action, &app_for_run, Some(&mon), &exec_opts) {
                            Ok(v) => v,
                            Err(e) => serde_json::json!({ "ok": false, "error": e.message }),
                        };
                        expect.check(&mut out);
                        out
                    })
                    .await;
                    *mon_ref.write().unwrap() = Some(mon);
                    let mut payload = res.unwrap_or_else(|_| serde_json::json!({"ok":false,"error":"click_mark_panicked"}));
                    if let Some(obj) = payload.as_object_mut() {
                        obj.insert("markId".into(), serde_json::json!(mark.id));
                        obj.insert("targetName".into(), serde_json::json!(mark.name));
                        obj.insert("controlType".into(), serde_json::json!(mark.control_type));
                    }
                    let ok = payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    emit_tool_action_log(
                        &app_h, &c_id,
                        "som",
                        &format!("Click [{}] {}", mark.id, mark.name),
                        &format!("{} ({},{})", mark.control_type, mark.x, mark.y),
                        "uia",
                        started.elapsed().as_millis() as u64,
                        ok,
                    );
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, payload).await;
                })
                .await;
                continue;
            }
            // `os_browser_tabs` / `os_browser_act`: local-only Chrome DevTools Protocol bridge.
            if name == "os_browser_tabs" {
                let port = args
                    .get("port")
                    .and_then(|v| v.as_u64())
                    .map(|p| p.clamp(1024, 65535) as u16)
                    .unwrap_or_else(|| settings.read().unwrap().cdp_port);
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    match cdp::list_tabs(port).await {
                        Ok(tabs) => {
                            let summary: Vec<serde_json::Value> = tabs
                                .iter()
                                .take(25)
                                .map(|t| serde_json::json!({ "id": t.id, "title": t.title, "url": t.url }))
                                .collect();
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": true, "port": port, "count": summary.len(), "tabs": summary }),
                            )
                            .await;
                        }
                        Err(e) => {
                            respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":e})).await;
                        }
                    }
                })
                .await;
                continue;
            }
            if name == "os_browser_act" {
                let action_str = args.get("action").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
                let is_mutating = matches!(action_str.as_str(), "click" | "fill" | "navigate");
                if is_mutating {
                    let is_guide = app
                        .try_state::<super::manager::LiveManager>()
                        .is_some_and(|mgr| mgr.modes.read().unwrap().control_mode == super::modes::ControlMode::Guide);
                    if is_guide {
                        respond_tool(
                            outbound_tx,
                            app,
                            &call_id,
                            &name,
                            serde_json::json!({"ok":false,"error":"guide_mode_blocked","hint":"Переключите режим в Drive для изменений в браузере."}),
                        )
                        .await;
                        continue;
                    }
                    if !os_armed.load(Ordering::SeqCst) {
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":"os_not_armed"})).await;
                        continue;
                    }
                }
                let port = args
                    .get("port")
                    .and_then(|v| v.as_u64())
                    .map(|p| p.clamp(1024, 65535) as u16)
                    .unwrap_or_else(|| settings.read().unwrap().cdp_port);
                let tab_id = args.get("tabId").or_else(|| args.get("tab_id")).and_then(|v| v.as_str()).map(String::from);
                let cdp_action = match action_str.as_str() {
                    "read_dom" => cdp::CdpAction::ReadDom {
                        max_elements: args.get("maxElements").and_then(|v| v.as_u64()).unwrap_or(40) as usize,
                    },
                    "click" => cdp::CdpAction::Click {
                        selector: args.get("selector").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    },
                    "fill" => cdp::CdpAction::Fill {
                        selector: args.get("selector").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        text: args.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    },
                    "navigate" => cdp::CdpAction::Navigate {
                        url: args.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    },
                    _ => {
                        respond_tool(outbound_tx, app, &call_id, &name, serde_json::json!({"ok":false,"error":"unsupported_cdp_action"})).await;
                        continue;
                    }
                };
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    match cdp::execute_cdp_action(port, tab_id.as_deref(), cdp_action).await {
                        Ok(val) => respond_tool(&out_tx, &app_h, &c_id, &c_name, val).await,
                        Err(e) => respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":e})).await,
                    }
                })
                .await;
                continue;
            }

            // `os_get_context`: ambient desktop context (foreground app, process, terminal flag,
            // open windows, secret-scrubbed clipboard preview).
            if name == "os_get_context" {
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    let started = Instant::now();
                    match tokio::task::spawn_blocking(context::collect_ambient_context).await {
                        Ok(ctx) => {
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "context",
                                "Контекст ПК",
                                ctx.foreground_title.as_deref().unwrap_or("desktop"),
                                "context",
                                started.elapsed().as_millis() as u64,
                                true,
                            );
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": true, "context": ctx }),
                            )
                            .await;
                        }
                        Err(_) => {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": "context_panicked" }),
                            )
                            .await;
                        }
                    }
                })
                .await;
                continue;
            }

            // `memory_recall` / `memory_retain` / `memory_reflect`: Local adaptive memory + optional Hindsight.
            if matches!(name.as_str(), "memory_recall" | "memory_retain" | "memory_reflect") {
                let settings_snap = settings.read().unwrap().clone();
                if settings_snap.private_mode {
                    respond_tool(
                        outbound_tx,
                        app,
                        &call_id,
                        &name,
                        serde_json::json!({
                            "ok": false,
                            "error": "private_mode_enabled",
                            "hint": "Memory is paused while Private Mode is enabled."
                        }),
                    )
                    .await;
                    continue;
                }
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                let c_args = args.clone();
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    let started = Instant::now();
                    let h_cfg = HindsightConfig::from_settings(&settings_snap);
                    let h_key = crate::credentials::get_live_hindsight();
                    let res = match c_name.as_str() {
                        "memory_recall" => {
                            let q = c_args
                                .get("query")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .trim();
                            let budget = c_args.get("budget").and_then(|v| v.as_str());
                            let local_profile = super::adaptive_profile::load(&app_h);
                            let local_hits = super::adaptive_profile::recall_local(&local_profile, q, 8);
                            let mut combined: Vec<serde_json::Value> = local_hits;
                            if h_cfg.enabled {
                                if let Ok(items) = memory::recall(&h_cfg, h_key.as_deref(), q, budget).await {
                                    for item in items {
                                        combined.push(serde_json::to_value(item).unwrap_or_default());
                                    }
                                }
                            }
                            if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                mgr.telemetry.inc_memory_recall();
                                mgr.telemetry.emit(&app_h, false);
                            }
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "memory",
                                "Память (Recall)",
                                &format!("{q} ({} записей)", combined.len()),
                                "memory",
                                started.elapsed().as_millis() as u64,
                                true,
                            );
                            serde_json::json!({ "ok": true, "items": combined })
                        }
                        "memory_retain" => {
                            let content = c_args
                                .get("content")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .trim();
                            let context_str = c_args.get("context").and_then(|v| v.as_str());
                            let category = c_args
                                .get("category")
                                .and_then(|v| v.as_str())
                                .unwrap_or("fact");
                            let tags: Vec<String> = c_args
                                .get("tags")
                                .and_then(|v| v.as_array())
                                .map(|a| {
                                    a.iter()
                                        .filter_map(|x| x.as_str().map(str::to_string))
                                        .collect()
                                })
                                .unwrap_or_default();
                            let mut local_saved = false;
                            let mut profile = super::adaptive_profile::load(&app_h);
                            if profile.enabled
                                && super::adaptive_profile::upsert_item(&mut profile, category, content, "memory_tool")
                                && super::adaptive_profile::save(&app_h, &profile).is_ok()
                            {
                                let _ = app_h.emit("live://adaptive-profile-updated", &profile);
                                local_saved = true;
                            }
                            let hindsight_res = if h_cfg.enabled {
                                memory::retain(&h_cfg, h_key.as_deref(), content, &tags, context_str).await.ok()
                            } else {
                                None
                            };
                            if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                mgr.telemetry.inc_memory_retain();
                                mgr.telemetry.emit(&app_h, false);
                            }
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "memory",
                                "Память (Запомнено)",
                                &super::types::bound_text(content, 80),
                                "memory",
                                started.elapsed().as_millis() as u64,
                                true,
                            );
                            serde_json::json!({
                                "ok": true,
                                "localSaved": local_saved,
                                "hindsight": hindsight_res.is_some(),
                            })
                        }
                        "memory_reflect" => {
                            let prompt = c_args
                                .get("prompt")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .trim();
                            let budget = c_args.get("budget").and_then(|v| v.as_str());
                            let answer = if h_cfg.enabled {
                                match memory::reflect(&h_cfg, h_key.as_deref(), prompt, budget).await {
                                    Ok(a) => a,
                                    Err(_) => {
                                        let p = super::adaptive_profile::load(&app_h);
                                        super::adaptive_profile::format_for_prompt(&p, 1600)
                                            .unwrap_or_else(|| "Локальный профиль пока пуст.".into())
                                    }
                                }
                            } else {
                                let p = super::adaptive_profile::load(&app_h);
                                super::adaptive_profile::format_for_prompt(&p, 1600)
                                    .unwrap_or_else(|| "Локальный профиль пока пуст.".into())
                            };
                            if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                mgr.telemetry.inc_memory_recall();
                                mgr.telemetry.emit(&app_h, false);
                            }
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "memory",
                                "Память (Reflect)",
                                "Синтез по профилю готов",
                                "memory",
                                started.elapsed().as_millis() as u64,
                                true,
                            );
                            serde_json::json!({ "ok": true, "answer": answer })
                        }
                        _ => serde_json::json!({ "ok": false, "error": "unknown_memory_tool" }),
                    };
                    respond_tool(&out_tx, &app_h, &c_id, &c_name, res).await;
                })
                .await;
                continue;
            }

            // `os_find_element`: 3-tier hybrid grounding cascade —
            // 1) Native Windows UI Automation ($0, <20 ms),
            // 2) Local WinRT OCR ($0, <150 ms, RU + EN),
            // 3) Configured External Vision Executor model fallback.
            if name == "os_find_element" {
                let target_label = match args.get("target").and_then(|v| v.as_str()).map(str::trim) {
                    Some(t) if !t.is_empty() => t.to_string(),
                    _ => {
                        respond_tool(
                            outbound_tx,
                            app,
                            &call_id,
                            &name,
                            serde_json::json!({ "ok": false, "error": "missing_target" }),
                        )
                        .await;
                        continue;
                    }
                };
                let highlight = args
                    .get("highlight")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let settings_snap = settings.read().unwrap().clone();

                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                let mon_ref = Arc::clone(last_monitor);
                let vision_mode_ref = Arc::clone(vision_mode);
                let vision_target_ref = Arc::clone(vision_target);
                let gui_epoch_ref = Arc::clone(gui_epoch);
                let target_mon = *vision_target.read().unwrap();
                let epoch_snap = gui_epoch.load(Ordering::SeqCst);
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    ensure_external_foreground(&app_h).await;
                    let context_valid = || {
                        find_element_context_valid(
                            target_mon,
                            epoch_snap,
                            *vision_target_ref.read().unwrap(),
                            gui_epoch_ref.load(Ordering::SeqCst),
                            *vision_mode_ref.read().unwrap(),
                        )
                    };
                    let mon = match tokio::task::spawn_blocking(move || {
                        target_monitor_rect(target_mon)
                    })
                    .await
                    {
                        Ok(Ok(m)) => m,
                        _ => {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": "capture_failed" }),
                            )
                            .await;
                            return;
                        }
                    };
                    let started = Instant::now();

                    if !context_valid() {
                        respond_tool(
                            &out_tx,
                            &app_h,
                            &c_id,
                            &c_name,
                            serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                        )
                        .await;
                        return;
                    }

                    // 1. Try native Windows UI Automation first ($0, <20ms, exact button rect)
                    if let Some((pt, uia_mon)) =
                        uia::locate_control_via_uia(Some(mon), target_label.clone()).await
                    {
                        if !context_valid() {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                            )
                            .await;
                            return;
                        }
                        *mon_ref.write().unwrap() = Some(uia_mon);
                        if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                            mgr.telemetry.inc_uia_hit();
                            mgr.telemetry.emit(&app_h, false);
                        }
                        emit_tool_action_log(
                            &app_h, &c_id,
                            "uia",
                            "Поиск элемента",
                            &format!("'{target_label}' @ ({},{})", pt.x, pt.y),
                            "uia",
                            started.elapsed().as_millis() as u64,
                            true,
                        );
                        if highlight {
                            let _ = annotate::show_annotation(
                                &app_h,
                                Some(&uia_mon),
                                AnnotatePayload {
                                    kind: AnnotateKind::Label,
                                    x: pt.x,
                                    y: pt.y,
                                    w: 0,
                                    h: 0,
                                    text: target_label.clone(),
                                    ttl_ms: 7000,
                                    tag_id: None,
                                    color: None,
                                    step_num: None,
                                },
                            );
                        }
                        respond_tool(
                            &out_tx,
                            &app_h,
                            &c_id,
                            &c_name,
                            serde_json::json!({
                                "ok": true,
                                "source": "uia",
                                "controlType": pt.control_type,
                                "name": pt.name,
                                "labeledBy": pt.labeled_by,
                                "helpText": pt.help_text,
                                "isEditable": pt.is_editable,
                                "x": pt.x,
                                "y": pt.y,
                                "w": pt.w,
                                "h": pt.h,
                                "physX": pt.phys_x,
                                "physY": pt.phys_y,
                                "highlighted": highlight
                            }),
                        )
                        .await;
                        return;
                    }

                    if !context_valid() {
                        respond_tool(
                            &out_tx,
                            &app_h,
                            &c_id,
                            &c_name,
                            serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                        )
                        .await;
                        return;
                    }

                    let frame = match tokio::task::spawn_blocking(move || {
                        capture_frame_fresh(target_mon)
                    })
                    .await
                    {
                        Ok(Ok(f)) => f,
                        _ => {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": "capture_failed" }),
                            )
                            .await;
                            return;
                        }
                    };
                    if !context_valid() {
                        respond_tool(
                            &out_tx,
                            &app_h,
                            &c_id,
                            &c_name,
                            serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                        )
                        .await;
                        return;
                    }
                    *mon_ref.write().unwrap() = Some(frame.monitor);

                    // 2. Try local WinRT OCR next (offline, $0, RU+EN)
                    if settings_snap.ocr_grounding {
                        if let Some(pt) =
                            grounding::locate_label_on_frame(frame.jpeg.clone(), target_label.clone())
                                .await
                        {
                            if !context_valid() {
                                respond_tool(
                                    &out_tx,
                                    &app_h,
                                    &c_id,
                                    &c_name,
                                    serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                                )
                                .await;
                                return;
                            }
                            if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                mgr.telemetry.inc_ocr_hit();
                                mgr.telemetry.emit(&app_h, false);
                            }
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "ocr",
                                "WinRT OCR",
                                &format!("'{target_label}' @ ({},{})", pt.x, pt.y),
                                "ocr",
                                started.elapsed().as_millis() as u64,
                                true,
                            );
                            if highlight {
                                let _ = annotate::show_annotation(
                                    &app_h,
                                    Some(&frame.monitor),
                                    AnnotatePayload {
                                        kind: AnnotateKind::Label,
                                        x: pt.x,
                                        y: pt.y,
                                        w: 0,
                                        h: 0,
                                        text: target_label.clone(),
                                        ttl_ms: 7000,
                                        tag_id: None,
                                        color: None,
                                        step_num: None,
                                    },
                                );
                            }
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({
                                    "ok": true,
                                    "source": "winrt_ocr",
                                    "x": pt.x,
                                    "y": pt.y,
                                    "w": pt.w,
                                    "h": pt.h,
                                    "highlighted": highlight
                                }),
                            )
                            .await;
                            return;
                        }
                    }

                    // 3. Fallback to configured External Vision Executor model
                    if settings_snap.executor_mode == ExecutorMode::External {
                        if !context_valid() {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                            )
                            .await;
                            return;
                        }
                        let executor_res = executor::locate_element_with_executor(
                            &settings_snap,
                            &target_label,
                            &frame.jpeg,
                        )
                        .await;
                        if !context_valid() {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                            )
                            .await;
                            return;
                        }
                        match executor_res {
                            Ok(Some(pt)) => {
                                if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>()
                                {
                                    mgr.telemetry.inc_executor_call();
                                    mgr.telemetry.emit(&app_h, false);
                                }
                                emit_tool_action_log(
                                    &app_h, &c_id,
                                    "executor",
                                    "Vision Executor",
                                    &format!("'{target_label}' @ ({},{})", pt.x, pt.y),
                                    "executor",
                                    started.elapsed().as_millis() as u64,
                                    true,
                                );
                                if highlight {
                                    let _ = annotate::show_annotation(
                                        &app_h,
                                        Some(&frame.monitor),
                                        AnnotatePayload {
                                            kind: AnnotateKind::Label,
                                            x: pt.x,
                                            y: pt.y,
                                            w: 0,
                                            h: 0,
                                            text: target_label.clone(),
                                            ttl_ms: 7000,
                                            tag_id: None,
                                            color: None,
                                            step_num: None,
                                        },
                                    );
                                }
                                respond_tool(
                                    &out_tx,
                                    &app_h,
                                    &c_id,
                                    &c_name,
                                    serde_json::json!({
                                        "ok": true,
                                        "source": "executor_model",
                                        "model": settings_snap.executor_model,
                                        "x": pt.x,
                                        "y": pt.y,
                                        "highlighted": highlight
                                    }),
                                )
                                .await;
                                return;
                            }
                            Ok(None) => {
                                respond_tool(
                                    &out_tx,
                                    &app_h,
                                    &c_id,
                                    &c_name,
                                    serde_json::json!({ "ok": false, "error": "element_not_found" }),
                                )
                                .await;
                                return;
                            }
                            Err(e) => {
                                respond_tool(
                                    &out_tx,
                                    &app_h,
                                    &c_id,
                                    &c_name,
                                    serde_json::json!({ "ok": false, "error": e }),
                                )
                                .await;
                                return;
                            }
                        }
                    }

                    if !context_valid() {
                        respond_tool(
                            &out_tx,
                            &app_h,
                            &c_id,
                            &c_name,
                            serde_json::json!({ "ok": false, "error": "live_context_changed" }),
                        )
                        .await;
                        return;
                    }

                    respond_tool(
                        &out_tx,
                        &app_h,
                        &c_id,
                        &c_name,
                        serde_json::json!({
                            "ok": false,
                            "error": "element_not_found_by_ocr",
                            "hint": "Enable external executor model in Settings or inspect screen directly."
                        }),
                    )
                    .await;
                })
                .await;
                continue;
            }

            let has_type_target = name == "os_type_text"
                && args
                    .get("target")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| !s.trim().is_empty());
            if name == "os_fill_field" || name == "os_click_element" || has_type_target {
                let target_label = match args.get("target").and_then(|v| v.as_str()).map(str::trim) {
                    Some(t) if !t.is_empty() => t.to_string(),
                    _ => {
                        respond_tool(
                            outbound_tx,
                            app,
                            &call_id,
                            &name,
                            serde_json::json!({ "ok": false, "error": "missing_target" }),
                        )
                        .await;
                        continue;
                    }
                };
                let is_fill = name == "os_fill_field" || has_type_target;
                let default_clear = name == "os_fill_field";
                let fill_text = if is_fill {
                    match args.get("text").and_then(|v| v.as_str()) {
                        Some(txt) => txt.to_string(),
                        None => {
                            respond_tool(
                                outbound_tx,
                                app,
                                &call_id,
                                &name,
                                serde_json::json!({ "ok": false, "error": "missing_text" }),
                            )
                            .await;
                            continue;
                        }
                    }
                } else {
                    String::new()
                };
                let clear_first = args
                    .get("clear")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(default_clear);
                let press_enter = args.get("press_enter").and_then(|v| v.as_bool()).unwrap_or(false);
                let btn = match args.get("button").and_then(|v| v.as_str()).unwrap_or("left") {
                    "right" => os::Button::Right,
                    "middle" => os::Button::Middle,
                    _ => os::Button::Left,
                };
                let count = args.get("count").and_then(|v| v.as_u64()).unwrap_or(1).clamp(1, 3) as u8;

                if !os_armed.load(Ordering::SeqCst) {
                    awaiting_arm.store(true, Ordering::SeqCst);
                    let _ = app.emit(
                        "live://state",
                        LiveStatus {
                            state: LiveState::Listening,
                            model: session_cfg.model.clone(),
                            vision: *vision_mode.read().unwrap(),
                            os_armed: false,
                            since_ms: None,
                            error: None,
                            awaiting_arm: true,
                        },
                    );
                    respond_tool(
                        outbound_tx,
                        app,
                        &call_id,
                        &name,
                        serde_json::json!({ "ok": false, "error": "os_not_armed" }),
                    )
                    .await;
                    continue;
                }
                if pending_os_blocks_tool(
                    &name,
                    !pending_os.lock().await.is_empty()
                        || app.state::<super::manager::LiveManager>().task_ledger.has_pending(),
                ) {
                    respond_tool(
                        outbound_tx,
                        app,
                        &call_id,
                        &name,
                        serde_json::json!({ "ok": false, "error": "confirm_pending" }),
                    )
                    .await;
                    continue;
                }

                let settings_snap = settings.read().unwrap().clone();
                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                let mon_ref = Arc::clone(last_monitor);
                let target_mon = *vision_target.read().unwrap();
                let epoch_arc = Arc::clone(gui_epoch);
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    let started = Instant::now();
                    ensure_external_foreground(&app_h).await;
                    let mut opts = build_execute_options(&settings_snap, target_mon, &epoch_arc);
                    opts.expected_epoch = batch_epoch;
                    let hwnd = os::get_foreground_window_info().map(|fg| fg.hwnd).unwrap_or_default();
                    if hwnd == 0 || is_own_process_foreground() || epoch_arc.load(Ordering::SeqCst) != batch_epoch {
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":"focus_changed"})).await;
                        return;
                    }
                    let _esc = EscapeHookGuard::arm(&app_h, settings_snap.global_escape_stop, Arc::clone(&epoch_arc));
                    let mut request = uia::FillRequest {
                        target: target_label.clone(), text: fill_text, clear: clear_first,
                        enter: press_enter, hwnd, point: None, options: opts,
                    };
                    if is_fill {
                        let result = run_field_input(&app_h, &request).await;
                        let can_fallback = result["error"] == "field_not_found"
                            && !target_label.to_ascii_lowercase().starts_with("id:")
                            && *app_h.state::<super::LiveManager>().vision_mode.read().unwrap() == VisionMode::Continuous
                            && (settings_snap.ocr_grounding || settings_snap.executor_mode == ExecutorMode::External);
                        if !can_fallback {
                            if result["ok"] == true {
                                app_h.state::<super::LiveManager>().telemetry.inc_uia_hit();
                            }
                            emit_tool_action_log(&app_h, &c_id, "gui", "Ввод в поле", &target_label, "uia", started.elapsed().as_millis() as u64, result["fieldVerified"] == true);
                            respond_tool(&out_tx, &app_h, &c_id, &c_name, result).await;
                            return;
                        }
                    }
                    if *app_h.state::<super::LiveManager>().vision_mode.read().unwrap() != VisionMode::Continuous {
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":"vision_not_granted"})).await;
                        return;
                    }
                    let frame = match tokio::task::spawn_blocking(move || capture_frame_fresh(target_mon)).await {
                        Ok(Ok(f)) if epoch_arc.load(Ordering::SeqCst) == batch_epoch => f,
                        _ => {
                            respond_tool(&out_tx, &app_h, &c_id, &c_name, serde_json::json!({"ok":false,"error":"capture_failed"})).await;
                            return;
                        }
                    };
                    *mon_ref.write().unwrap() = Some(frame.monitor);
                    let mut located: Option<LocatedTarget> = None;
                    let mut active_mon = frame.monitor;
                    let uia_res = if is_fill { None } else {
                        uia::click_target_via_uia(Some(frame.monitor), target_label.clone(), btn == os::Button::Left && count == 1).await
                    };
                    if let Some((node, uia_mon)) = uia_res {
                        active_mon = uia_mon;
                        *mon_ref.write().unwrap() = Some(uia_mon);
                        if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                            mgr.telemetry.inc_uia_hit();
                            mgr.telemetry.emit(&app_h, false);
                        }
                        located = Some(LocatedTarget {
                            x: node.x,
                            y: node.y,
                            phys: Some((node.phys_x, node.phys_y)),
                            source: "uia",
                            activated_via_uia: node.activated_via_uia,
                        });
                    }

                    // 2. Local WinRT OCR fallback (offline, $0)
                    if located.is_none() && settings_snap.ocr_grounding {
                        if let Some(pt) =
                            grounding::locate_label_on_frame(frame.jpeg.clone(), target_label.clone()).await
                        {
                            if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                mgr.telemetry.inc_ocr_hit();
                                mgr.telemetry.emit(&app_h, false);
                            }
                            // For OCR-matched form labels (e.g. "Address line 1" printed above a box),
                            // click slightly below the label center if height looks like a compact label.
                            let click_y = if is_fill && pt.h <= 26 {
                                (pt.y + pt.h + 14).min(995)
                            } else {
                                pt.y
                            };
                            located = Some(LocatedTarget {
                                x: pt.x,
                                y: click_y,
                                phys: None,
                                source: "winrt_ocr",
                                activated_via_uia: false,
                            });
                        }
                    }

                    // 3. Configured External Vision Executor fallback
                    if located.is_none() && settings_snap.executor_mode == ExecutorMode::External {
                        if let Ok(Some(pt)) = executor::locate_element_with_executor(
                            &settings_snap,
                            &target_label,
                            &frame.jpeg,
                        )
                        .await
                        {
                            if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                mgr.telemetry.inc_executor_call();
                                mgr.telemetry.emit(&app_h, false);
                            }
                            located = Some(LocatedTarget {
                                x: pt.x,
                                y: pt.y,
                                phys: None,
                                source: "executor_model",
                                activated_via_uia: false,
                            });
                        }
                    }

                    let Some(loc) = located else {
                        respond_tool(
                            &out_tx,
                            &app_h,
                            &c_id,
                            &c_name,
                            serde_json::json!({
                                "ok": false,
                                "error": "element_not_found",
                                "target": target_label,
                                "hint": "Call os_ui_tree to inspect exact control labels in the active window."
                            }),
                        )
                        .await;
                        return;
                    };

                    if is_fill {
                        request.point = Some(os::grid_to_physical_pixel(loc.x, loc.y, &active_mon));
                        let mut result = run_field_input(&app_h, &request).await;
                        result["grounding"] = serde_json::json!(loc.source);
                        emit_tool_action_log(&app_h, &c_id, "gui", "Ввод в поле", &target_label, loc.source, started.elapsed().as_millis() as u64, result["fieldVerified"] == true);
                        respond_tool(&out_tx, &app_h, &c_id, &c_name, result).await;
                        return;
                    }
                    let mut steps = Vec::new();
                    if !loc.activated_via_uia {
                        if let Some((px, py)) = loc.phys {
                            steps.push(os::GuiStep::ClickPhysical {
                                px,
                                py,
                                grid_x: loc.x,
                                grid_y: loc.y,
                                button: btn,
                                count,
                            });
                        } else {
                            steps.push(os::GuiStep::Click {
                                x: loc.x,
                                y: loc.y,
                                button: btn,
                                count,
                            });
                        }
                    }

                    let fg_now = os::get_foreground_window_info();
                    let before_snap = GuiActionSnapshot::from_fg_and_fp(
                        fg_now.as_ref(),
                        Some(frame.fingerprint.clone()),
                    );
                    let exec_res = if steps.is_empty() && loc.activated_via_uia {
                        serde_json::json!({ "ok": true, "activatedViaUia": true })
                    } else {
                        let batch_action = OsAction::GuiBatch { steps };
                        if classify_action(&batch_action, fg_now.as_ref()) == ActionClass::Confirm {
                            respond_tool(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                serde_json::json!({
                                    "ok": false,
                                    "error": "terminal_confirm_required",
                                    "target": target_label
                                }),
                            )
                            .await;
                            return;
                        }
                        let opts = request.options;
                        let mon = active_mon;
                        let app_bg = app_h.clone();
                        match tokio::task::spawn_blocking(move || {
                            os::execute_with_options(batch_action, &app_bg, Some(&mon), &opts)
                        })
                        .await
                        {
                            Ok(Ok(v)) => v,
                            Ok(Err(e)) => serde_json::json!({ "ok": false, "error": e.message }),
                            Err(_) => serde_json::json!({ "ok": false, "error": "exec_task_panicked" }),
                        }
                    };
                    let ok = exec_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    emit_tool_action_log(&app_h, &c_id, loc.source, "Клик по элементу", &target_label, loc.source, started.elapsed().as_millis() as u64, ok);
                    let (post_img, after_fp) = if ok {
                        tokio::time::sleep(Duration::from_millis(120)).await;
                        drop_cached_frame();
                        match tokio::task::spawn_blocking(move || capture_frame_fresh(target_mon))
                            .await
                            .ok()
                            .and_then(|r| r.ok())
                        {
                            Some(f) => {
                                let img = if settings_snap.post_action_screenshot {
                                    Some((
                                        base64::engine::general_purpose::STANDARD.encode(&f.jpeg),
                                        epoch_arc.load(Ordering::SeqCst),
                                    ))
                                } else {
                                    None
                                };
                                (img, Some(f.fingerprint))
                            }
                            None => (None, None),
                        }
                    } else {
                        (None, None)
                    };
                    let after_snap = GuiActionSnapshot::from_fg_and_fp(
                        os::get_foreground_window_info().as_ref(),
                        after_fp,
                    );
                    let mut payload = serde_json::json!({
                        "ok": ok,
                        "target": target_label,
                        "source": loc.source,
                        "x": loc.x,
                        "y": loc.y,
                        "execution": exec_res
                    });
                    annotate_gui_verification(&mut payload, &before_snap, &after_snap);
                    respond_tool_rich(&out_tx, &app_h, &c_id, &c_name, payload, post_img, false).await;
                })
                .await;
                continue;
            }

            // `os_delegate_gui`: delegates a visual desktop task (inspect/click/type/annotate)
            // to the user's configured cheaper/local Vision Executor model (Gemini Flash REST,
            // OpenRouter, or local Ollama Qwen3-VL) without streaming continuous video to Live!
            if name == "os_delegate_gui" {
                if pending_os_blocks_tool(
                    &name,
                    !pending_os.lock().await.is_empty()
                        || app
                            .state::<super::manager::LiveManager>()
                            .task_ledger
                            .has_pending(),
                ) {
                    respond_tool(
                        outbound_tx,
                        app,
                        &call_id,
                        &name,
                        serde_json::json!({ "ok": false, "error": "confirm_pending" }),
                    )
                    .await;
                    continue;
                }
                let mut task_text = match args.get("task").and_then(|v| v.as_str()).map(str::trim) {
                    Some(t) if !t.is_empty() => t.to_string(),
                    _ => {
                        respond_tool(
                            outbound_tx,
                            app,
                            &call_id,
                            &name,
                            serde_json::json!({ "ok": false, "error": "missing_task" }),
                        )
                        .await;
                        continue;
                    }
                };
                if let Some(mgr) = app.try_state::<super::manager::LiveManager>() {
                    let rules = mgr.session_rules.lock().unwrap().clone();
                    if let Some(block) = super::types::format_pinned_rules_block(&rules) {
                        task_text.push_str(&block);
                    }
                }
                let execute_steps = args
                    .get("execute")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                let settings_snap = settings.read().unwrap().clone();
                if settings_snap.executor_mode != ExecutorMode::External {
                    respond_tool(
                        outbound_tx,
                        app,
                        &call_id,
                        &name,
                        serde_json::json!({
                            "ok": false,
                            "error": "external_executor_disabled",
                            "hint": "Switch Executor Mode to External in Live Settings or act directly with os_gui_batch."
                        }),
                    )
                    .await;
                    continue;
                }

                let out_tx = outbound_tx.clone();
                let app_h = app.clone();
                let c_id = call_id.clone();
                let c_name = name.clone();
                let mon_ref = Arc::clone(last_monitor);
                let target_mon = *vision_target.read().unwrap();
                let epoch_arc = Arc::clone(gui_epoch);
                let epoch = gui_epoch.load(Ordering::SeqCst);
                let mode_ref = Arc::clone(vision_mode);
                let target_ref = Arc::clone(vision_target);
                let settings_ref = Arc::clone(settings);
                let armed_ref = Arc::clone(os_armed);
                let pending_os_ref = Arc::clone(pending_os);
                spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                    ensure_external_foreground(&app_h).await;
                    let current = || find_element_context_valid(
                        target_mon,
                        epoch,
                        *target_ref.read().unwrap(),
                        epoch_arc.load(Ordering::SeqCst),
                        *mode_ref.read().unwrap(),
                    );
                    let started = Instant::now();
                    let mut executed: Vec<serde_json::Value> = Vec::new();
                    let mut history: Vec<String> = Vec::new();
                    let mut executed_count: usize = 0;
                    let mut first_before: Option<GuiActionSnapshot> = None;
                    let mut last_after: Option<GuiActionSnapshot> = None;
                    let mut last_res = serde_json::Value::Null;
                    let mut answer = String::new();
                    let mut failure: Option<serde_json::Value> = None;
                    let mut planned_only: Option<usize> = None;
                    let mut completed = false;
                    let mut post_img: Option<(String, u64)> = None;
                    let mut last_input = None;

                    for round in 1..=(MAX_DELEGATE_GUI_STEPS + 1) {
                        if let Some(code) = delegate_stop_code(&app_h, &pending_os_ref, epoch).await {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": code,
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        if !current() {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "live_context_changed",
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        let live_settings = settings_ref.read().unwrap().clone();
                        if live_settings.executor_mode != ExecutorMode::External {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "external_executor_disabled",
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        let plan_guard = super::takeover::TakeoverGuard::new(
                            live_settings.takeover_guard,
                            Some(Arc::clone(&epoch_arc)),
                            epoch,
                        );
                        ensure_external_foreground(&app_h).await;
                        let frame = match tokio::task::spawn_blocking(move || {
                            capture_frame_fresh(target_mon)
                        })
                        .await
                        {
                            Ok(Ok(f)) => f,
                            _ => {
                                failure = Some(serde_json::json!({
                                    "ok": false,
                                    "error": "capture_failed",
                                    "stepsExecuted": executed_count,
                                    "steps": executed,
                                    "answer": answer,
                                }));
                                break;
                            }
                        };
                        if !current() {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "live_context_changed",
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        *mon_ref.write().unwrap() = Some(frame.monitor);

                        let prompt = build_delegate_loop_prompt(&task_text, &history);
                        let plan = match executor::plan_gui_step(&live_settings, &prompt, &frame.jpeg)
                            .await
                        {
                            Ok(p) => {
                                if let Some(mgr) = app_h.try_state::<super::manager::LiveManager>() {
                                    mgr.telemetry.inc_executor_call();
                                    mgr.telemetry.emit(&app_h, false);
                                }
                                p
                            }
                            Err(e) => {
                                failure = Some(serde_json::json!({
                                    "ok": false,
                                    "error": e,
                                    "executorModel": live_settings.executor_model,
                                    "stepsExecuted": executed_count,
                                    "steps": executed,
                                    "answer": answer,
                                }));
                                break;
                            }
                        };
                        if let Err(reason) = plan_guard.check(true) {
                            app_h
                                .state::<super::manager::LiveManager>()
                                .gui_epoch
                                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                            let _ = app_h.emit(
                                "live://takeover",
                                serde_json::json!({
                                    "ok": false,
                                    "error": "user_took_control",
                                    "reason": reason.as_str(),
                                }),
                            );
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "user_took_control",
                                "reason": reason.as_str(),
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        if !current() {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "live_context_changed",
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        if settings_ref.read().unwrap().executor_mode != ExecutorMode::External {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "external_executor_disabled",
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        if let Some(code) = delegate_stop_code(&app_h, &pending_os_ref, epoch).await {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": code,
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        if !plan.answer.trim().is_empty() {
                            answer = plan.answer.clone();
                        }
                        let planned_steps = plan.steps.len();
                        if !execute_steps {
                            planned_only = Some(planned_steps);
                            completed = true;
                            break;
                        }
                        let Some(step) = plan.steps.into_iter().next() else {
                            last_after = Some(GuiActionSnapshot::from_fg_and_fp(
                                os::get_foreground_window_info().as_ref(),
                                Some(frame.fingerprint.clone()),
                            ));
                            completed = true;
                            break;
                        };
                        if executed_count >= MAX_DELEGATE_GUI_STEPS {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "delegate_step_limit_reached",
                                "completed": false,
                                "executorModel": live_settings.executor_model,
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "verification": last_res["verification"],
                                "execution": last_res,
                                "answer": answer,
                            }));
                            break;
                        }

                        let batch_action = OsAction::GuiBatch {
                            steps: vec![step.clone()],
                        };
                        ensure_external_foreground(&app_h).await;
                        let fg = os::get_foreground_window_info();
                        let manager = app_h.state::<super::manager::LiveManager>();
                        let scope = manager.scope.lock().unwrap().clone();
                        let mut risk_ctx = super::safety::RiskContext::from_foreground(fg.as_ref());
                        let action_label = super::safety::describe_action(&batch_action);
                        risk_ctx.point_context = Some(action_label.clone());
                        risk_ctx.label = Some(action_label);
                        if !scope.source_text.is_empty() {
                            risk_ctx.task = Some(scope.source_text.clone());
                        }
                        if let Some(violation) =
                            super::scope::violation(&batch_action, &scope, risk_ctx.label.as_deref())
                        {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": "scope_blocked",
                                "code": violation.code,
                                "hint": violation.hint,
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }
                        let class = classify_action(&batch_action, fg.as_ref());
                        let active_policy = if manager.modes.read().unwrap().control_mode
                            == super::modes::ControlMode::Guide
                        {
                            super::safety::RiskPolicy::Guide
                        } else {
                            live_settings.risk_policy
                        };
                        let mut safety_verdict =
                            super::safety::assess_os_action(&batch_action, active_policy, &risk_ctx);
                        if safety_verdict.decision == super::safety::Decision::Confirm
                            && live_settings.executor_mode == ExecutorMode::External
                            && (class != ActionClass::Armed
                                || armed_ref.load(Ordering::SeqCst))
                        {
                            let user_prompt = super::safety::monitor_prompt(&batch_action, &risk_ctx);
                            let tier2 = tokio::time::timeout(
                                Duration::from_secs(8),
                                executor::call_planner_json(
                                    &live_settings,
                                    super::safety::MONITOR_SYSTEM_PROMPT,
                                    &user_prompt,
                                ),
                            )
                            .await
                            .ok()
                            .and_then(|result| result.ok())
                            .and_then(|raw| super::safety::parse_monitor_verdict(&raw));
                            safety_verdict = super::safety::apply_monitor(safety_verdict, tier2);
                        }
                        if safety_verdict.decision == super::safety::Decision::Block {
                            app_h
                                .state::<super::manager::LiveManager>()
                                .desktop_stopped
                                .store(true, Ordering::SeqCst);
                        }
                        if let Some(code) = delegate_safety_stop(
                            class,
                            safety_verdict.decision,
                            armed_ref.load(Ordering::SeqCst),
                        ) {
                            let mut payload = serde_json::json!({
                                "ok": false,
                                "error": code,
                                "executorModel": live_settings.executor_model,
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            });
                            if safety_verdict.decision != super::safety::Decision::Allow {
                                payload["category"] = serde_json::json!(safety_verdict.category);
                                payload["reason"] = serde_json::json!(safety_verdict.reason);
                            }
                            failure = Some(payload);
                            break;
                        }
                        if let Some(code) = delegate_stop_code(&app_h, &pending_os_ref, epoch).await {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": code,
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "answer": answer,
                            }));
                            break;
                        }

                        if !current() || plan_guard.check(true).is_err()
                            || settings_ref.read().unwrap().executor_mode != ExecutorMode::External
                            || os::get_foreground_window_info().map(|w| w.hwnd) != fg.as_ref().map(|w| w.hwnd)
                        {
                            failure = Some(serde_json::json!({"ok":false, "error":"live_context_changed", "stepsExecuted":executed_count}));
                            break;
                        }
                        if matches!(step, GuiStep::Click { .. } | GuiStep::ClickPhysical { .. } | GuiStep::DoubleClick { .. } | GuiStep::RightClick { .. } | GuiStep::Type { .. } | GuiStep::Press { .. }) {
                            if last_input.as_ref().is_some_and(|(previous, fp): &(GuiStep, super::vision::FrameFingerprint)| {
                                previous == &step && !fp.is_meaningfully_different(&frame.fingerprint)
                            }) {
                                failure = Some(serde_json::json!({"ok":false, "error":"duplicate_action", "stepsExecuted":executed_count}));
                                break;
                            }
                            last_input = Some((step.clone(), frame.fingerprint.clone()));
                        }
                        let before_snap = GuiActionSnapshot::from_fg_and_fp(
                            fg.as_ref(),
                            Some(frame.fingerprint.clone()),
                        );
                        if first_before.is_none() {
                            first_before = Some(before_snap);
                        }
                        let _esc = EscapeHookGuard::arm(
                            &app_h,
                            live_settings.global_escape_stop,
                            Arc::clone(&epoch_arc),
                        );
                        let mut opts = build_execute_options(&live_settings, target_mon, &epoch_arc);
                        opts.expected_epoch = epoch;
                        let mon = frame.monitor;
                        let app_bg = app_h.clone();
                        let exec_res = match tokio::task::spawn_blocking(move || {
                            os::execute_with_options(batch_action, &app_bg, Some(&mon), &opts)
                        })
                        .await
                        {
                            Ok(Ok(v)) => v,
                            Ok(Err(e)) => serde_json::json!({ "ok": false, "error": e.message }),
                            Err(_) => serde_json::json!({ "ok": false, "error": "exec_task_panicked" }),
                        };
                        executed_count += 1;
                        let step_ok = exec_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                        executed.push(serde_json::json!({
                            "step": round,
                            "action": super::safety::describe_action(&OsAction::GuiBatch {
                                steps: vec![step.clone()],
                            }),
                            "ok": step_ok,
                            "error": exec_res.get("error").cloned().unwrap_or(serde_json::Value::Null),
                            "verification": exec_res.get("verification").cloned().unwrap_or(serde_json::Value::Null),
                        }));
                        let reason_text = exec_res
                            .get("error")
                            .and_then(|v| v.as_str())
                            .or_else(|| exec_res.get("reason").and_then(|v| v.as_str()))
                            .unwrap_or("");
                        let step_summary = serde_json::to_string(&step).unwrap_or_default();
                        history.push(format!(
                            "Step {round}: {step_summary} -> {}{}",
                            if step_ok { "ok" } else { "failed" },
                            if reason_text.is_empty() {
                                String::new()
                            } else {
                                format!(" ({reason_text})")
                            }
                        ));
                        let after_fp = if step_ok {
                            tokio::time::sleep(Duration::from_millis(120)).await;
                            drop_cached_frame();
                            match tokio::task::spawn_blocking(move || capture_frame_fresh(target_mon))
                                .await
                                .ok()
                                .and_then(|r| r.ok())
                            {
                                Some(f) => {
                                    if live_settings.post_action_screenshot {
                                        post_img = Some((
                                            base64::engine::general_purpose::STANDARD
                                                .encode(&f.jpeg),
                                            epoch,
                                        ));
                                    }
                                    Some(f.fingerprint)
                                }
                                None => None,
                            }
                        } else {
                            None
                        };
                        last_after = Some(GuiActionSnapshot::from_fg_and_fp(
                            os::get_foreground_window_info().as_ref(),
                            after_fp,
                        ));
                        last_res = exec_res;
                        if let Err(reason) = delegate_result_continues(&step, &last_res) {
                            failure = Some(serde_json::json!({
                                "ok": false,
                                "error": reason,
                                "executorModel": live_settings.executor_model,
                                "stepsExecuted": executed_count,
                                "steps": executed,
                                "execution": last_res,
                                "answer": answer,
                            }));
                            break;
                        }
                    }

                    let final_model = settings_ref.read().unwrap().executor_model.clone();
                    let mut payload = if let Some(fail) = failure {
                        fail
                    } else if let Some(planned) = planned_only {
                        serde_json::json!({
                            "ok": true,
                            "executorModel": final_model,
                            "answer": answer,
                            "plannedSteps": planned,
                            "executed": false
                        })
                    } else if completed {
                        serde_json::json!({
                            "ok": true,
                            "completed": true,
                            "executorModel": final_model,
                            "answer": answer,
                            "stepsExecuted": executed_count,
                            "steps": executed,
                            "verification": last_res["verification"],
                            "execution": last_res
                        })
                    } else {
                        serde_json::json!({
                            "ok": false,
                            "error": "delegate_step_limit_reached",
                            "completed": false,
                            "executorModel": final_model,
                            "answer": answer,
                            "stepsExecuted": executed_count,
                            "steps": executed
                        })
                    };
                    if let (Some(before), Some(after)) = (first_before.as_ref(), last_after.as_ref()) {
                        annotate_gui_verification(&mut payload, before, after);
                        if payload["verified"] != true && payload["completed"] == true {
                            payload["completed"] = serde_json::json!(false);
                            payload["ok"] = serde_json::json!(false);
                            payload["error"] = serde_json::json!("outcome_unverified");
                        }
                    }
                    let log_ok = payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                    emit_tool_action_log(
                        &app_h, &c_id,
                        "executor",
                        &final_model,
                        &format!("{} ({} steps)", answer, executed_count),
                        "executor",
                        started.elapsed().as_millis() as u64,
                        log_ok,
                    );
                    respond_tool_rich(
                        &out_tx,
                        &app_h,
                        &c_id,
                        &c_name,
                        payload,
                        if log_ok { post_img } else { None },
                        false,
                    )
                    .await;
                })
                .await;
                continue;
            }

            // R02: a pending confirm card blocks model-driven GUI tools.
            // Answer `confirm_pending` without executing or staging anything.
            if pending_os_blocks_tool(&name, !pending_os.lock().await.is_empty()
                || app.state::<super::manager::LiveManager>().task_ledger.has_pending()) {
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

            // Skydive/Freefall Guide mode: intercept mutating GUI input actions and
            // convert clicks into click-through annotations without touching OS input.
            let is_guide = app
                .try_state::<super::manager::LiveManager>()
                .is_some_and(|mgr| mgr.modes.read().unwrap().control_mode == super::modes::ControlMode::Guide);
            if is_guide {
                match &action {
                    OsAction::Click { x, y, .. } | OsAction::MoveMouse { x, y } => {
                        let mon = *last_monitor.read().unwrap();
                        let _ = annotate::show_annotation(
                            app,
                            mon.as_ref(),
                            AnnotatePayload {
                                kind: AnnotateKind::Label,
                                x: *x,
                                y: *y,
                                w: 0,
                                h: 0,
                                text: "Нажать здесь".into(),
                                ttl_ms: 5000,
                                tag_id: None,
                                color: None,
                                step_num: None,
                            },
                        );
                        respond_tool(
                            outbound_tx,
                            app,
                            &call_id,
                            &name,
                            serde_json::json!({
                                "ok": true,
                                "mode": "guide",
                                "annotatedOnly": true,
                                "x": x,
                                "y": y,
                                "hint": "Режим Guide: цель подсвечена без клика."
                            }),
                        )
                        .await;
                        continue;
                    }
                    OsAction::TypeText { .. }
                    | OsAction::PressKeys { .. }
                    | OsAction::Scroll { .. }
                    | OsAction::GuiBatch { .. } => {
                        respond_tool(
                            outbound_tx,
                            app,
                            &call_id,
                            &name,
                            serde_json::json!({
                                "ok": false,
                                "error": "guide_mode_blocked",
                                "hint": "Режим Guide разрешает только подсветку и подсказки. Переключитесь в Drive для ввода."
                            }),
                        )
                        .await;
                        continue;
                    }
                    _ => {}
                }
            }

            if matches!(
                action,
                OsAction::TypeText { .. } | OsAction::PressKeys { .. }
            ) {
                ensure_external_foreground(app).await;
            }
            let fg = os::get_foreground_window_info();
            let settings_snap = settings.read().unwrap().clone();
            let manager_state = app.state::<super::manager::LiveManager>();
            let label = args
                .get("target")
                .or_else(|| args.get("label"))
                .or_else(|| args.get("query"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            let mut risk_ctx = super::safety::RiskContext::from_foreground(fg.as_ref());
            risk_ctx.point_context = label.clone();
            risk_ctx.label = label;
            let scope = manager_state.scope.lock().unwrap().clone();
            if !scope.source_text.is_empty() {
                risk_ctx.task = Some(scope.source_text.clone());
            }
            if let Some(violation) =
                super::scope::violation(&action, &scope, risk_ctx.label.as_deref())
            {
                respond_tool(
                    outbound_tx,
                    app,
                    &call_id,
                    &name,
                    serde_json::json!({
                        "ok": false,
                        "error": "scope_blocked",
                        "code": violation.code,
                        "hint": violation.hint,
                    }),
                )
                .await;
                continue;
            }
            let mut class = classify_action(&action, fg.as_ref());
            let active_policy = if manager_state.modes.read().unwrap().control_mode
                == super::modes::ControlMode::Guide
            {
                super::safety::RiskPolicy::Guide
            } else {
                settings_snap.risk_policy
            };
            let mut safety_verdict =
                super::safety::assess_os_action(&action, active_policy, &risk_ctx);
            if safety_verdict.decision == super::safety::Decision::Confirm
                && settings_snap.executor_mode == super::types::ExecutorMode::External
                && (class != ActionClass::Armed || os_armed.load(Ordering::SeqCst))
            {
                let user_prompt = super::safety::monitor_prompt(&action, &risk_ctx);
                let tier2 = tokio::time::timeout(
                    Duration::from_secs(8),
                    super::executor::call_planner_json(
                        &settings_snap,
                        super::safety::MONITOR_SYSTEM_PROMPT,
                        &user_prompt,
                    ),
                )
                .await
                .ok()
                .and_then(|result| result.ok())
                .and_then(|raw| super::safety::parse_monitor_verdict(&raw));
                safety_verdict = super::safety::apply_monitor(safety_verdict, tier2);
            }
            let safety_decision = safety_verdict.decision;
            if safety_decision == super::safety::Decision::Block {
                manager_state.desktop_stopped.store(true, Ordering::SeqCst);
                respond_tool(
                    outbound_tx,
                    app,
                    &call_id,
                    &name,
                    serde_json::json!({
                        "ok": false,
                        "error": "safety_blocked",
                        "category": safety_verdict.category,
                        "reason": safety_verdict.reason,
                    }),
                )
                .await;
                continue;
            }
            if safety_decision == super::safety::Decision::Confirm
                && class != ActionClass::Confirm
                && (class != ActionClass::Armed || os_armed.load(Ordering::SeqCst))
            {
                class = ActionClass::Confirm;
            }
            // Turbo Mode (auto_approve) bypasses confirmable action prompts while
            // keeping catastrophic `Decision::Block` hard-blocks and manual disarm intact.
            if settings_snap.auto_approve && class == ActionClass::Confirm {
                class = ActionClass::Armed;
            }
            let target_mon = *vision_target.read().unwrap();
            let mut exec_opts = build_execute_options(&settings_snap, target_mon, gui_epoch);
            exec_opts.expected_epoch = batch_epoch;

            let before_fp = if benefits_from_post_action_frame(&action)
                && *vision_mode.read().unwrap() == VisionMode::Continuous
            {
                let t = target_mon;
                tokio::task::spawn_blocking(move || capture_frame_throttled(t))
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .map(|f| f.fingerprint.clone())
            } else {
                None
            };
            let before_snap = GuiActionSnapshot::from_fg_and_fp(fg.as_ref(), before_fp);

            match class {
                ActionClass::Safe => {
                    let out_tx = outbound_tx.clone();
                    let app_h = app.clone();
                    let c_id = call_id.clone();
                    let c_name = name.clone();
                    let vm = Arc::clone(vision_mode);
                    let vt = Arc::clone(vision_target);
                    let lm = Arc::clone(last_monitor);
                    let epoch_arc = Arc::clone(gui_epoch);
                    spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                        let mon = *lm.read().unwrap();
                        let app_bg = app_h.clone();
                        let action_clone = action.clone();
                        let mut exec_res = match tokio::task::spawn_blocking(move || {
                            os::execute_with_options(action_clone, &app_bg, mon.as_ref(), &exec_opts)
                        })
                        .await
                        {
                            Ok(Ok(v)) => v,
                            Ok(Err(e)) => serde_json::json!({ "ok": false, "error": e.message }),
                            Err(_) => serde_json::json!({ "ok": false, "error": "exec_task_panicked" }),
                        };
                        let (post_img, after_fp) = capture_post_action_frame(
                            &settings_snap,
                            &vm,
                            &vt,
                            &lm,
                            &action,
                            &exec_res,
                            &epoch_arc,
                        )
                        .await;
                        if benefits_from_post_action_frame(&action) {
                            let after_snap = GuiActionSnapshot::from_fg_and_fp(
                                os::get_foreground_window_info().as_ref(),
                                after_fp,
                            );
                            annotate_gui_verification(&mut exec_res, &before_snap, &after_snap);
                        }
                        note_pointer_progress(&app_h, &action, &mut exec_res, batch_epoch);
                        respond_tool_rich(&out_tx, &app_h, &c_id, &c_name, exec_res, post_img, false)
                            .await;
                    })
                    .await;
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
                        let out_tx = outbound_tx.clone();
                        let app_h = app.clone();
                        let c_id = call_id.clone();
                        let c_name = name.clone();
                        let vm = Arc::clone(vision_mode);
                        let vt = Arc::clone(vision_target);
                        let lm = Arc::clone(last_monitor);
                        let epoch_arc = Arc::clone(gui_epoch);
                        spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                            let started = Instant::now();
                            let _esc = EscapeHookGuard::arm(
                                &app_h,
                                settings_snap.global_escape_stop,
                                Arc::clone(&epoch_arc),
                            );
                            let mon = *lm.read().unwrap();
                            let app_bg = app_h.clone();
                            let action_clone = action.clone();
                            let mut exec_res = match tokio::task::spawn_blocking(move || {
                                os::execute_with_options(
                                    action_clone,
                                    &app_bg,
                                    mon.as_ref(),
                                    &exec_opts,
                                )
                            })
                            .await
                            {
                                Ok(Ok(v)) => v,
                                Ok(Err(e)) => serde_json::json!({ "ok": false, "error": e.message }),
                                Err(_) => {
                                    serde_json::json!({ "ok": false, "error": "exec_task_panicked" })
                                }
                            };
                            emit_tool_action_log(
                                &app_h, &c_id,
                                "gui",
                                &c_name,
                                "GUI action",
                                "gui",
                                started.elapsed().as_millis() as u64,
                                exec_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(false),
                            );
                            let (post_img, after_fp) = capture_post_action_frame(
                                &settings_snap,
                                &vm,
                                &vt,
                                &lm,
                                &action,
                                &exec_res,
                                &epoch_arc,
                            )
                            .await;
                            if benefits_from_post_action_frame(&action) {
                                let after_snap = GuiActionSnapshot::from_fg_and_fp(
                                    os::get_foreground_window_info().as_ref(),
                                    after_fp,
                                );
                                annotate_gui_verification(&mut exec_res, &before_snap, &after_snap);
                            }
                            note_pointer_progress(&app_h, &action, &mut exec_res, batch_epoch);
                            respond_tool_rich(
                                &out_tx,
                                &app_h,
                                &c_id,
                                &c_name,
                                exec_res,
                                post_img,
                                false,
                            )
                            .await;
                        })
                        .await;
                    }
                }
                ActionClass::Confirm => {
                    let kind_str = if safety_decision == super::safety::Decision::Confirm {
                        safety_verdict.category.as_str()
                    } else {
                        match &action {
                            OsAction::Shell { .. } => "shell",
                            OsAction::WindowAction {
                                action: WindowAction::Close,
                                ..
                            } => "window-close",
                            OsAction::RecycleFile { .. } => "recycle-file",
                            _ => "shell",
                        }
                    };
                    let cmd_str = match &action {
                        OsAction::Shell { command, .. } => command.clone(),
                        OsAction::WindowAction { title, .. } => title.clone(),
                        OsAction::RecycleFile { path } => path.clone(),
                        OsAction::TypeText { text } => text.clone(),
                        OsAction::PressKeys { keys } => keys.join("+"),
                        OsAction::GuiBatch { steps } => format!("GUI batch ({} steps)", steps.len()),
                        _ => super::safety::describe_action(&action),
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
                        (safety_decision == super::safety::Decision::Confirm)
                            .then_some(&safety_verdict),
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
                        drop_pending_confirm(&pending_cleanup, &c_id).await;
                        let res = if approved {
                            ensure_external_foreground(&app_h).await;
                            let app_bg = app_h.clone();
                            let exec_task = tokio::task::spawn_blocking(move || {
                                os::execute_with_options(action, &app_bg, mon.as_ref(), &exec_opts)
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
            let count = args
                .get("count")
                .and_then(|v| v.as_u64())
                .unwrap_or(1)
                .clamp(1, 3) as u8;
            Ok(OsAction::Click {
                x,
                y,
                button,
                count,
            })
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
        "os_gui_batch" => {
            let arr = args
                .get("steps")
                .and_then(|v| v.as_array())
                .ok_or("missing steps")?;
            let mut steps: Vec<GuiStep> = Vec::with_capacity(arr.len());
            for item in arr {
                steps.push(executor::parse_gui_step(item)?);
            }
            os::validate_gui_batch(&steps)?;
            Ok(OsAction::GuiBatch { steps })
        }
        "os_copy_region" => {
            let x = parse_grid_coord(args.get("x")).ok_or("missing x")?;
            let y = parse_grid_coord(args.get("y")).ok_or("missing y")?;
            let w = parse_grid_coord(args.get("w")).ok_or("missing w")?;
            let h = parse_grid_coord(args.get("h")).ok_or("missing h")?;
            if w <= 0 || h <= 0 || x + w > 1000 || y + h > 1000 {
                return Err("invalid_region".into());
            }
            Ok(OsAction::CopyRegion { x, y, w, h })
        }
        "os_annotate" => {
            let kind_str = args
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("label");
            let kind = AnnotateKind::parse(kind_str)?;
            let x = parse_grid_coord(args.get("x")).ok_or("missing x")?;
            let y = parse_grid_coord(args.get("y")).ok_or("missing y")?;
            let w = parse_grid_coord(args.get("w")).unwrap_or(0);
            let h = parse_grid_coord(args.get("h")).unwrap_or(0);
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            annotate::validate_annotation(kind, x, y, w, h, &text)?;
            Ok(OsAction::Annotate {
                kind,
                x,
                y,
                w,
                h,
                text,
            })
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
    fn test_find_element_context_rejects_stale_target_epoch_and_permission() {
        let valid = |target, epoch, mode| find_element_context_valid(Some(2), 7, target, epoch, mode);
        assert!(valid(Some(2), 7, VisionMode::Continuous));
        assert!(!valid(Some(3), 7, VisionMode::Continuous));
        assert!(!valid(None, 7, VisionMode::Continuous));
        assert!(!valid(Some(2), 8, VisionMode::Continuous));
        assert!(!valid(Some(2), 7, VisionMode::Off));
        assert!(!valid(Some(2), 7, VisionMode::Once));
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
            OsAction::Click { x: 250, y: 750, button: os::Button::Right, count: 1 }
        ));
        let dbl = parse_os_action(
            "os_click",
            &serde_json::json!({"x": 100, "y": 200, "count": 2}),
            &mode,
        )
        .unwrap();
        assert!(matches!(
            dbl,
            OsAction::Click { x: 100, y: 200, button: os::Button::Left, count: 2 }
        ));
        let batch = parse_os_action(
            "os_gui_batch",
            &serde_json::json!({"steps": [{"action":"double_click","x":100,"y":200},{"action":"wait","ms":150}]}),
            &mode,
        )
        .unwrap();
        assert!(matches!(batch, OsAction::GuiBatch { steps } if steps.len() == 2));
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
        for name in [
            "os_click",
            "os_fill_field",
            "os_click_element",
            "os_move_mouse",
            "os_scroll",
            "os_press_keys",
            "os_type_text",
            "os_gui_batch",
            "os_delegate_gui",
        ] {
            assert!(pending_os_blocks_tool(name, true), "{name} must wait for confirm");
            assert!(!pending_os_blocks_tool(name, false), "{name} must run with empty pending");
        }
        for name in ["os_shell", "os_launch_app", "os_focus_window", "os_volume", "os_lock_screen", "os_look_at_screen", "os_annotate", "os_copy_region"] {
            assert!(!pending_os_blocks_tool(name, true), "{name} is not a gated GUI tool");
        }
    }

    #[test]
    fn test_refusal_streak_tracker_triggers_at_limit_and_resets_on_success() {
        let mut tracker = RefusalStreakTracker::default();
        let miss = Some("field_not_found");
        assert_eq!(tracker.record("os_fill_field", miss), 1);
        assert_eq!(tracker.record("os_ui_tree", miss), 1);
        assert_eq!(tracker.record("os_fill_field", miss), 1);
        assert_eq!(tracker.record("os_fill_field", Some("desktop_busy")), 0);
        assert_eq!(tracker.record("os_fill_field", miss), 2);
        let mut payload = serde_json::json!({ "ok": false, "error": "field_not_found" });
        assert!(apply_refusal_loop_breaker(&mut payload, tracker.record("os_fill_field", miss)));
        assert_eq!(payload["consecutiveFailures"], 3);
        assert_eq!(tracker.record("os_fill_field", Some("field_disabled")), 1);
        tracker.reset();
        assert_eq!(tracker.record("os_fill_field", Some("field_disabled")), 1);
        assert_eq!(tracker.record("tempo_create_note", None), 0);
        assert_eq!(tracker.record("os_fill_field", miss), 1);

        let mut below_limit = serde_json::json!({ "ok": false, "error": "timeout" });
        assert!(!apply_refusal_loop_breaker(&mut below_limit, 2));
        assert!(below_limit.get("refusedTurnsLimitReached").is_none());
    }

    #[test]
    fn test_gui_verification_flags_unchanged_screen_and_verifies_changed_screen() {
        let fp_static = FrameFingerprint { samples: [42; 144] };
        let mut fp_changed = FrameFingerprint { samples: [42; 144] };
        fp_changed.samples[0] = 200;

        let before = GuiActionSnapshot {
            fg_title: Some("Browser".into()),
            fg_process: Some("chrome".into()),
            fingerprint: Some(fp_static.clone()),
        };
        let after_same = GuiActionSnapshot {
            fg_title: Some("Browser".into()),
            fg_process: Some("chrome".into()),
            fingerprint: Some(fp_static),
        };
        let mut res_same = serde_json::json!({ "ok": true });
        annotate_gui_verification(&mut res_same, &before, &after_same);
        assert_eq!(res_same["stateUnchanged"], serde_json::json!(true));
        assert_eq!(res_same["verified"], serde_json::json!(false));
        assert!(res_same["verificationNote"].as_str().is_some());

        let after_changed = GuiActionSnapshot {
            fg_title: Some("Browser".into()),
            fg_process: Some("chrome".into()),
            fingerprint: Some(fp_changed),
        };
        for verdict in ["unknown", "failed"] {
            let mut result = serde_json::json!({"ok": true, "verification": verdict});
            annotate_gui_verification(&mut result, &before, &after_changed);
            assert_eq!(result["verified"], false);
            assert_eq!(result["verification"], verdict);
            assert_eq!(result["visualEvidence"]["screenChanged"], true);
        }
        let mut res_changed = serde_json::json!({ "ok": true });
        annotate_gui_verification(&mut res_changed, &before, &after_changed);
        assert!(res_changed.get("stateUnchanged").is_none());
        assert_eq!(res_changed["verified"], serde_json::json!(true));
        assert_eq!(
            res_changed["verification"]["screenChanged"],
            serde_json::json!(true)
        );
    }

    #[test]
    fn delegate_result_never_retries_failed_mutation_and_stops_on_takeover() {
        let click = GuiStep::Click {
            x: 10,
            y: 20,
            button: os::Button::Left,
            count: 1,
        };
        assert!(delegate_result_continues(&click, &serde_json::json!({"ok": true})).is_ok());
        assert_eq!(
            delegate_result_continues(&click, &serde_json::json!({"ok": false, "error": "action_failed"}))
                .unwrap_err(),
            "action_failed"
        );
        assert_eq!(
            delegate_result_continues(&click, &serde_json::json!({"ok": false})).unwrap_err(),
            "ambiguous_mutation"
        );
        assert_eq!(
            delegate_result_continues(&click, &serde_json::json!({"ok": false, "error": "user_took_control"}))
                .unwrap_err(),
            "user_took_control"
        );

        let move_step = GuiStep::Move { x: 10, y: 20 };
        assert!(delegate_result_continues(&move_step, &serde_json::json!({"ok": false, "error": "cursor_mismatch"})).is_ok());
        assert_eq!(
            delegate_result_continues(&move_step, &serde_json::json!({"ok": false, "reason": "cancelled"}))
                .unwrap_err(),
            "cancelled"
        );

        let annotate = GuiStep::Label {
            x: 1,
            y: 2,
            text: "here".into(),
        };
        assert!(delegate_result_continues(&annotate, &serde_json::json!({"ok": false, "error": "annotation_off"})).is_ok());
    }

    #[test]
    fn delegate_safety_gate_stops_for_approval_refusal_and_unarmed_before_execution() {
        use super::super::safety::Decision;
        assert_eq!(delegate_safety_stop(ActionClass::Safe, Decision::Allow, false), None);
        assert_eq!(delegate_safety_stop(ActionClass::Armed, Decision::Allow, true), None);
        assert_eq!(
            delegate_safety_stop(ActionClass::Armed, Decision::Allow, false),
            Some("os_not_armed")
        );
        assert_eq!(
            delegate_safety_stop(ActionClass::Confirm, Decision::Allow, true),
            Some("terminal_confirm_required")
        );
        assert_eq!(
            delegate_safety_stop(ActionClass::Safe, Decision::Block, true),
            Some("safety_blocked")
        );
        assert_eq!(
            delegate_safety_stop(ActionClass::Safe, Decision::Confirm, true),
            Some("approval_required")
        );
        assert_eq!(
            delegate_safety_stop(ActionClass::Armed, Decision::Confirm, true),
            Some("approval_required")
        );
        assert_eq!(
            delegate_safety_stop(ActionClass::Armed, Decision::Confirm, false),
            Some("os_not_armed")
        );
    }

    #[test]
    fn delegate_loop_prompt_carries_task_and_executed_history() {
        assert_eq!(build_delegate_loop_prompt("open settings", &[]), "open settings");
        let prompt = build_delegate_loop_prompt(
            "open settings",
            &["Step 1: click -> ok".to_string(), "Step 2: type -> failed (timeout)".to_string()],
        );
        assert!(prompt.contains("open settings"));
        assert!(prompt.contains("Step 1: click -> ok"));
        assert!(prompt.contains("Step 2: type -> failed (timeout)"));
    }

    #[test]
    fn tool_done_verified_requires_ok_and_explicit_evidence() {
        assert!(tool_done_verified(true, &serde_json::json!({"ok": true, "verified": true})));
        assert!(tool_done_verified(true, &serde_json::json!({"ok": true, "fieldVerified": true})));
        assert!(!tool_done_verified(false, &serde_json::json!({"ok": false, "verified": true})));
        assert!(!tool_done_verified(true, &serde_json::json!({"ok": true})));
        assert!(!tool_done_verified(true, &serde_json::json!({"ok": true, "verified": false})));
        assert!(!tool_done_verified(
            true,
            &serde_json::json!({"ok": true, "verification": "verified"})
        ));
    }

    #[test]
    fn test_enrich_tool_failure_payload_marks_failed_actions_without_touching_success() {
        let mut ok_res = serde_json::json!({ "ok": true });
        enrich_tool_failure_payload(&mut ok_res, true);
        assert!(ok_res.get("actionFailed").is_none());

        let mut fail_res = serde_json::json!({ "ok": false, "error": "window_not_found" });
        enrich_tool_failure_payload(&mut fail_res, false);
        assert_eq!(fail_res["actionFailed"], serde_json::json!(true));
        assert!(fail_res["mustReportFailure"]
            .as_str()
            .is_some_and(|s| s.contains("FAILED")));
    }
}
