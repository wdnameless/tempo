//! Unified Skydive/Freefall-style `desktop_act(lines)` command executor with
//! semantic `@"target"` UI resolution (UIA -> WinRT OCR -> Vision Grounding),
//! smart app/folder aliases (Opensky parity), and local click-patch verification.

use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};

use super::os::{self, Button, ExecuteOptions, OsAction};
use super::vision::{self, MonitorRect, VisionMode};
use super::{executor, grounding, uia, LiveManager};

pub const MAX_ACT_LINES: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActTarget {
    Semantic(String),
    Grid(i32, i32),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActCmd {
    Click {
        target: ActTarget,
        button: Button,
        count: u8,
    },
    Move {
        target: ActTarget,
    },
    Scroll {
        target: Option<ActTarget>,
        dx: i32,
        dy: i32,
    },
    Type {
        text: String,
    },
    Press {
        keys: Vec<String>,
    },
    Open {
        target: String,
    },
    Wait {
        ms: u64,
    },
}

fn unescape_quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn extract_quoted(rest: &str) -> Option<(String, &str)> {
    let trimmed = rest.trim_start();
    let quote = trimmed.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let mut i = 1usize;
    let mut escaped = false;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if escaped {
            escaped = false;
            i += 1;
            continue;
        }
        if ch == '\\' && quote == '"' {
            escaped = true;
            i += 1;
            continue;
        }
        if ch == quote {
            let inner = &trimmed[1..i];
            return Some((unescape_quoted(inner), trimmed[i + 1..].trim()));
        }
        i += 1;
    }
    None
}

fn parse_target(rest: &str) -> Result<(ActTarget, &str), String> {
    let t = rest.trim_start();
    if let Some(after_at) = t.strip_prefix('@') {
        if let Some((label, tail)) = extract_quoted(after_at) {
            if label.trim().is_empty() {
                return Err("empty_semantic_target".into());
            }
            return Ok((ActTarget::Semantic(label.trim().to_string()), tail));
        }
        let mut parts = after_at.splitn(2, char::is_whitespace);
        let token = parts.next().unwrap_or("").trim();
        let tail = parts.next().unwrap_or("").trim();
        if token.is_empty() {
            return Err("empty_semantic_target".into());
        }
        return Ok((ActTarget::Semantic(token.to_string()), tail));
    }
    if let Some((label, tail)) = extract_quoted(t) {
        if label.trim().is_empty() {
            return Err("empty_semantic_target".into());
        }
        return Ok((ActTarget::Semantic(label.trim().to_string()), tail));
    }
    let tokens: Vec<&str> = t.split_whitespace().collect();
    if tokens.len() >= 2 {
        if let (Ok(x), Ok(y)) = (tokens[0].parse::<i32>(), tokens[1].parse::<i32>()) {
            if (0..=1000).contains(&x) && (0..=1000).contains(&y) {
                let tail_start = t
                    .find(tokens[1])
                    .map(|idx| idx + tokens[1].len())
                    .unwrap_or(t.len());
                return Ok((ActTarget::Grid(x, y), t[tail_start..].trim()));
            }
        }
    }
    if !t.is_empty() {
        return Ok((ActTarget::Semantic(t.to_string()), ""));
    }
    Err("missing_target".into())
}

/// Normalizes a shortcut chord like `primary+l` or `ctrl + shift + t` into key tokens.
pub fn parse_chord(raw: &str) -> Result<Vec<String>, String> {
    let cleaned = raw.trim().trim_matches('"').trim_matches('\'');
    if cleaned.is_empty() {
        return Err("empty_key_chord".into());
    }
    let keys: Vec<String> = cleaned
        .split('+')
        .map(os::normalize_key)
        .filter(|k| !k.is_empty())
        .collect();
    if keys.is_empty() {
        return Err("empty_key_chord".into());
    }
    if os::is_chord_denylisted(&keys) {
        return Err("shortcut_blocked_by_safety".into());
    }
    Ok(keys)
}

