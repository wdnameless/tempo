// src-tauri/src/interview/stealth.rs
//! Window stealth controls for screen capture protection and toolwindow style.

#[cfg(windows)]
/// Configures window capture exclusion and toolwindow style for an HWND.
///
/// # Safety
///
/// `hwnd` must be a valid, live Win32 window handle, or null (which returns an Err).
pub unsafe fn set_stealth_raw(hwnd: windows_sys::Win32::Foundation::HWND, on: bool) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };

    if hwnd.is_null() {
        return Err("HWND is null".to_string());
    }

    const WDA_NONE: u32 = 0x00000000;
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x00000011;

    let affinity = if on { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };

    unsafe {
        let res = windows_sys::Win32::UI::WindowsAndMessaging::SetWindowDisplayAffinity(hwnd, affinity);
        if res == 0 {
            let err = windows_sys::Win32::Foundation::GetLastError();
            eprintln!("[stealth] SetWindowDisplayAffinity({affinity:#x}) returned 0 (error code {err})");
        }

        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let next = if on {
            style | (WS_EX_TOOLWINDOW as isize)
        } else {
            style & !(WS_EX_TOOLWINDOW as isize)
        };
        if next != style {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
        }
    }
    Ok(())
}

#[cfg(windows)]
pub fn set_stealth(window: &tauri::WebviewWindow, on: bool) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| format!("Failed to get hwnd: {e}"))?;
    unsafe { set_stealth_raw(hwnd.0 as windows_sys::Win32::Foundation::HWND, on) }
}

#[cfg(not(windows))]
pub fn set_stealth_raw<T>(_handle: T, _on: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub fn set_stealth(_window: &tauri::WebviewWindow, _on: bool) -> Result<(), String> {
    Ok(())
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
}
