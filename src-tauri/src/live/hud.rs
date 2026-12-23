//! Skydive-inspired floating glass command HUD window (`live-hud`).
//!
//! Creates and toggles an always-on-top, frameless, translucent floating command bar
//! centered near the top of the primary monitor. Captures the user's previous foreground
//! HWND via `FocusTracker` before taking focus so commands typed into the HUD seamlessly
//! target the app the user was working in.

use tauri::{AppHandle, Emitter, Manager};

use super::context::FocusTracker;

pub const HUD_WINDOW_LABEL: &str = "live-hud";
const HUD_WIDTH: u32 = 540;
const HUD_DEFAULT_HEIGHT: u32 = 136;
const HUD_MIN_HEIGHT: u32 = 88;
const HUD_MAX_HEIGHT: u32 = 520;
const HUD_TOP_MARGIN: i32 = 42;

/// Toggles or explicitly shows/hides the floating Skydive Live HUD.
/// Returns `true` when the HUD is visible after the call.
pub fn toggle_hud(
    app: &AppHandle,
    open: Option<bool>,
    focus_tracker: &FocusTracker,
) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let currently_visible = win.is_visible().unwrap_or(false);
        let target_open = open.unwrap_or(!currently_visible);
        if target_open {
            focus_tracker.capture_if_external();
            crate::configure_interactive_overlay_win32(&win);
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
            Ok(true)
        } else {
            let _ = win.hide();
            let _ = focus_tracker.restore_previous();
            let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": false }));
            Ok(false)
        }
    } else {
        if open == Some(false) {
            return Ok(false);
        }
        focus_tracker.capture_if_external();
        let (x, y) = primary_top_center(app, HUD_WIDTH);
        let win = tauri::WebviewWindowBuilder::new(
            app,
            HUD_WINDOW_LABEL,
            tauri::WebviewUrl::App("src/overlay/hud.html".into()),
        )
        .title("")
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .shadow(false)
        .visible(false)
        .inner_size(f64::from(HUD_WIDTH), f64::from(HUD_DEFAULT_HEIGHT))
        .build()
        .map_err(|e| format!("hud_window_build_failed: {e}"))?;

        crate::configure_interactive_overlay_win32(&win);
        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
        Ok(true)
    }
}

pub fn clamp_hud_height(height: u32) -> u32 {
    height.clamp(HUD_MIN_HEIGHT, HUD_MAX_HEIGHT)
}

/// Resizes the floating HUD height smoothly as inline answer/telemetry drawers open.
pub fn resize_hud(app: &AppHandle, height: u32) -> Result<(), String> {
    let clamped = clamp_hud_height(height);
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::HWND;
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
            };
            let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
            let phys_w = (f64::from(HUD_WIDTH) * scale).round() as i32;
            let phys_h = (f64::from(clamped) * scale).round() as i32;
            if let Ok(hwnd) = win.hwnd() {
                unsafe {
                    let _ = SetWindowPos(
                        hwnd.0 as HWND,
                        HWND_TOPMOST,
                        0,
                        0,
                        phys_w,
                        phys_h,
                        SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOZORDER,
                    );
                }
            }
        }
        #[cfg(not(windows))]
        {
            win.set_size(tauri::LogicalSize::new(
                f64::from(HUD_WIDTH),
                f64::from(clamped),
            ))
            .map_err(|e| format!("hud_resize_failed: {e}"))?;
        }
    }
    Ok(())
}

/// Physical pixel rectangle used for Auto-Dodge HUD geometry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HudRect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

