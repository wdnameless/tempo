use std::sync::Arc;
use std::time::{Duration, Instant};

use super::vision::{Frame, FrameFingerprint, MonitorRect, TileDiffReport};

#[allow(dead_code)]
pub(super) const ACTIVE: Duration = Duration::from_millis(250);
#[allow(dead_code)]
pub(super) const IDLE: Duration = Duration::from_secs(1);
pub(super) const RECENT: Duration = Duration::from_millis(120);

/// State reported by `UiSettleTracker` when waiting for UI animations / page loads to finish.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum SettleState {
    Settling {
        changed_tiles: usize,
        roi_grid: Option<(i32, i32, i32, i32)>,
    },
    Settled {
        stable_frames: u8,
        elapsed: Duration,
    },
}

/// Detects when the screen has stopped animating/loading after a click or navigation
/// without resorting to blind fixed `sleep()` calls. Supports Freefall `settle.py`
/// `churn_tiles` masking so playing videos, clocks, or tickers don't block settle.
pub(super) struct UiSettleTracker {
    started_at: Instant,
    last_fp: Option<FrameFingerprint>,
    stable_frames: u8,
    min_stable_frames: u8,
    tile_threshold: u8,
    churn_tiles: [bool; 144],
}

impl UiSettleTracker {
    pub fn new(started_at: Instant, min_stable_frames: u8, tile_threshold: u8) -> Self {
        Self {
            started_at,
            last_fp: None,
            stable_frames: 0,
            min_stable_frames: min_stable_frames.max(1),
            tile_threshold: tile_threshold.max(4),
            churn_tiles: [false; 144],
        }
    }

    /// Marks tiles already changing between two pre-action frames as background
    /// churn (videos, clocks, animated tickers) so they are ignored while settling.
    #[allow(dead_code)]
    pub fn mark_churn(&mut self, a: &FrameFingerprint, b: &FrameFingerprint) {
        for i in 0..144 {
            if a.samples[i].abs_diff(b.samples[i]) >= self.tile_threshold {
                self.churn_tiles[i] = true;
            }
        }
    }

    pub fn observe(&mut self, fp: &FrameFingerprint, now: Instant) -> SettleState {
        let Some(prev) = self.last_fp.as_ref() else {
            self.last_fp = Some(fp.clone());
            self.stable_frames = 0;
            return SettleState::Settling {
                changed_tiles: 0,
                roi_grid: None,
            };
        };
        let mut real_changed = 0usize;
        for i in 0..144 {
            if !self.churn_tiles[i] && prev.samples[i].abs_diff(fp.samples[i]) >= self.tile_threshold {
                real_changed += 1;
            }
        }
        let report: TileDiffReport = prev.diff_report(fp, self.tile_threshold);
        self.last_fp = Some(fp.clone());
        if real_changed == 0 {
            self.stable_frames = self.stable_frames.saturating_add(1);
            if self.stable_frames >= self.min_stable_frames {
                return SettleState::Settled {
                    stable_frames: self.stable_frames,
                    elapsed: now.saturating_duration_since(self.started_at),
                };
            }
        } else {
            self.stable_frames = 0;
        }
        SettleState::Settling {
            changed_tiles: real_changed,
            roi_grid: report.roi_grid,
        }
    }
}

#[derive(Clone)]
#[allow(dead_code)]
pub(super) struct Observation {
    pub epoch: u64,
    pub started: Instant,
    pub frame: Arc<Frame>,
}

#[allow(dead_code)]
impl Observation {
    pub fn valid(&self, epoch: u64, now: Instant) -> bool {
        self.epoch == epoch && now.saturating_duration_since(self.started) < IDLE
    }
}

#[derive(Default)]
#[allow(dead_code)]
pub(super) struct Schedule {
    epoch: Option<u64>,
    previous: Option<(MonitorRect, FrameFingerprint)>,
    uploaded: Option<Instant>,
    last_change: Option<Instant>,
}

#[allow(dead_code)]
impl Schedule {
    pub fn reset_if_changed(&mut self, epoch: u64) {
        if self.epoch != Some(epoch) {
            self.epoch = Some(epoch);
            self.previous = None;
            self.last_change = None;
        }
    }

    pub fn should_observe(&self, speech_gate: bool, active: bool) -> bool {
        !speech_gate || active || self.previous.is_none()
    }

    pub fn delay(&self, now: Instant, active: bool, cost: Duration) -> Duration {
        let changing = self
            .last_change
            .is_some_and(|last| now.saturating_duration_since(last) < IDLE);
        let period = if active || changing { ACTIVE } else { IDLE };
        period
            .saturating_sub(cost)
            .max(cost.min(IDLE))
            .max(Duration::from_millis(20))
    }

