// src-tauri/src/interview/pill.rs
//! Floating overlay window ("interview pill"), stealth, opacity controls, and shortcut routing.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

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

/// Esc routing decision: hide pill overlay if currently visible, otherwise cancel speech dictation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EscAction {
    HidePill,
    CancelDictation,
}

pub fn decide_esc_action(pill_visible: bool) -> EscAction {
    if pill_visible {
        EscAction::HidePill
    } else {
        EscAction::CancelDictation
    }
}

/// Metadata definition for the 10 pill overlay shortcuts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PillShortcutDef {
    pub id: &'static str,
    pub default_accelerator: &'static str,
    pub description: &'static str,
}

pub const PILL_SHORTCUT_DEFS: [PillShortcutDef; 10] = [
    PillShortcutDef {
        id: "pill_toggle",
        default_accelerator: "Ctrl+\\",
        description: "Toggle interview pill overlay",
    },
    PillShortcutDef {
        id: "contextual_escape",
        default_accelerator: "Escape",
        description: "Hide pill if visible else cancel dictation",
    },
    PillShortcutDef {
        id: "open_interview_tab",
        default_accelerator: "Ctrl+Shift+D",
        description: "Open interview tab in main window",
    },
    PillShortcutDef {
        id: "toggle_loopback",
        default_accelerator: "Ctrl+Shift+M",
        description: "Toggle loopback recording",
    },
    PillShortcutDef {
        id: "toggle_dictation",
        default_accelerator: "Ctrl+Shift+A",
        description: "Toggle microphone dictation",
    },
    PillShortcutDef {
        id: "focus_input",
        default_accelerator: "Ctrl+Shift+I",
        description: "Focus pill input",
    },
    PillShortcutDef {
        id: "code_mode",
        default_accelerator: "Ctrl+Shift+K",
        description: "Toggle code mode",
    },
    PillShortcutDef {
        id: "switch_lang",
        default_accelerator: "Ctrl+Shift+L",
        description: "Switch language between RU and EN",
    },
    PillShortcutDef {
        id: "screenshot",
        default_accelerator: "Ctrl+Shift+S",
        description: "Capture screenshot",
    },
    PillShortcutDef {
        id: "move_pill",
        default_accelerator: "Ctrl+Arrows",
        description: "Move pill window by 20px",
    },
];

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
        set_pill_context_keys(app, true);
    } else {
        set_pill_context_keys(app, false);
        win.hide().map_err(|e| format!("Failed to hide pill overlay: {e}"))?;
        let _ = app.emit("pill://visibility", false);
    }

    Ok(())
}

/// Shifts the pill window position by (dx, dy) logical pixels.
pub fn move_pill_window(app: &AppHandle, dx: f64, dy: f64) {
    if let Some(win) = app.get_webview_window(PILL_LABEL) {
        if let (Ok(pos), Ok(scale)) = (win.outer_position(), win.scale_factor()) {
            let cur_x = pos.x as f64 / scale;
            let cur_y = pos.y as f64 / scale;
            let new_x = cur_x + dx;
            let new_y = cur_y + dy;
            let _ = win.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(new_x, new_y)));
        }
    }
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

#[tauri::command]
pub fn pill_get_shortcuts() -> Vec<PillShortcutDef> {
    PILL_SHORTCUT_DEFS.to_vec()
}

// ---------------------------------------------------------------------------
// Shortcut Registration
// ---------------------------------------------------------------------------

fn bind_press<F>(app: &AppHandle, shortcut: Shortcut, action: F) -> bool
where
    F: Fn(&AppHandle) + Send + Sync + 'static,
{
    match app.global_shortcut().on_shortcut(shortcut, move |app, _sc, press| {
        if press.state() == ShortcutState::Pressed {
            action(app);
        }
    }) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("shortcut unavailable ({shortcut:?}): {e}");
            false
        }
    }
}

/// Handles a contextual Esc press: hides the pill when visible, otherwise
/// cancels dictation through the existing STT path.
fn handle_pill_esc(app: &AppHandle) {
    let is_pill_visible = app
        .get_webview_window(PILL_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    match decide_esc_action(is_pill_visible) {
        EscAction::HidePill => {
            // Through the toggle, not win.hide(): hiding must unbind the
            // context keys again.
            let _ = toggle_interview_pill(app, Some(false));
        }
        EscAction::CancelDictation => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = crate::stt::stt_cancel_dictation(app).await;
            });
        }
    }
}

