//! Gemini Live voice control integration for Tempo.

pub mod audio;
pub mod hermes;
pub mod mcp;
pub mod os;
pub mod session;
pub mod vision;

use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::live::audio::{AudioOutboundQueue, LiveWatcher, Playback};
use crate::live::os::{classify_action, ActionClass, OsAction, WindowAction};
use crate::live::session::{FunctionCall, ServerEvent, SessionConfig};
use crate::live::vision::{capture_frame_throttled, MonitorRect, VisionMode};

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
    Error,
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
    /// Hermes + OS tools without per-call confirm (shell/close keep theirs).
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
/// | full  | Allow  | Confirm   | Allow   | Allow  | Allow |
///
/// `Allow*` = Allow-with-arm: the Armed check (`os_armed`, awaiting_arm
/// state, `os_not_armed` error) still applies downstream — the guard does
/// not bypass the session grant. OsConfirm never auto-allows: shell, window
/// close, and recycle always show a card, at every level.
pub fn guard(level: AccessLevel, auto_approve: bool, class: GuardClass) -> GuardVerdict {
    let base = match (level, class) {
        (AccessLevel::Apps, GuardClass::Hermes) => GuardVerdict::Deny,
        (AccessLevel::Full, GuardClass::Hermes) => GuardVerdict::Allow,
        (AccessLevel::Full, GuardClass::Mcp) => GuardVerdict::Allow,
        (_, GuardClass::OsSafe) => GuardVerdict::Allow,
        (_, GuardClass::OsArmed) => GuardVerdict::Allow,
        _ => GuardVerdict::Confirm,
    };
    match base {
        GuardVerdict::Confirm if auto_approve && class != GuardClass::OsConfirm => GuardVerdict::Allow,
        other => other,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    /// What the agent may touch without asking. Serde-defaulted to `ask`.
    #[serde(default)]
    pub access_level: AccessLevel,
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
    pub mcp_servers: Vec<mcp::McpServerSpec>,
    /// Power-user bypass: flips guard Confirm→Allow for Hermes and MCP.
    /// OsConfirm (shell/close/recycle) always shows a card regardless.
    /// Serde-defaulted to `false`.
    #[serde(default)]
    pub auto_approve: bool,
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

fn default_endpointing_ms() -> u64 {
    800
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
            access_level: AccessLevel::Ask,
            endpointing_ms: default_endpointing_ms(),
            interruption_mode: InterruptionMode::Server,
            mcp_servers: Vec::new(),
            auto_approve: false,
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
    if name == "hermes_dispatch" || name == "hermes_task" || name == "hermes_status" {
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
        "os_click" | "os_move_mouse" | "os_press_keys" => (Tier::GuiFallback, CancelScope::Abandon),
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
enum OutboundMsg {
    Audio(String),
    Video(String),
    Text(String),
    ToolResponse {
        id: String,
        result: serde_json::Value,
    },
    /// Mid-call tool-list replace (`session.update`, 3.8+). Older models
    /// ignore the frame; the registry still merges at next (re)connect.
    ToolsUpdate(Vec<serde_json::Value>),
    /// Silent background context: a completed user turn the model must not
    /// answer (`turnComplete: true` + do-not-respond prefix).
    ContextInject(String),
}

impl OutboundMsg {
    /// Wire frame for this message. Returns `None` for variants that produce
    /// nothing to send. Extracted from the writer task so the reader loop can
    /// write inline (and therefore swap both socket halves on reconnect).
    fn to_json(&self) -> Option<serde_json::Value> {
        match self {
            OutboundMsg::Audio(b64) => Some(serde_json::json!({
                "realtimeInput": {
                    "audio": {
                        "data": b64,
                        "mimeType": "audio/pcm;rate=16000"
                    }
                }
            })),
            OutboundMsg::Video(b64) => Some(serde_json::json!({
                "realtimeInput": {
                    "video": {
                        "data": b64,
                        "mimeType": "image/jpeg"
                    }
                }
            })),
            OutboundMsg::Text(t) => Some(serde_json::json!({
                "clientContent": {
                    "turns": [
                        {
                            "role": "user",
                            "parts": [{ "text": t }]
                        }
                    ]
                }
            })),
            OutboundMsg::ToolResponse { id, result } => Some(serde_json::json!({
                "toolResponse": {
                    "functionResponses": [
                        {
                            "id": id,
                            "response": {
                                "output": result
                            }
                        }
                    ]
                }
            })),
            OutboundMsg::ToolsUpdate(tools) => Some(serde_json::json!({
                "sessionUpdate": { "tools": [{ "functionDeclarations": tools }] }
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
        }
    }
}

pub struct LiveManager {
    app: AppHandle,
    inner: Arc<Mutex<Option<LiveSession>>>,
    capture: Arc<crate::stt::capture::AudioCaptureState>,
    settings: Arc<RwLock<LiveSettings>>,
    state: Arc<RwLock<LiveState>>,
    os_armed: Arc<AtomicBool>,
    awaiting_arm: Arc<AtomicBool>,
    vision_mode: Arc<RwLock<VisionMode>>,
    last_error: Arc<RwLock<Option<LiveError>>>,
    since_ms: Arc<AtomicU64>,
    last_monitor: Arc<RwLock<Option<MonitorRect>>>,
    pending_os: Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pending_tools: Arc<Mutex<HashMap<String, PendingTool>>>,
    open_hermes_runs: Arc<Mutex<HashMap<String, hermes::OpenRun>>>,
    outbound_tx: Arc<Mutex<Option<mpsc::Sender<OutboundMsg>>>>,
    capture_handle: Arc<std::sync::Mutex<Option<crate::stt::capture::AudioCaptureHandle>>>,
    /// Tier 1 MCP sidecar fleet. std Mutex: held only for checkout/retire
    /// (no .await under it), so a blocking lock can never stall the loop.
    mcp: Arc<std::sync::Mutex<mcp::McpSupervisor>>,
    /// Slice C worker pool: call-id-keyed background tool tasks. Removing a
    /// handle aborts its task via Drop; workers self-remove on completion.
    workers: Arc<Mutex<HashMap<String, WorkerHandle>>>,
    /// Slice D dynamic tools: webview-registered declarations by name, merged
    /// with `default_tool_declarations()` at `start()` and on reconnect.
    extra_tools: Arc<RwLock<HashMap<String, serde_json::Value>>>,
    /// Slice D mic gate: when true the LiveWatcher drops chunks before the
    /// queue, so the model hears silence but the session stays alive.
    mic_muted: Arc<AtomicBool>,
    /// Slice D vision target: monitor id override for capture; `None` keeps
    /// the cursor-following default.
    vision_target: Arc<RwLock<Option<u32>>>,
}

impl LiveManager {
    pub fn new(app: AppHandle, capture: Arc<crate::stt::capture::AudioCaptureState>) -> Self {
        Self {
            app,
            inner: Arc::new(Mutex::new(None)),
            capture,
            settings: Arc::new(RwLock::new(LiveSettings::default())),
            state: Arc::new(RwLock::new(LiveState::Idle)),
            os_armed: Arc::new(AtomicBool::new(false)),
            awaiting_arm: Arc::new(AtomicBool::new(false)),
            vision_mode: Arc::new(RwLock::new(VisionMode::Off)),
            last_error: Arc::new(RwLock::new(None)),
            since_ms: Arc::new(AtomicU64::new(0)),
            last_monitor: Arc::new(RwLock::new(None)),
            pending_os: Arc::new(Mutex::new(HashMap::new())),
            pending_tools: Arc::new(Mutex::new(HashMap::new())),
            open_hermes_runs: Arc::new(Mutex::new(HashMap::new())),
            outbound_tx: Arc::new(Mutex::new(None)),
            capture_handle: Arc::new(std::sync::Mutex::new(None)),
            mcp: Arc::new(std::sync::Mutex::new(mcp::McpSupervisor::new(
                Duration::from_secs(30),
            ))),
            workers: Arc::new(Mutex::new(HashMap::new())),
            extra_tools: Arc::new(RwLock::new(HashMap::new())),
            mic_muted: Arc::new(AtomicBool::new(false)),
            vision_target: Arc::new(RwLock::new(None)),
        }
    }

    pub fn status(&self) -> LiveStatus {
        let state = *self.state.read().unwrap();
        let model = self.settings.read().unwrap().model.clone();
        let vision = *self.vision_mode.read().unwrap();
        let os_armed = self.os_armed.load(Ordering::SeqCst);
        let awaiting_arm = self.awaiting_arm.load(Ordering::SeqCst);
        let since_raw = self.since_ms.load(Ordering::SeqCst);
        let since_ms = if since_raw > 0 { Some(since_raw) } else { None };
        let error = self.last_error.read().unwrap().clone();

        LiveStatus {
            state,
            model,
            vision,
            os_armed,
            awaiting_arm,
            since_ms,
            error,
        }
    }

    fn emit_state(&self) {
        let st = self.status();
        let _ = self.app.emit("live://state", st);
    }

    fn set_state(&self, next: LiveState) {
        *self.state.write().unwrap() = next;
        self.emit_state();
    }

    fn set_error(&self, err: LiveError) {
        *self.last_error.write().unwrap() = Some(err);
        *self.state.write().unwrap() = LiveState::Error;
        self.emit_state();
    }

    /// True while a session holds the microphone. Deliberately synchronous: the
    /// dictation driver runs on a bare std thread and cannot `.await`, and both
    /// features must see the same answer or they race for the input device.
    pub fn is_active(&self) -> bool {
        let s = *self.state.read().unwrap();
        matches!(
            s,
            LiveState::Connecting
                | LiveState::Listening
                | LiveState::Thinking
                | LiveState::Speaking
                | LiveState::Reconnecting
        )
    }

    pub async fn start(&self) -> Result<LiveStatus, String> {
        // 1. Refuse if dictation is recording
        if let Some(stt) = self.app.try_state::<crate::stt::SttState>() {
            if stt.capture_state.is_recording() {
                self.set_error(LiveError {
                    code: LiveErrorCode::Busy,
                    message: "Microphone is busy with dictation".into(),
                });
                return Err("busy".into());
            }
        }

        // 2. Validate API key presence
        let api_key = match crate::credentials::get_live() {
            Some(k) if !k.trim().is_empty() => k,
            _ => {
                self.set_error(LiveError {
                    code: LiveErrorCode::NoKey,
                    message: "No Google Live API key configured".into(),
                });
                return Err("no_key".into());
            }
        };

        // 3. Check microphone device availability
        let has_mic = crate::stt::capture::input_devices()
            .map(|d| !d.is_empty())
            .unwrap_or(false);
        if !has_mic {
            self.set_error(LiveError {
                code: LiveErrorCode::NoMic,
                message: "No audio input device available".into(),
            });
            return Err("no_mic".into());
        }

        // Reset session flags
        self.os_armed.store(false, Ordering::SeqCst);
        self.awaiting_arm.store(false, Ordering::SeqCst);
        *self.last_error.write().unwrap() = None;

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        self.since_ms.store(now_ms, Ordering::SeqCst);
        self.set_state(LiveState::Connecting);

        let cfg_snap = self.settings.read().unwrap().clone();
        let session_cfg = SessionConfig {
            model: cfg_snap.model,
            voice: cfg_snap.voice,
            system_instruction: "Ты — Tempo, голосовой персональный ассистент для управления ПК и приложением. Отвечай кратко, чётко и естественно на русском языке.".into(),
            language_hint: cfg_snap.language,
        };
        // Tier 1 fleet follows settings: register the configured sidecars now
        // so the dispatcher can check out clients mid-turn. Spawns stay lazy
        // (first call), so a dead binary never blocks session start.
        self.mcp.lock().unwrap().sync_servers(&cfg_snap.mcp_servers);

        let tools = merged_tool_declarations(self);

        // Connect WSS
        let (ws_stream, _ack) = match session::connect(&api_key, &session_cfg, tools).await {
            Ok(res) => res,
            Err(err) => {
                self.set_error(err);
                return Err("connection_failed".into());
            }
        };

        // Setup playback
        let playback = match Playback::new() {
            Ok(p) => p,
            Err(err) => {
                self.set_error(err);
                return Err("audio_playback_failed".into());
            }
        };
        playback.set_volume(self.settings.read().unwrap().volume);

        // Setup microphone watcher
        let audio_queue = Arc::new(AudioOutboundQueue::new());
        let watcher = Arc::new(LiveWatcher::new(Arc::clone(&audio_queue), Arc::clone(&self.mic_muted)));
        self.capture.set_audio_watchers(vec![watcher]);
        self.capture.begin_session();

        // Start background capture if not running
        let cap_opts = crate::stt::capture::CaptureOptions::default();
        match crate::stt::capture::start_audio_capture(cap_opts, (*self.capture).clone()) {
            Ok(h) => {
                *self.capture_handle.lock().unwrap() = Some(h);
            }
            Err(e) => {
                self.set_error(LiveError {
                    code: LiveErrorCode::NoMic,
                    message: format!("Failed to start capture: {e}"),
                });
                return Err("capture_failed".into());
            }
        }

        let (out_tx, out_rx) = mpsc::channel::<OutboundMsg>(64);
        *self.outbound_tx.lock().await = Some(out_tx.clone());

        let session = LiveSession {
            playback,
            resumption_handle: None,
            started_at: Instant::now(),
        };
        *self.inner.lock().await = Some(session);

        self.set_state(LiveState::Listening);

        // Spawn session runner
        spawn_session_loop(
            self.app.clone(),
            api_key,
            session_cfg,
            ws_stream,
            audio_queue,
            out_rx,
            Arc::clone(&self.inner),
            Arc::clone(&self.state),
            Arc::clone(&self.os_armed),
            Arc::clone(&self.awaiting_arm),
            Arc::clone(&self.vision_mode),
            Arc::clone(&self.last_error),
            Arc::clone(&self.last_monitor),
            Arc::clone(&self.pending_os),
            Arc::clone(&self.pending_tools),
            Arc::clone(&self.open_hermes_runs),
            out_tx,
            Arc::clone(&self.settings),
            Arc::clone(&self.capture),
            Arc::clone(&self.mcp),
            Arc::clone(&self.workers),
            Arc::clone(&self.vision_target),
            Arc::clone(&self.extra_tools),
        );

        Ok(self.status())
    }

    pub async fn stop(&self) -> Result<LiveStatus, String> {
        // Drop session outbound transmitter to terminate socket worker
        {
            let mut tx_guard = self.outbound_tx.lock().await;
            *tx_guard = None;
        }

        // Stop audio capture
        self.capture.clear_audio_watchers();
        if let Some(h) = self.capture_handle.lock().unwrap().take() {
            let _ = h.stop();
        }

        // Clear active session
        {
            let mut inner = self.inner.lock().await;
            if let Some(sess) = inner.take() {
                sess.playback.flush();
            }
        }

        // Clear pending actions
        {
            let mut tools = self.pending_tools.lock().await;
            tools.clear();
        }
        {
            let mut pending_os = self.pending_os.lock().await;
            pending_os.clear();
        }
        {
            let mut runs = self.open_hermes_runs.lock().await;
            runs.clear();
        }
        // Abort in-flight tool workers (Drop aborts each task).
        {
            let mut workers = self.workers.lock().await;
            workers.clear();
        }
        self.os_armed.store(false, Ordering::SeqCst);
        self.awaiting_arm.store(false, Ordering::SeqCst);
        self.since_ms.store(0, Ordering::SeqCst);
        *self.last_error.write().unwrap() = None;
        self.set_state(LiveState::Idle);

        Ok(self.status())
    }
}

pub fn default_tool_declarations() -> Vec<serde_json::Value> {
    serde_json::json!([
        {
            "name": "hermes_dispatch",
            "description": "Передать задачу автономному агенту Hermes на этой рабочей станции. Подходит для сложных многошаговых действий, поиска, разработки и управления системой.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "input": {
                        "type": "STRING",
                        "description": "Текст задания или команды для агента Hermes"
                    },
                    "session_id": {
                        "type": "STRING",
                        "description": "Необязательный идентификатор сессии для продолжения диалога"
                    }
                },
                "required": ["input"]
            }
        },
        {
            "name": "hermes_task",
            "description": "Поручить открытую задачу автономному агенту Hermes: разработка, исследование, многошаговая работа с файлами и приложениями. Делегируй сюда всё, что не решается одним локальным действием. НЕ используй для: болтовни, действий внутри Tempo (будильники, задачи, заметки — это tempo_command), быстрых переключений ОС (громкость, окна). Hermes работает минуты в фоне; его прогресс озвучивается автоматически.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "task": {
                        "type": "STRING",
                        "description": "Формулировка задачи своими словами: цель, контекст, ожидаемый результат"
                    },
                    "context": {
                        "type": "STRING",
                        "description": "Необязательный контекст: пути, имена, ограничения"
                    }
                },
                "required": ["task"]
            }
        },
        {
            "name": "hermes_status",
            "description": "Проверить текущее состояние выполнения задачи Hermes по её идентификатору run_id.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "run_id": {
                        "type": "STRING",
                        "description": "Идентификатор задачи run_id, полученный при вызове hermes_dispatch"
                    }
                },
                "required": ["run_id"]
            }
        },
        {
            "name": "tempo_command",
            "description": "Выполнить действие в приложении Tempo. Внутри — обычная фраза пользователя, как если бы он напечатал её в чат: «поставь будильник на 7:00», «создай задачу купить хлеб», «запусти помодоро на 25 минут», «открой заметки». Список возможностей задаёт приложение, а не ты.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "command": {
                        "type": "STRING",
                        "description": "Фраза на языке пользователя, без твоих добавлений"
                    }
                },
                "required": ["command"]
            }
        },
        {
            "name": "tempo_context",
            "description": "Что сейчас в Tempo: открытый экран, активный таймер, ближайший будильник. Вызывай перед вопросом «что сейчас / сколько осталось / что дальше».",
            "parameters": {
                "type": "OBJECT",
                "properties": {}
            }
        },
        {
            "name": "os_list_apps",
            "description": "Разрешённые к запуску приложения. Вызывай перед os_launch_app, если не уверен в имени.",
            "parameters": {
                "type": "OBJECT",
                "properties": {}
            }
        },
        {
            "name": "os_launch_app",
            "description": "Запустить приложение из разрешённого списка.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "name": {
                        "type": "STRING",
                        "description": "Имя из os_list_apps"
                    }
                },
                "required": ["name"]
            }
        },
        {
            "name": "os_list_windows",
            "description": "Заголовки открытых окон, чтобы не угадывать.",
            "parameters": {
                "type": "OBJECT",
                "properties": {}
            }
        },
        {
            "name": "os_focus_window",
            "description": "Переключиться на окно по подстроке заголовка.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "title": {
                        "type": "STRING",
                        "description": "Подстрока заголовка, регистр не важен"
                    }
                },
                "required": ["title"]
            }
        },
        {
            "name": "os_window_action",
            "description": "Свернуть, развернуть или закрыть окно. close требует подтверждения пользователя.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "title": { "type": "STRING" },
                    "action": {
                        "type": "STRING",
                        "enum": ["minimize", "maximize", "close"]
                    }
                },
                "required": ["title", "action"]
            }
        },
        {
            "name": "os_type_text",
            "description": "Напечатать текст в активное окно. Требует, чтобы пользователь разрешил управление ПК в этой сессии.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "text": { "type": "STRING" }
                },
                "required": ["text"]
            }
        },
        {
            "name": "os_press_keys",
            "description": "Нажать сочетание клавиш в активном окне, например [\"CTRL\",\"S\"] или [\"ENTER\"].",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "keys": {
                        "type": "ARRAY",
                        "items": { "type": "STRING" }
                    }
                },
                "required": ["keys"]
            }
        },
        {
            "name": "os_click",
            "description": "Клик в точке кадра, который ты видел через os_look_at_screen. Координаты — целые числа сетки 0..1000 от левого верхнего угла кадра, не пиксели и не доли.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "x": { "type": "INTEGER" },
                    "y": { "type": "INTEGER" },
                    "button": {
                        "type": "STRING",
                        "enum": ["left", "right", "middle"]
                    }
                },
                "required": ["x", "y"]
            }
        },
        {
            "name": "os_move_mouse",
            "description": "Перевести курсор в точку кадра (сетка 0..1000).",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "x": { "type": "INTEGER" },
                    "y": { "type": "INTEGER" }
                },
                "required": ["x", "y"]
            }
        },
        {
            "name": "os_scroll",
            "description": "Прокрутить активное окно. Отрицательный dy — вверх.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "dx": { "type": "INTEGER" },
                    "dy": { "type": "INTEGER" }
                }
            }
        },
        {
            "name": "os_volume",
            "description": "Изменить громкость системы шагами по 2 процента.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "delta": {
                        "type": "INTEGER",
                        "description": "−100..100"
                    }
                },
                "required": ["delta"]
            }
        },
        {
            "name": "os_lock_screen",
            "description": "Заблокировать рабочую станцию.",
            "parameters": {
                "type": "OBJECT",
                "properties": {}
            }
        },
        {
            "name": "os_recycle_file",
            "description": "Переместить файл в корзину. Только абсолютный путь внутри домашнего каталога пользователя; удаления без возможности восстановления у тебя нет.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "path": {
                        "type": "STRING",
                        "description": "Абсолютный путь"
                    }
                },
                "required": ["path"]
            }
        },
        {
            "name": "os_shell",
            "description": "Выполнить команду оболочки. Всегда показывается пользователю на подтверждение; без него не выполняется.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "command": { "type": "STRING" }
                },
                "required": ["command"]
            }
        },
        {
            "name": "os_look_at_screen",
            "description": "Посмотреть на экран. once — один кадр сейчас, continuous — обновлять раз в секунду, off — прекратить.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "mode": {
                        "type": "STRING",
                        "enum": ["once", "continuous", "off"]
                    }
                },
                "required": ["mode"]
            }
        }
    ])
    .as_array()
    .cloned()
    .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Tauri Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn live_start(
    _app: AppHandle,
    manager: State<'_, LiveManager>,
) -> Result<LiveStatus, String> {
    manager.start().await
}

