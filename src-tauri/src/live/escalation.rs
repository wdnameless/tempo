//! Bounded reversible Tier-2 model escalation state machine.
//!
//! Ported from Freefall v0.6.0 `src/freefall/brain/escalation.py`.
//! Triggers Tier-2 escalation on repeated refusals, repeats, ineffective turns,
//! stagnation, visual misses, or midpoint check — and automatically steps back
//! down to Tier 1 after `MAX_CONSECUTIVE` turns so cost and latency stay bounded.

pub const MAX_ESCALATION_REQUESTS: usize = 5;
pub const MAX_CONSECUTIVE_ESCALATED: usize = 3;
pub const MIDPOINT_TURN: usize = 5;

#[derive(Debug, Clone, Default)]
pub struct EscalationState {
    pub active: bool,
    pub total_requests: usize,
    pub consecutive_turns: usize,
    pub refusals: usize,
    pub ineffective: usize,
    pub still_turns: usize,
    pub ever_escalated: bool,
    pub last_reason: Option<&'static str>,
}

impl EscalationState {
    /// Records the outcome of one turn and returns `Some(reason)` if Tier 2
    /// should be activated (or remain active) for the next turn.
    pub fn observe_turn(
        &mut self,
        step_idx: usize,
        changed: bool,
        refused: bool,
        repeated: bool,
        visual_miss: bool,
    ) -> Option<&'static str> {
        if self.active {
            self.consecutive_turns += 1;
            if self.consecutive_turns >= MAX_CONSECUTIVE_ESCALATED
                || self.total_requests >= MAX_ESCALATION_REQUESTS
            {
                // Step back down to Tier 1 and reset counters
                self.active = false;
                self.consecutive_turns = 0;
                self.refusals = 0;
                self.ineffective = 0;
                self.still_turns = 0;
            }
        }

        if refused {
            self.refusals += 1;
        } else {
            self.refusals = 0;
        }

        if changed {
            self.ineffective = 0;
            self.still_turns = 0;
        } else {
            self.ineffective += 1;
            self.still_turns += 1;
        }

        if self.active {
            return self.last_reason;
        }
        if self.total_requests >= MAX_ESCALATION_REQUESTS {
            return None;
        }

        let trigger = if self.refusals >= 2 {
            Some("refusals_2x")
        } else if repeated {
            Some("repeat_detected")
        } else if visual_miss {
            Some("visual_gui_miss")
        } else if self.ineffective >= 2 {
            Some("ineffective_2x")
        } else if self.still_turns >= 4 {
            Some("stagnation_4x")
        } else if !self.ever_escalated && step_idx == MIDPOINT_TURN {
            Some("midpoint_check")
        } else {
            None
        };

        if let Some(reason) = trigger {
            self.activate(reason);
        }
        trigger
    }

    /// Manually activates Tier 2 (e.g. model emitted `{"action":"escalate"}` or Tier 1 transport error).
    pub fn activate(&mut self, reason: &'static str) -> bool {
        if self.total_requests >= MAX_ESCALATION_REQUESTS {
            return false;
        }
        self.active = true;
        self.ever_escalated = true;
        self.consecutive_turns = 0;
        self.last_reason = Some(reason);
        true
    }

    /// Call once each time a Tier-2 request is actually sent.
    pub fn note_tier2_call(&mut self) {
        if self.active {
            self.total_requests += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escalates_on_ineffective_and_steps_back_down_after_max_consecutive() {
        let mut esc = EscalationState::default();
        assert_eq!(esc.observe_turn(1, false, false, false, false), None);
        assert_eq!(
            esc.observe_turn(2, false, false, false, false),
            Some("ineffective_2x")
        );
        assert!(esc.active);

        // Runs 3 consecutive escalated turns, then automatically steps back down to Tier 1
        for step in 3..=5 {
            esc.note_tier2_call();
            let _ = esc.observe_turn(step, true, false, false, false);
        }
        assert!(!esc.active);
        assert_eq!(esc.total_requests, 3);
    }

    #[test]
    fn enforces_max_request_budget() {
        let mut esc = EscalationState::default();
        esc.total_requests = MAX_ESCALATION_REQUESTS;
        assert_eq!(esc.observe_turn(5, false, true, true, true), None);
        assert!(!esc.activate("manual"));
    }
}
