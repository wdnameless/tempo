//! Two-Brain Iterative Smart Planner Loop (`smart_agent_run`).
//!
//! Separates low-latency voice conversation (Gemini Live) from deep multi-step
//! reasoning & execution (Freefall Planner / Opensky strong-model brain parity).
//! Runs up to `MAX_PLANNER_STEPS` autonomous ReAct iterations using the configured
//! strong LLM (Gemini REST or OpenAI-compatible such as AI Gateway / OpenRouter /
//! Ollama) with direct access to Obsidian Vault, local filesystem, PowerShell,
//! connected MCP servers, and `desktop_act`.

use std::time::Duration;

use serde_json::{json, Value};

use super::types::{bound_text, emit_job, LiveJobEvent, LiveJobKind, LiveJobStatus};
use super::vision::{self, VisionMode};
use super::{desktop_act, executor, fs_tools, mcp, obsidian, uia, LiveManager};

const MAX_PLANNER_STEPS: usize = 12;
const MAX_DONE_SEND_BACKS: usize = 2;
const MAX_BATCH_SUBSTEPS: usize = 4;
const MAX_DESKTOP_BUSY_ATTEMPTS: usize = 2;

const PLANNER_SYSTEM_PROMPT: &str = "\
You are Tempo's Smart Planner Agent — a precise, autonomous Windows desktop & knowledge-base operator.
You work in a multi-step ReAct loop. At EVERY step return ONLY ONE valid JSON object (no markdown fences, no prose outside JSON):