#[tauri::command]
pub async fn live_stop(manager: State<'_, LiveManager>) -> Result<LiveStatus, String> {
    manager.stop().await
}

#[tauri::command]
pub fn live_status(manager: State<'_, LiveManager>) -> LiveStatus {
    manager.status()
}

/// Microphone level of the running session, 0..1, for the audio visualizer.
///
/// Reads the same `AudioCaptureState` that feeds the websocket, so the animation
/// shows what the model actually hears rather than a second, unsynchronised probe
/// competing for the device.
#[tauri::command]
pub fn live_mic_level(manager: State<'_, LiveManager>) -> f32 {
    if !manager.is_active() {
        return 0.0;
    }
    if manager.mic_muted.load(Ordering::SeqCst) {
        return 0.0;
    }
    manager.capture.level().clamp(0.0, 1.0)
}

/// Agent output level 0..1, for the presence mark. Same contract as the mic
/// level: 0 while idle, smoothed RMS while the session runs.
#[tauri::command]
pub async fn live_agent_level(manager: State<'_, LiveManager>) -> Result<f32, String> {
    if !manager.is_active() {
        return Ok(0.0);
    }
    Ok(manager
        .inner
        .lock()
        .await
        .as_ref()
        .map(|s| s.playback.take_level())
        .unwrap_or(0.0))
}

