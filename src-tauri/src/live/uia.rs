//! Native Windows UI Automation (`IUIAutomation`) deep cached tree reader,
//! form-label pairing, and direct focus/grounding — inspired by Freefall's
//! `ElementFromHandleBuildCache` architecture.
//!
//! Tier-0 grounding before OCR and Vision LLMs: inspects the foreground window's
//! accessibility tree up to depth 32 in a single cached COM roundtrip for $0,
//! locating buttons, tabs, links, AND deeply nested web-form inputs (like
//! `Address line 1`) via `Name`, `AutomationId`, `HelpText` (placeholder),
//! `LabeledBy`, and geometric `<label>` -> `<input>` pairing.

use std::time::{Duration, Instant};

use serde::Serialize;

use super::grounding::{normalize_target, GroundedPoint};
use super::vision::MonitorRect;

const MAX_UIA_NODES: usize = 600;
const MAX_UIA_DEPTH: usize = 32;
const UIA_BUDGET: Duration = Duration::from_millis(800);
const MAX_VALUE_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiaControlNode {
    pub name: String,
    pub control_type: String,
    pub automation_id: String,
    /// Tooltip / HTML placeholder (`UIA_HelpTextPropertyId`).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub help_text: String,
    /// Associated `<label>` text (`UIA_LabeledByPropertyId` or geometric label pairing).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub labeled_by: String,
    /// Current field value for non-password Edit/ComboBox controls only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    pub is_enabled: bool,
    pub is_editable: bool,
    pub is_password: bool,
    /// Center point + size normalized to `[0..1000]` relative to the monitor.
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    /// True when Windows UIA reports this element currently holds keyboard focus.
    #[serde(default)]
    pub has_keyboard_focus: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UiaLabelNode {
    pub text: String,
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
        50015 => "Slider",
        50016 => "Spinner",
        50019 => "TabItem",
        50020 => "Text",
        50024 => "TreeItem",
        50029 => "DataItem",
        50030 => "Document",
        50031 => "SplitButton",
        _ => "Control",
    }
}

/// True for interactive control types worth surfacing to the agent.
pub fn is_interactive_control_type(id: i32) -> bool {
    matches!(
        id,
        50000 | 50002 | 50003 | 50004 | 50005 | 50007 | 50011 | 50013 | 50015 | 50016 | 50019 | 50024 | 50029 | 50031
    )
}

