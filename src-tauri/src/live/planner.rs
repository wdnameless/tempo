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
use super::{desktop_act, executor, fs_tools, mcp, obsidian, os, uia, LiveManager};

const MAX_PLANNER_STEPS: usize = 8;

const PLANNER_SYSTEM_PROMPT: &str = "\
You are Tempo's Smart Planner Agent — a precise, autonomous Windows desktop & knowledge-base operator.
You work in a multi-step ReAct loop. At EVERY step return ONLY ONE valid JSON object (no markdown fences, no prose outside JSON):

Allowed actions:
1. {\"action\": \"obsidian_vault\", \"args\": {\"action\": \"info|list|search|read|write|append|patch|create_task|open_note\", \"path\": \"Folder/Note.md\", \"folder\": \"...\", \"query\": \"...\", \"content\": \"...\", \"target\": \"...\", \"replacement\": \"...\", \"board\": \"...\", \"column\": \"...\", \"title\": \"...\"}}
2. {\"action\": \"fs_list\", \"path\": \"<absolute_path>\", \"max_depth\": 2}
3. {\"action\": \"fs_read\", \"path\": \"<absolute_path>\", \"start_line\": 1, \"end_line\": 200}
4. {\"action\": \"fs_write\", \"path\": \"<absolute_path>\", \"content\": \"...\", \"append\": false}
5. {\"action\": \"fs_edit\", \"path\": \"<absolute_path>\", \"target\": \"...\", \"replacement\": \"...\"}
6. {\"action\": \"fs_search\", \"root\": \"<absolute_path>\", \"query\": \"...\", \"extension\": \"md\"}
7. {\"action\": \"os_shell\", \"command\": \"...\", \"cwd\": \"...\"}
8. {\"action\": \"mcp_call\", \"server\": \"obsidian\", \"tool\": \"...\", \"arguments\": {...}}
9. {\"action\": \"desktop_act\", \"lines\": [\"open \\\"obsidian\\\"\", \"click @\\\"New note\\\"\", \"hover @\\\"Menu\\\"\", \"drag @\\\"Card\\\" @\\\"Done\\\"\", \"scroll until @\\\"Settings\\\" down\", \"type \\\"...\\\"\"]}
10. {\"action\": \"done\", \"ok\": true|false, \"summary\": \"Краткий точный отчёт на русском с реальными путями и фактами\"}

STRICT RULES:
- For Obsidian (Обсидиан / vault / задачи / заметки / Markdown): ALWAYS prefer connected `mcp_call` or direct `obsidian_vault` (`list`/`search`/`read`/`write`/`append`/`patch`/`create_task`) on disk (<5ms; Obsidian auto-reloads open notes immediately). NEVER click into Obsidian's editor or use `desktop_act` with Ctrl+A/BackSpace/type to edit Markdown text!
- When a screenshot or `[Active Window UI Controls]` table is provided, use the EXACT visible control names from the table in `desktop_act` instead of guessing.
- For `fs_write` / `fs_edit`, ALWAYS pass a full absolute path.
- Never claim `ok: true` in `done` unless a tool actually returned `ok: true` / `verified: true`.
- If a tool fails, inspect the error and try a verified alternative (e.g., if `mcp_call` fails for Obsidian, immediately use `obsidian_vault`).
- Keep `done.summary` crisp (1–3 sentences in Russian) with exact verified paths/results.";

#[derive(Debug, Clone, PartialEq)]
pub struct PlannerStep {
    pub action: String,
    pub payload: Value,
}

pub fn parse_planner_step(raw: &str) -> Result<PlannerStep, String> {
    let cleaned = executor::strip_json_fences(raw);
    let val: Value =
        serde_json::from_str(cleaned).map_err(|e| format!("planner_invalid_json: {e}"))?;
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
            let path = p.get("path").and_then(Value::as_str).unwrap_or("").to_string();
            let depth = p.get("max_depth").and_then(Value::as_u64).map(|n| n as usize);
            match tokio::task::spawn_blocking(move || fs_tools::list_dir(&path, depth)).await {
                Ok(Ok(v)) => v,
                Ok(Err(e)) => json!({ "ok": false, "error": e }),
                Err(_) => json!({ "ok": false, "error": "fs_list_panicked" }),
            }
        }
        "fs_read" => {
            let path = p.get("path").and_then(Value::as_str).unwrap_or("").to_string();
            let s = p.get("start_line").and_then(Value::as_u64).map(|n| n as usize);
            let e = p.get("end_line").and_then(Value::as_u64).map(|n| n as usize);
            match tokio::task::spawn_blocking(move || fs_tools::read_file(&path, s, e)).await {
                Ok(Ok(v)) => v,
                Ok(Err(err)) => json!({ "ok": false, "error": err }),
                Err(_) => json!({ "ok": false, "error": "fs_read_panicked" }),
            }
        }
        "fs_write" => {
            let path = p.get("path").and_then(Value::as_str).unwrap_or("").to_string();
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
            let path = p.get("path").and_then(Value::as_str).unwrap_or("").to_string();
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
        "fs_search" => {
            let root = p.get("root").and_then(Value::as_str).unwrap_or("").to_string();
            let query = p.get("query").and_then(Value::as_str).unwrap_or("").to_string();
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
        "os_shell" => {
            let command = p
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let cwd = p.get("cwd").and_then(Value::as_str).map(str::to_string);
            let full = mgr.settings.read().unwrap().access_level == super::types::AccessLevel::Full;
            let app = mgr.app.clone();
            let opts = os::ExecuteOptions {
                full_access: full,
                epoch: Some(std::sync::Arc::clone(&mgr.gui_epoch)),
                expected_epoch: epoch,
                ..Default::default()
            };
            let task = tokio::task::spawn_blocking(move || {
                os::execute_with_options(
                    os::OsAction::Shell {
                        command,
                        shell: None,
                        cwd,
                    },
                    &app,
                    None,
                    &opts,
                )
                .map_err(|e| e.message)
            });
            match tokio::time::timeout(Duration::from_secs(20), task).await {
                Ok(Ok(Ok(v))) => v,
                Ok(Ok(Err(e))) => json!({ "ok": false, "error": e }),
                Ok(Err(_)) => json!({ "ok": false, "error": "shell_panicked" }),
                Err(_) => json!({ "ok": false, "error": "shell_timeout_20s" }),
            }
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
            let lines: Vec<String> = p
                .get("lines")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            match desktop_act::execute_desktop_act(mgr, &lines, epoch).await {
                Ok((val, _)) => val,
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
    let system_prompt = format!("{PLANNER_SYSTEM_PROMPT}{env_manifest}");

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
    let vision_on = *mgr.vision_mode.read().unwrap() == VisionMode::Continuous;
    let target_mon = *mgr.vision_target.read().unwrap();
    let text_only_executor = settings.executor_provider
        == super::types::ExecutorProvider::OpenaiCompatible
        && executor::is_likely_text_only_model(&settings.executor_model);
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

    for step_idx in 1..=MAX_PLANNER_STEPS {
        mgr.check_desktop(epoch).map_err(|e| e.to_string())?;

        // Give the Smart Planner real eyes on GUI tasks & after every desktop_act step:
        // attach top-25 UIA controls of the target desktop window, plus a fresh JPEG
        // screenshot when the configured executor supports vision.
        let mut step_jpeg: Option<Vec<u8>> = None;
        let mut ui_context_block = String::new();
        if need_screen_context {
            let target_hwnd = uia::resolve_target_desktop_hwnd().map(|(h, _)| h);
            let mon_for_uia = if text_only_executor {
                *mgr.last_monitor.read().unwrap()
            } else if let Ok(Ok(raw)) = tokio::task::spawn_blocking(move || {
                vision::capture_raw_monitor(target_mon, target_hwnd)
            })
            .await
            {
                let mon = raw.monitor;
                *mgr.last_monitor.write().unwrap() = Some(mon);
                if let Ok(Ok(frame)) =
                    tokio::task::spawn_blocking(move || vision::raw_to_jpeg_frame(&raw)).await
                {
                    step_jpeg = Some(frame.jpeg);
                }
                Some(mon)
            } else {
                *mgr.last_monitor.read().unwrap()
            };
            if let Some((win_title, table)) = uia::inspect_target_uia_summary(mon_for_uia, 25).await
            {
                ui_context_block = format!(
                    "\n[Active Window: \"{win_title}\"]\n[Visible UI Controls]\n{}\n",
                    bound_text(&table, 1600)
                );
            }
        }

        let user_prompt = format!(
            "{transcript}{ui_context_block}\n\nStep {step_idx}/{MAX_PLANNER_STEPS}. Choose the next single JSON action (or `done` when verified complete)."
        );
        let raw = match executor::call_planner_json_with_vision(
            &settings,
            &system_prompt,
            &user_prompt,
            step_jpeg.as_deref(),
        )
        .await
        {
            Ok(r) => r,
            Err(e) => {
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
        mgr.telemetry.inc_executor_call();

        let step = match parse_planner_step(&raw) {
            Ok(s) => s,
            Err(e) => {
                transcript.push_str(&format!(
                    "\nStep {step_idx} parse error: {e}. Reply with ONE valid JSON object only."
                ));
                continue;
            }
        };

        if step.action == "done" {
            let ok = step.payload.get("ok").and_then(Value::as_bool).unwrap_or(true);
            let summary = step
                .payload
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("Задача завершена")
                .to_string();
            emit_job(
                &mgr.app,
                &LiveJobEvent {
                    id: job_id.to_string(),
                    kind: LiveJobKind::Hermes,
                    label,
                    status: if ok {
                        LiveJobStatus::Completed
                    } else {
                        LiveJobStatus::Failed
                    },
                    message: Some(bound_text(&summary, 140)),
                },
            );
            return Ok(json!({
                "ok": ok,
                "verified": ok && !executed_steps.is_empty(),
                "summary": summary,
                "stepsExecuted": executed_steps.len(),
                "steps": executed_steps,
            }));
        }

        emit_job(
            &mgr.app,
            &LiveJobEvent {
                id: job_id.to_string(),
                kind: LiveJobKind::Hermes,
                label: label.clone(),
                status: LiveJobStatus::Running,
                message: Some(format!("Шаг {step_idx}: {}", step.action)),
            },
        );

        let step_started = std::time::Instant::now();
        let result = execute_planner_action(mgr, &step, epoch, job_id).await;
        if step.action == "desktop_act" {
            need_screen_context = true;
        }
        let step_ok = result.get("ok").and_then(Value::as_bool).unwrap_or(false);
        super::flight_log::timed(
            "planner",
            "step",
            if step_ok { "info" } else { "warn" },
            step_started.elapsed().as_millis() as u64,
            json!({
                "step": step_idx,
                "action": step.action,
                "ok": step_ok,
                "hasScreen": step_jpeg.is_some(),
                "error": result.get("error").cloned().unwrap_or(Value::Null),
            }),
        );
        let result_str = bound_text(&result.to_string(), 2400);
        executed_steps.push(json!({
            "step": step_idx,
            "action": step.action,
            "ok": step_ok,
        }));
        transcript.push_str(&format!(
            "\nStep {step_idx} action={} result={result_str}",
            step.action
        ));
    }

    let msg = "Достигнут лимит шагов умного планировщика (8). Проверь выполненные шаги.".to_string();
    emit_job(
        &mgr.app,
        &LiveJobEvent {
            id: job_id.to_string(),
            kind: LiveJobKind::Hermes,
            label,
            status: LiveJobStatus::Completed,
            message: Some(msg.clone()),
        },
    );
    Ok(json!({
        "ok": true,
        "verified": false,
        "summary": msg,
        "stepsExecuted": executed_steps.len(),
        "steps": executed_steps,
    }))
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
}