/// Sets agent playback gain (0 = mute, 1 = unity, max 1.5). Persists into the
/// in-memory settings and applies to the live sink at once.
#[tauri::command]
pub async fn live_set_volume(
    volume: f32,
    manager: State<'_, LiveManager>,
) -> Result<LiveSettings, String> {
    let v = volume.clamp(0.0, 1.5);
    manager.settings.write().unwrap().volume = v;
    if let Some(s) = manager.inner.lock().await.as_ref() {
        s.playback.set_volume(v);
    }
    manager.emit_state();
    Ok(manager.settings.read().unwrap().clone())
}

#[tauri::command]
pub async fn live_send_text(
    text: String,
    manager: State<'_, LiveManager>,
) -> Result<(), String> {
    if !manager.is_active() {
        return Err("session_not_active".into());
    }
    if let Some(tx) = manager.outbound_tx.lock().await.as_ref() {
        tx.send(OutboundMsg::Text(text))
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err("session_not_active".into())
    }
}

#[tauri::command]
pub async fn live_set_vision(
    mode: String,
    manager: State<'_, LiveManager>,
) -> Result<LiveStatus, String> {
    let parsed_mode = VisionMode::parse(&mode)?;

    *manager.vision_mode.write().unwrap() = parsed_mode;

    if parsed_mode == VisionMode::Once || parsed_mode == VisionMode::Continuous {
        let target = *manager.vision_target.read().unwrap();
        if let Ok(frame) = capture_frame_throttled(target) {
            *manager.last_monitor.write().unwrap() = Some(frame.monitor);
            let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
            if let Some(tx) = manager.outbound_tx.lock().await.as_ref() {
                let _ = tx.send(OutboundMsg::Video(b64)).await;
            }
        }
    } else {
        // Vision off means the model no longer has a picture of this screen, so a
        // click must not resolve against the geometry of a frame it cannot see.
        // Clearing the monitor makes `os::execute` answer `vision_required`.
        *manager.last_monitor.write().unwrap() = None;
    }

    manager.emit_state();
    Ok(manager.status())
}

#[tauri::command]
pub async fn live_arm_os(
    armed: bool,
    manager: State<'_, LiveManager>,
) -> Result<LiveStatus, String> {
    manager.os_armed.store(armed, Ordering::SeqCst);
    if armed {
        manager.awaiting_arm.store(false, Ordering::SeqCst);
    }
    manager.emit_state();
    Ok(manager.status())
}
/// Validates webview-hosted tool declarations: each needs a string `name`
/// outside the reserved prefixes plus a string `description`. Pure (no
/// manager access) so unit tests cover it without a Tauri `State`.
fn validate_declarations(declarations: &[serde_json::Value]) -> Result<Vec<String>, String> {
    let mut names = Vec::with_capacity(declarations.len());
    for decl in declarations {
        let name = decl.get("name").and_then(|n| n.as_str()).ok_or_else(|| {
            format!("invalid declaration (missing name): {decl}")
        })?;
        if name.starts_with("tempo_")
            || name.starts_with("hermes_")
            || name.starts_with("os_")
            || name.starts_with("mcp__")
        {
            return Err(format!("reserved tool name: {name}"));
        }
        if decl.get("description").and_then(|d| d.as_str()).is_none() {
            return Err(format!("missing description: {name}"));
        }
        names.push(name.to_string());
    }
    Ok(names)
}

/// Registers webview-hosted tool declarations mid-call (Slice D D1). Names
/// must be fresh (`tempo_`/`hermes_`/`os_`/`mcp__` are reserved) and carry a
/// string `description`; invalid entries are rejected with the offending
/// name, never half-registered. On 3.8+ the merged list pushes via
/// `session.update`; older models get the tools at next (re)connect.
#[tauri::command]
pub async fn live_tools_register(
    declarations: Vec<serde_json::Value>,
    manager: State<'_, LiveManager>,
) -> Result<Vec<String>, String> {
    let names = validate_declarations(&declarations)?;
    {
        let mut extra = manager.extra_tools.write().unwrap();
        for (decl, name) in declarations.into_iter().zip(names.iter()) {
            extra.insert(name.clone(), decl);
        }
    }
    push_tool_update(&manager).await;
    Ok(names)
}

/// Unregisters webview-hosted tools by name. Unknown names are ignored (the
/// call is idempotent); reserved builtins can never be removed this way.
#[tauri::command]
pub async fn live_tools_unregister(
    names: Vec<String>,
    manager: State<'_, LiveManager>,
) -> Result<Vec<String>, String> {
    {
        let mut extra = manager.extra_tools.write().unwrap();
        for name in &names {
            extra.remove(name);
        }
    }
    push_tool_update(&manager).await;
    Ok(names)
}

/// Pushes the merged tool list to the running session, if any. Best-effort
/// by design: on models without `session.update` the registration still
/// lands (start/reconnect merge it), only the mid-call push is a no-op.
async fn push_tool_update(manager: &LiveManager) {
    let Some(tx) = manager.outbound_tx.lock().await.as_ref().cloned() else {
        return;
    };
    let tools = merged_tool_declarations(manager);
    let _ = tx.send(OutboundMsg::ToolsUpdate(tools)).await;
}

/// Default declarations plus webview-registered extras, extras sorted by
/// name for a stable frame across pushes.
fn merged_tool_declarations(manager: &LiveManager) -> Vec<serde_json::Value> {
    let mut tools = default_tool_declarations();
    let extra = manager.extra_tools.read().unwrap();
    let mut names: Vec<&String> = extra.keys().collect();
    names.sort();
    for name in names {
        if let Some(decl) = extra.get(name) {
            tools.push(decl.clone());
        }
    }
    tools
}

/// Injects context text as a completed user turn (`turnComplete: true`) that
/// the model must not answer: the prefix marks it as background, and the
/// completed turn means no response is generated for it.
#[tauri::command]
pub async fn live_inject_context(
    text: String,
    manager: State<'_, LiveManager>,
) -> Result<(), String> {
    if !manager.is_active() {
        return Err("session_not_active".into());
    }
    if text.trim().is_empty() {
        return Err("empty_context".into());
    }
    if let Some(tx) = manager.outbound_tx.lock().await.as_ref() {
        tx.send(OutboundMsg::ContextInject(text))
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    } else {
        Err("session_not_active".into())
    }
}

/// Mutes/unmutes the microphone gate: muted chunks are dropped before the
/// outbound queue, so the model hears silence while the session stays alive.
/// `live_mic_level` reports 0 while muted, matching what the model hears.
#[tauri::command]
pub fn live_set_mic_muted(muted: bool, manager: State<'_, LiveManager>) -> bool {
    manager.mic_muted.store(muted, Ordering::SeqCst);
    muted
}

/// Switches the vision target monitor mid-call. `None` (or omitted id)
/// restores cursor-following. The next frame (manual or pump) uses it; the
/// stale cached frame is dropped so the model never sees the old screen.
#[tauri::command]
pub async fn live_set_vision_target(
    monitor_id: Option<u32>,
    manager: State<'_, LiveManager>,
) -> Result<(), String> {
    *manager.vision_target.write().unwrap() = monitor_id;
    crate::live::vision::drop_cached_frame();
    manager.emit_state();
    Ok(())
}
#[tauri::command]
pub async fn live_tool_result(
    id: String,
    result: serde_json::Value,
    manager: State<'_, LiveManager>,
) -> Result<(), String> {
    let mut pending = manager.pending_tools.lock().await;
    if let Some(entry) = pending.remove(&id) {
        let _ = entry.tx.send(result);
        Ok(())
    } else {
        Err("unknown_tool_call_id".into())
    }
}

#[tauri::command]
pub async fn live_confirm(
    id: String,
    approved: bool,
    manager: State<'_, LiveManager>,
) -> Result<(), String> {
    let mut pending = manager.pending_os.lock().await;
    if let Some(item) = pending.remove(&id) {
        let _ = item.tx.send(approved);
        Ok(())
    } else {
        Err("unknown_confirm_id".into())
    }
}

#[tauri::command]
pub fn live_settings_get(manager: State<'_, LiveManager>) -> LiveSettings {
    manager.settings.read().unwrap().clone()
}

#[tauri::command]
pub fn live_settings_set(
    patch: serde_json::Value,
    manager: State<'_, LiveManager>,
) -> Result<LiveSettings, String> {
    let mut current = manager.settings.write().unwrap();
    if let Some(m) = patch.get("model").and_then(|v| v.as_str()) {
        current.model = m.to_string();
    }
    if let Some(v) = patch.get("voice").and_then(|v| v.as_str()) {
        current.voice = v.to_string();
    }
    if let Some(l) = patch.get("language").and_then(|v| v.as_str()) {
        current.language = l.to_string();
    }
    if let Some(h) = patch.get("hotkey").and_then(|v| v.as_str()) {
        current.hotkey = h.to_string();
    }
    if let Some(vd) = patch
        .get("visionDefault")
        .or_else(|| patch.get("vision_default"))
        .and_then(|v| v.as_str())
    {
        current.vision_default = match vd.to_lowercase().as_str() {
            "continuous" => VisionMode::Continuous,
            "once" => VisionMode::Once,
            _ => VisionMode::Off,
        };
    }
    if let Some(al) = patch
        .get("accessLevel")
        .or_else(|| patch.get("access_level"))
        .and_then(|v| v.as_str())
    {
        current.access_level = AccessLevel::parse(al)?;
    }
    if let Some(ms) = patch
        .get("endpointingMs")
        .or_else(|| patch.get("endpointing_ms"))
        .and_then(|v| v.as_u64())
    {
        current.endpointing_ms = ms.min(5000);
    }
    if let Some(im) = patch
        .get("interruptionMode")
        .or_else(|| patch.get("interruption_mode"))
        .and_then(|v| v.as_str())
    {
        current.interruption_mode = InterruptionMode::parse(im)?;
    }
    if let Some(servers) = patch
        .get("mcpServers")
        .or_else(|| patch.get("mcp_servers"))
    {
        // Whole-fleet replace: partial merges would strand renamed servers.
        // Rejected mid-session: a running turn may hold a checked-out client
        // whose spec just vanished. Stop the session, edit, start again.
        if manager.is_active() {
            return Err("mcp_fleet_locked_while_active".into());
        }
        current.mcp_servers = serde_json::from_value(servers.clone())
            .map_err(|e| format!("invalid mcp_servers: {e}"))?;
        manager.mcp.lock().unwrap().sync_servers(&current.mcp_servers);
    }
    if let Some(aa) = patch
        .get("autoApprove")
        .or_else(|| patch.get("auto_approve"))
        .and_then(|v| v.as_bool())
    {
        current.auto_approve = aa;
    }
    Ok(current.clone())
}

