//! Local-STT + Executor Voice Transport ($0 idle cost).
//!
//! Reuses Tempo's offline Whisper/Parakeet/Moonshine STT engine for speech-to-text,
//! routes simple commands through the $0 deterministic `fast_commands` parser, and
//! sends complex visual/desktop requests to the configured Executor Model on demand
//! with a single fresh screenshot + ambient context + optional Hindsight memory.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock};
use std::time::Instant;

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc;

use super::context::{collect_ambient_context, FocusTracker};
use super::escape_hook::EscapeHookGuard;
use super::executor;
use super::fast_commands;
use super::memory::{self, HindsightConfig};
use super::os::{self, ExecuteOptions, GuiStep, OsAction};
use super::telemetry::{emit_action_log, LiveTelemetry};
use super::types::{AccessLevel, LiveSettings, LiveState};
use super::vision::{self, MonitorRect, VisionMode};
use crate::stt::capture::AudioWatcher;

const SAMPLE_RATE: usize = 16_000;
const PRE_SPEECH_SAMPLES: usize = SAMPLE_RATE * 4 / 10; // 400ms prefix buffer
const MIN_SPEECH_SAMPLES: usize = SAMPLE_RATE * 3 / 10; // 300ms minimum utterance
const MAX_UTTERANCE_SAMPLES: usize = SAMPLE_RATE * 25; // 25s cap
const INITIAL_NOISE_DB: f32 = -60.0;
const SPEECH_MIN_DB: f32 = -45.0;
const SPEECH_MARGIN_DB: f32 = 12.0;
const SPEECH_HOLD_MARGIN_DB: f32 = 8.0;
const NOISE_EMA_ALPHA: f32 = 0.05;
const NOISE_FLOOR_MAX_DB: f32 = -15.0;
const NOISE_ESCAPE_SAMPLES: usize = SAMPLE_RATE * 750 / 1000; // 750ms steady background hum closes utterance
const NOISE_ESCAPE_DROP_DB: f32 = 10.0; // at least 10 dB quieter than speech peak
const NOISE_ESCAPE_STEADY_BAND_DB: f32 = 6.0; // within a 6 dB steady band

/// Lightweight context bundle for executing a Local STT or text-driven turn.
#[derive(Clone)]
pub struct LocalTurnContext {
    pub app: AppHandle,
    pub settings: Arc<RwLock<LiveSettings>>,
    pub state: Arc<RwLock<LiveState>>,
    pub os_armed: Arc<AtomicBool>,
    pub vision_mode: Arc<RwLock<VisionMode>>,
    pub vision_target: Arc<RwLock<Option<u32>>>,
    pub last_monitor: Arc<RwLock<Option<MonitorRect>>>,
    pub gui_epoch: Arc<AtomicU64>,
    pub telemetry: Arc<LiveTelemetry>,
    pub focus_tracker: Arc<FocusTracker>,
}

/// Per-turn access grants derived from the current vision mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalTurnPolicy {
    pub collect_ambient: bool,
    pub recall_memory: bool,
    pub capture_screen: bool,
}

/// `Off` denies every implicit context source. Only `Continuous` permits an
/// implicit screenshot; `Once` is on-demand and never captures here.
pub fn local_turn_policy(mode: VisionMode) -> LocalTurnPolicy {
    match mode {
        VisionMode::Off => LocalTurnPolicy {
            collect_ambient: false,
            recall_memory: false,
            capture_screen: false,
        },
        VisionMode::Once => LocalTurnPolicy {
            collect_ambient: true,
            recall_memory: true,
            capture_screen: false,
        },
        VisionMode::Continuous => LocalTurnPolicy {
            collect_ambient: true,
            recall_memory: true,
            capture_screen: true,
        },
    }
}

/// Post-plan gate before any GUI batch is executed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuiBatchGate {
    Execute,
    NeedsArm,
    NoScreenAccess,
    VisionRevoked,
}

/// A batch may run only with a frame captured in this turn and still valid under
/// the current vision grant. Never execute blind steps without a screenshot.
pub fn gui_batch_gate(
    had_fresh_frame: bool,
    current_mode: VisionMode,
    armed: bool,
    all_annotations: bool,
) -> GuiBatchGate {
    if !had_fresh_frame {
        return GuiBatchGate::NoScreenAccess;
    }
    if current_mode != VisionMode::Continuous {
        return GuiBatchGate::VisionRevoked;
    }
    if armed || all_annotations {
        GuiBatchGate::Execute
    } else {
        GuiBatchGate::NeedsArm
    }
}

/// Verification verdict reported by `os::execute_with_options`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecVerdict {
    Verified,
    Failed,
    Unknown,
}

/// Reads the verification verdict from an executor result. Missing fields fall
/// back to `ok`; an unconfirmed result is never treated as success.
pub fn exec_verdict(res: &serde_json::Value) -> ExecVerdict {
    if res.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        return ExecVerdict::Failed;
    }
    match res["verification"].as_str() {
        Some("verified") => ExecVerdict::Verified,
        Some("failed") => ExecVerdict::Failed,
        _ => ExecVerdict::Unknown,
    }
}

pub fn exec_reason(res: &serde_json::Value) -> String {
    res.get("reason")
        .or_else(|| res.get("error"))
        .or_else(|| res.get("verificationReason"))
        .and_then(|v| v.as_str())
        .unwrap_or("no_verification")
        .to_string()
}

fn is_annotation_step(step: &GuiStep) -> bool {
    matches!(
        step,
        GuiStep::Label { .. } | GuiStep::Box { .. } | GuiStep::Line { .. }
    )
}

/// Only a lone cursor move has no side effects when it fails a precondition, so
/// it is the sole batch shape eligible for one bounded re-observation + replan.
pub fn is_safe_reobserve_plan(steps: &[GuiStep]) -> bool {
    steps.len() == 1 && matches!(steps[0], GuiStep::Move { .. })
}

