//! Pointer-progress and state-readback evidence.
//!
//! A successful input call is not proof that anything changed. These helpers
//! count settled pointer attempts whose observable state stayed the same, and
//! verify that a pointer target is still visually the same before acting on a
//! previously captured frame.

use super::vision::FrameFingerprint;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ControlReadback {
    #[default]
    Unknown,
    Changed,
    Unchanged,
}

#[derive(Debug, Clone, Default)]
pub struct PointerProgress {
    revision: u64,
    last_step: u64,
    unchanged: u32,
}

impl PointerProgress {
    pub fn reset(&mut self) {
        self.revision = 0;
        self.last_step = 0;
        self.unchanged = 0;
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn unchanged(&self) -> u32 {
        self.unchanged
    }

    /// Records one settled attempt. Returns the current unchanged streak.
    /// Steps from an older revision or an already-seen step are ignored so a
    /// late worker result cannot rewind or double-count progress.
    pub fn observe(
        &mut self,
        revision: u64,
        step: u64,
        pointer: bool,
        changed: Option<bool>,
        readback: ControlReadback,
    ) -> u32 {
        if revision < self.revision || (revision == self.revision && step <= self.last_step) {
            return self.unchanged;
        }
        if revision != self.revision {
            self.unchanged = 0;
        }
        self.revision = revision;
        self.last_step = step;
        if !pointer {
            self.unchanged = 0;
            return 0;
        }
        let effective = match readback {
            ControlReadback::Changed => Some(true),
            ControlReadback::Unchanged => Some(false),
            ControlReadback::Unknown => changed,
        };
        if effective == Some(false) {
            self.unchanged += 1;
        } else {
            self.unchanged = 0;
        }
        self.unchanged
    }

    /// Two settled pointer attempts without any change return control to the
    /// user instead of letting the model click the same dead target forever.
    pub fn stalled(&self, revision: u64) -> bool {
        revision == self.revision && self.unchanged >= 2
    }
}

/// Cheap pointer-target freshness check on the 16x9 luma fingerprint already
/// captured for GUI verification. Returns false when the target tile changed
/// noticeably between observation and action, so the caller re-observes.
pub fn pointer_target_stable(
    before: &FrameFingerprint,
    after: &FrameFingerprint,
    grid_x: i32,
    grid_y: i32,
) -> bool {
    let gx = ((grid_x.clamp(0, 999) as usize) * 16 / 1000).min(15);
    let gy = ((grid_y.clamp(0, 999) as usize) * 9 / 1000).min(8);
    let idx = gy * 16 + gx;
    let delta = (before.samples[idx] as i32 - after.samples[idx] as i32).abs();
    delta <= 12
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StateDesired {
    Checked,
    Unchecked,
    Selected,
    Unselected,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StateRequest {
    pub name: String,
    pub desired: StateDesired,
}

impl StateRequest {
    pub fn matches_name(&self, value: &str) -> bool {
        normalize_name(value) == normalize_name(&self.name)
    }
}

fn normalize_name(value: &str) -> String {
    value
        .trim()
        .trim_matches(|c: char| ".,!?;:。！？，；：\"'«»".contains(c))
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Parses narrow, identity-bound state requests. Unclear phrasing returns
/// `None` — the caller must not guess a target.
pub fn parse_state_request(text: &str) -> Option<StateRequest> {
    let t = text.trim().trim_matches(|c: char| ".,!?;:…".contains(c));
    let lower = t.to_lowercase();
    let strip_please = |s: &str| -> String {
        s.trim_start_matches("please ")
            .trim_start_matches("пожалуйста ")
            .trim()
            .to_string()
    };
    let s = strip_please(&lower);

    let extract = |prefix: &str, desired: StateDesired| -> Option<StateRequest> {
        let rest = s.strip_prefix(prefix)?.trim();
        let rest = rest.strip_suffix("?").unwrap_or(rest).trim();
        let rest = rest.strip_prefix("the ").unwrap_or(rest).trim();
        if rest.is_empty() {
            return None;
        }
        let rest = rest.trim_matches(|c: char| "«»\"'().".contains(c));
        let name = rest
            .strip_suffix(" checkbox")
            .or_else(|| rest.strip_suffix(" check box"))
            .or_else(|| rest.strip_suffix(" галочку"))
            .or_else(|| rest.strip_suffix(" флажок"))
            .unwrap_or(rest)
            .trim();
        if name.is_empty() || name.contains(" and ") || name.contains(" then ") {
            return None;
        }
        Some(StateRequest {
            name: name.to_string(),
            desired,
        })
    };

    for (prefix, desired) in [
        ("uncheck ", StateDesired::Unchecked),
        ("сними галочку с ", StateDesired::Unchecked),
        ("снять галочку с ", StateDesired::Unchecked),
        ("check ", StateDesired::Checked),
        ("отметь ", StateDesired::Checked),
        ("поставь галочку ", StateDesired::Checked),
        ("выбери ", StateDesired::Selected),
        ("выдели ", StateDesired::Selected),
        ("select ", StateDesired::Selected),
    ] {
        if let Some(request) = extract(prefix, desired) {
            if desired == StateDesired::Checked
                && !(s.contains("checkbox") || s.contains("check box") || s.contains("галочк"))
            {
                continue;
            }
            return Some(request);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_unchanged_pointer_attempts_stall_same_revision() {
        let mut p = PointerProgress::default();
        assert_eq!(p.observe(1, 1, true, Some(false), ControlReadback::Unknown), 1);
        assert!(!p.stalled(1));
        assert_eq!(p.observe(1, 2, true, Some(false), ControlReadback::Unknown), 2);
        assert!(p.stalled(1));
        assert!(!p.stalled(2));
    }

    #[test]
    fn positive_readback_outweighs_small_visual_change() {
        let mut p = PointerProgress::default();
        p.observe(1, 1, true, Some(false), ControlReadback::Changed);
        assert_eq!(p.unchanged(), 0);
        p.observe(1, 2, true, Some(true), ControlReadback::Unchanged);
        p.observe(1, 3, true, Some(true), ControlReadback::Unchanged);
        assert!(p.stalled(1));
    }

    #[test]
    fn stale_steps_and_revision_change_reset() {
        let mut p = PointerProgress::default();
        p.observe(1, 5, true, Some(false), ControlReadback::Unknown);
        p.observe(1, 5, true, Some(false), ControlReadback::Unknown);
        p.observe(1, 4, true, Some(false), ControlReadback::Unknown);
        assert_eq!(p.unchanged(), 1);
        p.observe(2, 1, true, None, ControlReadback::Unknown);
        assert_eq!(p.unchanged(), 0);
        p.observe(1, 9, true, Some(false), ControlReadback::Unknown);
        assert_eq!(p.unchanged(), 0);
    }

    #[test]
    fn non_pointer_action_clears_streak() {
        let mut p = PointerProgress::default();
        p.observe(1, 1, true, Some(false), ControlReadback::Unknown);
        p.observe(1, 2, false, Some(false), ControlReadback::Unknown);
        assert_eq!(p.unchanged(), 0);
    }

    #[test]
    fn pointer_target_stability_detects_changed_tile() {
        let before = FrameFingerprint { samples: [100; 144] };
        let mut after = before.clone();
        assert!(pointer_target_stable(&before, &after, 500, 500));
        after.samples[4 * 16 + 8] = 160;
        assert!(!pointer_target_stable(&before, &after, 500, 500));
        assert!(pointer_target_stable(&before, &after, 900, 900));
    }

    #[test]
    fn parses_narrow_state_requests_only() {
        let r = parse_state_request("Please check the Remember me checkbox").unwrap();
        assert_eq!(r.desired, StateDesired::Checked);
        assert_eq!(r.name, "remember me");
        assert!(r.matches_name("Remember me"));
        let r = parse_state_request("uncheck the notifications checkbox").unwrap();
        assert_eq!(r.desired, StateDesired::Unchecked);
        let r = parse_state_request("выбери вариант два").unwrap();
        assert_eq!(r.desired, StateDesired::Selected);
        assert!(parse_state_request("check the weather").is_none());
        assert!(parse_state_request("check the box and submit").is_none());
        assert!(parse_state_request("сними галочку с «Автозапуск»").is_some());
    }
}