#[tauri::command]
pub async fn live_set_key(key: String) -> Result<(), String> {
    crate::credentials::set_live(&key)
}

#[tauri::command]
pub async fn live_check_key() -> Result<KeyCheck, String> {
    let key = match crate::credentials::get_live() {
        Some(k) if !k.trim().is_empty() => k,
        _ => return Ok(KeyCheck { ok: false, code: Some("no_key".into()) }),
    };

    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models?key={}",
        percent_encoding::utf8_percent_encode(&key, percent_encoding::NON_ALPHANUMERIC)
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "client_build_failed".to_string())?;

    // A reqwest error's Display embeds the request URL — and the URL carries the
    // key (`?key=...`). Passing it through put the secret on the IPC wire and into
    // any log the UI writes. Report a class, never the original string.
    let resp = match client.get(&url).send().await {
        Ok(r) => r,
        Err(e) => {
            let class = if e.is_timeout() {
                "network_timeout"
            } else if e.is_connect() {
                "network_unreachable"
            } else {
                "network_error"
            };
            return Ok(KeyCheck { ok: false, code: Some(class.into()) });
        }
    };

    let status = resp.status();
    if status.is_success() {
        Ok(KeyCheck {
            ok: true,
            code: Some("200".into()),
        })
    } else if status.as_u16() == 400 {
        Ok(KeyCheck {
            ok: false,
            code: Some("API_KEY_INVALID".into()),
        })
    } else {
        Ok(KeyCheck {
            ok: false,
            code: Some(status.as_str().to_string()),
        })
    }
}

// ---------------------------------------------------------------------------
// Session Runner & Event Loop
// ---------------------------------------------------------------------------

/// Pure seal decision for the TurnComplete watchdog: seal unless this
/// generation already sealed (stale timer) or the buffer holds nothing.
/// Split out so the generation-guard logic is unit-testable without a socket.
fn should_seal_turn(seal_generation: u64, sealed_generation: u64, model_turn_text: &str) -> bool {
    seal_generation != sealed_generation && !model_turn_text.trim().is_empty()
}

