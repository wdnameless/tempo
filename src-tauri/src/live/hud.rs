//! Always-on-top minimalist floating companion widget (`live-hud`), inspired by
//! Skydive's compact orb + glass pill with a frameless below-pill caption card.

use std::sync::{LazyLock, Mutex};

use tauri::{AppHandle, Emitter, Manager, WindowEvent};

use super::context::FocusTracker;

pub const HUD_WINDOW_LABEL: &str = "live-hud";
const HUD_COMPACT_WIDTH: u32 = 420;
const HUD_COMPACT_HEIGHT: u32 = 112;
const HUD_MIN_WIDTH: u32 = 280;
const HUD_MAX_WIDTH: u32 = 640;
const HUD_MIN_HEIGHT: u32 = 96;
const HUD_MAX_HEIGHT: u32 = 480;
const HUD_TOP_MARGIN: i32 = 22;
const MAX_RECENT_TRANSCRIPTS: usize = 12;

static RECENT_TRANSCRIPTS: LazyLock<Mutex<Vec<serde_json::Value>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

fn transcript_turn_prefix(val: &serde_json::Value) -> Option<&str> {
    let id = val.get("id").and_then(|v| v.as_str())?;
    let idx = id.find(':')?;
    (idx > 0).then_some(&id[..idx])
}

/// Records a `live://transcript` payload in the bounded ring buffer (merging
/// streaming deltas for the same turn prefix) so `live-hud` always hydrates
/// recent captions even when opened mid-session.
pub fn record_transcript(payload: &serde_json::Value) {
    let text = payload
        .get("text")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    if text.is_empty() {
        return;
    }
    let role = payload.get("role").and_then(|v| v.as_str()).unwrap_or("model");
    let prefix = transcript_turn_prefix(payload);
    let id = payload.get("id").and_then(|v| v.as_str());

    if let Ok(mut buf) = RECENT_TRANSCRIPTS.lock() {
        if let Some(pos) = buf.iter().position(|item| {
            let item_id = item.get("id").and_then(|v| v.as_str());
            let item_role = item.get("role").and_then(|v| v.as_str()).unwrap_or("model");
            let item_prefix = transcript_turn_prefix(item);
            (id.is_some() && item_id == id)
                || (prefix.is_some() && item_role == role && item_prefix == prefix)
        }) {
            buf[pos] = payload.clone();
            return;
        }
        buf.push(payload.clone());
        if buf.len() > MAX_RECENT_TRANSCRIPTS {
            let drain = buf.len() - MAX_RECENT_TRANSCRIPTS;
            buf.drain(0..drain);
        }
    }
}

/// Records a transcript payload and emits `live://transcript` to all windows.
pub fn emit_transcript(app: &AppHandle, payload: serde_json::Value) {
    record_transcript(&payload);
    let _ = app.emit("live://transcript", payload);
}

/// Returns recent transcript entries for immediate HUD caption hydration.
pub fn recent_transcripts() -> Vec<serde_json::Value> {
    RECENT_TRANSCRIPTS
        .lock()
        .map(|buf| buf.clone())
        .unwrap_or_default()
}

/// Clears cached recent transcripts (called on new session start or manual clear).
pub fn clear_recent_transcripts() {
    if let Ok(mut buf) = RECENT_TRANSCRIPTS.lock() {
        buf.clear();
    }
}

/// Pre-builds the hidden `live-hud` WebView2 window at startup so revealing
/// it when Live starts never cold-boots a WebView2 controller synchronously.
pub fn prepare_hud_window(app: &AppHandle) -> Result<bool, String> {
    if app.get_webview_window(HUD_WINDOW_LABEL).is_some() {
        return Ok(true);
    }
    build_hud_window(app)?;
    Ok(true)
}

/// Shows the detached floating widget passively (without stealing keyboard focus
/// from the active window) when Live starts automatically.
pub fn show_hud_passive(app: &AppHandle) -> Result<bool, String> {
    let win = if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        win
    } else {
        build_hud_window(app)?
    };
    if !crate::is_overlay_visible_native(&win) {
        let (x, y) = primary_top_center(app, HUD_COMPACT_WIDTH);
        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    }
    crate::configure_overlay_window_win32(&win);
    super::modes::hide_captions(app);
    let _ = crate::show_overlay_no_activate(&win);
    let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
    Ok(true)
}