/// Binds or unbinds the pill's context keys (Esc, Ctrl+Arrows).
///
/// Called from `toggle_interview_pill`: the keys exist globally only while the
/// pill is visible, so Esc and word-jump navigation keep working in other
/// applications the rest of the time. Unregister-before-bind makes this
/// idempotent; a lost race against the STT dynamic cancel just means Esc is
/// already owned (its handler covers HidePill too).
pub fn set_pill_context_keys(app: &AppHandle, visible: bool) {
    let esc = Shortcut::new(None, Code::Escape);
    let arrows = [
        (Shortcut::new(Some(Modifiers::CONTROL), Code::ArrowUp), 0.0, -20.0),
        (
            Shortcut::new(Some(Modifiers::CONTROL), Code::ArrowDown),
            0.0,
            20.0,
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL), Code::ArrowLeft),
            -20.0,
            0.0,
        ),
        (
            Shortcut::new(Some(Modifiers::CONTROL), Code::ArrowRight),
            20.0,
            0.0,
        ),
    ];
    let _ = app.global_shortcut().unregister(esc);
    for (sc, _, _) in &arrows {
        let _ = app.global_shortcut().unregister(*sc);
    }
    if !visible {
        return;
    }
    bind_press(app, esc, handle_pill_esc);
    for (sc, dx, dy) in arrows {
        bind_press(app, sc, move |app| {
            move_pill_window(app, dx, dy);
        });
    }
}

/// Registers the pill's static shortcuts. Esc and Ctrl+Arrows are context keys
/// bound dynamically while the pill is visible (see `set_pill_context_keys`).
pub fn register_pill_shortcuts(app: &AppHandle) -> usize {
    let mut bound = 0usize;

    // 1. Ctrl+\ -> toggle pill overlay
    let ctrl_backslash = Shortcut::new(Some(Modifiers::CONTROL), Code::Backslash);
    if bind_press(app, ctrl_backslash, |app| {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = toggle_interview_pill(&app, None);
        });
    }) {
        bound += 1;
    }

    // NOTE: Esc and Ctrl+Arrows are NOT bound here. A static global Esc would
    // swallow the key in every application, and static Ctrl+Arrows would break
    // word-jump navigation in every editor (see `set_pill_context_keys`).

    // 3. Ctrl+Shift+D -> open interview tab in main window
    let ctrl_shift_d = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyD);
    if bind_press(app, ctrl_shift_d, |app| {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.unminimize();
            let _ = main.show();
            let _ = main.set_focus();
        }
        let _ = app.emit("open-interview-tab", ());
        let _ = app.emit("interview://open-tab", ());
    }) {
        bound += 1;
    }

    // 4. Ctrl+Shift+M -> toggle loopback
    let ctrl_shift_m = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyM);
    if bind_press(app, ctrl_shift_m, |app| {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = crate::interview::loopback::toggle_loopback(&app2).await;
        });
        let _ = app.emit("pill://loopback-toggle", ());
    }) {
        bound += 1;
    }
    // 5. Ctrl+Shift+A -> toggle mic dictation via existing STT path
    let ctrl_shift_a = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyA);
    if bind_press(app, ctrl_shift_a, |app| {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(coordinator) = app.try_state::<crate::stt::ptt::TranscriptionCoordinator>() {
                if coordinator.is_recording() {
                    coordinator.send_external(false);
                } else {
                    let _ = crate::stt::stt_start_dictation(app).await;
                }
            }
        });
    }) {
        bound += 1;
    }

    // 6. Ctrl+Shift+I -> focus pill input (show + focus + emit)
    let ctrl_shift_i = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyI);
    if bind_press(app, ctrl_shift_i, |app| {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = toggle_interview_pill(&app, Some(true));
            if let Some(win) = app.get_webview_window(PILL_LABEL) {
                let _ = win.show();
                let _ = win.set_focus();
            }
            let _ = app.emit("pill://focus-input", ());
        });
    }) {
        bound += 1;
    }

    // 7. Ctrl+Shift+K -> code mode
    let ctrl_shift_k = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyK);
    if bind_press(app, ctrl_shift_k, |app| {
        let _ = app.emit("pill://code-mode", ());
    }) {
        bound += 1;
    }

    // 8. Ctrl+Shift+L -> RU/EN switch (stub event for P2)
    let ctrl_shift_l = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyL);
    if bind_press(app, ctrl_shift_l, |app| {
        let _ = app.emit("pill://lang-switch", ());
    }) {
        bound += 1;
    }

    // 9. Ctrl+Shift+S -> screenshot context
    let ctrl_shift_s = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyS);
    if bind_press(app, ctrl_shift_s, |app| {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = crate::open_screenshot_overlay(&app);
        });
    }) {
        bound += 1;
    }

    // Ctrl+Arrows live in `set_pill_context_keys` (see NOTE above).

    bound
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
    fn test_esc_routing_decision() {
        assert_eq!(decide_esc_action(true), EscAction::HidePill);
        assert_eq!(decide_esc_action(false), EscAction::CancelDictation);
    }

    #[test]
    fn test_shortcut_table_contains_10_ids() {
        assert_eq!(PILL_SHORTCUT_DEFS.len(), 10);
        let mut ids = std::collections::HashSet::new();
        for def in &PILL_SHORTCUT_DEFS {
            assert!(
                ids.insert(def.id),
                "Duplicate shortcut id in table: {}",
                def.id
            );
        }
        assert_eq!(ids.len(), 10);

        let expected = [
            "pill_toggle",
            "contextual_escape",
            "open_interview_tab",
            "toggle_loopback",
            "toggle_dictation",
            "focus_input",
            "code_mode",
            "switch_lang",
            "screenshot",
            "move_pill",
        ];
        for id in expected {
            assert!(ids.contains(id), "Missing expected shortcut id: {id}");
        }
    }
}
