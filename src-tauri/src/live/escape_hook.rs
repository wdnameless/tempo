//! Dynamic global `Escape` emergency kill-switch using `tauri-plugin-global-shortcut`.
//!
//! Registered ONLY while a GUI action or batch is executing, and immediately
//! unregistered on drop so normal `Escape` usage across Windows apps is never
//! hijacked when the agent is idle.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use super::annotate;

pub struct EscapeHookGuard {
    app: AppHandle,
    registered: bool,
}

impl EscapeHookGuard {
    /// Registers a temporary global `Escape` shortcut that bumps `gui_epoch`,
    /// clears annotations, and emits `live://takeover`. Safe no-op if disabled
    /// or if another app already owns `Escape`.
    pub fn arm(app: &AppHandle, enabled: bool, gui_epoch: Arc<AtomicU64>) -> Self {
        if !enabled {
            return Self {
                app: app.clone(),
                registered: false,
            };
        }
        let app_for_cb = app.clone();
        let registered = app
            .global_shortcut()
            .on_shortcut("Escape", move |_app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    gui_epoch.fetch_add(1, Ordering::SeqCst);
                    annotate::clear_annotations(&app_for_cb);
                    let _ = app_for_cb.emit(
                        "live://takeover",
                        serde_json::json!({
                            "ok": false,
                            "error": "user_took_control",
                            "reason": "global_escape"
                        }),
                    );
                }
            })
            .is_ok();
        Self {
            app: app.clone(),
            registered,
        }
    }
}

impl Drop for EscapeHookGuard {
    fn drop(&mut self) {
        if self.registered {
            let _ = self.app.global_shortcut().unregister("Escape");
        }
    }
}