#[allow(clippy::too_many_arguments)]
fn spawn_session_loop(
    app: AppHandle,
    api_key: String,
    session_cfg: SessionConfig,
    ws_stream: session::WsStream,
    audio_queue: Arc<AudioOutboundQueue>,
    mut out_rx: mpsc::Receiver<OutboundMsg>,
    inner: Arc<Mutex<Option<LiveSession>>>,
    state: Arc<RwLock<LiveState>>,
    os_armed: Arc<AtomicBool>,
    awaiting_arm: Arc<AtomicBool>,
    vision_mode: Arc<RwLock<VisionMode>>,
    last_error: Arc<RwLock<Option<LiveError>>>,
    last_monitor: Arc<RwLock<Option<MonitorRect>>>,
    pending_os: Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pending_tools: Arc<Mutex<HashMap<String, PendingTool>>>,
    open_hermes_runs: Arc<Mutex<HashMap<String, hermes::OpenRun>>>,
    outbound_tx: mpsc::Sender<OutboundMsg>,
    settings: Arc<RwLock<LiveSettings>>,
    capture: Arc<crate::stt::capture::AudioCaptureState>,
    mcp: Arc<std::sync::Mutex<mcp::McpSupervisor>>,
    workers: Arc<Mutex<HashMap<String, WorkerHandle>>>,
    vision_target: Arc<RwLock<Option<u32>>>,
    extra_tools: Arc<RwLock<HashMap<String, serde_json::Value>>>,
) {
    tauri::async_runtime::spawn(async move {
        let (mut ws_sink, mut ws_src) = ws_stream.split();

        // 1. Audio pump: read from mic AudioOutboundQueue and forward to websocket
        let audio_pump_tx = outbound_tx.clone();
        let audio_pump = tauri::async_runtime::spawn(async move {
            loop {
                let chunk = audio_queue.pop().await;
                if audio_pump_tx.send(OutboundMsg::Audio(chunk)).await.is_err() {
                    break;
                }
            }
        });

        // 2. Continuous vision pump (if enabled)
        let vision_pump_tx = outbound_tx.clone();
        let vision_mode_clone = Arc::clone(&vision_mode);
        let last_mon_clone = Arc::clone(&last_monitor);
        let vision_target_clone = Arc::clone(&vision_target);
        let vision_pump = tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(1000));
            loop {
                interval.tick().await;
                let mode = *vision_mode_clone.read().unwrap();
                if mode == VisionMode::Continuous {
                    let target = *vision_target_clone.read().unwrap();
                    if let Ok(frame) = capture_frame_throttled(target) {
                        *last_mon_clone.write().unwrap() = Some(frame.monitor);
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
                        if vision_pump_tx.send(OutboundMsg::Video(b64)).await.is_err() {
                            break;
                        }
                    }
                }
            }
        });
        // 3. Hermes open runs completion poller (+ SSE progress narration).
        // Each open run gets at most one progress stream; the stream only
        // narrates, the status poll below stays the completion authority, so a
        // dead stream degrades to today's behavior instead of losing the run.
        let hermes_poller_tx = outbound_tx.clone();
        let app_hermes = app.clone();
        let open_runs_hermes = Arc::clone(&open_hermes_runs);
        let state_hermes = Arc::clone(&state);
        let mut streaming_runs: std::collections::HashSet<String> = std::collections::HashSet::new();
        let hermes_pump = tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(1500));
            loop {
                interval.tick().await;
                let runs: Vec<hermes::OpenRun> = {
                    let guard = open_runs_hermes.lock().await;
                    guard.values().cloned().collect()
                };
                // Drop finished runs from the stream set so a re-dispatched
                // run id can attach a fresh stream.
                streaming_runs.retain(|id| runs.iter().any(|r| &r.run_id == id));
                if runs.is_empty() {
                    continue;
                }
                // Start one SSE progress stream per open run. Streams only
                // narrate; completion stays with the status poll below.
                let fresh: Vec<String> = runs
                    .iter()
                    .filter(|r| !streaming_runs.contains(&r.run_id))
                    .map(|r| r.run_id.clone())
                    .collect();
                for run_id in fresh {
                    match hermes::subscribe_progress(
                        &hermes::resolve_key().unwrap_or_default(),
                        hermes::DEFAULT_BASE_URL,
                        &run_id,
                    )
                    .await
                    {
                        Ok(mut rx) => {
                            streaming_runs.insert(run_id.clone());
                            let tx = hermes_poller_tx.clone();
                            let app_n = app_hermes.clone();
                            let state_n = Arc::clone(&state_hermes);
                            tauri::async_runtime::spawn(async move {
                                let mut last_spoken: Option<std::time::Instant> = None;
                                while let Some(p) = rx.recv().await {
                                    // Throttle: ≥8s between spoken updates, never
                                    // while the user speaks (barge-in wins).
                                    let now = std::time::Instant::now();
                                    if let Some(last) = last_spoken {
                                        if now.duration_since(last) < Duration::from_secs(8) {
                                            continue;
                                        }
                                    }
                                    if *state_n.read().unwrap() == LiveState::Listening {
                                        // Listening means the mic is hot for the
                                        // user; skip narration, keep the stream.
                                        continue;
                                    }
                                    last_spoken = Some(now);
                                    let say = match p.kind {
                                        hermes::HermesProgressKind::ToolStarted => {
                                            format!("Hermes: начинаю — {}", p.text)
                                        }
                                        hermes::HermesProgressKind::ToolCompleted => {
                                            format!("Hermes: готово — {}", p.text)
                                        }
                                        hermes::HermesProgressKind::Reasoning => {
                                            format!("Hermes: {}", p.text)
                                        }
                                    };
                                    speak_model_line(&app_n, &tx, say, "progress").await;
                                }
                            });
                        }
                        Err(_) => {
                            // No SSE endpoint: the status poll below covers it.
                        }
                    }
                }
                let key = match hermes::resolve_key() {
                    Ok(k) => k,
                    Err(e) => {
                        eprintln!("Hermes poller cannot resolve key: {e}");
                        continue;
                    }
                };
                for run in runs {
                    match hermes::status(&key, hermes::DEFAULT_BASE_URL, &run.run_id).await {
                        Ok(st) if st.is_terminal() => {
                            open_runs_hermes.lock().await.remove(&run.run_id);
                            let text = if st.status == "completed" {
                                st.output.clone().unwrap_or_else(|| "Задача выполнена.".into())
                            } else {
                                st.error.clone().unwrap_or_else(|| format!("Задача завершена со статусом {}", st.status))
                            };
                            let announcement = format!("Hermes: {text}");
                            speak_model_line(&app_hermes, &hermes_poller_tx, announcement, "final").await;
                            eprintln!("Hermes run {} completed (status: {}): {}", run.run_id, st.status, text);
                        }
                        Ok(_) => {}
                        Err(e) => {
                            eprintln!("Hermes poller status check error for {}: {e}", run.run_id);
                        }
                    }
                }
            }
        });

        /// Speaks one model line through both channels: the transcript panel
        /// and Gemini TTS. `tag` distinguishes progress lines from finals.
        async fn speak_model_line(
            app: &AppHandle,
            tx: &tokio::sync::mpsc::Sender<OutboundMsg>,
            text: String,
            tag: &str,
        ) {
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64;
            let _ = app.emit(
                "live://transcript",
                serde_json::json!({
                    "id": format!("{}:{tag}", uuid::Uuid::new_v4()),
                    "role": "model",
                    "text": text.clone(),
                    "final": true,
                    "at": now_ms
                }),
            );
            let _ = tx.send(OutboundMsg::Text(text)).await;
        }

        // 3. Outbound sender task
        // Outbound frames are written inline by the reader loop below: it owns both
        // halves of the socket, so a reconnect can swap them together. A separate
        // writer task would keep its own copy of `ws_sink` alive across a
        // reconnect and write into a dead socket.

        // 4. Inbound reader loop
        let mut last_resumption_handle: Option<String> = None;
        // Model transcript chunks arrive as deltas with is_final hardcoded
        // false; the buffer joins them and TurnComplete seals the turn with a
        // stable `<turn-uuid>:final` id (interims: `<turn-uuid>:<seq>`).
        let mut model_turn_id = uuid::Uuid::new_v4().to_string();
        let mut model_turn_text = String::new();
        let mut model_turn_seq: u64 = 0;
        // TurnComplete only *schedules* the seal after endpointing_ms of
        // silence: Gemini 3.x keeps reasoning past turn_complete. Any new
        // model content bumps the generation and the stale timer no-ops.
        let mut seal_generation: u64 = 0;
        let mut sealed_generation: u64 = 0;
        let mut seal_at: Option<std::time::Instant> = None;

        // Sleeps until the scheduled seal instant. A plain async fn (not a
        // stored future) so every select! round re-arms from `seal_at`.
        async fn seal_due(at: &Option<std::time::Instant>) {
            if let Some(instant) = at {
                let now = std::time::Instant::now();
                if *instant > now {
                    tokio::time::sleep(*instant - now).await;
                }
            } else {
                std::future::pending::<()>().await;
            }
        }

        fn local_barge_in(settings: &Arc<RwLock<LiveSettings>>) -> bool {
            settings.read().unwrap().interruption_mode == InterruptionMode::Local
        }

        /// Waits for mic onset (level above threshold) while the agent speaks.
        /// Polls at 20 Hz; the select! guard keeps it parked in server mode.
        async fn mic_onset(
            capture: &Arc<crate::stt::capture::AudioCaptureState>,
            state: &Arc<RwLock<LiveState>>,
        ) {
            loop {
                tokio::time::sleep(Duration::from_millis(50)).await;
                if *state.read().unwrap() == LiveState::Speaking && capture.level() > 0.25 {
                    return;
                }
            }
        }

        /// Emits the final buffered model turn unless this generation already
        /// sealed (stale timer) or another turn started (bumped generation).
        #[allow(clippy::too_many_arguments)]
        fn seal_model_turn(
            app: &AppHandle,
            model_turn_id: &mut String,
            model_turn_text: &mut String,
            model_turn_seq: &mut u64,
            seal_generation: u64,
            sealed_generation: &mut u64,
        ) {
            if !should_seal_turn(seal_generation, *sealed_generation, model_turn_text) {
                return;
            }
            *sealed_generation = seal_generation;
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64;
            let _ = app.emit(
                "live://transcript",
                serde_json::json!({
                    "id": format!("{model_turn_id}:final"),
                    "role": "model",
                    "text": model_turn_text.clone(),
                    "final": true,
                    "at": now_ms
                }),
            );
            *model_turn_id = uuid::Uuid::new_v4().to_string();
            model_turn_text.clear();
            *model_turn_seq = 0;
        }

        'read: loop {
            let msg_res = tokio::select! {
                biased;
                outbound = out_rx.recv() => {
                    match outbound {
                        Some(msg) => {
                            if let Some(payload) = OutboundMsg::to_json(&msg) {
                                let text = payload.to_string();
                                if ws_sink
                                    .send(tokio_tungstenite::tungstenite::Message::Text(text.into()))
                                    .await
                                    .is_err()
                                {
                                    break 'read;
                                }
                            }
                            continue 'read;
                        }
                        None => break 'read,
                    }
                }
                inbound = ws_src.next() => match inbound {
                    Some(r) => r,
                    None => break 'read,
                },
                () = seal_due(&seal_at), if seal_at.is_some() => {
                    seal_at = None;
                    seal_model_turn(
                        &app,
                        &mut model_turn_id,
                        &mut model_turn_text,
                        &mut model_turn_seq,
                        seal_generation,
                        &mut sealed_generation,
                    );
                    continue 'read;
                }
                () = mic_onset(&capture, &state), if local_barge_in(&settings) => {
                    // Local mode: mic onset while speaking interrupts without
                    // waiting for the server signal. Same handling as the
                    // server Interrupted event below.
                    if let Some(sess) = inner.lock().await.as_ref() {
                        sess.playback.flush();
                    }
                    *state.write().unwrap() = LiveState::Listening;
                    continue 'read;
                }
            };

            match msg_res {
                // Binary carries the same JSON as Text on this endpoint (verified
                // against the live API); ignoring it would drop every server event.
                Ok(msg) if matches!(
                    msg,
                    tokio_tungstenite::tungstenite::Message::Text(_)
                        | tokio_tungstenite::tungstenite::Message::Binary(_)
                ) => {
                    let text = match msg {
                        tokio_tungstenite::tungstenite::Message::Text(t) => t.as_str().to_string(),
                        tokio_tungstenite::tungstenite::Message::Binary(b) => {
                            String::from_utf8_lossy(&b).into_owned()
                        }
                        _ => unreachable!(),
                    };
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                        let events = session::parse_server_message(&v);
                        for event in events {
                            match event {
                                ServerEvent::AudioChunk(pcm24k) => {
                                    if let Some(sess) = inner.lock().await.as_ref() {
                                        sess.playback.push(&pcm24k);
                                    }
                                    let mut s = state.write().unwrap();
                                    if *s != LiveState::Speaking {
                                        *s = LiveState::Speaking;
                                        drop(s);
                                        let _ = app.emit(
                                            "live://state",
                                            LiveStatus {
                                                state: LiveState::Speaking,
                                                model: session_cfg.model.clone(),
                                                vision: *vision_mode.read().unwrap(),
                                                os_armed: os_armed.load(Ordering::SeqCst),
                                                awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                                since_ms: None,
                                                error: None,
                                            },
                                        );
                                    }
                                }
                                ServerEvent::Interrupted => {
                                    if let Some(sess) = inner.lock().await.as_ref() {
                                        sess.playback.flush();
                                    }
                                    // Barge-in abandons local in-flight work: pending
                                    // confirms get declined, webview calls dropped. Hermes
                                    // runs survive (CancelScope::Survive) — the Hermes
                                    // poller keeps narrating them to completion.
                                    sweep_abandoned(&pending_os, &pending_tools).await;
                                    let mut s = state.write().unwrap();
                                    *s = LiveState::Listening;
                                    drop(s);
                                    let _ = app.emit(
                                        "live://state",
                                        LiveStatus {
                                            state: LiveState::Listening,
                                            model: session_cfg.model.clone(),
                                            vision: *vision_mode.read().unwrap(),
                                            os_armed: os_armed.load(Ordering::SeqCst),
                                            awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                            since_ms: None,
                                            error: None,
                                        },
                                    );
                                }
                                ServerEvent::TurnComplete => {
                                    let mut s = state.write().unwrap();
                                    *s = LiveState::Listening;
                                    drop(s);
                                    // Schedule, don't seal: Gemini 3.x keeps reasoning
                                    // past turn_complete, and sealing now would split
                                    // the answer. The watchdog seals after
                                    // endpointing_ms of silence; new model content
                                    // bumps the generation and voids this timer.
                                    seal_generation += 1;
                                    let delay = settings.read().unwrap().endpointing_ms;
                                    seal_at = Some(std::time::Instant::now() + Duration::from_millis(delay));
                                    let _ = app.emit(
                                        "live://state",
                                        LiveStatus {
                                            state: LiveState::Listening,
                                            model: session_cfg.model.clone(),
                                            vision: *vision_mode.read().unwrap(),
                                            os_armed: os_armed.load(Ordering::SeqCst),
                                            awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                            since_ms: None,
                                            error: None,
                                        },
                                    );
                                }
                                ServerEvent::InteractionIdle(true) => {
                                    // Reasoning finished while a seal is pending:
                                    // seal now instead of waiting out the watchdog.
                                    if seal_at.is_some() {
                                        seal_at = None;
                                        seal_model_turn(
                                            &app,
                                            &mut model_turn_id,
                                            &mut model_turn_text,
                                            &mut model_turn_seq,
                                            seal_generation,
                                            &mut sealed_generation,
                                        );
                                    }
                                }
                                ServerEvent::InteractionIdle(false) => {}
                                ServerEvent::InputTranscription { text, is_final } => {
                                    let now_ms = SystemTime::now()
                                        .duration_since(UNIX_EPOCH)
                                        .unwrap()
                                        .as_millis() as u64;
                                    let _ = app.emit(
                                        "live://transcript",
                                        serde_json::json!({
                                            "id": uuid::Uuid::new_v4().to_string(),
                                            "role": "user",
                                            "text": text,
                                            "final": is_final,
                                            "at": now_ms
                                        }),
                                    );
                                }
                                ServerEvent::OutputTranscription { text, is_final } => {
                                    let now_ms = SystemTime::now()
                                        .duration_since(UNIX_EPOCH)
                                        .unwrap()
                                        .as_millis() as u64;
                                    // Chunks with a fresh uuid per message overwrite
                                    // each other in the panel; stable turn-prefixed
                                    // ids let the frontend append deltas instead.
                                    // The server also sends cumulative text on some
                                    // turns (each chunk repeats the prefix), so only
                                    // the unseen suffix extends the buffer.
                                    let id = if is_final {
                                        // A server-final chunk seals immediately and
                                        // voids any pending watchdog: bump past it.
                                        seal_generation += 1;
                                        sealed_generation = seal_generation;
                                        seal_at = None;
                                        model_turn_text.clear();
                                        model_turn_text.push_str(&text);
                                        let id = format!("{model_turn_id}:final");
                                        model_turn_id = uuid::Uuid::new_v4().to_string();
                                        model_turn_seq = 0;
                                        id
                                    } else {
                                        // New model content after TurnComplete voids
                                        // the pending seal: the turn continues.
                                        seal_generation += 1;
                                        seal_at = None;
                                        if let Some(suffix) = text.strip_prefix(&model_turn_text) {
                                            model_turn_text.push_str(suffix);
                                        } else if !text.is_empty() {
                                            model_turn_text.push_str(&text);
                                        }
                                        let id = format!("{model_turn_id}:{model_turn_seq}");
                                        model_turn_seq += 1;
                                        id
                                    };
                                    let _ = app.emit(
                                        "live://transcript",
                                        serde_json::json!({
                                            "id": id,
                                            "role": "model",
                                            "text": model_turn_text.clone(),
                                            "final": is_final,
                                            "at": now_ms
                                        }),
                                    );
                                }
                                ServerEvent::SessionResumptionUpdate {
                                    new_handle: Some(h),
                                    ..
                                } => {
                                    last_resumption_handle = Some(h.clone());
                                    if let Some(sess) = inner.lock().await.as_mut() {
                                        sess.resumption_handle = Some(h);
                                    }
                                }
                                ServerEvent::SessionResumptionUpdate { new_handle: None, .. } => {}
                                ServerEvent::GoAway { time_left } => {
                                    eprintln!("Gemini Live GoAway received (timeLeft: {time_left:?})");
                                    // Server will close soon; resumption handle will reconnect
                                }
                                ServerEvent::ToolCall { function_calls } => {
                                    handle_incoming_tool_calls(
                                        &app,
                                        function_calls,
                                        &outbound_tx,
                                        &pending_tools,
                                        &pending_os,
                                        &open_hermes_runs,
                                        &os_armed,
                                        &awaiting_arm,
                                        &vision_mode,
                                        &last_monitor,
                                        &session_cfg,
                                        &settings,
                                        &mcp,
                                        &workers,
                                        &extra_tools,
                                    )
                                    .await;
                                }
                                ServerEvent::ToolCallCancellation { ids } => {
                                    sweep_cancelled(&pending_os, &pending_tools, &ids).await;
                                }
                                _ => {}
                            }
                        }
                    }
                }
                Ok(tokio_tungstenite::tungstenite::Message::Close(cf)) => {
                    let (code, reason) = cf
                        .as_ref()
                        .map(|c| (c.code.into(), c.reason.as_ref()))
                        .unwrap_or((1006, ""));
                    let (err_code, err_msg) = session::map_close_error(code, reason);
                    eprintln!("Live WebSocket closed ({code}): {reason}");

                    // Reconnect: the new socket must REPLACE the old halves. The
                    // previous version discarded the returned stream and looped
                    // back onto the closed `ws_src`, so the session hung instead of
                    // resuming, and `os_armed` survived into a new connection.
                    if let Some(ref handle) = last_resumption_handle {
                        *state.write().unwrap() = LiveState::Reconnecting;
                        let _ = app.emit(
                            "live://state",
                            LiveStatus {
                                state: LiveState::Reconnecting,
                                model: session_cfg.model.clone(),
                                vision: *vision_mode.read().unwrap(),
                                os_armed: os_armed.load(Ordering::SeqCst),
                                awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                since_ms: None,
                                error: None,
                            },
                        );
                        let backoffs = [
                            Duration::from_millis(500),
                            Duration::from_millis(1000),
                            Duration::from_millis(2000),
                        ];
                        let mut resumed = None;
                        for delay in backoffs {
                            tokio::time::sleep(delay).await;
                            if let Ok((stream, _)) =
                                session::reconnect(&api_key, handle, &session_cfg).await
                            {
                                resumed = Some(stream);
                                break;
                            }
                        }
                        if let Some(stream) = resumed {
                            let (new_sink, new_src) = stream.split();
                            ws_sink = new_sink;
                            ws_src = new_src;
                            // A new connection is a new grant: computer control
                            // must be re-authorised by the human, never inherited.
                            os_armed.store(false, Ordering::SeqCst);
                            *state.write().unwrap() = LiveState::Listening;
                            continue 'read;
                        }
                    }

                    *last_error.write().unwrap() = Some(LiveError {
                        code: err_code,
                        message: err_msg,
                    });
                    *state.write().unwrap() = LiveState::Error;
                    break;
                }
                Err(_) => {
                    // The tungstenite error can carry the handshake URI, and the
                    // URI contains `?key=`. Log a class, never the original.
                    eprintln!("Live WebSocket error (details withheld: URI contains the key)");
                    break;
                }
                _ => {}
            }
        }

        audio_pump.abort();
        vision_pump.abort();
        hermes_pump.abort();
    });
}

