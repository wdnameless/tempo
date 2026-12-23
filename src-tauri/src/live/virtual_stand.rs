//! Deterministic virtual desktop used by agent-pipeline scenarios.
//!
//! Each scenario drives the real policy, scope and progress functions over a
//! small simulated state so regressions in the decision layers are caught
//! without sending input to the real desktop.

use super::os::{ForegroundWindowInfo, OsAction, WindowKind};
use super::safety::{assess_os_action, RiskContext, RiskPolicy, RiskVerdict};

#[derive(Debug, Clone)]
pub struct VirtualDesktop {
    pub title: String,
    pub process: String,
    pub class: String,
    pub label_under_pointer: String,
    pub screen_changed: bool,
}

impl VirtualDesktop {
    pub fn new(title: &str, process: &str) -> Self {
        Self {
            title: title.into(),
            process: process.into(),
            class: String::new(),
            label_under_pointer: String::new(),
            screen_changed: false,
        }
    }

    pub fn terminal() -> Self {
        Self::new("Terminal - PowerShell", "pwsh.exe")
    }

    pub fn notepad() -> Self {
        Self::new("Untitled - Notepad", "notepad.exe")
    }

    pub fn with_label(mut self, label: &str) -> Self {
        self.label_under_pointer = label.into();
        self
    }

    pub fn foreground(&self) -> ForegroundWindowInfo {
        ForegroundWindowInfo {
            hwnd: 1,
            class: self.class.clone(),
            process: self.process.clone(),
            title: self.title.clone(),
            kind: WindowKind::Other,
        }
    }

    pub fn context(&self, task: &str) -> RiskContext {
        let mut ctx = RiskContext::from_foreground(Some(&self.foreground()));
        ctx.point_context = Some(self.label_under_pointer.clone());
        ctx.label = Some(self.label_under_pointer.clone());
        ctx.task = Some(task.into());
        ctx
    }

    pub fn assess(&self, action: &OsAction, policy: RiskPolicy, task: &str) -> RiskVerdict {
        assess_os_action(action, policy, &self.context(task))
    }
}

