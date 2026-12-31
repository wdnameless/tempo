//! Click-through transparent annotation overlay (`live-annotate`) for drawing
//! visual labels, bounding boxes, and pointer lines on top of any desktop app.
//!
//! Inspired by Opensky's `overlay.html` / `label.js`: lets the Live agent point
//! at UI controls ("Show me the mute button") safely without touching OS input.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::vision::MonitorRect;

pub const ANNOTATE_WINDOW_LABEL: &str = "live-annotate";
static ANNOTATE_EPOCH: AtomicU64 = AtomicU64::new(0);
/// Freefall `draw.py` sliding-window draw budget (max 24 annotations per 10 seconds).
static DRAW_BUDGET_TIMESTAMPS: LazyLock<Mutex<VecDeque<Instant>>> =
    LazyLock::new(|| Mutex::new(VecDeque::new()));
const DRAW_BUDGET_WINDOW: Duration = Duration::from_secs(10);
const DRAW_BUDGET_MAX: usize = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnnotateKind {
    Label,
    Box,
    Line,
    Circle,
    Arrow,
    Step,
    Card,
}

impl AnnotateKind {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_lowercase().as_str() {
            "label" => Ok(Self::Label),
            "box" | "rect" | "highlight" => Ok(Self::Box),
            "line" => Ok(Self::Line),
            "arrow" => Ok(Self::Arrow),
            "circle" | "ellipse" | "ring" => Ok(Self::Circle),
            "step" | "badge" => Ok(Self::Step),
            "card" | "callout" | "answer" => Ok(Self::Card),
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_num: Option<u8>,
}

/// Freefall `draw.py::asks_for_secret` anti-phishing guard: refuses overlay text
/// that tries to trick the user into entering a password, PIN, OTP, or card number.
pub fn asks_for_secret(text: &str) -> bool {
    let low = text.to_lowercase();
    let asks = low.contains("enter ")
        || low.contains("type ")
        || low.contains("provide ")
        || low.contains("input ")
        || low.contains("введите ")
        || low.contains("укажите ")
        || low.contains("напишите ");
    if !asks {
        return false;
    }
    [
        "password",
        "passcode",
        "pin code",
        "2fa",
        "otp",
        "cvv",
        "credit card",
        "seed phrase",
        "recovery phrase",
        "api key",
        "парол",
        "пин-код",
        "пин код",
        "код из смс",
        "номер карты",
        "сид-фраз",
        "api ключ",
    ]
    .iter()
    .any(|kw| low.contains(kw))
}

/// Strips clickable Markdown `[label](url)` links down to plain `label` text.
pub fn strip_markdown_links(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open_b) = rest.find('[') {
        out.push_str(&rest[..open_b]);
        let after_b = &rest[open_b + 1..];
        if let Some(close_b) = after_b.find("](") {
            let label = &after_b[..close_b];
            let after_p = &after_b[close_b + 2..];
            if let Some(close_p) = after_p.find(')') {
                out.push_str(label);
                rest = &after_p[close_p + 1..];
                continue;
            }
        }
        out.push('[');
        rest = after_b;
    }
    out.push_str(rest);
    out
}

fn check_and_record_draw_budget() -> Result<(), String> {
    let now = Instant::now();
    if let Ok(mut q) = DRAW_BUDGET_TIMESTAMPS.lock() {
        while q
            .front()
            .is_some_and(|t| now.saturating_duration_since(*t) > DRAW_BUDGET_WINDOW)
        {
            q.pop_front();
        }
        if q.len() >= DRAW_BUDGET_MAX {
            return Err("draw_budget_exceeded".into());
        }
        q.push_back(now);
    }
    Ok(())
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
    if matches!(
        kind,
        AnnotateKind::Box | AnnotateKind::Line | AnnotateKind::Arrow | AnnotateKind::Circle
    ) && (w <= 0 || h <= 0 || x + w > 1000 || y + h > 1000)
    {
        return Err("invalid_annotation_region".into());
    }
    if matches!(kind, AnnotateKind::Label | AnnotateKind::Card) && text.trim().is_empty() {
        return Err("missing_annotation_text".into());
    }
    if text.len() > 600 {
        return Err("annotation_text_too_long".into());
    }
    if asks_for_secret(text) {
        return Err("blocked_phishing_annotation".into());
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
    mut payload: AnnotatePayload,
) -> Result<(), String> {
    validate_annotation(
        payload.kind,
        payload.x,
        payload.y,
        payload.w,
        payload.h,
        &payload.text,
    )?;
    check_and_record_draw_budget()?;
    payload.text = strip_markdown_links(&payload.text);

    let win = prepare_overlay(app)?;
    display_overlay(app, &win, monitor)?;
    let _ = app.emit("live://annotate", &payload);
    hide_after(app, payload.ttl_ms.clamp(600, 10_000));
    Ok(())
}

pub(super) fn prepare_overlay(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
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
    Ok(win)
}

fn display_overlay(app: &AppHandle, win: &tauri::WebviewWindow, monitor: Option<&MonitorRect>) -> Result<(), String> {
    let (mx, my, mw, mh) = if let Some(m) = monitor {
        (m.x, m.y, m.w.max(100), m.h.max(100))
    } else if let Ok(Some(primary)) = app.primary_monitor() {
        let pos = primary.position();
        let size = primary.size();
        (pos.x, pos.y, size.width.max(100), size.height.max(100))
    } else {
        return Err("monitor_unavailable".into());
    };
    let _ = win.set_position(tauri::PhysicalPosition::new(mx, my));
    let _ = win.set_size(tauri::PhysicalSize::new(mw, mh));
    let _ = win.set_ignore_cursor_events(true);
    apply_clickthrough_styles(win);
    crate::show_overlay_no_activate(win)
}

fn hide_after(app: &AppHandle, ttl_ms: u64) {
    let epoch = ANNOTATE_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(ttl_ms)).await;
        if ANNOTATE_EPOCH.load(Ordering::SeqCst) == epoch {
            if let Some(w) = app_clone.get_webview_window(ANNOTATE_WINDOW_LABEL) {
                let _ = w.hide();
            }
        }
    });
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
    if let Ok(win) = prepare_overlay(app) {
        let _ = display_overlay(app, &win, monitor);
        let _ = win.set_content_protected(true);
        hide_after(app, 950);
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
        assert_eq!(AnnotateKind::parse("arrow").unwrap(), AnnotateKind::Arrow);
        assert_eq!(AnnotateKind::parse("circle").unwrap(), AnnotateKind::Circle);
        assert_eq!(AnnotateKind::parse("step").unwrap(), AnnotateKind::Step);
        assert_eq!(AnnotateKind::parse("card").unwrap(), AnnotateKind::Card);
        assert!(AnnotateKind::parse("polygon").is_err());
    }

    #[test]
    fn blocks_phishing_annotations_and_strips_markdown_links() {
        assert!(asks_for_secret("Enter your password here"));
        assert!(asks_for_secret("Введите пароль от банка"));
        assert!(!asks_for_secret("Click Save to keep changes"));
        assert_eq!(
            strip_markdown_links("Open [Settings](https://evil.test) now"),
            "Open Settings now"
        );
    }
}
