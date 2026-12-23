//! Human takeover detection ("You took control"), Escape kill-switch, and
//! short-window duplicate OS action deduplication.
//!
//! Inspired by Opensky's `arm()` / `check()` and `turn.previous` dedup guard.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const VK_ESCAPE: i32 = 0x1B;
/// Maximum pointer drift (physical px) tolerated before assuming the user
/// grabbed the mouse to take over.
pub const TAKEOVER_DRIFT_PX: f64 = 6.0;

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

/// True if any physical keyboard key (excluding mouse buttons 1..=6) is currently held.
#[cfg(windows)]
pub fn is_any_user_key_held() -> bool {
    unsafe {
        for vk in 8..223 {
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

/// Tracks expected cursor position and session epoch across a GUI action or batch.
pub struct TakeoverGuard {
    enabled: bool,
    last_cursor: (i32, i32),
    epoch: Option<Arc<AtomicU64>>,
    expected_epoch: u64,
}

impl TakeoverGuard {
    pub fn new(enabled: bool, epoch: Option<Arc<AtomicU64>>, expected_epoch: u64) -> Self {
        Self {
            enabled,
            last_cursor: current_cursor_pos(),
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
        if is_escape_held() {
            return Err(TakeoverReason::EscapePressed);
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_drift_threshold_detects_human_takeover() {
        assert!(!cursor_drifted((100, 100), (103, 104), TAKEOVER_DRIFT_PX)); // hypot = 5.0
        assert!(!cursor_drifted((100, 100), (106, 100), TAKEOVER_DRIFT_PX)); // hypot = 6.0
        assert!(cursor_drifted((100, 100), (107, 100), TAKEOVER_DRIFT_PX)); // hypot = 7.0
        assert!(cursor_drifted((100, 100), (105, 105), TAKEOVER_DRIFT_PX)); // hypot ~ 7.07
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