fn build_hud_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(HUD_WINDOW_LABEL) {
        return Ok(existing);
    }
    let (x, y) = primary_top_center(app, HUD_COMPACT_WIDTH);
    // Match `build_bounded_stt_overlay`: empty title, non-resizable, non-maximizable,
    // non-minimizable, non-closable, shadowless transparent window + Win32 WS_POPUP
    // and DWM border-none attributes so Windows never renders a 1px white frame or
    // pale-blue titlebar strip.
    let win = crate::apply_cdp_args(tauri::WebviewWindowBuilder::new(
        app,
        HUD_WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html?window=live-hud".into()),
    ))
    .title("")
    .decorations(false)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .closable(false)
    .shadow(false)
    .focusable(false)
    .inner_size(f64::from(HUD_COMPACT_WIDTH), f64::from(HUD_COMPACT_HEIGHT))
    .build()
    .map_err(|e| format!("hud_window_build_failed: {e}"))?;

    crate::configure_overlay_window_win32(&win);
    let _ = win.set_position(tauri::PhysicalPosition::new(x, y));

    let app_handle = app.clone();
    let win_clone = win.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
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
            crate::configure_overlay_window_win32(&win);
            super::modes::hide_captions(app);
            let _ = crate::show_overlay_no_activate(&win);
            let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": true }));
            Ok(true)
        } else {
            crate::hide_overlay_no_activate(&win);
            let _ = focus_tracker.restore_previous();
            let _ = app.emit("live://hud-visibility", serde_json::json!({ "visible": false }));
            if let Some(mgr) = app.try_state::<super::LiveManager>() {
                if mgr.is_active()
                    && mgr.modes.read().unwrap().reply_mode == super::modes::ReplyMode::Captions
                {
                    let _ = super::modes::show_captions(&mgr);
                }
            }
            Ok(false)
        }
    } else {
        if open == Some(false) {
            return Ok(false);
        }
        focus_tracker.capture_if_external();
        let win = build_hud_window(app)?;
        crate::configure_overlay_window_win32(&win);
        super::modes::hide_captions(app);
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

/// Resizes the floating widget smoothly when captions or context menu appear/hide.
/// Uses Win32 `SetWindowPos` directly on Windows so `tao` never mutates `WindowFlags`
/// or triggers GDI non-client titlebar repaints.
pub fn resize_hud(app: &AppHandle, width: Option<u32>, height: u32) -> Result<(), String> {
    let clamped_h = clamp_hud_height(height);
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        let target_w = match width {
            Some(w) => clamp_hud_width(w),
            None => HUD_COMPACT_WIDTH,
        };
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::HWND;
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
            };
            let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
            let phys_w = (f64::from(target_w) * scale).round() as i32;
            let phys_h = (f64::from(clamped_h) * scale).round() as i32;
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
                f64::from(target_w),
                f64::from(clamped_h),
            ))
            .map_err(|e| format!("hud_resize_failed: {e}"))?;
        }
    }
    Ok(())
}

/// Moves the floating widget by a logical delta `(dx, dy)` using Win32 `SetWindowPos`
/// directly instead of `startDragging()` (`WM_NCLBUTTONDOWN(HTCAPTION)`), preventing
/// Windows from painting a non-client caption strip during drag.
pub fn move_hud_by(app: &AppHandle, dx: i32, dy: i32) -> Result<(), String> {
    if dx == 0 && dy == 0 {
        return Ok(());
    }
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::Foundation::{HWND, RECT};
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                GetWindowRect, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
            };
            if let Ok(hwnd) = win.hwnd() {
                let mut rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                unsafe {
                    if GetWindowRect(hwnd.0 as HWND, &mut rect) != 0 {
                        let scale = win.scale_factor().unwrap_or(1.0).max(1.0);
                        let pdx = (f64::from(dx) * scale).round() as i32;
                        let pdy = (f64::from(dy) * scale).round() as i32;
                        let _ = SetWindowPos(
                            hwnd.0 as HWND,
                            HWND_TOPMOST,
                            rect.left + pdx,
                            rect.top + pdy,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
                        );
                    }
                }
            }
        }
        #[cfg(not(windows))]
        {
            if let Ok(pos) = win.outer_position() {
                let _ = win.set_position(tauri::PhysicalPosition::new(pos.x + dx, pos.y + dy));
            }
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

/// Hides the floating widget if it exists (used on app shutdown or cleanup).
pub fn hide_hud(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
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
        assert_eq!(HUD_COMPACT_HEIGHT, 112);
        assert_eq!(HUD_COMPACT_WIDTH, 420);
        assert_eq!(clamp_hud_height(220), 220);
        assert_eq!(clamp_hud_height(9999), HUD_MAX_HEIGHT);
        assert_eq!(clamp_hud_width(100), HUD_MIN_WIDTH);
        assert_eq!(clamp_hud_width(440), 440);
        assert_eq!(clamp_hud_width(2000), HUD_MAX_WIDTH);
    }

    #[test]
    fn recent_transcripts_dedupes_deltas_by_turn_prefix() {
        clear_recent_transcripts();
        record_transcript(&serde_json::json!({
            "id": "turn-1:0",
            "role": "model",
            "text": "Я здесь",
            "final": false,
            "at": 1000
        }));
        record_transcript(&serde_json::json!({
            "id": "turn-1:final",
            "role": "model",
            "text": "Я здесь — говорите как обычно",
            "final": true,
            "at": 1200
        }));
        let items = recent_transcripts();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["text"], "Я здесь — говорите как обычно");
        clear_recent_transcripts();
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