/// True for text-editable form controls (Edit / ComboBox).
pub fn is_editable_control_type(id: i32) -> bool {
    matches!(id, 50004 | 50003)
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

/// Geometrically pairs static `Text` labels (e.g. `<label>Address line 1</label>`)
/// positioned directly above or immediately to the left of editable form inputs
/// (`Edit` / `ComboBox`) when the input has no explicit accessible `labeled_by`.
pub fn pair_labels_to_inputs(controls: &mut [UiaControlNode], labels: &[UiaLabelNode]) {
    if labels.is_empty() {
        return;
    }
    for ctrl in controls.iter_mut() {
        if !ctrl.is_editable || !ctrl.labeled_by.is_empty() {
            continue;
        }
        let in_left = ctrl.x - ctrl.w / 2;
        let in_right = ctrl.x + ctrl.w / 2;
        let in_top = ctrl.y - ctrl.h / 2;

        let mut best: Option<(i32, &str)> = None;

        for lbl in labels {
            let trimmed = lbl.text.trim();
            if trimmed.len() < 2 || trimmed.len() > 80 {
                continue;
            }
            let lbl_left = lbl.x - lbl.w / 2;
            let lbl_right = lbl.x + lbl.w / 2;
            let lbl_bottom = lbl.y + lbl.h / 2;

            // Case 1: Label sits directly above the input (standard modern web form layout:
            // "Address line 1" above the text box).
            let dy_above = in_top - lbl_bottom;
            let horiz_overlap = lbl_left <= in_right && lbl_right >= in_left;
            let left_aligned = (lbl_left - in_left).abs() <= 90;
            if (-8..=65).contains(&dy_above) && (horiz_overlap || left_aligned) {
                let score = dy_above.max(0) * 2 + (lbl_left - in_left).abs();
                if best.is_none_or(|(b, _)| score < b) {
                    best = Some((score, trimmed));
                }
                continue;
            }

            // Case 2: Label sits immediately to the left of the input on the same row.
            let dy_row = (lbl.y - ctrl.y).abs();
            let dx_left = in_left - lbl_right;
            if dy_row <= 26 && (-8..=220).contains(&dx_left) {
                let score = 40 + dx_left.max(0) + dy_row * 3;
                if best.is_none_or(|(b, _)| score < b) {
                    best = Some((score, trimmed));
                }
            }
        }

        if let Some((_, matched_label)) = best {
            ctrl.labeled_by = matched_label.chars().take(120).collect();
        }
    }
}

fn candidate_labels(c: &UiaControlNode) -> [String; 4] {
    [
        normalize_target(&c.name),
        normalize_target(&c.labeled_by),
        normalize_target(&c.help_text),
        if c.automation_id.is_empty() {
            String::new()
        } else {
            normalize_target(&c.automation_id)
        },
    ]
}

fn matches_all_tokens(haystack: &str, needle_tokens: &[&str]) -> bool {
    if haystack.is_empty() || needle_tokens.is_empty() {
        return false;
    }
    let hay_tokens: Vec<&str> = haystack.split_whitespace().collect();
    needle_tokens
        .iter()
        .all(|nt| hay_tokens.iter().any(|ht| ht == nt || ht.starts_with(nt)))
}

fn node_area(c: &UiaControlNode) -> i64 {
    i64::from(c.w.max(1)) * i64::from(c.h.max(1))
}

fn pick_best_candidate<'a>(
    candidates: Vec<&'a UiaControlNode>,
    prefer_editable: bool,
) -> Option<&'a UiaControlNode> {
    if candidates.is_empty() {
        return None;
    }
    if candidates.len() == 1 {
        return Some(candidates[0]);
    }
    // Prefer enabled controls over disabled ones
    let enabled: Vec<&'a UiaControlNode> = candidates.iter().copied().filter(|c| c.is_enabled).collect();
    let mut pool = if !enabled.is_empty() { enabled } else { candidates };
    if pool.len() == 1 {
        return Some(pool[0]);
    }
    if prefer_editable {
        let editables: Vec<&'a UiaControlNode> =
            pool.iter().copied().filter(|c| c.is_editable).collect();
        if !editables.is_empty() {
            pool = editables;
        }
    }
    pool.sort_by_key(|c| {
        let not_edit_rank = i32::from(prefer_editable && c.control_type != "Edit");
        (not_edit_rank, node_area(c))
    });
    if pool.len() == 1 {
        return Some(pool[0]);
    }
    if prefer_editable && pool[0].is_editable {
        return Some(pool[0]);
    }
    let first_rank = (i32::from(!pool[0].is_enabled), node_area(pool[0]));
    let second_rank = (i32::from(!pool[1].is_enabled), node_area(pool[1]));
    if first_rank < second_rank {
        Some(pool[0])
    } else {
        None
    }
}

fn run_match_passes<'a>(
    pool: &[&'a UiaControlNode],
    needle: &str,
    needle_tokens: &[&str],
    prefer_editable: bool,
) -> Option<&'a UiaControlNode> {
    // Pass 1: exact normalized match against name / labeled_by / help_text / automation_id
    let exact: Vec<&'a UiaControlNode> = pool
        .iter()
        .copied()
        .filter(|c| candidate_labels(c).iter().any(|lbl| !lbl.is_empty() && lbl == needle))
        .collect();
    if let Some(hit) = pick_best_candidate(exact, prefer_editable) {
        return Some(hit);
    }

    // Pass 2: multi-word token match (handles "Address line 1 *" or "Address line 1 (required)")
    if needle_tokens.len() >= 2 {
        let token_hits: Vec<&'a UiaControlNode> = pool
            .iter()
            .copied()
            .filter(|c| {
                candidate_labels(c)
                    .iter()
                    .any(|lbl| matches_all_tokens(lbl, needle_tokens))
            })
            .collect();
        if let Some(hit) = pick_best_candidate(token_hits, prefer_editable) {
            return Some(hit);
        }
    }

    // Pass 3: unambiguous substring match (>= 3 chars)
    if needle.chars().count() >= 3 {
        let partial: Vec<&'a UiaControlNode> = pool
            .iter()
            .copied()
            .filter(|c| {
                candidate_labels(c)
                    .iter()
                    .any(|lbl| !lbl.is_empty() && lbl.contains(needle))
            })
            .collect();
        if let Some(hit) = pick_best_candidate(partial, prefer_editable) {
            return Some(hit);
        }
    }

    None
}

