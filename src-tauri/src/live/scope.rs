//! Per-request scope parsed from the user's spoken or typed instruction.
//!
//! The semantic safety policy asks "is this action risky?". The scope asks
//! "did the user actually ask for this?" — e.g. "select without opening",
//! "do not submit", "only show me where". An explicit constraint from the
//! current request wins over an eager model proposal.

use serde::{Deserialize, Serialize};

use super::os::{GuiStep, OsAction};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskScope {
    pub read_only: bool,
    pub no_submit: bool,
    pub no_enter: bool,
    pub selection_only: bool,
    pub source_text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopeViolation {
    pub code: String,
    pub hint: String,
}

impl ScopeViolation {
    fn new(code: &str, hint: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            hint: hint.into(),
        }
    }
}

fn lower(text: &str) -> String {
    text.trim().to_lowercase()
}

fn contains_any(text: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| text.contains(n))
}

fn has_any_word(text: &str, words: &[&str]) -> bool {
    text.split(|c: char| !c.is_alphanumeric())
        .any(|token| words.contains(&token))
}

const SELECT_VERBS: &[&str] = &[
    "select",
    "выдели",
    "выделите",
    "выбери",
    "выберите",
    "отметь",
    "отметьте",
];

const NO_OPEN_PHRASES: &[&str] = &[
    "without opening",
    "without open",
    "but don't open",
    "do not open",
    "don't open",
    "only select",
    "just select",
    "не открывая",
    "без открытия",
    "не открывай",
    "не открывайте",
    "только выдели",
    "только выбери",
    "лишь выдели",
    "лишь выбери",
];

const READ_ONLY_PHRASES: &[&str] = &[
    "only show",
    "just show",
    "show me where",
    "point out",
    "point to",
    "only point",
    "just highlight",
    "only highlight",
    "read only",
    "read-only",
    "do not click",
    "don't click",
    "do not type",
    "don't type",
    "do not press",
    "don't press",
    "do not act",
    "don't act",
    "just tell me",
    "только покажи",
    "просто покажи",
    "покажи где",
    "покажи, где",
    "только укажи",
    "только подсвети",
    "подсвети",
    "только объясни",
    "не нажимай",
    "не нажимайте",
    "не кликай",
    "не кликайте",
    "не вводи",
    "не печатай",
    "не трогай",
    "ничего не нажимай",
    "без действий",
];

const NO_SUBMIT_PHRASES: &[&str] = &[
    "do not submit",
    "don't submit",
    "never submit",
    "without submitting",
    "do not send",
    "don't send",
    "never send",
    "не отправляй",
    "не отправляйте",
    "не отправлять",
    "без отправки",
    "не подтверждай",
    "не подтверждайте",
    "не нажимай кнопку отправить",
    "не жми отправить",
];

const NO_ENTER_PHRASES: &[&str] = &[
    "do not press enter",
    "don't press enter",
    "do not hit enter",
    "don't hit enter",
    "without pressing enter",
    "no enter",
    "не нажимай enter",
    "не нажимай энтер",
    "не жми enter",
    "не жми энтер",
    "без enter",
    "без энтера",
    "без нажатия enter",
    "не нажимай клавишу enter",
];

const IMPERATIVE_ONE_WORD: &[&str] = &[
    "click",
    "open",
    "type",
    "press",
    "select",
    "scroll",
    "launch",
    "start",
    "find",
    "нажми",
    "нажмите",
    "открой",
    "откройте",
    "напиши",
    "напечатай",
    "введи",
    "выбери",
    "выдели",
    "запусти",
    "найди",
];

const DANGLING_TAILS: &[&str] = &[
    "and",
    "then",
    "or",
    "и",
    "а",
    "затем",
    "потом",
    "или",
    "но",
    "to",
    "in",
    "on",
    "with",
    "в",
    "на",
    "с",
];

const SUBMIT_LABELS: &[&str] = &[
    "send",
    "submit",
    "publish",
    "post",
    "reply",
    "отправить",
    "отправ",
    "опубликовать",
    "опублик",
    "поделиться",
    "ответить",
];

impl TaskScope {
    pub fn from_text(text: &str) -> Self {
        let t = lower(text);
        let read_only = contains_any(&t, READ_ONLY_PHRASES);
        let no_submit = contains_any(&t, NO_SUBMIT_PHRASES);
        let no_enter = no_submit || contains_any(&t, NO_ENTER_PHRASES);
        let select_verb = SELECT_VERBS.iter().any(|v| has_any_word(&t, &[v]))
            || contains_any(&t, &["выдели", "выбери", "отметь"]);
        let no_open = contains_any(&t, NO_OPEN_PHRASES);
        let selection_only = select_verb && no_open;
        Self {
            read_only,
            no_submit,
            no_enter: no_enter || read_only,
            selection_only,
            source_text: text.chars().take(500).collect(),
        }
    }