/// Resolves human-friendly app and folder aliases (Opensky parity) into
/// launchable targets `(program_or_uri, args)`.
pub fn resolve_open_alias(raw: &str) -> (String, Vec<String>) {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    let lower = trimmed.to_ascii_lowercase();
    let user_folder = |sub: &str| -> (String, Vec<String>) {
        if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
            let p = std::path::PathBuf::from(home).join(sub);
            return ("explorer.exe".into(), vec![p.to_string_lossy().to_string()]);
        }
        ("explorer.exe".into(), Vec::new())
    };
    match lower.as_str() {
        "downloads" | "загрузки" => user_folder("Downloads"),
        "documents" | "документы" => user_folder("Documents"),
        "desktop" | "рабочий стол" => user_folder("Desktop"),
        "pictures" | "изображения" => user_folder("Pictures"),
        "videos" | "видео" => user_folder("Videos"),
        "files" | "explorer" | "проводник" | "finder" => ("explorer.exe".into(), Vec::new()),
        "settings" | "настройки" | "system settings" => ("ms-settings:".into(), Vec::new()),
        "calculator" | "калькулятор" | "calc" => ("calc.exe".into(), Vec::new()),
        "notepad" | "блокнот" => ("notepad.exe".into(), Vec::new()),
        "terminal" | "wt" | "терминал" => ("wt.exe".into(), Vec::new()),
        "browser" | "браузер" => ("https://www.google.com".into(), Vec::new()),
        "chrome" | "google chrome" | "хром" => ("chrome".into(), Vec::new()),
        "edge" | "microsoft edge" => ("msedge".into(), Vec::new()),
        "vscode" | "vs code" | "visual studio code" | "code" => ("code".into(), Vec::new()),
        "obsidian" | "обсидиан" => ("obsidian://open".into(), Vec::new()),
        "spotify" => ("spotify:".into(), Vec::new()),
        "telegram" | "телеграм" => ("tg://".into(), Vec::new()),
        _ => (trimmed.to_string(), Vec::new()),
    }
}

/// Parses a single Freefall-style action line.
pub fn parse_act_line(raw: &str) -> Result<ActCmd, String> {
    let line = raw.trim();
    if line.is_empty() {
        return Err("empty_line".into());
    }
    let mut parts = line.splitn(2, char::is_whitespace);
    let verb = parts.next().unwrap_or("").to_ascii_lowercase();
    let rest = parts.next().unwrap_or("").trim();

    match verb.as_str() {
        "click" => {
            let (target, tail) = parse_target(rest)?;
            let mut button = Button::Left;
            let mut count = 1u8;
            for tok in tail.split_whitespace() {
                match tok.to_ascii_lowercase().as_str() {
                    "right" => button = Button::Right,
                    "middle" => button = Button::Middle,
                    "left" => button = Button::Left,
                    "x2" | "double" => count = 2,
                    "x3" | "triple" => count = 3,
                    _ => {}
                }
            }
            Ok(ActCmd::Click {
                target,
                button,
                count,
            })
        }
        "double" | "double_click" => {
            let (target, _) = parse_target(rest)?;
            Ok(ActCmd::Click {
                target,
                button: Button::Left,
                count: 2,
            })
        }
        "right" | "right_click" => {
            let (target, _) = parse_target(rest)?;
            Ok(ActCmd::Click {
                target,
                button: Button::Right,
                count: 1,
            })
        }
        "move" => {
            let (target, _) = parse_target(rest)?;
            Ok(ActCmd::Move { target })
        }
        "scroll" => {
            let tokens: Vec<&str> = rest.split_whitespace().collect();
            if tokens.len() == 2 {
                if let (Ok(dx), Ok(dy)) = (tokens[0].parse::<i32>(), tokens[1].parse::<i32>()) {
                    return Ok(ActCmd::Scroll {
                        target: None,
                        dx: dx.clamp(-20, 20),
                        dy: dy.clamp(-20, 20),
                    });
                }
            }
            if tokens.len() == 1 {
                if let Ok(dy) = tokens[0].parse::<i32>() {
                    return Ok(ActCmd::Scroll {
                        target: None,
                        dx: 0,
                        dy: dy.clamp(-20, 20),
                    });
                }
            }
            let (target, tail) = parse_target(rest)?;
            let nums: Vec<i32> = tail
                .split_whitespace()
                .filter_map(|s| s.parse::<i32>().ok())
                .collect();
            let (dx, dy) = match nums.as_slice() {
                [dx, dy, ..] => ((*dx).clamp(-20, 20), (*dy).clamp(-20, 20)),
                [dy] => (0, (*dy).clamp(-20, 20)),
                [] => (0, 5),
            };
            Ok(ActCmd::Scroll {
                target: Some(target),
                dx,
                dy,
            })
        }
        "type" => {
            let text = if let Some((q, _)) = extract_quoted(rest) {
                q
            } else {
                rest.to_string()
            };
            if text.is_empty() {
                return Err("empty_type_text".into());
            }
            Ok(ActCmd::Type { text })
        }
        "press" | "key" | "hotkey" => Ok(ActCmd::Press {
            keys: parse_chord(rest)?,
        }),
        "open" | "launch" => {
            let target = if let Some((q, _)) = extract_quoted(rest) {
                q
            } else {
                rest.to_string()
            };
            if target.trim().is_empty() {
                return Err("empty_open_target".into());
            }
            Ok(ActCmd::Open {
                target: target.trim().to_string(),
            })
        }
        "wait" | "sleep" => {
            let ms = rest
                .trim()
                .parse::<u64>()
                .map_err(|_| "invalid_wait_ms".to_string())?
                .clamp(50, 5000);
            Ok(ActCmd::Wait { ms })
        }
        other => Err(format!("unknown_act_verb: {other}")),
    }
}

