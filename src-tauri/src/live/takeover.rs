//! Human takeover detection ("You took control"), Escape kill-switch, and
//! short-window duplicate OS action deduplication.
//!
//! Inspired by Opensky's `arm()` / `check()` and `turn.previous` dedup guard.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const VK_ESCAPE: i32 = 0x1B;
/// Maximum pointer drift (physical px) tolerated before assuming the user
/// grabbed the mouse to take over. High enough to ignore optical sensor jitter
/// and desk bumps on HiDPI displays while catching deliberate hand movement.
pub const TAKEOVER_DRIFT_PX: f64 = 36.0;

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Unified Freefall-style Win32 `WH_MOUSE_LL` + `WH_KEYBOARD_LL` low-level
/// human-input monitor: never swallows input (`CallNextHookEx` always called),
/// filters strictly on `dwExtraInfo != TEMPO_SYNTHETIC_INPUT_TAG`, detects real
/// human clicks/wheel/keys AND double-Escape (`Esc ×2` within 650ms), and fails
/// safe (`HOOKS_LOST = true`) if `GetMessageW` returns `-1` or exits unexpectedly.
static LAST_USER_MOUSE_MS: AtomicU64 = AtomicU64::new(0);
static LAST_USER_KEY_MS: AtomicU64 = AtomicU64::new(0);
static LAST_USER_ESC_MS: AtomicU64 = AtomicU64::new(0);
static DOUBLE_ESC_TRIGGERED: AtomicBool = AtomicBool::new(false);
static HOOKS_LOST: AtomicBool = AtomicBool::new(false);
static MOUSE_HOOK_STARTED: AtomicBool = AtomicBool::new(false);

const DOUBLE_ESC_WINDOW_MS: u64 = 650;