/// Pure matcher over UIA controls with optional editable-field preference.
/// Matches across `name`, `labeled_by` (HTML `<label>` + geometric pairing),
/// `help_text` (HTML `placeholder`/tooltip), and `automation_id`.
pub fn match_uia_target_with_mode<'a>(
    controls: &'a [UiaControlNode],
    target: &str,
    prefer_editable: bool,
) -> Option<&'a UiaControlNode> {
    let needle = normalize_target(target);
    if needle.chars().count() < 2 {
        return None;
    }
    let needle_tokens: Vec<&str> = needle.split_whitespace().collect();

    if prefer_editable {
        let editables: Vec<&'a UiaControlNode> = controls.iter().filter(|c| c.is_editable).collect();
        if !editables.is_empty() {
            if let Some(hit) = run_match_passes(&editables, &needle, &needle_tokens, true) {
                return Some(hit);
            }
        }
    }

    let all: Vec<&'a UiaControlNode> = controls.iter().collect();
    run_match_passes(&all, &needle, &needle_tokens, prefer_editable)
}

/// Default matcher (backwards-compatible signature).
pub fn match_uia_target<'a>(
    controls: &'a [UiaControlNode],
    target: &str,
) -> Option<&'a UiaControlNode> {
    let lower = target.to_lowercase();
    let looks_like_field = lower.contains("field")
        || lower.contains("input")
        || lower.contains("address")
        || lower.contains("email")
        || lower.contains("search")
        || lower.contains("поле")
        || lower.contains("адрес")
        || lower.contains("ввод");
    match_uia_target_with_mode(controls, target, looks_like_field)
}

/// Formats a `UiaTreeSnapshot` into Freefall's compact numbered element table
/// so the LLM can read form fields, placeholders, values, and exact `[0..1000]`
/// coordinates at a glance.
pub fn format_element_table(snap: &UiaTreeSnapshot, limit: usize) -> String {
    let mut lines = Vec::with_capacity(snap.controls.len().min(limit));
    for (idx, c) in snap.controls.iter().take(limit).enumerate() {
        let primary_label = if !c.name.is_empty() {
            c.name.as_str()
        } else if !c.labeled_by.is_empty() {
            c.labeled_by.as_str()
        } else if !c.help_text.is_empty() {
            c.help_text.as_str()
        } else {
            c.automation_id.as_str()
        };
        let mut line = format!("#{} {} \"{}\"", idx + 1, c.control_type, primary_label);
        if !c.labeled_by.is_empty() && c.labeled_by != primary_label {
            line.push_str(&format!(" [label=\"{}\"]", c.labeled_by));
        }
        if !c.help_text.is_empty() && c.help_text != primary_label {
            line.push_str(&format!(" [placeholder=\"{}\"]", c.help_text));
        }
        if let Some(val) = &c.value {
            if !val.is_empty() && val != primary_label {
                line.push_str(&format!(" = \"{}\"", val));
            }
        }
        if !c.is_enabled {
            line.push_str(" (disabled)");
        }
        line.push_str(&format!(" @{},{} ({}x{})", c.x, c.y, c.w, c.h));
        lines.push(line);
    }
    lines.join("\n")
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

/// Returns the active foreground HWND, skipping Tempo's own windows so UIA
/// never accidentally inspects the floating HUD instead of the user's app.
#[cfg(windows)]
fn resolve_target_foreground_hwnd() -> windows_sys::Win32::Foundation::HWND {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging as wam;

    let own_pid = std::process::id();
    let fg = unsafe { wam::GetForegroundWindow() };
    if !fg.is_null() {
        let mut fg_pid: u32 = 0;
        unsafe { wam::GetWindowThreadProcessId(fg, &mut fg_pid) };
        if fg_pid != 0 && fg_pid != own_pid {
            return fg;
        }
    }

    struct Search {
        own_pid: u32,
        found: HWND,
    }
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        unsafe {
            let search = &mut *(lparam as *mut Search);
            let mut pid: u32 = 0;
            wam::GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 || pid == search.own_pid {
                return 1;
            }
            if wam::IsWindowVisible(hwnd) == 0 || wam::IsIconic(hwnd) != 0 {
                return 1;
            }
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if wam::GetWindowRect(hwnd, &mut r) == 0 || (r.right - r.left) < 40 || (r.bottom - r.top) < 40 {
                return 1;
            }
            if wam::GetWindowTextLengthW(hwnd) <= 0 {
                return 1;
            }
            search.found = hwnd;
            0
        }
    }
    let mut search = Search {
        own_pid,
        found: std::ptr::null_mut(),
    };
    unsafe {
        wam::EnumWindows(Some(enum_proc), &mut search as *mut Search as isize);
    }
    if !search.found.is_null() {
        search.found
    } else {
        fg
    }
}