    pub fn active(&self) -> bool {
        self.read_only || self.no_submit || self.no_enter || self.selection_only
    }

    pub fn instructions(&self) -> String {
        let mut parts: Vec<&str> = Vec::new();
        if self.read_only {
            parts.push("read-only: show or annotate only, never send desktop input");
        }
        if self.no_submit || self.no_enter {
            parts.push("do not submit and do not press Enter");
        }
        if self.selection_only {
            parts.push("select the item only, do not open or double-click it");
        }
        parts.join("; ")
    }

    /// True when a fresh instruction explicitly releases the previous
    /// constraint (a new request without the constraint starts a new scope).
    pub fn merge_from(&mut self, text: &str) {
        let next = Self::from_text(text);
        if next.active() || !next.source_text.trim().is_empty() {
            *self = next;
        }
    }
}

/// Drops a transcript that ended mid-command instead of sending a truncated
/// imperative to the model. Returns a stable reason for logs/HUD review.
pub fn hold_reason(text: &str) -> Option<&'static str> {
    let t = text.trim().trim_matches(|c: char| ".,!?;:…—-\"".contains(c));
    if t.is_empty() {
        return Some("empty_transcript");
    }
    let lower = t.to_lowercase();
    let raw_ends_with_punctuation = text.trim_end().ends_with(':') || text.trim_end().ends_with('—');
    if raw_ends_with_punctuation {
        return Some("dangling_prefix");
    }
    let words: Vec<&str> = lower.split_whitespace().collect();
    let last = words.last().copied().unwrap_or("");
    if words.len() == 1 && IMPERATIVE_ONE_WORD.contains(&last) {
        return Some("missing_target");
    }
    if matches!(
        lower.as_str(),
        "click on" | "press on" | "type in" | "open in" | "go to" | "нажми на" | "кликни по"
    ) {
        return Some("missing_target");
    }
    if DANGLING_TAILS.contains(&last) {
        return Some("dangling_conjunction");
    }
    None
}

fn keys_press_enter(keys: &[String]) -> bool {
    keys.iter().any(|k| {
        let n = super::os::normalize_key(k);
        n == "ENTER" || n == "CTRL+J" || n == "CTRL+M"
    })
}

fn gui_step_presses_enter(step: &GuiStep) -> bool {
    matches!(step, GuiStep::Press { keys } if keys_press_enter(keys))
}

fn gui_step_types_newline(step: &GuiStep) -> bool {
    matches!(step, GuiStep::Type { text } if text.contains('\n') || text.contains('\r'))
}

fn gui_step_opens_item(step: &GuiStep) -> bool {
    match step {
        GuiStep::DoubleClick { .. } => true,
        GuiStep::Click { count, .. } => *count >= 2,
        GuiStep::ClickPhysical { count, .. } => *count >= 2,
        _ => false,
    }
}

fn action_presses_enter(action: &OsAction) -> bool {
    match action {
        OsAction::PressKeys { keys } => keys_press_enter(keys),
        OsAction::GuiBatch { steps } => steps.iter().any(gui_step_presses_enter),
        _ => false,
    }
}

fn action_opens_item(action: &OsAction) -> bool {
    match action {
        OsAction::LaunchApp { .. } => true,
        OsAction::GuiBatch { steps } => steps.iter().any(gui_step_opens_item),
        OsAction::Click { count, .. } => *count >= 2,
        OsAction::ClickPhysical { count, .. } => *count >= 2,
        _ => false,
    }
}

fn action_double_clicks(action: &OsAction) -> bool {
    match action {
        OsAction::Click { count, .. } => *count >= 2,
        OsAction::ClickPhysical { count, .. } => *count >= 2,
        OsAction::GuiBatch { steps } => steps.iter().any(gui_step_opens_item),
        _ => false,
    }
}

fn action_types_newline(action: &OsAction) -> bool {
    match action {
        OsAction::TypeText { text } => text.contains('\n') || text.contains('\r'),
        OsAction::GuiBatch { steps } => steps.iter().any(gui_step_types_newline),
        _ => false,
    }
}

