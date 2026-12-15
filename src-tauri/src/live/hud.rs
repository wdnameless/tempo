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
        .title("Tempo Live HUD")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .inner_size(f64::from(HUD_WIDTH), f64::from(HUD_DEFAULT_HEIGHT))
        .build()
        .map_err(|e| format!("hud_window_build_failed: {e}"))?;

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
        win.set_size(tauri::LogicalSize::new(
            f64::from(HUD_WIDTH),
            f64::from(clamped),
        ))
        .map_err(|e| format!("hud_resize_failed: {e}"))?;
    }
    Ok(())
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
}