/// Validates and parses 1..=12 action lines upfront (fail-closed before OS input).
pub fn parse_act_lines(lines: &[String]) -> Result<Vec<ActCmd>, String> {
    if lines.is_empty() || lines.len() > MAX_ACT_LINES {
        return Err(format!("lines_must_be_1_to_{MAX_ACT_LINES}"));
    }
    let mut out = Vec::with_capacity(lines.len());
    for (idx, line) in lines.iter().enumerate() {
        let cmd = parse_act_line(line).map_err(|e| format!("line_{idx}: {e}"))?;
        out.push(cmd);
    }
    Ok(out)
}

/// Resolves a semantic `@"target"` to monitor grid `(x, y)` in `[0..1000]` via
/// the cheapest-first cascade: Windows UI Automation -> WinRT OCR -> Vision Executor.
async fn resolve_semantic_target(
    mgr: &LiveManager,
    target: &str,
) -> Result<(i32, i32, Option<MonitorRect>, &'static str), String> {
    let mon_override = *mgr.last_monitor.read().unwrap();
    // 1. UIA ($0, ~20ms)
    if let Some((node, mon)) = uia::locate_control_via_uia(mon_override, target.to_string()).await {
        *mgr.last_monitor.write().unwrap() = Some(mon);
        mgr.telemetry.inc_uia_hit();
        return Ok((node.x, node.y, Some(mon), "uia"));
    }

    // Need a fresh screenshot for OCR / Vision Grounding
    let target_mon = *mgr.vision_target.read().unwrap();
    let frame = tokio::task::spawn_blocking(move || vision::capture_frame_fresh(target_mon))
        .await
        .map_err(|_| "vision_capture_panicked".to_string())?
        .map_err(|e| format!("capture_failed: {}", e.message))?;
    *mgr.last_monitor.write().unwrap() = Some(frame.monitor);

    let settings = mgr.settings.read().unwrap().clone();

    // 2. Local WinRT OCR ($0, ~100ms)
    if settings.ocr_grounding {
        if let Some(pt) = grounding::locate_label_on_frame(frame.jpeg.clone(), target.to_string()).await {
            mgr.telemetry.inc_ocr_hit();
            return Ok((pt.x, pt.y, Some(frame.monitor), "ocr"));
        }
    }

    // 3. Vision Executor grounding fallback
    if let Ok(Some(pt)) =
        executor::locate_element_with_executor(&settings, target, &frame.jpeg).await
    {
        mgr.telemetry.inc_executor_call();
        return Ok((pt.x, pt.y, Some(frame.monitor), "vision_grounder"));
    }

    Err(format!("target_not_found: \"{target}\""))
}

