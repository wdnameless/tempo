
use serde_json::{json, Value};

use super::os::{grid_to_physical_pixel as grid_pixel, resolve_window_hwnd, GuiStep, OsAction, WindowAction};
use super::uia::{self, FocusedControlInfo};
use super::vision::MonitorRect;

#[cfg(windows)]
type Hwnd = windows_sys::Win32::Foundation::HWND;

const CURSOR_TOLERANCE_PX: f64 = 4.0;
const STILL_ACTIVE: u32 = 259;
const ERROR_ACCESS_DENIED: u32 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum VerdictStatus {
    Verified,
    Failed,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Verdict {
    status: VerdictStatus,
    reason: &'static str,
}

impl Verdict {
    fn verified(reason: &'static str) -> Self {
        Self { status: VerdictStatus::Verified, reason }
    }
    fn failed(reason: &'static str) -> Self {
        Self { status: VerdictStatus::Failed, reason }
    }
    fn unknown(reason: &'static str) -> Self {
        Self { status: VerdictStatus::Unknown, reason }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct WindowProbe {
    exists: bool,
    minimized: bool,
    maximized: bool,
    visible: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LaunchProbe {
    RunningIdentified,
    #[allow(dead_code)]
    RunningUnidentified,
    Mismatch,
    Exited,
    Unavailable,
}

enum ExpectKind {
    Focus { target: Option<isize> },
    Window { target: Option<isize>, action: WindowAction },
    Cursor { expected: Option<(i32, i32)>, missing_reason: &'static str },
    Click { before: Option<FocusedControlInfo> },
    TypeText {
        text: String,
        before_value: Option<String>,
    },
    Launch,
    Recycle { path: String },
    Unverifiable { reason: &'static str },
}

pub(super) struct Expectation {
    kind: ExpectKind,
}

impl Expectation {
    pub(super) fn before(
        action: &OsAction,
        app: &tauri::AppHandle,
        monitor: Option<&MonitorRect>,
    ) -> Self {
        let kind = match action {
            OsAction::FocusWindow { title } => ExpectKind::Focus {
                target: resolve_window_hwnd(app, title).map(|h| h as isize),
            },
            OsAction::WindowAction { title, action } => ExpectKind::Window {
                target: resolve_window_hwnd(app, title).map(|h| h as isize),
                action: *action,
            },
            OsAction::MoveMouse { x, y } => ExpectKind::Cursor {
                expected: monitor.map(|m| grid_pixel(*x, *y, m)),
                missing_reason: "monitor_unavailable",
            },
            OsAction::Click { .. } | OsAction::ClickPhysical { .. } => ExpectKind::Click {
                before: uia::inspect_focused_control(),
            },
            OsAction::TypeText { text } => ExpectKind::TypeText {
                text: text.clone(),
                before_value: uia::inspect_focused_control().and_then(|c| c.value_preview),
            },
            OsAction::GuiBatch { steps } => match final_gui_position(steps) {
                Some((x, y)) => ExpectKind::Cursor {
                    expected: monitor.map(|m| grid_pixel(x, y, m)),
                    missing_reason: "monitor_unavailable",
                },
                None => ExpectKind::Cursor {
                    expected: None,
                    missing_reason: "no_final_gui_move",
                },
            },
            OsAction::LaunchApp { .. } => ExpectKind::Launch,
            OsAction::RecycleFile { path } if super::os::is_inside_home(path) && std::fs::symlink_metadata(path).is_ok() => {
                ExpectKind::Recycle { path: path.clone() }
            }
            _ => ExpectKind::Unverifiable { reason: "no_postcondition_check" },
        };
        Self { kind }
    }

    pub(super) fn check(self, result: &mut Value) {
        if !result.is_object() {
            return;
        }
        let verdict = if result.get("ok").and_then(Value::as_bool) == Some(true) {
            self.evaluate(result)
        } else {
            Verdict::failed("action_failed")
        };
        let value = match verdict.status {
            VerdictStatus::Verified => "verified",
            VerdictStatus::Failed => "failed",
            VerdictStatus::Unknown => "unknown",
        };
        result["verification"] = json!(value);
        result["verificationReason"] = json!(verdict.reason);
        if verdict.status == VerdictStatus::Failed {
            result["ok"] = json!(false);
            if result.get("error").is_none() {
                result["error"] = json!(verdict.reason);
            }
        }
    }

    fn evaluate(&self, result: &Value) -> Verdict {
        match &self.kind {
            ExpectKind::Unverifiable { reason } => Verdict::unknown(reason),
            ExpectKind::Focus { target } => {
                let Some(raw) = *target else {
                    return Verdict::unknown("target_not_resolved_before_action");
                };
                evaluate_focus(raw)
            }
            ExpectKind::Window { target, action } => {
                let Some(raw) = *target else {
                    return Verdict::unknown("target_not_resolved_before_action");
                };
                let Some(probe) = probe_window(raw) else {
                    return Verdict::unknown("window_probe_unavailable");
                };
                decide_window(*action, probe)
            }
            ExpectKind::Cursor { expected, missing_reason } => {
                let Some(expected) = *expected else {
                    return Verdict::unknown(missing_reason);
                };
                let Some(actual) = probe_cursor() else {
                    return Verdict::unknown("cursor_probe_unavailable");
                };
                decide_cursor(expected, actual)
            }
            ExpectKind::Click { before } => {
                let after = uia::inspect_focused_control();
                decide_click(before.as_ref(), after.as_ref())
            }
            ExpectKind::TypeText { text, before_value } => {
                let mut focused = uia::inspect_focused_control();
                let mut verdict = decide_type_text_with_before(text, before_value.as_deref(), focused.as_ref());
                if verdict.status == VerdictStatus::Failed {
                    for _ in 0..2 {
                        std::thread::sleep(std::time::Duration::from_millis(45));
                        focused = uia::inspect_focused_control();
                        verdict = decide_type_text_with_before(text, before_value.as_deref(), focused.as_ref());
                        if verdict.status != VerdictStatus::Failed {
                            break;
                        }
                    }
                }
                verdict
            }
            ExpectKind::Launch if result["verification"] == "explorer_shell_state" => {
                if result["verified"] == true && result["matchedFolder"].is_string() {
                    Verdict::verified("explorer_shell_state")
                } else {
                    Verdict::failed("explorer_shell_state_not_verified")
                }
            }
            ExpectKind::Launch => {
                let launched = result.get("launched").and_then(Value::as_str);
                let pid = result.get("pid").and_then(Value::as_u64);
                let Some(launched) = launched else {
                    return Verdict::unknown("launch_target_missing");
                };
                if is_shortcut_target(launched) {
                    return Verdict::unknown("shortcut_launch_unverifiable");
                }
                let Some(pid) = pid.filter(|p| *p != 0 && *p <= u32::MAX as u64) else {
                    return Verdict::unknown("launch_pid_missing");
                };
                let probe = probe_launch(pid as u32, launched);
                decide_launch(Some(launched), Some(pid), probe)
            }
            ExpectKind::Recycle { path } => {
                if path.trim().is_empty() {
                    return Verdict::unknown("recycle_path_missing");
                }
                match std::fs::symlink_metadata(path) {
                    Ok(_) => decide_recycle(true),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => decide_recycle(false),
                    Err(_) => Verdict::unknown("file_probe_unavailable"),
                }
            }
        }
    }
}

fn evaluate_focus(raw: isize) -> Verdict {
    let Some(probe) = probe_window(raw) else {
        return Verdict::unknown("window_probe_unavailable");
    };
    if !probe.exists {
        return Verdict::failed("target_window_missing");
    }
    let Some(is_foreground) = probe_foreground(raw) else {
        return Verdict::unknown("foreground_probe_unavailable");
    };
    decide_foreground(true, is_foreground)
}

fn decide_foreground(target_exists: bool, is_foreground: bool) -> Verdict {
    if !target_exists {
        Verdict::failed("target_window_missing")
    } else if is_foreground {
        Verdict::verified("foreground_matches_target")
    } else {
        Verdict::failed("foreground_mismatch")
    }
}

fn decide_window(action: WindowAction, probe: WindowProbe) -> Verdict {
    match action {
        WindowAction::Minimize => {
            if !probe.exists {
                Verdict::failed("target_window_missing")
            } else if probe.minimized {
                Verdict::verified("window_minimized")
            } else {
                Verdict::failed("window_not_minimized")
            }
        }
        WindowAction::Maximize => {
            if !probe.exists {
                Verdict::failed("target_window_missing")
            } else if probe.maximized {
                Verdict::verified("window_maximized")
            } else {
                Verdict::failed("window_not_maximized")
            }
        }
        WindowAction::Restore => {
            if !probe.exists {
                Verdict::failed("target_window_missing")
            } else if !probe.minimized && probe.visible {
                Verdict::verified("window_restored")
            } else {
                Verdict::failed("window_not_restored")
            }
        }
        WindowAction::Close => {
            if probe.exists {
                Verdict::unknown("close_pending")
            } else {
                Verdict::verified("window_closed")
            }
        }
    }
}

fn decide_click(
    before: Option<&FocusedControlInfo>,
    after: Option<&FocusedControlInfo>,
) -> Verdict {
    let Some(after) = after else {
        return Verdict::unknown("uia_focus_unavailable");
    };
    let changed = before.is_none_or(|prev| {
        prev.name != after.name || prev.control_type != after.control_type
    });
    if after.is_editable && changed {
        return Verdict::verified("uia_editable_focused");
    }
    if before.is_some() && changed {
        return Verdict::verified("uia_focus_changed");
    }
    Verdict::unknown("click_no_uia_focus_delta")
}

/// Strips Markdown formatting markers and collapses whitespace so rich-text
/// editors (Obsidian CodeMirror Live Preview, Notion, Chromium contenteditable)
/// don't trigger false `typed_text_not_in_field` errors when `**`/`###` disappear
/// from the UIA rendered text.
fn normalize_rich_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_space = true;
    for ch in raw.chars() {
        if matches!(ch, '#' | '*' | '_' | '`' | '~' | '>') {
            continue;
        }
        if ch.is_whitespace() {
            if !last_space {
                out.push(' ');
                last_space = true;
            }
        } else {
            for lc in ch.to_lowercase() {
                out.push(lc);
            }
            last_space = false;
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
fn decide_type_text(typed: &str, focused: Option<&FocusedControlInfo>) -> Verdict {
    decide_type_text_with_before(typed, None, focused)
}

fn decide_type_text_with_before(
    typed: &str,
    before_value: Option<&str>,
    focused: Option<&FocusedControlInfo>,
) -> Verdict {
    let needle = typed.trim();
    if needle.is_empty() {
        return Verdict::unknown("empty_typed_text");
    }
    let Some(info) = focused else {
        return Verdict::unknown("uia_focus_unavailable");
    };
    if info.is_password {
        // Never inspect password values; confirm only that focus is in a password input.
        return Verdict::verified("password_field_focused_redacted");
    }
    if !info.is_editable {
        return Verdict::failed("focus_not_editable");
    }
    let Some(val) = info.value_preview.as_deref() else {
        return Verdict::unknown("editable_focused_no_value_pattern");
    };
    // Freefall `readback.py::judge_text`: catch doubled typing in single-line Edit
    // controls ("foo" -> "foofoo") instead of falsely confirming `.contains("foo")`.
    let is_single_line_edit = info.control_type.eq_ignore_ascii_case("edit") && !needle.contains('\n');
    if is_single_line_edit && needle.chars().count() >= 3 {
        let doubled = format!("{needle}{needle}");
        let already_doubled = before_value.is_some_and(|b| b.contains(&doubled));
        if !already_doubled && val.contains(&doubled) {
            return Verdict::failed("typed_text_doubled");
        }
    }
    // Match full trimmed text, its prefix (Chromium UIA often truncates long prompts
    // past ~80 chars), or its last 32 chars (handles scrolled multiline inputs).
    let head: String = needle.chars().take(28).collect();
    let tail: String = needle.chars().rev().take(32).collect::<String>().chars().rev().collect();
    if val.contains(needle)
        || (head.chars().count() >= 8 && val.contains(&head))
        || (!tail.is_empty() && val.contains(&tail))
    {
        return Verdict::verified("uia_value_confirmed");
    }
    // Check Markdown-stripped / whitespace-normalized prefix, last non-empty line, or tail.
    let norm_val = normalize_rich_text(val);
    let norm_head: String = normalize_rich_text(needle).chars().take(24).collect();
    let last_line = needle
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or(needle);
    let norm_line = normalize_rich_text(last_line);
    let norm_tail: String = norm_line
        .chars()
        .rev()
        .take(20)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if !norm_val.is_empty()
        && ((!norm_line.is_empty() && norm_val.contains(&norm_line))
            || (norm_head.chars().count() >= 8 && norm_val.contains(&norm_head))
            || (norm_tail.chars().count() >= 6 && norm_val.contains(&norm_tail)))
    {
        return Verdict::verified("uia_value_confirmed_normalized");
    }
    // Rich-text / Electron / Chromium contenteditable editors (`Document` or browser
    // `Edit` controls with empty/placeholder ValuePattern like Gemini/ChatGPT rich-textarea)
    // often return empty or truncated ValuePattern. Return `unknown` instead of false-failing
    // so `desktop_act` verifies visually via `verify_typed_text_rendered` / `screen_changed`.
    let is_rich_doc = info.control_type.eq_ignore_ascii_case("document");
    if is_rich_doc {
        if before_value.is_some_and(|b| b != val) {
            return Verdict::verified("uia_rich_editor_value_changed");
        }
        return Verdict::unknown("rich_editor_uia_unverifiable");
    }
    // If UIA reports that a non-Document editable control's value genuinely changed
    // to non-empty text (e.g. a rich browser input normalizing pasted prompts), trust it.
    if before_value.is_some_and(|b| b != val) && !val.trim().is_empty() {
        return Verdict::verified("uia_value_changed");
    }
    if val.trim().is_empty() && needle.chars().count() >= 12 {
        return Verdict::unknown("editable_empty_uia_value_pattern");
    }
    Verdict::failed("typed_text_not_in_field")
}

fn decide_cursor(expected: (i32, i32), actual: (i32, i32)) -> Verdict {
    let dx = (actual.0 - expected.0) as f64;
    let dy = (actual.1 - expected.1) as f64;
    if dx.hypot(dy) <= CURSOR_TOLERANCE_PX {
        Verdict::verified("cursor_at_target")
    } else {
        Verdict::failed("cursor_mismatch")
    }
}

fn decide_launch(launched: Option<&str>, pid: Option<u64>, probe: LaunchProbe) -> Verdict {
    let Some(launched) = launched else {
        return Verdict::unknown("launch_target_missing");
    };
    if is_shortcut_target(launched) {
        return Verdict::unknown("shortcut_launch_unverifiable");
    }
    if pid.filter(|p| *p != 0).is_none() {
        return Verdict::unknown("launch_pid_missing");
    }
    match probe {
        LaunchProbe::RunningIdentified => Verdict::verified("process_running"),
        LaunchProbe::RunningUnidentified => Verdict::unknown("process_identity_unavailable"),
        LaunchProbe::Mismatch => Verdict::failed("process_identity_mismatch"),
        LaunchProbe::Exited => Verdict::failed("process_exited"),
        LaunchProbe::Unavailable => Verdict::unknown("process_probe_unavailable"),
    }
}

fn decide_recycle(path_still_exists: bool) -> Verdict {
    if path_still_exists {
        Verdict::failed("file_still_exists")
    } else {
        Verdict::verified("file_removed")
    }
}

fn is_shortcut_target(launched: &str) -> bool {
    let lower = launched.to_ascii_lowercase();
    lower.ends_with(".lnk") || lower.ends_with(".url")
}

fn basename(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

fn final_gui_position(steps: &[GuiStep]) -> Option<(i32, i32)> {
    let mut position = None;
    for step in steps {
        match step {
            GuiStep::Move { x, y } => position = Some((*x, *y)),
            GuiStep::Wait { .. } => {}
            _ => return None,
        }
    }
    position
}

#[cfg(windows)]
fn probe_window(raw: isize) -> Option<WindowProbe> {
    use windows_sys::Win32::UI::WindowsAndMessaging as wam;
    let hwnd = raw as Hwnd;
    unsafe {
        if wam::IsWindow(hwnd) == 0 {
            return Some(WindowProbe {
                exists: false,
                minimized: false,
                maximized: false,
                visible: false,
            });
        }
        Some(WindowProbe {
            exists: true,
            minimized: wam::IsIconic(hwnd) != 0,
            maximized: wam::IsZoomed(hwnd) != 0,
            visible: wam::IsWindowVisible(hwnd) != 0,
        })
    }
}

#[cfg(not(windows))]
fn probe_window(_raw: isize) -> Option<WindowProbe> {
    None
}

#[cfg(windows)]
fn probe_foreground(raw: isize) -> Option<bool> {
    use windows_sys::Win32::UI::WindowsAndMessaging as wam;
    let hwnd = raw as Hwnd;
    unsafe { Some(wam::GetForegroundWindow() == hwnd) }
}

#[cfg(not(windows))]
fn probe_foreground(_raw: isize) -> Option<bool> {
    None
}

#[cfg(windows)]
fn probe_cursor() -> Option<(i32, i32)> {
    let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
    let ok = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt) };
    (ok != 0).then_some((pt.x, pt.y))
}

#[cfg(not(windows))]
fn probe_cursor() -> Option<(i32, i32)> {
    None
}

#[cfg(windows)]
fn probe_launch(pid: u32, launched: &str) -> LaunchProbe {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::System::Threading as th;
    let handle = unsafe { th::OpenProcess(th::PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return if unsafe { GetLastError() } == ERROR_ACCESS_DENIED {
            LaunchProbe::Unavailable
        } else {
            LaunchProbe::Exited
        };
    }
    let mut code: u32 = 0;
    let queried = unsafe { th::GetExitCodeProcess(handle, &mut code) };
    if queried == 0 {
        unsafe { CloseHandle(handle) };
        return LaunchProbe::Unavailable;
    }
    if code != STILL_ACTIVE {
        unsafe { CloseHandle(handle) };
        return LaunchProbe::Exited;
    }
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    let ok = unsafe { th::QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) };
    unsafe { CloseHandle(handle) };
    if ok == 0 || len == 0 {
        return LaunchProbe::Unavailable;
    }
    let image = String::from_utf16_lossy(&buf[..len as usize]);
    if basename(&image).eq_ignore_ascii_case(basename(launched)) {
        LaunchProbe::RunningIdentified
    } else {
        LaunchProbe::Mismatch
    }
}

#[cfg(not(windows))]
fn probe_launch(_pid: u32, _launched: &str) -> LaunchProbe {
    LaunchProbe::Unavailable
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe(exists: bool, minimized: bool, maximized: bool, visible: bool) -> WindowProbe {
        WindowProbe { exists, minimized, maximized, visible }
    }

    #[test]
    fn shell_readback_overrides_exited_launcher_not_the_other_way_around() {
        let mut result = json!({
            "ok": true, "launched": "explorer.exe", "pid": 0, "exitCode": 1,
            "verified": true, "matchedFolder": "D:\\session logs", "verification":"explorer_shell_state"
        });
        Expectation { kind: ExpectKind::Launch }.check(&mut result);
        assert_eq!(result["verification"], "verified");
        assert_eq!(result["verificationReason"], "explorer_shell_state");
        assert_eq!(result["ok"], true);
    }

    #[test]
    fn focus_requires_target_in_foreground() {
        assert_eq!(decide_foreground(true, true), Verdict::verified("foreground_matches_target"));
        assert_eq!(decide_foreground(true, false), Verdict::failed("foreground_mismatch"));
        assert_eq!(decide_foreground(false, false), Verdict::failed("target_window_missing"));
    }

    #[test]
    fn window_actions_verify_observed_state() {
        let normal = probe(true, false, false, true);
        let minimized = probe(true, true, false, true);
        let maximized = probe(true, false, true, true);
        let hidden = probe(true, false, false, false);
        let gone = probe(false, false, false, false);

        assert_eq!(decide_window(WindowAction::Minimize, minimized), Verdict::verified("window_minimized"));
        assert_eq!(decide_window(WindowAction::Minimize, normal), Verdict::failed("window_not_minimized"));
        assert_eq!(decide_window(WindowAction::Minimize, gone), Verdict::failed("target_window_missing"));

        assert_eq!(decide_window(WindowAction::Maximize, maximized), Verdict::verified("window_maximized"));
        assert_eq!(decide_window(WindowAction::Maximize, normal), Verdict::failed("window_not_maximized"));

        assert_eq!(decide_window(WindowAction::Restore, normal), Verdict::verified("window_restored"));
        assert_eq!(decide_window(WindowAction::Restore, hidden), Verdict::failed("window_not_restored"));
        assert_eq!(decide_window(WindowAction::Restore, minimized), Verdict::failed("window_not_restored"));

        assert_eq!(decide_window(WindowAction::Close, gone), Verdict::verified("window_closed"));
        assert_eq!(decide_window(WindowAction::Close, normal), Verdict::unknown("close_pending"));
    }

    #[test]
    fn cursor_is_verified_within_tolerance_only() {
        assert_eq!(decide_cursor((100, 100), (100, 100)), Verdict::verified("cursor_at_target"));
        assert_eq!(decide_cursor((100, 100), (104, 100)), Verdict::verified("cursor_at_target"));
        assert_eq!(decide_cursor((100, 100), (101, 103)), Verdict::verified("cursor_at_target"));
        assert_eq!(decide_cursor((100, 100), (105, 100)), Verdict::failed("cursor_mismatch"));
        assert_eq!(decide_cursor((100, 100), (100, 96)), Verdict::verified("cursor_at_target"));
    }

    #[test]
    fn grid_pixel_matches_monitor_rect_and_offset() {
        let rect = MonitorRect { x: 1920, y: -200, w: 2560, h: 1440, scale: 1.0 };
        assert_eq!(grid_pixel(0, 0, &rect), (1920, -200));
        assert_eq!(grid_pixel(500, 500, &rect), (3200, 520));
        assert_eq!(grid_pixel(1000, 1000, &rect), (4480, 1240));
        assert_eq!(grid_pixel(-50, 2000, &rect), (1920, 1240));
    }

    #[test]
    fn final_gui_position_uses_last_positioning_step() {
        let steps = vec![
            GuiStep::Move { x: 100, y: 200 },
            GuiStep::Click { x: 300, y: 400, button: crate::live::os::Button::Left, count: 1 },
            GuiStep::Wait { ms: 100 },
            GuiStep::Label { x: 1, y: 1, text: "x".into() },
        ];
        assert_eq!(final_gui_position(&steps), None);
        assert_eq!(final_gui_position(&steps[..1]), Some((100, 200)));

        let scroll_pos = vec![
            GuiStep::Move { x: 100, y: 200 },
            GuiStep::Scroll { dx: 0, dy: -3, x: Some(700), y: Some(800) },
            GuiStep::Type { text: "abc".into() },
        ];
        assert_eq!(final_gui_position(&scroll_pos), None);

        let passive = vec![
            GuiStep::Wait { ms: 50 },
            GuiStep::Type { text: "abc".into() },
            GuiStep::Press { keys: vec!["Enter".into()] },
        ];
        assert_eq!(final_gui_position(&passive), None);

        let relative_scroll = vec![GuiStep::Scroll { dx: 0, dy: 1, x: None, y: None }];
        assert_eq!(final_gui_position(&relative_scroll), None);
    }

    #[test]
    fn launch_requires_live_matching_process() {
        assert_eq!(
            decide_launch(None, Some(10), LaunchProbe::RunningIdentified),
            Verdict::unknown("launch_target_missing")
        );
        assert_eq!(
            decide_launch(Some("C:\\apps\\thing.lnk"), Some(10), LaunchProbe::RunningIdentified),
            Verdict::unknown("shortcut_launch_unverifiable")
        );
        assert_eq!(
            decide_launch(Some("C:\\apps\\thing.exe"), None, LaunchProbe::RunningIdentified),
            Verdict::unknown("launch_pid_missing")
        );
        assert_eq!(
            decide_launch(Some("C:\\apps\\thing.exe"), Some(10), LaunchProbe::RunningIdentified),
            Verdict::verified("process_running")
        );
        assert_eq!(
            decide_launch(Some("C:\\apps\\thing.exe"), Some(10), LaunchProbe::RunningUnidentified),
            Verdict::unknown("process_identity_unavailable")
        );
        assert_eq!(
            decide_launch(Some("C:\\apps\\thing.exe"), Some(10), LaunchProbe::Mismatch),
            Verdict::failed("process_identity_mismatch")
        );
        assert_eq!(
            decide_launch(Some("C:\\apps\\thing.exe"), Some(10), LaunchProbe::Exited),
            Verdict::failed("process_exited")
        );
        assert_eq!(
            decide_launch(Some("C:\\apps\\thing.exe"), Some(10), LaunchProbe::Unavailable),
            Verdict::unknown("process_probe_unavailable")
        );
    }

    #[test]
    fn basename_handles_windows_and_forward_slashes() {
        assert_eq!(basename("C:\\Program Files\\App\\app.exe"), "app.exe");
        assert_eq!(basename("C:/Apps/app.exe"), "app.exe");
        assert_eq!(basename("app.exe"), "app.exe");
    }

    #[test]
    fn recycle_verifies_absence() {
        assert_eq!(decide_recycle(false), Verdict::verified("file_removed"));
        assert_eq!(decide_recycle(true), Verdict::failed("file_still_exists"));
    }

    #[test]
    fn check_unknown_preserves_ok_and_reports_reason() {
        {
            let ok = true;
            let mut result = json!({ "ok": ok, "keep": 1 });
            Expectation { kind: ExpectKind::Unverifiable { reason: "no_postcondition_check" } }
                .check(&mut result);
            assert_eq!(result["ok"], json!(ok));
            assert_eq!(result["verification"], json!("unknown"));
            assert_eq!(result["verificationReason"], json!("no_postcondition_check"));
            assert_eq!(result["keep"], json!(1));
        }
    }

    #[test]
    fn check_missing_target_is_unknown_without_failing_ok() {
        let mut result = json!({ "ok": true });
        Expectation { kind: ExpectKind::Focus { target: None } }.check(&mut result);
        assert_eq!(result["ok"], json!(true));
        assert_eq!(result["verification"], json!("unknown"));
        assert_eq!(result["verificationReason"], json!("target_not_resolved_before_action"));
    }

    #[test]
    fn check_recycle_failure_flips_ok_false() {
        let path = std::env::temp_dir().join(format!("tempo_verify_test_{}.tmp", std::process::id()));
        std::fs::write(&path, b"x").unwrap();
        let mut result = json!({ "ok": true });
        Expectation { kind: ExpectKind::Recycle { path: path.to_string_lossy().into_owned() } }
            .check(&mut result);
        let _ = std::fs::remove_file(&path);
        assert_eq!(result["ok"], json!(false));
        assert_eq!(result["verification"], json!("failed"));
        assert_eq!(result["verificationReason"], json!("file_still_exists"));
    }

    #[test]
    fn check_recycle_success_marks_verified_and_keeps_ok() {
        let path = std::env::temp_dir().join(format!("tempo_verify_absent_{}.tmp", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let mut result = json!({ "ok": true });
        Expectation { kind: ExpectKind::Recycle { path: path.to_string_lossy().into_owned() } }
            .check(&mut result);
        assert_eq!(result["ok"], json!(true));
        assert_eq!(result["verification"], json!("verified"));
        assert_eq!(result["verificationReason"], json!("file_removed"));
    }

    #[test]
    fn check_action_failure_is_failed_without_probe() {
        let mut result = json!({ "ok": false, "error": "window_not_found" });
        Expectation { kind: ExpectKind::Focus { target: None } }.check(&mut result);
        assert_eq!(result["ok"], json!(false));
        assert_eq!(result["verification"], json!("failed"));
        assert_eq!(result["verificationReason"], json!("action_failed"));
        assert_eq!(result["error"], json!("window_not_found"));
    }

    #[test]
    fn check_shortcut_launch_is_unknown_without_probe() {
        let mut result = json!({ "ok": true, "pid": 123, "launched": "C:\\Links\\App.lnk" });
        Expectation { kind: ExpectKind::Launch }.check(&mut result);
        assert_eq!(result["ok"], json!(true));
        assert_eq!(result["verification"], json!("unknown"));
        assert_eq!(result["verificationReason"], json!("shortcut_launch_unverifiable"));
    }

    #[test]
    fn check_missing_launch_fields_is_unknown() {
        let mut no_launched = json!({ "ok": true, "pid": 123 });
        Expectation { kind: ExpectKind::Launch }.check(&mut no_launched);
        assert_eq!(no_launched["verification"], json!("unknown"));
        assert_eq!(no_launched["verificationReason"], json!("launch_target_missing"));

        let mut no_pid = json!({ "ok": true, "launched": "C:\\Apps\\app.exe" });
        Expectation { kind: ExpectKind::Launch }.check(&mut no_pid);
        assert_eq!(no_pid["verification"], json!("unknown"));
        assert_eq!(no_pid["verificationReason"], json!("launch_pid_missing"));
    }

    #[test]
    fn type_text_verifies_uia_value_rejects_non_editable_and_redacts_passwords() {
        let edit_ok = FocusedControlInfo {
            name: "Address line 1".into(),
            control_type: "Edit".into(),
            is_editable: true,
            is_password: false,
            value_preview: Some("123 Main St".into()),
        };
        assert_eq!(
            decide_type_text("123 Main St", Some(&edit_ok)),
            Verdict::verified("uia_value_confirmed")
        );
        assert_eq!(
            decide_type_text("Different Text", Some(&edit_ok)),
            Verdict::failed("typed_text_not_in_field")
        );

        let button = FocusedControlInfo {
            name: "Submit".into(),
            control_type: "Button".into(),
            is_editable: false,
            is_password: false,
            value_preview: None,
        };
        assert_eq!(
            decide_type_text("hello", Some(&button)),
            Verdict::failed("focus_not_editable")
        );

        let pwd = FocusedControlInfo {
            name: "Password".into(),
            control_type: "Edit".into(),
            is_editable: true,
            is_password: true,
            value_preview: None,
        };
        assert_eq!(
            decide_type_text("s3cr3t", Some(&pwd)),
            Verdict::verified("password_field_focused_redacted")
        );

        // Obsidian / Electron CodeMirror Document renders Markdown without ** / ###
        // and may truncate ValuePattern: must not false-fail with typed_text_not_in_field.
        let obsidian_doc = FocusedControlInfo {
            name: "Obsidian Editor".into(),
            control_type: "Document".into(),
            is_editable: true,
            is_password: false,
            value_preview: Some("Схема распределения бюджета и ролей Человек с ИП (Россия): 10% от оборота.".into()),
        };
        assert_eq!(
            decide_type_text_with_before(
                "### Схема распределения бюджета и ролей\n- **Человек с ИП (Россия)**: 10% от оборота.",
                None,
                Some(&obsidian_doc)
            ),
            Verdict::verified("uia_value_confirmed_normalized")
        );
        let obsidian_truncated = FocusedControlInfo {
            name: "Obsidian Editor".into(),
            control_type: "Document".into(),
            is_editable: true,
            is_password: false,
            value_preview: Some("Старое начало документа...".into()),
        };
        assert_eq!(
            decide_type_text_with_before("Новый параграф", Some("Старое"), Some(&obsidian_truncated)),
            Verdict::verified("uia_rich_editor_value_changed")
        );
        assert_eq!(
            decide_type_text_with_before("Новый параграф", Some("Старое начало документа..."), Some(&obsidian_truncated)),
            Verdict::unknown("rich_editor_uia_unverifiable")
        );
    }

    #[test]
    fn click_verifies_focus_change_or_editable_landing() {
        let before = FocusedControlInfo {
            name: "Window".into(),
            control_type: "Control".into(),
            is_editable: false,
            is_password: false,
            value_preview: None,
        };
        let after_edit = FocusedControlInfo {
            name: "Search".into(),
            control_type: "Edit".into(),
            is_editable: true,
            is_password: false,
            value_preview: Some(String::new()),
        };
        assert_eq!(
            decide_click(Some(&before), Some(&after_edit)),
            Verdict::verified("uia_editable_focused")
        );
        let after_tab = FocusedControlInfo {
            name: "Settings Tab".into(),
            control_type: "TabItem".into(),
            is_editable: false,
            is_password: false,
            value_preview: None,
        };
        assert_eq!(
            decide_click(Some(&before), Some(&after_tab)),
            Verdict::verified("uia_focus_changed")
        );
        assert_eq!(
            decide_click(Some(&before), Some(&before)),
            Verdict::unknown("click_no_uia_focus_delta")
        );
        assert_eq!(
            decide_click(Some(&after_edit), Some(&after_edit)),
            Verdict::unknown("click_no_uia_focus_delta")
        );
    }
}
