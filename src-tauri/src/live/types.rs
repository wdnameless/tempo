use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use crate::live::audio::Playback;
use crate::live::mcp::McpServerSpec;
use crate::live::os::OsAction;
use crate::live::safety::RiskPolicy;
use crate::live::vision::VisionMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum LiveState {
    #[default]
    Idle,
    Connecting,
    Listening,
    Thinking,
    Speaking,
    Reconnecting,
    Paused,
    Error,
}

/// Pause/resume transitions, kept pure so unit tests cover them without a
/// Tauri runtime. Pause freezes input (mic + vision) but keeps the session;
/// resume returns to Listening — never to a stale Speaking/Thinking.
pub fn pause_transition(state: LiveState) -> Option<LiveState> {
    match state {
        LiveState::Listening | LiveState::Thinking | LiveState::Speaking | LiveState::Reconnecting => {
            Some(LiveState::Paused)
        }
        _ => None,
    }
}

pub fn resume_transition(state: LiveState) -> Option<LiveState> {
    match state {
        LiveState::Paused => Some(LiveState::Listening),
        _ => None,
    }
}

#[cfg(test)]
mod pause_tests {
    use super::*;

    #[test]
    fn pause_freezes_running_states_only() {
        for s in [LiveState::Listening, LiveState::Thinking, LiveState::Speaking, LiveState::Reconnecting] {
            assert_eq!(pause_transition(s), Some(LiveState::Paused));
        }
        for s in [LiveState::Idle, LiveState::Connecting, LiveState::Paused, LiveState::Error] {
            assert_eq!(pause_transition(s), None);
        }
    }