/// A replan is allowed only after a verified `failed` verdict on a side-effect-free
/// plan, and never more than once per turn.
pub fn should_replan(verdict: ExecVerdict, steps: &[GuiStep], replan_used: bool) -> bool {
    !replan_used && verdict == ExecVerdict::Failed && is_safe_reobserve_plan(steps)
}

/// Accepts a replacement plan only if it is non-empty, differs from the failed
/// plan, and still passes the same screen/arm gate on a fresh frame.
pub fn accept_replan(
    previous: &[GuiStep],
    candidate: &[GuiStep],
    had_fresh_frame: bool,
    mode: VisionMode,
    armed: bool,
) -> bool {
    if !is_safe_reobserve_plan(candidate) || candidate == previous {
        return false;
    }
    gui_batch_gate(had_fresh_frame, mode, armed, false) == GuiBatchGate::Execute
}

/// Summary text and action-log ok flag for a final verification verdict.
pub fn verdict_summary(base: &str, verdict: ExecVerdict, reason: &str) -> (String, bool) {
    match verdict {
        ExecVerdict::Verified => (base.to_string(), true),
        ExecVerdict::Failed => (format!("Действие не выполнено: {reason}"), false),
        ExecVerdict::Unknown => (format!("Действие отправлено, результат не подтверждён: {reason}"), false),
    }
}

/// Pure RMS energy helper (unit-testable without audio hardware).
pub fn chunk_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f64 = samples.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    (sum / samples.len() as f64).sqrt() as f32
}

/// Converts linear RMS amplitude `[0.0..1.0]` to dBFS (`-120.0` for silence).
pub fn rms_to_dbfs(rms: f32) -> f32 {
    if rms <= 1e-6 {
        -120.0
    } else {
        20.0 * rms.log10()
    }
}

struct VadState {
    pre_buffer: VecDeque<f32>,
    utterance: Vec<f32>,
    in_speech: bool,
    silence_samples: usize,
    noise_db: f32,
    peak_db: f32,
    steady_samples: usize,
    steady_lo: f32,
    steady_hi: f32,
}

impl VadState {
    fn new() -> Self {
        Self {
            pre_buffer: VecDeque::with_capacity(PRE_SPEECH_SAMPLES + 1024),
            utterance: Vec::new(),
            in_speech: false,
            silence_samples: 0,
            noise_db: INITIAL_NOISE_DB,
            peak_db: -120.0,
            steady_samples: 0,
            steady_lo: -120.0,
            steady_hi: -120.0,
        }
    }

    /// Feeds a 16kHz mono chunk; returns `Some(utterance)` when end-of-speech is detected.
    ///
    /// Adopts Freefall's adaptive noise-floor + `noise_escape` pattern:
    /// - Idle chunks slowly adapt `noise_db` via EMA so steady room hum never false-triggers.
    /// - If steady background noise (fan, AC, road) persists for 750ms at >=10 dB below
    ///   the utterance's `peak_db` within a 6 dB band, the utterance closes cleanly and
    ///   `noise_db` rises to match the hum instead of hanging until `MAX_UTTERANCE_SAMPLES`.
    fn push_chunk(&mut self, samples: &[f32], silence_limit_samples: usize) -> Option<Vec<f32>> {
        if samples.is_empty() {
            return None;
        }
        let rms = chunk_rms(samples);
        let db = rms_to_dbfs(rms);
        if !self.in_speech {
            for &s in samples {
                if self.pre_buffer.len() >= PRE_SPEECH_SAMPLES {
                    self.pre_buffer.pop_front();
                }
                self.pre_buffer.push_back(s);
            }
            let start_thresh_db = SPEECH_MIN_DB.max(self.noise_db + SPEECH_MARGIN_DB);
            if db >= start_thresh_db {
                self.in_speech = true;
                self.silence_samples = 0;
                self.peak_db = db;
                self.steady_samples = 0;
                self.steady_lo = db;
                self.steady_hi = db;
                self.utterance.clear();
                self.utterance.extend(self.pre_buffer.drain(..));
            } else {
                let clamped_db = db.clamp(-90.0, NOISE_FLOOR_MAX_DB);
                self.noise_db =
                    (1.0 - NOISE_EMA_ALPHA) * self.noise_db + NOISE_EMA_ALPHA * clamped_db;
            }
            return None;
        }

        self.utterance.extend_from_slice(samples);
        if db > self.peak_db {
            self.peak_db = db;
        }

        let hold_thresh_db = SPEECH_MIN_DB.max(self.noise_db + SPEECH_HOLD_MARGIN_DB);
        if db >= hold_thresh_db {
            self.silence_samples = 0;
        } else {
            self.silence_samples += samples.len();
        }

        // Freefall noise-escape: detect steady hum quieter than peak speech.
        if db <= self.peak_db - NOISE_ESCAPE_DROP_DB && db >= -85.0 {
            if self.steady_samples == 0 {
                self.steady_lo = db;
                self.steady_hi = db;
                self.steady_samples = samples.len();
            } else {
                let next_lo = self.steady_lo.min(db);
                let next_hi = self.steady_hi.max(db);
                if next_hi - next_lo <= NOISE_ESCAPE_STEADY_BAND_DB {
                    self.steady_lo = next_lo;
                    self.steady_hi = next_hi;
                    self.steady_samples += samples.len();
                } else {
                    self.steady_lo = db;
                    self.steady_hi = db;
                    self.steady_samples = samples.len();
                }
            }
        } else {
            self.steady_samples = 0;
        }

        let noise_escaped = self.steady_samples >= NOISE_ESCAPE_SAMPLES;
        let timed_out = self.silence_samples >= silence_limit_samples;
        let max_reached = self.utterance.len() >= MAX_UTTERANCE_SAMPLES;
        if noise_escaped || timed_out || max_reached {
            if noise_escaped {
                self.noise_db = self.noise_db.max(self.steady_hi).min(NOISE_FLOOR_MAX_DB);
            }
            self.in_speech = false;
            self.silence_samples = 0;
            self.steady_samples = 0;
            self.peak_db = -120.0;
            let finished = std::mem::take(&mut self.utterance);
            if finished.len() >= MIN_SPEECH_SAMPLES {
                return Some(finished);
            }
        }
        None
    }
}

