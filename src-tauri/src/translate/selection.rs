//! Text selection capture via Ctrl+C simulation and clipboard observation.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectionError {
    NoChange,
    Elevated,
}

impl std::fmt::Display for SelectionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SelectionError::NoChange => write!(f, "no_selection: no text selected"),
            SelectionError::Elevated => write!(f, "elevated: target window is elevated"),
        }
    }
}

impl std::error::Error for SelectionError {}

#[cfg(windows)]
fn send_ctrl_c() -> Result<(), String> {
    use crate::stt::dictation::{KeyAction, VK_CONTROL};
    const VK_C: u16 = 67;
    let actions = [
        KeyAction::KeyDown(VK_CONTROL),
        KeyAction::KeyDown(VK_C),
        KeyAction::KeyUp(VK_C),
        KeyAction::KeyUp(VK_CONTROL),
    ];
    crate::stt::dictation::send_key_actions(&actions)
}

/// Captures selected text from the active OS window:
/// 1. Checks if the target window is elevated (UIPI prevents SendInput).
/// 2. Saves the current clipboard contents.
/// 3. Injects a unique sentinel to detect actual clipboard updates.
/// 4. Emulates Ctrl+C keystroke chord.
/// 5. Polls clipboard for updates up to 800ms.
/// 6. Restores original clipboard before returning.
pub fn capture_selection() -> Result<String, SelectionError> {
    #[cfg(windows)]
    {
        if crate::stt::dictation::is_target_window_elevated() {
            return Err(SelectionError::Elevated);
        }

        let saved = crate::stt::dictation::get_clipboard_text();
        let sentinel = format!(
            "__tempo_sel_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );

        let _ = crate::stt::dictation::set_clipboard_text(&sentinel);
        std::thread::sleep(std::time::Duration::from_millis(25));

        if send_ctrl_c().is_err() {
            let _ = crate::stt::dictation::set_clipboard_text(saved.as_deref().unwrap_or(""));
            return Err(SelectionError::NoChange);
        }

        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(800);
        let mut captured: Option<String> = None;

        while std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(30));
            if let Some(curr) = crate::stt::dictation::get_clipboard_text() {
                if curr != sentinel && !curr.trim().is_empty() {
                    captured = Some(curr);
                    break;
                }
            }
        }

        // Restore clipboard before returning
        let _ = crate::stt::dictation::set_clipboard_text(saved.as_deref().unwrap_or(""));

        match captured {
            Some(text) => Ok(text),
            None => Err(SelectionError::NoChange),
        }
    }

    #[cfg(not(windows))]
    {
        Err(SelectionError::NoChange)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_selection_error_display_formatting() {
        assert_eq!(SelectionError::NoChange.to_string(), "no_selection: no text selected");
        assert_eq!(SelectionError::Elevated.to_string(), "elevated: target window is elevated");
    }
}
