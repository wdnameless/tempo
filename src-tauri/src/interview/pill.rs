// src-tauri/src/interview/pill.rs
//! Floating overlay window ("interview pill"), stealth, opacity controls, and shortcut routing.

use serde::{Deserialize, Serialize};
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
    } else {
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

#[tauri::command]
pub fn pill_get_shortcuts() -> Vec<PillShortcutDef> {
    PILL_SHORTCUT_DEFS.to_vec()
}

// ---------------------------------------------------------------------------
// Shortcut Registration
// ---------------------------------------------------------------------------

/// No globals: every pill action is in-app (pill window buttons, IPC commands).
/// Kept for compatibility; reports zero bindings so startup never fails on it.
pub fn register_pill_shortcuts(_app: &AppHandle) -> usize {
    0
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