/// Captures mic audio from `AudioCaptureState`, segments utterances via RMS VAD,
/// and sends complete `Vec<f32>` utterances to the async transcription worker.
pub struct LocalVadWatcher {
    muted: Arc<AtomicBool>,
    vad: StdMutex<VadState>,
    silence_limit_samples: usize,
    tx: mpsc::Sender<Vec<f32>>,
}

impl LocalVadWatcher {
    pub fn new(muted: Arc<AtomicBool>, vad_silence_ms: u32, tx: mpsc::Sender<Vec<f32>>) -> Self {
        let clamped_ms = vad_silence_ms.clamp(300, 3000) as usize;
        let silence_limit_samples = SAMPLE_RATE * clamped_ms / 1000;
        Self {
            muted,
            vad: StdMutex::new(VadState::new()),
            silence_limit_samples,
            tx,
        }
    }
}

impl AudioWatcher for LocalVadWatcher {
    fn on_chunk(&self, pcm16k_mono: &[f32]) {
        if pcm16k_mono.is_empty() || self.muted.load(Ordering::SeqCst) {
            return;
        }
        if let Ok(mut guard) = self.vad.lock() {
            if let Some(utterance) = guard.push_chunk(pcm16k_mono, self.silence_limit_samples) {
                let _ = self.tx.try_send(utterance);
            }
        }
    }
}

fn set_live_state(ctx: &LocalTurnContext, next: LiveState) {
    let mut state = ctx.state.write().unwrap();
    if ctx.app.state::<super::LiveManager>().paused.load(Ordering::SeqCst) {
        return;
    }
    *state = next;
    drop(state);
    let _ = ctx.app.emit(
        "live://state",
        serde_json::json!({
            "state": next,
            "osArmed": ctx.os_armed.load(Ordering::SeqCst),
        }),
    );
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn emit_transcript(app: &AppHandle, role: &str, text: &str) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    super::hud::emit_transcript(
        app,
        serde_json::json!({
            "id": format!("{}:local", uuid::Uuid::new_v4()),
            "role": role,
            "text": trimmed,
            "final": true,
            "at": now_ms,
        }),
    );
}

fn emit_model_snapshot(app: &AppHandle, turn_id: &str, seq: u64, text: &str) {
    if text.is_empty() {
        return;
    }
    let _ = app.emit(
        "live://transcript",
        serde_json::json!({
            "id": format!("{turn_id}:{seq}"),
            "at": now_ms(),
            "role": "model",
            "text": text,
            "final": false,
        }),
    );
}

fn emit_model_final(app: &AppHandle, turn_id: &str, text: &str) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    let _ = app.emit(
        "live://transcript",
        serde_json::json!({
            "id": format!("{turn_id}:final"),
            "at": now_ms(),
            "role": "model",
            "text": trimmed,
            "final": true,
        }),
    );
}

pub(super) async fn save_dictated_note(app: &AppHandle, text: &str) -> Option<Result<String, String>> {
    let body = fast_commands::note_body(text)?;
    let id = uuid::Uuid::new_v4().to_string();
    let manager = app.state::<super::LiveManager>();
    let epoch = manager.gui_epoch.load(Ordering::SeqCst);
    let result = async {
        if body.is_empty() {
            return Err("Что записать в заметки?".to_string());
        }
        let rx = super::dispatch::request_webview_tool(
            app, &id, "tempo_create_note", &serde_json::json!({"body":body}), &id,
            super::types::CancelScope::Abandon,
        ).await.map_err(|_| "Раздел заметок недоступен.".to_string())?;
        let response = match tokio::time::timeout(std::time::Duration::from_secs(30), rx).await {
            Ok(Ok(response)) => response,
            _ => {
                manager.pending_tools.lock().await.remove(&id);
                return Err("Сохранение не подтверждено. Проверьте раздел «Заметки».".to_string());
            }
        };
        if response["ok"] != true || response["result"]["id"].as_str().is_none_or(str::is_empty) {
            return Err("Сохранение не подтверждено. Проверьте раздел «Заметки».".to_string());
        }
        Ok(response["explanation"].as_str().unwrap_or("Заметка сохранена.").to_string())
    }.await;
    if manager.check_desktop(epoch).is_ok() {
        emit_model_final(app, &id, match &result { Ok(text) | Err(text) => text });
    }
    Some(result)
}

/// Resolves an installed local STT engine + model path from Tempo's `SttState`.
async fn resolve_local_stt_model(app: &AppHandle) -> Result<(String, PathBuf), String> {
    let stt = app
        .try_state::<crate::stt::SttState>()
        .ok_or_else(|| "local_stt_unavailable".to_string())?;
    let list = stt.models.list().await;
    let chosen = list
        .into_iter()
        .find(|m| m.installed && m.path.is_some())
        .ok_or_else(|| "no_local_stt_model_installed".to_string())?;
    let path = PathBuf::from(chosen.path.unwrap_or_default());
    let engine = stt.models.resolve_engine(&chosen.id).await?;
    Ok((engine, path))
}

