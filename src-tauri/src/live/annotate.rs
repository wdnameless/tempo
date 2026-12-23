//! Click-through transparent annotation overlay (`live-annotate`) for drawing
//! visual labels, bounding boxes, and pointer lines on top of any desktop app.
//!
//! Inspired by Opensky's `overlay.html` / `label.js`: lets the Live agent point
//! at UI controls ("Show me the mute button") safely without touching OS input.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::vision::MonitorRect;

pub const ANNOTATE_WINDOW_LABEL: &str = "live-annotate";
static ANNOTATE_EPOCH: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnnotateKind {
    Label,
    Box,
    Line,
}

impl AnnotateKind {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_lowercase().as_str() {
            "label" => Ok(Self::Label),
            "box" | "rect" | "highlight" => Ok(Self::Box),
            "line" | "arrow" => Ok(Self::Line),
            other => Err(format!("invalid_annotate_kind: {other}")),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotatePayload {
    pub kind: AnnotateKind,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub text: String,
    pub ttl_ms: u64,
}

/// Validates an annotation payload in `[0..1000]` normalized coordinates.
pub fn validate_annotation(
    kind: AnnotateKind,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    text: &str,
) -> Result<(), String> {
    if !(0..=1000).contains(&x) || !(0..=1000).contains(&y) {
        return Err("invalid_annotation_position".into());
    }
    if matches!(kind, AnnotateKind::Box | AnnotateKind::Line)
        && (w <= 0 || h <= 0 || x + w > 1000 || y + h > 1000)
    {
        return Err("invalid_annotation_region".into());
    }
    if kind == AnnotateKind::Label && text.trim().is_empty() {
        return Err("missing_annotation_text".into());
    }
    if text.len() > 300 {
        return Err("annotation_text_too_long".into());
    }
    Ok(())
}

/// Applies Win32 click-through, non-activating, topmost extended window styles.
#[cfg(windows)]
fn apply_clickthrough_styles(win: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging as wam;
    if let Ok(hwnd) = win.hwnd() {
        let h = hwnd.0 as windows_sys::Win32::Foundation::HWND;
        unsafe {
            let ex = wam::GetWindowLongW(h, wam::GWL_EXSTYLE);
            let next = (ex & !(wam::WS_EX_APPWINDOW as i32))
                | (wam::WS_EX_NOACTIVATE as i32)
                | (wam::WS_EX_TOOLWINDOW as i32)
                | (wam::WS_EX_TRANSPARENT as i32)
                | (wam::WS_EX_TOPMOST as i32);
            wam::SetWindowLongW(h, wam::GWL_EXSTYLE, next);
        }
    }
}

#[cfg(not(windows))]
fn apply_clickthrough_styles(_win: &tauri::WebviewWindow) {}

/// Ensures the transparent click-through `live-annotate` window exists, positions
/// it over the target monitor, and emits the annotation marker payload.
pub fn show_annotation(
    app: &AppHandle,
    monitor: Option<&MonitorRect>,
    payload: AnnotatePayload,
) -> Result<(), String> {
    validate_annotation(
        payload.kind,
        payload.x,
        payload.y,
        payload.w,
        payload.h,
        &payload.text,
    )?;

    let (mx, my, mw, mh) = if let Some(m) = monitor {
        (m.x, m.y, m.w.max(100), m.h.max(100))
    } else if let Ok(Some(primary)) = app.primary_monitor() {
        let pos = primary.position();
        let size = primary.size();
        (pos.x, pos.y, size.width.max(100), size.height.max(100))
    } else {
        (0, 0, 1920, 1080)
    };

    let win = if let Some(existing) = app.get_webview_window(ANNOTATE_WINDOW_LABEL) {
        existing
    } else {
        let created = tauri::WebviewWindowBuilder::new(
            app,
            ANNOTATE_WINDOW_LABEL,
            tauri::WebviewUrl::App("index.html?window=live-annotate".into()),
        )
        .title("")
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .shadow(false)
        .visible(false)
        .build()
        .map_err(|e| format!("annotate_window_build_failed: {e}"))?;
        crate::configure_overlay_window_win32(&created);
        let _ = created.set_ignore_cursor_events(true);
        apply_clickthrough_styles(&created);
        created
    };

    let _ = win.set_position(tauri::PhysicalPosition::new(mx, my));
    let _ = win.set_size(tauri::PhysicalSize::new(mw, mh));
    let _ = win.set_ignore_cursor_events(true);
    apply_clickthrough_styles(&win);
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(
                hwnd.0 as windows_sys::Win32::Foundation::HWND,
                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE,
            );
        }
    }
    #[cfg(not(windows))]
    {
        let _ = win.show();
    }

