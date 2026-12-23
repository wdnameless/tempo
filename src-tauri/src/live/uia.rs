//! Native Windows UI Automation (`IUIAutomation`) deep cached tree reader,
//! form-label pairing, and direct focus/grounding — inspired by Freefall's
//! `ElementFromHandleBuildCache` architecture.
//!
//! Tier-0 grounding before OCR and Vision LLMs: inspects the foreground window's
//! accessibility tree up to depth 32 in a single cached COM roundtrip for $0,
//! locating buttons, tabs, links, AND deeply nested web-form inputs (like
//! `Address line 1`) via `Name`, `AutomationId`, `HelpText` (placeholder),
//! `LabeledBy`, and geometric `<label>` -> `<input>` pairing.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::grounding::{normalize_target, GroundedPoint};
use super::vision::MonitorRect;

const MAX_UIA_NODES: usize = 600;
const MAX_UIA_DEPTH: usize = 32;
const UIA_BUDGET: Duration = Duration::from_millis(800);
const MAX_VALUE_CHARS: usize = 120;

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
    /// Exact physical screen pixel click target (from UIA `GetClickablePoint`
    /// or clipped safe inner rect) — bypasses `[0..1000]` grid quantization.
    #[serde(default)]
    pub phys_x: i32,
    #[serde(default)]
    pub phys_y: i32,
    #[serde(default)]
    pub phys_left: i32,
    #[serde(default)]
    pub phys_top: i32,
    #[serde(default)]
    pub phys_right: i32,
    #[serde(default)]
    pub phys_bottom: i32,
    /// True when Windows UIA reports this element currently holds keyboard focus.
    #[serde(default)]
    pub has_keyboard_focus: bool,
    /// True when `os_click_element` already activated the control natively via
    /// UIA `SelectionItemPattern::Select()` and verified `CurrentIsSelected()`.
    #[serde(default)]
    pub activated_via_uia: bool,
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
    pub monitor: MonitorRect,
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

/// True for text-editable form controls (ComboBox / Edit / Document).
pub fn is_editable_control_type(id: i32) -> bool {
    matches!(id, 50003 | 50004 | 50030)
}

/// Clips a physical rectangle `(left, top, right, bottom)` to visible bounds
/// (foreground window rect intersected with monitor bounds). Returns `None` if
/// the element has no visible area inside the bounds.
pub fn clip_rect_to_bounds(
    rect: (i32, i32, i32, i32),
    clip: (i32, i32, i32, i32),
) -> Option<(i32, i32, i32, i32)> {
    let l = rect.0.max(clip.0);
    let t = rect.1.max(clip.1);
    let r = rect.2.min(clip.2);
    let b = rect.3.min(clip.3);
    if r > l && b > t {
        Some((l, t, r, b))
    } else {
        None
    }
}