#[cfg(windows)]
fn collect_uia_snapshot_with_handles(
    mon_override: Option<MonitorRect>,
    max_nodes: Option<usize>,
    target_for_focus: Option<(&str, bool)>,
) -> Result<(UiaTreeSnapshot, Option<UiaControlNode>), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern,
        TreeScope_Subtree, UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId,
        UIA_ControlTypePropertyId, UIA_HasKeyboardFocusPropertyId, UIA_HelpTextPropertyId,
        UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId,
        UIA_LabeledByPropertyId, UIA_NamePropertyId, UIA_ValuePatternId,
    };

    let started = Instant::now();
    let fg_raw = resolve_target_foreground_hwnd();
    if fg_raw.is_null() {
        return Err("no_foreground_window".into());
    }
    let mon = monitor_for_hwnd_or_primary(mon_override);
    let limit = max_nodes.unwrap_or(MAX_UIA_NODES).clamp(10, 1000);

    unsafe {
        let hr_init = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = hr_init.is_ok();

        let result = (|| -> Result<(UiaTreeSnapshot, Option<UiaControlNode>), String> {
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("uia_create_failed: {e}"))?;

            // Freefall-style single-roundtrip subtree CacheRequest: fetches all key
            // properties across deeply nested Chromium/Electron/WebView2 DOM trees
            // in one fast COM call instead of slow per-node RPC calls.
            let cache_req = automation
                .CreateCacheRequest()
                .map_err(|e| format!("uia_cache_request_failed: {e}"))?;
            for prop in [
                UIA_BoundingRectanglePropertyId,
                UIA_ControlTypePropertyId,
                UIA_NamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_HelpTextPropertyId,
                UIA_IsEnabledPropertyId,
                UIA_HasKeyboardFocusPropertyId,
                UIA_IsPasswordPropertyId,
                UIA_IsOffscreenPropertyId,
                UIA_LabeledByPropertyId,
            ] {
                let _ = cache_req.AddProperty(prop);
            }
            let _ = cache_req.SetTreeScope(TreeScope_Subtree);
            if let Ok(cond) = automation.ControlViewCondition() {
                let _ = cache_req.SetTreeFilter(&cond);
            }

            let (root, use_cached) = match automation
                .ElementFromHandleBuildCache(HWND(fg_raw), &cache_req)
            {
                Ok(r) => (r, true),
                Err(_) => (
                    automation
                        .ElementFromHandle(HWND(fg_raw))
                        .map_err(|e| format!("uia_element_from_handle: {e}"))?,
                    false,
                ),
            };

            let window_title = if use_cached {
                root.CachedName().map(|b| b.to_string()).unwrap_or_default()
            } else {
                root.CurrentName().map(|b| b.to_string()).unwrap_or_default()
            };
            let walker = if use_cached {
                None
            } else {
                automation.ControlViewWalker().ok()
            };

            let mut controls: Vec<UiaControlNode> = Vec::new();
            let mut live_handles: Vec<IUIAutomationElement> = Vec::new();
            let mut labels: Vec<UiaLabelNode> = Vec::new();
            let mut truncated = false;
            let mut stack: Vec<(IUIAutomationElement, usize, bool)> = vec![(root, 0, false)];

            while let Some((elem, depth, under_password)) = stack.pop() {
                if controls.len() >= limit || started.elapsed() >= UIA_BUDGET {
                    truncated = true;
                    break;
                }

                let is_password = if use_cached {
                    elem.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(false)
                } else {
                    elem.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false)
                };
                let secret_branch = under_password || is_password;

                if depth > 0 {
                    let offscreen = if use_cached {
                        elem.CachedIsOffscreen().map(|b| b.as_bool()).unwrap_or(false)
                    } else {
                        elem.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false)
                    };
                    if !offscreen {
                        let ct = if use_cached {
                            elem.CachedControlType().map(|c| c.0).unwrap_or(0)
                        } else {
                            elem.CurrentControlType().map(|c| c.0).unwrap_or(0)
                        };
                        let name = if use_cached {
                            elem.CachedName().map(|b| b.to_string()).unwrap_or_default()
                        } else {
                            elem.CurrentName().map(|b| b.to_string()).unwrap_or_default()
                        };
                        let name_trimmed = name.trim();
                        let rect_res = if use_cached {
                            elem.CachedBoundingRectangle()
                        } else {
                            elem.CurrentBoundingRectangle()
                        };

                        if let Ok(rect) = rect_res {
                            if let Some(pt) = rect_to_monitor_grid(
                                rect.left,
                                rect.top,
                                rect.right,
                                rect.bottom,
                                &mon,
                            ) {
                                if ct == 50020 && !name_trimmed.is_empty() && labels.len() < 400 {
                                    // Collect static Text labels for geometric <label> -> <input> pairing
                                    labels.push(UiaLabelNode {
                                        text: name_trimmed.chars().take(120).collect(),
                                        x: pt.x,
                                        y: pt.y,
                                        w: pt.w,
                                        h: pt.h,
                                    });
                                } else if is_interactive_control_type(ct) {
                                    let auto_id = if use_cached {
                                        elem.CachedAutomationId()
                                            .map(|b| b.to_string())
                                            .unwrap_or_default()
                                    } else {
                                        elem.CurrentAutomationId()
                                            .map(|b| b.to_string())
                                            .unwrap_or_default()
                                    };
                                    let help_text = if use_cached {
                                        elem.CachedHelpText()
                                            .map(|b| b.to_string())
                                            .unwrap_or_default()
                                    } else {
                                        elem.CurrentHelpText()
                                            .map(|b| b.to_string())
                                            .unwrap_or_default()
                                    };
                                    let labeled_by = if use_cached {
                                        elem.CachedLabeledBy()
                                            .ok()
                                            .and_then(|l| l.CurrentName().ok())
                                            .map(|b| b.to_string())
                                            .unwrap_or_default()
                                    } else {
                                        elem.CurrentLabeledBy()
                                            .ok()
                                            .and_then(|l| l.CurrentName().ok())
                                            .map(|b| b.to_string())
                                            .unwrap_or_default()
                                    };
                                    let is_enabled = if use_cached {
                                        elem.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(true)
                                    } else {
                                        elem.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(true)
                                    };
                                    let has_keyboard_focus = if use_cached {
                                        elem.CachedHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false)
                                    } else {
                                        elem.CurrentHasKeyboardFocus().map(|b| b.as_bool()).unwrap_or(false)
                                    };
                                    let editable = is_editable_control_type(ct);
                                    let auto_trimmed = auto_id.trim();
                                    let help_trimmed = help_text.trim();
                                    let labeled_trimmed = labeled_by.trim();

                                    // Always include Edit/ComboBox controls even if nameless so
                                    // `pair_labels_to_inputs` can attach their nearby `<label>`.
                                    if editable
                                        || !name_trimmed.is_empty()
                                        || !auto_trimmed.is_empty()
                                        || !help_trimmed.is_empty()
                                        || !labeled_trimmed.is_empty()
                                    {
                                        let value = if editable && !secret_branch {
                                            elem.GetCurrentPatternAs::<IUIAutomationValuePattern>(
                                                UIA_ValuePatternId,
                                            )
                                            .ok()
                                            .and_then(|vp| vp.CurrentValue().ok())
                                            .map(|b| b.to_string())
                                            .map(|s| s.trim().chars().take(MAX_VALUE_CHARS).collect::<String>())
                                            .filter(|s| !s.is_empty())
                                        } else {
                                            None
                                        };

                                        controls.push(UiaControlNode {
                                            name: name_trimmed.chars().take(120).collect(),
                                            control_type: control_type_label(ct).to_string(),
                                            automation_id: auto_trimmed.chars().take(80).collect(),
                                            help_text: help_trimmed.chars().take(120).collect(),
                                            labeled_by: labeled_trimmed.chars().take(120).collect(),
                                            value,
                                            is_enabled,
                                            is_editable: editable,
                                            is_password: secret_branch,
                                            x: pt.x,
                                            y: pt.y,
                                            w: pt.w,
                                            h: pt.h,
                                            has_keyboard_focus,
                                        });
                                        live_handles.push(elem.clone());
                                    }
                                }
                            }
                        }
                    }
                }

                if depth < MAX_UIA_DEPTH {
                    if use_cached {
                        if let Ok(children) = elem.GetCachedChildren() {
                            let len = children.Length().unwrap_or(0).min(120);
                            for idx in (0..len).rev() {
                                if let Ok(child) = children.GetElement(idx) {
                                    stack.push((child, depth + 1, secret_branch));
                                }
                            }
                        }
                    } else if let Some(ref w) = walker {
                        if let Ok(mut child) = w.GetFirstChildElement(&elem) {
                            let mut siblings = Vec::new();
                            let mut sib_count = 0usize;
                            loop {
                                siblings.push(child.clone());
                                sib_count += 1;
                                if sib_count >= 80 || started.elapsed() >= UIA_BUDGET {
                                    break;
                                }
                                match w.GetNextSiblingElement(&child) {
                                    Ok(next) => child = next,
                                    Err(_) => break,
                                }
                            }
                            for s in siblings.into_iter().rev() {
                                stack.push((s, depth + 1, secret_branch));
                            }
                        }
                    }
                }
            }

            // Pair nearby static `<label>` text nodes to unlabeled form inputs
            pair_labels_to_inputs(&mut controls, &labels);

            // Optional direct UIA focus (Freefall `SetFocus`) on matched target while
            // live COM element handles are still valid on this thread!
            let focused_node = if let Some((target, prefer_editable)) = target_for_focus {
                match_uia_target_with_mode(&controls, target, prefer_editable).map(|matched| {
                    let mut out = matched.clone();
                    if let Some(idx) = controls.iter().position(|c| std::ptr::eq(c, matched)) {
                        if let Some(live) = live_handles.get(idx) {
                            let _ = live.SetFocus();
                            std::thread::sleep(Duration::from_millis(25));
                            if let Ok(focus_res) = live.CurrentHasKeyboardFocus() {
                                out.has_keyboard_focus = focus_res.as_bool();
                            }
                            if let Ok(fresh_rect) = live.CurrentBoundingRectangle() {
                                if let Some(fresh_pt) = rect_to_monitor_grid(
                                    fresh_rect.left,
                                    fresh_rect.top,
                                    fresh_rect.right,
                                    fresh_rect.bottom,
                                    &mon,
                                ) {
                                    out.x = fresh_pt.x;
                                    out.y = fresh_pt.y;
                                    out.w = fresh_pt.w;
                                    out.h = fresh_pt.h;
                                }
                            }
                        }
                    }
                    out
                })
            } else {
                None
            };

            // Filter out completely anonymous non-editable controls after pairing
            controls.retain(|c| {
                !c.name.is_empty()
                    || !c.labeled_by.is_empty()
                    || !c.help_text.is_empty()
                    || !c.automation_id.is_empty()
            });

            let snap = UiaTreeSnapshot {
                window_title,
                count: controls.len(),
                truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                controls,
            };
            Ok((snap, focused_node))
        })();

        if should_uninit {
            CoUninitialize();
        }
        result
    }
}