/// Spawns the $0-idle Local STT loop: mic utterance -> local Whisper/Parakeet/Moonshine ->
/// fast command / Executor turn.
pub fn spawn_local_voice_loop(
    ctx: LocalTurnContext,
    mut rx: mpsc::Receiver<Vec<f32>>,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let mut turns = tokio::task::JoinSet::new();
        let mut last_reply_at: Option<Instant> = None;
        loop {
            let utterance = tokio::select! {
                packet = rx.recv() => match packet {
                    Some(packet) => packet,
                    None => break,
                },
                res = turns.join_next(), if !turns.is_empty() => {
                    if let Some(Ok(true)) = res {
                        last_reply_at = Some(Instant::now());
                    }
                    if turns.is_empty() {
                        set_live_state(&ctx, LiveState::Listening);
                    }
                    continue;
                }
            };
            let stt_start = Instant::now();
            set_live_state(&ctx, LiveState::Thinking);

            let transcribed = match resolve_local_stt_model(&ctx.app).await {
                Ok((engine, model_path)) => {
                    if let Some(stt) = ctx.app.try_state::<crate::stt::SttState>() {
                        stt.engine
                            .transcribe_samples_default(&engine, model_path, &utterance)
                            .await
                    } else {
                        Err("local_stt_unavailable".to_string())
                    }
                }
                Err(e) => Err(e),
            };

            match transcribed {
                Ok(text) => {
                    let clean = text.trim().to_string();
                    if clean.is_empty() {
                        set_live_state(&ctx, LiveState::Listening);
                        continue;
                    }
                    let settings_snap = ctx.settings.read().unwrap().clone();
                    let in_active_dialogue = last_reply_at.is_some_and(|t| {
                        t.elapsed().as_secs() <= super::ambient_filter::ACTIVE_DIALOGUE_WINDOW_SECS
                    });
                    let decision = super::ambient_filter::classify_utterance(
                        &clean,
                        settings_snap.ambient_filter_mode,
                        &settings_snap.wake_words,
                        in_active_dialogue,
                    );
                    let ignored_cat = match decision {
                        super::ambient_filter::AmbientDecision::Ignore { category } => {
                            Some(category)
                        }
                        super::ambient_filter::AmbientDecision::Respond {
                            ambiguous: true, ..
                        } if settings_snap.micro_judge_enabled => {
                            let verdict = tokio::time::timeout(
                                std::time::Duration::from_millis(1500),
                                executor::judge_addressed_to_assistant(&settings_snap, &clean),
                            )
                            .await;
                            match verdict {
                                Ok(Ok(v)) if !v.satisfied && v.confidence >= 0.65 => {
                                    Some(super::ambient_filter::FilterCategory::SideTalk)
                                }
                                _ => None,
                            }
                        }
                        super::ambient_filter::AmbientDecision::Respond { .. } => None,
                    };
                    if let Some(category) = ignored_cat {
                        ctx.telemetry.inc_ambient_filtered();
                        let _ = ctx.app.emit(
                            "live://ambient-filtered",
                            serde_json::json!({
                                "category": category,
                                "text": clean,
                                "label": category.label_ru(),
                            }),
                        );
                        emit_action_log(
                            &ctx.app,
                            "filtered",
                            "Фильтр смыслов",
                            &format!("{} — «{}»", category.label_ru(), clean),
                            "ambient_filter",
                            stt_start.elapsed().as_millis() as u64,
                            true,
                        );
                        ctx.telemetry.emit(&ctx.app, false);
                        set_live_state(&ctx, LiveState::Listening);
                        continue;
                    }
                    emit_action_log(
                        &ctx.app,
                        "voice",
                        "Local STT",
                        &clean,
                        "local_stt",
                        stt_start.elapsed().as_millis() as u64,
                        true,
                    );
                    emit_transcript(&ctx.app, "user", &clean);
                    if super::scope::hold_reason(&clean).is_some() {
                        emit_transcript(
                            &ctx.app,
                            "model",
                            "Фраза неполная — не выполняю. Повторите команду целиком.",
                        );
                        continue;
                    }
                    if !turns.is_empty() {
                        ctx.gui_epoch.fetch_add(1, Ordering::SeqCst);
                        turns.abort_all();
                    }
                    if super::commands::begin_intent(&ctx.app, &clean).await {
                        let turn = ctx.clone();
                        turns.spawn(async move {
                            run_local_text_turn(&turn, &clean).await.is_ok()
                        });
                        continue;
                    }
                }
                Err(err) => {
                    emit_action_log(
                        &ctx.app,
                        "voice",
                        "Local STT error",
                        &err,
                        "local_stt",
                        stt_start.elapsed().as_millis() as u64,
                        false,
                    );
                    emit_transcript(
                        &ctx.app,
                        "model",
                        &format!(
                            "Локальная модель STT не найдена или занята ({err}). Установите Whisper/Parakeet в настройках Диктовки или переключитесь на Gemini Live."
                        ),
                    );
                }
            }
            ctx.telemetry.emit(&ctx.app, false);
            set_live_state(&ctx, LiveState::Listening);
        }
    })
}

fn build_exec_options(
    ctx: &LocalTurnContext,
    settings: &LiveSettings,
    monitor_id: Option<u32>,
) -> ExecuteOptions {
    ExecuteOptions {
        full_access: settings.access_level == AccessLevel::Full,
        takeover_guard: settings.takeover_guard,
        smooth_mouse: settings.smooth_mouse,
        park_window_on_click: settings.park_window_on_click,
        monitor_id,
        epoch: Some(Arc::clone(&ctx.gui_epoch)),
        expected_epoch: ctx.gui_epoch.load(Ordering::SeqCst),
    }
}

enum BatchOutcome {
    Verified,
    Failed(String),
    Unknown(String),
    HardError(String),
    Panicked,
}

