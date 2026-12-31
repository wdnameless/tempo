//! True Windows Background Mode: non-focus-stealing, zero-cursor-movement input
//! via Win32 window messages + closed-loop UIA TextPattern/ValuePattern readback
//! + fail-closed `EM_REPLACESEL` fallback (for Win11 Notepad `RichEditD2DPT`).
//!
//! Ported from Freefall Windows `clients/windows/src/background.rs` + `win/input.rs`.
//! Never moves the user's cursor and never calls `SetForegroundWindow`.
//! Modifier chords (e.g. `Ctrl+S`) are refused here and should escalate to Drive mode.

use std::time::{Duration, Instant};

use super::os::Button;
use super::privacy::TargetBinding;

pub const MAX_READBACK_CHARS: usize = 65_536;
pub const READBACK_WAIT_MS: u64 = 1_000;
pub const READBACK_STEP_MS: u64 = 25;
pub const READBACK_SETTLE_MS: u64 = 300;
pub const SETTLE_TIMEOUT_MS: u32 = 2_000;

pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const EM_REPLACESEL: u32 = 0x00C2;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_MBUTTONDOWN: u32 = 0x0207;
pub const WM_MBUTTONUP: u32 = 0x0208;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const WM_MOUSEHWHEEL: u32 = 0x020E;
pub const MK_LBUTTON: usize = 0x0001;
pub const MK_RBUTTON: usize = 0x0002;
pub const MK_MBUTTON: usize = 0x0010;
pub const ES_PASSWORD: u32 = 0x0020;
pub const ES_READONLY: u32 = 0x0800;

/// Encodes `lParam` for `WM_KEYDOWN` / `WM_KEYUP` (repeat=1, scan code, extended bit, key-up bits).
pub fn key_lparam(msg: u32, scan: u32, extended: bool) -> isize {
    let mut l = 1u32 | ((scan & 0xFF) << 16);
    if extended {
        l |= 1 << 24;
    }
    if msg == WM_KEYUP {
        l |= (1 << 30) | (1 << 31);
    }
    l as i32 as isize
}

/// Encodes signed `(x, y)` into Win32 `lParam` (`MAKELPARAM`).
pub fn point_lparam(x: i32, y: i32) -> isize {
    (((y as u16 as u32) << 16) | (x as u16 as u32)) as i32 as isize
}

/// True if `class` is a classic Win32 `Edit` or `RichEdit*` text control class.
pub fn is_text_control_class(class: &str) -> bool {
    let low = class.trim().to_ascii_lowercase();
    low == "edit"
        || low.starts_with("richedit")
        || low.starts_with("rich_edit")
        || low == "scintilla"
}

/// Normalizes CRLF/CR to LF and strips at most one trailing `\r` (RichEdit's EOD mark)
/// for UIA readback comparison only.
pub fn readback_compare(s: &str) -> String {
    let stripped = s.strip_suffix('\r').unwrap_or(s);
    stripped.replace("\r\n", "\n").replace('\r', "\n")
}

