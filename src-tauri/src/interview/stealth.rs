// src-tauri/src/interview/stealth.rs
//! System-wide Invisible / Stealth controls:
//! - Screen-capture exclusion (`WDA_EXCLUDEFROMCAPTURE` on Windows, `NSWindowSharingNone` on macOS)
//! - Taskbar & Alt-Tab exclusion (`WS_EX_TOOLWINDOW`, stripping `WS_EX_APPWINDOW`, `set_skip_taskbar`)
//! - System tray hiding so Tempo leaves zero visible traces during screen sharing

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

pub const WS_EX_TOOLWINDOW_VAL: isize = 0x00000080;
pub const WS_EX_APPWINDOW_VAL: isize = 0x00040000;

static STEALTH_ENABLED: AtomicBool = AtomicBool::new(false);

/// Reports whether system-wide invisible / stealth mode is currently active.
pub fn is_stealth_enabled() -> bool {
    STEALTH_ENABLED.load(Ordering::SeqCst)
}

/// Pure calculation of Win32 extended window style for stealth mode.
///
/// - When `enabled` is true: sets `WS_EX_TOOLWINDOW` and strips `WS_EX_APPWINDOW`
///   so the window is hidden from both Alt-Tab and the Windows taskbar.
/// - When `enabled` is false:
///   - Overlay windows (`is_overlay = true`) retain toolwindow style.
///   - Normal app windows (`is_overlay = false`) clear `WS_EX_TOOLWINDOW` and
///     restore `WS_EX_APPWINDOW`.
pub fn calculate_stealth_ex_style(current: isize, enabled: bool, is_overlay: bool) -> isize {
    if enabled || is_overlay {
        (current | WS_EX_TOOLWINDOW_VAL) & !WS_EX_APPWINDOW_VAL
    } else {
        (current & !WS_EX_TOOLWINDOW_VAL) | WS_EX_APPWINDOW_VAL
    }
}

#[cfg(windows)]
/// Configures window capture exclusion and toolwindow/taskbar style for an HWND.
///
/// # Safety
///
/// `hwnd` must be a valid, live Win32 window handle, or null (which returns an Err).
pub unsafe fn set_stealth_raw_with_mode(
    hwnd: windows_sys::Win32::Foundation::HWND,
    on: bool,
    is_overlay: bool,
) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    };

    if hwnd.is_null() {
        return Err("HWND is null".to_string());
    }

    const WDA_NONE: u32 = 0x00000000;
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x00000011;

    let affinity = if on { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };

    unsafe {
        let res = SetWindowDisplayAffinity(hwnd, affinity);
        if res == 0 {
            let err = windows_sys::Win32::Foundation::GetLastError();
            eprintln!(
                "[stealth] SetWindowDisplayAffinity({affinity:#x}) returned 0 (error code {err})"
            );
        }

        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let next = calculate_stealth_ex_style(style, on, is_overlay);
        if next != style {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
    Ok(())
}

#[cfg(windows)]
/// Configures window capture exclusion and toolwindow style for an HWND (overlay defaults).
///
/// # Safety
///
/// `hwnd` must be a valid, live Win32 window handle, or null (which returns an Err).
pub unsafe fn set_stealth_raw(
    hwnd: windows_sys::Win32::Foundation::HWND,
    on: bool,
) -> Result<(), String> {
    unsafe { set_stealth_raw_with_mode(hwnd, on, false) }
}

/// Applies stealth state (capture protection + taskbar/Alt-Tab visibility) to a single window.
pub fn apply_stealth_to_window(
    window: &WebviewWindow,
    on: bool,
    is_overlay: bool,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        let hwnd = window
            .hwnd()
            .map_err(|e| format!("Failed to get hwnd: {e}"))?;
        unsafe {
            set_stealth_raw_with_mode(
                hwnd.0 as windows_sys::Win32::Foundation::HWND,
                on,
                is_overlay,
            )?;
        }
    }

    let _ = window.set_skip_taskbar(on || is_overlay);
    let _ = window.set_content_protected(on);
    Ok(())
}

/// Applies stealth to a single overlay window (backwards-compatible wrapper).
pub fn set_stealth(window: &WebviewWindow, on: bool) -> Result<(), String> {
    apply_stealth_to_window(window, on, true)
}

#[cfg(not(windows))]
pub fn set_stealth_raw<T>(_handle: T, _on: bool) -> Result<(), String> {
    Ok(())
}

/// Applies system-wide Invisible / Stealth mode across ALL Tempo windows and the system tray.
pub fn apply_stealth_all(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    STEALTH_ENABLED.store(enabled, Ordering::SeqCst);

    for (label, window) in app.webview_windows() {
        let is_overlay = label != "main";
        if let Err(e) = apply_stealth_to_window(&window, enabled, is_overlay) {
            eprintln!("[stealth] failed to apply stealth={enabled} to '{label}': {e}");
        }
    }

    let visible = !enabled;
    if let Some(tray) = app.tray_by_id(crate::hourglass::TRAY_ID) {
        if let Err(e) = tray.set_visible(visible) {
            eprintln!("[stealth] failed to set tray visibility={visible}: {e}");
        }
    }

    let _ = app.emit("interview://stealth", enabled);
    let _ = app.emit("pill://stealth", enabled);
    Ok(enabled)
}

#[tauri::command]
pub fn interview_set_stealth(app: AppHandle, enabled: bool) -> Result<bool, String> {
    apply_stealth_all(&app, enabled)
}

#[tauri::command]
pub fn interview_get_stealth() -> bool {
    is_stealth_enabled()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stealth_noop_or_handling() {
        #[cfg(not(windows))]
        {
            assert!(set_stealth_raw((), true).is_ok());
            assert!(set_stealth_raw((), false).is_ok());
        }
        #[cfg(windows)]
        unsafe {
            assert!(set_stealth_raw(std::ptr::null_mut(), true).is_err());
            assert!(set_stealth_raw(std::ptr::null_mut(), false).is_err());
        }
    }

    #[test]
    fn stealth_style_hides_main_window_from_taskbar_and_alttab_when_enabled() {
        let normal = WS_EX_APPWINDOW_VAL;
        let hidden = calculate_stealth_ex_style(normal, true, false);
        assert_ne!(hidden & WS_EX_TOOLWINDOW_VAL, 0);
        assert_eq!(hidden & WS_EX_APPWINDOW_VAL, 0);

        let restored = calculate_stealth_ex_style(hidden, false, false);
        assert_eq!(restored & WS_EX_TOOLWINDOW_VAL, 0);
        assert_ne!(restored & WS_EX_APPWINDOW_VAL, 0);
    }

    #[test]
    fn stealth_style_keeps_overlay_as_toolwindow_when_disabled() {
        let base = 0isize;
        let on = calculate_stealth_ex_style(base, true, true);
        assert_ne!(on & WS_EX_TOOLWINDOW_VAL, 0);
        assert_eq!(on & WS_EX_APPWINDOW_VAL, 0);

        let off = calculate_stealth_ex_style(on, false, true);
        assert_ne!(off & WS_EX_TOOLWINDOW_VAL, 0);
        assert_eq!(off & WS_EX_APPWINDOW_VAL, 0);
    }

    #[test]
    fn stealth_state_flag_tracks_updates() {
        STEALTH_ENABLED.store(false, Ordering::SeqCst);
        assert!(!is_stealth_enabled());
        STEALTH_ENABLED.store(true, Ordering::SeqCst);
        assert!(is_stealth_enabled());
        STEALTH_ENABLED.store(false, Ordering::SeqCst);
        assert!(!is_stealth_enabled());
    }
}
