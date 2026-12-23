use super::*;
use crate::live::{os, takeover::TakeoverGuard, LiveManager};
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use windows::Win32::UI::Accessibility::{
    IUIAutomation, IUIAutomationElement, IUIAutomationScrollItemPattern, IUIAutomationValuePattern,
    UIA_ScrollItemPatternId, UIA_ValuePatternId,
};
use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

#[derive(Clone)]
pub(crate) struct FillRequest {
    pub target: String,
    pub text: String,
    pub clear: bool,
    pub enter: bool,
    pub hwnd: isize,
    pub point: Option<(i32, i32)>,
    pub options: os::ExecuteOptions,
}

fn matches_value(actual: &str, expected: &str, clear: bool, before: Option<&str>) -> bool {
    if clear {
        actual == expected
            || (expected.contains('\n')
                && actual.replace("\r\n", "\n") == expected.replace("\r\n", "\n"))
    } else {
        !expected.is_empty() && before.is_some_and(|s| s != actual) && actual.contains(expected)
    }
}

fn focus_matches(automation: &IUIAutomation, element: &IUIAutomationElement) -> bool {
    unsafe {
        automation
            .GetFocusedElement()
            .and_then(|focused| automation.CompareElements(element, &focused))
            .is_ok_and(|same| same.as_bool())
    }
}

fn input_error(error: Value) -> String {
    error["reason"]
        .as_str()
        .or_else(|| error["error"].as_str())
        .unwrap_or("input_failed")
        .to_owned()
}