/// Executes a validated `desktop_act(lines)` sequence and returns structured
/// verification + optional inline post-action JPEG (base64) for Gemini Live.
pub async fn execute_desktop_act(
    mgr: &LiveManager,
    lines: &[String],
    epoch: u64,
) -> Result<(Value, Option<String>), String> {
    let cmds = parse_act_lines(lines)?;
    let settings = mgr.settings.read().unwrap().clone();
    let vision_on = *mgr.vision_mode.read().unwrap() == VisionMode::Continuous;
    let target_mon = *mgr.vision_target.read().unwrap();

    let needs_screen = cmds.iter().any(|c| {
        matches!(
            c,
            ActCmd::Click { .. } | ActCmd::Move { .. } | ActCmd::Scroll { target: Some(_), .. }
        )
    });

    // Capture baseline fingerprint before clicks/moves when vision is active or needed
    let before_frame = if vision_on || needs_screen {
        tokio::task::spawn_blocking(move || vision::capture_frame_fresh(target_mon))
            .await
            .ok()
            .and_then(Result::ok)
    } else {
        None
    };
    let before_fg = os::get_foreground_window_info();
    if let Some(ref bf) = before_frame {
        *mgr.last_monitor.write().unwrap() = Some(bf.monitor);
    }

    let mut step_results = Vec::with_capacity(cmds.len());
    let mut last_click_grid: Option<(i32, i32)> = None;

    for (idx, cmd) in cmds.iter().enumerate() {
        mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
        let opts = ExecuteOptions {
            full_access: settings.access_level == super::types::AccessLevel::Full,
            takeover_guard: settings.takeover_guard,
            smooth_mouse: settings.smooth_mouse,
            park_window_on_click: settings.park_window_on_click,
            monitor_id: target_mon,
            epoch: Some(std::sync::Arc::clone(&mgr.gui_epoch)),
            expected_epoch: epoch,
        };

        let (action, via, resolved_pt): (OsAction, &'static str, Option<(i32, i32)>) = match cmd {
            ActCmd::Click {
                target,
                button,
                count,
            } => {
                let (x, y, via) = match target {
                    ActTarget::Semantic(label) => {
                        let (rx, ry, _, src) = resolve_semantic_target(mgr, label).await?;
                        (rx, ry, src)
                    }
                    ActTarget::Grid(x, y) => (*x, *y, "grid"),
                };
                last_click_grid = Some((x, y));
                (
                    OsAction::Click {
                        x,
                        y,
                        button: *button,
                        count: *count,
                    },
                    via,
                    Some((x, y)),
                )
            }
            ActCmd::Move { target } => {
                let (x, y, via) = match target {
                    ActTarget::Semantic(label) => {
                        let (rx, ry, _, src) = resolve_semantic_target(mgr, label).await?;
                        (rx, ry, src)
                    }
                    ActTarget::Grid(x, y) => (*x, *y, "grid"),
                };
                (OsAction::MoveMouse { x, y }, via, Some((x, y)))
            }
            ActCmd::Scroll { target, dx, dy } => {
                if let Some(t) = target {
                    let (x, y) = match t {
                        ActTarget::Semantic(label) => {
                            let (rx, ry, _, _) = resolve_semantic_target(mgr, label).await?;
                            (rx, ry)
                        }
                        ActTarget::Grid(x, y) => (*x, *y),
                    };
                    let mon = *mgr.last_monitor.read().unwrap();
                    let app_bg = mgr.app.clone();
                    let move_opts = opts.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        os::execute_with_options(OsAction::MoveMouse { x, y }, &app_bg, mon.as_ref(), &move_opts)
                    })
                    .await;
                }
                (OsAction::Scroll { dx: *dx, dy: *dy }, "direct", None)
            }
            ActCmd::Type { text } => (OsAction::TypeText { text: text.clone() }, "direct", None),
            ActCmd::Press { keys } => (OsAction::PressKeys { keys: keys.clone() }, "direct", None),
            ActCmd::Open { target } => {
                let (prog, args) = resolve_open_alias(target);
                (OsAction::LaunchApp { name: prog, args }, "alias", None)
            }
            ActCmd::Wait { ms } => (OsAction::Wait { ms: *ms }, "direct", None),
        };

        let mon = *mgr.last_monitor.read().unwrap();
        let app_bg = mgr.app.clone();
        let res = tokio::task::spawn_blocking(move || {
            os::execute_with_options(action, &app_bg, mon.as_ref(), &opts)
        })
        .await
        .map_err(|_| "desktop_act_panicked".to_string())?
        .map_err(|e| format!("step_{idx}: {}", e.message))?;

        let step_ok = res.get("ok").and_then(Value::as_bool).unwrap_or(true);
        step_results.push(json!({
            "step": idx,
            "ok": step_ok,
            "via": via,
            "point": resolved_pt.map(|(x, y)| json!([x, y])),
        }));
        if !step_ok {
            let err_msg = res
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("step_failed");
            return Ok((
                json!({
                    "ok": false,
                    "verified": false,
                    "error": err_msg,
                    "completedSteps": idx,
                    "totalSteps": cmds.len(),
                    "stepResults": step_results,
                }),
                None,
            ));
        }
    }

    // Small settle window so Windows repaints menus/focus before post-verification
    tokio::time::sleep(Duration::from_millis(120)).await;
    let after_fg = os::get_foreground_window_info();
    let foreground_changed = before_fg.as_ref().map(|f| (&f.title, &f.process))
        != after_fg.as_ref().map(|f| (&f.title, &f.process));

    let mut screen_changed = false;
    let mut patch_changed = false;
    let mut inline_b64: Option<String> = None;

    if vision_on || before_frame.is_some() {
        if let Ok(Ok(after_frame)) =
            tokio::task::spawn_blocking(move || vision::capture_frame_fresh(target_mon)).await
        {
            *mgr.last_monitor.write().unwrap() = Some(after_frame.monitor);
            if let Some(ref bf) = before_frame {
                screen_changed = bf.fingerprint.is_meaningfully_different(&after_frame.fingerprint);
                if let Some((gx, gy)) = last_click_grid {
                    let (pc, _) = bf
                        .fingerprint
                        .patch_changed_around_grid(&after_frame.fingerprint, gx, gy);
                    patch_changed = pc;
                }
            }
            if vision_on && settings.post_action_screenshot {
                inline_b64 = Some(base64::engine::general_purpose::STANDARD.encode(&after_frame.jpeg));
            }
        }
    }

    let verified = foreground_changed || screen_changed || patch_changed || !needs_screen;
    Ok((
        json!({
            "ok": true,
            "verified": verified,
            "completedSteps": cmds.len(),
            "totalSteps": cmds.len(),
            "foregroundTitle": after_fg.as_ref().map(|f| f.title.clone()),
            "foregroundProcess": after_fg.as_ref().map(|f| f.process.clone()),
            "foregroundChanged": foreground_changed,
            "screenChanged": screen_changed,
            "patchChanged": patch_changed,
            "stepResults": step_results,
        }),
        inline_b64,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_freefall_semantic_and_chord_lines() {
        let lines = vec![
            r#"click @"Search button""#.to_string(),
            r#"type "hello\nworld""#.to_string(),
            "press primary+l".to_string(),
            "double 500 300".to_string(),
            "scroll 0 -5".to_string(),
            r#"open "downloads""#.to_string(),
            "wait 250".to_string(),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(cmds.len(), 7);
        assert_eq!(
            cmds[0],
            ActCmd::Click {
                target: ActTarget::Semantic("Search button".into()),
                button: Button::Left,
                count: 1
            }
        );
        assert_eq!(
            cmds[1],
            ActCmd::Type {
                text: "hello\nworld".into()
            }
        );
        assert_eq!(
            cmds[2],
            ActCmd::Press {
                keys: vec!["CTRL".into(), "L".into()]
            }
        );
        assert_eq!(
            cmds[3],
            ActCmd::Click {
                target: ActTarget::Grid(500, 300),
                button: Button::Left,
                count: 2
            }
        );
        assert_eq!(cmds[4], ActCmd::Scroll { target: None, dx: 0, dy: -5 });
        assert_eq!(cmds[5], ActCmd::Open { target: "downloads".into() });
        assert_eq!(cmds[6], ActCmd::Wait { ms: 250 });
    }

    #[test]
    fn rejects_empty_oversized_and_unsafe_chords() {
        assert!(parse_act_lines(&[]).is_err());
        assert!(parse_act_lines(&["press ctrl+alt+del".into()]).is_err());
        let too_many = vec!["wait 100".to_string(); MAX_ACT_LINES + 1];
        assert!(parse_act_lines(&too_many).is_err());
    }
}
