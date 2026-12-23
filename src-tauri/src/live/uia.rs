//! Native Windows UI Automation (`IUIAutomation`) tree reader & coordinate grounding.
//!
//! Tier-0 grounding before OCR and Vision LLMs: inspects the foreground window's
//! accessibility tree in < 50 ms for $0, locating buttons, inputs, tabs, links,
//! and icon-only controls by their accessible `Name` / `AutomationId` with exact
//! `[0..1000]` monitor-relative coordinates.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::grounding::{normalize_target, GroundedPoint};
use super::vision::MonitorRect;

const MAX_UIA_NODES: usize = 120;
const MAX_UIA_DEPTH: usize = 6;
const UIA_BUDGET: Duration = Duration::from_millis(380);

static UIA_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct UiaInFlight(&'static AtomicBool);

impl UiaInFlight {
    fn try_acquire() -> Option<Self> {
        UIA_IN_FLIGHT
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self(&UIA_IN_FLIGHT))
    }
}

impl Drop for UiaInFlight {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaControlNode {
    pub name: String,
    pub control_type: String,
    pub automation_id: String,
    /// Center point + size normalized to `[0..1000]` relative to the monitor.
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaTreeSnapshot {
    pub window_title: String,
    pub count: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
    pub controls: Vec<UiaControlNode>,
}

/// Maps a Win32 UIA control type ID to a readable short name.
pub fn control_type_label(id: i32) -> &'static str {
    match id {
        50000 => "Button",
        50002 => "CheckBox",
        50003 => "ComboBox",
        50004 => "Edit",
        50005 => "Hyperlink",
        50007 => "ListItem",
        50011 => "MenuItem",
        50013 => "RadioButton",
        50019 => "TabItem",
        50020 => "Text",
        50024 => "TreeItem",
        50030 => "Document",
        50031 => "SplitButton",
        _ => "Control",
    }
}

/// True for interactive control types worth surfacing to the agent.
pub fn is_interactive_control_type(id: i32) -> bool {
    matches!(
        id,
        50000 | 50002 | 50003 | 50004 | 50005 | 50007 | 50011 | 50013 | 50019 | 50024 | 50031
    )
}

/// Converts a physical screen bounding rect `(left, top, right, bottom)` into
/// `[0..1000]` monitor-relative center + dimensions.
pub fn rect_to_monitor_grid(
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    mon: &MonitorRect,
) -> Option<GroundedPoint> {
    if mon.w == 0 || mon.h == 0 || right <= left || bottom <= top {
        return None;
    }
    let rel_l = left - mon.x;
    let rel_t = top - mon.y;
    let rel_r = right - mon.x;
    let rel_b = bottom - mon.y;
    if rel_r <= 0 || rel_b <= 0 || rel_l >= mon.w as i32 || rel_t >= mon.h as i32 {
        return None;
    }
    let cx = (((rel_l + rel_r) as f64) * 500.0 / (mon.w as f64)).round() as i32;
    let cy = (((rel_t + rel_b) as f64) * 500.0 / (mon.h as f64)).round() as i32;
    let gw = (((rel_r - rel_l) as f64) * 1000.0 / (mon.w as f64)).round() as i32;
    let gh = (((rel_b - rel_t) as f64) * 1000.0 / (mon.h as f64)).round() as i32;
    if (0..=1000).contains(&cx) && (0..=1000).contains(&cy) {
        Some(GroundedPoint {
            x: cx,
            y: cy,
            w: gw.clamp(1, 1000),
            h: gh.clamp(1, 1000),
        })
    } else {
        None
    }
}

/// Pure matcher over UIA controls.
/// Safety invariant: returns a coordinate ONLY on an unambiguous single match
/// (exact normalized name/automationId first, then unique partial match for >=3 chars).
pub fn match_uia_target<'a>(
    controls: &'a [UiaControlNode],
    target: &str,
) -> Option<&'a UiaControlNode> {
    let needle = normalize_target(target);
    if needle.chars().count() < 2 {
        return None;
    }

    let exact: Vec<&UiaControlNode> = controls
        .iter()
        .filter(|c| {
            normalize_target(&c.name) == needle
                || (!c.automation_id.is_empty() && normalize_target(&c.automation_id) == needle)
        })
        .collect();
    if exact.len() == 1 {
        return Some(exact[0]);
    }
    if exact.len() > 1 {
        return None;
    }

    if needle.chars().count() >= 3 {
        let partial: Vec<&UiaControlNode> = controls
            .iter()
            .filter(|c| {
                let n = normalize_target(&c.name);
                !n.is_empty() && n.contains(&needle)
            })
            .collect();
        if partial.len() == 1 {
            return Some(partial[0]);
        }
    }

    None
}