    pub fn changed(&mut self, frame: &Frame, now: Instant) -> bool {
        let changed = self.previous.as_ref().is_none_or(|(rect, fp)| {
            let m = frame.monitor;
            (m.x, m.y, m.w, m.h, m.scale) != (rect.x, rect.y, rect.w, rect.h, rect.scale)
                || fp.is_meaningfully_different(&frame.fingerprint)
        });
        if changed {
            self.last_change = Some(now);
        }
        changed
    }

    pub fn may_send(&self, now: Instant) -> bool {
        self.uploaded
            .is_none_or(|last| now.saturating_duration_since(last) >= IDLE)
    }

    pub fn account(&mut self, now: Instant) {
        self.uploaded = Some(now);
    }

    pub fn observe(&mut self, frame: &Frame) {
        self.previous = Some((frame.monitor, frame.fingerprint.clone()));
    }

    pub fn sent(&mut self, frame: &Frame, now: Instant) {
        self.account(now);
        self.observe(frame);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(x: i32, luminance: u8) -> Frame {
        Frame {
            monitor: MonitorRect {
                x,
                y: 0,
                w: 1920,
                h: 1080,
                scale: 1.0,
            },
            width: 1280,
            height: 720,
            jpeg: vec![],
            fingerprint: FrameFingerprint {
                samples: [luminance; 144],
            },
        }
    }

    #[test]
    fn sampling_follows_changes_but_upload_budget_does_not() {
        let mut s = Schedule::default();
        let t = Instant::now();
        s.reset_if_changed(1);
        assert!(s.should_observe(true, false));
        s.sent(&sample(0, 0), t);
        assert!(!s.should_observe(true, false));
        assert!(s.should_observe(true, true));
        assert!(!s.changed(&sample(0, 1), t));
        assert!(s.changed(&sample(0, 200), t));
        assert_eq!(s.delay(t, false, Duration::ZERO), ACTIVE);
        assert_eq!(s.delay(t + IDLE, false, Duration::ZERO), IDLE);
        assert!(s.changed(&sample(-1920, 0), t));
        s.reset_if_changed(2);
        assert!(s.should_observe(true, false));
        assert!(!s.may_send(t + ACTIVE));
        assert!(s.may_send(t + IDLE));
        assert!(s.delay(t, true, Duration::from_millis(400)) >= Duration::from_millis(400));
    }

    #[test]
    fn backlog_replaces_old_frame_and_rejects_expired_or_revoked_work() {
        let t = Instant::now();
        let (tx, mut rx) = tokio::sync::watch::channel(None);
        for epoch in 1..=4 {
            tx.send_replace(Some(Observation {
                epoch,
                started: t,
                frame: Arc::new(sample(0, 0)),
            }));
        }
        let current = rx.borrow_and_update();
        let current = current.as_ref().unwrap();
        assert!(current.valid(4, t + ACTIVE));
        assert!(!current.valid(5, t));
        assert!(!current.valid(4, t + IDLE));
    }

    #[test]
    fn tile_diff_and_ui_settle_tracker_detect_changed_roi_and_stabilization() {
        let t0 = Instant::now();
        let fp_base = FrameFingerprint { samples: [20; 144] };
        let mut fp_anim = fp_base.clone();
        // Mutate bottom-right quadrant tiles (row 6..8, col 12..15)
        for gy in 6..9 {
            for gx in 12..16 {
                fp_anim.samples[gy * 16 + gx] = 180;
            }
        }
        let report = fp_base.diff_report(&fp_anim, 16);
        assert_eq!(report.changed_tiles, 12);
        assert_eq!(report.max_delta, 160);
        let (cx, cy, w, h) = report.roi_grid.expect("roi bounding box");
        assert!(cx > 700 && cy > 600, "roi center should be bottom-right: ({cx},{cy})");
        assert!(w >= 200 && h >= 250);

        let mut tracker = UiSettleTracker::new(t0, 2, 16);
        // Frame 1: initial baseline
        assert!(matches!(tracker.observe(&fp_base, t0), SettleState::Settling { .. }));
        // Frame 2: animation still moving
        assert!(matches!(
            tracker.observe(&fp_anim, t0 + Duration::from_millis(120)),
            SettleState::Settling { changed_tiles: 12, .. }
        ));
        // Frame 3: first stable frame (1 < 2 -> still settling)
        assert!(matches!(
            tracker.observe(&fp_anim, t0 + Duration::from_millis(240)),
            SettleState::Settling { changed_tiles: 0, .. }
        ));
        // Frame 4: second consecutive stable frame -> Settled!
        assert!(matches!(
            tracker.observe(&fp_anim, t0 + Duration::from_millis(360)),
            SettleState::Settled { stable_frames: 2, .. }
        ));
    }
}
