//! Bounded reversible Tier-2 model escalation state machine + SkyCUA-style
//! `slow_plan_handoff` and `runtime-14-v3` routing signals.
//!
//! Ported from Freefall v0.6.0 `src/freefall/brain/escalation.py` and upgraded with
//! SkyCUA's fast–slow collaboration patterns:
//! - Triggers Tier-2 escalation on repeated refusals, repeats, ineffective turns,
//!   stagnation, visual misses, unchanged screen frames, terminal vetoes, or midpoint check.
//! - Automatically steps back down to Tier 1 after `MAX_CONSECUTIVE_ESCALATED` turns OR
//!   immediately when Tier 2 hands off a short tactile `ActiveHandoffPlan` (2–4 steps).
//! - Applies a slow-path circuit breaker if recent Tier-2 turns repeatedly fail to progress.

pub const MAX_ESCALATION_REQUESTS: usize = 5;
pub const MAX_CONSECUTIVE_ESCALATED: usize = 3;
pub const MIDPOINT_TURN: usize = 5;
pub const HANDOFF_PLAN_MAX_STEPS: usize = 4;
pub const HANDOFF_PLAN_TTL_TURNS: usize = 4;
pub const SLOW_CIRCUIT_WINDOW: usize = 5;
pub const SLOW_CIRCUIT_MAX_FAILURES: usize = 3;

/// Short tactile multi-step plan handed off from Tier-2 reasoning back to fast Tier-1
/// execution (SkyCUA `slow_plan_handoff` parity).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveHandoffPlan {
    pub steps: Vec<String>,
    pub created_turn: usize,
    pub cursor: usize,
}

impl ActiveHandoffPlan {
    pub fn from_raw(steps: Vec<String>, created_turn: usize) -> Option<Self> {
        let cleaned: Vec<String> = steps
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .take(HANDOFF_PLAN_MAX_STEPS)
            .collect();
        if cleaned.is_empty() {
            return None;
        }
        Some(Self {
            steps: cleaned,
            created_turn,
            cursor: 0,
        })
    }

    pub fn age(&self, current_turn: usize) -> usize {
        current_turn.saturating_sub(self.created_turn)
    }

    pub fn is_expired(&self, current_turn: usize) -> bool {
        self.cursor >= self.steps.len() || self.age(current_turn) > HANDOFF_PLAN_TTL_TURNS
    }

    pub fn next_step(&self, current_turn: usize) -> Option<&str> {
        if self.is_expired(current_turn) {
            return None;
        }
        self.steps.get(self.cursor).map(String::as_str)
    }

    pub fn advance(&mut self) {
        if self.cursor < self.steps.len() {
            self.cursor += 1;
        }
    }

    pub fn format_prompt_hint(&self, current_turn: usize) -> Option<String> {
        if self.is_expired(current_turn) {
            return None;
        }
        let remaining = &self.steps[self.cursor..];
        let mut lines = String::from(
            "\n[Active Handoff Plan from Tier-2 — execute the NEXT step directly without extra reasoning]\n",
        );
        for (idx, step) in remaining.iter().enumerate() {
            let marker = if idx == 0 { "NEXT ->" } else { "then   " };
            lines.push_str(&format!("{marker} {}. {step}\n", idx + 1));
        }
        Some(lines)
    }
}

#[derive(Debug, Clone, Default)]
pub struct EscalationState {
    pub active: bool,
    pub total_requests: usize,
    pub consecutive_turns: usize,
    pub refusals: usize,
    pub ineffective: usize,
    pub still_turns: usize,
    pub screen_unchanged_streak: usize,
    pub terminal_vetoes: usize,
    pub ever_escalated: bool,
    pub last_reason: Option<&'static str>,
    pub active_plan: Option<ActiveHandoffPlan>,
    pub recent_slow_outcomes: Vec<bool>,
}