async fn execute_gui_batch_once(
    ctx: &LocalTurnContext,
    settings: &LiveSettings,
    steps: &[GuiStep],
    monitor: MonitorRect,
    monitor_id: Option<u32>,
    epoch: u64,
) -> BatchOutcome {
    let _ = ctx.focus_tracker.restore_previous();
    let _esc = EscapeHookGuard::arm(
        &ctx.app,
        settings.global_escape_stop,
        Arc::clone(&ctx.gui_epoch),
    );
    let mut exec_opts = build_exec_options(ctx, settings, monitor_id);
    exec_opts.expected_epoch = epoch;
    let app_clone = ctx.app.clone();
    let action = OsAction::GuiBatch {
        steps: steps.to_vec(),
    };
    let exec_res = tokio::task::spawn_blocking(move || {
        os::execute_with_options(action, &app_clone, Some(&monitor), &exec_opts)
    })
    .await;
    match exec_res {
        Ok(Ok(res)) => match exec_verdict(&res) {
            ExecVerdict::Verified => BatchOutcome::Verified,
            ExecVerdict::Failed => BatchOutcome::Failed(exec_reason(&res)),
            ExecVerdict::Unknown => BatchOutcome::Unknown(exec_reason(&res)),
        },
        Ok(Err(e)) => BatchOutcome::HardError(e.message),
        Err(_) => BatchOutcome::Panicked,
    }
}

/// Executes a single user command in Local STT mode (or via HUD/text input):
/// 1) Fast local parser ($0, <15ms),
/// 2) Else single fresh screenshot + ambient context + optional Hindsight recall -> Executor model.
pub async fn run_local_text_turn(ctx: &LocalTurnContext, raw_text: &str) -> Result<String, String> {
    if let Some(result) = save_dictated_note(&ctx.app, raw_text).await {
        return result;
    }
    run_local_text_turn_with(ctx, raw_text, fast_commands::is_correction(raw_text)).await
}