#[cfg(windows)]
unsafe extern "system" fn ll_mouse_hook_proc(
    code: i32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, HC_ACTION, MSLLHOOKSTRUCT, WM_LBUTTONDOWN, WM_MBUTTONDOWN,
        WM_MOUSEHWHEEL, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_XBUTTONDOWN,
    };
    if code == HC_ACTION as i32 && lparam != 0 {
        let msg = wparam as u32;
        if matches!(
            msg,
            WM_LBUTTONDOWN
                | WM_RBUTTONDOWN
                | WM_MBUTTONDOWN
                | WM_XBUTTONDOWN
                | WM_MOUSEWHEEL
                | WM_MOUSEHWHEEL
        ) {
            let info = &*(lparam as *const MSLLHOOKSTRUCT);
            let is_agent = info.dwExtraInfo == super::os::TEMPO_SYNTHETIC_INPUT_TAG;
            if !is_agent {
                LAST_USER_MOUSE_MS.store(now_unix_ms(), Ordering::Relaxed);
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

#[cfg(windows)]
unsafe extern "system" fn ll_keyboard_hook_proc(
    code: i32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, HC_ACTION, KBDLLHOOKSTRUCT, WM_KEYDOWN, WM_SYSKEYDOWN,
    };
    if code == HC_ACTION as i32 && lparam != 0 {
        let msg = wparam as u32;
        if matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN) {
            let info = &*(lparam as *const KBDLLHOOKSTRUCT);
            let is_agent = info.dwExtraInfo == super::os::TEMPO_SYNTHETIC_INPUT_TAG;
            if !is_agent {
                let ts = now_unix_ms();
                if info.vkCode == VK_ESCAPE as u32 {
                    let prev = LAST_USER_ESC_MS.swap(ts, Ordering::SeqCst);
                    if prev > 0 && ts.saturating_sub(prev) <= DOUBLE_ESC_WINDOW_MS {
                        DOUBLE_ESC_TRIGGERED.store(true, Ordering::SeqCst);
                    }
                    LAST_USER_KEY_MS.store(ts, Ordering::Relaxed);
                } else if !is_ignored_takeover_vk(info.vkCode as i32) {
                    LAST_USER_KEY_MS.store(ts, Ordering::Relaxed);
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

/// Lazily spawns the background Win32 `WH_MOUSE_LL` + `WH_KEYBOARD_LL` watcher thread.
#[cfg(windows)]
pub fn ensure_user_mouse_watch() {
    if MOUSE_HOOK_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    HOOKS_LOST.store(false, Ordering::SeqCst);
    let _ = std::thread::Builder::new()
        .name("tempo-ll-input-watch".into())
        .spawn(|| {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                DispatchMessageW, GetMessageW, KillTimer, PeekMessageW, SetTimer,
                SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, MSG, PM_NOREMOVE,
                WH_KEYBOARD_LL, WH_MOUSE_LL,
            };
            unsafe {
                let mut msg: MSG = std::mem::zeroed();
                PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
                let mh = SetWindowsHookExW(
                    WH_MOUSE_LL,
                    Some(ll_mouse_hook_proc),
                    std::ptr::null_mut(),
                    0,
                );
                let kh = SetWindowsHookExW(
                    WH_KEYBOARD_LL,
                    Some(ll_keyboard_hook_proc),
                    std::ptr::null_mut(),
                    0,
                );
                if mh.is_null() && kh.is_null() {
                    HOOKS_LOST.store(true, Ordering::SeqCst);
                    MOUSE_HOOK_STARTED.store(false, Ordering::SeqCst);
                    return;
                }
                let timer = SetTimer(std::ptr::null_mut(), 0, 100, None);
                loop {
                    let ret = GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0);
                    if ret <= 0 {
                        // Fail safe on GetMessageW == -1 or unexpected WM_QUIT (Freefall parity)
                        HOOKS_LOST.store(true, Ordering::SeqCst);
                        break;
                    }
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                if timer != 0 {
                    KillTimer(std::ptr::null_mut(), timer);
                }
                if !mh.is_null() {
                    UnhookWindowsHookEx(mh);
                }
                if !kh.is_null() {
                    UnhookWindowsHookEx(kh);
                }
                MOUSE_HOOK_STARTED.store(false, Ordering::SeqCst);
            }
        });
}

#[cfg(not(windows))]
pub fn ensure_user_mouse_watch() {}

pub fn last_user_mouse_ms() -> u64 {
    LAST_USER_MOUSE_MS.load(Ordering::Relaxed)
}

pub fn last_user_key_ms() -> u64 {
    LAST_USER_KEY_MS.load(Ordering::Relaxed)
}

pub fn hooks_lost() -> bool {
    HOOKS_LOST.load(Ordering::SeqCst)
}

pub fn take_double_esc_triggered() -> bool {
    DOUBLE_ESC_TRIGGERED.swap(false, Ordering::SeqCst)
}

/// Freefall `modifier_guard` parity: true when the human currently holds any
/// left/right Shift, Ctrl, Alt, or Win key (`0xA0..=0xA5, 0x5B, 0x5C`).
#[cfg(windows)]
pub fn user_holds_any_modifier() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    const MOD_VKS: &[i32] = &[0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C];
    unsafe {
        MOD_VKS
            .iter()
            .any(|&vk| (GetAsyncKeyState(vk) as u16) & 0x8000 != 0)
    }
}

#[cfg(not(windows))]
pub fn user_holds_any_modifier() -> bool {
    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TakeoverReason {
    Cancelled,
    EscapePressed,
    MouseMoved,
    KeyPressed,
}

impl TakeoverReason {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::EscapePressed => "escape_pressed",
            Self::MouseMoved => "user_moved_mouse",
            Self::KeyPressed => "user_pressed_key",
        }
    }
}

/// Pure distance check so tests verify drift rules without Win32 cursor I/O.
pub fn cursor_drifted(expected: (i32, i32), actual: (i32, i32), threshold_px: f64) -> bool {
    let dx = (actual.0 - expected.0) as f64;
    let dy = (actual.1 - expected.1) as f64;
    dx.hypot(dy) > threshold_px
}
/// True when a cancellation epoch differs from the epoch a sequence started at.
pub fn epoch_stale(epoch: &Option<Arc<AtomicU64>>, expected: u64) -> bool {
    epoch
        .as_ref()
        .is_some_and(|ep| ep.load(Ordering::SeqCst) != expected)
}

#[cfg(windows)]
pub fn current_cursor_pos() -> (i32, i32) {
    let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt);
    }
    (pt.x, pt.y)
}

#[cfg(not(windows))]
pub fn current_cursor_pos() -> (i32, i32) {
    (0, 0)
}

#[cfg(windows)]
pub fn is_escape_held() -> bool {
    unsafe {
        (windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(VK_ESCAPE) as u16)
            & 0x8000
            != 0
    }
}

#[cfg(not(windows))]
pub fn is_escape_held() -> bool {
    false
}

/// True if `vk` is a non-typing toggle/IME/gamepad/media/macro key that must be
/// ignored by takeover polling (Opensky `input-guard.js` parity).
pub fn is_ignored_takeover_vk(vk: i32) -> bool {
    matches!(
        vk,
        0x10..=0x12   // SHIFT, CONTROL, MENU
        | 0x14        // CAPS LOCK
        | 0x15..=0x1A // IME Kana/Junja/Final/Hanja/Off/On
        | 0x5B..=0x5C // LWIN, RWIN
        | 0x7C..=0x87 // F13..F24 (virtual/macro keys)
        | 0x90..=0x91 // NUM LOCK, SCROLL LOCK
        | 0xA0..=0xB7 // L/R modifiers + Browser/Media/Volume keys
        | 0xC3..=0xDA // Gamepad buttons/triggers
    )
}

/// True if any deliberate physical keyboard key (excluding mouse buttons, lock
/// toggles like Caps/Num/Scroll Lock, IME/media/gamepad VKs, and standalone
/// modifiers) is currently held.
#[cfg(windows)]
pub fn is_any_user_key_held() -> bool {
    unsafe {
        for vk in 8..223 {
            if is_ignored_takeover_vk(vk) {
                continue;
            }
            if (windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(vk) as u16)
                & 0x8000
                != 0
            {
                return true;
            }
        }
    }
    false
}

#[cfg(not(windows))]
pub fn is_any_user_key_held() -> bool {
    false
}

/// Tracks expected cursor position, real human `WH_MOUSE_LL` timestamps, and
/// session epoch across a GUI action or batch.
pub struct TakeoverGuard {
    enabled: bool,
    last_cursor: (i32, i32),
    armed_at_ms: u64,
    epoch: Option<Arc<AtomicU64>>,
    expected_epoch: u64,
}

impl TakeoverGuard {
    pub fn new(enabled: bool, epoch: Option<Arc<AtomicU64>>, expected_epoch: u64) -> Self {
        if enabled {
            ensure_user_mouse_watch();
        }
        Self {
            enabled,
            last_cursor: current_cursor_pos(),
            armed_at_ms: now_unix_ms(),
            epoch,
            expected_epoch,
        }
    }

    /// Updates the expected cursor coordinate right after the agent moves the mouse.
    pub fn record_agent_cursor(&mut self) {
        self.last_cursor = current_cursor_pos();
    }

    /// Checks whether the session was cancelled or the human physically took over.
    /// Pass `check_keys = false` immediately after synthetic keyboard input so our
    /// own keystrokes are never mistaken for user takeover.
    pub fn check(&self, check_keys: bool) -> Result<(), TakeoverReason> {
        if let Some(ep) = &self.epoch {
            if ep.load(Ordering::SeqCst) != self.expected_epoch {
                return Err(TakeoverReason::Cancelled);
            }
        }
        if !self.enabled {
            return Ok(());
        }
        if is_escape_held() || take_double_esc_triggered() || hooks_lost() {
            return Err(TakeoverReason::EscapePressed);
        }
        // Instant zero-false-positive human mouse & keyboard check via LL hooks
        if last_user_mouse_ms() > self.armed_at_ms {
            return Err(TakeoverReason::MouseMoved);
        }
        if check_keys && last_user_key_ms() > self.armed_at_ms {
            return Err(TakeoverReason::KeyPressed);
        }
        let now = current_cursor_pos();
        if cursor_drifted(self.last_cursor, now, TAKEOVER_DRIFT_PX) {
            return Err(TakeoverReason::MouseMoved);
        }
        if check_keys && is_any_user_key_held() {
            return Err(TakeoverReason::KeyPressed);
        }
        Ok(())
    }

    /// Waits for `duration` while polling stop/epoch/takeover in short slices.
    pub fn wait(&self, duration: Duration, check_keys: bool) -> Result<(), TakeoverReason> {
        const POLL: Duration = Duration::from_millis(10);
        let deadline = Instant::now() + duration;
        loop {
            self.check(check_keys)?;
            let now = Instant::now();
            if now >= deadline {
                return Ok(());
            }
            std::thread::sleep((deadline - now).min(POLL));
        }
    }
}

/// Guards against Gemini Live re-issuing an identical mutating OS tool call
/// with a fresh `call_id` before the updated screen frame arrives.
#[derive(Debug, Default)]
pub struct ActionDeduplicator {
    last_signature: Option<String>,
    last_at: Option<Instant>,
    skipped_once: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DedupVerdict {
    Allow,
    SkipDuplicate,
    PauseLoop,
}

impl ActionDeduplicator {
    pub const WINDOW: Duration = Duration::from_millis(1600);

    pub fn check_and_record(&mut self, signature: &str, now: Instant) -> DedupVerdict {
        let same = self
            .last_signature
            .as_deref()
            .is_some_and(|prev| prev == signature)
            && self
                .last_at
                .is_some_and(|at| now.saturating_duration_since(at) <= Self::WINDOW);

        if same {
            if self.skipped_once {
                self.last_at = Some(now);
                return DedupVerdict::PauseLoop;
            }
            self.skipped_once = true;
            self.last_at = Some(now);
            return DedupVerdict::SkipDuplicate;
        }

        self.last_signature = Some(signature.to_string());
        self.last_at = Some(now);
        self.skipped_once = false;
        DedupVerdict::Allow
    }

    pub fn reset(&mut self) {
        self.last_signature = None;
        self.last_at = None;
        self.skipped_once = false;
    }

    /// Removes a recorded signature when its execution failed so a legitimate
    /// retry (e.g. after fixing focus) is not blocked as `duplicate_action`.
    pub fn forget(&mut self, signature: &str) {
        if self.last_signature.as_deref() == Some(signature) {
            self.reset();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_drift_threshold_detects_human_takeover() {
        // Small optical sensor jitter / desk bumps must not trip takeover.
        assert!(!cursor_drifted((100, 100), (112, 108), TAKEOVER_DRIFT_PX)); // hypot ~ 14.4
        assert!(!cursor_drifted((100, 100), (136, 100), TAKEOVER_DRIFT_PX)); // hypot = 36.0
        // Deliberate movement beyond threshold trips takeover immediately.
        assert!(cursor_drifted((100, 100), (137, 100), TAKEOVER_DRIFT_PX)); // hypot = 37.0
        assert!(cursor_drifted((100, 100), (130, 130), TAKEOVER_DRIFT_PX)); // hypot ~ 42.4
    }

    #[test]
    fn action_deduplicator_forget_allows_retry_after_failure() {
        let mut dedup = ActionDeduplicator::default();
        let t0 = Instant::now();
        assert_eq!(dedup.check_and_record("click:500,500", t0), DedupVerdict::Allow);
        dedup.forget("click:500,500");
        assert_eq!(
            dedup.check_and_record("click:500,500", t0 + Duration::from_millis(200)),
            DedupVerdict::Allow
        );
    }

    #[test]
    fn takeover_guard_respects_epoch_cancellation_even_when_disabled() {
        let epoch = Arc::new(AtomicU64::new(1));
        let guard = TakeoverGuard::new(false, Some(Arc::clone(&epoch)), 1);
        assert_eq!(guard.check(false), Ok(()));
        epoch.fetch_add(1, Ordering::SeqCst);
        assert_eq!(guard.check(false), Err(TakeoverReason::Cancelled));
    }

    #[test]
    fn action_deduplicator_skips_first_repeat_and_pauses_second() {
        let mut dedup = ActionDeduplicator::default();
        let t0 = Instant::now();
        assert_eq!(dedup.check_and_record("click:500,500", t0), DedupVerdict::Allow);
        assert_eq!(
            dedup.check_and_record("click:500,500", t0 + Duration::from_millis(400)),
            DedupVerdict::SkipDuplicate
        );
        assert_eq!(
            dedup.check_and_record("click:500,500", t0 + Duration::from_millis(800)),
            DedupVerdict::PauseLoop
        );
        // Different action resets loop state
        assert_eq!(
            dedup.check_and_record("scroll:0,-3", t0 + Duration::from_millis(900)),
            DedupVerdict::Allow
        );
        // Same action after window expires is allowed again
        assert_eq!(
            dedup.check_and_record("scroll:0,-3", t0 + Duration::from_secs(3)),
            DedupVerdict::Allow
        );
    }

    #[test]
    fn wait_aborts_promptly_when_epoch_changes_mid_wait() {
        let epoch = Arc::new(AtomicU64::new(5));
        let guard = TakeoverGuard::new(false, Some(Arc::clone(&epoch)), 5);
        let bump = Arc::clone(&epoch);
        let handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(25));
            bump.fetch_add(1, Ordering::SeqCst);
        });
        let started = Instant::now();
        let res = guard.wait(Duration::from_secs(2), false);
        handle.join().unwrap();
        assert_eq!(res, Err(TakeoverReason::Cancelled));
        assert!(started.elapsed() < Duration::from_millis(700));
    }

    #[test]
    fn wait_does_not_block_on_already_stale_epoch_even_when_disabled() {
        let epoch = Arc::new(AtomicU64::new(9));
        let guard = TakeoverGuard::new(false, Some(Arc::clone(&epoch)), 9);
        epoch.fetch_add(1, Ordering::SeqCst);
        let started = Instant::now();
        assert_eq!(
            guard.wait(Duration::from_secs(2), false),
            Err(TakeoverReason::Cancelled)
        );
        assert!(started.elapsed() < Duration::from_millis(100));
        assert!(epoch_stale(&Some(Arc::clone(&epoch)), 9));
        assert!(!epoch_stale(&Some(epoch), 10));
        assert!(!epoch_stale(&None, 0));
    }
}