impl EscalationState {
    /// Circuit breaker: if >= 3 of the last 5 Tier-2 turns failed to make progress,
    /// stop burning Tier-2 latency/budget on an unresponsive UI.
    pub fn slow_circuit_broken(&self) -> bool {
        let failures = self.recent_slow_outcomes.iter().filter(|&&ok| !ok).count();
        failures >= SLOW_CIRCUIT_MAX_FAILURES
    }

    /// Records whether a Tier-2 turn actually produced observable progress.
    pub fn record_slow_outcome(&mut self, progressed: bool) {
        self.recent_slow_outcomes.push(progressed);
        if self.recent_slow_outcomes.len() > SLOW_CIRCUIT_WINDOW {
            let drop_n = self.recent_slow_outcomes.len() - SLOW_CIRCUIT_WINDOW;
            self.recent_slow_outcomes.drain(0..drop_n);
        }
    }

    /// Installs a Tier-2 handoff plan and immediately steps back down to fast Tier-1
    /// so subsequent predictable steps execute at low latency.
    pub fn install_handoff_plan(&mut self, steps: Vec<String>, current_turn: usize) -> bool {
        let Some(plan) = ActiveHandoffPlan::from_raw(steps, current_turn) else {
            return false;
        };
        self.active_plan = Some(plan);
        self.active = false;
        self.consecutive_turns = 0;
        self.ineffective = 0;
        self.still_turns = 0;
        self.screen_unchanged_streak = 0;
        true
    }

    /// Advances the active handoff plan by one step, dropping it once exhausted or expired.
    pub fn advance_handoff_plan(&mut self, current_turn: usize) {
        if let Some(plan) = self.active_plan.as_mut() {
            plan.advance();
            if plan.is_expired(current_turn) {
                self.active_plan = None;
            }
        }
    }

    pub fn clear_handoff_plan(&mut self) {
        self.active_plan = None;
    }

    pub fn handoff_prompt_hint(&self, current_turn: usize) -> Option<String> {
        self.active_plan
            .as_ref()
            .and_then(|p| p.format_prompt_hint(current_turn))
    }

    /// Called when `done_proof` vetoes a premature `done` claim (`proposes_terminal` signal).
    /// Clears any stale handoff plan and immediately escalates to Tier 2 if allowed.
    pub fn note_terminal_veto(&mut self) -> bool {
        self.terminal_vetoes += 1;
        self.active_plan = None;
        self.activate("terminal_veto")
    }

