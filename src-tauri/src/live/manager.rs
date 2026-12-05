use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{mpsc, Mutex};

use super::audio::{AudioOutboundQueue, LiveWatcher, Playback};
use super::hermes;
use super::mcp;
use super::session::{self, SessionConfig};
use super::types::{
    LiveError, LiveErrorCode, LiveSession, LiveSettings, LiveState, LiveStatus, OutboundMsg,
    PendingOsAction, PendingTool, WorkerHandle,
};
use super::vision::{MonitorRect, VisionMode};

pub struct LiveManager {
    pub(crate) app: AppHandle,
    pub(crate) inner: Arc<Mutex<Option<LiveSession>>>,
    pub(crate) capture: Arc<crate::stt::capture::AudioCaptureState>,
    pub(crate) settings: Arc<RwLock<LiveSettings>>,
    pub(crate) state: Arc<RwLock<LiveState>>,
    pub(crate) os_armed: Arc<AtomicBool>,
    pub(crate) awaiting_arm: Arc<AtomicBool>,
    pub(crate) vision_mode: Arc<RwLock<VisionMode>>,
    pub(crate) last_error: Arc<RwLock<Option<LiveError>>>,
    pub(crate) since_ms: Arc<AtomicU64>,
    pub(crate) last_monitor: Arc<RwLock<Option<MonitorRect>>>,
    pub(crate) pending_os: Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pub(crate) pending_tools: Arc<Mutex<HashMap<String, PendingTool>>>,
    pub(crate) open_hermes_runs: Arc<Mutex<HashMap<String, hermes::OpenRun>>>,
    pub(crate) outbound_tx: Arc<Mutex<Option<mpsc::Sender<OutboundMsg>>>>,
    pub(crate) capture_handle: Arc<StdMutex<Option<crate::stt::capture::AudioCaptureHandle>>>,
    /// Tier 1 MCP sidecar fleet. std Mutex: held only for checkout/retire
    /// (no .await under it), so a blocking lock can never stall the loop.
    pub(crate) mcp: Arc<StdMutex<mcp::McpSupervisor>>,
    /// Slice C worker pool: call-id-keyed background tool tasks. Removing a
    /// handle aborts its task via Drop; workers self-remove on completion.
    pub(crate) workers: Arc<Mutex<HashMap<String, WorkerHandle>>>,
    /// Slice D dynamic tools: webview-registered declarations by name, merged
    /// with `default_tool_declarations()` at `start()` and on reconnect.
    pub(crate) extra_tools: Arc<RwLock<HashMap<String, serde_json::Value>>>,
    /// Slice D mic gate: when true the LiveWatcher drops chunks before the
    /// queue, so the model hears silence but the session stays alive.
    pub(crate) mic_muted: Arc<AtomicBool>,
    /// Slice D vision target: monitor id override for capture; `None` keeps
    /// the cursor-following default.
    pub(crate) vision_target: Arc<RwLock<Option<u32>>>,
    /// Abort handle for the running session reader. `stop()` aborts it,
    /// which drops `out_rx` so the audio/vision/hermes pumps exit on
    /// their own within one tick. `None` when idle — idempotent via `take()`.
    session_task: Arc<Mutex<Option<tauri::async_runtime::JoinHandle<()>>>>,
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
            capture_handle: Arc::new(StdMutex::new(None)),
            mcp: Arc::new(StdMutex::new(mcp::McpSupervisor::new(
                Duration::from_secs(30),
            ))),
            workers: Arc::new(Mutex::new(HashMap::new())),
            extra_tools: Arc::new(RwLock::new(HashMap::new())),
            mic_muted: Arc::new(AtomicBool::new(false)),
            vision_target: Arc::new(RwLock::new(None)),
            session_task: Arc::new(Mutex::new(None)),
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

    pub(crate) fn emit_state(&self) {
        let st = self.status();
        let _ = self.app.emit("live://state", st);
    }

    pub(crate) fn set_state(&self, next: LiveState) {
        *self.state.write().unwrap() = next;
        self.emit_state();
    }

    pub(crate) fn set_error(&self, err: LiveError) {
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

        let tools = super::merged_tool_declarations(self);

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
        let session_task = super::session_loop::spawn_session_loop(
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

        *self.session_task.lock().await = Some(session_task);

        Ok(self.status())
    }

    pub async fn stop(&self) -> Result<LiveStatus, String> {
        // Abort the session reader first: dropping `out_rx` lets the
        // audio/vision/hermes pumps exit on their own within one tick.
        if let Some(task) = self.session_task.lock().await.take() {
            task.abort();
        }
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
        // Host-binding state must not leak into the next session: a muted mic
        // with a lit UI mic (panel defaults to false) means the model hears
        // nothing while the user believes it does; a stale target captures the
        // wrong screen after monitor reconfiguration.
        self.mic_muted.store(false, Ordering::SeqCst);
        *self.vision_target.write().unwrap() = None;
        *self.vision_mode.write().unwrap() = VisionMode::Off;
        *self.last_monitor.write().unwrap() = None;
        self.since_ms.store(0, Ordering::SeqCst);
        if *self.state.read().unwrap() != LiveState::Idle {
            self.set_state(LiveState::Idle);
        }

        Ok(self.status())
    }
}