/// Abandons every `CancelScope::Abandon` pending entry: confirm cards
/// resolve `false` (their waiters answer `declined`), webview calls drop
/// (their waiters see a closed channel and stay silent — the turn is over,
/// there is nothing to re-inject into). Survive entries are untouched.
async fn sweep_abandoned(
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pending_tools: &Arc<Mutex<HashMap<String, PendingTool>>>,
) {
    let mut os = pending_os.lock().await;
    let doomed: Vec<String> = os
        .iter()
        .filter(|(_, e)| e.cancel == CancelScope::Abandon)
        .map(|(id, _)| id.clone())
        .collect();
    for id in doomed {
        if let Some(entry) = os.remove(&id) {
            let _ = entry.tx.send(false);
        }
    }
    drop(os);
    // Webview entries are always Abandon (Hermes never lands here), but
    // check the flag anyway: cheaper than a second bug when that changes.
    let mut tools = pending_tools.lock().await;
    tools.retain(|_, entry| entry.cancel != CancelScope::Abandon);
}

/// Cancels exactly the named calls, honouring scope: Abandon entries drop
/// (confirm cards decline), Survive entries stay — the server cannot kill a
/// Hermes run it only observed.
async fn sweep_cancelled(
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pending_tools: &Arc<Mutex<HashMap<String, PendingTool>>>,
    ids: &[String],
) {
    let mut os = pending_os.lock().await;
    for id in ids {
        let abandon = os.get(id).is_some_and(|e| e.cancel == CancelScope::Abandon);
        if abandon {
            if let Some(entry) = os.remove(id) {
                let _ = entry.tx.send(false);
            }
        }
    }
    drop(os);
    let mut tools = pending_tools.lock().await;
    for id in ids {
        let abandon = tools.get(id).is_some_and(|e| e.cancel == CancelScope::Abandon);
        if abandon {
            tools.remove(id);
        }
    }
}

/// Answers one tool call on both channels: the model gets its ToolResponse,
async fn respond_tool(
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    app: &AppHandle,
    call_id: &str,
    result: serde_json::Value,
) {
    let ok = result.get("ok").and_then(|v| v.as_bool()).unwrap_or(true);
    let _ = outbound_tx
        .send(OutboundMsg::ToolResponse { id: call_id.to_string(), result })
        .await;
    let _ = app.emit("live://tool-done", serde_json::json!({ "id": call_id, "ok": ok }));
}

/// Stages a confirm card: records the pending action (group + cancel scope
/// included) and emits `live://confirm`. Returns the receiver the spawned
/// waiter resolves on user decision or its 120 s timeout.
#[allow(clippy::too_many_arguments)]
async fn stage_confirm(
    app: &AppHandle,
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    action: OsAction,
    call_id: &str,
    group_id: &str,
    cancel: CancelScope,
    kind: &str,
    command: String,
) -> oneshot::Receiver<bool> {
    let (tx, rx) = oneshot::channel();
    pending_os.lock().await.insert(
        call_id.to_string(),
        PendingOsAction {
            action,
            tool_call_id: call_id.to_string(),
            created_at: Instant::now(),
            group_id: group_id.to_string(),
            cancel,
            tx,
        },
    );
    let _ = app.emit(
        "live://confirm",
        serde_json::json!({ "id": call_id, "kind": kind, "command": command }),
    );
    rx
}

/// Spawns a tool worker into the call-id-keyed pool (Slice C C1). The worker
/// runs `fut` to completion, re-injects nothing itself (each future ends in
/// `respond_tool`), then self-removes from the pool. Registration is atomic
/// with the spawn: a same-id retry replaces the old handle, whose Drop
/// aborts the stale task — no orphaned double-responses.
async fn spawn_tool_worker<F>(
    workers: &Arc<Mutex<HashMap<String, WorkerHandle>>>,
    call_id: &str,
    group_id: &str,
    cancel: CancelScope,
    fut: F,
) where
    F: Future<Output = ()> + Send + 'static,
{
    let pool = Arc::clone(workers);
    let id = call_id.to_string();
    let cleanup_id = id.clone();
    let task = tauri::async_runtime::spawn(async move {
        fut.await;
        pool.lock().await.remove(&cleanup_id);
    });
    workers.lock().await.insert(
        id,
        WorkerHandle { group_id: group_id.to_string(), cancel, task },
    );
}