pub fn violation(
    action: &OsAction,
    scope: &TaskScope,
    context_label: Option<&str>,
) -> Option<ScopeViolation> {
    if !scope.active() {
        return None;
    }
    if scope.read_only && super::safety::is_mutating(action) {
        return Some(ScopeViolation::new(
            "read_only",
            "The request asked to show or explain only; mutating desktop input is blocked in this scope.",
        ));
    }
    if scope.no_submit || scope.no_enter {
        let label_hits_submit = context_label
            .map(|l| contains_any(&lower(l), SUBMIT_LABELS))
            .unwrap_or(false);
        if action_presses_enter(action) || action_types_newline(action) || label_hits_submit {
            return Some(ScopeViolation::new(
                "no_submit",
                "The request explicitly said not to submit; pressing Enter, typing a newline or clicking a submit control is blocked.",
            ));
        }
    }
    if scope.selection_only && (action_double_clicks(action) || action_presses_enter(action) || action_opens_item(action)) {
        return Some(ScopeViolation::new(
            "selection_only",
            "The request asked to select without opening; double-click, Enter and app launch are blocked.",
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::os::Button;

    #[test]
    fn parses_english_constraints() {
        let scope = TaskScope::from_text("Select report.pdf without opening it, do not submit");
        assert!(scope.selection_only);
        assert!(scope.no_submit);
        assert!(scope.no_enter);
        assert!(!scope.read_only);
    }

    #[test]
    fn parses_russian_constraints() {
        let scope = TaskScope::from_text("Только покажи, где кнопка, и не отправляй форму");
        assert!(scope.read_only);
        assert!(scope.no_submit);
        assert!(scope.no_enter);
        let select = TaskScope::from_text("Выдели файл отчёт.docx, не открывая его");
        assert!(select.selection_only);
    }

    #[test]
    fn enter_blocked_when_no_submit() {
        let scope = TaskScope::from_text("fill the form but do not submit");
        let enter = OsAction::PressKeys { keys: vec!["Enter".into()] };
        let v = violation(&enter, &scope, None).unwrap();
        assert_eq!(v.code, "no_submit");
        let typed = OsAction::TypeText { text: "hello\n".into() };
        assert_eq!(violation(&typed, &scope, None).unwrap().code, "no_submit");
        let click = OsAction::Click { x: 1, y: 1, button: Button::Left, count: 1 };
        assert!(violation(&click, &scope, Some("Send message")).is_some());
        assert!(violation(&click, &scope, Some("Прикрепить файл")).is_none());
    }

    #[test]
    fn selection_only_blocks_opening() {
        let scope = TaskScope::from_text("select the picture without opening");
        let dbl = OsAction::Click { x: 1, y: 1, button: Button::Left, count: 2 };
        assert_eq!(violation(&dbl, &scope, None).unwrap().code, "selection_only");
        let single = OsAction::Click { x: 1, y: 1, button: Button::Left, count: 1 };
        assert!(violation(&single, &scope, None).is_none());
        let launch = OsAction::LaunchApp { name: "notepad".into(), args: vec![] };
        assert_eq!(violation(&launch, &scope, None).unwrap().code, "selection_only");
    }

    #[test]
    fn read_only_blocks_mutation_but_not_annotations() {
        let scope = TaskScope::from_text("Just show me where the Save button is, don't click");
        let click = OsAction::Click { x: 1, y: 1, button: Button::Left, count: 1 };
        assert_eq!(violation(&click, &scope, None).unwrap().code, "read_only");
        let annotation = OsAction::Annotate {
            kind: crate::live::annotate::AnnotateKind::Box,
            x: 1,
            y: 1,
            w: 10,
            h: 10,
            text: "Save".into(),
        };
        assert!(violation(&annotation, &scope, None).is_none());
    }

    #[test]
    fn unconstrained_request_does_not_block() {
        let scope = TaskScope::from_text("open notepad and type hello");
        assert!(!scope.active());
        let launch = OsAction::LaunchApp { name: "notepad".into(), args: vec![] };
        assert!(violation(&launch, &scope, None).is_none());
    }

    #[test]
    fn holds_truncated_transcripts() {
        assert_eq!(hold_reason("click"), Some("missing_target"));
        assert_eq!(hold_reason("open and"), Some("dangling_conjunction"));
        assert_eq!(hold_reason("нажми на"), Some("missing_target"));
        assert_eq!(hold_reason("type:"), Some("dangling_prefix"));
        assert_eq!(hold_reason("open notepad and type hello"), None);
    }
}