    #[test]
    fn resume_returns_to_listening_from_paused_only() {
        assert_eq!(resume_transition(LiveState::Paused), Some(LiveState::Listening));
        for s in [LiveState::Idle, LiveState::Listening, LiveState::Thinking, LiveState::Speaking, LiveState::Error] {
            assert_eq!(resume_transition(s), None);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveErrorCode {
    NoKey,
    NoMic,
    Auth,
    Quota,
    Network,
    Protocol,
    Busy,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveError {
    pub code: LiveErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveStatus {
    pub state: LiveState,
    pub model: String,
    pub vision: VisionMode,
    pub os_armed: bool,
    pub awaiting_arm: bool,
    pub since_ms: Option<u64>,
    pub error: Option<LiveError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyCheck {
    pub ok: bool,
    pub code: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AccessLevel {
    /// Hermes dispatch needs a confirm card; OS tools keep their own gates.
    #[default]
    Ask,
    /// Allow-listed apps only; hermes_dispatch is denied with a typed error.
    Apps,
    /// Hermes + OS tools without per-call confirm (shell/close included:
    /// Full means the user trusts the agent with the machine).
    Full,
}

impl AccessLevel {
    /// Parses the wire spelling. Unknown values are an error, never a silent
    /// downgrade: a typo must not widen or narrow access without telling.
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.to_lowercase().as_str() {
            "ask" => Ok(AccessLevel::Ask),
            "apps" => Ok(AccessLevel::Apps),
            "full" => Ok(AccessLevel::Full),
            other => Err(format!("unknown_access_level: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
/// Slice C execution guard: one decision point for every gated tool arm.
/// `Allow` runs immediately, `Confirm` stages a card, `Deny` answers the
/// typed error without touching the model or the machine.
pub enum GuardVerdict {
    Allow,
    Confirm,
    Deny,
}

/// Class of work the guard judges. Hermes delegation is its own class
/// (background agent, outlives the turn); OS/MCP split by the action's own
/// gate so destructive work always confirms.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuardClass {
    Hermes,
    OsConfirm,
    OsArmed,
    OsSafe,
    Mcp,
    /// Read-only MCP tools (explicitly annotated `readOnlyHint: true` without
    /// `destructiveHint: true`, or listed in `spec.read_only_tools`): always
    /// run autonomously so code/git inspection never stalls on confirm cards.
    McpRead,
    /// Read-only dev tools (`dev_list_*`, `dev_inspect_session`): always run.
    DevSafe,
    /// Dev write tools (`dev_start_task`, `dev_send_followup`,
    /// `dev_stop_session`): like Hermes — confirm at Ask (or Allow when
    /// auto-approved), denied at Apps, allowed at Full.
    DevWrite,
}

/// Single guard decision: access level × auto_approve × tool class.
///
/// Truth table (rows = level, columns = class → verdict at auto_approve
/// off; `auto_approve` flips Confirm→Allow everywhere EXCEPT OsConfirm):
///
/// | level | Hermes | OsConfirm | OsArmed | OsSafe | Mcp |
/// |-------|--------|-----------|---------|--------|-----|
/// | ask   | Confirm| Confirm   | Allow*  | Allow  | Confirm |
/// | apps  | Deny   | Confirm   | Allow*  | Allow  | Confirm |
/// | full  | Allow  | Allow     | Allow   | Allow  | Allow |
///
/// `Allow*` = Allow-with-arm: the Armed check (`os_armed`, awaiting_arm
/// state, `os_not_armed` error) still applies downstream — the guard does
/// not bypass the session grant. Below Full, shell, window close, and
/// recycle always show a card.
pub fn guard(level: AccessLevel, auto_approve: bool, class: GuardClass) -> GuardVerdict {
    let base = match (level, class) {
        (AccessLevel::Apps, GuardClass::Hermes) => GuardVerdict::Deny,
        (AccessLevel::Apps, GuardClass::DevWrite) => GuardVerdict::Deny,
        (AccessLevel::Full, GuardClass::Hermes) => GuardVerdict::Allow,
        (AccessLevel::Full, GuardClass::DevWrite) => GuardVerdict::Allow,
        (AccessLevel::Full, GuardClass::Mcp) => GuardVerdict::Allow,
        (AccessLevel::Full, GuardClass::OsConfirm) => GuardVerdict::Allow,
        (_, GuardClass::McpRead) => GuardVerdict::Allow,
        (_, GuardClass::DevSafe) => GuardVerdict::Allow,
        (_, GuardClass::OsSafe) => GuardVerdict::Allow,
        (_, GuardClass::OsArmed) => GuardVerdict::Allow,
        _ => GuardVerdict::Confirm,
    };
    match base {
        GuardVerdict::Confirm if auto_approve && class != GuardClass::OsConfirm => GuardVerdict::Allow,
        other => other,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum VoiceTransport {
    /// Full duplex Gemini Live WebSocket (voice-to-voice).
    #[default]
    GeminiLive,
    /// Ultra-cheap / offline-first mode: local Tempo STT (Whisper/Parakeet/Moonshine)
    /// -> Zero-LLM fast commands -> configured Executor Model ($0 idle streaming!).
    LocalStt,
}

impl VoiceTransport {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_lowercase().as_str() {
            "gemini_live" | "gemini-live" | "live" => Ok(Self::GeminiLive),
            "local_stt" | "local-stt" | "local" => Ok(Self::LocalStt),
            other => Err(format!("unknown_voice_transport: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ExecutorMode {
    /// Conversation Gemini Live model executes GUI actions directly.
    #[default]
    Same,
    /// Delegate screen/GUI grounding & batch planning to a dedicated cheaper/local model.
    External,
}

impl ExecutorMode {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_lowercase().as_str() {
            "same" => Ok(Self::Same),
            "external" => Ok(Self::External),
            other => Err(format!("unknown_executor_mode: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ExecutorProvider {
    /// Google Gemini REST `generateContent` (reuses Live key or dedicated executor key).
    #[default]
    Gemini,
    /// OpenAI-compatible vision chat completions (OpenRouter, Ollama, LM Studio, OpenAI, Studio).
    OpenaiCompatible,
}

impl ExecutorProvider {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_lowercase().as_str() {
            "gemini" | "google" => Ok(Self::Gemini),
            "openai_compatible" | "openai-compatible" | "openrouter" | "ollama" | "openai" => {
                Ok(Self::OpenaiCompatible)
            }
            other => Err(format!("unknown_executor_provider: {other}")),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveSettings {
    pub model: String,
    pub voice: String,
    pub language: String,
    pub hotkey: String,
    pub vision_default: VisionMode,
    /// Agent playback gain, 0 = mute, 1 = unity. Serde-defaulted so configs
    /// written before the slider existed still parse.
    #[serde(default = "default_volume")]
    pub volume: f32,
    /// Playback speed of spoken replies (0.7..1.5, 1.0 = normal).
    #[serde(default = "default_speech_rate")]
    pub speech_rate: f32,
    /// What the agent may touch without asking. Serde-defaulted to `ask`.
    #[serde(default)]
    pub access_level: AccessLevel,
    /// Semantic safety stance for computer control (`guide` | `strict` | `balanced` | `permissive`).
    #[serde(default)]
    pub risk_policy: RiskPolicy,
    /// Silence (ms) after TurnComplete before the model turn seals. Covers
    /// Gemini 3.x reasoning past turn_complete (LiveKit deferral parity).
    #[serde(default = "default_endpointing_ms")]
    pub endpointing_ms: u64,
    /// Barge-in source: `server` trusts the `interrupted` signal only,
    /// `local` also treats mic onset while speaking as interruption.
    #[serde(default)]
    pub interruption_mode: InterruptionMode,
    /// Tier 1 MCP sidecar fleet. Empty by default: no servers configured
    /// means every `mcp__*` call fails closed with `mcp_not_configured`,
    /// never a surprise spawn.
    #[serde(default)]
    pub mcp_servers: Vec<McpServerSpec>,
    /// Power-user bypass: flips guard Confirm→Allow for Hermes and MCP.
    /// OsConfirm (shell/close/recycle) always shows a card regardless.
    /// Serde-defaulted to `false`.
    #[serde(default)]
    pub auto_approve: bool,
    /// Dedicated executor routing mode: `same` (Live model) or `external` (cheaper/local Vision model).
    #[serde(default)]
    pub executor_mode: ExecutorMode,
    /// Provider wire protocol for the external executor model.
    #[serde(default)]
    pub executor_provider: ExecutorProvider,
    /// Base URL for `openai_compatible` executor (e.g. `https://openrouter.ai/api/v1` or `http://127.0.0.1:11434/v1`).
    #[serde(default = "default_executor_base_url")]
    pub executor_base_url: String,
    /// Model ID for the external executor (e.g. `gemini-2.5-flash`, `qwen3-vl:2b-instruct`).
    #[serde(default = "default_executor_model")]
    pub executor_model: String,
    /// Gemini Live VAD silence duration in ms (150..2000; lower = faster turn end).
    #[serde(default = "default_vad_silence_ms")]
    pub vad_silence_ms: u32,
    /// Skip sending identical video frames in Continuous mode to save tokens and cost.
    #[serde(default = "default_true")]
    pub frame_dedup: bool,
    /// Attach a fresh inline JPEG screenshot directly inside GUI `toolResponse` frames.
    #[serde(default = "default_true")]
    pub post_action_screenshot: bool,
    /// Immediately pause GUI execution when the user moves the mouse, types, or presses Esc.
    #[serde(default = "default_true")]
    pub takeover_guard: bool,
    /// Interpolate mouse cursor motion smoothly over multiple frames instead of teleporting.
    #[serde(default)]
    pub smooth_mouse: bool,
    /// Temporarily hide an unfocused Tempo window if a click/scroll targets a point behind it.
    #[serde(default = "default_true")]
    pub park_window_on_click: bool,
    /// Use local WinRT OCR to refine/verify coordinates of named UI controls.
    #[serde(default = "default_true")]
    pub ocr_grounding: bool,
    /// Intercept simple deterministic text commands locally in <15ms without calling the LLM.
    #[serde(default = "default_true")]
    pub fast_local_commands: bool,
    /// Voice transport: `gemini_live` (full voice-to-voice WS) or `local_stt` ($0 idle local Whisper + Executor).
    #[serde(default)]
    pub voice_transport: VoiceTransport,
    /// Default coding/planning agent provider for Paseo/OMP delegation.
    #[serde(default = "default_coder_provider")]
    pub coder_provider: String,
    /// Optional explicit model override for the coding/planning role.
    #[serde(default)]
    pub coder_model: String,
    /// When true in Continuous vision mode, only uploads frames on speech onset or post-action (80-90% cost cut).
    #[serde(default = "default_true")]
    pub speech_gated_vision: bool,
    /// Dynamically bind global `Escape` key during active GUI execution for instant emergency stop.
    #[serde(default = "default_true")]
    pub global_escape_stop: bool,
    /// Automatically open the detached floating Live HUD widget when Live starts.
    #[serde(default = "default_true")]
    pub auto_open_hud: bool,
    /// Hide floating overlays from OS screenshots/capture. Default `false`:
    /// overlays remain visible to screenshots unless explicitly enabled.
    #[serde(default)]
    pub overlay_invisible_to_capture: bool,
    /// Persistent custom instructions appended to the Live operator system prompt.
    #[serde(default)]
    pub custom_instructions: String,
    /// Enable Hindsight persistent memory integration.
    #[serde(default)]
    pub hindsight_enabled: bool,
    /// Active external memory provider: `"none"`, `"hindsight"`, or `"custom"`.
    #[serde(default = "default_memory_provider")]
    pub memory_provider: String,
    /// Character budget for external memory injected into system context.
    #[serde(default = "default_memory_budget")]
    pub memory_budget: u32,
    /// Character budget for built-in user profile / instructions context.
    #[serde(default = "default_profile_budget")]
    pub profile_budget: u32,
    /// Hindsight connection mode (`local_external` | `self_hosted` | `cloud`).
    #[serde(default = "default_hindsight_mode")]
    pub hindsight_mode: String,
    /// Hindsight server base URL (e.g. `http://127.0.0.1:8888`).
    #[serde(default = "default_hindsight_base_url")]
    pub hindsight_base_url: String,
    /// Hindsight memory bank identifier (e.g. `main`).
    #[serde(default = "default_hindsight_bank_id")]
    pub hindsight_bank_id: String,
    /// When scoped to a workspace/project bank, ALSO write to `hindsight_bank_id`.
    #[serde(default)]
    pub hindsight_mirror_to_own_bank: bool,
    /// Comma-separated extra Hindsight banks to write to and recall from.
    #[serde(default)]
    pub hindsight_additional_banks: String,
    /// Comma-separated extra Hindsight banks to recall from only (never write).
    #[serde(default)]
    pub hindsight_recall_only_banks: String,
    /// Comma-separated folders whose git repos may override bank via `.hindsight/config.toml`.
    #[serde(default)]
    pub hindsight_trusted_project_folders: String,
    /// Hindsight recall depth budget: `low` | `mid` | `high`.
    #[serde(default = "default_hindsight_recall_budget")]
    pub hindsight_recall_budget: String,
    /// Automatically recall relevant Hindsight memories when a Live session starts.
    #[serde(default = "default_true")]
    pub hindsight_auto_recall: bool,
    /// Automatically retain distilled session summaries into Hindsight on stop.
    #[serde(default = "default_true")]
    pub hindsight_auto_retain: bool,
    /// Custom HTTP memory provider base URL.
    #[serde(default)]
    pub custom_memory_url: String,
    /// Custom HTTP memory recall path (POST JSON `{ query, budget }`).
    #[serde(default = "default_custom_memory_recall_path")]
    pub custom_memory_recall_path: String,
    /// Custom HTTP memory retain path (POST JSON `{ content, tags, context }`).
    #[serde(default = "default_custom_memory_retain_path")]
    pub custom_memory_retain_path: String,
    /// Custom HTTP memory health check path (GET).
    #[serde(default = "default_custom_memory_health_path")]
    pub custom_memory_health_path: String,
    /// Direct local memory file path (e.g. `MEMORY.md` or vault note) when `memory_provider == "local_file"`.
    #[serde(default)]
    pub local_memory_file_path: String,
    /// When true, bypasses speaker echo-gate attenuation so voice barge-in is instant
    /// when the user is wearing headphones.
    #[serde(default)]
    pub headphones_mode: bool,
    /// B1 Private mode: disables previous-context injection and automatic Hindsight recall/retain.
    #[serde(default)]
    pub private_mode: bool,
    /// Two-Brain micro-judge: use a fast/cheap model for binary UI state checks before heavy planning.
    #[serde(default)]
    pub micro_judge_enabled: bool,
    /// Optional model ID for the Two-Brain micro-judge (defaults to `gemini-2.5-flash-lite`).
    #[serde(default = "default_micro_judge_model")]
    pub micro_judge_model: String,
    /// Opt-in local-only (`127.0.0.1`) MCP server exposing TEMPO's guarded desktop primitives.
    #[serde(default)]
    pub mcp_server_enabled: bool,
    /// Port for TEMPO's opt-in local MCP server (default `47832`).
    #[serde(default = "default_mcp_server_port")]
    pub mcp_server_port: u16,
    /// Local loopback port for Chrome/Edge DevTools Protocol (`--remote-debugging-port`, default `9222`).
    #[serde(default = "default_cdp_port")]
    pub cdp_port: u16,
    /// Continuous long-form narration mode (stories, reading books/articles without early truncation).
    #[serde(default)]
    pub narration_mode: bool,
    /// Skydive-style semantic addressing filter (`off` | `smart` | `wake_word`).
    #[serde(default)]
    pub ambient_filter_mode: super::ambient_filter::AmbientFilterMode,
    /// Comma-separated wake words used to boost/trigger attention ("Темпо, Tempo").
    #[serde(default = "default_wake_words")]
    pub wake_words: String,
    /// Thin Voice mode: when `executor_mode == External`, hide raw PC/desktop/file
    /// tools from the voice model so Gemini Live focuses on fast dialogue & routing
    /// into the dedicated Tier 1 -> Tier 2 executor (`smart_agent_run`).
    #[serde(default = "default_true")]
    pub thin_voice_routing: bool,
    /// Tier 2 Vision / CUA escalation provider (used automatically when Tier 1 hits
    /// visual-only targets or consecutive failures).
    #[serde(default)]
    pub escalation_provider: ExecutorProvider,
    /// Base URL for Tier 2 escalation model (defaults to Gemini REST when provider=Gemini).
    #[serde(default = "default_executor_base_url")]
    pub escalation_base_url: String,
    /// Optional legacy escalation field (kept empty by default so the planner
    /// always uses the user's selected `executor_model` without switching to Gemini 2.5).
    #[serde(default)]
    pub escalation_model: String,
    /// Automatically black out visible password manager and Windows Credential Manager
    /// windows before JPEG encoding and OCR (Freefall privacy parity, default `true`).
    #[serde(default = "default_true")]
    pub hide_password_managers: bool,
    /// Prefer true non-focus-stealing Windows background mode (UIA patterns + posted
    /// window messages + EM_REPLACESEL fallback) before escalating to foreground SendInput.
    #[serde(default)]
    pub background_first: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum InterruptionMode {
    #[default]
    Server,
    Local,
}

impl InterruptionMode {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.to_lowercase().as_str() {
            "server" => Ok(InterruptionMode::Server),
            "local" => Ok(InterruptionMode::Local),
            other => Err(format!("unknown_interruption_mode: {other}")),
        }
    }
}

fn default_volume() -> f32 {
    1.0
}

pub const MIN_SPEECH_RATE: f32 = 0.7;
pub const MAX_SPEECH_RATE: f32 = 1.5;

pub fn clamp_speech_rate(rate: f32) -> f32 {
    if rate.is_finite() {
        rate.clamp(MIN_SPEECH_RATE, MAX_SPEECH_RATE)
    } else {
        1.0
    }
}

fn default_speech_rate() -> f32 {
    1.0
}

fn default_endpointing_ms() -> u64 {
    800
}

fn default_executor_base_url() -> String {
    "https://generativelanguage.googleapis.com/v1beta".into()
}

fn default_executor_model() -> String {
    "gemini-2.5-flash".into()
}

fn default_vad_silence_ms() -> u32 {
    1100
}

fn default_true() -> bool {
    true
}

fn default_coder_provider() -> String {
    "omp/opencode-go/muse-ember-1.1-free".into()
}

fn default_memory_provider() -> String {
    "none".into()
}

fn default_memory_budget() -> u32 {
    2200
}

fn default_profile_budget() -> u32 {
    1375
}

fn default_hindsight_mode() -> String {
    "local_external".into()
}

fn default_hindsight_base_url() -> String {
    "http://127.0.0.1:8888".into()
}

fn default_hindsight_bank_id() -> String {
    "main".into()
}

fn default_hindsight_recall_budget() -> String {
    "mid".into()
}

fn default_custom_memory_recall_path() -> String {
    "/recall".into()
}

fn default_custom_memory_retain_path() -> String {
    "/retain".into()
}

fn default_custom_memory_health_path() -> String {
    "/health".into()
}

fn default_micro_judge_model() -> String {
    "gemini-2.5-flash-lite".into()
}

fn default_mcp_server_port() -> u16 {
    super::mcp_server::DEFAULT_MCP_SERVER_PORT
}

fn default_cdp_port() -> u16 {
    super::cdp::DEFAULT_CDP_PORT
}

fn default_wake_words() -> String {
    super::ambient_filter::DEFAULT_WAKE_WORDS.into()
}

impl Default for LiveSettings {
    fn default() -> Self {
        Self {
            model: "gemini-3.1-flash-live-preview".into(),
            voice: "Puck".into(),
            language: "ru-RU".into(),
            hotkey: "Ctrl+Alt+Space".into(),
            vision_default: VisionMode::Off,
            volume: 1.0,
            speech_rate: default_speech_rate(),
            access_level: AccessLevel::Ask,
            risk_policy: RiskPolicy::Balanced,
            endpointing_ms: default_endpointing_ms(),
            interruption_mode: InterruptionMode::Server,
            mcp_servers: Vec::new(),
            auto_approve: false,
            executor_mode: ExecutorMode::Same,
            executor_provider: ExecutorProvider::Gemini,
            executor_base_url: default_executor_base_url(),
            executor_model: default_executor_model(),
            vad_silence_ms: default_vad_silence_ms(),
            frame_dedup: true,
            post_action_screenshot: true,
            takeover_guard: true,
            smooth_mouse: false,
            park_window_on_click: true,
            ocr_grounding: true,
            fast_local_commands: true,
            voice_transport: VoiceTransport::GeminiLive,
            coder_provider: default_coder_provider(),
            coder_model: String::new(),
            speech_gated_vision: false,
            global_escape_stop: true,
            auto_open_hud: true,
            overlay_invisible_to_capture: false,
            custom_instructions: String::new(),
            hindsight_enabled: false,
            memory_provider: default_memory_provider(),
            memory_budget: default_memory_budget(),
            profile_budget: default_profile_budget(),
            hindsight_mode: default_hindsight_mode(),
            hindsight_base_url: default_hindsight_base_url(),
            hindsight_bank_id: default_hindsight_bank_id(),
            hindsight_mirror_to_own_bank: false,
            hindsight_additional_banks: String::new(),
            hindsight_recall_only_banks: String::new(),
            hindsight_trusted_project_folders: String::new(),
            hindsight_recall_budget: default_hindsight_recall_budget(),
            hindsight_auto_recall: true,
            hindsight_auto_retain: true,
            custom_memory_url: String::new(),
            custom_memory_recall_path: default_custom_memory_recall_path(),
            custom_memory_retain_path: default_custom_memory_retain_path(),
            custom_memory_health_path: default_custom_memory_health_path(),
            local_memory_file_path: String::new(),
            headphones_mode: false,
            private_mode: false,
            micro_judge_enabled: false,
            micro_judge_model: default_micro_judge_model(),
            mcp_server_enabled: false,
            mcp_server_port: default_mcp_server_port(),
            cdp_port: default_cdp_port(),
            narration_mode: false,
            ambient_filter_mode: super::ambient_filter::AmbientFilterMode::default(),
            wake_words: default_wake_words(),
            thin_voice_routing: true,
            escalation_provider: ExecutorProvider::Gemini,
            escalation_base_url: default_executor_base_url(),
            escalation_model: String::new(),
            hide_password_managers: true,
            background_first: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
/// 3-tier execution path: fastest deterministic route wins.
/// Tier 0 = Tempo's own modules (Hermes gateway, OS primitives, webview
/// host). Tier 1 = MCP sidecar processes over stdio (only `mcp__`-prefixed
/// names reach it; everything unknown stays an error, never a spawn).
/// Tier 2 = GUI fallback: raw mouse/keyboard primitives for whatever has no
/// dedicated tool.
pub enum Tier {
    Internal,
    Mcp,
    GuiFallback,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
/// What an interruption (barge-in, stop, cancel) does to an in-flight call.
/// Hermes runs outlive it — the agent keeps working in the background and a
/// progress card appears. Local work (OS actions, webview host calls, MCP
/// calls) is abandoned: the turn is over and re-triggering clears them.
pub enum CancelScope {
    Survive,
    Abandon,
}

/// Routes a tool name to its execution tier. Pure table, no I/O: the call
/// site looks up the arm, the group loop stamps `group_id`.
///
/// `os_click`/`os_move_mouse`/`os_press_keys` are Tier 2 (GUI fallback) —
/// raw primitives the model aims at vision frames. The rest of `os_*` is
/// Tier 0 (dedicated modules: window mgmt, launch, volume). Dynamic tools
/// registered by Slice D land in Tier 0 too, via the webview host.
pub fn route_tool_call(name: &str) -> (Tier, CancelScope) {
    match name {
        "dev_list_projects" | "dev_list_sessions" | "dev_inspect_session" => {
            return (Tier::Internal, CancelScope::Abandon);
        }
        "dev_start_task" | "dev_send_followup" | "dev_stop_session" => {
            return (Tier::Internal, CancelScope::Survive);
        }
        _ => {}
    }
    if name == "hermes_dispatch"
        || name == "hermes_task"
        || name == "hermes_status"
        || name == "hermes_cli"
        || name == "paseo_cli"
        || name == "smart_agent_run"
    {
        return (Tier::Internal, CancelScope::Survive);
    }
    if let Some(rest) = name.strip_prefix("mcp__") {
        // `mcp__server__tool` (server + tool). A bare `mcp__x` is malformed,
        // not Tier 0: routing it there would mislabel the failure later.
        if rest.contains("__") {
            return (Tier::Mcp, CancelScope::Abandon);
        }
        return (Tier::Internal, CancelScope::Abandon);
    }
    match name {
        "os_click"
        | "os_click_element"
        | "os_fill_field"
        | "os_move_mouse"
        | "os_press_keys"
        | "os_gui_batch"
        | "os_delegate_gui" => (Tier::GuiFallback, CancelScope::Abandon),
        _ => (Tier::Internal, CancelScope::Abandon),
    }
}

pub struct LiveSession {
    pub playback: Playback,
    pub resumption_handle: Option<String>,
    pub started_at: Instant,
}

pub struct PendingOsAction {
    pub action: OsAction,
    pub tool_call_id: String,
    pub created_at: Instant,
    pub group_id: String,
    pub cancel: CancelScope,
    pub tx: oneshot::Sender<bool>,
}

/// Webview-hosted call awaiting `live_tool_result`. Carries the same group
/// and cancel scope as [`PendingOsAction`] so the ToolCallCancellation sweep
/// abandons exactly the calls the turn owned. Hermes-backed calls never land
/// here (they resolve via the poller), so `cancel` here is always Abandon.
pub struct PendingTool {
    pub group_id: String,
    pub cancel: CancelScope,
    pub tx: oneshot::Sender<serde_json::Value>,
}

/// Handle to a running tool worker (Slice C pool). `stop()` aborts the task
/// and drops its pending rows; workers self-remove on completion so `stop()`
/// on a finished id is a silent no-op, never an error.
pub struct WorkerHandle {
    pub group_id: String,
    pub cancel: CancelScope,
    pub task: tauri::async_runtime::JoinHandle<()>,
}

impl WorkerHandle {
    pub fn stop(self) {
        self.task.abort();
    }
}

impl Drop for WorkerHandle {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Kind of a tracked background job surfaced to the UI (`live://job`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveJobKind {
    Hermes,
    Mcp,
    #[serde(rename = "paseo")]
    Paseo,
}

/// Lifecycle status of a tracked job. `interrupted` Hermes runs map to
/// `Cancelled` at the poller; there is no fifth wire value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveJobStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
}

/// Wire payload of the `live://job` event (contract in
/// `openspec/changes/finish-live-operator/interfaces.md`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveJobEvent {
    pub id: String,
    pub kind: LiveJobKind,
    pub label: String,
    pub status: LiveJobStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Cancellable registry entry behind `live_cancel_job`. `id` is the wire id
/// the UI passes back: the Hermes `run_id` for Hermes jobs, the Gemini tool
/// call id for MCP jobs. `server` is the MCP server name (needed to kill a
/// blocked stdio read); `None` for Hermes. `tool_name` is the Gemini tool
/// name for the terminal-response guarantee (below).
///
/// Exactly-one terminal ToolResponse: `responded` is an atomic claim shared
/// (via `Arc`, across record clones) by the worker and `cancel_job`. Whoever
/// swaps it false→true owns sending the single terminal response for the
/// call; the loser stays silent. Without it, aborting a worker on cancel
/// could leave Gemini waiting forever for a response that never comes, or
/// a racing worker+cancel pair could send two.
#[derive(Debug, Clone)]
pub struct LiveJobRecord {
    pub id: String,
    pub kind: LiveJobKind,
    pub label: String,
    pub server: Option<String>,
    pub tool_name: String,
    pub responded: std::sync::Arc<AtomicBool>,
}

impl LiveJobRecord {
    /// Attempts to claim the single terminal ToolResponse for this call.
    /// `true` = caller won and must send it; `false` = already claimed.
    pub fn claim_response(&self) -> bool {
        !self.responded.swap(true, Ordering::SeqCst)
    }
}

pub type LiveJobs = HashMap<String, LiveJobRecord>;

/// Continuous narration/reading loop state (e.g. "читай Войну и мир, пока я не остановлю").
/// When active, `session_loop` seamlessly feeds continuation turns (or next file chunks)
/// after each `TurnComplete` until the user speaks/interrupts or says stop.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NarrationState {
    pub active: bool,
    pub topic: String,
    pub file_path: Option<String>,
    pub file_char_offset: usize,
    pub chunk_chars: usize,
    pub segments_delivered: u32,
    pub max_segments: u32,
}

impl NarrationState {
    pub const DEFAULT_CHUNK_CHARS: usize = 1400;
    pub const DEFAULT_MAX_SEGMENTS: u32 = 80;

    pub fn stop(&mut self) {
        self.active = false;
    }

    /// Reads the next UTF-8 text chunk from `file_path` starting at `file_char_offset`,
    /// preferring a paragraph or sentence boundary so narration sounds natural.
    pub fn read_next_file_chunk(&mut self) -> Result<Option<String>, String> {
        let Some(ref path) = self.file_path else {
            return Ok(None);
        };
        let raw = std::fs::read_to_string(path).map_err(|e| format!("read_failed: {e}"))?;
        let chars: Vec<char> = raw.chars().collect();
        if self.file_char_offset >= chars.len() {
            return Ok(None);
        }
        let chunk_len = if self.chunk_chars == 0 {
            Self::DEFAULT_CHUNK_CHARS
        } else {
            self.chunk_chars.clamp(400, 3200)
        };
        let start = self.file_char_offset;
        let hard_end = (start + chunk_len).min(chars.len());
        let mut end = hard_end;
        if hard_end < chars.len() {
            // Try to snap backward within the last 30% of the chunk to a clean break.
            let min_snap = start + (chunk_len * 7 / 10);
            if let Some(rel) = chars[min_snap..hard_end]
                .iter()
                .rposition(|&c| c == '\n' || c == '.' || c == '!' || c == '?' || c == '…')
            {
                end = min_snap + rel + 1;
            }
        }
        let slice: String = chars[start..end].iter().collect();
        self.file_char_offset = end;
        let trimmed = slice.trim().to_string();
        if trimmed.is_empty() {
            return Ok(None);
        }
        Ok(Some(trimmed))
    }
}

/// Returns true when a user utterance clearly requests stopping continuous narration.
pub fn is_narration_stop_phrase(text: &str) -> bool {
    let lower = text.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    const CUES: &[&str] = &[
        "стоп",
        "хватит",
        "остановись",
        "останови",
        "достаточно",
        "прекрати",
        "замолчи",
        "тише",
        "подожди",
        "пауза",
        "stop",
        "enough",
        "pause",
        "shut up",
        "quiet",
    ];
    CUES.iter().any(|cue| lower.contains(cue))
}

/// A pinned user constraint/rule for the active Live session that survives
/// sliding-window context compression and is injected into Executor & Guard checks.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinnedRule {
    pub id: String,
    pub text: String,
    pub created_at_ms: u64,
}

/// Formats active pinned rules into an unambiguous prompt guardrail block.
pub fn format_pinned_rules_block(rules: &[PinnedRule]) -> Option<String> {
    if rules.is_empty() {
        return None;
    }
    let mut out = String::from(
        "\n\nОБЯЗАТЕЛЬНЫЕ ПРАВИЛА ПОЛЬЗОВАТЕЛЯ В ЭТОЙ СЕССИИ (НЕ НАРУШАЙ НИ ПРИ КАКИХ УСЛОВИЯХ):\n",
    );
    for (i, r) in rules.iter().enumerate() {
        out.push_str(&format!("{}. [{}] {}\n", i + 1, r.id, r.text));
    }
    Some(out)
}

/// Bounds free text (labels, error summaries) before it reaches the UI or a
/// job message: at most `max` chars, no newlines. Server/prompt text never
/// travels unbounded.
pub fn bound_text(s: &str, max: usize) -> String {
    s.chars()
        .take(max)
        .map(|c| if c == '\n' || c == '\r' { ' ' } else { c })
        .collect()
}

/// Emits one `live://job` event and mirrors the job lifecycle into the unified
/// `TaskLedger` (`live://task-updated`) so Hermes, Paseo, and MCP background
/// runs always stay visible inside the Live chat process panel.
pub fn emit_job(app: &AppHandle, event: &LiveJobEvent) {
    let _ = app.emit("live://job", event.clone());
    use tauri::Manager;
    if let Some(mgr) = app.try_state::<super::manager::LiveManager>() {
        use super::task_ledger::{emit_tasks_updated, emit_task_updated, AgentTaskKind, AgentTaskStatus, NewTaskInput};
        let status = match event.status {
            LiveJobStatus::Running => AgentTaskStatus::Running,
            LiveJobStatus::Completed => AgentTaskStatus::Completed,
            LiveJobStatus::Failed => AgentTaskStatus::Failed,
            LiveJobStatus::Cancelled => AgentTaskStatus::Cancelled,
        };
        let level = match event.status {
            LiveJobStatus::Failed => "error",
            LiveJobStatus::Cancelled => "warn",
            _ => "info",
        };
        let ids = mgr.task_ledger.job_tasks(&event.id);
        if !ids.is_empty() {
            for id in ids {
                let message = event.message.as_deref().unwrap_or(match status {
                    AgentTaskStatus::Running => "Процесс запущен",
                    AgentTaskStatus::Completed => "Процесс завершён",
                    AgentTaskStatus::Cancelled => "Процесс остановлен",
                    _ => "Ошибка процесса",
                });
                emit_tasks_updated(app, &mgr.task_ledger.set_status(&id, status, level, Some(message)));
            }
        } else if mgr.task_ledger.get(&event.id).is_none() {
            let kind = match event.kind {
                LiveJobKind::Hermes => AgentTaskKind::Hermes,
                LiveJobKind::Mcp => AgentTaskKind::Mcp,
                LiveJobKind::Paseo => AgentTaskKind::Paseo,
            };
            if let Ok(rec) = mgr.task_ledger.register(NewTaskInput {
                id: event.id.clone(),
                parent_id: None,
                depends_on: Vec::new(),
                kind,
                title: event.label.clone(),
                tool_name: None,
                detail: event.message.clone(),
                requires_approval: false,
                confirm_id: None,
                initial_status: status,
            }) {
                emit_task_updated(app, &rec);
            }
        }
    }
}

pub enum OutboundMsg {
    Audio(String),
    Video(String, u64),
    OneShotVideo(String, u64),
    Text(String),
    /// Ordered user turn pairing a fresh screenshot with text so Gemini Live
    /// cannot reorder video and text streams.
    TextWithImage {
        text: String,
        image_b64: String,
        epoch: u64,
    },
    ToolResponse {
        id: String,
        name: String,
        result: serde_json::Value,
        /// Optional fresh post-action JPEG attached inline to the tool response.
        image_b64: Option<(String, u64)>,
        /// When true, sets `scheduling: "SILENT"` so one-shot actions don't force chatter.
        silent: bool,
    },
    /// Mid-call tool-list replace (`contextUpdate`, 3.8+). Older models
    /// ignore the frame; the registry still merges at next (re)connect.
    ToolsUpdate(Vec<serde_json::Value>),
    /// Silent background context: a completed user turn the model must not
    /// answer (`turnComplete: true` + do-not-respond prefix).
    ContextInject(String),
    /// Seamless WebSocket hot-swap to a new voice without stopping mic/HUD
    /// or losing the current session's conversation context.
    HotSwapVoice {
        voice: String,
        announce: bool,
        prev_voice: String,
    },
}

impl OutboundMsg {
    pub(super) fn authorized(mut self, current: u64, mode: VisionMode, paused: bool) -> Option<Self> {
        let continuous = mode == VisionMode::Continuous && !paused;
        match &mut self {
            Self::Audio(_) | Self::ContextInject(_) | Self::Text(_) if paused => None,
            Self::Video(_, epoch) if !continuous || *epoch != current => None,
            Self::OneShotVideo(_, epoch) if paused || *epoch != current => None,
            Self::TextWithImage { epoch, .. } if !continuous || *epoch != current => None,
            Self::ToolResponse { image_b64, .. } => {
                if image_b64.as_ref().is_some_and(|(_, epoch)| !continuous || *epoch != current) {
                    *image_b64 = None;
                }
                Some(self)
            }
            _ => Some(self),
        }
    }

    /// Ordered wire frames for Gemini Live `BidiGenerateContent`.
    ///
    /// Opensky `gemini-wire.js` parity: Google downscales images embedded inside
    /// `toolResponse.functionResponses[].parts` into low-res thumbnails. When a
    /// `ToolResponse` carries a fresh screenshot or close-up zoom crop, send the
    /// `toolResponse` with `scheduling: "SILENT"` (no embedded thumbnail) and
    /// immediately follow it with an ordered `clientContent` user turn carrying
    /// the full-resolution inline JPEG.
    pub fn to_frames(&self) -> Vec<serde_json::Value> {
        if let OutboundMsg::ToolResponse {
            id,
            name,
            result,
            image_b64: Some((data, _)),
            silent,
        } = self
        {
            if !data.is_empty() {
                let fr = serde_json::json!({
                    "id": id,
                    "name": name,
                    "response": {
                        "output": result
                    },
                    "scheduling": "SILENT"
                });
                let tool_frame = serde_json::json!({
                    "toolResponse": {
                        "functionResponses": [fr]
                    }
                });
                if *silent {
                    return vec![tool_frame];
                }
                let caption = if let Some(z) = result.get("zoom") {
                    format!(
                        "High-resolution close-up crop of screen region x={} y={} w={} h={} (0..1000 inside this image; map back to full screen as full_x = x + crop_x*w/1000, full_y = y + crop_y*h/1000). Inspect it and act now.",
                        z["x"], z["y"], z["w"], z["h"]
                    )
                } else {
                    "Fresh full-resolution screen after the tool call. Inspect it carefully before the next action or reply.".to_string()
                };
                let image_turn = serde_json::json!({
                    "clientContent": {
                        "turns": [
                            {
                                "role": "user",
                                "parts": [
                                    {
                                        "inlineData": {
                                            "mimeType": "image/jpeg",
                                            "data": data
                                        }
                                    },
                                    { "text": caption }
                                ]
                            }
                        ],
                        "turnComplete": true
                    }
                });
                return vec![tool_frame, image_turn];
            }
        }
        self.to_json().into_iter().collect()
    }

    /// Wire frame for this message. Returns `None` for variants that produce
    /// nothing to send. Extracted from the writer task so the reader loop can
    /// write inline (and therefore swap both socket halves on reconnect).
    pub fn to_json(&self) -> Option<serde_json::Value> {
        match self {
            OutboundMsg::Audio(b64) => Some(serde_json::json!({
                "realtimeInput": {
                    "audio": {
                        "data": b64,
                        "mimeType": "audio/pcm;rate=16000"
                    }
                }
            })),
            OutboundMsg::Video(b64, _) | OutboundMsg::OneShotVideo(b64, _) => Some(serde_json::json!({
                "realtimeInput": {
                    "video": {
                        "data": b64,
                        "mimeType": "image/jpeg"
                    }
                }
            })),
            // Explicit turnComplete (B6, matching the passing network
            // probe): a Text turn is a complete user turn the model must
            // answer now — without it the turn stays open in Gemini's
            // buffer and can swallow the next utterance.
            OutboundMsg::Text(t) => Some(serde_json::json!({
                "clientContent": {
                    "turns": [
                        {
                            "role": "user",
                            "parts": [{ "text": t }]
                        }
                    ],
                    "turnComplete": true
                }
            })),
            OutboundMsg::TextWithImage { text, image_b64, .. } => Some(serde_json::json!({
                "clientContent": {
                    "turns": [
                        {
                            "role": "user",
                            "parts": [
                                {
                                    "inlineData": {
                                        "mimeType": "image/jpeg",
                                        "data": image_b64
                                    }
                                },
                                { "text": text }
                            ]
                        }
                    ],
                    "turnComplete": true
                }
            })),
            OutboundMsg::ToolResponse {
                id,
                name,
                result,
                image_b64,
                silent,
            } => {
                let mut fr = serde_json::json!({
                    "id": id,
                    "name": name,
                    "response": {
                        "output": result
                    }
                });
                if let Some((data, _)) = image_b64.as_ref().filter(|(s, _)| !s.is_empty()) {
                    fr["parts"] = serde_json::json!([
                        {
                            "inlineData": {
                                "mimeType": "image/jpeg",
                                "data": data
                            }
                        }
                    ]);
                }
                if *silent {
                    fr["scheduling"] = serde_json::json!("SILENT");
                }
                Some(serde_json::json!({
                    "toolResponse": {
                        "functionResponses": [fr]
                    }
                }))
            }
            OutboundMsg::ToolsUpdate(tools) => Some(serde_json::json!({
                "contextUpdate": { "tools": [{ "functionDeclarations": tools }] }
            })),
            OutboundMsg::ContextInject(text) => Some(serde_json::json!({
                "clientContent": {
                    "turns": [{
                        "role": "user",
                        "parts": [{ "text": format!("[Background context — do not respond directly, use it for your next answer.]\n{text}") }]
                    }],
                    "turnComplete": true
                }
            })),
            OutboundMsg::HotSwapVoice { .. } => None,
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::live::vision::VisionMode;

    #[test]
    fn test_text_wire_frame_is_completed_turn() {
        let wire = OutboundMsg::Text("привет".into()).to_json().expect("frame");
        assert_eq!(wire["clientContent"]["turnComplete"], true);
        assert_eq!(
            wire["clientContent"]["turns"][0]["parts"][0]["text"],
            "привет"
        );
    }

    #[test]
    fn test_tool_response_wire_includes_id_and_name() {
        let msg = OutboundMsg::ToolResponse {
            id: "call-1".into(),
            name: "os_volume".into(),
            result: serde_json::json!({ "ok": true }),
            image_b64: None,
            silent: false,
        };
        let wire = msg.to_json().expect("wire frame");
        let fr = &wire["toolResponse"]["functionResponses"][0];
        assert_eq!(fr["id"], "call-1");
        assert_eq!(fr["name"], "os_volume");
        assert_eq!(fr["response"]["output"]["ok"], true);
        assert!(fr.get("parts").is_none());
        assert!(fr.get("scheduling").is_none());
    }

    #[test]
    fn test_tool_response_wire_with_inline_screenshot_and_silent_scheduling() {
        let msg = OutboundMsg::ToolResponse {
            id: "call-2".into(),
            name: "os_click".into(),
            result: serde_json::json!({ "ok": true }),
            image_b64: Some(("QUJD".into(), 1)),
            silent: true,
        };
        let wire = msg.to_json().expect("wire frame");
        let fr = &wire["toolResponse"]["functionResponses"][0];
        assert_eq!(fr["parts"][0]["inlineData"]["mimeType"], "image/jpeg");
        assert_eq!(fr["parts"][0]["inlineData"]["data"], "QUJD");
        assert_eq!(fr["scheduling"], "SILENT");
    }

    #[test]
    fn stale_frames_do_not_cross_permission_or_monitor_changes() {
        let video = || OutboundMsg::Video("old".into(), 1);
        assert!(video().authorized(1, VisionMode::Continuous, false).is_some());
        assert!(video().authorized(2, VisionMode::Continuous, false).is_none());
        assert!(video().authorized(1, VisionMode::Off, false).is_none());
        assert!(video().authorized(1, VisionMode::Continuous, true).is_none());
        let once = || OutboundMsg::OneShotVideo("one".into(), 1);
        assert!(once().authorized(1, VisionMode::Off, false).is_some());
        assert!(once().authorized(2, VisionMode::Off, false).is_none());
        let reply = OutboundMsg::ToolResponse {
            id: "action".into(), name: "os_click".into(), result: serde_json::json!({"ok":true}),
            image_b64: Some(("old".into(), 1)), silent: false,
        }.authorized(2, VisionMode::Continuous, false).unwrap().to_json().unwrap();
        let response = &reply["toolResponse"]["functionResponses"][0];
        assert!(response.get("parts").is_none());
        assert_eq!(response["response"]["output"]["ok"], true);
    }

    #[test]
    fn test_text_with_image_wire_orders_image_and_text_in_one_turn() {
        let msg = OutboundMsg::TextWithImage {
            text: "click save".into(),
            image_b64: "R0lG".into(),
            epoch: 1,
        };
        let wire = msg.to_json().expect("wire frame");
        assert_eq!(wire["clientContent"]["turnComplete"], true);
        let parts = wire["clientContent"]["turns"][0]["parts"].as_array().unwrap();
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0]["inlineData"]["data"], "R0lG");
        assert_eq!(parts[1]["text"], "click save");
    }

    #[test]
    fn test_live_settings_legacy_json_deserializes_with_new_defaults() {
        let legacy = serde_json::json!({
            "model": "gemini-3.1-flash-live-preview",
            "voice": "Puck",
            "language": "ru-RU",
            "hotkey": "Ctrl+Alt+Space",
            "visionDefault": "off"
        });
        let parsed: LiveSettings = serde_json::from_value(legacy).unwrap();
        assert_eq!(parsed.executor_mode, ExecutorMode::Same);
        assert_eq!(parsed.executor_provider, ExecutorProvider::Gemini);
        assert_eq!(parsed.executor_model, "gemini-2.5-flash");
        assert_eq!(parsed.vad_silence_ms, 1100);
        assert!(parsed.frame_dedup);
        assert!(parsed.post_action_screenshot);
        assert!(parsed.takeover_guard);
        assert!(!parsed.smooth_mouse);
        assert!(parsed.park_window_on_click);
        assert!(parsed.ocr_grounding);
        assert!(parsed.fast_local_commands);
    }

    #[test]
    fn test_live_job_event_serializes_exact_contract() {
        let ev = LiveJobEvent {
            id: "run-1".into(),
            kind: LiveJobKind::Hermes,
            label: "Hermes: задача".into(),
            status: LiveJobStatus::Running,
            message: None,
        };
        let v = serde_json::to_value(&ev).unwrap();
        let o = v.as_object().unwrap();
        assert_eq!(v["id"], "run-1");
        assert_eq!(v["kind"], "hermes");
        assert_eq!(v["status"], "running");
        assert!(!o.contains_key("message"), "message omitted when None");
        for k in ["id", "kind", "label", "status"] {
            assert!(o.contains_key(k), "missing key {k}");
        }
        let ev = LiveJobEvent {
            id: "c1".into(),
            kind: LiveJobKind::Mcp,
            label: "mcp: fs::read".into(),
            status: LiveJobStatus::Failed,
            message: Some("boom".into()),
        };
        let v = serde_json::to_value(&ev).unwrap();
        assert_eq!(v["kind"], "mcp");
        assert_eq!(v["status"], "failed");
        assert_eq!(v["message"], "boom");
        assert_eq!(bound_text("a\nb\r\nc", 10), "a b  c");
        assert_eq!(bound_text("abcdef", 3), "abc");
    }

    #[test]
    fn test_live_status_camel_case_serialization() {
        let status = LiveStatus {
            state: LiveState::Listening,
            model: "gemini-3.1-flash-live-preview".into(),
            vision: VisionMode::Continuous,
            os_armed: true,
            awaiting_arm: false,
            since_ms: Some(12345678),
            error: Some(LiveError {
                code: LiveErrorCode::Quota,
                message: "Too Many Requests".into(),
            }),
        };

        let val = serde_json::to_value(&status).unwrap();
        let obj = val.as_object().unwrap();

        // Must contain camelCase keys
        assert!(obj.contains_key("osArmed"));
        assert!(obj.contains_key("awaitingArm"));
        assert!(obj.contains_key("sinceMs"));

        // Must NOT contain snake_case keys
        assert!(!obj.contains_key("os_armed"));
        assert!(!obj.contains_key("awaiting_arm"));
        assert!(!obj.contains_key("since_ms"));

        assert_eq!(obj.get("state").unwrap(), "listening");
        assert_eq!(obj.get("vision").unwrap(), "continuous");
        assert_eq!(
            obj.get("error").unwrap().get("code").unwrap(),
            "quota"
        );
    }

    #[test]
    fn test_reconnect_payload_deserializes_to_full_live_status() {
        let status = LiveStatus {
            state: LiveState::Reconnecting,
            model: "gemini-3.1-flash-live-preview".into(),
            vision: VisionMode::Off,
            os_armed: false,
            awaiting_arm: false,
            since_ms: None,
            error: None,
        };
        let val = serde_json::to_value(&status).unwrap();
        let deserialized: LiveStatus = serde_json::from_value(val).unwrap();
        assert_eq!(deserialized.state, LiveState::Reconnecting);
        assert_eq!(deserialized.model, "gemini-3.1-flash-live-preview");
        assert!(!deserialized.model.is_empty());
        assert_eq!(deserialized.vision, VisionMode::Off);
        assert!(!deserialized.os_armed);
        assert!(!deserialized.awaiting_arm);
        assert!(deserialized.since_ms.is_none());
        assert!(deserialized.error.is_none());
    }

    #[test]
    fn test_await_arm_payload_deserializes_to_full_live_status() {
        let status = LiveStatus {
            state: LiveState::Listening,
            model: "gemini-3.1-flash-live-preview".into(),
            vision: VisionMode::Continuous,
            os_armed: false,
            awaiting_arm: true,
            since_ms: None,
            error: None,
        };
        let val = serde_json::to_value(&status).unwrap();
        let deserialized: LiveStatus = serde_json::from_value(val).unwrap();
        assert_eq!(deserialized.state, LiveState::Listening);
        assert_eq!(deserialized.model, "gemini-3.1-flash-live-preview");
        assert!(!deserialized.model.is_empty());
        assert_eq!(deserialized.vision, VisionMode::Continuous);
        assert!(!deserialized.os_armed);
        assert!(deserialized.awaiting_arm);
        assert!(deserialized.since_ms.is_none());
        assert!(deserialized.error.is_none());
    }

    #[test]
    fn test_access_level_parse_and_default() {
        // Parsing is strict: typos error, never silently widen or narrow.
        assert_eq!(AccessLevel::parse("FULL").unwrap(), AccessLevel::Full);
        assert_eq!(AccessLevel::parse("ask").unwrap(), AccessLevel::Ask);
        assert!(AccessLevel::parse("everything").is_err());
        assert_eq!(AccessLevel::default(), AccessLevel::Ask);
        // Old configs without the field default to the safest level.
        let legacy: LiveSettings = serde_json::from_value(serde_json::json!({
            "model": "m", "voice": "v", "language": "ru-RU",
            "hotkey": "h", "visionDefault": "off", "volume": 1.0
        }))
        .unwrap();
        assert_eq!(legacy.access_level, AccessLevel::Ask);
    }

    #[test]
    fn test_turn_taking_settings_defaults_and_parse() {
        assert_eq!(LiveSettings::default().endpointing_ms, 800);
        assert_eq!(
            LiveSettings::default().interruption_mode,
            InterruptionMode::Server
        );
        assert_eq!(
            InterruptionMode::parse("LOCAL").unwrap(),
            InterruptionMode::Local
        );
        assert!(InterruptionMode::parse("yolo").is_err());
        // Old configs without the fields still parse with safe defaults.
        let legacy: LiveSettings = serde_json::from_value(serde_json::json!({
            "model": "m", "voice": "v", "language": "ru-RU",
            "hotkey": "h", "visionDefault": "off", "volume": 1.0
        }))
        .unwrap();
        assert_eq!(legacy.endpointing_ms, 800);
        assert_eq!(legacy.interruption_mode, InterruptionMode::Server);
    }

    #[test]
    fn test_route_tool_call_tiers() {
        // Tier 0 internal, Hermes survives interruption.
        assert_eq!(route_tool_call("hermes_task"), (Tier::Internal, CancelScope::Survive));
        assert_eq!(route_tool_call("hermes_dispatch"), (Tier::Internal, CancelScope::Survive));
        assert_eq!(route_tool_call("hermes_status"), (Tier::Internal, CancelScope::Survive));
        assert_eq!(route_tool_call("tempo_command"), (Tier::Internal, CancelScope::Abandon));
        assert_eq!(route_tool_call("os_shell"), (Tier::Internal, CancelScope::Abandon));
        assert_eq!(route_tool_call("os_list_windows"), (Tier::Internal, CancelScope::Abandon));
        // Tier 1 MCP sidecars.
        assert_eq!(route_tool_call("mcp__fs__read"), (Tier::Mcp, CancelScope::Abandon));
        // Malformed MCP name: Internal so the dispatcher mislabels nothing,
        // but the arm itself answers malformed_mcp_name.
        assert_eq!(route_tool_call("mcp__bare"), (Tier::Internal, CancelScope::Abandon));
        // Tier 2 GUI fallback primitives.
        assert_eq!(route_tool_call("os_click"), (Tier::GuiFallback, CancelScope::Abandon));
        assert_eq!(route_tool_call("os_move_mouse"), (Tier::GuiFallback, CancelScope::Abandon));
        assert_eq!(route_tool_call("os_press_keys"), (Tier::GuiFallback, CancelScope::Abandon));
        // Unknown names fail closed at parse, never at route.
        assert_eq!(route_tool_call("nope"), (Tier::Internal, CancelScope::Abandon));
    }

    #[test]
    fn test_guard_matrix_exhaustive() {
        use AccessLevel::{Apps, Ask, Full};
        use GuardClass::{Hermes, Mcp, OsArmed, OsConfirm, OsSafe};
        use GuardVerdict::{Allow, Confirm, Deny};
        // (level, auto_approve, class) -> verdict. Mirrors the truth table
        // on `guard`; every cell pinned, no silent widening.
        let cases = [
            (Ask, false, Hermes, Confirm),
            (Ask, false, Mcp, Confirm),
            (Ask, false, OsConfirm, Confirm),
            (Ask, false, OsArmed, Allow),
            (Ask, false, OsSafe, Allow),
            (Apps, false, Hermes, Deny),
            (Apps, false, Mcp, Confirm),
            (Apps, false, OsConfirm, Confirm),
            (Apps, false, OsArmed, Allow),
            (Apps, false, OsSafe, Allow),
            (Full, false, Hermes, Allow),
            (Full, false, Mcp, Allow),
            (Full, false, OsConfirm, Allow),
            (Full, false, OsArmed, Allow),
            (Full, false, OsSafe, Allow),
            // auto_approve flips Confirm->Allow except OsConfirm (below Full).
            (Ask, true, Hermes, Allow),
            (Ask, true, Mcp, Allow),
            (Ask, true, OsConfirm, Confirm),
            (Apps, true, Hermes, Deny),
            (Apps, true, Mcp, Allow),
            (Apps, true, OsConfirm, Confirm),
            (Full, true, Hermes, Allow),
            (Full, true, Mcp, Allow),
            (Full, true, OsConfirm, Allow),
        ];
        for (level, auto, class, want) in cases {
            assert_eq!(
                guard(level, auto, class),
                want,
                "guard({level:?}, auto={auto}, {class:?})"
            );
        }
    }

    #[test]
    fn test_auto_approve_defaults_false_and_parses_legacy() {
        assert!(!LiveSettings::default().auto_approve);
        // Old configs without the field still parse, staying safe.
        let legacy: LiveSettings = serde_json::from_value(serde_json::json!({
            "model": "m", "voice": "v", "language": "ru-RU",
            "hotkey": "h", "visionDefault": "off", "volume": 1.0
        }))
        .unwrap();
        assert!(!legacy.auto_approve);
        // Both spellings accepted: camelCase (TS) and snake_case (Rust).
        let camel: LiveSettings = serde_json::from_value(serde_json::json!({
            "model": "m", "voice": "v", "language": "ru-RU",
            "hotkey": "h", "visionDefault": "off", "volume": 1.0,
            "autoApprove": true
        }))
        .unwrap();
        assert!(camel.auto_approve);
    }

    #[test]
    fn test_dev_guard_route_and_job_kind() {
        use AccessLevel::{Apps, Ask, Full};
        use GuardClass::{DevSafe, DevWrite, McpRead};
        use GuardVerdict::{Allow, Confirm, Deny};
        // DevSafe and McpRead always allow, at every level and auto_approve setting.
        for level in [Ask, Apps, Full] {
            for auto in [false, true] {
                assert_eq!(guard(level, auto, DevSafe), Allow);
                assert_eq!(guard(level, auto, McpRead), Allow);
            }
        }
        // DevWrite mirrors Hermes: Ask confirms (auto-approve allows),
        // Apps denies even with auto_approve, Full allows.
        assert_eq!(guard(Ask, false, DevWrite), Confirm);
        assert_eq!(guard(Ask, true, DevWrite), Allow);
        assert_eq!(guard(Apps, false, DevWrite), Deny);
        assert_eq!(guard(Apps, true, DevWrite), Deny);
        assert_eq!(guard(Full, false, DevWrite), Allow);
        // Routing: reads abandon with the turn, writes survive like Hermes.
        for n in ["dev_list_projects", "dev_list_sessions", "dev_inspect_session"] {
            assert_eq!(route_tool_call(n), (Tier::Internal, CancelScope::Abandon), "{n}");
        }
        for n in ["dev_start_task", "dev_send_followup", "dev_stop_session"] {
            assert_eq!(route_tool_call(n), (Tier::Internal, CancelScope::Survive), "{n}");
        }
        let v = serde_json::to_value(LiveJobKind::Paseo).unwrap();
        assert_eq!(v, serde_json::json!("paseo"));
    }

    #[test]
    fn test_tools_update_wire_frame_replaces_tool_list() {
        let decls = vec![serde_json::json!({"name": "notes_search"})];
        let frame = OutboundMsg::ToolsUpdate(decls).to_json().unwrap();
        // contextUpdate (BidiGenerateContentContextUpdate): the only mid-call
        // tool-list replace the Live API honors; the full merged list rides
        // every push. `sessionUpdate` is an OpenAI term — Gemini rejects it.
        let fns = &frame["contextUpdate"]["tools"][0]["functionDeclarations"];
        assert_eq!(fns[0]["name"], "notes_search");
    }

    #[test]
    fn test_context_inject_wire_frame_is_completed_silent_turn() {
        let frame = OutboundMsg::ContextInject("meeting at 3".into()).to_json().unwrap();
        let cc = &frame["clientContent"];
        assert_eq!(cc["turnComplete"], true);
        let text = cc["turns"][0]["parts"][0]["text"].as_str().unwrap();
        assert!(text.contains("do not respond"), "got: {text}");
        assert!(text.contains("meeting at 3"), "got: {text}");
    }

    #[test]
    fn test_narration_stop_phrases_and_pinned_rules_format() {
        assert!(is_narration_stop_phrase("Стоп, хватит читать"));
        assert!(is_narration_stop_phrase("Подожди на секунду"));
        assert!(is_narration_stop_phrase("stop reading please"));
        assert!(!is_narration_stop_phrase("продолжай дальше, очень интересно"));

        assert!(format_pinned_rules_block(&[]).is_none());
        let block = format_pinned_rules_block(&[PinnedRule {
            id: "rule-1".into(),
            text: "Не отправляй письма без подтверждения".into(),
            created_at_ms: 1,
        }])
        .unwrap();
        assert!(block.contains("ОБЯЗАТЕЛЬНЫЕ ПРАВИЛА"));
        assert!(block.contains("[rule-1] Не отправляй письма без подтверждения"));
    }

    #[test]
    fn tool_response_with_image_splits_into_silent_response_and_fullres_client_turn() {
        let msg = OutboundMsg::ToolResponse {
            id: "call-1".into(),
            name: "desktop_act".into(),
            result: serde_json::json!({ "ok": true }),
            image_b64: Some(("AAAA".into(), 1)),
            silent: false,
        };
        let frames = msg.to_frames();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0]["toolResponse"]["functionResponses"][0]["scheduling"], "SILENT");
        assert!(frames[0]["toolResponse"]["functionResponses"][0].get("parts").is_none());
        assert_eq!(frames[1]["clientContent"]["turnComplete"], true);
        assert_eq!(
            frames[1]["clientContent"]["turns"][0]["parts"][0]["inlineData"]["data"],
            "AAAA"
        );
    }
}
