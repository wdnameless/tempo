//! Always-on-top minimalist floating companion widget (`live-hud`), inspired by
//! Skydive's compact orb + glass pill with one-click expansion to activity log
//! or fullscreen Tempo Live chat.

use tauri::{AppHandle, Emitter, Manager, WindowEvent};

use super::context::FocusTracker;

pub const HUD_WINDOW_LABEL: &str = "live-hud";
const HUD_COMPACT_WIDTH: u32 = 360;
const HUD_COMPACT_HEIGHT: u32 = 104;
const HUD_MIN_WIDTH: u32 = 280;
const HUD_MAX_WIDTH: u32 = 640;
const HUD_MIN_HEIGHT: u32 = 96;
const HUD_MAX_HEIGHT: u32 = 640;
const HUD_TOP_MARGIN: i32 = 22;

/// Pre-builds the hidden `live-hud` WebView2 window at startup so revealing
/// it when Live starts never cold-boots a WebView2 controller synchronously.
pub fn prepare_hud_window(app: &AppHandle) -> Result<bool, String> {
    if app.get_webview_window(HUD_WINDOW_LABEL).is_some() {
        return Ok(true);
    }
    build_hud_window(app, false)?;
    Ok(true)
}

/// Shows the detached floating widget passively (without stealing keyboard focus
/// from the active window) when Live starts automatically.
pub fn show_hud_passive(app: &AppHandle) -> Result<bool, String> {
    let win = if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        win
    } else {
        build_hud_window(app, false)?
    };
    if !crate::is_overlay_visible_native(&win) {
        let (x, y) = primary_top_center(app, HUD_COMPACT_WIDTH);
        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    }
    let _ = win.unminimize();
    let _ = crate::show_overlay_no_activate(&win);
    let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
    Ok(true)
}

fn build_hud_window(app: &AppHandle, focused: bool) -> Result<tauri::WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(HUD_WINDOW_LABEL) {
        return Ok(existing);
    }
    let (x, y) = primary_top_center(app, HUD_COMPACT_WIDTH);
    // Route through `index.html?window=live-hud` — secondary HTML entrypoints
    // (`src/overlay/*.html`) fail to initialize WebView2 on Windows, whereas
    // `index.html?window=<name>` shares the verified single-document boot path.
    let win = crate::apply_cdp_args(tauri::WebviewWindowBuilder::new(
        app,
        HUD_WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html?window=live-hud".into()),
    ))
    .title("Tempo Live Companion")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(focused)
    .resizable(true)
    .min_inner_size(f64::from(HUD_MIN_WIDTH), f64::from(HUD_MIN_HEIGHT))
    .shadow(false)
    .inner_size(f64::from(HUD_COMPACT_WIDTH), f64::from(HUD_COMPACT_HEIGHT))
    .build()
    .map_err(|e| format!("hud_window_build_failed: {e}"))?;

    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));

    let app_handle = app.clone();
    let win_clone = win.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = win_clone.hide();
            crate::hide_overlay_no_activate(&win_clone);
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
        let currently_visible = crate::is_overlay_visible_native(&win);
        let target_open = open.unwrap_or(!currently_visible);
        if target_open {
            focus_tracker.capture_if_external();
            if !currently_visible {
                let (x, y) = primary_top_center(app, HUD_COMPACT_WIDTH);
                let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
            }
            let _ = win.unminimize();
            let _ = win.show();
            let _ = crate::show_overlay_no_activate(&win);
            let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
            Ok(true)
        } else {
            let _ = win.hide();
            crate::hide_overlay_no_activate(&win);
            let _ = focus_tracker.restore_previous();
            let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": false }));
            Ok(false)
        }
    } else {
        if open == Some(false) {
            return Ok(false);
        }
        focus_tracker.capture_if_external();
        let win = build_hud_window(app, false)?;
        let _ = win.unminimize();
        let _ = win.show();
        let _ = crate::show_overlay_no_activate(&win);
        let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
        Ok(true)
    }
}

pub fn clamp_hud_height(height: u32) -> u32 {
    height.clamp(HUD_MIN_HEIGHT, HUD_MAX_HEIGHT)
}

pub fn clamp_hud_width(width: u32) -> u32 {
    width.clamp(HUD_MIN_WIDTH, HUD_MAX_WIDTH)
}

/// Resizes the floating widget smoothly when toggling between compact companion pill
/// and expanded activity drawer.
pub fn resize_hud(app: &AppHandle, width: Option<u32>, height: u32) -> Result<(), String> {
    let clamped_h = clamp_hud_height(height);
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let target_w = match width {
            Some(w) => clamp_hud_width(w),
            None => win
                .inner_size()
                .ok()
                .and_then(|s| {
                    let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
                    let logical_w = (f64::from(s.width) / scale).round() as u32;
                    (logical_w >= HUD_MIN_WIDTH).then_some(logical_w)
                })
                .unwrap_or(HUD_COMPACT_WIDTH),
        };
        win.set_size(tauri::LogicalSize::new(
            f64::from(target_w),
            f64::from(clamped_h),
        ))
        .map_err(|e| format!("hud_resize_failed: {e}"))?;
    }
    Ok(())
}

/// Hides the floating widget if it exists (used on app shutdown or cleanup).
pub fn hide_hud(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let _ = win.hide();
        crate::hide_overlay_no_activate(&win);
        let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": false }));
    }
}

fn primary_top_center(app: &AppHandle, width: u32) -> (i32, i32) {
    if let Ok(Some(primary)) = app.primary_monitor() {
        let pos = primary.position();
        let size = primary.size();
        let scale = primary.scale_factor().max(1.0);
        let phys_w = (f64::from(width) * scale).round() as i32;
        let x = pos.x + ((size.width as i32 - phys_w) / 2).max(16);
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
        assert_eq!(HUD_MIN_HEIGHT, 96);
        assert_eq!(HUD_COMPACT_HEIGHT, 104);
        assert_eq!(clamp_hud_height(220), 220);
        assert_eq!(clamp_hud_height(9999), HUD_MAX_HEIGHT);
        assert_eq!(clamp_hud_width(100), HUD_MIN_WIDTH);
        assert_eq!(clamp_hud_width(440), 440);
        assert_eq!(clamp_hud_width(2000), HUD_MAX_WIDTH);
    }
}