    let _ = app.emit("live://annotate", &payload);

    // Rust-side TTL auto-hide guarantee: never let an invisible fullscreen
    // annotation overlay linger over Tempo or other desktop windows.
    let epoch = ANNOTATE_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    let ttl_ms = payload.ttl_ms.clamp(600, 10_000);
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ttl_ms)).await;
        if ANNOTATE_EPOCH.load(Ordering::SeqCst) == epoch {
            if let Some(w) = app_clone.get_webview_window(ANNOTATE_WINDOW_LABEL) {
                let _ = w.hide();
            }
        }
    });

    Ok(())
}

/// Emits a click-through Action Presence ripple + optional micro-label on `live-annotate`
/// at `(x, y)` in `[0..1000]` monitor coordinates without ever stealing keyboard focus.
pub fn emit_cursor_presence(
    app: &AppHandle,
    monitor: Option<&MonitorRect>,
    x: i32,
    y: i32,
    action: &str,
    label: Option<&str>,
) {
    if !(0..=1000).contains(&x) || !(0..=1000).contains(&y) {
        return;
    }
    let (mx, my, mw, mh) = if let Some(m) = monitor {
        (m.x, m.y, m.w.max(100), m.h.max(100))
    } else if let Ok(Some(primary)) = app.primary_monitor() {
        let pos = primary.position();
        let size = primary.size();
        (pos.x, pos.y, size.width.max(100), size.height.max(100))
    } else {
        (0, 0, 1920, 1080)
    };
    if let Some(win) = app.get_webview_window(ANNOTATE_WINDOW_LABEL) {
        let _ = win.set_position(tauri::PhysicalPosition::new(mx, my));
        let _ = win.set_size(tauri::PhysicalSize::new(mw, mh));
        let _ = win.set_ignore_cursor_events(true);
        apply_clickthrough_styles(&win);
        let _ = crate::show_overlay_no_activate(&win);
    }
    let _ = app.emit(
        "live://cursor",
        serde_json::json!({
            "x": x,
            "y": y,
            "action": action,
            "label": label.unwrap_or(""),
        }),
    );
}

/// Clears all active screen annotations and hides the click-through overlay.
pub fn clear_annotations(app: &AppHandle) {
    ANNOTATE_EPOCH.fetch_add(1, Ordering::SeqCst);
    let _ = app.emit("live://annotate-clear", serde_json::json!({}));
    if let Some(win) = app.get_webview_window(ANNOTATE_WINDOW_LABEL) {
        let _ = win.hide();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_label_box_and_line_bounds() {
        assert!(validate_annotation(AnnotateKind::Label, 500, 400, 0, 0, "Mute").is_ok());
        assert!(validate_annotation(AnnotateKind::Label, 500, 400, 0, 0, "   ").is_err());
        assert!(validate_annotation(AnnotateKind::Box, 100, 100, 200, 150, "Target").is_ok());
        assert!(validate_annotation(AnnotateKind::Box, 900, 100, 200, 150, "Overflow").is_err());
        assert!(validate_annotation(AnnotateKind::Line, 100, 100, 0, 50, "").is_err());
        assert!(validate_annotation(AnnotateKind::Label, -1, 500, 0, 0, "Bad").is_err());
    }

    #[test]
    fn parses_annotate_kind_aliases() {
        assert_eq!(AnnotateKind::parse("label").unwrap(), AnnotateKind::Label);
        assert_eq!(AnnotateKind::parse("highlight").unwrap(), AnnotateKind::Box);
        assert_eq!(AnnotateKind::parse("arrow").unwrap(), AnnotateKind::Line);
        assert!(AnnotateKind::parse("circle").is_err());
    }
}
