//! Ambient desktop context collector & focus memory (`FocusTracker`).
//!
//! Gives the Live Agent immediate situational awareness (active window, process,
//! terminal status, open windows, sanitized clipboard preview) AND remembers the
//! user's last non-Tempo foreground window so invoking the floating HUD never
//! breaks typing/shortcut delivery into the user's real app.

use std::sync::atomic::{AtomicIsize, Ordering};

use serde::Serialize;

use super::os::{get_foreground_window_info, list_open_windows};
use super::types::bound_text;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmbientContext {
    pub foreground_title: Option<String>,
    pub foreground_process: Option<String>,
    pub foreground_class: Option<String>,
    pub is_terminal: bool,
    pub open_windows: Vec<String>,
    pub clipboard_preview: Option<String>,
}

impl AmbientContext {
    /// Formats a compact single-block summary safe for prompt injection.
    pub fn to_prompt_summary(&self) -> String {
        let mut out = String::from("Desktop ambient context:\n");
        if let Some(title) = &self.foreground_title {
            out.push_str(&format!("- Foreground window: {title}"));
            if let Some(proc_name) = &self.foreground_process {
                out.push_str(&format!(" ({proc_name})"));
            }
            if self.is_terminal {
                out.push_str(" [TERMINAL]");
            }
            out.push('\n');
        }
        if !self.open_windows.is_empty() {
            let preview: Vec<&str> = self.open_windows.iter().take(6).map(String::as_str).collect();
            out.push_str(&format!("- Open windows: {}\n", preview.join(", ")));
        }
        if let Some(clip) = &self.clipboard_preview {
            out.push_str(&format!("- Clipboard preview: {clip}\n"));
        }
        out
    }
}

/// Scrubs obvious API keys / bearer tokens from clipboard text before exposing
/// a short preview to the Live model.
pub fn sanitize_clipboard_preview(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let looks_secret = trimmed.starts_with("sk-")
        || trimmed.starts_with("AIza")
        || trimmed.starts_with("ghp_")
        || trimmed.starts_with("gho_")
        || trimmed.starts_with("xoxb-")
        || trimmed.contains("-----BEGIN ")
        || trimmed.to_ascii_lowercase().starts_with("bearer ");
    if looks_secret {
        return Some("[redacted-secret-in-clipboard]".into());
    }
    Some(bound_text(trimmed, 400))
}

/// Collects a bounded ambient snapshot of the user's current desktop state.
pub fn collect_ambient_context() -> AmbientContext {
    let fg = get_foreground_window_info();
    let (foreground_title, foreground_process, foreground_class, is_terminal) = match fg {
        Some(info) => (
            Some(bound_text(&info.title, 200)),
            Some(
                info.process
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or(&info.process)
                    .to_string(),
            ),
            Some(info.class),
            info.kind.is_terminal(),
        ),
        None => (None, None, None, false),
    };

    let open_windows: Vec<String> = list_open_windows()
        .into_iter()
        .take(15)
        .map(|t| bound_text(&t, 120))
        .collect();

    let clipboard_preview = arboard::Clipboard::new()
        .ok()
        .and_then(|mut cb| cb.get_text().ok())
        .and_then(|txt| sanitize_clipboard_preview(&txt));

    AmbientContext {
        foreground_title,
        foreground_process,
        foreground_class,
        is_terminal,
        open_windows,
        clipboard_preview,
    }
}

/// Remembers the last foreground window that did NOT belong to Tempo so the
/// Skydive floating HUD can restore focus back to the user's app on submit.
#[derive(Debug, Default)]
pub struct FocusTracker {
    previous_hwnd: AtomicIsize,
}

impl FocusTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Captures the current foreground window if it belongs to another process.
    #[cfg(windows)]
    pub fn capture_if_external(&self) {
        use windows_sys::Win32::UI::WindowsAndMessaging as wam;
        unsafe {
            let hwnd = wam::GetForegroundWindow();
            if hwnd.is_null() {
                return;
            }
            let mut pid: u32 = 0;
            wam::GetWindowThreadProcessId(hwnd, &mut pid);
            if pid != 0 && pid != std::process::id() {
                self.previous_hwnd.store(hwnd as isize, Ordering::SeqCst);
            }
        }
    }

    #[cfg(not(windows))]
    pub fn capture_if_external(&self) {}

    /// Restores focus to the last remembered external window, if still valid.
    #[cfg(windows)]
    pub fn restore_previous(&self) -> bool {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging as wam;
        let raw = self.previous_hwnd.load(Ordering::SeqCst);
        if raw == 0 {
            return false;
        }
        let hwnd = raw as HWND;
        unsafe {
            if wam::IsWindow(hwnd) == 0 {
                return false;
            }
            wam::SetForegroundWindow(hwnd) != 0
        }
    }

    #[cfg(not(windows))]
    pub fn restore_previous(&self) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_clipboard_redacts_secrets_and_bounds_normal_text() {
        assert_eq!(
            sanitize_clipboard_preview("sk-proj-1234567890"),
            Some("[redacted-secret-in-clipboard]".into())
        );
        assert_eq!(
            sanitize_clipboard_preview("AIzaSyFakeKey123"),
            Some("[redacted-secret-in-clipboard]".into())
        );
        assert_eq!(sanitize_clipboard_preview("   "), None);
        assert_eq!(
            sanitize_clipboard_preview("cargo test --release"),
            Some("cargo test --release".into())
        );
    }
}
