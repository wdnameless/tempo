//! Active stuck-run recovery with dead-action blocking & A-B-A-B cycle detection.
//!
//! Ported from Freefall v0.6.0 `src/freefall/brain/recover.py`.
//! Tracks canonicalized action keys across Smart Planner turns, blocks dead
//! no-progress actions until the screen/UIA actually changes, detects 2x refusals,
//! 3x identical turns, and 4-turn A-B-A-B oscillations, and emits targeted
//! diagnostic `why_text` feedback so the planner tries a genuinely different route.

use std::collections::HashSet;

pub const NO_PROGRESS_TURNS: usize = 2;
pub const SKIPPED_TURNS_LIMIT: usize = 2;
pub const INTRA_TURN_SAME_LINE_LIMIT: usize = 8;

/// Canonicalizes an action key so modifier order or extra whitespace doesn't hide repeats
/// (e.g. `press shift+ctrl+t` == `press ctrl+shift+t`).
pub fn canonical_action_key(raw: &str) -> String {
    let trimmed = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    if let Some(rest) = trimmed.strip_prefix("press ") {
        if rest.contains('+') {
            let mut parts: Vec<&str> = rest.split('+').map(str::trim).filter(|s| !s.is_empty()).collect();
            if parts.len() >= 2 {
                let last = parts.pop().unwrap();
                parts.sort_unstable();
                parts.push(last);
                return format!("press {}", parts.join("+"));
            }
        }
    }
    trimmed
}

/// Actions that should never be dead-blocked even if a previous attempt didn't change the screen
/// (e.g. typing, saving, copying, waiting, zooming).
pub fn is_exempt_from_dead_block(canonical_key: &str) -> bool {
    canonical_key.starts_with("type ")
        || canonical_key.starts_with("wait")
        || canonical_key.starts_with("zoom")
        || canonical_key == "press ctrl+s"
        || canonical_key == "press ctrl+c"
        || canonical_key == "press ctrl+v"
}

#[derive(Debug, Clone)]
pub struct TurnOutcome {
    pub keys: Vec<String>,
    pub core_keys: Vec<String>,
    pub changed: bool,
    pub refused: bool,
    pub all_skipped: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecoverySignal {
    Continue,
    Hint {
        reason: &'static str,
        why_text: String,
    },
    AbortStuck {
        reason: &'static str,
        why_text: String,
    },
}

#[derive(Debug, Default)]
pub struct RecoverState {
    history: Vec<TurnOutcome>,
    dead: HashSet<String>,
    np_streak: usize,
    skipped_turns: usize,
}

impl RecoverState {
    /// Returns true if `canonical_key` is currently dead-blocked (failed with no
    /// progress previously and the screen has not changed since).
    pub fn blocks(&self, canonical_key: &str) -> bool {
        !is_exempt_from_dead_block(canonical_key) && self.dead.contains(canonical_key)
    }

    pub fn dead_count(&self) -> usize {
        self.dead.len()
    }

    /// Checks for an intra-turn burst of identical lines (e.g. model emitting 10 identical clicks).
    pub fn has_intra_turn_burst(lines: &[String]) -> Option<String> {
        let mut counts = std::collections::HashMap::<String, usize>::new();
        for l in lines {
            let k = canonical_action_key(l);
            if k.is_empty() || k.starts_with("scroll") || k.starts_with("wait") {
                continue;
            }
            let c = counts.entry(k.clone()).or_insert(0);
            *c += 1;
            if *c >= INTRA_TURN_SAME_LINE_LIMIT {
                return Some(k);
            }
        }
        None
    }

