//! Always-on-top detached floating agent activity widget (`live-hud`).
//!
//! Creates and toggles an always-on-top, frameless, translucent floating widget
//! that runs autonomously outside the main Tempo window (even while Tempo is
//! minimized to the system tray). Captures the user's previous foreground HWND
//! via `FocusTracker` before taking focus so commands target the active app.

use tauri::{AppHandle, Emitter, Manager, WindowEvent};

use super::context::FocusTracker;

pub const HUD_WINDOW_LABEL: &str = "live-hud";
const HUD_WIDTH: u32 = 440;
const HUD_DEFAULT_HEIGHT: u32 = 340;
const HUD_MIN_WIDTH: u32 = 340;
const HUD_MIN_HEIGHT: u32 = 96;
const HUD_MAX_HEIGHT: u32 = 640;
const HUD_TOP_MARGIN: i32 = 36;
const HUD_RIGHT_MARGIN: i32 = 24;

/// Shows the detached floating widget passively (without stealing keyboard focus
/// from the active window) when Live starts automatically.
pub fn show_hud_passive(app: &AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
        return Ok(true);
    }
    let (x, y) = primary_top_right(app, HUD_WIDTH);
    let win = build_hud_window(app, false)?;
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = win.show();
    let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
    Ok(true)
}

fn build_hud_window(app: &AppHandle, focused: bool) -> Result<tauri::WebviewWindow, String> {
    // Route through `index.html?window=live-hud` — secondary HTML entrypoints
    // (`src/overlay/*.html`) fail to initialize WebView2 on Windows, whereas
    // `index.html?window=<name>` shares the verified single-document boot path.
    let win = tauri::WebviewWindowBuilder::new(
        app,
        HUD_WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html?window=live-hud".into()),
    )
    .title("Tempo Live Agent")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(focused)
    .resizable(true)
    .min_inner_size(f64::from(HUD_MIN_WIDTH), f64::from(HUD_MIN_HEIGHT))
    .shadow(false)
    .inner_size(f64::from(HUD_WIDTH), f64::from(HUD_DEFAULT_HEIGHT))
    .build()
    .map_err(|e| format!("hud_window_build_failed: {e}"))?;

    let app_handle = app.clone();
    let win_clone = win.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = win_clone.hide();
            let _ = app_handle.emit(
                "live://hud-visibility",
                serde_json::json!({ "visible": false }),
            );
        }
    });
    Ok(win)
}

/// Toggles or explicitly shows/hides the detached floating agent widget.
/// Returns `true` when the widget is visible after the call.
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
            let _ = win.unminimize();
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
        let (x, y) = primary_top_right(app, HUD_WIDTH);
        let win = build_hud_window(app, true)?;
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

/// Resizes the floating widget height smoothly when collapsing/expanding the log.
pub fn resize_hud(app: &AppHandle, height: u32) -> Result<(), String> {
    let clamped = clamp_hud_height(height);
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let current_width = win
            .inner_size()
            .ok()
            .and_then(|s| {
                let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
                let logical_w = (f64::from(s.width) / scale).round() as u32;
                (logical_w >= HUD_MIN_WIDTH).then_some(logical_w)
            })
            .unwrap_or(HUD_WIDTH);
        win.set_size(tauri::LogicalSize::new(
            f64::from(current_width),
            f64::from(clamped),
        ))
        .map_err(|e| format!("hud_resize_failed: {e}"))?;
    }
    Ok(())
}

/// Hides the floating widget if it exists (used on app shutdown or cleanup).
pub fn hide_hud(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.hide();
        let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": false }));
    }
}

fn primary_top_right(app: &AppHandle, width: u32) -> (i32, i32) {
    if let Ok(Some(primary)) = app.primary_monitor() {
        let pos = primary.position();
        let size = primary.size();
        let scale = primary.scale_factor().max(1.0);
        let phys_w = (f64::from(width) * scale).round() as i32;
        let x = pos.x + (size.width as i32 - phys_w - HUD_RIGHT_MARGIN).max(16);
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