/// Computes the exact physical screen pixel `(px, py)` to click for a UIA control:
/// 1. Clips the element's bounding rect to visible window/monitor bounds so
///    partially scrolled tabs or sidebar items never target off-edge centers.
/// 2. For wide `TabItem`s (>= 48 px), avoids the right-edge close `×` button
///    zone (~28 px) and targets the tab title area unless UIA's `clickable_pt`
///    already sits safely in that region.
/// 3. Prefers Windows UIA's hit-tested `GetClickablePoint` whenever it falls
///    inside the safe visible rect, otherwise uses the safe inner/center point.
pub fn compute_uia_click_point(
    rect: (i32, i32, i32, i32),
    clip: Option<(i32, i32, i32, i32)>,
    clickable_pt: Option<(i32, i32)>,
    control_type: &str,
    for_fill: bool,
) -> Option<(i32, i32)> {
    let (l, t, r, b) = match clip {
        Some(bounds) => clip_rect_to_bounds(rect, bounds).unwrap_or(rect),
        None => rect,
    };
    if r <= l || b <= t {
        return None;
    }
    let w = r - l;
    let h = b - t;
    let cy = t + h / 2;

    if control_type == "TabItem" && w >= 48 {
        let safe_l = l + 4;
        let safe_r = (r - 28).max(safe_l + 1);
        if let Some((cx, py)) = clickable_pt {
            if cx >= safe_l && cx <= safe_r && py >= t + 2 && py <= b - 2 {
                return Some((cx, py));
            }
        }
        let target_x = l + ((w * 35) / 100).clamp(8, (w - 28).max(8));
        return Some((target_x.clamp(l, r - 1), cy));
    }

    if for_fill && w >= 40 {
        let safe_l = l + 4;
        let safe_r = r - 4;
        if let Some((cx, py)) = clickable_pt {
            if cx >= safe_l && cx <= safe_r && py >= t + 2 && py <= b - 2 {
                return Some((cx, py));
            }
        }
        let target_x = l + (w / 4).clamp(10, 44).min(w - 2);
        return Some((target_x.clamp(l, r - 1), cy));
    }

    if let Some((cx, py)) = clickable_pt {
        if cx >= l && cx < r && py >= t && py < b {
            return Some((cx, py));
        }
    }
    Some((l + w / 2, cy))
}