/// Resolves the monitor containing the foreground window (or primary fallback).
fn monitor_for_hwnd_or_primary(mon_override: Option<MonitorRect>) -> MonitorRect {
    if let Some(m) = mon_override {
        return m;
    }
    if let Ok(monitors) = xcap::Monitor::all() {
        if let Some(m) = monitors
            .iter()
            .find(|m| m.is_primary().unwrap_or(false))
            .or_else(|| monitors.first())
        {
            return MonitorRect {
                x: m.x().unwrap_or(0),
                y: m.y().unwrap_or(0),
                w: m.width().unwrap_or(1920),
                h: m.height().unwrap_or(1080),
                scale: m.scale_factor().unwrap_or(1.0),
            };
        }
    }
    MonitorRect {
        x: 0,
        y: 0,
        w: 1920,
        h: 1080,
        scale: 1.0,
    }
}

/// Captures interactive controls from the foreground window via Windows UI Automation.
#[cfg(windows)]
pub fn inspect_foreground_uia(
    mon_override: Option<MonitorRect>,
    max_nodes: Option<usize>,
) -> Result<UiaTreeSnapshot, String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker,
    };

    let started = Instant::now();
    let fg_raw = unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    if fg_raw.is_null() {
        return Err("no_foreground_window".into());
    }
    let mon = monitor_for_hwnd_or_primary(mon_override);
    let limit = max_nodes.unwrap_or(MAX_UIA_NODES).clamp(10, 250);

    unsafe {
        let hr_init = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = hr_init.is_ok();

        let result = (|| -> Result<UiaTreeSnapshot, String> {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("uia_create_failed: {e}"))?;
            let root: IUIAutomationElement = automation
                .ElementFromHandle(HWND(fg_raw))
                .map_err(|e| format!("uia_element_from_handle: {e}"))?;
            let window_title = root
                .CurrentName()
                .map(|b| b.to_string())
                .unwrap_or_default();
            let walker: IUIAutomationTreeWalker = automation
                .ControlViewWalker()
                .map_err(|e| format!("uia_walker_failed: {e}"))?;

            let mut controls: Vec<UiaControlNode> = Vec::new();
            let mut truncated = false;
            let mut stack: Vec<(IUIAutomationElement, usize)> = vec![(root, 0)];

            while let Some((elem, depth)) = stack.pop() {
                if controls.len() >= limit || started.elapsed() >= UIA_BUDGET {
                    truncated = true;
                    break;
                }

                if depth > 0 {
                    let offscreen = elem.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false);
                    if !offscreen {
                        let ct = elem.CurrentControlType().map(|c| c.0).unwrap_or(0);
                        let name = elem
                            .CurrentName()
                            .map(|b| b.to_string())
                            .unwrap_or_default();
                        let name_trimmed = name.trim();
                        let auto_id = elem
                            .CurrentAutomationId()
                            .map(|b| b.to_string())
                            .unwrap_or_default();
                        let auto_trimmed = auto_id.trim();

                        if is_interactive_control_type(ct)
                            && (!name_trimmed.is_empty() || !auto_trimmed.is_empty())
                        {
                            if let Ok(rect) = elem.CurrentBoundingRectangle() {
                                if let Some(pt) = rect_to_monitor_grid(
                                    rect.left,
                                    rect.top,
                                    rect.right,
                                    rect.bottom,
                                    &mon,
                                ) {
                                    controls.push(UiaControlNode {
                                        name: name_trimmed.chars().take(120).collect(),
                                        control_type: control_type_label(ct).to_string(),
                                        automation_id: auto_trimmed.chars().take(80).collect(),
                                        x: pt.x,
                                        y: pt.y,
                                        w: pt.w,
                                        h: pt.h,
                                    });
                                }
                            }
                        }
                    }
                }

                if depth < MAX_UIA_DEPTH {
                    if let Ok(mut child) = walker.GetFirstChildElement(&elem) {
                        let mut siblings = Vec::new();
                        let mut sib_count = 0usize;
                        loop {
                            siblings.push(child.clone());
                            sib_count += 1;
                            if sib_count >= 60 || started.elapsed() >= UIA_BUDGET {
                                break;
                            }
                            match walker.GetNextSiblingElement(&child) {
                                Ok(next) => child = next,
                                Err(_) => break,
                            }
                        }
                        for s in siblings.into_iter().rev() {
                            stack.push((s, depth + 1));
                        }
                    }
                }
            }

            Ok(UiaTreeSnapshot {
                window_title,
                count: controls.len(),
                truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                controls,
            })
        })();

        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(windows))]