/// Pure Auto-Dodge solver: if `(target_x, target_y)` falls inside `hud` (expanded by
/// 24px safety margin), returns the nearest non-overlapping anchor inside `work` with
/// at least 28px clearance so the floating HUD glides away instead of blocking a click.
pub fn compute_dodge_position(
    hud: HudRect,
    target_x: i32,
    target_y: i32,
    work: HudRect,
) -> Option<(i32, i32)> {
    const HIT_MARGIN: i32 = 24;
    const CLEARANCE: i32 = 28;
    const EDGE_PAD: i32 = 20;

    let overlaps = target_x >= hud.x - HIT_MARGIN
        && target_x <= hud.x + hud.w + HIT_MARGIN
        && target_y >= hud.y - HIT_MARGIN
        && target_y <= hud.y + hud.h + HIT_MARGIN;
    if !overlaps {
        return None;
    }

    let min_x = work.x + EDGE_PAD;
    let max_x = (work.x + work.w - hud.w - EDGE_PAD).max(min_x);
    let min_y = work.y + EDGE_PAD;
    let max_y = (work.y + work.h - hud.h - EDGE_PAD).max(min_y);
    let mid_x = (work.x + (work.w - hud.w) / 2).clamp(min_x, max_x);

    let candidates = [
        (mid_x, min_y),
        (min_x, min_y),
        (max_x, min_y),
        (max_x, max_y),
        (min_x, max_y),
        (mid_x, max_y),
    ];

    candidates
        .into_iter()
        .filter(|&(cx, cy)| {
            !(target_x >= cx - CLEARANCE
                && target_x <= cx + hud.w + CLEARANCE
                && target_y >= cy - CLEARANCE
                && target_y <= cy + hud.h + CLEARANCE)
        })
        .min_by_key(|&(cx, cy)| {
            let dx = i64::from(cx - hud.x);
            let dy = i64::from(cy - hud.y);
            dx * dx + dy * dy
        })
}

/// Smoothly moves `live-hud` out of the way via Win32 `SetWindowPos` if a GUI click/scroll
/// targets underneath the floating capsule (zero hide/show flicker).
pub fn dodge_hud_for_point(app: &AppHandle, phys_x: i32, phys_y: i32) -> bool {
    let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) else {
        return false;
    };
    if !crate::is_overlay_visible_native(&win) {
        return false;
    }
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        return false;
    };
    let hud_rect = HudRect {
        x: pos.x,
        y: pos.y,
        w: size.width as i32,
        h: size.height as i32,
    };
    let work = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .map(|m| {
            let a = m.work_area();
            HudRect {
                x: a.position.x,
                y: a.position.y,
                w: a.size.width as i32,
                h: a.size.height as i32,
            }
        })
        .unwrap_or(HudRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
        });

    let Some((nx, ny)) = compute_dodge_position(hud_rect, phys_x, phys_y, work) else {
        return false;
    };

    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
        };
        unsafe {
            let _ = SetWindowPos(
                hwnd.0 as HWND,
                HWND_TOPMOST,
                nx,
                ny,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
            );
        }
        return true;
    }

    #[cfg(not(windows))]
    {
        let _ = win.set_position(tauri::PhysicalPosition::new(nx, ny));
        true
    }
    #[cfg(windows)]
    false
}

/// Hides the floating HUD if it exists (used on app shutdown or cleanup).
pub fn hide_hud(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.hide();
    }
}

fn primary_top_center(app: &AppHandle, width: u32) -> (i32, i32) {
    if let Ok(Some(primary)) = app.primary_monitor() {
        let pos = primary.position();
        let size = primary.size();
        let x = pos.x + ((size.width as i32 - width as i32) / 2).max(16);
        let y = pos.y + HUD_TOP_MARGIN;
        return (x, y);
    }
    (400, HUD_TOP_MARGIN)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_hud_height_enforces_bounds() {
        assert_eq!(clamp_hud_height(10), HUD_MIN_HEIGHT);
        assert_eq!(clamp_hud_height(220), 220);
        assert_eq!(clamp_hud_height(9999), HUD_MAX_HEIGHT);
    }

    #[test]
    fn auto_dodge_skips_when_clear_and_moves_to_nearest_safe_anchor_on_overlap() {
        let work = HudRect { x: 0, y: 0, w: 1920, h: 1040 };
        let hud = HudRect { x: 690, y: 42, w: 540, h: 120 };

        // Click far below HUD -> no dodge needed
        assert_eq!(compute_dodge_position(hud, 960, 600, work), None);

        // Click directly under HUD -> moves to nearest non-overlapping anchor
        let (nx, ny) = compute_dodge_position(hud, 900, 90, work).expect("should dodge");
        assert!(
            !(900 >= nx - 28 && 900 <= nx + hud.w + 28 && 90 >= ny - 28 && 90 <= ny + hud.h + 28),
            "new HUD anchor ({nx},{ny}) must clear click target"
        );
    }
}
