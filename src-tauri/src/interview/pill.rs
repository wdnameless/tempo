// src-tauri/src/interview/pill.rs
//! Floating overlay window ("interview pill"), stealth, and opacity controls.

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const PILL_LABEL: &str = "interview-pill";
pub const PILL_URL: &str = "index.html?window=interview-pill";
pub const PILL_WIDTH: f64 = 520.0;
pub const PILL_HEIGHT: f64 = 64.0;

/// Pure clamp for pill window opacity between 0.2 (20%) and 1.0 (100%).
pub fn clamp_opacity(opacity: f64) -> f64 {
    if opacity.is_nan() {
        return 1.0;
    }
    opacity.clamp(0.2, 1.0)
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

    builder
        .build()
        .map_err(|e| format!("Failed to create interview pill overlay: {e}"))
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
        win.show().map_err(|e| format!("Failed to show pill overlay: {e}"))?;
        let _ = app.emit("pill://visibility", true);
    } else {
        #[cfg(windows)]
        super::loopback::stop_pill_session(app)?;
        win.hide().map_err(|e| format!("Failed to hide pill overlay: {e}"))?;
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
    if let Some(win) = app.get_webview_window(PILL_LABEL) {
        crate::interview::stealth::set_stealth(&win, stealth)?;
    }
    let _ = app.emit("pill://stealth", stealth);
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
}