/// Captures interactive controls from the foreground window via cached Windows UI Automation.
#[cfg(windows)]
pub fn inspect_foreground_uia(
    mon_override: Option<MonitorRect>,
    max_nodes: Option<usize>,
) -> Result<UiaTreeSnapshot, String> {
    collect_uia_snapshot_with_handles(mon_override, max_nodes, None).map(|(snap, _)| snap)
}

#[cfg(not(windows))]
pub fn inspect_foreground_uia(
    _mon_override: Option<MonitorRect>,
    _max_nodes: Option<usize>,
) -> Result<UiaTreeSnapshot, String> {
    Err("uia_windows_only".into())
}

/// Locates a named control via deep cached UIA and directly calls `SetFocus()` on it
/// (Freefall-style accessibility focus) before returning its exact `[0..1000]` bounds.
#[cfg(windows)]
pub async fn focus_control_via_uia(
    mon_override: Option<MonitorRect>,
    target: String,
    prefer_editable: bool,
) -> Option<UiaControlNode> {
    let task = tokio::task::spawn_blocking(move || {
        let (_, focused) =
            collect_uia_snapshot_with_handles(mon_override, Some(600), Some((&target, prefer_editable)))
                .ok()?;
        focused
    });
    match tokio::time::timeout(Duration::from_millis(950), task).await {
        Ok(Ok(node)) => node,
        _ => None,
    }
}