/// Result of a background action attempt — callers use `EscalateToDrive` to
/// fall back cleanly to foreground `SendInput` only when truly needed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackgroundOutcome {
    Delivered {
        via: &'static str,
        verified: bool,
    },
    EscalateToDrive {
        reason: &'static str,
    },
    Refused {
        reason: &'static str,
    },
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::mem::ManuallyDrop;
    use windows::Win32::Foundation::{HWND, LPARAM, POINT, VARIANT_TRUE, WPARAM};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Variant::{
        VARIANT, VARIANT_0, VARIANT_0_0, VARIANT_0_0_0, VT_BOOL,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationElement,
        IUIAutomationTextPattern, IUIAutomationValuePattern, TreeScope_Subtree,
        UIA_IsPasswordPropertyId, UIA_TextPatternId, UIA_ValuePatternId,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        IsWindowEnabled, MapVirtualKeyW, MAPVK_VK_TO_VSC,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, GetClassNameW, GetGUIThreadInfo, GetWindowLongPtrW,
        GetWindowThreadProcessId, IsHungAppWindow, IsWindow, IsWindowVisible, PostMessageW,
        RealGetWindowClassW, SendMessageTimeoutW, WindowFromPoint, GUITHREADINFO, GWL_STYLE,
        SMTO_ABORTIFHUNG, WM_NULL,
    };
    use windows::core::{BOOL, Interface};

    fn create_uia_with_timeout() -> Option<IUIAutomation> {
        unsafe {
            if let Ok(u2) = CoCreateInstance::<_, IUIAutomation2>(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) {
                let _ = u2.SetConnectionTimeout(SETTLE_TIMEOUT_MS);
                let _ = u2.SetTransactionTimeout(SETTLE_TIMEOUT_MS);
                if let Ok(base) = u2.cast::<IUIAutomation>() {
                    return Some(base);
                }
            }
            CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()
        }
    }

    fn pid_of(h: HWND) -> u32 {
        let mut pid = 0u32;
        unsafe {
            GetWindowThreadProcessId(h, Some(&mut pid));
        }
        pid
    }

    fn owned_by(h: HWND, target: TargetBinding) -> bool {
        !h.0.is_null()
            && pid_of(h) == target.pid
            && crate::live::privacy::process_start_time(target.pid) == Some(target.start_time)
    }

    fn class_name(h: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { GetClassNameW(h, &mut buf) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    fn real_class_name(h: HWND) -> String {
        let mut buf = [0u16; 256];
        let n = unsafe { RealGetWindowClassW(h, &mut buf) } as usize;
        String::from_utf16_lossy(&buf[..n.min(buf.len())])
    }

    fn is_text_control(h: HWND) -> bool {
        is_text_control_class(&class_name(h)) || is_text_control_class(&real_class_name(h))
    }

    fn edit_style(h: HWND) -> u32 {
        unsafe { GetWindowLongPtrW(h, GWL_STYLE) as u32 }
    }

    fn is_password_style(h: HWND) -> bool {
        is_text_control(h) && (edit_style(h) & ES_PASSWORD) != 0
    }

    fn is_readonly_style(h: HWND) -> bool {
        is_text_control(h) && (edit_style(h) & ES_READONLY) != 0
    }

    /// Fail-closed UIA password check on `h` and its entire subtree.
    fn uia_holds_password(uia: Option<&IUIAutomation>, h: HWND) -> bool {
        let Some(uia) = uia else {
            return true;
        };
        let truth = VARIANT {
            Anonymous: VARIANT_0 {
                Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                    vt: VT_BOOL,
                    Anonymous: VARIANT_0_0_0 {
                        boolVal: VARIANT_TRUE,
                    },
                    ..Default::default()
                }),
            },
        };
        unsafe {
            let Ok(el) = uia.ElementFromHandle(h) else {
                return true;
            };
            if el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true) {
                return true;
            }
            let Ok(cond) = uia.CreatePropertyCondition(UIA_IsPasswordPropertyId, &truth) else {
                return true;
            };
            match el.FindFirst(TreeScope_Subtree, &cond) {
                Ok(_) => true,
                Err(e) => e.code().is_err(),
            }
        }
    }

    fn may_be_password(uia: Option<&IUIAutomation>, h: HWND) -> bool {
        is_password_style(h) || uia_holds_password(uia, h)
    }

    fn read_uia_text(uia: &IUIAutomation, h: HWND) -> Option<String> {
        unsafe {
            let el: IUIAutomationElement = uia.ElementFromHandle(h).ok()?;
            if el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(true) {
                return None;
            }
            if let Ok(tp) = el.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) {
                if let Ok(range) = tp.DocumentRange() {
                    if let Ok(bstr) = range.GetText(MAX_READBACK_CHARS as i32) {
                        return Some(bstr.to_string());
                    }
                }
            }
            if let Ok(vp) = el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                if let Ok(bstr) = vp.CurrentValue() {
                    return Some(bstr.to_string());
                }
            }
            None
        }
    }

    fn uia_is_readonly_fail_closed(uia: Option<&IUIAutomation>, h: HWND) -> bool {
        let Some(uia) = uia else {
            return true;
        };
        unsafe {
            let Ok(el) = uia.ElementFromHandle(h) else {
                return true;
            };
            if let Ok(vp) = el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            {
                return vp.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(true);
            }
            // No ValuePattern (e.g. RichEdit Document): fall back to Win32 ES_READONLY
            false
        }
    }

    unsafe extern "system" fn collect_child(h: HWND, lparam: LPARAM) -> BOOL {
        let out = &mut *(lparam.0 as *mut Vec<HWND>);
        out.push(h);
        BOOL(1)
    }

    /// Resolves the best non-password writable child window for background typing:
    /// 1. `GUITHREADINFO` focus/caret window belonging to `target`
    /// 2. Unique visible, enabled, writable `Edit`/`RichEdit*` child of `top_hwnd`
    fn resolve_background_key_target(
        top_hwnd: HWND,
        target: TargetBinding,
        uia: Option<&IUIAutomation>,
    ) -> Result<HWND, &'static str> {
        unsafe {
            let mut tid_pid = 0u32;
            let tid = GetWindowThreadProcessId(top_hwnd, Some(&mut tid_pid));
            if tid != 0 {
                let mut gti = GUITHREADINFO {
                    cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                    ..Default::default()
                };
                if GetGUIThreadInfo(tid, &mut gti).is_ok() {
                    for cand in [gti.hwndFocus, gti.hwndCaret] {
                        if !cand.0.is_null() {
                            if !owned_by(cand, target) {
                                return Err("off_target_window");
                            }
                            if may_be_password(uia, cand) {
                                return Err("secure_field");
                            }
                            if IsWindowEnabled(cand).as_bool() && !is_readonly_style(cand) {
                                return Ok(cand);
                            }
                        }
                    }
                }
            }

            let mut children: Vec<HWND> = Vec::new();
            let _ = EnumChildWindows(
                Some(top_hwnd),
                Some(collect_child),
                LPARAM(&mut children as *mut Vec<HWND> as isize),
            );
            let mut writable_edits = Vec::new();
            for c in children {
                if !owned_by(c, target)
                    || !IsWindowVisible(c).as_bool()
                    || !IsWindowEnabled(c).as_bool()
                {
                    continue;
                }
                if is_text_control(c) {
                    if is_password_style(c) {
                        continue;
                    }
                    if !is_readonly_style(c) {
                        writable_edits.push(c);
                    }
                }
            }
            if writable_edits.len() == 1 {
                let only = writable_edits[0];
                if may_be_password(uia, only) {
                    return Err("secure_field");
                }
                return Ok(only);
            }
            if writable_edits.len() > 1 {
                return Err("ambiguous_text_target");
            }
            Err("no_background_text_target")
        }
    }

    /// Sends a background mouse click at physical screen `(phys_x, phys_y)` to
    /// `target` without moving the user's cursor or raising the window.
    pub fn click_background(
        phys_x: i32,
        phys_y: i32,
        button: Button,
        count: u8,
        target: TargetBinding,
    ) -> BackgroundOutcome {
        unsafe {
            let h = WindowFromPoint(POINT { x: phys_x, y: phys_y });
            if h.0.is_null() || !owned_by(h, target) {
                return BackgroundOutcome::EscalateToDrive {
                    reason: "off_target_window",
                };
            }
            if IsHungAppWindow(h).as_bool() {
                return BackgroundOutcome::EscalateToDrive {
                    reason: "hung_window",
                };
            }
            let mut pt = POINT { x: phys_x, y: phys_y };
            if !ScreenToClient(h, &mut pt).as_bool() {
                return BackgroundOutcome::EscalateToDrive {
                    reason: "screen_to_client_failed",
                };
            }
            let lp = LPARAM(point_lparam(pt.x, pt.y));
            let (down, up, mk) = match button {
                Button::Left => (WM_LBUTTONDOWN, WM_LBUTTONUP, MK_LBUTTON),
                Button::Right => (WM_RBUTTONDOWN, WM_RBUTTONUP, MK_RBUTTON),
                Button::Middle => (WM_MBUTTONDOWN, WM_MBUTTONUP, MK_MBUTTON),
            };
            let clicks = count.clamp(1, 2);
            for i in 0..clicks {
                if PostMessageW(Some(h), down, WPARAM(mk), lp).is_err()
                    || PostMessageW(Some(h), up, WPARAM(0), lp).is_err()
                {
                    return BackgroundOutcome::EscalateToDrive {
                        reason: "post_message_failed",
                    };
                }
                if i + 1 < clicks {
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
            BackgroundOutcome::Delivered {
                via: "bg_post_message",
                verified: false,
            }
        }
    }

    /// Sends a background scroll at physical screen `(phys_x, phys_y)` to `target`
    /// using screen coordinates in `lParam` (Win32 wheel convention).
    pub fn scroll_background(
        phys_x: i32,
        phys_y: i32,
        dx: i32,
        dy: i32,
        target: TargetBinding,
    ) -> BackgroundOutcome {
        unsafe {
            let h = WindowFromPoint(POINT { x: phys_x, y: phys_y });
            if h.0.is_null() || !owned_by(h, target) {
                return BackgroundOutcome::EscalateToDrive {
                    reason: "off_target_window",
                };
            }
            let lp = LPARAM(point_lparam(phys_x, phys_y));
            if dy != 0 {
                let delta = (dy.saturating_mul(120)).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                let wp = WPARAM(((delta as u16 as usize) << 16) as usize);
                if PostMessageW(Some(h), WM_MOUSEWHEEL, wp, lp).is_err() {
                    return BackgroundOutcome::EscalateToDrive {
                        reason: "post_wheel_failed",
                    };
                }
            }
            if dx != 0 {
                let delta = (dx.saturating_mul(120)).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                let wp = WPARAM(((delta as u16 as usize) << 16) as usize);
                if PostMessageW(Some(h), WM_MOUSEHWHEEL, wp, lp).is_err() {
                    return BackgroundOutcome::EscalateToDrive {
                        reason: "post_hwheel_failed",
                    };
                }
            }
            BackgroundOutcome::Delivered {
                via: "bg_wheel_message",
                verified: false,
            }
        }
    }

    /// Types plain text into a background window of `target` using `WM_CHAR` +
    /// closed-loop UIA TextPattern/ValuePattern readback, with a fail-closed
    /// non-activating `EM_REPLACESEL` fallback for Win11 Notepad (`RichEditD2DPT`).
    pub fn type_background(
        top_hwnd_raw: isize,
        text: &str,
        target: TargetBinding,
    ) -> BackgroundOutcome {
        if text.is_empty() || text.chars().count() > MAX_READBACK_CHARS {
            return BackgroundOutcome::EscalateToDrive {
                reason: "text_length_out_of_bg_bounds",
            };
        }
        let top_hwnd = HWND(top_hwnd_raw as *mut core::ffi::c_void);
        if top_hwnd.0.is_null() || !owned_by(top_hwnd, target) {
            return BackgroundOutcome::EscalateToDrive {
                reason: "off_target_window",
            };
        }
        let uia = create_uia_with_timeout();
        let key_hwnd = match resolve_background_key_target(top_hwnd, target, uia.as_ref()) {
            Ok(h) => h,
            Err("secure_field") => {
                return BackgroundOutcome::Refused {
                    reason: "secure_field",
                };
            }
            Err(reason) => {
                return BackgroundOutcome::EscalateToDrive { reason };
            }
        };

        let before_text = uia
            .as_ref()
            .and_then(|u| read_uia_text(u, key_hwnd))
            .map(|s| readback_compare(&s));

        // 1. Post WM_CHAR / WM_KEYDOWN+UP for newlines
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        unsafe {
            for ch in normalized.chars() {
                if ch == '\n' {
                    let scan = MapVirtualKeyW(0x0D, MAPVK_VK_TO_VSC);
                    let _ = PostMessageW(
                        Some(key_hwnd),
                        WM_KEYDOWN,
                        WPARAM(0x0D),
                        LPARAM(key_lparam(WM_KEYDOWN, scan, false)),
                    );
                    let _ = PostMessageW(
                        Some(key_hwnd),
                        WM_KEYUP,
                        WPARAM(0x0D),
                        LPARAM(key_lparam(WM_KEYUP, scan, false)),
                    );
                } else {
                    let mut buf = [0u16; 2];
                    for &cu in ch.encode_utf16(&mut buf).iter() {
                        if PostMessageW(Some(key_hwnd), WM_CHAR, WPARAM(cu as usize), LPARAM(1))
                            .is_err()
                        {
                            return BackgroundOutcome::EscalateToDrive {
                                reason: "post_char_failed",
                            };
                        }
                    }
                }
            }
        }

        // 2. Closed-loop UIA readback if we could read before_text
        if let (Some(u), Some(ref before)) = (uia.as_ref(), before_text) {
            let deadline = Instant::now() + Duration::from_millis(READBACK_WAIT_MS);
            while Instant::now() < deadline {
                if let Some(after) = read_uia_text(u, key_hwnd).map(|s| readback_compare(&s)) {
                    if after != *before {
                        return BackgroundOutcome::Delivered {
                            via: "bg_wm_char",
                            verified: true,
                        };
                    }
                }
                std::thread::sleep(Duration::from_millis(READBACK_STEP_MS));
            }
            // Wait for UI thread to answer WM_NULL before declaring dropped
            let mut lres = 0usize;
            let answered = unsafe {
                SendMessageTimeoutW(
                    key_hwnd,
                    WM_NULL,
                    WPARAM(0),
                    LPARAM(0),
                    SMTO_ABORTIFHUNG,
                    SETTLE_TIMEOUT_MS,
                    Some(&mut lres),
                )
            }
            .0 != 0;
            if answered {
                std::thread::sleep(Duration::from_millis(READBACK_SETTLE_MS));
                if let Some(after) = read_uia_text(u, key_hwnd).map(|s| readback_compare(&s)) {
                    if after != *before {
                        return BackgroundOutcome::Delivered {
                            via: "bg_wm_char",
                            verified: true,
                        };
                    }
                }
            }

            // 3. Fail-closed EM_REPLACESEL fallback for background Edit/RichEdit (e.g. Win11 Notepad RichEditD2DPT)
            let can_replace_sel = unsafe {
                IsWindow(Some(key_hwnd)).as_bool()
                    && IsWindowEnabled(key_hwnd).as_bool()
                    && !IsHungAppWindow(key_hwnd).as_bool()
            } && owned_by(key_hwnd, target)
                && is_text_control(key_hwnd)
                && !is_readonly_style(key_hwnd)
                && !uia_is_readonly_fail_closed(Some(u), key_hwnd)
                && !may_be_password(Some(u), key_hwnd);

            if can_replace_sel {
                let mut wide: Vec<u16> = normalized.encode_utf16().collect();
                wide.push(0);
                let mut out = 0usize;
                let sent = unsafe {
                    SendMessageTimeoutW(
                        key_hwnd,
                        EM_REPLACESEL,
                        WPARAM(1), // undoable
                        LPARAM(wide.as_ptr() as isize),
                        SMTO_ABORTIFHUNG,
                        SETTLE_TIMEOUT_MS,
                        Some(&mut out),
                    )
                }
                .0 != 0;
                if sent {
                    if let Some(after) = read_uia_text(u, key_hwnd).map(|s| readback_compare(&s)) {
                        if after != *before {
                            return BackgroundOutcome::Delivered {
                                via: "bg_em_replacesel",
                                verified: true,
                            };
                        }
                    }
                }
            }

            return BackgroundOutcome::EscalateToDrive {
                reason: "type_not_delivered",
            };
        }

        BackgroundOutcome::Delivered {
            via: "bg_wm_char",
            verified: false,
        }
    }
}

#[cfg(windows)]
pub use win_impl::{click_background, scroll_background, type_background};

#[cfg(not(windows))]
pub fn click_background(
    _phys_x: i32,
    _phys_y: i32,
    _button: Button,
    _count: u8,
    _target: TargetBinding,
) -> BackgroundOutcome {
    BackgroundOutcome::EscalateToDrive {
        reason: "windows_only",
    }
}

#[cfg(not(windows))]
pub fn scroll_background(
    _phys_x: i32,
    _phys_y: i32,
    _dx: i32,
    _dy: i32,
    _target: TargetBinding,
) -> BackgroundOutcome {
    BackgroundOutcome::EscalateToDrive {
        reason: "windows_only",
    }
}

#[cfg(not(windows))]
pub fn type_background(
    _top_hwnd_raw: isize,
    _text: &str,
    _target: TargetBinding,
) -> BackgroundOutcome {
    BackgroundOutcome::EscalateToDrive {
        reason: "windows_only",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_key_and_point_lparams_accurately() {
        let down = key_lparam(WM_KEYDOWN, 0x1E, false) as u32;
        assert_eq!(down & 0xFFFF, 1);
        assert_eq!((down >> 16) & 0xFF, 0x1E);
        assert_eq!((down >> 24) & 1, 0);
        assert_eq!((down >> 30) & 3, 0);

        let up_ext = key_lparam(WM_KEYUP, 0x48, true) as u32;
        assert_eq!((up_ext >> 24) & 1, 1);
        assert_eq!((up_ext >> 30) & 3, 3);

        // Negative multi-monitor coordinate sign preservation
        let lp = point_lparam(-20, 40) as u32;
        assert_eq!((lp & 0xFFFF) as u16 as i16, -20);
        assert_eq!(((lp >> 16) & 0xFFFF) as u16 as i16, 40);
    }

    #[test]
    fn readback_compare_strips_single_trailing_richedit_cr() {
        assert_eq!(readback_compare("hello\r"), "hello");
        assert_eq!(readback_compare("a\r\nb\r"), "a\nb");
        assert_eq!(readback_compare("a\r\r"), "a\n");
    }

    #[test]
    fn identifies_text_control_classes() {
        assert!(is_text_control_class("Edit"));
        assert!(is_text_control_class("RichEditD2DPT"));
        assert!(is_text_control_class("RICHEDIT50W"));
        assert!(!is_text_control_class("Chrome_WidgetWin_1"));
    }
}