#[allow(clippy::too_many_arguments)]
async fn handle_incoming_tool_calls(
    app: &AppHandle,
    function_calls: Vec<FunctionCall>,
    outbound_tx: &mpsc::Sender<OutboundMsg>,
    pending_tools: &Arc<Mutex<HashMap<String, PendingTool>>>,
    pending_os: &Arc<Mutex<HashMap<String, PendingOsAction>>>,
    open_hermes_runs: &Arc<Mutex<HashMap<String, hermes::OpenRun>>>,
    os_armed: &Arc<AtomicBool>,
    awaiting_arm: &Arc<AtomicBool>,
    vision_mode: &Arc<RwLock<VisionMode>>,
    last_monitor: &Arc<RwLock<Option<MonitorRect>>>,
    session_cfg: &SessionConfig,
    settings: &Arc<RwLock<LiveSettings>>,
    mcp: &Arc<std::sync::Mutex<mcp::McpSupervisor>>,
    workers: &Arc<Mutex<HashMap<String, WorkerHandle>>>,
    extra_tools: &Arc<RwLock<HashMap<String, serde_json::Value>>>,
) {
    // so parallel calls share a unit (Slice C re-triggers the group once).
    let group_id = uuid::Uuid::new_v4().to_string();
    for call in function_calls {
        let call_id = call.id.clone();
        let name = call.name.clone();
        let args = call.args.clone();
        let (_tier, cancel) = route_tool_call(&name);
        if name == "hermes_status" {
            let run_id = match args.get("run_id").and_then(|v| v.as_str()) {
                Some(s) => s.to_string(),
                None => {
                    respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "missing run_id" })).await;
                    continue;
                }
            };

            let res = match hermes::resolve_key() {
                Ok(key) => {
                    match hermes::status(&key, hermes::DEFAULT_BASE_URL, &run_id).await {
                        Ok(st) => serde_json::json!({
                            "ok": true,
                            "status": st.status,
                            "output": st.output,
                            "error": st.error
                        }),
                        Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
                    }
                }
                Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
            };

            respond_tool(outbound_tx, app, &call_id, res).await;
            continue;
        }

        if name == "hermes_dispatch" || name == "hermes_task" {
            // hermes_task carries {task, context?}; hermes_dispatch carries
            // {input, session_id?}. Both land in one composed Hermes input.
            let input = if name == "hermes_task" {
                match args.get("task").and_then(|v| v.as_str()) {
                    Some(t) => {
                        let ctx = args.get("context").and_then(|v| v.as_str()).unwrap_or("");
                        if ctx.trim().is_empty() {
                            t.to_string()
                        } else {
                            format!("{t}\n\nContext: {ctx}")
                        }
                    }
                    None => {
                        respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "missing task" })).await;
                        continue;
                    }
                }
            } else {
                match args.get("input").and_then(|v| v.as_str()) {
                    Some(s) => s.to_string(),
                    None => {
                        respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "missing input" })).await;
                        continue;
                    }
                }
            };
            // Operator profile rides every dispatch so Hermes always works
            // under the same rules (cli-anything preference, RU status lines).
            let input = hermes::compose_input(&input);
            let session_id = args.get("session_id").and_then(|v| v.as_str()).map(|s| s.to_string());
            let verdict = {
                let snap = settings.read().unwrap();
                guard(snap.access_level, snap.auto_approve, GuardClass::Hermes)
            };
            if verdict == GuardVerdict::Deny {
                respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "access_denied_apps_only" })).await;
                continue;
            }
            let rx = match verdict {
                GuardVerdict::Deny => unreachable!("denied above"),
                GuardVerdict::Allow => {
                    let (tx, rx) = oneshot::channel();
                    let _ = tx.send(true);
                    rx
                }
                GuardVerdict::Confirm => {
                    stage_confirm(
                        app,
                        pending_os,
                        OsAction::Shell { command: input.clone() },
                        &call_id,
                        &group_id,
                        cancel,
                        "shell",
                        format!("hermes: {input}"),
                    )
                    .await
                }
            };
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            let open_runs = Arc::clone(open_hermes_runs);
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let timeout = tokio::time::timeout(Duration::from_secs(120), rx).await;
                let approved = match timeout {
                    Ok(Ok(appr)) => appr,
                    _ => false,
                };

                let res = if approved {
                    match hermes::resolve_key() {
                        Ok(key) => {
                            match hermes::dispatch(&key, hermes::DEFAULT_BASE_URL, &input, session_id.as_deref()).await {
                                Ok(run) => {
                                    let run_id = run.run_id.clone();
                                    open_runs.lock().await.insert(
                                        run_id.clone(),
                                        hermes::OpenRun {
                                            run_id: run_id.clone(),
                                            prompt: input.clone(),
                                        },
                                    );
                                    serde_json::json!({ "ok": true, "run_id": run_id })
                                }
                                Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
                            }
                        }
                        Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
                    }
                } else {
                    serde_json::json!({ "ok": false, "error": "declined" })
                };

                eprintln!("Hermes dispatch: prompt={input:?} result={res:?}");

                respond_tool(&out_tx, &app_h, &c_id, res).await;
            })
            .await;
            continue;
        }

        if name == "os_list_windows" {
            let windows = os::list_open_windows();
            let res = serde_json::json!({ "ok": true, "windows": windows });
            let _ = outbound_tx.send(OutboundMsg::ToolResponse { id: call_id.clone(), result: res }).await;
            let _ = app.emit("live://tool-done", serde_json::json!({ "id": call_id, "ok": true }));
            continue;
        }
        if name.starts_with("mcp__") {
            // Tier 1: `mcp__server__tool`. The client is blocking stdio, so
            // it runs on spawn_blocking; checkout/retire keeps the process
            // alive across calls while never parking the voice loop.
            let parts: Vec<&str> = name.splitn(3, "__").collect();
            let (server, tool) = match parts.as_slice() {
                [_, s, t] => (*s, *t),
                _ => {
                    respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "malformed_mcp_name" })).await;
                    continue;
                }
            };
            // MCP sidecars run untrusted code paths: at `ask`/`apps` a
            // confirm card gates every call; `full` and `auto_approve` skip
            // it. OsConfirm-grade work never reaches this arm anyway.
            let verdict = {
                let snap = settings.read().unwrap();
                guard(snap.access_level, snap.auto_approve, GuardClass::Mcp)
            };
            match verdict {
                GuardVerdict::Deny => {
                    respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "mcp_denied" })).await;
                    continue;
                }
                GuardVerdict::Confirm => {
                    let approved = stage_confirm(
                        app,
                        pending_os,
                        OsAction::Shell { command: format!("mcp: {server}::{tool}") },
                        &call_id,
                        &group_id,
                        cancel,
                        "shell",
                        format!("mcp: {server}::{tool}"),
                    )
                    .await
                    .await
                    .unwrap_or(false);
                    if !approved {
                        respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "declined" })).await;
                        continue;
                    }
                }
                GuardVerdict::Allow => {}
            }
            let checkout = mcp.lock().unwrap().checkout(server);
            let mut client = match checkout {
                Ok(c) => c,
                Err(mcp::McpError::Protocol(e)) if e.starts_with("unknown server") => {
                    respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": "mcp_not_configured", "server": server })).await;
                    continue;
                }
                Err(e) => {
                    respond_tool(outbound_tx, app, &call_id, serde_json::json!({ "ok": false, "error": format!("mcp_unavailable: {e}") })).await;
                    continue;
                }
            };
            let timeout = mcp.lock().unwrap().call_timeout();
            let args_clone = args.clone();
            let tool_name = tool.to_string();
            let call_res = tokio::task::spawn_blocking(move || {
                let res = client.call_tool(&tool_name, args_clone);
                (res, client)
            });
            let mcp_back = Arc::clone(mcp);
            let server_name = server.to_string();
            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                let res = match tokio::time::timeout(timeout, call_res).await {
                    Ok(Ok((Ok(content), client))) => {
                        mcp_back.lock().unwrap().retire(&server_name, client);
                        serde_json::json!({ "ok": true, "content": content })
                    }
                    Ok(Ok((Err(e), _client))) => {
                        // Failed client is dropped, not retired: a dead or
                        // desynced child must respawn on next use; the
                        // supervisor re-creates it lazily via ensure_client.
                        serde_json::json!({ "ok": false, "error": format!("mcp_error: {e}") })
                    }
                    _ => serde_json::json!({ "ok": false, "error": "mcp_timeout" }),
                };
                respond_tool(&out_tx, &app_h, &c_id, res).await;
            })
            .await;
            continue;
        }
        if name == "os_list_apps" {
            let allowlist = os::load_allowlist(app);
            let mut allowed: Vec<String> = allowlist.keys().cloned().collect();
            allowed.sort();
            let res = serde_json::json!({ "ok": true, "apps": allowed });
            let _ = outbound_tx.send(OutboundMsg::ToolResponse { id: call_id.clone(), result: res }).await;
            let _ = app.emit("live://tool-done", serde_json::json!({ "id": call_id, "ok": true }));
            continue;
        }
        if name == "tempo_command" || name == "tempo_context" || extra_tools.read().unwrap().contains_key(&name) {
            // Webview-hosted call: builtins (`tempo_*`) plus Slice D dynamic
            // registrations. Unknown names never reach here — the registry
            // lookup fails closed and the call falls to unknown_tool below.
            let (tx, rx) = oneshot::channel();
            pending_tools.lock().await.insert(
                call_id.clone(),
                PendingTool { group_id: group_id.clone(), cancel, tx },
            );
            let _ = app.emit(
                "live://tool",
                serde_json::json!({
                    "id": call_id,
                    "name": name,
                    "args": args
                }),
            );

            let out_tx = outbound_tx.clone();
            let app_h = app.clone();
            let c_id = call_id.clone();
            spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                if let Ok(res) = rx.await {
                    respond_tool(&out_tx, &app_h, &c_id, res).await;
                }
            })
            .await;
        } else if name.starts_with("os_") {
            // OS tool call executed in Rust
            let action_res = parse_os_action(&name, &args, vision_mode);
            let action = match action_res {
                Ok(a) => a,
                Err(e) => {
                    let res = serde_json::json!({ "ok": false, "error": e });
                    let _ = outbound_tx
                        .send(OutboundMsg::ToolResponse {
                            id: call_id.clone(),
                            result: res,
                        })
                        .await;
                    let _ = app.emit(
                        "live://tool-done",
                        serde_json::json!({ "id": call_id, "ok": false }),
                    );
                    continue;
                }
            };

            let fg = os::get_foreground_window_info();
            let class = classify_action(&action, fg.as_ref());

            match class {
                ActionClass::Safe => {
                    let mon = *last_monitor.read().unwrap();
                    let exec_res = os::execute(action, app, mon.as_ref())
                        .unwrap_or_else(|e| serde_json::json!({ "ok": false, "error": e.message }));
                    let ok = exec_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(true);
                    let _ = outbound_tx
                        .send(OutboundMsg::ToolResponse {
                            id: call_id.clone(),
                            result: exec_res,
                        })
                        .await;
                    let _ = app.emit(
                        "live://tool-done",
                        serde_json::json!({ "id": call_id, "ok": ok }),
                    );
                }
                ActionClass::Armed => {
                    if !os_armed.load(Ordering::SeqCst) {
                        awaiting_arm.store(true, Ordering::SeqCst);
                        let _ = app.emit(
                            "live://state",
                            LiveStatus {
                                state: LiveState::Listening,
                                model: session_cfg.model.clone(),
                                vision: *vision_mode.read().unwrap(),
                                os_armed: os_armed.load(Ordering::SeqCst),
                                awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                since_ms: None,
                                error: None,
                            },
                        );
                        let res = serde_json::json!({ "ok": false, "error": "os_not_armed" });
                        let _ = outbound_tx
                            .send(OutboundMsg::ToolResponse {
                                id: call_id.clone(),
                                result: res,
                            })
                            .await;
                        let _ = app.emit(
                            "live://tool-done",
                            serde_json::json!({ "id": call_id, "ok": false }),
                        );
                    } else {
                        let mon = *last_monitor.read().unwrap();
                        let exec_res = os::execute(action, app, mon.as_ref()).unwrap_or_else(
                            |e| serde_json::json!({ "ok": false, "error": e.message }),
                        );
                        let ok = exec_res.get("ok").and_then(|v| v.as_bool()).unwrap_or(true);
                        let _ = outbound_tx
                            .send(OutboundMsg::ToolResponse {
                                id: call_id.clone(),
                                result: exec_res,
                            })
                            .await;
                        let _ = app.emit(
                            "live://tool-done",
                            serde_json::json!({ "id": call_id, "ok": ok }),
                        );
                    }
                }
                ActionClass::Confirm => {
                    let kind_str = match &action {
                        OsAction::Shell { .. } => "shell",
                        OsAction::WindowAction {
                            action: WindowAction::Close,
                            ..
                        } => "window-close",
                        OsAction::RecycleFile { .. } => "recycle-file",
                        _ => "shell",
                    };
                    let cmd_str = match &action {
                        OsAction::Shell { command } => command.clone(),
                        OsAction::WindowAction { title, .. } => title.clone(),
                        OsAction::RecycleFile { path } => path.clone(),
                        OsAction::TypeText { text } => text.clone(),
                        OsAction::PressKeys { keys } => keys.join("+"),
                        _ => String::new(),
                    };
                    let rx = stage_confirm(
                        app,
                        pending_os,
                        action.clone(),
                        &call_id,
                        &group_id,
                        cancel,
                        kind_str,
                        cmd_str,
                    )
                    .await;
                    let out_tx = outbound_tx.clone();
                    let app_h = app.clone();
                    let c_id = call_id.clone();
                    let mon = *last_monitor.read().unwrap();
                    spawn_tool_worker(workers, &call_id, &group_id, cancel, async move {
                        let timeout = tokio::time::timeout(Duration::from_secs(120), rx).await;
                        let approved = match timeout {
                            Ok(Ok(appr)) => appr,
                            _ => false, // 120 s elapsed or channel dropped -> decline
                        };
                        let res = if approved {
                            os::execute(action, &app_h, mon.as_ref()).unwrap_or_else(|e| {
                                serde_json::json!({ "ok": false, "error": e.message })
                            })
                        } else {
                            serde_json::json!({ "ok": false, "error": "declined" })
                        };
                        respond_tool(&out_tx, &app_h, &c_id, res).await;
                    })
                    .await;
                }
            }
        }
    }
}

/// Reads one `[0, 1000]` grid coordinate. Accepts integers (the declared
/// wire type) and whole-valued floats the model sometimes emits (`500.0`);
/// anything else is `None`, never a silent zero.
fn parse_grid_coord(v: Option<&serde_json::Value>) -> Option<i32> {
    let v = v?;
    if let Some(n) = v.as_i64() {
        return Some(n.clamp(0, 1000) as i32);
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() {
            return Some((f.round() as i64).clamp(0, 1000) as i32);
        }
    }
    None
}