    /// Backwards-compatible wrapper around `observe_turn_extended`.
    pub fn observe_turn(
        &mut self,
        step_idx: usize,
        changed: bool,
        refused: bool,
        repeated: bool,
        visual_miss: bool,
    ) -> Option<&'static str> {
        self.observe_turn_extended(step_idx, changed, refused, repeated, visual_miss, false)
    }

    /// Records the outcome of one complete planner turn (after any batch finishes) and
    /// returns `Some(reason)` if Tier 2 should be activated (or remain active) next turn.
    pub fn observe_turn_extended(
        &mut self,
        step_idx: usize,
        changed: bool,
        refused: bool,
        repeated: bool,
        visual_miss: bool,
        screen_unchanged: bool,
    ) -> Option<&'static str> {
        if self.active {
            self.record_slow_outcome(changed && !refused && !visual_miss);
            self.consecutive_turns += 1;
            if self.consecutive_turns >= MAX_CONSECUTIVE_ESCALATED
                || self.total_requests >= MAX_ESCALATION_REQUESTS
                || self.slow_circuit_broken()
            {
                // Step back down to Tier 1 and reset streak counters
                self.active = false;
                self.consecutive_turns = 0;
                self.refusals = 0;
                self.ineffective = 0;
                self.still_turns = 0;
                self.screen_unchanged_streak = 0;
            }
        }

        // Expire stale handoff plan if its TTL passed
        if self
            .active_plan
            .as_ref()
            .is_some_and(|p| p.is_expired(step_idx))
        {
            self.active_plan = None;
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

        if screen_unchanged && !changed {
            self.screen_unchanged_streak += 1;
        } else {
            self.screen_unchanged_streak = 0;
        }

        if self.active {
            return self.last_reason;
        }
        if self.total_requests >= MAX_ESCALATION_REQUESTS || self.slow_circuit_broken() {
            return None;
        }

        let trigger = if self.refusals >= 2 {
            Some("refusals_2x")
        } else if repeated {
            Some("repeat_detected")
        } else if visual_miss {
            Some("visual_gui_miss")
        } else if self.screen_unchanged_streak >= 2 {
            Some("screen_unchanged_2x")
        } else if self.ineffective >= 2 {
            Some("ineffective_2x")
        } else if self.still_turns >= 4 {
            Some("stagnation_4x")
        } else if !self.ever_escalated && step_idx == MIDPOINT_TURN && self.active_plan.is_none() {
            Some("midpoint_check")
        } else {
            None
        };

        if let Some(reason) = trigger {
            self.active_plan = None;
            self.activate(reason);
        }
        trigger
    }

    /// Manually activates Tier 2 (e.g. model emitted `{"action":"escalate"}`,
    /// Tier 1 transport error, or terminal veto).
    pub fn activate(&mut self, reason: &'static str) -> bool {
        if self.total_requests >= MAX_ESCALATION_REQUESTS || self.slow_circuit_broken() {
            return false;
        }
        self.active = true;
        self.ever_escalated = true;
        self.consecutive_turns = 0;
        self.last_reason = Some(reason);
        true
    }

    /// Call once each time a Tier-2 LLM request is actually sent (once per turn, not per substep).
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
        let mut esc = EscalationState {
            total_requests: MAX_ESCALATION_REQUESTS,
            ..Default::default()
        };
        assert_eq!(esc.observe_turn(5, false, true, true, true), None);
        assert!(!esc.activate("manual"));
    }

    #[test]
    fn handoff_plan_steps_down_immediately_and_expires_after_ttl() {
        let mut esc = EscalationState::default();
        assert!(esc.activate("visual_gui_miss"));
        assert!(esc.active);

        assert!(esc.install_handoff_plan(
            vec!["click Save".into(), "press Enter".into()],
            2
        ));
        assert!(!esc.active, "installing a handoff plan must immediately step down to Tier 1");
        let hint = esc.handoff_prompt_hint(3).expect("active plan hint");
        assert!(hint.contains("NEXT -> 1. click Save"));
        assert!(hint.contains("then    2. press Enter"));

        // Midpoint check is suppressed while following a valid Tier-2 handoff plan
        assert_eq!(esc.observe_turn(5, true, false, false, false), None);

        esc.advance_handoff_plan(3);
        let hint2 = esc.handoff_prompt_hint(4).expect("second step hint");
        assert!(hint2.contains("NEXT -> 1. press Enter"));

        // Past TTL (created_turn=2, TTL=4 -> expired at turn 7)
        assert!(esc.handoff_prompt_hint(7).is_none());
    }

    #[test]
    fn screen_unchanged_and_terminal_veto_escalate() {
        let mut esc = EscalationState::default();
        assert_eq!(
            esc.observe_turn_extended(1, false, false, false, false, true),
            None
        );
        assert_eq!(
            esc.observe_turn_extended(2, false, false, false, false, true),
            Some("screen_unchanged_2x")
        );
        assert!(esc.active);

        let mut esc2 = EscalationState::default();
        assert!(esc2.note_terminal_veto());
        assert!(esc2.active);
        assert_eq!(esc2.last_reason, Some("terminal_veto"));
        assert_eq!(esc2.terminal_vetoes, 1);
    }

    #[test]
    fn slow_circuit_breaker_stops_looping_tier2() {
        let mut esc = EscalationState::default();
        assert!(esc.activate("visual_gui_miss"));
        for step in 1..=3 {
            esc.note_tier2_call();
            let _ = esc.observe_turn_extended(step, false, false, false, true, true);
        }
        assert!(esc.slow_circuit_broken());
        assert!(!esc.active);
        assert!(!esc.activate("manual"));
    }
}