async fn run_local_text_turn_with(
    ctx: &LocalTurnContext,
    raw_text: &str,
    force_fresh: bool,
) -> Result<String, String> {
    let text = raw_text.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    let turn_id = uuid::Uuid::new_v4().to_string();

    let settings = ctx.settings.read().unwrap().clone();
    let armed = ctx.os_armed.load(Ordering::SeqCst);
    let monitor_id = *ctx.vision_target.read().unwrap();
    let vision_at_start = *ctx.vision_mode.read().unwrap();
    let epoch = ctx.gui_epoch.load(Ordering::SeqCst);
    let unchanged = || ctx.gui_epoch.load(Ordering::SeqCst) == epoch
        && *ctx.vision_target.read().unwrap() == monitor_id
        && *ctx.vision_mode.read().unwrap() == vision_at_start;
    let policy = local_turn_policy(vision_at_start);
    let started = Instant::now();

    // Restore focus to user's target app before any desktop action
    let _ = ctx.focus_tracker.restore_previous();

    // Tier 0: Zero-LLM Fast Command (never a spoken correction / stop)
    if settings.fast_local_commands && armed && !force_fresh {
        if let Some(action) = fast_commands::parse_fast_command(text) {
            let _esc = EscapeHookGuard::arm(
                &ctx.app,
                settings.global_escape_stop,
                Arc::clone(&ctx.gui_epoch),
            );
            let mon = *ctx.last_monitor.read().unwrap();
            let mut exec_opts = build_exec_options(ctx, &settings, monitor_id);
            exec_opts.expected_epoch = epoch;
            let app_c = ctx.app.clone();
            let exec_res = tokio::task::spawn_blocking(move || {
                os::execute_with_options(action, &app_c, mon.as_ref(), &exec_opts)
            })
            .await;
            let res = match exec_res {
                Ok(Ok(res)) => res,
                Ok(Err(e)) => {
                    let err = e.message;
                    emit_action_log(
                        &ctx.app,
                        "fast",
                        "Быстрая команда",
                        &format!("{text} -> {err}"),
                        "fast",
                        started.elapsed().as_millis() as u64,
                        false,
                    );
                    emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
                    ctx.telemetry.emit(&ctx.app, false);
                    return Err(err);
                }
                Err(_) => {
                    let err = "fast_command_panicked".to_string();
                    emit_action_log(
                        &ctx.app,
                        "fast",
                        "Быстрая команда",
                        &format!("{text} -> {err}"),
                        "fast",
                        started.elapsed().as_millis() as u64,
                        false,
                    );
                    emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
                    ctx.telemetry.emit(&ctx.app, false);
                    return Err(err);
                }
            };

            let (reply, ok) = verdict_summary("Выполнено локально", exec_verdict(&res), &exec_reason(&res));
            ctx.telemetry.inc_fast_command();
            emit_action_log(
                &ctx.app,
                "fast",
                "Быстрая команда",
                &format!("{text} -> {reply}"),
                "fast",
                started.elapsed().as_millis() as u64,
                ok,
            );
            emit_model_final(&ctx.app, &turn_id, &reply);
            ctx.telemetry.emit(&ctx.app, false);
            return Ok(reply);
        }
    }

    let ambient = async {
        if !policy.collect_ambient { return String::new(); }
        tokio::task::spawn_blocking(collect_ambient_context).await.ok()
            .map(|c| c.to_prompt_summary()).unwrap_or_default()
    };
    let memory = async {
        if settings.private_mode
            || !policy.recall_memory
            || !settings.hindsight_enabled
            || !settings.hindsight_auto_recall
        {
            return String::new();
        }
        let config = HindsightConfig::from_settings(&settings);
        let key = crate::credentials::get_live_hindsight();
        let recall = memory::recall(&config, key.as_deref(), text, Some("low"));
        if let Ok(Ok(items)) = tokio::time::timeout(std::time::Duration::from_millis(350), recall).await {
            if let Some(block) = memory::format_memories_for_prompt(&items, 1200) {
                ctx.telemetry.inc_memory_recall();
                return block;
            }
        }
        String::new()
    };
    let capture = async {
        if !policy.capture_screen { return Ok::<_, String>(None); }
        let at = Instant::now();
        let frame = tokio::task::spawn_blocking(move || vision::capture_frame_fresh(monitor_id))
            .await.map_err(|_| "vision_capture_panicked".to_string())?
            .map_err(|e| format!("vision_capture_failed: {}", e.message))?;
        ctx.telemetry.frame_latency.record(at.elapsed());
        Ok(Some(frame))
    };
    let (ambient, memory_block, captured) = tokio::join!(ambient, memory, capture);
    if !unchanged() {
        let err = "live_context_changed".to_string();
        emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
        return Err(err);
    }
    let frame = match captured {
        Ok(frame) => frame,
        Err(err) => {
            emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
            return Err(err);
        }
    };
    if let Some(captured) = frame.as_ref() {
        *ctx.last_monitor.write().unwrap() = Some(captured.monitor);
        ctx.telemetry.inc_frame_sent();
    }

    let mut prompt = String::new();
    if !settings.custom_instructions.trim().is_empty() {
        prompt.push_str("Custom user instructions:\n");
        prompt.push_str(settings.custom_instructions.trim());
        prompt.push_str("\n\n");
    }
    if !ambient.is_empty() {
        prompt.push_str(&ambient);
        prompt.push_str("\n\n");
    }
    if !memory_block.is_empty() {
        prompt.push_str(&memory_block);
        prompt.push_str("\n\n");
    }
    prompt.push_str("User request: ");
    prompt.push_str(text);

    let used_fresh_frame = frame.is_some();
    let executor_start = Instant::now();
    ctx.telemetry.inc_executor_call();
    let result = match frame.as_ref() {
        Some(captured) => executor::plan_gui_task(&settings, &prompt, &captured.jpeg).await,
        None => {
            let mut seq: u64 = 0;
            let on_partial = |partial: &str| -> Result<(), String> {
                if !unchanged() {
                    return Err("live_context_changed".into());
                }
                emit_model_snapshot(&ctx.app, &turn_id, seq, partial);
                seq += 1;
                Ok(())
            };
            executor::plan_text_task_streaming(&settings, &prompt, on_partial).await
        }
    };
    ctx.telemetry.executor_latency.record(executor_start.elapsed());
    if !unchanged() {
        let err = "live_context_changed".to_string();
        emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
        return Err(err);
    }
    let plan = match result {
        Ok(plan) => plan,
        Err(err) => {
            emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
            return Err(err);
        }
    };

    let current_mode = *ctx.vision_mode.read().unwrap();
    let mut summary = plan.answer.clone();
    let mut log_ok = true;
    let mut executed_steps = plan.steps.clone();
    let mut replanned = false;
    if !plan.steps.is_empty() {
        let all_annotations = plan.steps.iter().all(is_annotation_step);
        let still_armed = armed && ctx.os_armed.load(Ordering::SeqCst);
        match gui_batch_gate(used_fresh_frame, current_mode, still_armed, all_annotations) {
            GuiBatchGate::Execute => match frame.as_ref().map(|f| f.monitor) {
                Some(monitor) => {
                    let mut outcome = execute_gui_batch_once(
                        ctx,
                        &settings,
                        &plan.steps,
                        monitor,
                        monitor_id,
                        epoch,
                    )
                    .await;
                    let (verdict_for_replan, reason_for_replan) = match &outcome {
                        BatchOutcome::Failed(reason) => (ExecVerdict::Failed, reason.clone()),
                        BatchOutcome::Unknown(reason) => (ExecVerdict::Unknown, reason.clone()),
                        BatchOutcome::Verified => (ExecVerdict::Verified, String::new()),
                        BatchOutcome::HardError(_) | BatchOutcome::Panicked => {
                            (ExecVerdict::Unknown, String::new())
                        }
                    };
                    if reason_for_replan == "cursor_mismatch"
                        && should_replan(verdict_for_replan, &plan.steps, replanned) && unchanged() {
                        let mode_now = *ctx.vision_mode.read().unwrap();
                        let still_armed_now = armed && ctx.os_armed.load(Ordering::SeqCst);
                        if gui_batch_gate(true, mode_now, still_armed_now, false)
                            == GuiBatchGate::Execute
                        {
                            let fresh = tokio::task::spawn_blocking(move || {
                                vision::capture_frame_fresh(monitor_id)
                            })
                            .await;
                            if let Ok(Ok(fresh)) = fresh {
                                if unchanged() {
                                    *ctx.last_monitor.write().unwrap() = Some(fresh.monitor);
                                    ctx.telemetry.inc_frame_sent();
                                    let replan_prompt = executor::build_replan_prompt(
                                        &prompt,
                                        &plan.steps,
                                        &reason_for_replan,
                                    );
                                    ctx.telemetry.inc_executor_call();
                                    let replan_start = Instant::now();
                                    let replan = executor::plan_gui_task(
                                        &settings,
                                        &replan_prompt,
                                        &fresh.jpeg,
                                    )
                                    .await;
                                    ctx.telemetry.executor_latency.record(replan_start.elapsed());
                                    if unchanged() {
                                        let mode_now = *ctx.vision_mode.read().unwrap();
                                        let still_armed_now =
                                            armed && ctx.os_armed.load(Ordering::SeqCst);
                                        if let Ok(new_plan) = replan {
                                            if accept_replan(
                                                &plan.steps,
                                                &new_plan.steps,
                                                true,
                                                mode_now,
                                                still_armed_now,
                                            ) {
                                                replanned = true;
                                                if !new_plan.answer.trim().is_empty() {
                                                    summary = new_plan.answer.clone();
                                                }
                                                executed_steps = new_plan.steps.clone();
                                                outcome = execute_gui_batch_once(
                                                    ctx,
                                                    &settings,
                                                    &new_plan.steps,
                                                    fresh.monitor,
                                                    monitor_id,
                                                    epoch,
                                                )
                                                .await;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    match outcome {
                        BatchOutcome::Verified => {}
                        BatchOutcome::Failed(reason) => {
                            let (next, ok) =
                                verdict_summary(&summary, ExecVerdict::Failed, &reason);
                            summary = next;
                            log_ok = ok;
                        }
                        BatchOutcome::Unknown(reason) => {
                            let (next, ok) =
                                verdict_summary(&summary, ExecVerdict::Unknown, &reason);
                            summary = next;
                            log_ok = ok;
                        }
                        BatchOutcome::HardError(err) => {
                            emit_action_log(
                                &ctx.app,
                                "executor",
                                &settings.executor_model,
                                &format!("{err} ({} steps)", executed_steps.len()),
                                "executor",
                                started.elapsed().as_millis() as u64,
                                false,
                            );
                            emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
                            ctx.telemetry.emit(&ctx.app, false);
                            return Err(err);
                        }
                        BatchOutcome::Panicked => {
                            let err = "gui_batch_panicked".to_string();
                            emit_action_log(
                                &ctx.app,
                                "executor",
                                &settings.executor_model,
                                &format!("{err} ({} steps)", executed_steps.len()),
                                "executor",
                                started.elapsed().as_millis() as u64,
                                false,
                            );
                            emit_model_final(&ctx.app, &turn_id, &format!("Ошибка исполнителя: {err}"));
                            ctx.telemetry.emit(&ctx.app, false);
                            return Err(err);
                        }
                    }
                }
                None => {
                    log_ok = false;
                    summary = format!(
                        "{summary} (действия не выполнены: нет доступа к экрану)"
                    );
                }
            },
            GuiBatchGate::NeedsArm => {
                log_ok = false;
                summary = format!(
                    "{summary} (для выполнения {} шагов включите «Управление ПК»)",
                    plan.steps.len()
                );
            }
            GuiBatchGate::NoScreenAccess => {
                log_ok = false;
                summary = format!(
                    "{summary} (действия не выполнены: нет доступа к экрану)"
                );
            }
            GuiBatchGate::VisionRevoked => {
                log_ok = false;
                summary = format!(
                    "{summary} (действия отменены: доступ к экрану отключён)"
                );
            }
        }
    }

    let replan_note = if replanned { ", повторное наблюдение" } else { "" };
    emit_action_log(
        &ctx.app,
        "executor",
        &settings.executor_model,
        &format!("{} ({} steps{})", summary, executed_steps.len(), replan_note),
        "executor",
        started.elapsed().as_millis() as u64,
        log_ok,
    );
    emit_model_final(&ctx.app, &turn_id, &summary);
    ctx.telemetry.emit(&ctx.app, false);
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_rms_handles_silence_and_signal() {
        assert_eq!(chunk_rms(&[]), 0.0);
        assert_eq!(chunk_rms(&[0.0; 160]), 0.0);
        assert!((chunk_rms(&[0.5; 160]) - 0.5).abs() < 1e-5);
    }

    #[test]
    fn vad_segments_speech_then_silence_into_utterance() {
        let mut vad = VadState::new();
        let silence = vec![0.0f32; 1600]; // 100ms
        let speech = vec![0.1f32; 1600]; // 100ms
        assert!(vad.push_chunk(&silence, 4800).is_none());
        // 400ms of speech
        for _ in 0..4 {
            assert!(vad.push_chunk(&speech, 4800).is_none());
        }
        // 200ms of silence -> not ended yet
        assert!(vad.push_chunk(&silence, 4800).is_none());
        assert!(vad.push_chunk(&silence, 4800).is_none());
        // 300ms of silence -> hits 4800 samples -> emits utterance
        let utt = vad.push_chunk(&silence, 4800);
        assert!(utt.is_some());
        assert!(utt.unwrap().len() >= MIN_SPEECH_SAMPLES);
    }

    #[test]
    fn vad_noise_escape_closes_utterance_under_steady_fan_noise() {
        let mut vad = VadState::new();
        let speech = vec![0.25f32; 1600]; // ~-12 dBFS, 100ms
        let fan = vec![0.04f32; 1600]; // ~-28 dBFS (above -45 dBFS floor, >=10 dB below peak)

        // 400ms of speech
        for _ in 0..4 {
            assert!(vad.push_chunk(&speech, 16_000).is_none());
        }

        // Steady fan hum after speech finishes: silence_limit is 1s (16_000),
        // and fan is louder than hold_thresh_db so pure silence timeout would NEVER fire.
        // Noise-escape closes at 750ms (8th 100ms chunk = 800ms).
        let mut emitted = None;
        for _ in 0..10 {
            if let Some(u) = vad.push_chunk(&fan, 16_000) {
                emitted = Some(u);
                break;
            }
        }
        assert!(emitted.is_some(), "noise-escape must close utterance under steady fan hum");
        assert!(
            vad.noise_db >= -29.0,
            "noise_db should adapt up to the fan hum level, got {}",
            vad.noise_db
        );

        // Subsequent steady fan hum must NOT immediately re-trigger speech.
        for _ in 0..6 {
            assert!(vad.push_chunk(&fan, 16_000).is_none());
        }
        assert!(!vad.in_speech);
    }

    #[test]
    fn vad_ignores_steady_room_noise_without_speech() {
        let mut vad = VadState::new();
        let room_hum = vec![0.004f32; 1600]; // ~-48 dBFS
        for _ in 0..15 {
            assert!(vad.push_chunk(&room_hum, 4800).is_none());
        }
        assert!(!vad.in_speech);
        assert!(vad.noise_db > -58.0 && vad.noise_db < -47.0);
    }

    #[test]
    fn local_turn_policy_blocks_off_and_only_continuous_captures() {
        let off = local_turn_policy(VisionMode::Off);
        assert!(!off.collect_ambient);
        assert!(!off.recall_memory);
        assert!(!off.capture_screen);

        let once = local_turn_policy(VisionMode::Once);
        assert!(!once.capture_screen);

        let continuous = local_turn_policy(VisionMode::Continuous);
        assert!(continuous.collect_ambient);
        assert!(continuous.recall_memory);
        assert!(continuous.capture_screen);
    }

    #[test]
    fn gui_batch_gate_never_runs_blind_or_after_vision_revoked() {
        assert_eq!(
            gui_batch_gate(false, VisionMode::Continuous, true, true),
            GuiBatchGate::NoScreenAccess
        );
        assert_eq!(
            gui_batch_gate(true, VisionMode::Off, true, true),
            GuiBatchGate::VisionRevoked
        );
        assert_eq!(
            gui_batch_gate(true, VisionMode::Once, true, false),
            GuiBatchGate::VisionRevoked
        );
        assert_eq!(
            gui_batch_gate(true, VisionMode::Continuous, true, false),
            GuiBatchGate::Execute
        );
        assert_eq!(
            gui_batch_gate(true, VisionMode::Continuous, false, true),
            GuiBatchGate::Execute
        );
        assert_eq!(
            gui_batch_gate(true, VisionMode::Continuous, false, false),
            GuiBatchGate::NeedsArm
        );
    }

    #[test]
    fn exec_verdict_and_reason_parse_contract_and_fallbacks() {
        assert_eq!(
            exec_verdict(&serde_json::json!({"verification": "verified"})),
            ExecVerdict::Verified
        );
        assert_eq!(
            exec_verdict(&serde_json::json!({"verification": "failed", "ok": false})),
            ExecVerdict::Failed
        );
        assert_eq!(
            exec_verdict(&serde_json::json!({"verification": "unknown"})),
            ExecVerdict::Unknown
        );
        assert_eq!(
            exec_verdict(&serde_json::json!({"ok": true})),
            ExecVerdict::Unknown
        );
        assert_eq!(
            exec_verdict(&serde_json::json!({"ok": false})),
            ExecVerdict::Failed
        );
        assert_eq!(exec_verdict(&serde_json::json!({})), ExecVerdict::Unknown);
        assert_eq!(
            exec_reason(&serde_json::json!({"verificationReason": "epoch_changed"})),
            "epoch_changed"
        );
        assert_eq!(exec_reason(&serde_json::json!({"error": "x"})), "x");
        assert_eq!(exec_reason(&serde_json::json!({})), "no_verification");
    }

    #[test]
    fn only_lone_move_is_replan_eligible_and_only_on_failed_verdict() {
        let mv = GuiStep::Move { x: 1, y: 2 };
        let ty = GuiStep::Type {
            text: "hello".to_string(),
        };
        assert!(is_safe_reobserve_plan(std::slice::from_ref(&mv)));
        assert!(!is_safe_reobserve_plan(std::slice::from_ref(&ty)));
        assert!(!is_safe_reobserve_plan(&[mv.clone(), mv.clone()]));
        assert!(!is_safe_reobserve_plan(&[]));
        assert!(should_replan(ExecVerdict::Failed, std::slice::from_ref(&mv), false));
        assert!(!should_replan(ExecVerdict::Failed, std::slice::from_ref(&mv), true));
        assert!(!should_replan(ExecVerdict::Unknown, std::slice::from_ref(&mv), false));
        assert!(!should_replan(ExecVerdict::Verified, std::slice::from_ref(&mv), false));
        assert!(!should_replan(ExecVerdict::Failed, &[ty], false));
    }

    #[test]
    fn accept_replan_rejects_identical_empty_and_unguarded_plans() {
        let prev = vec![GuiStep::Move { x: 10, y: 20 }];
        let changed = vec![GuiStep::Move { x: 30, y: 40 }];
        assert!(!accept_replan(&prev, &[GuiStep::Type { text: "send".into() }], true, VisionMode::Continuous, true));
        assert!(!accept_replan(
            &prev,
            &prev,
            true,
            VisionMode::Continuous,
            true
        ));
        assert!(!accept_replan(
            &prev,
            &[],
            true,
            VisionMode::Continuous,
            true
        ));
        assert!(accept_replan(
            &prev,
            &changed,
            true,
            VisionMode::Continuous,
            true
        ));
        assert!(!accept_replan(
            &prev,
            &changed,
            false,
            VisionMode::Continuous,
            true
        ));
        assert!(!accept_replan(
            &prev,
            &changed,
            true,
            VisionMode::Off,
            true
        ));
        assert!(!accept_replan(
            &prev,
            &changed,
            true,
            VisionMode::Continuous,
            false
        ));
    }

    #[test]
    fn verdict_summary_is_truthful_for_failed_and_unknown() {
        let (s, ok) = verdict_summary("Нажал", ExecVerdict::Verified, "");
        assert_eq!(s, "Нажал");
        assert!(ok);
        let (s, ok) = verdict_summary("Нажал", ExecVerdict::Failed, "focus_lost");
        assert!(s.contains("не выполнено") && s.contains("focus_lost"));
        assert!(!ok);
        let (s, ok) = verdict_summary("Нажал", ExecVerdict::Unknown, "no_effect");
        assert!(s.contains("результат не подтверждён") && s.contains("no_effect"));
        assert!(!ok);
    }
}
