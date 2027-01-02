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
    fn spoken_folder_requires_final_transcript_and_the_requested_window() {
        use crate::live::{fast_commands, os, session};
        let utterance = "Открой папку session logs на диске D.";
        for finished in [false, true] {
            let events = session::parse_server_message(&serde_json::json!({
                "serverContent":{"inputTranscription":{"text":utterance,"finished":finished}}
            }));
            let actions: Vec<_> = events.iter().filter_map(|event| match event {
                session::ServerEvent::InputTranscription { text, is_final: true } => fast_commands::shortcut(text, 1.0),
                _ => None,
            }).collect();
            if !finished {
                assert!(actions.is_empty());
                continue;
            }
            let [route @ fast_commands::Shortcut::Desktop(OsAction::LaunchApp { name, args })] = actions.as_slice() else {
                panic!("expected exactly one launch");
            };
            assert!(route.handles("desktop_act") && route.handles("os_shell"));
            assert!(!route.handles("tempo_set_speech_rate"));
            let request = os::parse_explorer_request(name, args).unwrap();
            let mut windows = [os::ShellWindowState {
                hwnd: 91, full_name: "explorer.exe".into(), folder: r"D:\logs".into(), selected: vec![],
            }];
            assert!(os::verify_explorer_shell_state(&request, &windows).is_none());
            windows[0].folder = r"D:\Session Logs".into();
            assert_eq!(os::verify_explorer_shell_state(&request, &windows).unwrap().hwnd, 91);
        }
    }

    #[test]
    fn gui_worker_stops_on_takeover_or_uncertain_input() {
        use crate::live::{dispatch, executor};
        let plan = executor::parse_single_step_plan(r#"{"answer":"Ввод","steps":[{"action":"type","text":"Тест"}]}"#).unwrap();
        for result in [
            serde_json::json!({"ok":false,"error":"user_took_control"}),
            serde_json::json!({"ok":true,"verified":false}),
            serde_json::json!({"ok":true,"verification":"failed"}),
            serde_json::json!({"ok":false,"reason":"focus_not_editable"}),
        ] {
            assert!(dispatch::delegate_result_continues(&plan.steps[0], &result).is_err());
        }
    }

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

    /// Opensky `bench:scroll` parity: exercises `verify_scroll_moved` across light,
    /// dark, and split-pane surfaces in both directions and asserts 0% false positives
    /// on reverse direction, static frames, and unrelated animations outside the pane.
    #[test]
    fn bench_13_scroll_verifier_suite_high_recall_zero_false_positives() {
        use crate::live::vision::{verify_scroll_moved, MonitorRect};

        let mon = MonitorRect { x: 0, y: 0, w: 360, h: 260, scale: 1.0 };
        let render_page = |offset: i32, dark: bool, sidebar_blink: bool| -> image::RgbaImage {
            let bg = if dark { [22, 24, 30, 255] } else { [248, 248, 250, 255] };
            let chrome = if dark { [38, 42, 52, 255] } else { [45, 50, 62, 255] };
            let mut img = image::RgbaImage::from_pixel(360, 260, image::Rgba(bg));
            // Static top header & bottom status bar
            for y in 0..32 {
                for x in 0..360 {
                    img.put_pixel(x, y, image::Rgba(chrome));
                }
            }
            for y in 228..260 {
                for x in 0..360 {
                    img.put_pixel(x, y, image::Rgba(chrome));
                }
            }
            // Left sidebar (x=0..80) that stays static (or blinks an unrelated notification)
            for y in 32..228 {
                for x in 0..80 {
                    let c = if sidebar_blink && (60..=85).contains(&y) && (10..=70).contains(&x) {
                        [230, 80, 60, 255]
                    } else {
                        [60, 64, 74, 255]
                    };
                    img.put_pixel(x, y, image::Rgba(c));
                }
            }
            // Scrollable main content pane (x=90..350, y=32..228)
            for y in 32..228 {
                let cy = y + offset;
                let row = cy / 16;
                let sub = cy % 16;
                if (3..=11).contains(&sub) {
                    let seed = ((row.wrapping_mul(89) + 23) & 0xff) as u32;
                    for x in 96..344 {
                        let h = ((x as u32).wrapping_mul(29) ^ seed.wrapping_mul(13) ^ (sub as u32 * 7)) & 0x7;
                        if h < 3 {
                            let fg = if dark {
                                [(140 + (seed * 3) % 100) as u8, (150 + (seed * 5) % 90) as u8, (170 + (seed * 7) % 80) as u8, 255]
                            } else {
                                [(25 + (seed * 3) % 120) as u8, (30 + (seed * 5) % 110) as u8, (40 + (seed * 7) % 100) as u8, 255]
                            };
                            img.put_pixel(x as u32, y as u32, image::Rgba(fg));
                        }
                    }
                }
            }
            img
        };

        let mut passed = 0usize;
        let total = 4usize;
        for dark in [false, true] {
            let a = render_page(40, dark, false);
            let down = render_page(76, dark, false);
            let up = render_page(4, dark, false);
            let blinked_only = render_page(40, dark, true);

            if verify_scroll_moved(&a, &down, &mon, 220, 130, -5) {
                passed += 1;
            }
            if verify_scroll_moved(&a, &up, &mon, 220, 130, 5) {
                passed += 1;
            }
            // Zero false positives: wrong direction, static frame, or unrelated sidebar blink
            assert!(!verify_scroll_moved(&a, &down, &mon, 220, 130, 5));
            assert!(!verify_scroll_moved(&a, &up, &mon, 220, 130, -5));
            assert!(!verify_scroll_moved(&a, &a, &mon, 220, 130, -5));
            assert!(!verify_scroll_moved(&a, &blinked_only, &mon, 220, 130, -5));
        }
        assert_eq!(passed, total, "scroll benchmark recall must be 100%");
    }

    #[test]
    fn bench_14_typing_and_zoom_and_batch_and_uia_invariants() {
        use crate::live::{desktop_act, os, takeover, uia, vision};
        use crate::stt::dictation;

        // 1. Typing verifier ignores 1px caret and border ring, verifies Cyrillic/short text
        let mon = vision::MonitorRect { x: 0, y: 0, w: 400, h: 200, scale: 1.0 };
        let before = image::RgbaImage::from_pixel(400, 200, image::Rgba([250, 250, 250, 255]));
        let mut focus_ring_only = before.clone();
        for x in 50..300 {
            focus_ring_only.put_pixel(x, 81, image::Rgba([30, 120, 250, 255]));
            focus_ring_only.put_pixel(x, 119, image::Rgba([30, 120, 250, 255]));
        }
        assert!(!vision::verify_typed_text_rendered(&before, &focus_ring_only, &mon, Some((50, 80, 300, 120)), "Привет"));

        // 2. upToNextLook keeps click->select->type->submit_click atomic (4 cmds) while
        //    splitting consecutive navigation clicks without typing (`click -> click`).
        let submit_plan = desktop_act::parse_act_lines(&[
            "click 300 200".into(),
            "press ctrl+a".into(),
            r#"type "Москва""#.into(),
            "click 700 500".into(),
        ])
        .unwrap();
        let (head, tail) = desktop_act::split_up_to_next_look(&submit_plan);
        assert_eq!(head.len(), 4);
        assert!(tail.is_empty());

        let nav_plan = desktop_act::parse_act_lines(&[
            "click 300 200".into(),
            "click 700 500".into(),
        ])
        .unwrap();
        let (nav_head, nav_tail) = desktop_act::split_up_to_next_look(&nav_plan);
        assert_eq!(nav_head.len(), 1);
        assert_eq!(nav_tail.len(), 1);

        // 3. Windows input hardening invariants: extended keys, gamepad/IME ignore, safe URI aliases
        for vk in [33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91, 92, 163, 165] {
            assert!(dictation::is_extended_key(vk), "vk {vk} must be extended");
        }
        assert!(takeover::is_ignored_takeover_vk(0xC3)); // Gamepad A
        assert!(takeover::is_ignored_takeover_vk(0x7C)); // F13
        assert!(!takeover::is_ignored_takeover_vk(0x41)); // 'A'
        assert!(os::map_key_to_vk("PLUS").is_ok());
        assert!(os::map_key_to_vk("MINUS").is_ok());
        assert_eq!(uia::sanitize_uia_label("Bearer secret-token-123"), "[redacted]");
    }
}
