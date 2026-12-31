//! Deterministic model-free `done` contradiction checks & action ledger.
//!
//! Ported from Freefall v0.6.0 `src/freefall/brain/done_proof.py` + `done_state.py`.
//! Runs zero-cost structural checks against the run's action ledger and post-action
//! UIA snapshot before accepting a planner's `done` claim, allowing the planner to
//! be bounced back with exact diagnostic feedback instead of reporting a false done.

use super::uia::UiaTreeSnapshot;

/// One recorded mutating GUI/desktop action during a Smart Planner run.
#[derive(Debug, Clone)]
pub struct ActionRecord {
    pub step_idx: usize,
    pub verb: String,
    pub target: Option<String>,
    pub typed_text: Option<String>,
    pub keys: Vec<String>,
    pub ok: bool,
    pub verified: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DoneVeto {
    pub code: &'static str,
    pub reason: String,
    pub fix_hint: String,
}

fn lower_has_any(haystack: &str, needles: &[&str]) -> bool {
    let low = haystack.to_lowercase();
    needles.iter().any(|n| low.contains(n))
}

fn is_enter_or_submit_keys(keys: &[String]) -> bool {
    keys.iter().any(|k| {
        let u = k.trim().to_ascii_uppercase();
        matches!(u.as_str(), "ENTER" | "RETURN" | "CTRL+ENTER" | "CTRL+RETURN")
    })
}

fn is_save_chord(keys: &[String]) -> bool {
    let norm: Vec<String> = keys
        .iter()
        .map(|k| k.trim().to_ascii_uppercase())
        .collect();
    norm.iter().any(|k| k == "CTRL+S")
        || (norm.iter().any(|k| k == "CTRL") && norm.iter().any(|k| k == "S"))
}

fn is_address_bar_chord(keys: &[String]) -> bool {
    let norm: Vec<String> = keys
        .iter()
        .map(|k| k.trim().to_ascii_uppercase())
        .collect();
    norm.iter().any(|k| k == "CTRL+L" || k == "ALT+D")
        || (norm.iter().any(|k| k == "CTRL") && norm.iter().any(|k| k == "L"))
}

/// Checks whether a planner's `done` summary admits failure ("не удалось", "failed", "couldn't").
pub fn summary_admits_failure(summary: &str) -> bool {
    lower_has_any(
        summary,
        &[
            "не удалось",
            "не получилось",
            "не смог",
            "не смогла",
            "не найдено",
            "не найден",
            "ошибка",
            "прерван",
            "не сохранен",
            "не сохранён",
            "couldn't",
            "could not",
            "failed to",
            "unable to",
            "not found",
            "not saved",
            "did not work",
            "cannot complete",
        ],
    )
}

/// Detects goal intent to turn a setting/checkbox ON (`Some(true)`) or OFF (`Some(false)`).
pub fn goal_toggle_intent(goal: &str) -> Option<bool> {
    let g = goal.to_lowercase();
    let wants_on = lower_has_any(
        &g,
        &[
            "turn on",
            "enable ",
            "switch on",
            "check ",
            "включи ",
            "включить ",
            "активируй ",
            "поставь галочку",
        ],
    );
    let wants_off = lower_has_any(
        &g,
        &[
            "turn off",
            "disable ",
            "switch off",
            "uncheck ",
            "выключи ",
            "выключить ",
            "отключи ",
            "отключить ",
            "сними галочку",
        ],
    );
    match (wants_on, wants_off) {
        (true, false) => Some(true),
        (false, true) => Some(false),
        _ => None,
    }
}

/// Runs all deterministic model-free contradiction checks against the recorded
/// actions, before/after UIA snapshots, and the planner's claimed `done` summary.
pub fn check_done_contradictions(
    goal: &str,
    records: &[ActionRecord],
    uia_before: Option<&UiaTreeSnapshot>,
    uia_after: Option<&UiaTreeSnapshot>,
    summary: &str,
) -> Option<DoneVeto> {
    // 1. Planner's own summary admits failure while claiming ok: true
    if summary_admits_failure(summary) {
        return Some(DoneVeto {
            code: "admits_failure",
            reason: "Summary admits the task failed or was incomplete while claiming ok=true.".into(),
            fix_hint: "Either finish the missing step or return done with ok=false.".into(),
        });
    }

    // 2. Address bar typed after Ctrl+L with no Enter submitted afterwards
    if let Some(ctrl_l_pos) = records
        .iter()
        .rposition(|r| r.verb == "press" && is_address_bar_chord(&r.keys))
    {
        let typed_after = records[ctrl_l_pos + 1..]
            .iter()
            .position(|r| r.verb == "type");
        if let Some(rel_type) = typed_after {
            let abs_type = ctrl_l_pos + 1 + rel_type;
            let submitted = records[abs_type + 1..]
                .iter()
                .any(|r| r.verb == "press" && is_enter_or_submit_keys(&r.keys));
            if !submitted {
                return Some(DoneVeto {
                    code: "address_not_submitted",
                    reason: "Text was typed into the address bar after Ctrl+L, but Enter was never pressed.".into(),
                    fix_hint: "Press Enter (`press enter`) and verify the page navigated.".into(),
                });
            }
        }
    }

    // 3. Search / send / rename task typed text as the last action with no Enter or submit click
    let goal_wants_submit = lower_has_any(
        goal,
        &[
            "search",
            "найди",
            "поищи",
            "send",
            "отправ",
            "navigate",
            "перейди",
            "rename",
            "переименуй",
            "create folder",
            "создай папку",
        ],
    );
    if goal_wants_submit {
        if let Some(last_type_pos) = records.iter().rposition(|r| r.verb == "type") {
            let has_commit_after = records[last_type_pos + 1..].iter().any(|r| {
                (r.verb == "press" && is_enter_or_submit_keys(&r.keys))
                    || r.verb == "click"
            });
            if !has_commit_after {
                return Some(DoneVeto {
                    code: "unsent_text",
                    reason: "Typed text for a search/send/rename goal without pressing Enter or clicking a submit button.".into(),
                    fix_hint: "Press Enter or click the Search/Send/Confirm button to submit.".into(),
                });
            }
        }
    }

    // 4. Save goal with no Ctrl+S or Save button click, OR window title still shows dirty `*`
    let goal_wants_save = lower_has_any(goal, &["save", "сохран"]);
    if goal_wants_save {
        let saved_action = records.iter().any(|r| {
            (r.verb == "press" && is_save_chord(&r.keys))
                || (r.verb == "click"
                    && r.target.as_deref().is_some_and(|t| {
                        let tl = t.to_lowercase();
                        tl.contains("save") || tl.contains("сохран")
                    }))
        });
        if !saved_action && !records.is_empty() {
            return Some(DoneVeto {
                code: "unsaved_document",
                reason: "The goal asks to save, but neither Ctrl+S nor a Save button was triggered.".into(),
                fix_hint: "Press Ctrl+S or click Save, then confirm the file is saved.".into(),
            });
        }
        if let Some(after) = uia_after {
            let t = after.window_title.trim();
            if t.starts_with('*') || t.ends_with('*') || t.contains("● ") {
                return Some(DoneVeto {
                    code: "editor_still_dirty",
                    reason: format!("Window title \"{t}\" still has an unsaved/dirty marker."),
                    fix_hint: "Press Ctrl+S (or confirm the Save dialog) so the dirty marker clears.".into(),
                });
            }
        }
    }

    // 5. Even number of identical clicks on a CheckBox/Switch target (toggled it back!)
    if let Some(after) = uia_after {
        for c in &after.controls {
            if matches!(c.control_type.as_str(), "CheckBox" | "Button") && c.control_state.is_some()
            {
                let name_low = c.name.to_lowercase();
                if name_low.is_empty() {
                    continue;
                }
                let hits = records
                    .iter()
                    .filter(|r| {
                        r.verb == "click"
                            && r.ok
                            && r.target
                                .as_deref()
                                .is_some_and(|t| t.to_lowercase() == name_low)
                    })
                    .count();
                if hits >= 2 && hits % 2 == 0 {
                    if let Some(want) = goal_toggle_intent(goal) {
                        if c.control_state == Some(!want) {
                            return Some(DoneVeto {
                                code: "even_toggle_presses",
                                reason: format!(
                                    "Control \"{}\" was clicked {hits} times and is still {}.",
                                    c.name,
                                    if want { "off" } else { "on" }
                                ),
                                fix_hint: format!(
                                    "Click \"{}\" once more to set it {}.",
                                    c.name,
                                    if want { "on" } else { "off" }
                                ),
                            });
                        }
                    }
                }
                // Single-click toggle mismatch against explicit goal intent
                if hits >= 1 {
                    if let Some(want) = goal_toggle_intent(goal) {
                        if c.control_state == Some(!want) {
                            return Some(DoneVeto {
                                code: "toggle_against_goal",
                                reason: format!(
                                    "Control \"{}\" reads {} instead of requested {}.",
                                    c.name,
                                    if want { "unchecked/off" } else { "checked/on" },
                                    if want { "checked/on" } else { "unchecked/off" }
                                ),
                                fix_hint: format!("Toggle \"{}\" to the requested state.", c.name),
                            });
                        }
                    }
                }
            }
        }
    }

    // 6. Glued or doubled text in focused single-line Edit control
    if let (Some(last_type), Some(after)) = (
        records
            .iter()
            .rev()
            .find(|r| r.verb == "type" && r.typed_text.as_deref().is_some_and(|t| t.trim().len() >= 3)),
        uia_after,
    ) {
        let typed = last_type.typed_text.as_deref().unwrap_or("").trim();
        if let Some(focused) = after
            .controls
            .iter()
            .find(|c| c.has_keyboard_focus && c.is_editable && !c.is_password && c.control_type == "Edit")
        {
            if let Some(val) = focused.value.as_deref() {
                let doubled = format!("{typed}{typed}");
                if val.contains(&doubled) {
                    return Some(DoneVeto {
                        code: "doubled_text",
                        reason: format!("Focused field \"{}\" contains doubled typed text.", focused.name),
                        fix_hint: "Select all (Ctrl+A), replace with the single intended value, and verify.".into(),
                    });
                }
            }
        }
    }

    // 7. New modal commit button (OK/Save/Apply/Create/Сохранить/Применить) appeared after run started and was never clicked
    if let (Some(before), Some(after)) = (uia_before, uia_after) {
        const COMMIT_BUTTONS: &[&str] = &[
            "save",
            "ok",
            "apply",
            "confirm",
            "create",
            "сохранить",
            "применить",
            "подтвердить",
            "создать",
        ];
        for c in &after.controls {
            if c.control_type != "Button" || !c.is_enabled || !c.in_modal_or_menu {
                continue;
            }
            let low = c.name.trim().to_lowercase();
            if !COMMIT_BUTTONS.contains(&low.as_str()) {
                continue;
            }
            let existed_before = before
                .controls
                .iter()
                .any(|b| b.control_type == "Button" && b.name.trim().to_lowercase() == low);
            let was_clicked = records.iter().any(|r| {
                r.verb == "click"
                    && r.target
                        .as_deref()
                        .is_some_and(|t| t.trim().to_lowercase() == low)
            });
            if !existed_before && !was_clicked {
                return Some(DoneVeto {
                    code: "unpressed_commit_button",
                    reason: format!(
                        "A confirmation/save modal button \"{}\" is still open and unpressed.",
                        c.name
                    ),
                    fix_hint: format!("Click @\"{}\" (or confirm if risky) to commit the dialog.", c.name),
                });
            }
        }
    }

    None
}

/// Rewrites a falsely optimistic `done` summary when a contradiction persisted
/// until the planner's step budget ran out.
pub fn honest_not_done_summary(veto: &DoneVeto) -> String {
    format!("Не подтверждено ({}): {}", veto.code, veto.reason)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::uia::UiaControlNode;
    use crate::live::vision::MonitorRect;

    fn snap_with(title: &str, controls: Vec<UiaControlNode>) -> UiaTreeSnapshot {
        UiaTreeSnapshot {
            window_title: title.into(),
            count: controls.len(),
            truncated: false,
            elapsed_ms: 5,
            monitor: MonitorRect {
                x: 0,
                y: 0,
                w: 1920,
                h: 1080,
                scale: 1.0,
            },
            controls,
        }
    }

    fn ctrl(name: &str, ct: &str) -> UiaControlNode {
        UiaControlNode {
            name: name.into(),
            control_type: ct.into(),
            automation_id: String::new(),
            help_text: String::new(),
            labeled_by: String::new(),
            value: None,
            is_enabled: true,
            is_editable: ct == "Edit",
            is_password: false,
            x: 100,
            y: 100,
            w: 80,
            h: 30,
            phys_x: 100,
            phys_y: 100,
            phys_left: 60,
            phys_top: 85,
            phys_right: 140,
            phys_bottom: 115,
            has_keyboard_focus: false,
            activated_via_uia: false,
            control_state: None,
            dialog_context: None,
            in_modal_or_menu: false,
        }
    }

    #[test]
    fn vetoes_address_bar_typed_without_enter() {
        let recs = vec![
            ActionRecord {
                step_idx: 1,
                verb: "press".into(),
                target: None,
                typed_text: None,
                keys: vec!["CTRL".into(), "L".into()],
                ok: true,
                verified: true,
            },
            ActionRecord {
                step_idx: 1,
                verb: "type".into(),
                target: None,
                typed_text: Some("github.com".into()),
                keys: vec![],
                ok: true,
                verified: true,
            },
        ];
        let v = check_done_contradictions("open github.com", &recs, None, None, "Opened").unwrap();
        assert_eq!(v.code, "address_not_submitted");
    }

    #[test]
    fn vetoes_toggle_opposite_of_goal() {
        let mut cb = ctrl("Dark mode", "CheckBox");
        cb.control_state = Some(false);
        let after = snap_with("Settings", vec![cb]);
        let recs = vec![ActionRecord {
            step_idx: 1,
            verb: "click".into(),
            target: Some("Dark mode".into()),
            typed_text: None,
            keys: vec![],
            ok: true,
            verified: true,
        }];
        let v = check_done_contradictions("turn on Dark mode", &recs, None, Some(&after), "Done").unwrap();
        assert_eq!(v.code, "toggle_against_goal");
    }

    #[test]
    fn vetoes_doubled_text_and_dirty_editor_title() {
        let mut ed = ctrl("Filename", "Edit");
        ed.has_keyboard_focus = true;
        ed.value = Some("report.mdreport.md".into());
        let after = snap_with("*notes.md - Notepad", vec![ed]);
        let recs = vec![ActionRecord {
            step_idx: 1,
            verb: "type".into(),
            target: None,
            typed_text: Some("report.md".into()),
            keys: vec![],
            ok: true,
            verified: true,
        }];
        let v = check_done_contradictions("type report.md", &recs, None, Some(&after), "Typed").unwrap();
        assert_eq!(v.code, "doubled_text");

        let v_save = check_done_contradictions(
            "save notes.md",
            &[ActionRecord {
                step_idx: 2,
                verb: "press".into(),
                target: None,
                typed_text: None,
                keys: vec!["CTRL".into(), "S".into()],
                ok: true,
                verified: true,
            }],
            None,
            Some(&after),
            "Saved",
        )
        .unwrap();
        assert_eq!(v_save.code, "editor_still_dirty");
    }
}