pub fn inspect_foreground_uia(
    _mon_override: Option<MonitorRect>,
    _max_nodes: Option<usize>,
) -> Result<UiaTreeSnapshot, String> {
    Err("uia_windows_only".into())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusedControlInfo {
    pub name: String,
    pub control_type: String,
    pub is_editable: bool,
    pub is_password: bool,
    /// Bounded value preview read via UIA `ValuePattern` — ALWAYS `None` when `is_password == true`.
    pub value_preview: Option<String>,
}

/// True for UIA control types that accept keyboard text entry.
pub fn is_editable_control_type(id: i32) -> bool {
    matches!(id, 50003 | 50004 | 50030) // ComboBox, Edit, Document
}

/// Inspects the currently focused Windows UIA element and (if non-password & supported)
/// reads back its `ValuePattern` value for closed-loop typing verification.
#[cfg(windows)]
pub fn inspect_focused_control() -> Option<FocusedControlInfo> {
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationValuePattern, UIA_ValuePatternId,
    };

    unsafe {
        let hr_init = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = hr_init.is_ok();
        let result = (|| -> Option<FocusedControlInfo> {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
            let elem = automation.GetFocusedElement().ok()?;
            let ct = elem.CurrentControlType().map(|c| c.0).unwrap_or(0);
            let name = elem
                .CurrentName()
                .map(|b| b.to_string())
                .unwrap_or_default()
                .trim()
                .chars()
                .take(120)
                .collect::<String>();
            let is_password = elem.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false);
            let mut is_editable = is_editable_control_type(ct);
            let mut value_preview: Option<String> = None;

            if !is_password {
                if let Ok(vp) = elem.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                    let read_only = vp.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(false);
                    if !read_only {
                        is_editable = true;
                    }
                    if let Ok(val) = vp.CurrentValue() {
                        let s = val.to_string();
                        value_preview = Some(s.chars().take(400).collect());
                    }
                }
            }

            Some(FocusedControlInfo {
                name,
                control_type: control_type_label(ct).to_string(),
                is_editable,
                is_password,
                value_preview,
            })
        })();
        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(windows))]
pub fn inspect_focused_control() -> Option<FocusedControlInfo> {
    None
}

/// Async bounded wrapper that attempts to locate a named control via UIA first
/// (< 50 ms typical, 450 ms hard timeout, $0).
pub async fn locate_control_via_uia(
    mon_override: Option<MonitorRect>,
    target: String,
) -> Option<UiaControlNode> {
    let slot = UiaInFlight::try_acquire()?;
    let task = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let snap = inspect_foreground_uia(mon_override, Some(MAX_UIA_NODES)).ok()?;
        match_uia_target(&snap.controls, &target).cloned()
    });
    match tokio::time::timeout(Duration::from_millis(450), task).await {
        Ok(Ok(node)) => node,
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(name: &str, ct: &str, auto_id: &str, x: i32, y: i32) -> UiaControlNode {
        UiaControlNode {
            name: name.into(),
            control_type: ct.into(),
            automation_id: auto_id.into(),
            x,
            y,
            w: 40,
            h: 24,
        }
    }

    #[test]
    fn rect_to_monitor_grid_maps_and_rejects_offscreen() {
        let mon = MonitorRect {
            x: 1920,
            y: 0,
            w: 1920,
            h: 1080,
            scale: 1.0,
        };
        let pt = rect_to_monitor_grid(2880 - 48, 540 - 27, 2880 + 48, 540 + 27, &mon).unwrap();
        assert_eq!(pt.x, 500);
        assert_eq!(pt.y, 500);
        // Entirely on another monitor
        assert_eq!(rect_to_monitor_grid(100, 100, 200, 140, &mon), None);
        // Zero-area rect rejected
        assert_eq!(rect_to_monitor_grid(2000, 100, 2000, 140, &mon), None);
    }

    #[test]
    fn match_uia_target_prefers_exact_and_rejects_ambiguous() {
        let controls = vec![
            node("Отправить", "Button", "send-btn", 820, 910),
            node("Mute microphone", "Button", "mute-mic", 410, 950),
            node("Close", "Button", "close-1", 980, 15),
            node("Close", "Button", "close-2", 620, 310),
        ];
        let ru = match_uia_target(&controls, "кнопку Отправить").unwrap();
        assert_eq!((ru.x, ru.y), (820, 910));

        let by_id = match_uia_target(&controls, "mute-mic").unwrap();
        assert_eq!((by_id.x, by_id.y), (410, 950));

        let partial = match_uia_target(&controls, "microphone").unwrap();
        assert_eq!((partial.x, partial.y), (410, 950));

        // Ambiguous duplicate button must return None
        assert_eq!(match_uia_target(&controls, "Close"), None);
    }

    #[test]
    fn match_uia_target_rejects_ambiguous_partial_and_short_needles() {
        let controls = vec![
            node("Microphone", "Button", "mic-1", 100, 100),
            node("Microphone settings", "Button", "mic-2", 200, 100),
            node("Save", "Button", "save-1", 300, 100),
            node("Save as", "Button", "save-as", 400, 100),
            node("Mute", "Button", "shared-id", 500, 100),
            node("Other", "Button", "shared-id", 600, 100),
        ];
        assert_eq!(match_uia_target(&controls, "micro"), None);
        assert_eq!(match_uia_target(&controls, "mi"), None);
        let exact = match_uia_target(&controls, "Save").unwrap();
        assert_eq!((exact.x, exact.y), (300, 100));
        assert_eq!(match_uia_target(&controls, "shared id"), None);
    }

    #[test]
    fn uia_in_flight_gate_is_single_slot() {
        let first = UiaInFlight::try_acquire().unwrap();
        assert!(UiaInFlight::try_acquire().is_none());
        drop(first);
        assert!(UiaInFlight::try_acquire().is_some());
    }
}