fn parse_os_action(
    name: &str,
    args: &serde_json::Value,
    vision_mode: &Arc<RwLock<VisionMode>>,
) -> Result<OsAction, String> {
    match name {
        "os_list_apps" => Err("handled_directly".into()),
        "os_launch_app" => {
            let app_name = args
                .get("name")
                .and_then(|v| v.as_str())
                .ok_or("missing name")?;
            Ok(OsAction::LaunchApp {
                name: app_name.to_string(),
            })
        }
        "os_list_windows" => Err("handled_directly".into()),
        "os_focus_window" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .ok_or("missing title")?;
            Ok(OsAction::FocusWindow {
                title: title.to_string(),
            })
        }
        "os_window_action" => {
            let title = args
                .get("title")
                .and_then(|v| v.as_str())
                .ok_or("missing title")?;
            let act_str = args
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or("missing action")?;
            let action = match act_str.to_lowercase().as_str() {
                "minimize" => WindowAction::Minimize,
                "maximize" => WindowAction::Maximize,
                "close" => WindowAction::Close,
                _ => return Err("invalid window action".into()),
            };
            Ok(OsAction::WindowAction {
                title: title.to_string(),
                action,
            })
        }
        "os_type_text" => {
            let text = args
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or("missing text")?;
            Ok(OsAction::TypeText {
                text: text.to_string(),
            })
        }
        "os_press_keys" => {
            let keys_arr = args
                .get("keys")
                .and_then(|v| v.as_array())
                .ok_or("missing keys")?;
            let keys: Vec<String> = keys_arr
                .iter()
                .filter_map(|k| k.as_str().map(|s| s.to_string()))
                .collect();
            Ok(OsAction::PressKeys { keys })
        }
        "os_click" => {
            let x = parse_grid_coord(args.get("x")).ok_or("missing x")?;
            let y = parse_grid_coord(args.get("y")).ok_or("missing y")?;
            let btn_str = args
                .get("button")
                .and_then(|v| v.as_str())
                .unwrap_or("left");
            let button = match btn_str {
                "right" => os::Button::Right,
                "middle" => os::Button::Middle,
                _ => os::Button::Left,
            };
            Ok(OsAction::Click { x, y, button })
        }
        "os_move_mouse" => {
            let x = parse_grid_coord(args.get("x")).ok_or("missing x")?;
            let y = parse_grid_coord(args.get("y")).ok_or("missing y")?;
            Ok(OsAction::MoveMouse { x, y })
        }
        "os_scroll" => {
            let dx = args.get("dx").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let dy = args.get("dy").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            Ok(OsAction::Scroll { dx, dy })
        }
        "os_volume" => {
            let delta = args
                .get("delta")
                .and_then(|v| v.as_i64())
                .ok_or("missing delta")? as i32;
            Ok(OsAction::Volume { delta })
        }
        "os_lock_screen" => Ok(OsAction::LockScreen),
        "os_recycle_file" => {
            let path = args
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or("missing path")?;
            Ok(OsAction::RecycleFile {
                path: path.to_string(),
            })
        }
        "os_shell" => {
            let command = args
                .get("command")
                .and_then(|v| v.as_str())
                .ok_or("missing command")?;
            Ok(OsAction::Shell {
                command: command.to_string(),
            })
        }
        "os_look_at_screen" => {
            let mode_str = args
                .get("mode")
                .and_then(|v| v.as_str())
                .unwrap_or("once");
            let mode = VisionMode::parse(mode_str)?;
            *vision_mode.write().unwrap() = mode;
            Ok(OsAction::LookAtScreen { mode })
        }
        _ => Err("unknown_tool".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn test_hermes_task_declaration_present_with_guidance() {
        let tools = default_tool_declarations();
        let task = tools
            .iter()
            .find(|t| t.get("name").and_then(|n| n.as_str()) == Some("hermes_task"))
            .expect("hermes_task declaration");
        let desc = task.get("description").and_then(|d| d.as_str()).unwrap_or("");
        // Guidance must teach delegate-vs-local, or the model spams Hermes.
        assert!(desc.contains("tempo_command"), "must name the local alternative");
        assert!(desc.contains("фоне"), "must set the background expectation");
        let props = task
            .get("parameters")
            .and_then(|p| p.get("properties"))
            .and_then(|p| p.as_object())
            .expect("properties");
        assert!(props.contains_key("task"));
    }

    #[test]
    fn test_seal_decision_stale_and_empty() {
        // Same generation already sealed → stale timer no-ops.
        assert!(!should_seal_turn(3, 3, "hello"));
        // New generation with content → seal.
        assert!(should_seal_turn(4, 3, "hello"));
        // New generation but empty buffer → nothing to emit.
        assert!(!should_seal_turn(4, 3, "   "));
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
    fn test_parse_grid_coord_accepts_int_and_whole_float() {
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(500))), Some(500));
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(500.0))), Some(500));
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(499.6))), Some(500));
        // Clamps, never wraps or errors on range.
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(-5))), Some(0));
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(1200))), Some(1000));
        // Garbage is None, never a silent zero.
        assert_eq!(parse_grid_coord(Some(&serde_json::json!("500"))), None);
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(null))), None);
        assert_eq!(parse_grid_coord(None), None);
        assert_eq!(parse_grid_coord(Some(&serde_json::json!(f64::NAN))), None);
    }

    #[test]
    fn test_parse_os_click_uses_grid() {
        let mode = Arc::new(RwLock::new(VisionMode::Off));
        let action = parse_os_action(
            "os_click",
            &serde_json::json!({"x": 250, "y": 750, "button": "right"}),
            &mode,
        )
        .unwrap();
        assert!(matches!(
            action,
            OsAction::Click { x: 250, y: 750, button: os::Button::Right }
        ));
        let action = parse_os_action("os_move_mouse", &serde_json::json!({"x": 1, "y": 2}), &mode).unwrap();
        assert!(matches!(action, OsAction::MoveMouse { x: 1, y: 2 }));
        assert!(parse_os_action("os_click", &serde_json::json!({"x": 1}), &mode).is_err());
    }

    /// Two pending OS entries sharing one group: `"h"` survives interruption
    /// (Hermes-backed), `"o"` is abandoned. Returns the maps plus both
    /// receivers so tests can observe the decline.
    async fn sweep_fixture() -> (
        Arc<Mutex<HashMap<String, PendingOsAction>>>,
        Arc<Mutex<HashMap<String, PendingTool>>>,
        oneshot::Receiver<bool>,
        oneshot::Receiver<bool>,
    ) {
        let pending_os: Arc<Mutex<HashMap<String, PendingOsAction>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let pending_tools: Arc<Mutex<HashMap<String, PendingTool>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (tx_h, rx_h) = oneshot::channel();
        pending_os.lock().await.insert(
            "h".into(),
            PendingOsAction {
                action: OsAction::Shell { command: "hermes: x".into() },
                tool_call_id: "h".into(),
                created_at: Instant::now(),
                group_id: "g".into(),
                cancel: CancelScope::Survive,
                tx: tx_h,
            },
        );
        let (tx_o, rx_o) = oneshot::channel();
        pending_os.lock().await.insert(
            "o".into(),
            PendingOsAction {
                action: OsAction::Shell { command: "rm x".into() },
                tool_call_id: "o".into(),
                created_at: Instant::now(),
                group_id: "g".into(),
                cancel: CancelScope::Abandon,
                tx: tx_o,
            },
        );
        (pending_os, pending_tools, rx_h, rx_o)
    }

    #[tokio::test]
    async fn test_sweep_abandoned_keeps_survivors() {
        let (pending_os, pending_tools, rx_h, rx_o) = sweep_fixture().await;
        let (tx_t, _rx_t) = oneshot::channel();
        pending_tools.lock().await.insert(
            "t".into(),
            PendingTool { group_id: "g".into(), cancel: CancelScope::Abandon, tx: tx_t },
        );
        sweep_abandoned(&pending_os, &pending_tools).await;
        // Survivor stays pending; abandoned entries resolve `false`.
        assert!(pending_os.lock().await.contains_key("h"));
        assert!(!pending_os.lock().await.contains_key("o"));
        assert!(pending_tools.lock().await.is_empty());
        assert!(!rx_o.await.unwrap());
        drop(rx_h);
    }

    #[tokio::test]
    async fn test_sweep_cancelled_honours_scope() {
        let (pending_os, pending_tools, _rx_h, rx_o) = sweep_fixture().await;
        sweep_cancelled(&pending_os, &pending_tools, &["h".to_string(), "o".to_string()]).await;
        // The server cannot kill a Hermes run it only observed.
        assert!(pending_os.lock().await.contains_key("h"));
        assert!(!pending_os.lock().await.contains_key("o"));
        assert!(!rx_o.await.unwrap());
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
            (Full, false, OsConfirm, Confirm),
            (Full, false, OsArmed, Allow),
            (Full, false, OsSafe, Allow),
            // auto_approve flips Confirm->Allow except OsConfirm.
            (Ask, true, Hermes, Allow),
            (Ask, true, Mcp, Allow),
            (Ask, true, OsConfirm, Confirm),
            (Apps, true, Hermes, Deny),
            (Apps, true, Mcp, Allow),
            (Apps, true, OsConfirm, Confirm),
            (Full, true, Hermes, Allow),
            (Full, true, Mcp, Allow),
            (Full, true, OsConfirm, Confirm),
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

    #[tokio::test]
    async fn test_worker_pool_registers_self_removes_and_aborts() {
        // tauri::async_runtime::spawn lazily creates a global Tokio runtime,
        // so pool mechanics are testable without a Tauri app handle.
        let workers: Arc<Mutex<HashMap<String, WorkerHandle>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (done_tx, done_rx) = oneshot::channel::<()>();
        let (gate_tx, gate_rx) = oneshot::channel::<()>();
        spawn_tool_worker(&workers, "w1", "g1", CancelScope::Abandon, async move {
            // Gate first: without it the body completes instantly and the
            // worker self-removes before the registration assert below runs.
            let _ = gate_rx.await;
            let _ = done_tx.send(());
        })
        .await;
        // Registered synchronously at spawn; the gate keeps it alive.
        assert!(workers.lock().await.contains_key("w1"));
        drop(gate_tx);
        // Body ran, then the worker self-removed.
        done_rx.await.unwrap();
        for _ in 0..100 {
            if !workers.lock().await.contains_key("w1") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(!workers.lock().await.contains_key("w1"));
        // Abort path: removing a live handle drops it, Drop aborts the task.
        let (gate2_tx, gate2_rx) = oneshot::channel::<()>();
        let (started_tx, started_rx) = oneshot::channel::<()>();
        spawn_tool_worker(&workers, "w2", "g1", CancelScope::Abandon, async move {
            let _ = started_tx.send(());
            let _ = gate2_rx.await;
        })
        .await;
        started_rx.await.unwrap();
        assert!(workers.lock().await.contains_key("w2"));
        let handle = workers.lock().await.remove("w2");
        assert!(handle.is_some());
        drop(handle);
        drop(gate2_tx);
        // Re-insert under the same id replaces the old handle (Drop aborts
        // the stale task) — a retry never leaves orphaned double-workers.
        let (d2_tx, d2_rx) = oneshot::channel::<()>();
        spawn_tool_worker(&workers, "w2", "g1", CancelScope::Abandon, async move {
            let _ = d2_tx.send(());
        })
        .await;
        d2_rx.await.unwrap();
        for _ in 0..100 {
            if !workers.lock().await.contains_key("w2") {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(!workers.lock().await.contains_key("w2"));
    }

    #[test]
    fn test_validate_declarations_accepts_fresh_names() {
        let decls = vec![
            serde_json::json!({"name": "notes_search", "description": "Search notes"}),
            serde_json::json!({"name": "crm_lookup", "description": "Look up CRM"}),
        ];
        assert_eq!(
            validate_declarations(&decls).unwrap(),
            vec!["notes_search".to_string(), "crm_lookup".to_string()]
        );
    }

    #[test]
    fn test_validate_declarations_rejects_reserved_and_malformed() {
        for reserved in ["tempo_x", "hermes_x", "os_x", "mcp__s__t"] {
            let decls = vec![serde_json::json!({"name": reserved, "description": "d"})];
            let err = validate_declarations(&decls).unwrap_err();
            assert!(err.starts_with("reserved tool name"), "got: {err}");
        }
        let no_name = vec![serde_json::json!({"description": "d"})];
        assert!(validate_declarations(&no_name).unwrap_err().contains("missing name"));
        let no_desc = vec![serde_json::json!({"name": "fresh_tool"})];
        assert!(validate_declarations(&no_desc).unwrap_err().contains("missing description"));
    }

    #[test]
    fn test_tools_update_wire_frame_replaces_tool_list() {
        let decls = vec![serde_json::json!({"name": "notes_search"})];
        let frame = OutboundMsg::ToolsUpdate(decls).to_json().unwrap();
        // sessionUpdate (not setup): the only mid-call tool-list replace the
        // Live API honors; the full merged list rides every push.
        let fns = &frame["sessionUpdate"]["tools"][0]["functionDeclarations"];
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
}
