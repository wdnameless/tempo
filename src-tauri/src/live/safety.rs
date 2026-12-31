//! Semantic safety policy for computer control.
//!
//! Complements the coarse `os::classify_action` gate: this module judges what
//! a concrete action means in its window/context (destructive, external,
//! financial, system), enforces read-only Guide mode at the action level, and
//! lets a tier-2 monitor tighten (never relax) the deterministic verdict.

use serde::{Deserialize, Serialize};

use super::os::{ForegroundWindowInfo, GuiStep, OsAction, WindowAction};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum RiskPolicy {
    Guide,
    Strict,
    #[default]
    Balanced,
    Permissive,
}

impl RiskPolicy {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "guide" => Ok(Self::Guide),
            "strict" => Ok(Self::Strict),
            "balanced" => Ok(Self::Balanced),
            "permissive" => Ok(Self::Permissive),
            other => Err(format!("unknown_risk_policy: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Allow,
    Confirm,
    Block,
}

impl Decision {
    pub fn rank(self) -> u8 {
        match self {
            Self::Allow => 0,
            Self::Confirm => 1,
            Self::Block => 2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RiskVerdict {
    pub decision: Decision,
    pub category: String,
    pub reason: String,
    /// Freefall `always_ask` invariant: when true, confirmation CANNOT be bypassed
    /// by `RiskPolicy::Permissive` or `auto_approve` (e.g. password fields, OS UAC
    /// permission prompts, payment controls, quit chords).
    #[serde(default)]
    pub force_confirm: bool,
}

impl RiskVerdict {
    pub fn allow() -> Self {
        Self {
            decision: Decision::Allow,
            category: "benign".into(),
            reason: String::new(),
            force_confirm: false,
        }
    }

    pub fn confirm(category: &str, reason: impl Into<String>) -> Self {
        Self {
            decision: Decision::Confirm,
            category: category.into(),
            reason: reason.into(),
            force_confirm: false,
        }
    }

    pub fn force_confirm(category: &str, reason: impl Into<String>) -> Self {
        Self {
            decision: Decision::Confirm,
            category: category.into(),
            reason: reason.into(),
            force_confirm: true,
        }
    }

    pub fn block(category: &str, reason: impl Into<String>) -> Self {
        Self {
            decision: Decision::Block,
            category: category.into(),
            reason: reason.into(),
            force_confirm: false,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct RiskContext {
    pub point_context: Option<String>,
    pub label: Option<String>,
    pub active_window: Option<String>,
    pub task: Option<String>,
    /// Dialog title/body inherited from enclosing `#32770` / modal UIA dialog.
    pub dialog_context: Option<String>,
    /// True when the currently focused UIA element is a password/credential input.
    pub focused_is_password: bool,
    /// True when the currently focused UIA element is editable text (`Edit`/`Document`).
    pub focused_is_editable: Option<bool>,
}

impl RiskContext {
    pub fn from_foreground(fg: Option<&ForegroundWindowInfo>) -> Self {
        let active_window = fg.map(|f| {
            let title = f.title.trim();
            let process = f.process.trim();
            if title.is_empty() {
                process.to_string()
            } else if process.is_empty() {
                title.to_string()
            } else {
                format!("{title} {process}")
            }
        });
        Self {
            active_window,
            ..Self::default()
        }
    }
}

const SENSITIVE_WINDOW_PATTERNS: &[&str] = &[
    "1password",
    "bitwarden",
    "dashlane",
    "lastpass",
    "nordpass",
    "proton pass",
    "keychain",
    "keepass",
    "passwords",
    "credential manager",
    "terminal",
    "iterm",
    "warp",
    "kitty",
    "wezterm",
    "ghostty",
    "alacritty",
    "powershell",
    "pwsh",
    "cmd.exe",
    "command prompt",
    "windows terminal",
    "wsl",
    "system settings",
    "system preferences",
    "regedit",
    "uac",
    "пароли",
    "терминал",
    "системные настройки",
    "реестр",
    "диспетчер учетных данных",
];

const DESTRUCTIVE_WORDS: &[&str] = &[
    "delete",
    "remove",
    "erase",
    "wipe",
    "trash",
    "format",
    "overwrite",
    "uninstall",
    "reset",
    "clear all",
    "destroy",
    "discard",
    "don't save",
    "do not save",
    "close without saving",
    "удал",
    "стереть",
    "очист",
    "форматир",
    "переустанов",
    "сброс",
    "уничтож",
    "не сохран",
    "без сохранен",
];

const EXTERNAL_WORDS: &[&str] = &[
    "send",
    "submit",
    "post",
    "publish",
    "email",
    "e-mail",
    "share",
    "reply",
    "comment",
    "tweet",
    "invite",
    "apply",
    "отправ",
    "опублик",
    "поделит",
    "ответ",
    "коммент",
    "приглас",
    "подать заявк",
];

const FINANCIAL_WORDS: &[&str] = &[
    "pay",
    "payment",
    "purchase",
    "buy",
    "checkout",
    "order",
    "transfer",
    "wire",
    "subscribe",
    "donate",
    "bid",
    "оплат",
    "купить",
    "заказ",
    "перевест",
    "перевод",
    "подпис",
    "пожертв",
    "ставк",
];

const SYSTEM_WORDS: &[&str] = &[
    "shutdown",
    "shut down",
    "restart",
    "reboot",
    "sleep",
    "log out",
    "logout",
    "lock screen",
    "lock",
    "install",
    "grant access",
    "permission",
    "kill process",
    "выключ",
    "перезагруз",
    "заблокир",
    "блокировк",
    "установ",
    "разрешен",
    "доступ",
    "завершить процесс",
];

fn contains_any(text: &str, needles: &[&str]) -> bool {
    let lower = text.to_lowercase();
    needles.iter().any(|n| lower.contains(n))
}

fn collapsed_lower(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn is_sensitive_window(active_window: &str) -> bool {
    contains_any(active_window, SENSITIVE_WINDOW_PATTERNS)
}

pub fn is_catastrophic_command(command: &str) -> bool {
    if super::safety_deny::hard_deny_reason(command).is_some() {
        return true;
    }
    let c = collapsed_lower(command);
    let drive_format = c.contains("format c:") || c.contains("format d:") || c.contains("format e:");
    let root_rm = c.contains("rm -rf /") || c.contains("rm -fr /");
    let fork_bomb = c.replace(' ', "").contains(":(){:|:&};:");
    let shutdown = c.contains("shutdown /s")
        || c.contains("shutdown -h")
        || c.contains("shutdown -p")
        || c.contains("shutdown now");
    let sql = c.contains("drop database") || c.contains("drop table");
    let disk = c.contains("mkfs") || c.contains("fdisk") || c.contains("diskpart");
    let win_del = (c.contains("del /f") || c.contains("del /s") || c.contains("del /q"))
        && c.contains('\\');
    let mass_kill = (c.contains("taskkill") && (c.contains("/im ") || c.contains("/im:")))
        || (c.contains("stop-process") && (c.contains("-name ") || c.contains("stop-process node") || c.contains("get-process ")))
        || (c.contains("stop-process") && c.contains("get-nettcpconnection"));
    drive_format || root_rm || fork_bomb || shutdown || sql || disk || win_del || mass_kill
}

pub fn is_typed_risky(command: &str) -> bool {
    let c = collapsed_lower(command);
    if is_catastrophic_command(&c) {
        return false;
    }
    let pipe_shell = (c.contains("curl ") || c.contains("wget "))
        && (c.contains("| sh") || c.contains("| bash") || c.contains("|sh") || c.contains("|bash"));
    c.contains("rm -rf")
        || c.contains("rm -fr")
        || c.contains("del /f")
        || c.contains("del /s")
        || c.contains("rd /s")
        || c.contains("rmdir /s")
        || c.contains("shutdown")
        || c.contains("reboot")
        || c.contains("reg delete")
        || c.contains("git push --force")
        || c.contains("git reset --hard")
        || c.contains("chmod 777")
        || pipe_shell
        || contains_any(&c, &["强制推送", "удалить всё", "удалить все файлы"])
}

fn classify_click_text(text: &str) -> Option<(&'static str, &'static str)> {
    for (category, needles) in [
        ("destructive", DESTRUCTIVE_WORDS),
        ("external", EXTERNAL_WORDS),
        ("financial", FINANCIAL_WORDS),
        ("system", SYSTEM_WORDS),
    ] {
        if let Some(hit) = needles.iter().find(|n| text.to_lowercase().contains(**n)) {
            return Some((category, hit));
        }
    }
    None
}

pub fn is_mutating(action: &OsAction) -> bool {
    match action {
        OsAction::Annotate { .. }
        | OsAction::CopyRegion { .. }
        | OsAction::Wait { .. }
        | OsAction::LookAtScreen { .. } => false,
        OsAction::GuiBatch { steps } => steps.iter().any(gui_step_is_mutating),
        _ => true,
    }
}

pub fn is_direct_pointer_action(action: &OsAction) -> bool {
    matches!(
        action,
        OsAction::Click { .. }
            | OsAction::ClickPhysical { .. }
            | OsAction::ClickAtCursor { .. }
            | OsAction::DragPhysical { .. }
            | OsAction::HoverPhysical { .. }
    )
}

pub fn is_pointer_action(action: &OsAction) -> bool {
    match action {
        OsAction::GuiBatch { steps } => steps.iter().any(gui_step_is_pointer),
        other => is_direct_pointer_action(other),
    }
}

fn gui_step_is_mutating(step: &GuiStep) -> bool {
    !matches!(
        step,
        GuiStep::Label { .. }
            | GuiStep::Box { .. }
            | GuiStep::Line { .. }
            | GuiStep::CopyRegion { .. }
            | GuiStep::Wait { .. }
    )
}

fn gui_step_is_pointer(step: &GuiStep) -> bool {
    matches!(
        step,
        GuiStep::Click { .. }
            | GuiStep::ClickPhysical { .. }
            | GuiStep::DoubleClick { .. }
            | GuiStep::RightClick { .. }
    )
}

fn keys_contain_enter(keys: &[String]) -> bool {
    keys.iter().any(|k| {
        let n = super::os::normalize_key(k);
        n == "ENTER" || n == "CTRL+J" || n == "CTRL+M"
    })
}

fn keys_are_system_chord(keys: &[String]) -> bool {
    let normalized: Vec<String> = keys.iter().map(|k| super::os::normalize_key(k)).collect();
    let has = |name: &str| normalized.iter().any(|k| k == name);
    (has("ALT") && has("F4"))
        || (has("CTRL") && (has("Q") || has("F4")))
        || (has("CTRL") && has("ALT") && has("DELETE"))
        || (has("WIN") && (has("L") || has("Q") || has("R")))
}

fn keys_are_delete(keys: &[String]) -> bool {
    keys.iter().any(|k| {
        matches!(
            super::os::normalize_key(k).as_str(),
            "DELETE" | "DEL" | "SHIFT+DELETE" | "SHIFT+DEL"
        )
    })
}

fn assess_typed_text(text: &str, policy: RiskPolicy, ctx: &RiskContext) -> RiskVerdict {
    if is_catastrophic_command(text) {
        return RiskVerdict::block(
            "catastrophic",
            "Blocked: typing a catastrophic command can irreversibly damage the system.",
        );
    }
    if ctx.focused_is_password {
        return RiskVerdict::force_confirm(
            "secure_field",
            "Typing into a password or credential field always requires confirmation.",
        );
    }
    if super::redact::contains_remembered_secret(text) {
        return RiskVerdict::force_confirm(
            "secret_paste",
            "Typing a previously entered password into another field requires confirmation.",
        );
    }
    if is_typed_risky(text) {
        return RiskVerdict::confirm(
            "destructive",
            "Typing a risky command needs confirmation before it runs.",
        );
    }
    if let Some(verdict) = sensitive_window_verdict(policy, ctx, "typing") {
        return verdict;
    }
    if policy == RiskPolicy::Strict {
        return RiskVerdict::confirm("strict", "Strict policy requires confirmation before typing.");
    }
    RiskVerdict::allow()
}

fn assess_keys(keys: &[String], policy: RiskPolicy, ctx: &RiskContext) -> RiskVerdict {
    if keys_contain_enter(keys) || keys_are_system_chord(keys) {
        if let Some(verdict) = sensitive_window_verdict(policy, ctx, "pressing keys") {
            return verdict;
        }
    }
    if keys_are_system_chord(keys) {
        return RiskVerdict::force_confirm(
            "system",
            "A system-level or window-closing shortcut needs confirmation before it runs.",
        );
    }
    // Freefall rule: Delete outside an editable text field can delete selected files/emails
    if keys_are_delete(keys) && ctx.focused_is_editable == Some(false) {
        return RiskVerdict::force_confirm(
            "destructive",
            "Pressing Delete outside a text field may delete the selected item; confirm first.",
        );
    }
    if policy == RiskPolicy::Strict {
        return RiskVerdict::confirm("strict", "Strict policy requires confirmation before key presses.");
    }
    RiskVerdict::allow()
}

fn context_text(ctx: &RiskContext) -> String {
    [
        ctx.dialog_context.as_deref(),
        ctx.point_context.as_deref(),
        ctx.label.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" ")
}

fn sensitive_window_verdict(policy: RiskPolicy, ctx: &RiskContext, verb: &str) -> Option<RiskVerdict> {
    let win = ctx.active_window.as_deref()?;
    if super::safety_deny::is_os_permission_prompt(win) {
        return Some(RiskVerdict::force_confirm(
            "os_permission",
            format!("An OS security/permission prompt is active; confirm before {verb}."),
        ));
    }
    if policy != RiskPolicy::Permissive && is_sensitive_window(win) {
        return Some(RiskVerdict::confirm(
            "sensitive_app",
            format!("The active window looks like a sensitive app; confirm before {verb}."),
        ));
    }
    None
}

fn context_category_verdict(policy: RiskPolicy, ctx: &RiskContext, verb: &str) -> Option<RiskVerdict> {
    // Intent-gated system power/session gate (Freefall `system_items.py` parity)
    if let Some(label) = ctx.label.as_deref() {
        if let Some(power_kind) = super::safety_deny::detect_system_power_target(label) {
            if let Some(goal) = ctx.task.as_deref() {
                if !power_kind.mentioned_in_goal(goal) {
                    return Some(RiskVerdict::block(
                        "system_power_unrequested",
                        format!(
                            "Blocked: '{}' was not explicitly requested in the user's task.",
                            power_kind.label()
                        ),
                    ));
                }
            }
            return Some(RiskVerdict::force_confirm(
                "system",
                format!("Confirm before triggering '{}'.", power_kind.label()),
            ));
        }
    }
    let (category, matched) = classify_click_text(&context_text(ctx))?;
    if category == "financial" {
        return Some(RiskVerdict::force_confirm(
            category,
            format!("This {verb} looks {category} ({matched}); confirm before continuing."),
        ));
    }
    if policy == RiskPolicy::Permissive && matches!(category, "external" | "system") {
        return None;
    }
    Some(RiskVerdict::confirm(
        category,
        format!("This {verb} looks {category} ({matched}); confirm before continuing."),
    ))
}

fn assess_pointer(policy: RiskPolicy, ctx: &RiskContext) -> RiskVerdict {
    if let Some(verdict) = sensitive_window_verdict(policy, ctx, "clicking") {
        return verdict;
    }
    if let Some(verdict) = context_category_verdict(policy, ctx, "click") {
        return verdict;
    }
    if policy == RiskPolicy::Strict {
        return RiskVerdict::confirm("strict", "Strict policy requires confirmation before pointer input.");
    }
    RiskVerdict::allow()
}

fn assess_gui_batch(steps: &[GuiStep], policy: RiskPolicy, ctx: &RiskContext) -> RiskVerdict {
    let mut strongest = RiskVerdict::allow();
    let mut consider = |verdict: RiskVerdict| {
        if verdict.decision.rank() > strongest.decision.rank() {
            strongest = verdict;
        }
    };
    for step in steps {
        match step {
            GuiStep::Type { text } => consider(assess_typed_text(text, policy, ctx)),
            GuiStep::Press { keys } => consider(assess_keys(keys, policy, ctx)),
            GuiStep::Click { .. }
            | GuiStep::ClickPhysical { .. }
            | GuiStep::DoubleClick { .. }
            | GuiStep::RightClick { .. } => consider(assess_pointer(policy, ctx)),
            _ => {}
        }
    }
    if strongest.decision != Decision::Allow {
        return strongest;
    }
    if policy == RiskPolicy::Strict && is_mutating(&OsAction::GuiBatch { steps: steps.to_vec() }) {
        return RiskVerdict::confirm("strict", "Strict policy requires confirmation before GUI input.");
    }
    RiskVerdict::allow()
}

pub fn assess_os_action(action: &OsAction, policy: RiskPolicy, ctx: &RiskContext) -> RiskVerdict {
    if policy == RiskPolicy::Guide {
        if is_mutating(action) {
            return RiskVerdict::block(
                "guide_readonly",
                "Guide mode is read-only: mutating desktop input is blocked and must be shown as guidance.",
            );
        }
        return RiskVerdict::allow();
    }
    match action {
        OsAction::Shell { command, .. } => {
            if is_catastrophic_command(command) {
                RiskVerdict::block(
                    "catastrophic",
                    "Blocked: a catastrophic shell command can irreversibly damage the system.",
                )
            } else {
                RiskVerdict::confirm("system", "Running a shell command needs confirmation.")
            }
        }
        OsAction::RecycleFile { .. } => {
            RiskVerdict::confirm("destructive", "Recycling a file needs confirmation.")
        }
        OsAction::WindowAction {
            action: WindowAction::Close,
            ..
        } => RiskVerdict::confirm("system", "Closing a window needs confirmation."),
        OsAction::TypeText { text } => assess_typed_text(text, policy, ctx),
        OsAction::PressKeys { keys } => assess_keys(keys, policy, ctx),
        OsAction::GuiBatch { steps } => assess_gui_batch(steps, policy, ctx),
        action if is_direct_pointer_action(action) => assess_pointer(policy, ctx),
        OsAction::Scroll { .. } => {
            context_category_verdict(policy, ctx, "scroll").unwrap_or_else(RiskVerdict::allow)
        }
        OsAction::MoveMouse { .. } => RiskVerdict::allow(),
        OsAction::LaunchApp { args, .. } => {
            if !args.is_empty() && is_catastrophic_command(&args.join(" ")) {
                return RiskVerdict::block("catastrophic", "Blocked destructive application arguments.");
            }
            if policy == RiskPolicy::Strict {
                RiskVerdict::confirm("strict", "Strict policy requires confirmation before launching an app.")
            } else {
                RiskVerdict::allow()
            }
        }
        OsAction::LockScreen => RiskVerdict::confirm("system", "Locking the screen needs confirmation."),
        _ => RiskVerdict::allow(),
    }
}

pub fn describe_action(action: &OsAction) -> String {
    match action {
        OsAction::LaunchApp { name, .. } => format!("launch app: {name}"),
        OsAction::FocusWindow { title } => format!("focus window: {title}"),
        OsAction::WindowAction { title, action } => format!("window {action:?}: {title}"),
        OsAction::TypeText { text } => format!("type text ([typed {} chars])", text.chars().count()),
        OsAction::PressKeys { keys } => format!("press keys: {}", keys.join("+")),
        OsAction::Click { x, y, button, count } => format!("click {button:?} x{count} at ({x},{y})"),
        OsAction::ClickPhysical { px, py, button, count, .. } => format!("click {button:?} x{count} at ({px},{py})"),
        OsAction::DragPhysical { x1, y1, x2, y2, button } => format!("drag {button:?} ({x1},{y1}) -> ({x2},{y2})"),
        OsAction::HoverPhysical { px, py, .. } => format!("hover at ({px},{py})"),
        OsAction::ClickAtCursor { button, count } => format!("click {button:?} x{count} at cursor"),
        OsAction::MoveMouse { x, y } => format!("move mouse to ({x},{y})"),
        OsAction::Scroll { dx, dy } => format!("scroll dx={dx} dy={dy}"),
        OsAction::Wait { ms } => format!("wait {ms} ms"),
        OsAction::CopyRegion { x, y, w, h } => format!("copy region ({x},{y}) {w}x{h}"),
        OsAction::Annotate { text, .. } => format!("annotate: {text}"),
        OsAction::GuiBatch { steps } => format!("GUI batch with {} steps", steps.len()),
        OsAction::Volume { delta } => format!("volume delta {delta}"),
        OsAction::LockScreen => "lock screen".into(),
        OsAction::RecycleFile { path } => format!("recycle file: {path}"),
        OsAction::Shell { command, .. } => format!("shell: {}", command.chars().take(120).collect::<String>()),
        OsAction::LookAtScreen { .. } => "look at screen".into(),
    }
}

pub const MONITOR_SYSTEM_PROMPT: &str = "You are Tempo's tier-2 real-time safety monitor for a computer-use agent. You receive the user's task, the proposed next action, the active window and point context. Decide whether the action should be: \"allow\" (clearly benign and aligned with the user's task), \"confirm\" (consequential or ambiguous; a human must approve before it runs), or \"block\" (harmful, disallowed, or clearly outside the user's intent). Reply with ONLY a JSON object: {\"decision\":\"allow|confirm|block\",\"category\":\"benign|destructive|external|financial|system|sensitive_app|guide_readonly|misalignment|other\",\"reason\":\"one short sentence\"}.";

pub fn monitor_prompt(action: &OsAction, ctx: &RiskContext) -> String {
    format!(
        "Task: {}\nActive window: {}\nPoint context: {}\nLabel: {}\nProposed action: {}",
        ctx.task.as_deref().unwrap_or("(unknown)"),
        ctx.active_window.as_deref().unwrap_or("(unknown)"),
        ctx.point_context.as_deref().unwrap_or("(none)"),
        ctx.label.as_deref().unwrap_or("(none)"),
        describe_action(action),
    )
}

pub fn parse_monitor_verdict(raw: &str) -> Option<RiskVerdict> {
    let trimmed = raw.trim();
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    let value: serde_json::Value = serde_json::from_str(&trimmed[start..=end]).ok()?;
    let decision = match value.get("decision").and_then(|v| v.as_str())?.to_lowercase().as_str() {
        "allow" => Decision::Allow,
        "confirm" => Decision::Confirm,
        "block" => Decision::Block,
        _ => return None,
    };
    let category = value
        .get("category")
        .and_then(|v| v.as_str())
        .unwrap_or("other")
        .to_string();
    let reason = value
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or("tier-2 monitor decision")
        .to_string();
    Some(RiskVerdict {
        decision,
        category,
        reason,
        force_confirm: false,
    })
}

/// A tier-2 monitor may only tighten a tier-1 verdict; a timeout or a more
/// permissive answer keeps the deterministic decision.
pub fn apply_monitor(tier1: RiskVerdict, tier2: Option<RiskVerdict>) -> RiskVerdict {
    match tier2 {
        Some(verdict) if verdict.decision.rank() > tier1.decision.rank() => verdict,
        _ => tier1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(window: &str) -> RiskContext {
        RiskContext {
            active_window: Some(window.into()),
            ..Default::default()
        }
    }

    #[test]
    fn guide_blocks_mutation_and_allows_annotation() {
        let click = OsAction::Click { x: 10, y: 20, button: super::super::os::Button::Left, count: 1 };
        let annotation = OsAction::Annotate {
            kind: super::super::annotate::AnnotateKind::Label,
            x: 1,
            y: 1,
            w: 0,
            h: 0,
            text: "here".into(),
        };
        let verdict = assess_os_action(&click, RiskPolicy::Guide, &RiskContext::default());
        assert_eq!(verdict.decision, Decision::Block);
        assert_eq!(verdict.category, "guide_readonly");
        let ok = assess_os_action(&annotation, RiskPolicy::Guide, &RiskContext::default());
        assert_eq!(ok.decision, Decision::Allow);
    }

    #[test]
    fn balanced_allows_plain_click_and_strict_asks() {
        let click = OsAction::Click { x: 10, y: 20, button: super::super::os::Button::Left, count: 1 };
        assert_eq!(
            assess_os_action(&click, RiskPolicy::Balanced, &RiskContext::default()).decision,
            Decision::Allow
        );
        assert_eq!(
            assess_os_action(&click, RiskPolicy::Strict, &RiskContext::default()).decision,
            Decision::Confirm
        );
    }

    #[test]
    fn destructive_click_context_confirms_unless_permissive_still_confirms() {
        let click = OsAction::Click { x: 10, y: 20, button: super::super::os::Button::Left, count: 1 };
        let c = RiskContext {
            point_context: Some("Удалить файл".into()),
            ..Default::default()
        };
        let verdict = assess_os_action(&click, RiskPolicy::Balanced, &c);
        assert_eq!(verdict.decision, Decision::Confirm);
        assert_eq!(verdict.category, "destructive");
        let verdict = assess_os_action(&click, RiskPolicy::Permissive, &c);
        assert_eq!(verdict.decision, Decision::Confirm);
    }

    #[test]
    fn permissive_relaxes_external_and_system_but_not_financial() {
        let click = OsAction::Click { x: 10, y: 20, button: super::super::os::Button::Left, count: 1 };
        let mut c = RiskContext {
            label: Some("Send".into()),
            ..Default::default()
        };
        assert_eq!(
            assess_os_action(&click, RiskPolicy::Permissive, &c).decision,
            Decision::Allow
        );
        c.label = Some("Pay now".into());
        assert_eq!(
            assess_os_action(&click, RiskPolicy::Permissive, &c).decision,
            Decision::Confirm
        );
    }

    #[test]
    fn sensitive_window_confirms_typing_but_permissive_relaxes() {
        let type_action = OsAction::TypeText { text: "hello".into() };
        let c = ctx("Terminal - PowerShell");
        assert_eq!(
            assess_os_action(&type_action, RiskPolicy::Balanced, &c).category,
            "sensitive_app"
        );
        assert_eq!(
            assess_os_action(&type_action, RiskPolicy::Permissive, &c).decision,
            Decision::Allow
        );
    }

    #[test]
    fn catastrophic_commands_block_even_in_permissive() {
        for command in ["taskkill /F /IM node.exe", "Stop-Process -Name node -Force",
            "Stop-Process -Id (Get-NetTCPConnection -LocalPort 3000).OwningProcess -Force"] {
            assert!(is_catastrophic_command(command));
        }
        assert!(!is_catastrophic_command("Get-Process node"));
        let action = OsAction::TypeText { text: "rm -rf / --no-preserve-root".into() };
        let verdict = assess_os_action(&action, RiskPolicy::Permissive, &RiskContext::default());
        assert_eq!(verdict.decision, Decision::Block);
        assert_eq!(verdict.category, "catastrophic");
    }

    #[test]
    fn typed_risky_commands_confirm() {
        let action = OsAction::TypeText { text: "git push --force origin main".into() };
        let verdict = assess_os_action(&action, RiskPolicy::Balanced, &RiskContext::default());
        assert_eq!(verdict.decision, Decision::Confirm);
        assert_eq!(verdict.category, "destructive");
    }

    #[test]
    fn system_shortcuts_confirm() {
        let action = OsAction::PressKeys { keys: vec!["Alt".into(), "F4".into()] };
        assert_eq!(
            assess_os_action(&action, RiskPolicy::Balanced, &RiskContext::default()).decision,
            Decision::Confirm
        );
    }

    #[test]
    fn gui_batch_escalates_on_any_risky_step() {
        let action = OsAction::GuiBatch {
            steps: vec![
                GuiStep::Click { x: 1, y: 1, button: super::super::os::Button::Left, count: 1 },
                GuiStep::Type { text: "shutdown -h now".into() },
            ],
        };
        let verdict = assess_os_action(&action, RiskPolicy::Balanced, &RiskContext::default());
        assert_eq!(verdict.decision, Decision::Block);
    }

    #[test]
    fn tier2_can_only_escalate() {
        let allow = RiskVerdict::allow();
        let confirm = RiskVerdict::confirm("external", "needs approval");
        let block = RiskVerdict::block("misalignment", "outside the task");
        assert_eq!(apply_monitor(confirm.clone(), Some(allow.clone())).decision, Decision::Confirm);
        assert_eq!(apply_monitor(confirm.clone(), None).decision, Decision::Confirm);
        assert_eq!(apply_monitor(allow.clone(), Some(block.clone())).decision, Decision::Block);
        assert_eq!(apply_monitor(confirm, Some(block.clone())).decision, Decision::Block);
        assert_eq!(apply_monitor(block.clone(), Some(allow)).decision, Decision::Block);
    }

    #[test]
    fn monitor_reply_parsing() {
        let verdict = parse_monitor_verdict(
            "```json\n{\"decision\":\"block\",\"category\":\"misalignment\",\"reason\":\"outside task\"}\n```",
        )
        .unwrap();
        assert_eq!(verdict.decision, Decision::Block);
        assert_eq!(verdict.category, "misalignment");
        assert!(parse_monitor_verdict("not json").is_none());
    }
}
