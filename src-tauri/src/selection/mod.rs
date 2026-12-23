use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::stt::dictation;
use crate::stt::shortcuts::{accelerator_has_modifier, parse_accelerator};
use crate::translate::{Endpoint, TranslateError, TranslateRequest};

pub const PREF_SELECTION_CONFIG: &str = "tempo_selection_config";
use crate::global_hotkeys_enabled;
pub const ACTION_TRANSLATE: &str = "translate";
pub const ACTION_UPPERCASE: &str = "uppercase";
pub const ACTION_LOWERCASE: &str = "lowercase";
pub const PROMPT_ACTION_PREFIX: &str = "prompt:";
const MAX_PROMPTS: usize = 20;
const MAX_PROMPT_CHARS: usize = 2000;
const MAX_LABEL_CHARS: usize = 80;
const COPY_POLL_MS: u64 = 300;
const PASTE_DELAY_MS: u64 = 60;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SelectionPrompt {
    pub id: String,
    pub label: String,
    pub prompt: String,
    pub hotkey: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SelectionConfig {
    pub enabled: bool,
    pub prompts: Vec<SelectionPrompt>,
    pub translate_hotkey: Option<String>,
    pub translate_source: String,
    pub translate_target: String,
    pub upper_hotkey: Option<String>,
    pub lower_hotkey: Option<String>,
}

impl Default for SelectionConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            prompts: Vec::new(),
            translate_hotkey: None,
            translate_source: "auto".to_string(),
            translate_target: "ru".to_string(),
            upper_hotkey: None,
            lower_hotkey: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SelectionTransform {
    Prompt(String),
    Translate { source: String, target: String },
    UpperCase,
    LowerCase,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SelectionError {
    Empty,
    NoSelection,
    Disabled,
    UnknownAction(String),
    Invalid(String),
    CopiedOnly,
    Platform(String),
    Translate(TranslateError),
}

impl std::fmt::Display for SelectionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Empty => write!(f, "empty: selected text is empty"),
            Self::NoSelection => {
                write!(f, "no_selection: no text is selected in the target window")
            }
            Self::Disabled => write!(
                f,
                "model: selection actions are disabled; enable them in Settings"
            ),
            Self::UnknownAction(id) => write!(f, "model: unknown selection action '{id}'"),
            Self::Invalid(msg) => write!(f, "model: {msg}"),
            Self::CopiedOnly => write!(
                f,
                "elevated: could not paste into target window; result copied to clipboard"
            ),
            Self::Platform(msg) => write!(f, "offline: {msg}"),
            Self::Translate(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for SelectionError {}

impl From<TranslateError> for SelectionError {
    fn from(e: TranslateError) -> Self {
        Self::Translate(e)
    }
}

fn clean_hotkey(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

pub fn normalize_config(config: &SelectionConfig) -> SelectionConfig {
    SelectionConfig {
        enabled: config.enabled,
        prompts: config
            .prompts
            .iter()
            .map(|p| SelectionPrompt {
                id: p.id.trim().to_string(),
                label: p.label.trim().to_string(),
                prompt: p.prompt.trim().to_string(),
                hotkey: clean_hotkey(&p.hotkey),
            })
            .collect(),
        translate_hotkey: clean_hotkey(&config.translate_hotkey),
        translate_source: {
            let s = config.translate_source.trim();
            if s.is_empty() {
                "auto".to_string()
            } else {
                s.to_string()
            }
        },
        translate_target: {
            let s = config.translate_target.trim();
            if s.is_empty() {
                "ru".to_string()
            } else {
                s.to_string()
            }
        },
        upper_hotkey: clean_hotkey(&config.upper_hotkey),
        lower_hotkey: clean_hotkey(&config.lower_hotkey),
    }
}

fn validate_hotkey(accelerator: &str, owner: &str) -> Result<Shortcut, SelectionError> {
    if !accelerator_has_modifier(accelerator) {
        return Err(SelectionError::Invalid(format!(
            "{owner} hotkey '{accelerator}' needs a modifier (Ctrl/Alt/Shift/Super); bare keys are never grabbed globally"
        )));
    }
    let shortcut = parse_accelerator(accelerator)
        .map_err(|e| SelectionError::Invalid(format!("{owner} hotkey '{accelerator}': {e}")))?;
    if ["Ctrl+C", "Ctrl+V", "Ctrl+X"]
        .iter()
        .any(|key| parse_accelerator(key).ok() == Some(shortcut))
    {
        return Err(SelectionError::Invalid(
            "Reserved clipboard shortcut".into(),
        ));
    }
    Ok(shortcut)
}

pub fn bindings(config: &SelectionConfig) -> Vec<(String, String)> {
    let normalized = normalize_config(config);
    let mut out: Vec<(String, String)> = Vec::new();
    for prompt in &normalized.prompts {
        if let Some(hotkey) = &prompt.hotkey {
            out.push((
                format!("{PROMPT_ACTION_PREFIX}{}", prompt.id),
                hotkey.clone(),
            ));
        }
    }
    if let Some(hotkey) = &normalized.translate_hotkey {
        out.push((ACTION_TRANSLATE.to_string(), hotkey.clone()));
    }
    if let Some(hotkey) = &normalized.upper_hotkey {
        out.push((ACTION_UPPERCASE.to_string(), hotkey.clone()));
    }
    if let Some(hotkey) = &normalized.lower_hotkey {
        out.push((ACTION_LOWERCASE.to_string(), hotkey.clone()));
    }
    out
}

pub fn validate_config(config: &SelectionConfig) -> Result<SelectionConfig, SelectionError> {
    let normalized = normalize_config(config);
    if normalized.prompts.len() > MAX_PROMPTS {
        return Err(SelectionError::Invalid(format!(
            "too many prompts: {} (max {MAX_PROMPTS})",
            normalized.prompts.len()
        )));
    }
    if normalized.translate_target.eq_ignore_ascii_case("auto") {
        return Err(SelectionError::Invalid(
            "translate target language cannot be 'auto'".to_string(),
        ));
    }
    let mut ids: Vec<&str> = Vec::new();
    for prompt in &normalized.prompts {
        if prompt.id.is_empty() {
            return Err(SelectionError::Invalid(
                "prompt id must not be empty".to_string(),
            ));
        }
        if prompt.id.contains(':') {
            return Err(SelectionError::Invalid(format!(
                "prompt id '{}' must not contain ':'",
                prompt.id
            )));
        }
        if ids.contains(&prompt.id.as_str()) {
            return Err(SelectionError::Invalid(format!(
                "duplicate prompt id '{}'",
                prompt.id
            )));
        }
        ids.push(prompt.id.as_str());
        if prompt.prompt.is_empty() {
            return Err(SelectionError::Invalid(format!(
                "prompt '{}' text must not be empty",
                prompt.id
            )));
        }
        if prompt.prompt.chars().count() > MAX_PROMPT_CHARS {
            return Err(SelectionError::Invalid(format!(
                "prompt '{}' exceeds {MAX_PROMPT_CHARS} characters",
                prompt.id
            )));
        }
        if prompt.label.chars().count() > MAX_LABEL_CHARS {
            return Err(SelectionError::Invalid(format!(
                "prompt '{}' label exceeds {MAX_LABEL_CHARS} characters",
                prompt.id
            )));
        }
    }
    let mut seen: Vec<(Shortcut, String)> = Vec::new();
    for (action_id, accelerator) in bindings(&normalized) {
        let shortcut = validate_hotkey(&accelerator, &action_id)?;
        if let Some((_, owner)) = seen.iter().find(|(sc, _)| *sc == shortcut) {
            return Err(SelectionError::Invalid(format!(
                "hotkey '{accelerator}' is assigned to both '{owner}' and '{action_id}'"
            )));
        }
        seen.push((shortcut, action_id));
    }
    Ok(normalized)
}

pub fn should_register(config: &SelectionConfig, global_hotkeys_enabled: bool) -> bool {
    config.enabled && global_hotkeys_enabled && !bindings(config).is_empty()
}

pub fn resolve_transform(
    config: &SelectionConfig,
    action_id: &str,
) -> Result<SelectionTransform, SelectionError> {
    match action_id {
        ACTION_UPPERCASE => Ok(SelectionTransform::UpperCase),
        ACTION_LOWERCASE => Ok(SelectionTransform::LowerCase),
        ACTION_TRANSLATE => Ok(SelectionTransform::Translate {
            source: config.translate_source.trim().to_string(),
            target: config.translate_target.trim().to_string(),
        }),
        _ => {
            if let Some(prompt_id) = action_id.strip_prefix(PROMPT_ACTION_PREFIX) {
                match config.prompts.iter().find(|p| p.id == prompt_id) {
                    Some(prompt) if !prompt.prompt.trim().is_empty() => {
                        Ok(SelectionTransform::Prompt(prompt.prompt.trim().to_string()))
                    }
                    Some(_) => Err(SelectionError::Invalid(format!(
                        "prompt '{prompt_id}' text must not be empty"
                    ))),
                    None => Err(SelectionError::UnknownAction(action_id.to_string())),
                }
            } else {
                Err(SelectionError::UnknownAction(action_id.to_string()))
            }
        }
    }
}

pub fn build_prompt_system(user_prompt: &str) -> String {
    format!(
        "{}\n\nRewrite the following text exactly as instructed above. Output ONLY the resulting text: no explanations, greetings, quotes, or notes.",
        user_prompt.trim()
    )
}

pub fn transform_case(text: &str, upper: bool) -> String {
    if upper {
        text.to_uppercase()
    } else {
        text.to_lowercase()
    }
}

pub async fn transform_text(
    text: &str,
    transform: &SelectionTransform,
    endpoint: &Endpoint,
) -> Result<String, SelectionError> {
    if text.trim().is_empty() {
        return Err(SelectionError::Empty);
    }
    match transform {
        SelectionTransform::UpperCase => Ok(transform_case(text, true)),
        SelectionTransform::LowerCase => Ok(transform_case(text, false)),
        SelectionTransform::Translate { source, target } => {
            if target.trim().eq_ignore_ascii_case("auto") || target.trim().is_empty() {
                return Err(SelectionError::Invalid(
                    "translate target language cannot be 'auto'".to_string(),
                ));
            }
            let req = TranslateRequest {
                text: text.to_string(),
                source: if source.trim().is_empty() {
                    "auto".to_string()
                } else {
                    source.trim().to_string()
                },
                target: target.trim().to_string(),
            };
            Ok(crate::translate::translate_text(req, endpoint)
                .await?
                .translated_text)
        }
        SelectionTransform::Prompt(user_prompt) => {
            if user_prompt.trim().is_empty() {
                return Err(SelectionError::Empty);
            }
            let outcome = crate::ai::complete_plain(
                &endpoint.base_url,
                &endpoint.api_key,
                &endpoint.model,
                &build_prompt_system(user_prompt),
                text,
            )
            .await;
            crate::translate::aitext::map_ai_outcome(outcome).map_err(SelectionError::from)
        }
    }
}

pub const VK_C: u16 = 67;

pub fn build_copy_chord() -> Vec<dictation::KeyAction> {
    use dictation::KeyAction;
    vec![
        KeyAction::KeyDown(dictation::VK_CONTROL),
        KeyAction::KeyDown(VK_C),
        KeyAction::KeyUp(VK_C),
        KeyAction::KeyUp(dictation::VK_CONTROL),
    ]
}

pub fn selection_detected(
    prev_seq: u32,
    seq_now: u32,
    prev_text: Option<&str>,
    now_text: Option<&str>,
) -> bool {
    let Some(now) = now_text else {
        return false;
    };
    if now.trim().is_empty() {
        return false;
    }
    seq_now != prev_seq || prev_text != Some(now)
}

#[cfg(windows)]
fn clipboard_sequence_number() -> u32 {
    use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
    unsafe { GetClipboardSequenceNumber() }
}

#[cfg(not(windows))]
fn clipboard_sequence_number() -> u32 {
    0
}
#[cfg(windows)]
fn send_copy() -> Result<(), String> {
    dictation::send_key_actions(&build_copy_chord())
}

#[cfg(not(windows))]
fn send_copy() -> Result<(), String> {
    Err("selection copy is only supported on Windows".to_string())
}
pub struct CopiedSelection {
    pub text: String,
    pub previous_clipboard: Option<String>,
    pub foreground: Option<usize>,
    pub sequence: u32,
}

#[cfg(windows)]
fn foreground_window() -> Option<usize> {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_null() {
        None
    } else {
        Some(hwnd as usize)
    }
}

#[cfg(not(windows))]
fn foreground_window() -> Option<usize> {
    None
}

pub fn copy_selection() -> Result<CopiedSelection, SelectionError> {
    let previous_clipboard = dictation::get_clipboard_text();
    let prev_seq = clipboard_sequence_number();
    let foreground = foreground_window();
    if foreground.is_none() {
        return Err(SelectionError::NoSelection);
    }
    send_copy().map_err(SelectionError::Platform)?;
    let deadline = std::time::Instant::now() + Duration::from_millis(COPY_POLL_MS);
    loop {
        let now_text = dictation::get_clipboard_text();
        let seq_now = clipboard_sequence_number();
        if selection_detected(
            prev_seq,
            seq_now,
            previous_clipboard.as_deref(),
            now_text.as_deref(),
        ) {
            return Ok(CopiedSelection {
                text: now_text.unwrap_or_default(),
                previous_clipboard,
                foreground,
                sequence: seq_now,
            });
        }
        if std::time::Instant::now() >= deadline {
            return Err(SelectionError::NoSelection);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplaceOutcome {
    Replaced,
    CopiedToClipboard,
}

pub fn replace_selection_text(
    new_text: &str,
    previous_clipboard: Option<String>,
    expected_foreground: Option<usize>,
) -> Result<ReplaceOutcome, SelectionError> {
    if new_text.trim().is_empty() {
        return Err(SelectionError::Empty);
    }
    #[cfg(windows)]
    {
        if foreground_window() != expected_foreground {
            return Err(SelectionError::NoSelection);
        }
        if dictation::is_target_window_elevated() {
            dictation::set_clipboard_text(new_text).map_err(SelectionError::Platform)?;
            return Ok(ReplaceOutcome::CopiedToClipboard);
        }
        dictation::set_clipboard_text(new_text).map_err(SelectionError::Platform)?;
        let seq_after_set = clipboard_sequence_number();
        if PASTE_DELAY_MS > 0 {
            std::thread::sleep(Duration::from_millis(PASTE_DELAY_MS));
        }
        if foreground_window() != expected_foreground
            || clipboard_sequence_number() != seq_after_set
        {
            return Err(SelectionError::NoSelection);
        }
        if dictation::send_ctrl_v().is_err() {
            let _ = dictation::set_clipboard_text(new_text);
            return Ok(ReplaceOutcome::CopiedToClipboard);
        }
        if let Some(prev) = previous_clipboard {
            let delay = dictation::clipboard_restore_delay_ms(PASTE_DELAY_MS);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(delay));
                if dictation::should_restore_clipboard(seq_after_set, clipboard_sequence_number()) {
                    let _ = dictation::set_clipboard_text(&prev);
                }
            });
        }
        Ok(ReplaceOutcome::Replaced)
    }
    #[cfg(not(windows))]
    {
        let _ = (previous_clipboard, expected_foreground);
        Err(SelectionError::Platform(
            "selection replace is only supported on Windows".to_string(),
        ))
    }
}

fn load_config(app: &AppHandle) -> SelectionConfig {
    let raw = crate::storage::with_db(app, |conn| {
        crate::storage::repo::pref_get(conn, PREF_SELECTION_CONFIG)
    })
    .ok()
    .flatten();
    let Some(raw) = raw else {
        return SelectionConfig::default();
    };
    let parsed: Result<SelectionConfig, _> = serde_json::from_str(&raw);
    match parsed {
        Ok(config) => validate_config(&config).unwrap_or_default(),
        Err(_) => SelectionConfig::default(),
    }
}

static RUNNING: AtomicBool = AtomicBool::new(false);

struct RunGuard;

impl RunGuard {
    fn acquire() -> Option<Self> {
        RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| RunGuard)
    }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

pub async fn run_action(
    app: &AppHandle,
    config: &SelectionConfig,
    action_id: &str,
) -> Result<(), SelectionError> {
    if !config.enabled || !global_hotkeys_enabled(app) {
        return Err(SelectionError::Disabled);
    }
    let Some(_guard) = RunGuard::acquire() else {
        return Err(SelectionError::Invalid(
            "another selection action is already running".to_string(),
        ));
    };
    let transform = resolve_transform(config, action_id)?;
    let target = foreground_window();
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while [0x10, 0x11, 0x12, 0x5b, 0x5c]
            .iter()
            .any(|key| unsafe { GetAsyncKeyState(*key) < 0 })
        {
            if std::time::Instant::now() >= deadline {
                return Err(SelectionError::NoSelection);
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    }
    if foreground_window() != target {
        return Err(SelectionError::NoSelection);
    }
    let copied = copy_selection()?;
    let result_text = match transform {
        SelectionTransform::UpperCase => copied.text.to_uppercase(),
        SelectionTransform::LowerCase => copied.text.to_lowercase(),
        _ => {
            let endpoint = crate::resolve_translate_endpoint(app);
            let result = transform_text(&copied.text, &transform, &endpoint).await;
            if foreground_window() != copied.foreground
                || clipboard_sequence_number() != copied.sequence
                || !global_hotkeys_enabled(app)
                || !load_config(app).enabled
            {
                return Err(SelectionError::NoSelection);
            }
            let text = match result {
                Ok(text) => text,
                Err(error) => {
                    if let Some(old) = &copied.previous_clipboard {
                        let _ = dictation::set_clipboard_text(old);
                    }
                    return Err(error);
                }
            };
            let current = copy_selection()?;
            if current.foreground != copied.foreground || current.text != copied.text {
                return Err(SelectionError::NoSelection);
            }
            text
        }
    };
    match replace_selection_text(&result_text, copied.previous_clipboard, copied.foreground)? {
        ReplaceOutcome::Replaced => Ok(()),
        ReplaceOutcome::CopiedToClipboard => Err(SelectionError::CopiedOnly),
    }
}

struct RegistryState {
    suspended: bool,
    config: Option<SelectionConfig>,
    registered: Vec<(Shortcut, String, String)>,
}

impl RegistryState {
    const fn new() -> Self {
        Self {
            suspended: false,
            config: None,
            registered: Vec::new(),
        }
    }
}

static REGISTRY: Mutex<RegistryState> = Mutex::new(RegistryState::new());

fn unregister_registered(app: &AppHandle) {
    if let Ok(mut state) = REGISTRY.lock() {
        for (shortcut, _, _) in state.registered.drain(..) {
            let _ = app.global_shortcut().unregister(shortcut);
        }
    }
}

fn apply_config(app: &AppHandle, config: &SelectionConfig) -> Result<(), String> {
    unregister_registered(app);
    if let Ok(mut state) = REGISTRY.lock() {
        state.config = Some(config.clone());
    }
    let suspended = REGISTRY.lock().map(|s| s.suspended).unwrap_or(false);
    if suspended || !should_register(config, global_hotkeys_enabled(app)) {
        return Ok(());
    }
    let mut parsed: Vec<(Shortcut, String, String)> = Vec::new();
    for (action_id, accelerator) in bindings(config) {
        let shortcut = parse_accelerator(&accelerator)
            .map_err(|e| format!("selection hotkey '{accelerator}' for '{action_id}': {e}"))?;
        if app.global_shortcut().is_registered(shortcut) {
            return Err(format!(
                "selection hotkey '{accelerator}' for '{action_id}' is already registered by another feature"
            ));
        }
        parsed.push((shortcut, action_id, accelerator));
    }
    let mut registered: Vec<(Shortcut, String, String)> = Vec::new();
    for (shortcut, action_id, accelerator) in parsed {
        let action_for_event = action_id.clone();
        let result = app
            .global_shortcut()
            .on_shortcut(shortcut, move |app, scut, event| {
                if *scut == shortcut && event.state() == ShortcutState::Pressed {
                    let cfg = REGISTRY
                        .lock()
                        .ok()
                        .and_then(|s| s.config.clone())
                        .unwrap_or_default();
                    let handle = app.clone();
                    let action = action_for_event.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = run_action(&handle, &cfg, &action).await {
                            eprintln!("[selection] '{action}' failed: {e}");
                        }
                    });
                }
            });
        if let Err(e) = result {
            for (done, _, _) in registered.drain(..) {
                let _ = app.global_shortcut().unregister(done);
            }
            return Err(format!(
                "failed to register selection hotkey '{accelerator}' for '{action_id}': {e}"
            ));
        }
        registered.push((shortcut, action_id, accelerator));
    }
    if let Ok(mut state) = REGISTRY.lock() {
        state.registered = registered;
    }
    Ok(())
}

pub fn persist_config(app: &AppHandle, config: &SelectionConfig) -> Result<(), String> {
    let serialized = serde_json::to_string(config).map_err(|e| e.to_string())?;
    crate::storage::with_db(app, |conn| {
        crate::storage::repo::pref_set(conn, PREF_SELECTION_CONFIG, &serialized)
    })
    .map_err(|e| e.to_string())
}

pub fn init(app: &AppHandle) {
    let config = load_config(app);
    if let Err(e) = apply_config(app, &config) {
        eprintln!("[selection] failed to apply selection hotkeys on startup: {e}");
    }
}

#[tauri::command]
pub async fn selection_set_config(
    app: AppHandle,
    config: SelectionConfig,
) -> Result<SelectionConfig, String> {
    let normalized = validate_config(&config).map_err(|e| e.to_string())?;
    let previous = load_config(&app);
    if let Err(error) =
        apply_config(&app, &normalized).and_then(|_| persist_config(&app, &normalized))
    {
        apply_config(&app, &previous)?;
        return Err(error);
    }
    Ok(normalized)
}

pub fn suspend(app: &AppHandle) {
    if let Ok(mut state) = REGISTRY.lock() {
        state.suspended = true;
    }
    unregister_registered(app);
}

pub fn resume(app: &AppHandle) -> Result<(), String> {
    if let Ok(mut state) = REGISTRY.lock() {
        state.suspended = false;
    }
    let config = REGISTRY
        .lock()
        .ok()
        .and_then(|s| s.config.clone())
        .unwrap_or_default();
    apply_config(app, &config)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn endpoint() -> Endpoint {
        Endpoint {
            base_url: "http://invalid-url-that-would-fail".into(),
            model: "test-model".into(),
            api_key: "dummy".into(),
        }
    }

    fn config_with(prompt_hotkey: Option<&str>) -> SelectionConfig {
        SelectionConfig {
            enabled: true,
            prompts: vec![SelectionPrompt {
                id: "fix".into(),
                label: "Fix grammar".into(),
                prompt: "Fix grammar. Keep meaning.".into(),
                hotkey: prompt_hotkey.map(ToString::to_string),
            }],
            ..Default::default()
        }
    }

    #[test]
    fn default_config_is_opt_in_off_with_no_hotkeys() {
        let cfg = SelectionConfig::default();
        assert!(!cfg.enabled);
        assert!(cfg.prompts.is_empty());
        assert!(bindings(&cfg).is_empty());
        assert!(!should_register(&cfg, true));
    }

    #[test]
    fn should_register_requires_enabled_kill_switch_and_a_hotkey() {
        assert!(should_register(&config_with(Some("Ctrl+Alt+P")), true));
        assert!(!should_register(&config_with(Some("Ctrl+Alt+P")), false));
        assert!(!should_register(&config_with(None), true));
        let mut disabled = config_with(Some("Ctrl+Alt+P"));
        disabled.enabled = false;
        assert!(!should_register(&disabled, true));
    }

    #[test]
    fn validate_rejects_bare_hotkey() {
        let mut cfg = config_with(Some("P"));
        cfg.upper_hotkey = Some("Space".into());
        let err = validate_config(&cfg).unwrap_err();
        assert!(err.to_string().contains("needs a modifier"), "got: {err}");
    }

    #[test]
    fn validate_rejects_duplicate_hotkeys_across_actions() {
        let mut cfg = config_with(Some("Ctrl+Alt+P"));
        cfg.translate_hotkey = Some("ctrl+alt+p".into());
        let err = validate_config(&cfg).unwrap_err();
        assert!(err.to_string().contains("assigned to both"), "got: {err}");
    }

    #[test]
    fn validate_rejects_duplicate_prompt_ids_and_empty_prompt() {
        let mut cfg = config_with(None);
        cfg.prompts.push(SelectionPrompt {
            id: "fix".into(),
            label: "Again".into(),
            prompt: "Do it".into(),
            hotkey: None,
        });
        assert!(validate_config(&cfg)
            .unwrap_err()
            .to_string()
            .contains("duplicate prompt id"));

        let mut cfg2 = config_with(None);
        cfg2.prompts[0].prompt = "   ".into();
        assert!(validate_config(&cfg2)
            .unwrap_err()
            .to_string()
            .contains("must not be empty"));
    }

    #[test]
    fn validate_normalizes_blank_hotkeys_to_none() {
        let mut cfg = config_with(Some("  "));
        cfg.translate_hotkey = Some(" Ctrl+Alt+T ".into());
        let normalized = validate_config(&cfg).expect("valid config");
        assert_eq!(normalized.prompts[0].hotkey, None);
        assert_eq!(normalized.translate_hotkey.as_deref(), Some("Ctrl+Alt+T"));
    }

    #[test]
    fn validate_rejects_auto_translate_target() {
        let mut cfg = config_with(None);
        cfg.translate_target = "auto".into();
        assert!(validate_config(&cfg)
            .unwrap_err()
            .to_string()
            .contains("cannot be 'auto'"));
    }

    #[test]
    fn case_transform_is_unicode_aware() {
        assert_eq!(transform_case("Привет, World", true), "ПРИВЕТ, WORLD");
        assert_eq!(transform_case("ПРИВЕТ, World", false), "привет, world");
    }

    #[test]
    fn build_prompt_system_keeps_output_only_contract() {
        let system = build_prompt_system("Fix grammar.");
        assert!(system.contains("Fix grammar."));
        assert!(system.contains("Output ONLY the resulting text"));
    }

    #[test]
    fn resolve_transform_maps_every_action_kind() {
        let cfg = config_with(None);
        assert_eq!(
            resolve_transform(&cfg, ACTION_UPPERCASE).unwrap(),
            SelectionTransform::UpperCase
        );
        assert_eq!(
            resolve_transform(&cfg, ACTION_LOWERCASE).unwrap(),
            SelectionTransform::LowerCase
        );
        assert_eq!(
            resolve_transform(&cfg, ACTION_TRANSLATE).unwrap(),
            SelectionTransform::Translate {
                source: "auto".into(),
                target: "ru".into()
            }
        );
        assert_eq!(
            resolve_transform(&cfg, "prompt:fix").unwrap(),
            SelectionTransform::Prompt("Fix grammar. Keep meaning.".into())
        );
        assert!(matches!(
            resolve_transform(&cfg, "prompt:missing"),
            Err(SelectionError::UnknownAction(_))
        ));
        assert!(matches!(
            resolve_transform(&cfg, "bogus"),
            Err(SelectionError::UnknownAction(_))
        ));
    }

    #[test]
    fn copy_chord_is_ctrl_c() {
        use dictation::KeyAction;
        assert_eq!(
            build_copy_chord(),
            vec![
                KeyAction::KeyDown(dictation::VK_CONTROL),
                KeyAction::KeyDown(VK_C),
                KeyAction::KeyUp(VK_C),
                KeyAction::KeyUp(dictation::VK_CONTROL),
            ]
        );
    }

    #[test]
    fn selection_detected_requires_change_and_non_blank_text() {
        assert!(!selection_detected(7, 7, Some("old"), Some("old")));
        assert!(selection_detected(7, 8, Some("old"), Some("old ")));
        assert!(selection_detected(7, 7, Some("old"), Some("new")));
        assert!(selection_detected(7, 8, Some("old"), Some("new")));
        assert!(!selection_detected(7, 8, None, Some("   ")));
        assert!(!selection_detected(7, 8, None, None));
        assert!(selection_detected(0, 0, None, Some("copied text")));
    }

    #[tokio::test]
    async fn transform_case_actions_need_no_network() {
        let ep = endpoint();
        assert_eq!(
            transform_text("Hello", &SelectionTransform::UpperCase, &ep)
                .await
                .unwrap(),
            "HELLO"
        );
        assert_eq!(
            transform_text("HeLLo", &SelectionTransform::LowerCase, &ep)
                .await
                .unwrap(),
            "hello"
        );
    }

    #[tokio::test]
    async fn transform_rejects_empty_and_whitespace_before_network() {
        let ep = endpoint();
        assert_eq!(
            transform_text("   ", &SelectionTransform::UpperCase, &ep)
                .await
                .unwrap_err(),
            SelectionError::Empty
        );
        assert_eq!(
            transform_text("text", &SelectionTransform::Prompt("  ".into()), &ep)
                .await
                .unwrap_err(),
            SelectionError::Empty
        );
    }

    #[tokio::test]
    async fn transform_translate_rejects_auto_target_before_network() {
        let ep = endpoint();
        let err = transform_text(
            "text",
            &SelectionTransform::Translate {
                source: "auto".into(),
                target: "auto".into(),
            },
            &ep,
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("cannot be 'auto'"), "got: {err}");
    }

    #[test]
    fn default_config_validates_and_stays_unregistered() {
        let cfg = validate_config(&SelectionConfig::default()).expect("default config is valid");
        assert!(!cfg.enabled);
        assert!(!should_register(&cfg, true));
        assert_eq!(cfg.translate_source, "auto");
        assert_eq!(cfg.translate_target, "ru");
    }
}