    /// Records the outcome of one completed planner step and returns any recovery
    /// hint or stuck-abort decision.
    pub fn record_turn(
        &mut self,
        raw_actions: &[String],
        changed: bool,
        refused: bool,
        all_skipped: bool,
    ) -> RecoverySignal {
        let keys: Vec<String> = raw_actions
            .iter()
            .map(|a| canonical_action_key(a))
            .filter(|k| !k.is_empty())
            .collect();
        // Strip leading `open "..."` wrappers when comparing core action repeats
        let core_keys: Vec<String> = keys
            .iter()
            .skip_while(|k| k.starts_with("open "))
            .cloned()
            .collect();

        if changed {
            self.dead.clear();
            self.np_streak = 0;
            self.skipped_turns = 0;
        } else {
            self.np_streak += 1;
        }

        if all_skipped {
            self.skipped_turns += 1;
            if self.skipped_turns >= SKIPPED_TURNS_LIMIT {
                return RecoverySignal::AbortStuck {
                    reason: "dead_actions_repeated",
                    why_text: "Repeated actions were all blocked because they previously produced zero UI change. Stopping to avoid a loop.".into(),
                };
            }
        } else if !changed {
            self.skipped_turns = 0;
        }

        // Check repeats against prior history BEFORE pushing current turn
        let refused_twice = refused
            && self
                .history
                .last()
                .is_some_and(|prev| prev.refused && prev.keys == keys && !keys.is_empty());

        let repeats_no_progress = !changed
            && !core_keys.is_empty()
            && self
                .history
                .iter()
                .rev()
                .take(3)
                .any(|prev| !prev.changed && prev.core_keys == core_keys);

        let same_three = !keys.is_empty()
            && self.history.len() >= 2
            && self.history[self.history.len() - 1].keys == keys
            && self.history[self.history.len() - 2].keys == keys;

        let abab_oscillation = !keys.is_empty()
            && self.history.len() >= 3
            && self.history[self.history.len() - 2].keys == keys
            && self.history[self.history.len() - 3].keys == self.history[self.history.len() - 1].keys
            && self.history[self.history.len() - 1].keys != keys;

        self.history.push(TurnOutcome {
            keys: keys.clone(),
            core_keys,
            changed,
            refused,
            all_skipped,
        });

        if refused_twice {
            for k in &keys {
                if !is_exempt_from_dead_block(k) {
                    self.dead.insert(k.clone());
                }
            }
            return RecoverySignal::Hint {
                reason: "refused_twice",
                why_text: "That exact action was refused twice in a row. It is now blocked until the screen changes — use an alternative control, menu, or file/shell tool (no destructive workarounds).".into(),
            };
        }

        if self.np_streak >= NO_PROGRESS_TURNS || repeats_no_progress {
            for k in &keys {
                if !is_exempt_from_dead_block(k) {
                    self.dead.insert(k.clone());
                }
            }
            return RecoverySignal::Hint {
                reason: if repeats_no_progress {
                    "repeats_no_progress"
                } else {
                    "no_progress_streak"
                },
                why_text: format!(
                    "The last actions produced zero screen/UIA change and are now blocked until UI state changes. Inspect [Visible UI Controls], try `zoom`, focus the right window first, or switch strategy."
                ),
            };
        }

        if same_three || abab_oscillation {
            return RecoverySignal::Hint {
                reason: if abab_oscillation {
                    "abab_oscillation"
                } else {
                    "same_actions_3x"
                },
                why_text: "Detected a repeating action cycle (A-B-A-B or 3x identical turns). Stop repeating the same sequence and inspect the current screen or report a blocker.".into(),
            };
        }

        RecoverySignal::Continue
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalizes_modifier_order() {
        assert_eq!(
            canonical_action_key("press  Shift+Ctrl+T "),
            canonical_action_key("press ctrl+shift+t")
        );
    }

    #[test]
    fn blocks_dead_actions_after_two_no_progress_turns_and_clears_on_change() {
        let mut r = RecoverState::default();
        let a = vec!["click @\"Save\"".into()];
        assert_eq!(r.record_turn(&a, false, false, false), RecoverySignal::Continue);
        let sig = r.record_turn(&a, false, false, false);
        assert!(matches!(sig, RecoverySignal::Hint { reason: "repeats_no_progress", .. }));
        assert!(r.blocks(&canonical_action_key("click @\"Save\"")));

        // Screen changes -> dead blocklist clears immediately
        assert_eq!(
            r.record_turn(&["click @\"Menu\"".into()], true, false, false),
            RecoverySignal::Continue
        );
        assert!(!r.blocks(&canonical_action_key("click @\"Save\"")));
    }

    #[test]
    fn detects_abab_oscillation() {
        let mut r = RecoverState::default();
        let a = vec!["click @\"Tab A\"".into()];
        let b = vec!["click @\"Tab B\"".into()];
        assert_eq!(r.record_turn(&a, true, false, false), RecoverySignal::Continue);
        assert_eq!(r.record_turn(&b, true, false, false), RecoverySignal::Continue);
        assert_eq!(r.record_turn(&a, true, false, false), RecoverySignal::Continue);
        let sig = r.record_turn(&b, true, false, false);
        assert!(matches!(sig, RecoverySignal::Hint { reason: "abab_oscillation", .. }));
    }

    #[test]
    fn aborts_after_two_fully_skipped_turns() {
        let mut r = RecoverState::default();
        assert_eq!(r.record_turn(&[], false, false, true), RecoverySignal::Continue);
        let sig = r.record_turn(&[], false, false, true);
        assert!(matches!(sig, RecoverySignal::AbortStuck { .. }));
    }
}
