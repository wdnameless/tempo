// src-tauri/src/interview/pill.rs
//! Floating Echo-style overlay window ("interview pill"), pop-out/dock-back, stealth, and opacity controls.

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const PILL_LABEL: &str = "interview-pill";
pub const PILL_URL: &str = "index.html?window=interview-pill";
pub const PILL_WIDTH: f64 = 620.0;
pub const PILL_HEIGHT: f64 = 56.0;
const PILL_TOP_OFFSET: f64 = 36.0;

/// Pure clamp for pill window opacity between 0.2 (20%) and 1.0 (100%).
pub fn clamp_opacity(opacity: f64) -> f64 {
    if opacity.is_nan() {
        return 1.0;
    }
    opacity.clamp(0.2, 1.0)
}

/// Computes logical top-center (x, y) position on a monitor for the floating window.
pub fn top_center_position(monitor_logical_w: f64, window_w: f64, y_offset: f64) -> (f64, f64) {
    let x = ((monitor_logical_w - window_w) / 2.0).max(16.0);
    (x, y_offset.max(0.0))
}

fn position_top_center(win: &WebviewWindow) {
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let scale = monitor.scale_factor().max(1.0);
        let logical_w = monitor.size().width as f64 / scale;
        let (x, y) = top_center_position(logical_w, PILL_WIDTH, PILL_TOP_OFFSET);
        let _ = win.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)));
    }
}

/// Builds a hidden floating overlay window for the interview pill.
pub fn build_pill_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(win) = app.get_webview_window(PILL_LABEL) {
        return Ok(win);
    }

    let builder = crate::apply_cdp_args(WebviewWindowBuilder::new(
        app,
        PILL_LABEL,
        WebviewUrl::App(PILL_URL.into()),
    ))
    .title("Tempo — Interview")
    .inner_size(PILL_WIDTH, PILL_HEIGHT)
    .resizable(true)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .focused(false)
    .visible(false);

    let win = builder
        .build()
        .map_err(|e| format!("Failed to create interview pill overlay: {e}"))?;

    position_top_center(&win);
    // Inherit active stealth state before the window is ever revealed.
    let _ = super::stealth::apply_stealth_to_window(&win, super::stealth::is_stealth_enabled(), true);
    Ok(win)
}

/// Toggles or sets visibility of the interview pill overlay.
pub fn toggle_interview_pill(app: &AppHandle, open: Option<bool>) -> Result<(), String> {
    let win = match app.get_webview_window(PILL_LABEL) {
        Some(w) => w,
        None => {
            if matches!(open, Some(false)) {
                return Ok(());
            }
            build_pill_window(app)?
        }
    };

    let is_visible = win.is_visible().unwrap_or(false);
    let should_show = match open {
        Some(true) => true,
        Some(false) => false,
        None => !is_visible,
    };

    if should_show {
        // Always enforce current stealth state immediately before reveal.
        let _ = super::stealth::apply_stealth_to_window(
            &win,
            super::stealth::is_stealth_enabled(),
            true,
        );
        win.show()
            .map_err(|e| format!("Failed to show pill overlay: {e}"))?;
        let _ = app.emit("pill://visibility", true);
    } else {
        #[cfg(windows)]
        super::loopback::stop_pill_session(app)?;
        win.hide()
            .map_err(|e| format!("Failed to hide pill overlay: {e}"))?;
        let _ = app.emit("pill://visibility", false);
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri IPC Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn pill_show(app: AppHandle) -> Result<(), String> {
    toggle_interview_pill(&app, Some(true))
}

#[tauri::command]
pub async fn pill_hide(app: AppHandle) -> Result<(), String> {
    toggle_interview_pill(&app, Some(false))
}

#[tauri::command]
pub async fn pill_toggle(app: AppHandle) -> Result<(), String> {
    toggle_interview_pill(&app, None)
}

/// Pops the Interview module out into the standalone Echo-style floating window.
/// Expands the floating panel and optionally hides the main Tempo window.
#[tauri::command]
pub async fn pill_popout(app: AppHandle, hide_main: Option<bool>) -> Result<(), String> {
    let existed = app.get_webview_window(PILL_LABEL).is_some();
    toggle_interview_pill(&app, Some(true))?;
    if let Some(win) = app.get_webview_window(PILL_LABEL) {
        if !existed {
            position_top_center(&win);
        }
        let _ = win.set_focus();
    }
    if hide_main.unwrap_or(false) {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.hide();
        }
    }
    let _ = app.emit("pill://popout", true);
    Ok(())
}

/// Docks the floating Interview window back into the main Tempo window.
#[tauri::command]
pub async fn pill_dock_back(app: AppHandle) -> Result<(), String> {
    toggle_interview_pill(&app, Some(false))?;
    if let Some(main) = app.get_webview_window("main") {
        let _ = super::stealth::apply_stealth_to_window(
            &main,
            super::stealth::is_stealth_enabled(),
            false,
        );
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    Ok(())
}

#[tauri::command]
pub async fn pill_set_opacity(app: AppHandle, opacity: f64) -> Result<(), String> {
    let clamped = clamp_opacity(opacity);
    if let Some(win) = app.get_webview_window(PILL_LABEL) {
        let _ = win.emit("pill://opacity", clamped);
    }
    let _ = app.emit("pill://opacity", clamped);
    Ok(())
}

#[tauri::command]
pub async fn pill_set_pinned(app: AppHandle, pinned: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(PILL_LABEL) {
        win.set_always_on_top(pinned)
            .map_err(|e| format!("Failed to set always_on_top: {e}"))?;
    }
    let _ = app.emit("pill://pinned", pinned);
    Ok(())
}

#[tauri::command]
pub async fn pill_set_stealth(app: AppHandle, stealth: bool) -> Result<(), String> {
    super::stealth::apply_stealth_all(&app, stealth)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_opacity_clamp() {
        assert!((clamp_opacity(0.5) - 0.5).abs() < f64::EPSILON);
        assert!((clamp_opacity(0.0) - 0.2).abs() < f64::EPSILON);
        assert!((clamp_opacity(-1.0) - 0.2).abs() < f64::EPSILON);
        assert!((clamp_opacity(0.19) - 0.2).abs() < f64::EPSILON);
        assert!((clamp_opacity(0.2) - 0.2).abs() < f64::EPSILON);
        assert!((clamp_opacity(1.0) - 1.0).abs() < f64::EPSILON);
        assert!((clamp_opacity(1.5) - 1.0).abs() < f64::EPSILON);
        assert!((clamp_opacity(f64::NAN) - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn test_top_center_position() {
        assert_eq!(top_center_position(1920.0, 620.0, 36.0), (650.0, 36.0));
        assert_eq!(top_center_position(500.0, 620.0, 36.0), (16.0, 36.0));
    }
}