/// Converts a single physical screen point `(px, py)` and physical box size
/// `(pw, ph)` into `[0..1000]` monitor-relative grid coordinates.
pub fn physical_point_to_monitor_grid(
    px: i32,
    py: i32,
    pw: i32,
    ph: i32,
    mon: &MonitorRect,
) -> Option<GroundedPoint> {
    if mon.w == 0 || mon.h == 0 {
        return None;
    }
    let rx = px - mon.x;
    let ry = py - mon.y;
    if rx < 0 || ry < 0 || rx >= mon.w as i32 || ry >= mon.h as i32 {
        return None;
    }
    let gx = ((rx as f64) * 1000.0 / (mon.w as f64)).round() as i32;
    let gy = ((ry as f64) * 1000.0 / (mon.h as f64)).round() as i32;
    let gw = ((pw.max(1) as f64) * 1000.0 / (mon.w as f64)).round() as i32;
    let gh = ((ph.max(1) as f64) * 1000.0 / (mon.h as f64)).round() as i32;
    Some(GroundedPoint {
        x: gx.clamp(0, 1000),
        y: gy.clamp(0, 1000),
        w: gw.clamp(1, 1000),
        h: gh.clamp(1, 1000),
    })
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
        let in_bottom = ctrl.y + ctrl.h / 2;

        let mut best: Option<(i32, &str)> = None;

        for lbl in labels {
            let trimmed = lbl.text.trim();
            if trimmed.len() < 2 || trimmed.len() > 80 {
                continue;
            }
            let lbl_left = lbl.x - lbl.w / 2;
            let lbl_right = lbl.x + lbl.w / 2;
            let lbl_bottom = lbl.y + lbl.h / 2;

            // Case 0: Floating / placeholder label rendered inside the input bounding box
            // (Material UI, Stripe, Google, modern React forms).
            if lbl.x >= in_left - 8
                && lbl.x <= in_right + 8
                && lbl.y >= in_top - 4
                && lbl.y <= in_bottom + 4
            {
                let score = (lbl.y - in_top).abs() + (lbl_left - in_left).abs() / 2;
                if best.is_none_or(|(b, _)| score < b) {
                    best = Some((score, trimmed));
                }
                continue;
            }

            // Case 1: Label sits directly above the input (standard modern web form layout:
            // "Address line 1" above the text box).
            let dy_above = in_top - lbl_bottom;
            let horiz_overlap = lbl_left <= in_right && lbl_right >= in_left;
            let left_aligned = (lbl_left - in_left).abs() <= 90;
            if (-8..=65).contains(&dy_above) && (horiz_overlap || left_aligned) {
                let score = 20 + dy_above.max(0) * 2 + (lbl_left - in_left).abs();
                if best.is_none_or(|(b, _)| score < b) {
                    best = Some((score, trimmed));
                }
                continue;
            }

            // Case 2: Label sits immediately to the left of the input on the same row.
            let dy_row = (lbl.y - ctrl.y).abs();
            let dx_left = in_left - lbl_right;
            if dy_row <= 26 && (-8..=220).contains(&dx_left) {
                let score = 60 + dx_left.max(0) + dy_row * 3;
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

/// Resolves the exact physical monitor containing `hwnd` via Win32
/// `MonitorFromWindow` + `GetMonitorInfoW` (`rcMonitor` — same Per-Monitor-V2
/// physical coordinate space as UIA `BoundingRectangle` and `SendInput`).
/// Falls back to `mon_override` or primary monitor only when unavailable.
#[cfg(windows)]
fn monitor_for_hwnd_or_primary(
    hwnd: windows_sys::Win32::Foundation::HWND,
    mon_override: Option<MonitorRect>,
) -> MonitorRect {
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    if !hwnd.is_null() {
        unsafe {
            let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            if !hmon.is_null() {
                let mut info: MONITORINFO = std::mem::zeroed();
                info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                if GetMonitorInfoW(hmon, &mut info) != 0 {
                    let rc = info.rcMonitor;
                    let w = (rc.right - rc.left).max(0) as u32;
                    let h = (rc.bottom - rc.top).max(0) as u32;
                    if w > 0 && h > 0 {
                        let scale = mon_override.map(|m| m.scale).unwrap_or(1.0);
                        return MonitorRect {
                            x: rc.left,
                            y: rc.top,
                            w,
                            h,
                            scale,
                        };
                    }
                }
            }
        }
    }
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

#[derive(Debug, Clone, Default)]
pub struct FieldVerifyResult {
    /// `Some(true)` when read-back confirmed expected text landed in the control;
    /// `Some(false)` when ValuePattern was readable and does NOT contain expected text;
    /// `None` when the control does not expose ValuePattern (e.g. custom canvas/rich editor).
    pub verified: Option<bool>,
    pub actual_value: Option<String>,
    pub healed_via_value_pattern: bool,
}

#[cfg(windows)]
#[derive(Clone)]
enum UiaTargetAction {
    /// Scroll into view + focus editable field (`os_fill_field`) and compute safe inner click point.
    FocusForFill,
    /// Click control (`os_click_element`) without disrupting tab/button layout
    /// via premature `SetFocus()`; optionally uses native `SelectionItemPattern`
    /// for `TabItem` single left-clicks.
    Click { try_select_tab: bool },
    /// Read back `ValuePattern::CurrentValue` after typing; if text did not land and
    /// `allow_set_fallback` is true on a writable control, self-heal via `SetValue`.
    VerifyOrSetValue {
        expected: String,
        allow_set_fallback: bool,
    },
}

#[cfg(windows)]
fn collect_uia_snapshot_with_handles(
    mon_override: Option<MonitorRect>,
    max_nodes: Option<usize>,
    target_action: Option<(&str, UiaTargetAction)>,
) -> Result<(UiaTreeSnapshot, Option<UiaControlNode>), String> {
    use windows::Win32::Foundation::{HWND, POINT};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationScrollItemPattern,
        IUIAutomationSelectionItemPattern, IUIAutomationValuePattern, TreeScope_Subtree,
        UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ControlTypePropertyId,
        UIA_HasKeyboardFocusPropertyId, UIA_HelpTextPropertyId, UIA_IsEnabledPropertyId,
        UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId, UIA_LabeledByPropertyId,
        UIA_NamePropertyId, UIA_ScrollItemPatternId, UIA_SelectionItemPatternId,
        UIA_ValuePatternId,
    };

    let started = Instant::now();
    let fg_raw = resolve_target_foreground_hwnd();
    if fg_raw.is_null() {
        return Err("no_foreground_window".into());
    }
    let mon = monitor_for_hwnd_or_primary(fg_raw, mon_override);
    let mon_bounds = (
        mon.x,
        mon.y,
        mon.x + mon.w as i32,
        mon.y + mon.h as i32,
    );
    let visible_clip = {
        let mut wr = windows_sys::Win32::Foundation::RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let ok = unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect(fg_raw, &mut wr) != 0
        };
        if ok && wr.right > wr.left && wr.bottom > wr.top {
            clip_rect_to_bounds((wr.left, wr.top, wr.right, wr.bottom), mon_bounds)
                .unwrap_or(mon_bounds)
        } else {
            mon_bounds
        }
    };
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
                            let raw_rect = (rect.left, rect.top, rect.right, rect.bottom);
                            let clipped = clip_rect_to_bounds(raw_rect, visible_clip);
                            if let Some((cl, ct_top, cr, cb)) = clipped {
                                let ct_label = control_type_label(ct);
                                let editable = is_editable_control_type(ct);
                                let (phys_x, phys_y) = compute_uia_click_point(
                                    (cl, ct_top, cr, cb),
                                    Some(visible_clip),
                                    None,
                                    ct_label,
                                    editable,
                                )
                                .unwrap_or(((cl + cr) / 2, (ct_top + cb) / 2));
                                let Some(pt) = physical_point_to_monitor_grid(
                                    phys_x,
                                    phys_y,
                                    cr - cl,
                                    cb - ct_top,
                                    &mon,
                                ) else {
                                    continue;
                                };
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
                                            control_type: ct_label.to_string(),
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
                                            phys_x,
                                            phys_y,
                                            phys_left: cl,
                                            phys_top: ct_top,
                                            phys_right: cr,
                                            phys_bottom: cb,
                                            has_keyboard_focus,
                                            activated_via_uia: false,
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

            // Resolve matched live COM element:
            // - For `FocusForFill`: call `SetFocus()` and verify `HasKeyboardFocus`.
            // - For `Click`: NEVER call premature `SetFocus()` (which shifts tab bars
            //   and scroll containers); for `TabItem` single left-clicks try native
            //   `SelectionItemPattern::Select()` first, and always refresh exact
            //   `GetClickablePoint()` + `CurrentBoundingRectangle()` physical coords!
            let focused_node = if let Some((target, mode)) = target_action {
                let prefer_editable = matches!(
                    mode,
                    UiaTargetAction::FocusForFill | UiaTargetAction::VerifyOrSetValue { .. }
                );
                match_uia_target_with_mode(&controls, target, prefer_editable).map(|matched| {
                    let mut out = matched.clone();
                    if let Some(idx) = controls.iter().position(|c| std::ptr::eq(c, matched)) {
                        if let Some(live) = live_handles.get(idx) {
                            match &mode {
                                UiaTargetAction::FocusForFill => {
                                    if let Ok(scroll_pat) = live
                                        .GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(
                                            UIA_ScrollItemPatternId,
                                        )
                                    {
                                        if scroll_pat.ScrollIntoView().is_ok() {
                                            std::thread::sleep(Duration::from_millis(30));
                                        }
                                    }
                                    let _ = live.SetFocus();
                                    std::thread::sleep(Duration::from_millis(25));
                                    if let Ok(focus_res) = live.CurrentHasKeyboardFocus() {
                                        out.has_keyboard_focus = focus_res.as_bool();
                                    }
                                }
                                UiaTargetAction::Click { try_select_tab } => {
                                    if *try_select_tab && out.control_type == "TabItem" {
                                        if let Ok(pat) = live
                                            .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                                                UIA_SelectionItemPatternId,
                                            )
                                        {
                                            if pat.Select().is_ok() {
                                                std::thread::sleep(Duration::from_millis(30));
                                                if pat
                                                    .CurrentIsSelected()
                                                    .map(|b| b.as_bool())
                                                    .unwrap_or(false)
                                                {
                                                    out.activated_via_uia = true;
                                                }
                                            }
                                        }
                                    }
                                }
                                UiaTargetAction::VerifyOrSetValue {
                                    expected,
                                    allow_set_fallback,
                                } => {
                                    if !out.is_password {
                                        if let Ok(vp) = live
                                            .GetCurrentPatternAs::<IUIAutomationValuePattern>(
                                                UIA_ValuePatternId,
                                            )
                                        {
                                            let cur = vp
                                                .CurrentValue()
                                                .ok()
                                                .map(|b| b.to_string())
                                                .unwrap_or_default();
                                            let needle = expected.trim();
                                            let already_ok =
                                                !needle.is_empty() && cur.contains(needle);
                                            if !already_ok && *allow_set_fallback {
                                                let is_ro = vp
                                                    .CurrentIsReadOnly()
                                                    .map(|b| b.as_bool())
                                                    .unwrap_or(true);
                                                if !is_ro {
                                                    let bstr = windows::core::BSTR::from(expected.as_str());
                                                    if vp.SetValue(&bstr).is_ok() {
                                                        std::thread::sleep(Duration::from_millis(30));
                                                        if let Ok(after) = vp.CurrentValue() {
                                                            let after_s = after.to_string();
                                                            if after_s.contains(needle) {
                                                                out.activated_via_uia = true;
                                                            }
                                                            out.value = Some(
                                                                after_s
                                                                    .chars()
                                                                    .take(MAX_VALUE_CHARS)
                                                                    .collect(),
                                                            );
                                                        }
                                                    }
                                                } else {
                                                    out.value = Some(
                                                        cur.chars().take(MAX_VALUE_CHARS).collect(),
                                                    );
                                                }
                                            } else {
                                                out.value = Some(
                                                    cur.chars().take(MAX_VALUE_CHARS).collect(),
                                                );
                                            }
                                        }
                                    }
                                }
                            }

                            let mut click_pt = POINT { x: 0, y: 0 };
                            let got_clickable = live
                                .GetClickablePoint(&mut click_pt)
                                .map(|b| b.as_bool())
                                .unwrap_or(false);
                            let clickable = got_clickable.then_some((click_pt.x, click_pt.y));

                            let fresh_tuple = live
                                .CurrentBoundingRectangle()
                                .ok()
                                .map(|r| (r.left, r.top, r.right, r.bottom))
                                .unwrap_or((
                                    out.phys_left,
                                    out.phys_top,
                                    out.phys_right,
                                    out.phys_bottom,
                                ));
                            if let Some((px, py)) = compute_uia_click_point(
                                fresh_tuple,
                                Some(visible_clip),
                                clickable,
                                &out.control_type,
                                prefer_editable,
                            ) {
                                out.phys_x = px;
                                out.phys_y = py;
                                out.phys_left = fresh_tuple.0;
                                out.phys_top = fresh_tuple.1;
                                out.phys_right = fresh_tuple.2;
                                out.phys_bottom = fresh_tuple.3;
                                if let Some(fresh_pt) = physical_point_to_monitor_grid(
                                    px,
                                    py,
                                    fresh_tuple.2 - fresh_tuple.0,
                                    fresh_tuple.3 - fresh_tuple.1,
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
                monitor: mon,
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
/// (for form filling) or resolves its exact physical clickable point (for clicking,
/// optionally activating `TabItem` via `SelectionItemPattern::Select()`).
#[cfg(windows)]
pub async fn focus_control_via_uia(
    mon_override: Option<MonitorRect>,
    target: String,
    prefer_editable: bool,
) -> Option<(UiaControlNode, MonitorRect)> {
    let mode = if prefer_editable {
        UiaTargetAction::FocusForFill
    } else {
        UiaTargetAction::Click {
            try_select_tab: false,
        }
    };
    let task = tokio::task::spawn_blocking(move || {
        let (snap, focused) =
            collect_uia_snapshot_with_handles(mon_override, Some(600), Some((&target, mode)))
                .ok()?;
        focused.map(|n| (n, snap.monitor))
    });
    match tokio::time::timeout(Duration::from_millis(950), task).await {
        Ok(Ok(pair)) => pair,
        _ => None,
    }
}

/// Locates a clickable UIA control without premature `SetFocus()`, optionally
/// activating `TabItem` natively via `SelectionItemPattern::Select()`, and returns
/// its exact physical click pixel + resolved foreground monitor.
#[cfg(windows)]
pub async fn click_target_via_uia(
    mon_override: Option<MonitorRect>,
    target: String,
    try_select_tab: bool,
) -> Option<(UiaControlNode, MonitorRect)> {
    let task = tokio::task::spawn_blocking(move || {
        let (snap, matched) = collect_uia_snapshot_with_handles(
            mon_override,
            Some(600),
            Some((&target, UiaTargetAction::Click { try_select_tab })),
        )
        .ok()?;
        matched.map(|n| (n, snap.monitor))
    });
    match tokio::time::timeout(Duration::from_millis(950), task).await {
        Ok(Ok(pair)) => pair,
        _ => None,
    }
}

#[cfg(not(windows))]
pub async fn focus_control_via_uia(
    _mon_override: Option<MonitorRect>,
    _target: String,
    _prefer_editable: bool,
) -> Option<(UiaControlNode, MonitorRect)> {
    None
}

/// Verifies via UIA `ValuePattern::CurrentValue` that `expected_text` landed in
/// the target editable control after typing. If typing missed and `allow_set_fallback`
/// is true on a writable control, self-heals via native `ValuePattern::SetValue`.
#[cfg(windows)]
pub async fn verify_or_set_field_value_via_uia(
    mon_override: Option<MonitorRect>,
    target: String,
    expected_text: String,
    allow_set_fallback: bool,
) -> FieldVerifyResult {
    let expected_cmp = expected_text.trim().to_string();
    if expected_cmp.is_empty() {
        return FieldVerifyResult::default();
    }
    let task = tokio::task::spawn_blocking(move || {
        let (_snap, matched) = collect_uia_snapshot_with_handles(
            mon_override,
            Some(600),
            Some((
                &target,
                UiaTargetAction::VerifyOrSetValue {
                    expected: expected_text,
                    allow_set_fallback,
                },
            )),
        )
        .ok()?;
        matched
    });
    let Ok(Ok(Some(node))) = tokio::time::timeout(Duration::from_millis(900), task).await else {
        return FieldVerifyResult::default();
    };
    if node.is_password {
        return FieldVerifyResult::default();
    }
    match node.value {
        Some(actual) => {
            let matched = actual.contains(&expected_cmp);
            FieldVerifyResult {
                verified: Some(matched),
                actual_value: Some(actual),
                healed_via_value_pattern: node.activated_via_uia && matched,
            }
        }
        None => FieldVerifyResult::default(),
    }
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
pub async fn click_target_via_uia(
    _mon_override: Option<MonitorRect>,
    _target: String,
    _try_select_tab: bool,
) -> Option<(UiaControlNode, MonitorRect)> {
    None
}

#[cfg(not(windows))]
pub async fn verify_or_set_field_value_via_uia(
    _mon_override: Option<MonitorRect>,
    _target: String,
    _expected_text: String,
    _allow_set_fallback: bool,
) -> FieldVerifyResult {
    FieldVerifyResult::default()
}

#[cfg(not(windows))]
pub fn inspect_focused_control() -> Option<FocusedControlInfo> {
    None
}

/// Async bounded wrapper that attempts to locate a named control via deep cached UIA first
/// (< 80 ms typical, 950 ms hard timeout, $0).
pub async fn locate_control_via_uia(
    mon_override: Option<MonitorRect>,
    target: String,
) -> Option<(UiaControlNode, MonitorRect)> {
    let slot = UiaInFlight::try_acquire()?;
    let task = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let snap = inspect_foreground_uia(mon_override, Some(600)).ok()?;
        let mon = snap.monitor;
        match_uia_target(&snap.controls, &target).cloned().map(|n| (n, mon))
    });
    match tokio::time::timeout(Duration::from_millis(950), task).await {
        Ok(Ok(pair)) => pair,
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
            phys_x: x,
            phys_y: y,
            phys_left: x - 90,
            phys_top: y - 16,
            phys_right: x + 90,
            phys_bottom: y + 16,
            has_keyboard_focus: false,
            activated_via_uia: false,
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
                phys_x: 400,
                phys_y: 350,
                phys_left: 270,
                phys_top: 333,
                phys_right: 530,
                phys_bottom: 367,
                has_keyboard_focus: false,
                activated_via_uia: false,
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
                phys_x: 420,
                phys_y: 440,
                phys_left: 320,
                phys_top: 424,
                phys_right: 520,
                phys_bottom: 456,
                has_keyboard_focus: false,
                activated_via_uia: false,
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
            monitor: MonitorRect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1080,
                scale: 1.0,
            },
            controls: vec![field],
        };
        let table = format_element_table(&snap, 50);
        assert_eq!(
            table,
            "#1 Edit \"Address line 1\" [placeholder=\"Street and number\"] @420,310 (280x34)"
        );
    }

    #[test]
    fn compute_uia_click_point_avoids_tab_close_button_and_clips_offscreen_edges() {
        // Browser tab from x=200..400, y=8..42: close × sits around x=376..396.
        // Even if UIA clickable_pt landed near the right close button (x=388),
        // we must target the tab title region (~35% from left = 270) instead!
        let tab_pt = compute_uia_click_point(
            (200, 8, 400, 42),
            Some((0, 0, 1920, 1080)),
            Some((388, 25)),
            "TabItem",
            false,
        )
        .unwrap();
        assert!(tab_pt.0 >= 220 && tab_pt.0 <= 320, "tab click must stay in title area: {tab_pt:?}");
        assert_eq!(tab_pt.1, 25);

        // If clickable_pt is already safely in the tab title (x=260), keep it verbatim!
        let safe_tab_pt = compute_uia_click_point(
            (200, 8, 400, 42),
            Some((0, 0, 1920, 1080)),
            Some((260, 24)),
            "TabItem",
            false,
        )
        .unwrap();
        assert_eq!(safe_tab_pt, (260, 24));

        // Partially scrolled-off button extending past right edge of window (x=1880..2020)
        // must clip to visible window (1880..1920) -> center x=1900, never outside window!
        let clipped_pt = compute_uia_click_point(
            (1880, 100, 2020, 140),
            Some((0, 0, 1920, 1080)),
            None,
            "Button",
            false,
        )
        .unwrap();
        assert_eq!(clipped_pt, (1900, 120));
    }

    #[test]
    fn pair_labels_to_inputs_matches_floating_inside_box_label() {
        let mut field = mk_node("", "Edit", "", 400, 320);
        field.w = 240;
        field.h = 44;
        let labels = vec![UiaLabelNode {
            text: "Email address".into(),
            x: 340,
            y: 312,
            w: 110,
            h: 16,
        }];
        let mut controls = vec![field];
        pair_labels_to_inputs(&mut controls, &labels);
        assert_eq!(controls[0].labeled_by, "Email address");
    }

    fn node(name: &str, control_type: &str, automation_id: &str, x: i32, y: i32) -> UiaControlNode {
        UiaControlNode {
            name: name.into(),
            control_type: control_type.into(),
            automation_id: automation_id.into(),
            help_text: String::new(),
            labeled_by: String::new(),
            value: None,
            is_enabled: true,
            is_editable: false,
            is_password: false,
            x,
            y,
            w: 80,
            h: 32,
            phys_x: x,
            phys_y: y,
            phys_left: x - 40,
            phys_top: y - 16,
            phys_right: x + 40,
            phys_bottom: y + 16,
            has_keyboard_focus: false,
            activated_via_uia: false,
        }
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