fn apply(
    request: &FillRequest,
    allowed: impl Fn() -> bool,
    register: impl Fn() -> Result<(), String>,
) -> Result<Value, String> {
    let opts = &request.options;
    let mut guard =
        TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
    let mut verified = None;
    let mut native = false;
    let started = Instant::now();
    let current = || {
        started.elapsed() < Duration::from_secs(5)
            && allowed()
            && unsafe { GetForegroundWindow() as isize == request.hwnd }
    };
    let mut handle = |automation: &IUIAutomation,
                      live: &IUIAutomationElement,
                      out: &mut UiaControlNode,
                      hwnd: isize|
     -> Result<(), String> {
        let check = |guard: &TakeoverGuard| -> Result<(), String> {
            if hwnd != request.hwnd || !current() {
                return Err("live_context_changed".into());
            }
            guard.check(false).map_err(|r| r.as_str().to_owned())?;
            unsafe {
                if !live.CurrentIsEnabled().is_ok_and(|v| v.as_bool()) {
                    return Err("field_disabled".into());
                }
                if !live.CurrentIsPassword().is_ok_and(|v| !v.as_bool()) {
                    return Err("password_field_protected".into());
                }
            }
            if !current() {
                return Err("live_context_changed".into());
            }
            Ok(())
        };
        let require_focus = |guard: &TakeoverGuard| -> Result<(), String> {
            check(guard)?;
            if !focus_matches(automation, live) {
                return Err("field_focus_lost".into());
            }
            Ok(())
        };
        check(&guard)?;
        guard.check(true).map_err(|r| r.as_str().to_owned())?;
        register()?;
        unsafe {
            if let Ok(scroll) =
                live.GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId)
            {
                let _ = scroll.ScrollIntoView();
            }
            check(&guard)?;
            if !focus_matches(automation, live) {
                let _ = live.SetFocus();
                for _ in 0..6 {
                    if focus_matches(automation, live) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            let pattern = live
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .ok();
            if pattern
                .as_ref()
                .is_some_and(|vp| !vp.CurrentIsReadOnly().is_ok_and(|b| !b.as_bool()))
            {
                return Err("field_read_only".into());
            }
            let read = || pattern.as_ref()?.CurrentValue().ok().map(|b| b.to_string());
            let before = read();
            if let Some(vp) = pattern.as_ref().filter(|_| request.clear && !request.enter) {
                check(&guard)?;
                if before.as_deref() == Some(request.text.as_str()) {
                    native = true;
                } else {
                    let result = vp.SetValue(&windows::core::BSTR::from(request.text.as_str()));
                    if result.is_err() && before.is_none() {
                        return Err("field_set_failed".into());
                    }
                    native = result.is_ok() || read() != before;
                }
            }
            if !native {
                if !focus_matches(automation, live) {
                    check(&guard)?;
                    let r = live
                        .CurrentBoundingRectangle()
                        .map_err(|_| "field_not_visible")?;
                    let (x, y) = compute_uia_click_point(
                        (r.left, r.top, r.right, r.bottom),
                        None,
                        None,
                        &out.control_type,
                        true,
                    )
                    .ok_or("field_not_visible")?;
                    let hit = || {
                        automation
                            .ElementFromPoint(windows::Win32::Foundation::POINT { x, y })
                            .and_then(|element| automation.CompareElements(live, &element))
                            .is_ok_and(|b| b.as_bool())
                    };
                    if !hit() {
                        return Err("field_obscured".into());
                    }
                    os::move_mouse_physical(x, y, opts, &mut guard).map_err(input_error)?;
                    check(&guard)?;
                    if !hit() {
                        return Err("field_obscured".into());
                    }
                    os::send_mouse_click_here(os::Button::Left, 1).map_err(|e| e.message)?;
                    for _ in 0..8 {
                        if focus_matches(automation, live) {
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(20));
                    }
                }
                require_focus(&guard)?;
                if !request.clear || before.as_deref() != Some(request.text.as_str()) {
                    if request.clear {
                        os::press_keys_native(&["CTRL".into(), "A".into()], &guard)
                            .map_err(input_error)?;
                        require_focus(&guard)?;
                        if request.text.is_empty() {
                            os::press_keys_native(&["BACKSPACE".into()], &guard)
                                .map_err(input_error)?;
                        }
                    }
                    if !request.text.is_empty() {
                        os::type_text_chunked(&request.text, &mut guard, || {
                            current() && focus_matches(automation, live)
                        })
                        .map_err(input_error)?;
                    }
                }
            }
            for i in 0..5 {
                if i > 0 {
                    std::thread::sleep(Duration::from_millis(30));
                }
                check(&guard)?;
                verified = read().map(|actual| {
                    matches_value(&actual, &request.text, request.clear, before.as_deref())
                });
                if verified != Some(false) {
                    break;
                }
            }
            if verified == Some(false) && request.clear && !native {
                require_focus(&guard)?;
                if let Some(vp) = &pattern {
                    if request.enter
                        && before.is_some()
                        && read() == before
                        && vp.CurrentIsReadOnly().is_ok_and(|v| !v.as_bool())
                    {
                        require_focus(&guard)?;
                        vp.SetValue(&windows::core::BSTR::from(request.text.as_str()))
                            .map_err(|_| "field_set_failed")?;
                        native = true;
                        verified = read().map(|s| matches_value(&s, &request.text, true, None));
                    }
                }
            }
            out.has_keyboard_focus = focus_matches(automation, live);
            if request.enter {
                if verified != Some(true) {
                    return Err("field_unverified_enter_blocked".into());
                }
                require_focus(&guard)?;
                os::press_keys_native(&["ENTER".into()], &guard).map_err(input_error)?;
            }
        }
        Ok(())
    };
    let (_, node) = collect_uia_snapshot_with_handles(
        None,
        None,
        Some((
            &request.target,
            UiaTargetAction::FocusForFill(&mut handle, request.point),
        )),
    )?;
    let node = node.ok_or("field_not_found")?;
    let mut result = json!({"ok":verified != Some(false), "verified":verified == Some(true), "fieldVerified":verified,
        "source":if native {"uia_value"} else {"uia_keyboard"}, "hasKeyboardFocus":node.has_keyboard_focus,
        "target":request.target, "automationId":node.automation_id, "enterSent":request.enter});
    if verified == Some(false) {
        result["error"] = json!("field_value_mismatch");
    }
    if verified.is_none() {
        result["verificationNote"] =
            json!("Input sent, field does not expose a readable value. Do not retry blindly.");
    }
    Ok(result)
}

pub(crate) fn fill_field(manager: &LiveManager, request: &FillRequest) -> Result<Value, String> {
    let epoch = request.options.expected_epoch;
    let _lease = manager.acquire_desktop(epoch)?;
    let allowed =
        || manager.check_desktop(epoch).is_ok() && manager.os_armed.load(Ordering::SeqCst);
    if !allowed() {
        return Err("os_not_armed".into());
    }
    if request.text.len() > 5000
        || request.text.contains('\0')
        || (!request.clear && request.text.is_empty())
    {
        return Err("invalid_field_text".into());
    }
    let fg = os::get_foreground_window_info().ok_or("no_foreground_window")?;
    if fg.hwnd != request.hwnd {
        return Err("focus_changed".into());
    }
    if os::is_sensitive_typing_window(&fg.process, &fg.title) {
        return Err("sensitive_window_refused".into());
    }
    if fg.kind.is_terminal() && (request.enter || request.text.contains(['\n', '\r'])) {
        return Err("terminal_confirm_required".into());
    }
    let register = || {
        use crate::live::takeover::DedupVerdict;
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hash = DefaultHasher::new();
        (
            request.hwnd,
            &request.target,
            &request.text,
            request.clear,
            request.enter,
        )
            .hash(&mut hash);
        match manager
            .action_dedup
            .lock()
            .unwrap()
            .check_and_record(&hash.finish().to_string(), Instant::now())
        {
            DedupVerdict::Allow => Ok(()),
            DedupVerdict::SkipDuplicate => Err("duplicate_action".into()),
            DedupVerdict::PauseLoop => Err("repeated_action_paused".into()),
        }
    };
    apply(
        request,
        || {
            allowed()
                && (request.point.is_none()
                    || *manager.vision_mode.read().unwrap()
                        == crate::live::vision::VisionMode::Continuous)
        },
        register,
    )
}

#[cfg(test)]
pub(super) fn fixture_fill(hwnd: isize, target: &str, text: &str) -> Result<Value, String> {
    let request = FillRequest {
        target: target.into(),
        text: text.into(),
        clear: true,
        enter: false,
        hwnd,
        point: None,
        options: os::ExecuteOptions::default(),
    };
    apply(&request, || true, || Ok(()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacement_requires_full_value_and_insertion_requires_change() {
        let text = "я".repeat(350);
        assert!(matches_value(&text, &text, true, None));
        assert!(!matches_value("prefix text", "text", true, None));
        assert!(!matches_value(
            "prefix text",
            "text",
            false,
            Some("prefix text")
        ));
        assert!(matches_value("prefix text", "text", false, Some("prefix ")));
        assert!(matches_value("", "", true, None));
        assert!(!matches_value(" ", "", true, None));
    }
}
