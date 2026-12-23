//! Dynamic global `Escape` emergency kill-switch using `tauri-plugin-global-shortcut`.
//!
//! Registered ONLY while a GUI action or batch is executing, and immediately
//! unregistered on drop so normal `Escape` usage across Windows apps is never
//! hijacked when the agent is idle.
//!
//! Supports both instant single-Escape stop during active GUI batches AND
//! Freefall-style double-Escape (`Esc ×2` within 650ms) hard-kill that also
//! releases all held keyboard modifiers and mouse buttons.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use super::annotate;

const DOUBLE_ESC_WINDOW_MS: u64 = 650;

/// Pure double-tap Escape detector (returns `true` on second press within `DOUBLE_ESC_WINDOW_MS`).
pub struct DoubleEscTracker {
    last_press_ms: AtomicU64,
}

impl Default for DoubleEscTracker {
    fn default() -> Self {
        Self {
            last_press_ms: AtomicU64::new(0),
        }
    }
}

impl DoubleEscTracker {
    pub fn record_press(&self, now_ms: u64) -> bool {
        let prev = self.last_press_ms.swap(now_ms, Ordering::SeqCst);
        prev > 0 && now_ms.saturating_sub(prev) <= DOUBLE_ESC_WINDOW_MS
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_millis() as u64
}

pub struct EscapeHookGuard {
    app: AppHandle,
    registered: bool,
}

impl EscapeHookGuard {
    /// Registers a temporary global `Escape` shortcut that bumps `gui_epoch`,
    /// releases any stuck modifiers/mouse buttons, clears annotations, and emits
    /// `live://takeover`. Safe no-op if disabled or if another app already owns `Escape`.
    pub fn arm(app: &AppHandle, enabled: bool, gui_epoch: Arc<AtomicU64>) -> Self {
        if !enabled {
            return Self {
                app: app.clone(),
                registered: false,
            };
        }
        let app_for_cb = app.clone();
        let double_esc = Arc::new(DoubleEscTracker::default());
        let registered = app
            .global_shortcut()
            .on_shortcut("Escape", move |_app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    let is_double = double_esc.record_press(now_epoch_ms());
                    app_for_cb
                        .state::<super::LiveManager>()
                        .desktop_stopped
                        .store(true, Ordering::SeqCst);
                    gui_epoch.fetch_add(1, Ordering::SeqCst);
                    super::os::release_all_inputs();
                    annotate::clear_annotations(&app_for_cb);
                    let handle = app_for_cb.clone();
                    tauri::async_runtime::spawn(async move {
                        super::commands::interrupt_live(&handle).await;
                    });
                    let _ = app_for_cb.emit(
                        "live://takeover",
                        serde_json::json!({
                            "ok": false,
                            "error": "user_took_control",
                            "reason": if is_double { "double_escape_hard_kill" } else { "global_escape" }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn double_esc_tracker_fires_within_window_only() {
        let tracker = DoubleEscTracker::default();
        assert!(!tracker.record_press(1000));
        assert!(tracker.record_press(1400));
        assert!(!tracker.record_press(2500));
        assert!(tracker.record_press(3150));
    }
}