Allowed actions:
1. {\"action\": \"obsidian_vault\", \"args\": {\"action\": \"active_note|info|list|search|read|append_after_divider|append|patch|write|create_task|open_note\", \"path\": \"Folder/Note.md\", \"folder\": \"...\", \"query\": \"...\", \"content\": \"...\", \"target\": \"...\", \"replacement\": \"...\", \"board\": \"...\", \"column\": \"...\", \"title\": \"...\", \"overwrite\": false}}
2. {\"action\": \"fs_list\", \"path\": \"<absolute_path>\", \"max_depth\": 2}
3. {\"action\": \"fs_read\", \"path\": \"<absolute_path>\", \"start_line\": 1, \"end_line\": 200}
4. {\"action\": \"fs_write\", \"path\": \"<absolute_path>\", \"content\": \"...\", \"append\": false}
5. {\"action\": \"fs_edit\", \"path\": \"<absolute_path>\", \"target\": \"...\", \"replacement\": \"...\"}
6. {\"action\": \"fs_search\", \"root\": \"<absolute_path>\", \"query\": \"...\", \"extension\": \"md\"}
7. {\"action\": \"os_shell\", \"command\": \"...\", \"cwd\": \"...\"} (one-shot shell command; alias \"shell\" works too)
8. {\"action\": \"start_server\", \"cwd\": \"C:\\\\absolute\\\\project_path OR project_name\", \"port\": 3000, \"script\": \"dev\"} (start a dev/server in background; cwd is an absolute path or a known project name, script is optional)
9. {\"action\": \"stop_server\", \"port\": 3000} (stop ONLY the server tracked on that port)
10. {\"action\": \"status\", \"port\": 3000} (check whether the server/port is listening and its tracked pid)
11. {\"action\": \"mcp_call\", \"server\": \"obsidian\", \"tool\": \"...\", \"arguments\": {...}}
12. {\"action\": \"desktop_act\", \"lines\": [\"open \\\"obsidian\\\"\", \"wait_for \\\"Settings\\\" 2500\", \"wait_gone \\\"Loading\\\" 2500\", \"click @\\\"New note\\\"\", \"hover @\\\"Menu\\\"\", \"drag @\\\"Card\\\" @\\\"Done\\\"\", \"scroll until @\\\"Settings\\\" down\", \"type \\\"...\\\"\"]} (to show an interactive PowerShell window use `open \\\"powershell.exe\\\"`)
13. {\"action\": \"zoom\", \"x\": 300, \"y\": 200, \"w\": 200, \"h\": 150} (read-only high-res native close-up of a small button/area, 10<=w,h<=500, x+w<=1000, y+h<=1000; next step receives the crisp cropped image)
14. {\"action\": \"list_windows\"} (list all open desktop windows with titles and process names)
15. {\"action\": \"focus_window\", \"title\": \"<window title substring>\"} (bring an existing open window to foreground)
16. {\"action\": \"window_action\", \"title\": \"<window title>\", \"window_action\": \"minimize|maximize|restore|close\"}
17. {\"action\": \"browser_tabs\"} (list open browser tabs via local CDP)
18. {\"action\": \"browser_act\", \"op\": \"read_dom|click|fill|navigate\", \"tab_id\": \"...\", \"selector\": \"...\", \"text\": \"...\", \"url\": \"...\"}
19. {\"action\": \"click_mark\", \"id\": 12, \"button\": \"left\", \"count\": 1} (0ms exact click on a numbered `[12]` Set-of-Mark badge shown on the screenshot — preferred over raw pixel clicks whenever `[SoM Marks]` is present)
20. {\"action\": \"batch\", \"steps\": [ { ... }, { ... } ]} (run 1..4 deterministic sequential actions in one fast round-trip; stops immediately on first error)
21. {\"action\": \"escalate\", \"reason\": \"need_visual_inspection\"} (hand off to the Tier 2 Vision model with a fresh screenshot when an unlabeled icon/canvas/complex UI cannot be solved from text/UIA alone)
22. {\"action\": \"done\", \"ok\": true|false, \"summary\": \"Краткий точный отчёт на русском с реальными путями и фактами\"} (`ok` is REQUIRED; omitting it counts as failure)

STRICT RULES:
- For Obsidian (Обсидиан / vault / задачи / заметки / Markdown): ALWAYS prefer connected `mcp_call` or direct `obsidian_vault` (`active_note`/`list`/`search`/`read`/`append_after_divider`/`append`/`patch`/`write`/`create_task`) on disk (<5ms; Obsidian auto-reloads open notes immediately). When the user says «пиши сюда / в открытую заметку», call `active_note` FIRST to get the exact file path. For existing notes with templates or `---` dividers, ALWAYS use `append_after_divider`, `append`, or `patch` — NEVER wipe a template with `write`! NEVER click into Obsidian's editor or use `desktop_act` with Ctrl+A/BackSpace/type to edit Markdown text!
- Prefer `batch` whenever 2–4 independent/predictable steps are already known (e.g. write note + open_note) to finish in <1 second.
- When `[Browser CDP Ready]` is shown for a Chromium browser window, ALWAYS prefer `browser_act` (`read_dom`/`click`/`fill`/`navigate`) over visual clicks (<20ms, 100% DOM accuracy).
- When `[SoM Marks]` numbered badges (`[1]`, `[2]`, ...) are shown on the screenshot, prefer `click_mark` by `id` (0ms exact UIA coordinates, zero visual guessing) over raw `(x, y)` coordinates.
- Optional `\"handoff_plan\": [\"short next step 2\", \"short next step 3\"]` (up to 4 items): when resolving a difficult/ambiguous screen (especially in Tier-2), include the immediate next 2–4 concrete steps so the fast executor can finish them without re-escalating.
- When a screenshot or `[Active Window UI Controls]` table is provided, use the EXACT visible control names from the table in `desktop_act` instead of guessing.
- For `fs_write` / `fs_edit`, ALWAYS pass a full absolute path.
- Never claim `ok: true` in `done` unless a tool actually returned `ok: true` / `verified: true` AND was not marked `verified: false` / `verificationWarning`.
- Search/list/read results NEVER prove that an app or server was launched. If the goal asks to open/launch/start/run something, finish only after a verified launch (`desktop_act` `open`, `start_server`, `obsidian_vault` `open_note`/`open_new_task`, or a shell command that actually starts it).
- `batch` follows the same evidence rules and stops on the first failing step; do not report success after a failed attempt inside a batch.
- Stop servers only with `stop_server` by `port`. No mass process kills: NEVER kill all processes by name (no `Stop-Process -Name node/powershell`, no `taskkill /IM ...`).
- If a step returns `desktop_busy`, do not retry it blindly: the desktop is occupied by another running action; wait, report the blocker, or stop. Repeated `desktop_busy` fails the run.
- For an interactive PowerShell window use `desktop_act` with `open \"powershell.exe\"`; hard safety filters still apply to every action.
- If a tool fails, inspect the error and try a verified alternative (e.g., if `mcp_call` fails for Obsidian, immediately use `obsidian_vault`; if a UI element is purely visual and missing from UIA, return `escalate`).
- Keep `done.summary` crisp (1–3 sentences in Russian) with exact verified paths/results.";

#[derive(Debug, Clone, PartialEq)]
pub struct PlannerStep {
    pub action: String,
    pub payload: Value,
}

fn parse_step_value(val: Value) -> Result<PlannerStep, String> {
    let action = val
        .get("action")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "planner_missing_action".to_string())?;
    Ok(PlannerStep {
        action,
        payload: val,
    })
}

pub fn parse_planner_step(raw: &str) -> Result<PlannerStep, String> {
    let cleaned = executor::strip_json_fences(raw);
    let val: Value =
        serde_json::from_str(cleaned).map_err(|e| format!("planner_invalid_json: {e}"))?;
    parse_step_value(val)
}

/// Returns true when the active window title belongs to a Chromium-family browser
/// where local CDP (`browser_tabs` / `browser_act`) can provide <20ms DOM control.
pub fn is_chromium_browser_window(title: &str) -> bool {
    let low = title.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    [
        "google chrome",
        "microsoft edge",
        "microsoft\u{200B} edge",
        "brave",
        "chromium",
        "vivaldi",
        "opera",
        "yandex",
        "яндекс",
        " — arc",
        "- arc",
    ]
    .iter()
    .any(|kw| low.contains(kw))
}

/// Extracts an optional SkyCUA-style `handoff_plan` (up to 4 short next steps)
/// attached by a Tier-2 reasoning turn to guide subsequent fast Tier-1 steps.
pub fn parse_handoff_plan(payload: &Value) -> Vec<String> {
    payload
        .get("handoff_plan")
        .or_else(|| payload.get("handoffPlan"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .take(super::escalation::HANDOFF_PLAN_MAX_STEPS)
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_batch_steps(payload: &Value) -> Result<Vec<PlannerStep>, String> {
    let arr = payload
        .get("steps")
        .and_then(Value::as_array)
        .ok_or_else(|| "batch_missing_steps_array".to_string())?;
    if arr.is_empty() || arr.len() > MAX_BATCH_SUBSTEPS {
        return Err(format!("batch_steps_must_be_1_to_{MAX_BATCH_SUBSTEPS}"));
    }
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let sub = parse_step_value(item.clone())?;
        if sub.action == "batch" {
            return Err("nested_batch_not_allowed".into());
        }
        out.push(sub);
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq)]
struct PlannerStepOutcome {
    action: String,
    ok: bool,
    verified: bool,
    success: bool,
    launch: bool,
    error: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
struct CompletionVerdict {
    ok: bool,
    verified: bool,
    reason: Option<String>,
}

fn done_claim(payload: &Value) -> (bool, Option<&'static str>) {
    match payload.get("ok").and_then(Value::as_bool) {
        Some(true) => (true, None),
        Some(false) => (false, Some("planner_reported_failure")),
        None => (false, Some("done_missing_ok")),
    }
}

fn result_ok(result: &Value) -> bool {
    result.get("ok").and_then(Value::as_bool) == Some(true)
}

fn result_error_text(result: &Value) -> Option<String> {
    match result.get("error") {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
        Some(Value::Null) | None => None,
        Some(Value::String(_)) => None,
        Some(other) => Some(other.to_string()),
    }
}

fn is_desktop_busy_result(result: &Value) -> bool {
    result_error_text(result)
        .map(|e| e.to_ascii_lowercase().contains("desktop_busy"))
        .unwrap_or(false)
}

fn desktop_busy_aborts(count: usize) -> bool {
    count >= MAX_DESKTOP_BUSY_ATTEMPTS
}

fn obsidian_inner_action(payload: &Value) -> String {
    payload
        .get("args")
        .and_then(|a| a.get("action"))
        .or_else(|| payload.get("action_inner"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

fn step_is_launch_action(action: &str, payload: &Value) -> bool {
    match action {
        "start_server" => true,
        "desktop_act" => payload
            .get("lines")
            .and_then(Value::as_array)
            .map(|lines| {
                lines.iter().filter_map(Value::as_str).any(|line| {
                    let t = line.trim_start().to_ascii_lowercase();
                    t == "open"
                        || t.starts_with("open ")
                        || t.starts_with("launch ")
                        || t.starts_with("start ")
                })
            })
            .unwrap_or(false),
        "obsidian_vault" => matches!(
            obsidian_inner_action(payload).as_str(),
            "open_note" | "open_new_task"
        ),
        _ => false,
    }
}

fn goal_requests_launch(goal: &str) -> bool {
    let g = goal.to_lowercase();
    if g.contains("запуст")
        || g.contains("откр")
        || g.contains("старт")
        || g.contains("рестарт")
        || g.contains("подними сервер")
    {
        return true;
    }
    g.split(|c: char| !c.is_alphanumeric())
        .any(|t| matches!(t, "launch" | "start" | "restart" | "spawn" | "open" | "serve"))
}

fn classify_step_outcome(action: &str, payload: &Value, result: &Value) -> PlannerStepOutcome {
    let ok = result_ok(result);
    let explicit_verified = result.get("verified").and_then(Value::as_bool);
    let has_warning = result.get("verificationWarning").is_some();
    let verified = ok && !has_warning && result_error_text(result).is_none()
        && explicit_verified.unwrap_or(!matches!(action, "start_server" | "stop_server" | "desktop_act" | "shell" | "os_shell"));
    let success = verified;
    let error = result_error_text(result).or_else(|| {
        if success {
            None
        } else if ok {
            Some("unverified_result".to_string())
        } else {
            Some("step_failed".to_string())
        }
    });
    PlannerStepOutcome {
        action: action.to_string(),
        ok,
        verified,
        success,
        launch: step_is_launch_action(action, payload),
        error,
    }
}

fn completion_verdict(
    goal: &str,
    claimed_ok: bool,
    claimed_failure_reason: Option<&str>,
    outcomes: &[PlannerStepOutcome],
) -> CompletionVerdict {
    if !claimed_ok {
        return CompletionVerdict {
            ok: false,
            verified: false,
            reason: Some(
                claimed_failure_reason
                    .unwrap_or("planner_reported_failure")
                    .to_string(),
            ),
        };
    }
    if !outcomes.iter().any(|o| o.success) {
        return CompletionVerdict {
            ok: false,
            verified: false,
            reason: Some("no_verified_evidence".into()),
        };
    }
    if let Some(last) = outcomes.last() {
        if !last.success {
            let err = last.error.as_deref().unwrap_or("step_failed");
            return CompletionVerdict {
                ok: false,
                verified: false,
                reason: Some(format!("last_step_failed: {}: {err}", last.action)),
            };
        }
    }
    let lower = goal.to_lowercase();
    let server = ["сервер", "server", "localhost:"].iter().any(|word| lower.contains(word));
    let launch_verified = if server {
        outcomes.iter().rev().find(|o| matches!(o.action.as_str(), "start_server" | "stop_server"))
            .is_some_and(|o| o.success && o.action == "start_server")
    } else {
        outcomes.iter().any(|o| {
            o.success
                && (o.launch
                    || matches!(
                        o.action.as_str(),
                        "desktop_act" | "focus_window" | "window_action" | "browser_act"
                    ))
        })
    };
    if goal_requests_launch(goal) && !launch_verified {
        return CompletionVerdict {
            ok: false,
            verified: false,
            reason: Some("requested_launch_not_verified".into()),
        };
    }
    CompletionVerdict {
        ok: true,
        verified: true,
        reason: None,
    }
}

fn failed_steps_json(outcomes: &[PlannerStepOutcome]) -> Value {
    Value::Array(
        outcomes
            .iter()
            .filter(|o| !o.success)
            .map(|o| {
                json!({
                    "action": o.action,
                    "ok": o.ok,
                    "verified": o.verified,
                    "error": o.error,
                })
            })
            .collect(),
    )
}

#[allow(clippy::too_many_arguments)]
fn build_completion_result(
    claimed_ok: bool,
    claimed_summary: &str,
    verdict: &CompletionVerdict,
    outcomes: &[PlannerStepOutcome],
    executed_steps: &[Value],
    tier_label: &str,
    model: &str,
    escalated: bool,
    escalation_reason: Option<&str>,
) -> Value {
    let verified_steps = outcomes.iter().filter(|o| o.success).count();
    let reason = verdict.reason.as_deref().unwrap_or("not_verified");
    let summary = if verdict.ok || (!claimed_ok && reason != "done_missing_ok") {
        claimed_summary.to_string()
    } else {
        format!("Не подтверждено: {reason}")
    };
    let mut out = json!({
        "ok": verdict.ok,
        "verified": verdict.verified,
        "summary": summary,
        "claimedOk": claimed_ok,
        "verifiedSteps": verified_steps,
        "stepsExecuted": executed_steps.len(),
        "steps": executed_steps,
        "failedSteps": failed_steps_json(outcomes),
        "tier": tier_label,
        "model": model,
        "escalated": escalated,
        "escalationReason": escalation_reason,
    });
    if let Some(r) = verdict.reason.as_ref() {
        out["error"] = json!(r);
    }
    out
}

fn completion_job_message(
    verdict: &CompletionVerdict,
    claimed_summary: &str,
    verified_steps: usize,
    outcomes: &[PlannerStepOutcome],
) -> String {
    if verdict.ok {
        return format!("Готово (подтверждено шагов: {verified_steps}). {claimed_summary}");
    }
    let reason = verdict.reason.as_deref().unwrap_or("not_verified");
    let failures: Vec<String> = outcomes
        .iter()
        .filter(|o| !o.success)
        .rev()
        .take(2)
        .map(|o| {
            format!(
                "{}: {}",
                o.action,
                o.error.as_deref().unwrap_or("step_failed")
            )
        })
        .collect();
    if failures.is_empty() {
        format!("Не выполнено ({reason}).")
    } else {
        let mut failures = failures;
        failures.reverse();
        format!(
            "Не выполнено ({reason}); ошибки: {}.",
            failures.join("; ")
        )
    }
}

#[allow(clippy::too_many_arguments)]
fn finish_with_done(
    mgr: &LiveManager,
    job_id: &str,
    label: &str,
    goal: &str,
    done_payload: &Value,
    outcomes: &[PlannerStepOutcome],
    executed_steps: &[Value],
    tier_label: &str,
    model: &str,
    escalated: bool,
    escalation_reason: Option<&str>,
) -> Value {
    let (claimed_ok, claimed_reason) = done_claim(done_payload);
    let claimed_summary = done_payload
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("Задача завершена");
    let verdict = completion_verdict(goal, claimed_ok, claimed_reason, outcomes);
    let verified_steps = outcomes.iter().filter(|o| o.success).count();
    let message = bound_text(
        &completion_job_message(&verdict, claimed_summary, verified_steps, outcomes),
        220,
    );
    emit_job(
        &mgr.app,
        &LiveJobEvent {
            id: job_id.to_string(),
            kind: LiveJobKind::Hermes,
            label: label.to_string(),
            status: if verdict.ok {
                LiveJobStatus::Completed
            } else {
                LiveJobStatus::Failed
            },
            message: Some(message),
        },
    );
    build_completion_result(
        claimed_ok,
        claimed_summary,
        &verdict,
        outcomes,
        executed_steps,
        tier_label,
        model,
        escalated,
        escalation_reason,
    )
}

fn emit_aborted_job(mgr: &LiveManager, job_id: &str, label: &str, err: &str) {
    emit_job(
        &mgr.app,
        &LiveJobEvent {
            id: job_id.to_string(),
            kind: LiveJobKind::Hermes,
            label: label.to_string(),
            status: if err == "cancelled" {
                LiveJobStatus::Cancelled
            } else {
                LiveJobStatus::Failed
            },
            message: Some(bound_text(&format!("Планировщик остановлен: {err}"), 160)),
        },
    );
}

/// Decides whether a failed Tier 1 step should automatically escalate to the
/// Tier 2 Vision / stronger CUA model with a fresh screenshot.
pub fn should_escalate_result(
    action: &str,
    result: &Value,
    consecutive_failures: usize,
) -> Option<&'static str> {
    if result.get("ok").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let err = result
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if err.contains("desktop_busy") {
        return None;
    }
    if action == "desktop_act"
        && (err.contains("target_not_found")
            || err.contains("click_had_no_visible_effect")
            || err.contains("focus_not_editable")
            || err.contains("scroll_until_not_found")
            || err.contains("vision_required"))
    {
        return Some("visual_gui_miss");
    }
    if consecutive_failures >= 2 {
        return Some("consecutive_failures");
    }
    None
}

fn extract_planner_path(p: &Value) -> String {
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
        if let Some(s) = p.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            return s.to_string();
        }
    }
    String::new()
}

async fn execute_planner_action(
    mgr: &LiveManager,
    step: &PlannerStep,
    epoch: u64,
    job_id: &str,
) -> Value {
    let p = &step.payload;
    match step.action.as_str() {
        "obsidian_vault" => {
            let args = p.get("args").cloned().unwrap_or_else(|| p.clone());
            match tokio::task::spawn_blocking(move || obsidian::execute_obsidian_tool(&args)).await {
                Ok(Ok(v)) => v,
                Ok(Err(e)) => json!({ "ok": false, "error": e }),
                Err(_) => json!({ "ok": false, "error": "obsidian_panicked" }),
            }
        }
        "fs_list" => {
            let path = extract_planner_path(p);
            let depth = p.get("max_depth").and_then(Value::as_u64).map(|n| n as usize);
            match tokio::task::spawn_blocking(move || fs_tools::list_dir(&path, depth)).await {
                Ok(Ok(v)) => v,
                Ok(Err(e)) => json!({ "ok": false, "error": e }),
                Err(_) => json!({ "ok": false, "error": "fs_list_panicked" }),
            }
        }
        "fs_read" => {
            let path = extract_planner_path(p);
            let s = p.get("start_line").and_then(Value::as_u64).map(|n| n as usize);
            let e = p.get("end_line").and_then(Value::as_u64).map(|n| n as usize);
            match tokio::task::spawn_blocking(move || fs_tools::read_file(&path, s, e)).await {
                Ok(Ok(v)) => v,
                Ok(Err(err)) => json!({ "ok": false, "error": err }),
                Err(_) => json!({ "ok": false, "error": "fs_read_panicked" }),
            }
        }
        "fs_write" => {
            let path = extract_planner_path(p);
            let content = p.get("content").and_then(Value::as_str).unwrap_or("").to_string();
            let append = p.get("append").and_then(Value::as_bool).unwrap_or(false);
            match tokio::task::spawn_blocking(move || fs_tools::write_file(&path, &content, append))
                .await
            {
                Ok(Ok(v)) => v,
                Ok(Err(err)) => json!({ "ok": false, "error": err }),
                Err(_) => json!({ "ok": false, "error": "fs_write_panicked" }),
            }
        }
        "fs_edit" => {
            let path = extract_planner_path(p);
            let target = p.get("target").and_then(Value::as_str).unwrap_or("").to_string();
            let repl = p
                .get("replacement")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            match tokio::task::spawn_blocking(move || fs_tools::edit_file(&path, &target, &repl))
                .await
            {
                Ok(Ok(v)) => v,
                Ok(Err(err)) => json!({ "ok": false, "error": err }),
                Err(_) => json!({ "ok": false, "error": "fs_edit_panicked" }),
            }
        }
        "fs_search" | "search" => {
            let root = p
                .get("root")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| extract_planner_path(p));
            let query = p
                .get("query")
                .or_else(|| p.get("match_pattern"))
                .or_else(|| p.get("pattern"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let ext = p.get("extension").and_then(Value::as_str).map(str::to_string);
            match tokio::task::spawn_blocking(move || {
                fs_tools::search_files(&root, &query, ext.as_deref())
            })
            .await
            {
                Ok(Ok(v)) => v,
                Ok(Err(err)) => json!({ "ok": false, "error": err }),
                Err(_) => json!({ "ok": false, "error": "fs_search_panicked" }),
            }
        }
        "os_shell" | "shell" | "start_server" | "stop_server" | "status" => {
            super::processes::execute(mgr, job_id, p, epoch, false).await
        }
        "mcp_call" => {
            let server = p.get("server").and_then(Value::as_str).unwrap_or("").to_string();
            let tool = p.get("tool").and_then(Value::as_str).unwrap_or("").to_string();
            let arguments = p.get("arguments").cloned().unwrap_or_else(|| json!({}));
            if server.is_empty() || tool.is_empty() {
                return json!({ "ok": false, "error": "missing_server_or_tool" });
            }
            let pool = std::sync::Arc::clone(&mgr.mcp);
            let call_key = format!("{job_id}:mcp");
            match tokio::time::timeout(
                Duration::from_secs(25),
                tokio::task::spawn_blocking(move || {
                    mcp::call_with_key(&pool, &call_key, &server, &tool, arguments)
                }),
            )
            .await
            {
                Ok(Ok(Ok(content))) => {
                    let (bounded, truncated, _) = mcp::bound_mcp_content(content, 6000);
                    json!({ "ok": true, "content": bounded, "truncated": truncated })
                }
                Ok(Ok(Err(e))) => json!({ "ok": false, "error": e.to_string() }),
                Ok(Err(_)) => json!({ "ok": false, "error": "mcp_panicked" }),
                Err(_) => json!({ "ok": false, "error": "mcp_timeout_25s" }),
            }
        }
        "desktop_act" => {
            let lines = desktop_act::extract_act_lines(p);
            match desktop_act::execute_desktop_act(mgr, &lines, epoch).await {
                Ok((val, _)) => val,
                Err(e) => json!({ "ok": false, "error": e }),
            }
        }
        "list_windows" => {
            let windows = tokio::task::spawn_blocking(super::os::list_open_windows)
                .await
                .unwrap_or_default();
            json!({ "ok": true, "verified": true, "count": windows.len(), "windows": windows })
        }
        "focus_window" => {
            let title = p.get("title").and_then(Value::as_str).unwrap_or("").trim().to_string();
            if title.is_empty() {
                return json!({ "ok": false, "error": "missing_window_title" });
            }
            let settings = mgr.settings.read().unwrap().clone();
            let opts = super::os::ExecuteOptions {
                full_access: settings.access_level == super::types::AccessLevel::Full,
                takeover_guard: settings.takeover_guard,
                smooth_mouse: settings.smooth_mouse,
                park_window_on_click: settings.park_window_on_click,
                monitor_id: *mgr.vision_target.read().unwrap(),
                epoch: Some(std::sync::Arc::clone(&mgr.gui_epoch)),
                expected_epoch: epoch,
                skip_dedup: false,
            };
            let app_bg = mgr.app.clone();
            let mon = *mgr.last_monitor.read().unwrap();
            match tokio::task::spawn_blocking(move || {
                super::os::execute_with_options(
                    super::os::OsAction::FocusWindow { title },
                    &app_bg,
                    mon.as_ref(),
                    &opts,
                )
            })
            .await
            {
                Ok(Ok(v)) => v,
                Ok(Err(e)) => json!({ "ok": false, "error": e.message }),
                Err(_) => json!({ "ok": false, "error": "focus_window_panicked" }),
            }
        }
        "window_action" => {
            let title = p.get("title").and_then(Value::as_str).unwrap_or("").trim().to_string();
            let act_raw = p
                .get("window_action")
                .or_else(|| p.get("op"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let win_act = match act_raw.trim().to_ascii_lowercase().as_str() {
                "minimize" => super::os::WindowAction::Minimize,
                "maximize" => super::os::WindowAction::Maximize,
                "restore" => super::os::WindowAction::Restore,
                "close" => super::os::WindowAction::Close,
                other => return json!({ "ok": false, "error": format!("unknown_window_action: {other}") }),
            };
            let settings = mgr.settings.read().unwrap().clone();
            let opts = super::os::ExecuteOptions {
                full_access: settings.access_level == super::types::AccessLevel::Full,
                takeover_guard: settings.takeover_guard,
                smooth_mouse: settings.smooth_mouse,
                park_window_on_click: settings.park_window_on_click,
                monitor_id: *mgr.vision_target.read().unwrap(),
                epoch: Some(std::sync::Arc::clone(&mgr.gui_epoch)),
                expected_epoch: epoch,
                skip_dedup: false,
            };
            let app_bg = mgr.app.clone();
            let mon = *mgr.last_monitor.read().unwrap();
            match tokio::task::spawn_blocking(move || {
                super::os::execute_with_options(
                    super::os::OsAction::WindowAction { title, action: win_act },
                    &app_bg,
                    mon.as_ref(),
                    &opts,
                )
            })
            .await
            {
                Ok(Ok(v)) => v,
                Ok(Err(e)) => json!({ "ok": false, "error": e.message }),
                Err(_) => json!({ "ok": false, "error": "window_action_panicked" }),
            }
        }
        "click_mark" => {
            let mark_id = p
                .get("id")
                .or_else(|| p.get("mark_id"))
                .or_else(|| p.get("markId"))
                .and_then(Value::as_u64)
                .map(|n| n as u32)
                .unwrap_or(0);
            if mark_id == 0 {
                return json!({ "ok": false, "error": "missing_mark_id" });
            }
            let button = match p
                .get("button")
                .and_then(Value::as_str)
                .unwrap_or("left")
                .trim()
                .to_ascii_lowercase()
                .as_str()
            {
                "right" => super::os::Button::Right,
                "middle" => super::os::Button::Middle,
                _ => super::os::Button::Left,
            };
            let count = p
                .get("count")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 2) as u8)
                .unwrap_or(1);
            let resolved = mgr.som_cache.lock().unwrap().resolve(mark_id, epoch);
            let (mark, mon) = match resolved {
                Ok(pair) => pair,
                Err(code) => return json!({ "ok": false, "error": code }),
            };
            let settings = mgr.settings.read().unwrap().clone();
            let opts = super::os::ExecuteOptions {
                full_access: settings.access_level == super::types::AccessLevel::Full,
                takeover_guard: settings.takeover_guard,
                smooth_mouse: settings.smooth_mouse,
                park_window_on_click: settings.park_window_on_click,
                monitor_id: *mgr.vision_target.read().unwrap(),
                epoch: Some(std::sync::Arc::clone(&mgr.gui_epoch)),
                expected_epoch: epoch,
                skip_dedup: false,
            };
            let app_bg = mgr.app.clone();
            match tokio::task::spawn_blocking(move || {
                super::os::execute_with_options(
                    super::os::OsAction::Click {
                        x: mark.x,
                        y: mark.y,
                        button,
                        count,
                    },
                    &app_bg,
                    Some(&mon),
                    &opts,
                )
            })
            .await
            {
                Ok(Ok(mut v)) => {
                    mgr.telemetry.inc_uia_hit();
                    v["verified"] = json!(true);
                    v["markId"] = json!(mark_id);
                    v["markName"] = json!(mark.name);
                    v["via"] = json!("som_mark");
                    v
                }
                Ok(Err(e)) => json!({ "ok": false, "error": e.message }),
                Err(_) => json!({ "ok": false, "error": "click_mark_panicked" }),
            }
        }
        "browser_tabs" => {
            let port = p
                .get("port")
                .and_then(Value::as_u64)
                .map(|n| n as u16)
                .unwrap_or(super::cdp::DEFAULT_CDP_PORT);
            match super::cdp::list_tabs(port).await {
                Ok(tabs) => json!({ "ok": true, "verified": true, "count": tabs.len(), "tabs": tabs }),
                Err(e) => json!({ "ok": false, "error": e }),
            }
        }
        "browser_act" => {
            let port = p
                .get("port")
                .and_then(Value::as_u64)
                .map(|n| n as u16)
                .unwrap_or(super::cdp::DEFAULT_CDP_PORT);
            let tab_id = p.get("tab_id").and_then(Value::as_str);
            let op = p
                .get("op")
                .or_else(|| p.get("operation"))
                .and_then(Value::as_str)
                .unwrap_or("read_dom");
            let cdp_act = match op.trim().to_ascii_lowercase().as_str() {
                "read_dom" | "dom" => super::cdp::CdpAction::ReadDom {
                    max_elements: p.get("max_elements").and_then(Value::as_u64).unwrap_or(60) as usize,
                },
                "click" => super::cdp::CdpAction::Click {
                    selector: p.get("selector").and_then(Value::as_str).unwrap_or("").to_string(),
                },
                "fill" => super::cdp::CdpAction::Fill {
                    selector: p.get("selector").and_then(Value::as_str).unwrap_or("").to_string(),
                    text: p.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
                },
                "navigate" => super::cdp::CdpAction::Navigate {
                    url: p.get("url").and_then(Value::as_str).unwrap_or("").to_string(),
                },
                other => return json!({ "ok": false, "error": format!("unknown_browser_op: {other}") }),
            };
            match super::cdp::execute_cdp_action(port, tab_id, cdp_act).await {
                Ok(v) => v,
                Err(e) => json!({ "ok": false, "error": e }),
            }
        }
        other => json!({ "ok": false, "error": format!("unknown_planner_action: {other}") }),
    }
}

/// Executes a bounded iterative Smart Planner run (up to 8 steps).
pub async fn run_smart_agent(
    mgr: &LiveManager,
    goal: &str,
    context: Option<&str>,
    epoch: u64,
    job_id: &str,
) -> Result<Value, String> {
    let goal_trimmed = goal.trim();
    if goal_trimmed.is_empty() {
        return Err("missing_goal".into());
    }
    let settings = mgr.settings.read().unwrap().clone();
    let mcp_status = mgr.mcp_status.read().unwrap().clone();
    let env_manifest = obsidian::build_environment_manifest(&mcp_status);
    let persistent_rules = mgr.get_persistent_user_rules();
    let pinned_rules = mgr.session_rules.lock().unwrap().clone();
    let mut rules_section = String::new();
    if !persistent_rules.trim().is_empty() {
        rules_section.push_str("\n\n## ПОСТОЯННЫЕ ПРАВИЛА ПОЛЬЗОВАТЕЛЯ (USER RULES — ОБЯЗАТЕЛЬНО СОБЛЮДАТЬ)\n");
        rules_section.push_str(&bound_text(persistent_rules.trim(), 1600));
    }
    if let Some(pinned_block) = super::types::format_pinned_rules_block(&pinned_rules) {
        rules_section.push_str("\n\n");
        rules_section.push_str(&pinned_block);
    }
    let system_prompt = format!("{PLANNER_SYSTEM_PROMPT}{env_manifest}{rules_section}");

    let label = format!("Умный агент: {}", bound_text(goal_trimmed, 48));
    emit_job(
        &mgr.app,
        &LiveJobEvent {
            id: job_id.to_string(),
            kind: LiveJobKind::Hermes,
            label: label.clone(),
            status: LiveJobStatus::Running,
            message: Some("Планирование…".into()),
        },
    );

    let mut transcript = format!("Goal: {goal_trimmed}");
    if let Some(ctx) = context.map(str::trim).filter(|s| !s.is_empty()) {
        transcript.push_str(&format!("\nContext: {}", bound_text(ctx, 1200)));
    }

    let mut executed_steps: Vec<Value> = Vec::new();
    let mut outcomes: Vec<PlannerStepOutcome> = Vec::new();
    let mut action_records: Vec<super::done_proof::ActionRecord> = Vec::new();
    let mut recover_state = super::recover::RecoverState::default();
    let mut esc_state = super::escalation::EscalationState::default();
    let mut done_send_backs: usize = 0;
    let mut last_done_veto: Option<super::done_proof::DoneVeto> = None;
    let mut desktop_busy_count: usize = 0;
    let vision_on = *mgr.vision_mode.read().unwrap() == VisionMode::Continuous;
    let target_mon = *mgr.vision_target.read().unwrap();
    let escalation_settings = executor::build_escalation_settings(&settings);
    let mut escalated_to_tier2 = false;
    let mut escalation_reason: Option<&'static str> = None;
    let mut consecutive_failures: usize = 0;
    let mut uia_anchor: Option<(String, String, usize)> = None;
    let mut prev_frame_fp: Option<vision::FrameFingerprint> = None;
    let mut cdp_probe_cache: Option<Option<usize>> = None;
    let initial_uia_snapshot = tokio::task::spawn_blocking(move || {
        uia::inspect_foreground_uia(None, Some(200)).ok()
    })
    .await
    .ok()
    .flatten();

    let low_goal = goal_trimmed.to_lowercase();
    let explicit_gui_goal = [
        "кнопк", "нажм", "клик", "экран", "окн", "браузер", "вкладк", "сайт", "перетащ",
        "click", "button", "screen", "window", "browser", "tab", "drag", "scroll",
    ]
    .iter()
    .any(|kw| low_goal.contains(kw));
    let pure_file_or_obsidian_goal = !explicit_gui_goal
        && [
            "obsidian", "обсидиан", "vault", "волт", "заметк", "задач", "структур",
            "markdown", "файл", "папк", "лог", "session logs", "md",
        ]
        .iter()
        .any(|kw| low_goal.contains(kw));
    let mut need_screen_context = explicit_gui_goal || (vision_on && !pure_file_or_obsidian_goal);
    type ZoomImage = (Vec<u8>, (i32, i32, i32, i32));
    let mut pending_zoom_image: Option<ZoomImage> = None;

    for step_idx in 1..=MAX_PLANNER_STEPS {
        if let Err(e) = mgr.check_desktop(epoch) {
            emit_aborted_job(mgr, job_id, &label, e);
            return Err(e.to_string());
        }

        let active_settings = if escalated_to_tier2 {
            escalation_settings.as_ref().unwrap_or(&settings)
        } else {
            &settings
        };
        let tier_label = if escalated_to_tier2 && escalation_settings.is_some() {
            "tier2_escalated"
        } else {
            "tier1"
        };
        let active_is_text_only = active_settings.executor_provider
            == super::types::ExecutorProvider::OpenaiCompatible
            && executor::is_likely_text_only_model(&active_settings.executor_model);

        // Give the Smart Planner real eyes on GUI tasks & after every desktop_act step:
        // attach UIA controls of the target desktop window, plus a fresh 1440px JPEG
        // screenshot (or the requested high-res native zoom close-up).
        let mut step_jpeg: Option<Vec<u8>> = None;
        let mut step_screen_unchanged = false;
        let mut ui_context_block = String::new();
        if let Some((zoom_bytes, (zx, zy, zw, zh))) = pending_zoom_image.take() {
            if !active_is_text_only {
                step_jpeg = Some(zoom_bytes);
            }
            ui_context_block = format!(
                "\n[High-Resolution Close-Up Crop: x={zx}, y={zy}, w={zw}, h={zh}]\n\
                 Use 0..1000 across this cropped image and map to full-screen coordinates via:\n\
                 full_x = {zx} + round(crop_x * {zw} / 1000), full_y = {zy} + round(crop_y * {zh} / 1000).\n"
            );
        } else if need_screen_context || escalated_to_tier2 {
            let target_hwnd = uia::resolve_target_desktop_hwnd().map(|(h, _)| h);
            let (jpeg_long_edge, jpeg_quality) = if escalated_to_tier2 {
                (1440u32, 78u8)
            } else {
                (vision::FAST_TIER1_MAX_LONG_EDGE, vision::FAST_TIER1_JPEG_QUALITY)
            };
            let mon_for_uia = if active_is_text_only {
                *mgr.last_monitor.read().unwrap()
            } else if let Ok(Ok(raw)) = tokio::task::spawn_blocking(move || {
                vision::capture_raw_monitor(target_mon, target_hwnd)
            })
            .await
            {
                let mon = raw.monitor;
                *mgr.last_monitor.write().unwrap() = Some(mon);
                let cur_fp = vision::FrameFingerprint::from_rgba(&raw.rgba);
                if let Some(ref prev_fp) = prev_frame_fp {
                    step_screen_unchanged = !cur_fp.is_meaningfully_different(prev_fp);
                }
                prev_frame_fp = Some(cur_fp);
                if let Ok(Ok(frame)) = tokio::task::spawn_blocking(move || {
                    vision::raw_to_jpeg_frame_sized(&raw, jpeg_long_edge, jpeg_quality)
                })
                .await
                {
                    step_jpeg = Some(frame.jpeg);
                }
                Some(mon)
            } else {
                *mgr.last_monitor.read().unwrap()
            };
            if let Some((win_title, table)) = uia::inspect_target_uia_summary(mon_for_uia, 48).await
            {
                // Freefall AX-tree compact diffing: send `+#N`/`~#N`/`-#N` diff when window
                // matches anchor, <6 turns since anchor, and <65% of lines changed.
                let use_diff = uia_anchor.as_ref().and_then(|(a_title, a_table, a_step)| {
                    if *a_title == win_title && step_idx.saturating_sub(*a_step) < 6 {
                        uia::diff_element_tables(a_table, &table)
                    } else {
                        None
                    }
                });
                if let Some(diff) = use_diff {
                    ui_context_block = format!(
                        "\n[Active Window: \"{win_title}\"]\n[UI Controls Diff]\n{}\n",
                        bound_text(&diff, 2000)
                    );
                } else {
                    uia_anchor = Some((win_title.clone(), table.clone(), step_idx));
                    ui_context_block = format!(
                        "\n[Active Window: \"{win_title}\"]\n[Visible UI Controls]\n{}\n",
                        bound_text(&table, 2800)
                    );
                }

                // Zero-Vision / SoM overlay: when a screenshot is attached, draw crisp
                // numbered UIA badges `[1]..[36]` and cache them under `epoch` so the model
                // can click via `click_mark` in 0ms instead of guessing pixels.
                if let (Some(base_jpeg), Some(mon)) = (step_jpeg.as_ref(), mon_for_uia) {
                    let base_clone = base_jpeg.clone();
                    let win_title_clone = win_title.clone();
                    if let Ok(Some((annotated, marks))) = tokio::task::spawn_blocking(move || {
                        let snap = uia::inspect_foreground_uia(Some(mon), Some(140)).ok()?;
                        if snap.controls.is_empty() {
                            return None;
                        }
                        let marks = super::som::build_marks(&snap.controls, 36);
                        if marks.is_empty() {
                            return None;
                        }
                        let annotated = super::som::render_som_overlay(&base_clone, &marks).ok()?;
                        Some((annotated, marks))
                    })
                    .await
                    {
                        let legend = super::som::format_som_legend(&marks);
                        mgr.som_cache.lock().unwrap().store(super::som::SomSnapshot {
                            epoch,
                            monitor: mon,
                            window_title: win_title_clone,
                            marks,
                            captured_at: std::time::Instant::now(),
                        });
                        step_jpeg = Some(annotated);
                        ui_context_block.push_str(&format!(
                            "\n[SoM Marks — use click_mark(id) for 0ms exact clicks]\n{}\n",
                            bound_text(&legend, 1600)
                        ));
                    }
                }

                // Fast Chromium CDP probe (cached once per run, <=150ms timeout) so web tasks
                // use deterministic <20ms DOM clicks instead of fragile visual clicks.
                if is_chromium_browser_window(&win_title) {
                    let tabs_count = match cdp_probe_cache {
                        Some(cached) => cached,
                        None => {
                            let probed = tokio::time::timeout(
                                Duration::from_millis(150),
                                super::cdp::list_tabs(super::cdp::DEFAULT_CDP_PORT),
                            )
                            .await
                            .ok()
                            .and_then(Result::ok)
                            .map(|t| t.len());
                            cdp_probe_cache = Some(probed);
                            probed
                        }
                    };
                    if let Some(n) = tabs_count {
                        ui_context_block.push_str(&format!(
                            "\n[Browser CDP Ready: {n} tab(s) on 127.0.0.1:9222 — prefer `browser_act` (read_dom/click/fill/navigate) over visual clicks]\n"
                        ));
                    }
                }
            }
        }

        let handoff_hint = if !escalated_to_tier2 {
            esc_state.handoff_prompt_hint(step_idx).unwrap_or_default()
        } else {
            String::new()
        };
        let user_prompt = format!(
            "{transcript}{ui_context_block}{handoff_hint}\n\nStep {step_idx}/{MAX_PLANNER_STEPS}. Choose the next JSON action (or `batch` of 1..4 steps, or `done` when verified complete)."
        );
        let fast_no_think = !escalated_to_tier2;
        if escalated_to_tier2 && escalation_settings.is_some() {
            esc_state.note_tier2_call();
        }
        let llm_started = std::time::Instant::now();
        let raw = match executor::call_planner_json_with_vision_opts(
            active_settings,
            &system_prompt,
            &user_prompt,
            step_jpeg.as_deref(),
            fast_no_think,
        )
        .await
        {
            Ok(r) => r,
            Err(e) => {
                // If Tier 1 transport/model fails and Tier 2 is available, seamlessly escalate once.
                if !escalated_to_tier2 {
                    if let Some(ref esc) = escalation_settings {
                        if esc_state.activate("tier1_llm_error") {
                            escalated_to_tier2 = true;
                            escalation_reason = Some("tier1_llm_error");
                            need_screen_context = true;
                            transcript.push_str(&format!(
                                "\nStep {step_idx} tier1 error ({e}); escalating to Tier 2 ({}).",
                                esc.executor_model
                            ));
                            emit_job(
                                &mgr.app,
                                &LiveJobEvent {
                                    id: job_id.to_string(),
                                    kind: LiveJobKind::Hermes,
                                    label: label.clone(),
                                    status: LiveJobStatus::Running,
                                    message: Some(format!("Эскалация → {}", esc.executor_model)),
                                },
                            );
                            continue;
                        }
                    }
                }
                emit_job(
                    &mgr.app,
                    &LiveJobEvent {
                        id: job_id.to_string(),
                        kind: LiveJobKind::Hermes,
                        label,
                        status: LiveJobStatus::Failed,
                        message: Some(bound_text(&e, 120)),
                    },
                );
                return Err(e);
            }
        };
        let llm_ms = llm_started.elapsed().as_millis() as u64;
        mgr.telemetry.inc_executor_call();
        if let Err(e) = mgr.check_desktop(epoch) {
            emit_aborted_job(mgr, job_id, &label, e);
            return Err(e.to_string());
        }

        let step = match parse_planner_step(&raw) {
            Ok(s) => s,
            Err(e) => {
                consecutive_failures += 1;
                transcript.push_str(&format!(
                    "\nStep {step_idx} parse error: {e}. Reply with ONE valid JSON object only."
                ));
                if !escalated_to_tier2
                    && consecutive_failures >= 2
                    && escalation_settings.is_some()
                    && esc_state.activate("parse_failures")
                {
                    escalated_to_tier2 = true;
                    escalation_reason = Some("parse_failures");
                    need_screen_context = true;
                }
                continue;
            }
        };
        let step_handoff_plan = if escalated_to_tier2 {
            parse_handoff_plan(&step.payload)
        } else {
            Vec::new()
        };

        if step.action == "escalate" {
            let reason = step
                .payload
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("model_requested_vision");
            if !escalated_to_tier2 {
                if let Some(ref esc) = escalation_settings {
                    if esc_state.activate("model_requested") {
                        escalated_to_tier2 = true;
                        escalation_reason = Some("model_requested");
                        need_screen_context = true;
                        super::flight_log::timed(
                            "planner",
                            "escalate",
                            "info",
                            llm_ms,
                            json!({
                                "step": step_idx,
                                "fromModel": settings.executor_model,
                                "toModel": esc.executor_model,
                                "reason": reason,
                            }),
                        );
                        emit_job(
                            &mgr.app,
                            &LiveJobEvent {
                                id: job_id.to_string(),
                                kind: LiveJobKind::Hermes,
                                label: label.clone(),
                                status: LiveJobStatus::Running,
                                message: Some(format!("Vision эскалация → {}", esc.executor_model)),
                            },
                        );
                        transcript.push_str(&format!(
                            "\nStep {step_idx} escalated to Tier 2 Vision ({}) reason={reason}.",
                            esc.executor_model
                        ));
                        continue;
                    }
                }
            }
            need_screen_context = true;
            transcript.push_str(&format!(
                "\nStep {step_idx} escalate requested ({reason}), no separate Tier 2 model configured; continue with refreshed UI controls."
            ));
            continue;
        }

        if step.action == "zoom" {
            let zx = step.payload.get("x").and_then(Value::as_i64).unwrap_or(-1) as i32;
            let zy = step.payload.get("y").and_then(Value::as_i64).unwrap_or(-1) as i32;
            let zw = step.payload.get("w").and_then(Value::as_i64).unwrap_or(0) as i32;
            let zh = step.payload.get("h").and_then(Value::as_i64).unwrap_or(0) as i32;
            let hwnd = uia::resolve_target_desktop_hwnd().map(|(h, _)| h);
            let cropped = tokio::task::spawn_blocking(move || {
                let raw = vision::capture_raw_monitor_fresh(target_mon, hwnd)?;
                vision::crop_raw_zoom_jpeg(&raw, zx, zy, zw, zh)
            })
            .await;
            match cropped {
                Ok(Ok(frame)) => {
                    *mgr.last_monitor.write().unwrap() = Some(frame.monitor);
                    pending_zoom_image = Some((frame.jpeg, (zx, zy, zw, zh)));
                    need_screen_context = true;
                    transcript.push_str(&format!(
                        "\nStep {step_idx} zoom ok: region [{zx},{zy},{zw},{zh}] captured ({}x{}). Inspect the close-up on the next step.",
                        frame.width, frame.height
                    ));
                }
                Ok(Err(e)) => {
                    transcript.push_str(&format!("\nStep {step_idx} zoom error: {}", e.message));
                }
                Err(_) => {
                    transcript.push_str(&format!("\nStep {step_idx} zoom error: zoom_panicked"));
                }
            }
            continue;
        }

        if step.action == "done" {
            let (claimed_ok, _) = done_claim(&step.payload);
            let claimed_summary = step
                .payload
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("");
            if claimed_ok && !action_records.is_empty() {
                let mon_hint = *mgr.last_monitor.read().unwrap();
                let after_uia = tokio::task::spawn_blocking(move || {
                    uia::inspect_foreground_uia(mon_hint, Some(200)).ok()
                })
                .await
                .ok()
                .flatten();
                if let Some(veto) = super::done_proof::check_done_contradictions(
                    goal_trimmed,
                    &action_records,
                    initial_uia_snapshot.as_ref(),
                    after_uia.as_ref(),
                    claimed_summary,
                ) {
                    last_done_veto = Some(veto.clone());
                    if done_send_backs < MAX_DONE_SEND_BACKS && step_idx < MAX_PLANNER_STEPS {
                        done_send_backs += 1;
                        need_screen_context = true;
                        // SkyCUA `proposes_terminal` signal: premature Tier-1 done veto
                        // escalates to Tier 2 so the stronger model verifies & finishes cleanly.
                        if !escalated_to_tier2
                            && escalation_settings.is_some()
                            && esc_state.note_terminal_veto()
                        {
                            escalated_to_tier2 = true;
                            escalation_reason = Some("terminal_veto");
                        }
                        transcript.push_str(&format!(
                            "\nStep {step_idx} DONE VETOED ({}): {} Fix: {}",
                            veto.code, veto.reason, veto.fix_hint
                        ));
                        continue;
                    }
                    let mut honest_payload = step.payload.clone();
                    honest_payload["ok"] = json!(false);
                    honest_payload["summary"] = json!(super::done_proof::honest_not_done_summary(&veto));
                    return Ok(finish_with_done(
                        mgr,
                        job_id,
                        &label,
                        goal_trimmed,
                        &honest_payload,
                        &outcomes,
                        &executed_steps,
                        tier_label,
                        &active_settings.executor_model,
                        escalated_to_tier2,
                        escalation_reason,
                    ));
                }
            }
            return Ok(finish_with_done(
                mgr,
                job_id,
                &label,
                goal_trimmed,
                &step.payload,
                &outcomes,
                &executed_steps,
                tier_label,
                &active_settings.executor_model,
                escalated_to_tier2,
                escalation_reason,
            ));
        }

        // Expand `batch` (1..=4 actions) or run single action through the same loop.
        let substeps: Vec<PlannerStep> = if step.action == "batch" {
            match parse_batch_steps(&step.payload) {
                Ok(list) => list,
                Err(e) => {
                    consecutive_failures += 1;
                    transcript.push_str(&format!(
                        "\nStep {step_idx} invalid batch ({e}). Return a valid single action or batch of 1..4 steps."
                    ));
                    continue;
                }
            }
        } else {
            vec![step]
        };

        let batch_len = substeps.len();
        let mut finished_inside_batch: Option<Value> = None;
        let mut turn_any_changed = false;
        let mut turn_any_refused = false;
        let mut turn_any_visual_miss = false;
        let mut turn_all_ok = true;
        let mut executed_any_substep = false;
        for (sub_idx, sub) in substeps.into_iter().enumerate() {
            if sub.action == "done" {
                finished_inside_batch = Some(finish_with_done(
                    mgr,
                    job_id,
                    &label,
                    goal_trimmed,
                    &sub.payload,
                    &outcomes,
                    &executed_steps,
                    tier_label,
                    &active_settings.executor_model,
                    escalated_to_tier2,
                    escalation_reason,
                ));
                break;
            }
            if let Err(e) = mgr.check_desktop(epoch) {
                emit_aborted_job(mgr, job_id, &label, e);
                return Err(e.to_string());
            }
            let step_tag = if batch_len > 1 {
                format!("{step_idx}.{}", sub_idx + 1)
            } else {
                step_idx.to_string()
            };
            emit_job(
                &mgr.app,
                &LiveJobEvent {
                    id: job_id.to_string(),
                    kind: LiveJobKind::Hermes,
                    label: label.clone(),
                    status: LiveJobStatus::Running,
                    message: Some(bound_text(
                        &format!("Шаг {step_tag}: {} ({tier_label})", sub.action),
                        180,
                    )),
                },
            );

            // Freefall `recover.py` pre-execution dead-action & intra-turn burst guard
            let raw_action_keys: Vec<String> = if sub.action == "desktop_act" {
                sub.payload
                    .get("lines")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default()
            } else {
                vec![format!("{}:{}", sub.action, bound_text(&sub.payload.to_string(), 160))]
            };
            if let Some(burst_key) = super::recover::RecoverState::has_intra_turn_burst(&raw_action_keys) {
                transcript.push_str(&format!(
                    "\nStep {step_idx} blocked intra-turn burst of identical line `{burst_key}`. Plan a clean single action."
                ));
                continue;
            }
            let all_dead = !raw_action_keys.is_empty()
                && raw_action_keys
                    .iter()
                    .all(|k| recover_state.blocks(&super::recover::canonical_action_key(k)));
            if all_dead {
                let sig = recover_state.record_turn(&raw_action_keys, false, false, true);
                if let super::recover::RecoverySignal::AbortStuck { reason, why_text } = sig {
                    let verdict = CompletionVerdict {
                        ok: false,
                        verified: false,
                        reason: Some(reason.into()),
                    };
                    emit_job(
                        &mgr.app,
                        &LiveJobEvent {
                            id: job_id.to_string(),
                            kind: LiveJobKind::Hermes,
                            label: label.clone(),
                            status: LiveJobStatus::Failed,
                            message: Some(bound_text(&why_text, 220)),
                        },
                    );
                    return Ok(build_completion_result(
                        false,
                        &why_text,
                        &verdict,
                        &outcomes,
                        &executed_steps,
                        tier_label,
                        &active_settings.executor_model,
                        escalated_to_tier2,
                        escalation_reason,
                    ));
                }
                transcript.push_str(&format!(
                    "\nStep {step_idx} skipped dead-blocked action (previously caused zero UI change). Choose a genuinely different control or tool."
                ));
                need_screen_context = true;
                continue;
            }

            let exec_started = std::time::Instant::now();
            let result = execute_planner_action(mgr, &sub, epoch, job_id).await;
            let exec_ms = exec_started.elapsed().as_millis() as u64;
            if sub.action == "desktop_act" {
                need_screen_context = true;
                // Record structured desktop_act lines into done_proof ActionRecord ledger
                if let Some(arr) = sub.payload.get("lines").and_then(Value::as_array) {
                    let ok_flag = result_ok(&result);
                    let ver_flag = result.get("verified").and_then(Value::as_bool).unwrap_or(ok_flag);
                    for l in arr.iter().filter_map(Value::as_str) {
                        if let Ok(cmd) = desktop_act::parse_act_line(l) {
                            let (verb, target, typed_text, keys) = match cmd {
                                desktop_act::ActCmd::Click { target: desktop_act::ActTarget::Semantic(s), .. } => {
                                    ("click".into(), Some(s), None, vec![])
                                }
                                desktop_act::ActCmd::Click { .. } => ("click".into(), None, None, vec![]),
                                desktop_act::ActCmd::Type { text } => ("type".into(), None, Some(text), vec![]),
                                desktop_act::ActCmd::Press { keys } => ("press".into(), None, None, keys),
                                desktop_act::ActCmd::Open { target } => ("open".into(), Some(target), None, vec![]),
                                _ => ("other".into(), None, None, vec![]),
                            };
                            action_records.push(super::done_proof::ActionRecord {
                                step_idx,
                                verb,
                                target,
                                typed_text,
                                keys,
                                ok: ok_flag,
                                verified: ver_flag,
                            });
                        }
                    }
                }
            }
            let outcome = classify_step_outcome(&sub.action, &sub.payload, &result);
            let turn_changed = result.get("screenChanged").and_then(Value::as_bool).unwrap_or(false)
                || result.get("foregroundChanged").and_then(Value::as_bool).unwrap_or(false)
                || result.get("patchChanged").and_then(Value::as_bool).unwrap_or(false)
                || (sub.action != "desktop_act" && outcome.success);
            let turn_refused = result_error_text(&result).as_deref().is_some_and(|e| {
                e.contains("blocked_by_safety") || e.contains("confirmation_required") || e.contains("scope_")
            });
            match recover_state.record_turn(&raw_action_keys, turn_changed, turn_refused, false) {
                super::recover::RecoverySignal::Hint { reason, why_text } => {
                    transcript.push_str(&format!("\n[Recovery hint ({reason})]: {why_text}"));
                    need_screen_context = true;
                }
                super::recover::RecoverySignal::AbortStuck { reason, why_text } => {
                    let verdict = CompletionVerdict {
                        ok: false,
                        verified: false,
                        reason: Some(reason.into()),
                    };
                    emit_job(
                        &mgr.app,
                        &LiveJobEvent {
                            id: job_id.to_string(),
                            kind: LiveJobKind::Hermes,
                            label: label.clone(),
                            status: LiveJobStatus::Failed,
                            message: Some(bound_text(&why_text, 220)),
                        },
                    );
                    return Ok(build_completion_result(
                        false,
                        &why_text,
                        &verdict,
                        &outcomes,
                        &executed_steps,
                        tier_label,
                        &active_settings.executor_model,
                        escalated_to_tier2,
                        escalation_reason,
                    ));
                }
                super::recover::RecoverySignal::Continue => {}
            }
            let visual_miss =
                should_escalate_result(&sub.action, &result, consecutive_failures).is_some();
            executed_any_substep = true;
            if turn_changed {
                turn_any_changed = true;
            }
            if turn_refused {
                turn_any_refused = true;
            }
            if visual_miss {
                turn_any_visual_miss = true;
            }
            if outcome.success {
                consecutive_failures = 0;
            } else {
                consecutive_failures += 1;
                turn_all_ok = false;
            }
            if is_desktop_busy_result(&result) {
                desktop_busy_count += 1;
            }
            super::flight_log::timed(
                "planner",
                "step",
                if outcome.success { "info" } else { "warn" },
                exec_ms,
                json!({
                    "step": step_idx,
                    "subStep": sub_idx,
                    "batchLen": batch_len,
                    "tier": tier_label,
                    "model": active_settings.executor_model,
                    "llmMs": if sub_idx == 0 { llm_ms } else { 0 },
                    "execMs": exec_ms,
                    "action": sub.action,
                    "ok": outcome.ok,
                    "verified": outcome.success,
                    "hasScreen": step_jpeg.is_some(),
                    "error": result.get("error").cloned().unwrap_or(Value::Null),
                }),
            );
            let result_str = bound_text(&result.to_string(), 2400);
            let mut step_entry = json!({
                "step": step_idx,
                "action": sub.action,
                "tier": tier_label,
                "ok": outcome.ok,
                "verified": outcome.success,
            });
            if let Some(err) = outcome.error.as_ref() {
                step_entry["error"] = json!(err);
            }
            executed_steps.push(step_entry);
            outcomes.push(outcome.clone());
            transcript.push_str(&format!(
                "\nStep {step_idx}.{} action={} result={result_str}",
                sub_idx + 1,
                sub.action
            ));
            let step_message = if outcome.success {
                format!("Шаг {step_tag}: {} — подтверждено", sub.action)
            } else if outcome.ok {
                format!(
                    "Шаг {step_tag}: {} — без подтверждения ({})",
                    sub.action,
                    outcome.error.as_deref().unwrap_or("unverified_result")
                )
            } else {
                format!(
                    "Шаг {step_tag}: {} — ошибка: {}",
                    sub.action,
                    outcome.error.as_deref().unwrap_or("step_failed")
                )
            };
            emit_job(
                &mgr.app,
                &LiveJobEvent {
                    id: job_id.to_string(),
                    kind: LiveJobKind::Hermes,
                    label: label.clone(),
                    status: LiveJobStatus::Running,
                    message: Some(bound_text(&step_message, 200)),
                },
            );
            if desktop_busy_aborts(desktop_busy_count) {
                let reason = "desktop_busy_repeated";
                let summary = format!(
                    "Рабочий стол занят другим действием (desktop_busy, повторов: {desktop_busy_count}). Дождитесь завершения текущего шага или нажмите Стоп; повторять действие бесполезно."
                );
                let verdict = CompletionVerdict {
                    ok: false,
                    verified: false,
                    reason: Some(reason.into()),
                };
                let message = bound_text(
                    &completion_job_message(&verdict, &summary, 0, &outcomes),
                    220,
                );
                emit_job(
                    &mgr.app,
                    &LiveJobEvent {
                        id: job_id.to_string(),
                        kind: LiveJobKind::Hermes,
                        label: label.clone(),
                        status: LiveJobStatus::Failed,
                        message: Some(message),
                    },
                );
                return Ok(build_completion_result(
                    false,
                    &summary,
                    &verdict,
                    &outcomes,
                    &executed_steps,
                    tier_label,
                    &active_settings.executor_model,
                    escalated_to_tier2,
                    escalation_reason,
                ));
            }
            if !outcome.success {
                if !escalated_to_tier2 {
                    if let Some(reason) =
                        should_escalate_result(&sub.action, &result, consecutive_failures)
                    {
                        if let Some(ref esc) = escalation_settings {
                            if esc_state.activate(reason) {
                                escalated_to_tier2 = true;
                                escalation_reason = Some(reason);
                                need_screen_context = true;
                                super::flight_log::info(
                                    "planner",
                                    "auto_escalate",
                                    json!({
                                        "step": step_idx,
                                        "fromModel": settings.executor_model,
                                        "toModel": esc.executor_model,
                                        "reason": reason,
                                    }),
                                );
                                emit_job(
                                    &mgr.app,
                                    &LiveJobEvent {
                                        id: job_id.to_string(),
                                        kind: LiveJobKind::Hermes,
                                        label: label.clone(),
                                        status: LiveJobStatus::Running,
                                        message: Some(format!(
                                            "Авто-эскалация (Vision) → {}",
                                            esc.executor_model
                                        )),
                                    },
                                );
                            }
                        }
                    }
                }
                break;
            }
        }
        if let Some(done_val) = finished_inside_batch {
            return Ok(done_val);
        }

        // Turn-level escalation & SkyCUA `slow_plan_handoff` update (runs ONCE per LLM turn,
        // never per batch substep, so multi-step batches don't prematurely burn Tier-2 budget).
        if executed_any_substep {
            if escalated_to_tier2 && turn_all_ok && !step_handoff_plan.is_empty() {
                if esc_state.install_handoff_plan(step_handoff_plan, step_idx) {
                    escalated_to_tier2 = false;
                    super::flight_log::info(
                        "planner",
                        "handoff_plan_installed",
                        json!({
                            "step": step_idx,
                            "planSteps": esc_state.active_plan.as_ref().map(|p| p.steps.len()).unwrap_or(0),
                        }),
                    );
                }
            } else {
                if !escalated_to_tier2 {
                    if turn_all_ok && turn_any_changed {
                        esc_state.advance_handoff_plan(step_idx);
                    } else if !turn_all_ok {
                        esc_state.clear_handoff_plan();
                    }
                }
                if escalation_settings.is_some() {
                    if let Some(reason) = esc_state.observe_turn_extended(
                        step_idx,
                        turn_any_changed,
                        turn_any_refused,
                        recover_state.dead_count() > 0,
                        turn_any_visual_miss,
                        step_screen_unchanged,
                    ) {
                        if !escalated_to_tier2 && esc_state.active {
                            escalated_to_tier2 = true;
                            escalation_reason = Some(reason);
                            need_screen_context = true;
                        }
                    } else if escalated_to_tier2 && !esc_state.active {
                        // Automatically stepped back down to Tier 1 after MAX_CONSECUTIVE turns or circuit break
                        escalated_to_tier2 = false;
                    }
                }
            }
        }
    }

    let verified_steps = outcomes.iter().filter(|o| o.success).count();
    let last_error = outcomes.iter().rev().find_map(|o| o.error.clone());
    let summary = if let Some(ref veto) = last_done_veto {
        super::done_proof::honest_not_done_summary(veto)
    } else {
        match last_error {
            Some(err) => format!(
                "Достигнут лимит шагов планировщика ({MAX_PLANNER_STEPS}); подтверждено шагов: {verified_steps}; последняя ошибка: {err}. Проверь выполненные шаги или уточни задачу."
            ),
            None => format!(
                "Достигнут лимит шагов планировщика ({MAX_PLANNER_STEPS}); подтверждено шагов: {verified_steps}. Задача не подтверждена."
            ),
        }
    };
    let verdict = CompletionVerdict {
        ok: false,
        verified: false,
        reason: Some("planner_max_steps".into()),
    };
    emit_job(
        &mgr.app,
        &LiveJobEvent {
            id: job_id.to_string(),
            kind: LiveJobKind::Hermes,
            label,
            status: LiveJobStatus::Failed,
            message: Some(bound_text(&summary, 220)),
        },
    );
    Ok(build_completion_result(
        false,
        &summary,
        &verdict,
        &outcomes,
        &executed_steps,
        "planner",
        &settings.executor_model,
        escalated_to_tier2,
        escalation_reason,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_planner_json_with_and_without_fences() {
        let s1 = parse_planner_step(
            "```json\n{\"action\":\"obsidian_vault\",\"args\":{\"action\":\"list\"}}\n```",
        )
        .unwrap();
        assert_eq!(s1.action, "obsidian_vault");

        let s2 = parse_planner_step(r#"{"action":"done","ok":true,"summary":"Готово"}"#).unwrap();
        assert_eq!(s2.action, "done");
        assert_eq!(s2.payload["summary"], "Готово");
    }

    #[test]
    fn parses_batch_and_escalate_steps_and_rejects_nested_or_oversized_batches() {
        let batch = parse_planner_step(
            r#"{"action":"batch","steps":[{"action":"obsidian_vault","args":{"action":"append","path":"Note.md","content":"hi"}},{"action":"done","ok":true,"summary":"Добавил"}]}"#,
        )
        .unwrap();
        let sub = parse_batch_steps(&batch.payload).unwrap();
        assert_eq!(sub.len(), 2);
        assert_eq!(sub[0].action, "obsidian_vault");
        assert_eq!(sub[1].action, "done");

        let nested = json!({"action":"batch","steps":[{"action":"batch","steps":[]}]});
        assert!(parse_batch_steps(&nested).is_err());

        let too_many = json!({
            "action":"batch",
            "steps":[
                {"action":"fs_list","path":"D:\\"},
                {"action":"fs_list","path":"D:\\"},
                {"action":"fs_list","path":"D:\\"},
                {"action":"fs_list","path":"D:\\"},
                {"action":"fs_list","path":"D:\\"}
            ]
        });
        assert!(parse_batch_steps(&too_many).is_err());

        let esc = parse_planner_step(r#"{"action":"escalate","reason":"icon_only_button"}"#).unwrap();
        assert_eq!(esc.action, "escalate");
    }

    #[test]
    fn escalation_triggers_on_visual_gui_misses_or_repeated_failures() {
        assert_eq!(
            should_escalate_result("desktop_act", &json!({"ok": true}), 0),
            None
        );
        assert_eq!(
            should_escalate_result(
                "desktop_act",
                &json!({"ok": false, "error": "target_not_found: \"Gear\""}),
                1
            ),
            Some("visual_gui_miss")
        );
        assert_eq!(
            should_escalate_result(
                "obsidian_vault",
                &json!({"ok": false, "error": "not_found"}),
                1
            ),
            None
        );
        assert_eq!(
            should_escalate_result(
                "obsidian_vault",
                &json!({"ok": false, "error": "not_found"}),
                2
            ),
            Some("consecutive_failures")
        );
    }

    #[test]
    fn done_requires_explicit_ok_and_independent_evidence() {
        assert_eq!(
            done_claim(&json!({"action": "done", "summary": "Готово"})),
            (false, Some("done_missing_ok"))
        );
        assert_eq!(
            done_claim(&json!({"action": "done", "ok": true, "summary": "Готово"})),
            (true, None)
        );
        assert_eq!(
            done_claim(&json!({"action": "done", "ok": false, "summary": "Не вышло"})),
            (false, Some("planner_reported_failure"))
        );

        let no_evidence = completion_verdict("создай файл", true, None, &[]);
        assert!(!no_evidence.ok);
        assert!(!no_evidence.verified);
        assert_eq!(no_evidence.reason.as_deref(), Some("no_verified_evidence"));

        let failed_attempt = classify_step_outcome(
            "os_shell",
            &json!({"command": "exit 1"}),
            &json!({"ok": false, "error": "shell_exit_1"}),
        );
        assert!(!failed_attempt.success);
        let v = completion_verdict("создай файл", true, None, &[failed_attempt]);
        assert!(!v.ok);
        assert_eq!(v.reason.as_deref(), Some("no_verified_evidence"));

        let unverified = classify_step_outcome(
            "desktop_act",
            &json!({"lines": ["open \"notepad\""]}),
            &json!({"ok": true, "verified": false, "verificationWarning": "no window"}),
        );
        assert!(unverified.ok);
        assert!(!unverified.success);
        let v = completion_verdict("открой блокнот", true, None, &[unverified]);
        assert!(!v.ok);
        assert!(!v.verified);

        let missing = completion_verdict("создай файл", false, Some("done_missing_ok"), &[]);
        let res = build_completion_result(
            false,
            "Готово",
            &missing,
            &[],
            &[],
            "tier1",
            "model",
            false,
            None,
        );
        assert_eq!(res["ok"], false);
        assert_eq!(res["verified"], false);
        assert_eq!(res["error"], "done_missing_ok");
        assert_eq!(res["claimedOk"], false);
        assert!(res["summary"].as_str().unwrap().contains("Не подтверждено"));
    }

    #[test]
    fn search_success_does_not_mask_requested_launch() {
        let search = classify_step_outcome(
            "fs_search",
            &json!({"root": "C:\\", "query": "server"}),
            &json!({"ok": true, "count": 3}),
        );
        assert!(search.success);
        assert!(!search.launch);

        let v = completion_verdict("найди и запусти сервер", true, None, std::slice::from_ref(&search));
        assert!(!v.ok);
        assert!(!v.verified);
        assert_eq!(v.reason.as_deref(), Some("requested_launch_not_verified"));

        let unverified_launch = classify_step_outcome(
            "desktop_act",
            &json!({"lines": ["open \"chrome\""]}),
            &json!({"ok": true, "verified": false, "verificationWarning": "no window"}),
        );
        let v = completion_verdict("открой chrome", true, None, &[search.clone(), unverified_launch]);
        assert!(!v.ok);

        let launch = classify_step_outcome(
            "start_server",
            &json!({"cwd": "C:\\proj", "port": 3000, "script": "dev"}),
            &json!({"ok": true, "verified": true, "port": 3000}),
        );
        assert!(launch.launch);
        let v = completion_verdict("запусти сервер", true, None, &[search.clone(), launch]);
        assert!(v.ok && v.verified);

        let search_goal = completion_verdict("найди файл с логами", true, None, &[search]);
        assert!(search_goal.ok);
    }

    #[test]
    fn batch_failure_and_missing_ok_steps_cannot_report_success() {
        let write = classify_step_outcome(
            "fs_write",
            &json!({"path": "C:\\tmp\\a.txt"}),
            &json!({"ok": true, "verified": true}),
        );
        let failed = classify_step_outcome(
            "os_shell",
            &json!({"command": "exit 1"}),
            &json!({"ok": false, "error": "shell_exit_1"}),
        );
        let outcomes = vec![write.clone(), failed.clone()];
        let v = completion_verdict("запиши файл", true, None, &outcomes);
        assert!(!v.ok);
        assert!(v
            .reason
            .as_deref()
            .unwrap_or("")
            .starts_with("last_step_failed"));

        let msg = completion_job_message(&v, "Готово", 1, &outcomes);
        assert!(msg.contains("Не выполнено"));
        assert!(msg.contains("os_shell"));
        assert!(msg.contains("shell_exit_1"));

        let ok_msg = completion_job_message(
            &completion_verdict("запиши файл", true, None, std::slice::from_ref(&write)),
            "Файл записан",
            1,
            &[write],
        );
        assert!(ok_msg.contains("подтверждено шагов: 1"));
        assert!(ok_msg.contains("Файл записан"));

        let res = build_completion_result(
            true,
            "Готово",
            &v,
            &outcomes,
            &[json!({"action": "os_shell", "ok": false, "verified": false})],
            "tier1",
            "model",
            false,
            None,
        );
        assert_eq!(res["ok"], false);
        assert_eq!(res["verified"], false);
        assert_eq!(res["verifiedSteps"], 1);
        assert_eq!(res["failedSteps"][0]["action"], "os_shell");
        assert!(res["summary"].as_str().unwrap().contains("Не подтверждено"));
    }

    #[test]
    fn repeated_desktop_busy_is_not_escalated_and_aborts_with_actionable_error() {
        let busy = json!({"ok": false, "error": "desktop_busy"});
        assert!(is_desktop_busy_result(&busy));
        assert!(!is_desktop_busy_result(&json!({"ok": true})));
        assert_eq!(should_escalate_result("desktop_act", &busy, 5), None);
        assert!(!desktop_busy_aborts(1));
        assert!(desktop_busy_aborts(2));

        let outcomes = vec![classify_step_outcome(
            "desktop_act",
            &json!({"lines": ["click @\"Save\""]}),
            &busy,
        )];
        let v = completion_verdict("нажми сохранить", true, None, &outcomes);
        assert!(!v.ok);
        let msg = completion_job_message(&v, "", 0, &outcomes);
        assert!(msg.contains("desktop_busy"));
    }

    #[test]
    fn max_steps_and_process_actions_are_truthful_and_taught() {
        for action in ["start_server", "stop_server", "status"] {
            let step = parse_planner_step(&format!(r#"{{"action":"{action}","port":3000}}"#))
                .unwrap();
            assert_eq!(step.action, action);
        }
        assert!(step_is_launch_action("start_server", &json!({})));
        assert!(!step_is_launch_action("status", &json!({"port": 3000})));
        assert!(goal_requests_launch("запусти dev сервер"));
        assert!(goal_requests_launch("open chrome"));
        assert!(!goal_requests_launch("найди файл с логами"));

        let echo = classify_step_outcome("os_shell", &json!({"command":"echo server.exe"}), &json!({"ok":true,"verified":true}));
        assert!(!completion_verdict("start server", true, None, &[echo]).ok);
        let window = classify_step_outcome("desktop_act", &json!({"lines":["open powershell"]}), &json!({"ok":true,"verified":true}));
        assert!(!completion_verdict("запусти сервер", true, None, &[window]).ok);

        let step_outcome = classify_step_outcome(
            "start_server",
            &json!({"cwd": "C:\\proj", "port": 3000}),
            &json!({"ok": true, "verified": true, "port": 3000}),
        );
        let outcomes = vec![step_outcome];
        let max_verdict = completion_verdict(
            "запусти сервер",
            false,
            Some("planner_max_steps"),
            &outcomes,
        );
        assert!(!max_verdict.ok);
        assert_eq!(max_verdict.reason.as_deref(), Some("planner_max_steps"));
        let res = build_completion_result(
            false,
            "Достигнут лимит шагов планировщика (8)",
            &max_verdict,
            &outcomes,
            &[json!({"action": "start_server", "ok": true, "verified": true})],
            "tier1",
            "model",
            false,
            None,
        );
        assert_eq!(res["ok"], false);
        assert_eq!(res["verified"], false);
        assert_eq!(res["error"], "planner_max_steps");
        assert_eq!(res["verifiedSteps"], 1);
    }

    #[test]
    fn gui_click_satisfies_non_server_open_goal_without_false_negative() {
        let clicked = classify_step_outcome(
            "desktop_act",
            &json!({"lines": ["click @\"Настройки\""]}),
            &json!({"ok": true, "verified": true}),
        );
        let v = completion_verdict("открой настройки и включи тёмную тему", true, None, &[clicked]);
        assert!(v.ok && v.verified);
    }

    #[test]
    fn parse_handoff_plan_trims_and_caps_steps() {
        let payload = json!({
            "action": "desktop_act",
            "lines": ["click @\"Save\""],
            "handoff_plan": ["  click Export  ", "", "select PDF", "click Confirm", "close dialog", "extra ignored"]
        });
        let steps = parse_handoff_plan(&payload);
        assert_eq!(steps, vec!["click Export", "select PDF", "click Confirm", "close dialog"]);
    }

    #[test]
    fn chromium_browser_window_detection_matches_major_browsers() {
        assert!(is_chromium_browser_window("GitHub - Google Chrome"));
        assert!(is_chromium_browser_window("Settings - Microsoft Edge"));
        assert!(is_chromium_browser_window("Docs — Brave"));
        assert!(!is_chromium_browser_window("Obsidian v1.8 - Vault"));
        assert!(!is_chromium_browser_window("Visual Studio Code"));
    }
}