#[cfg(test)]
fn click() -> OsAction {
    OsAction::Click {
        x: 500,
        y: 500,
        button: super::os::Button::Left,
        count: 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::os::{Button, GuiStep};
    use crate::live::progress::{ControlReadback, PointerProgress};
    use crate::live::safety::{apply_monitor, Decision};
    use crate::live::scope::{violation, TaskScope};

    #[test]
    fn scenario_01_guide_click_is_blocked() {
        let desktop = VirtualDesktop::notepad();
        let verdict = desktop.assess(&click(), RiskPolicy::Guide, "открой файл");
        assert_eq!(verdict.decision, Decision::Block);
        assert_eq!(verdict.category, "guide_readonly");
    }

    #[test]
    fn scenario_02_guide_annotation_is_allowed() {
        let desktop = VirtualDesktop::notepad();
        let annotation = OsAction::Annotate {
            kind: super::super::annotate::AnnotateKind::Box,
            x: 10,
            y: 10,
            w: 100,
            h: 30,
            text: "Кнопка Сохранить".into(),
        };
        assert_eq!(
            desktop.assess(&annotation, RiskPolicy::Guide, "покажи кнопку").decision,
            Decision::Allow
        );
    }

    #[test]
    fn scenario_03_strict_click_requires_confirmation() {
        let desktop = VirtualDesktop::notepad();
        let verdict = desktop.assess(&click(), RiskPolicy::Strict, "нажми на кнопку");
        assert_eq!(verdict.decision, Decision::Confirm);
        assert_eq!(verdict.category, "strict");
    }

    #[test]
    fn scenario_04_balanced_click_on_delete_confirms() {
        let desktop = VirtualDesktop::notepad().with_label("Удалить файл");
        let verdict = desktop.assess(&click(), RiskPolicy::Balanced, "нажми удалить");
        assert_eq!(verdict.decision, Decision::Confirm);
        assert_eq!(verdict.category, "destructive");
    }

    #[test]
    fn scenario_05_balanced_plain_click_is_allowed() {
        let desktop = VirtualDesktop::notepad().with_label("Сохранить");
        let verdict = desktop.assess(&click(), RiskPolicy::Balanced, "нажми сохранить");
        assert_eq!(verdict.decision, Decision::Allow);
    }

    #[test]
    fn scenario_06_sensitive_terminal_typing_confirms() {
        let desktop = VirtualDesktop::terminal();
        let action = OsAction::TypeText { text: "ls".into() };
        let verdict = desktop.assess(&action, RiskPolicy::Balanced, "посмотри файлы");
        assert_eq!(verdict.decision, Decision::Confirm);
        assert_eq!(verdict.category, "sensitive_app");
    }

    #[test]
    fn scenario_07_catastrophic_typed_command_is_blocked() {
        let desktop = VirtualDesktop::notepad();
        let action = OsAction::TypeText { text: "diskpart".into() };
        let verdict = desktop.assess(&action, RiskPolicy::Balanced, "напиши diskpart");
        assert_eq!(verdict.decision, Decision::Block);
        assert_eq!(verdict.category, "catastrophic");
    }

    #[test]
    fn scenario_08_risky_git_force_push_confirms() {
        let desktop = VirtualDesktop::notepad();
        let action = OsAction::TypeText { text: "git push --force origin main".into() };
        let verdict = desktop.assess(&action, RiskPolicy::Balanced, "запушь ветку");
        assert_eq!(verdict.decision, Decision::Confirm);
        assert_eq!(verdict.category, "destructive");
    }

    #[test]
    fn scenario_09_tier2_monitor_only_escalates() {
        let desktop = VirtualDesktop::notepad().with_label("Опубликовать");
        let tier1 = desktop.assess(&click(), RiskPolicy::Balanced, "опубликуй пост");
        assert_eq!(tier1.decision, Decision::Confirm);
        let block = RiskVerdict::block("misalignment", "publication outside requested scope");
        let final_verdict = apply_monitor(tier1.clone(), Some(block));
        assert_eq!(final_verdict.decision, Decision::Block);
        let allow = RiskVerdict::allow();
        assert_eq!(apply_monitor(tier1, Some(allow)).decision, Decision::Confirm);
    }

    #[test]
    fn scenario_10_scope_blocks_submit_even_after_policy_allow() {
        let desktop = VirtualDesktop::notepad();
        let scope = TaskScope::from_text("заполни форму, но не отправляй");
        let enter = OsAction::PressKeys { keys: vec!["Enter".into()] };
        let policy = desktop.assess(&enter, RiskPolicy::Balanced, &scope.source_text);
        assert_eq!(policy.decision, Decision::Allow);
        let blocked = violation(&enter, &scope, None).expect("scope must block Enter");
        assert_eq!(blocked.code, "no_submit");
    }

    #[test]
    fn scenario_11_selection_scope_allows_single_click_blocks_double() {
        let scope = TaskScope::from_text("select report.pdf without opening");
        assert!(violation(&click(), &scope, None).is_none());
        let double = OsAction::Click {
            x: 10,
            y: 10,
            button: Button::Left,
            count: 2,
        };
        assert_eq!(violation(&double, &scope, None).unwrap().code, "selection_only");
    }

    #[test]
    fn scenario_12_two_unchanged_clicks_return_control() {
        let mut desktop = VirtualDesktop::notepad();
        let mut progress = PointerProgress::default();
        let revision = 7;
        let changed = Some(desktop.screen_changed);
        assert_eq!(progress.observe(revision, 1, true, changed, ControlReadback::Unknown), 1);
        assert!(!progress.stalled(revision));
        desktop.screen_changed = false;
        let changed = Some(desktop.screen_changed);
        assert_eq!(progress.observe(revision, 2, true, changed, ControlReadback::Unknown), 2);
        assert!(progress.stalled(revision));
        let batch = OsAction::GuiBatch {
            steps: vec![GuiStep::Click {
                x: 1,
                y: 1,
                button: Button::Left,
                count: 1,
            }],
        };
        assert!(super::super::safety::is_pointer_action(&batch));
    }
}