#[cfg(not(windows))]
pub async fn focus_control_via_uia(
    _mon_override: Option<MonitorRect>,
    _target: String,
    _prefer_editable: bool,
) -> Option<UiaControlNode> {
    None
}

/// Async bounded wrapper that attempts to locate a named control via deep cached UIA first
/// (< 80 ms typical, 950 ms hard timeout, $0).
pub async fn locate_control_via_uia(
    mon_override: Option<MonitorRect>,
    target: String,
) -> Option<UiaControlNode> {
    let task = tokio::task::spawn_blocking(move || {
        let snap = inspect_foreground_uia(mon_override, Some(600)).ok()?;
        match_uia_target(&snap.controls, &target).cloned()
    });
    match tokio::time::timeout(Duration::from_millis(950), task).await {
        Ok(Ok(node)) => node,
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_node(name: &str, control_type: &str, automation_id: &str, x: i32, y: i32) -> UiaControlNode {
        let is_editable = matches!(control_type, "Edit" | "ComboBox");
        UiaControlNode {
            name: name.into(),
            control_type: control_type.into(),
            automation_id: automation_id.into(),
            help_text: String::new(),
            labeled_by: String::new(),
            value: None,
            is_enabled: true,
            is_editable,
            is_password: false,
            x,
            y,
            w: 180,
            h: 32,
            has_keyboard_focus: false,
        }
    }

    #[test]
    fn rect_to_monitor_grid_maps_and_rejects_offscreen() {
        let mon = MonitorRect {
            x: 0,
            y: 0,
            w: 2000,
            h: 1000,
            scale: 1.0,
        };
        let pt = rect_to_monitor_grid(900, 450, 1100, 550, &mon).unwrap();
        assert_eq!(pt.x, 500);
        assert_eq!(pt.y, 500);
        assert_eq!(pt.w, 100);
        assert_eq!(pt.h, 100);
        assert!(rect_to_monitor_grid(-500, -100, -10, -10, &mon).is_none());
    }

    #[test]
    fn match_uia_target_prefers_exact_and_rejects_ambiguous() {
        let controls = vec![
            mk_node("Save", "Button", "btnSave", 200, 300),
            mk_node("Save As", "Button", "btnSaveAs", 200, 360),
            mk_node("Delete", "Button", "", 400, 300),
            mk_node("Delete", "Button", "", 400, 400),
        ];
        assert_eq!(match_uia_target(&controls, "Save button").unwrap().x, 200);
        assert_eq!(match_uia_target(&controls, "btnSaveAs").unwrap().y, 360);
        assert!(match_uia_target(&controls, "Delete").is_none());
    }

    #[test]
    fn pair_labels_to_inputs_resolves_address_line_1_above_and_left() {
        // Simulates a checkout/profile form where <label>Address line 1</label>
        // sits directly above an unlabeled <input> and <label>City</label> sits left of an <input>.
        let mut controls = vec![
            UiaControlNode {
                name: String::new(),
                control_type: "Edit".into(),
                automation_id: String::new(),
                help_text: String::new(),
                labeled_by: String::new(),
                value: None,
                is_enabled: true,
                is_editable: true,
                is_password: false,
                x: 400,
                y: 350,
                w: 260,
                h: 34,
                has_keyboard_focus: false,
            },
            UiaControlNode {
                name: String::new(),
                control_type: "Edit".into(),
                automation_id: String::new(),
                help_text: String::new(),
                labeled_by: String::new(),
                value: None,
                is_enabled: true,
                is_editable: true,
                is_password: false,
                x: 420,
                y: 440,
                w: 200,
                h: 32,
                has_keyboard_focus: false,
            },
        ];
        let labels = vec![
            UiaLabelNode {
                text: "Address line 1 *".into(),
                x: 320,
                y: 315,
                w: 100,
                h: 18,
            },
            UiaLabelNode {
                text: "City".into(),
                x: 260,
                y: 440,
                w: 50,
                h: 18,
            },
        ];

        pair_labels_to_inputs(&mut controls, &labels);
        assert_eq!(controls[0].labeled_by, "Address line 1 *");
        assert_eq!(controls[1].labeled_by, "City");

        let hit = match_uia_target_with_mode(&controls, "Address line 1", true).unwrap();
        assert_eq!((hit.x, hit.y), (400, 350));

        let city = match_uia_target_with_mode(&controls, "City", true).unwrap();
        assert_eq!((city.x, city.y), (420, 440));
    }

    #[test]
    fn match_uia_target_matches_placeholder_and_prefers_editable() {
        let mut field = mk_node("", "Edit", "addr1", 500, 380);
        field.help_text = "Address line 1".into();
        let link = mk_node("Address line 1", "Hyperlink", "", 500, 120);
        let controls = vec![link, field];

        // When targeting a form input, prefer the editable Edit over a same-named Hyperlink.
        let hit = match_uia_target_with_mode(&controls, "Address line 1", true).unwrap();
        assert_eq!(hit.control_type, "Edit");
        assert_eq!(hit.y, 380);

        // Pass 1 Hyperlink match must NEVER shadow a Pass 2 Edit field when prefer_editable = true
        let mut token_edit = mk_node("", "Edit", "addr1_token", 500, 420);
        token_edit.labeled_by = "Address line 1 (required)".into();
        let exact_link = mk_node("Address line 1", "Hyperlink", "", 500, 100);
        let controls2 = [exact_link, token_edit];
        let hit2 = match_uia_target_with_mode(&controls2, "Address line 1", true).unwrap();
        assert_eq!(hit2.control_type, "Edit");
        assert_eq!(hit2.y, 420);
    }

    #[test]
    fn match_uia_target_prefers_edit_over_combobox_and_tightest_box() {
        let mut outer_wrapper = mk_node("Search", "ComboBox", "outer", 500, 200);
        outer_wrapper.w = 420;
        outer_wrapper.h = 60;
        let mut inner_edit = mk_node("Search", "Edit", "inner", 500, 205);
        inner_edit.w = 240;
        inner_edit.h = 30;
        let controls = [outer_wrapper, inner_edit];
        let hit = match_uia_target_with_mode(&controls, "Search", true).unwrap();
        assert_eq!(hit.control_type, "Edit");
        assert_eq!(hit.automation_id, "inner");
    }

    #[test]
    fn format_element_table_produces_freefall_style_numbered_lines() {
        let mut field = mk_node("Address line 1", "Edit", "addr1", 420, 310);
        field.help_text = "Street and number".into();
        field.w = 280;
        field.h = 34;
        let snap = UiaTreeSnapshot {
            window_title: "Checkout".into(),
            count: 1,
            truncated: false,
            elapsed_ms: 14,
            controls: vec![field],
        };
        let table = format_element_table(&snap, 50);
        assert_eq!(
            table,
            "#1 Edit \"Address line 1\" [placeholder=\"Street and number\"] @420,310 (280x34)"
        );
    }
}
