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
use super::vision::{self, MonitorRect};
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
    pub vision_target: Arc<RwLock<Option<u32>>>,
    pub last_monitor: Arc<RwLock<Option<MonitorRect>>>,
    pub gui_epoch: Arc<AtomicU64>,
    pub telemetry: Arc<LiveTelemetry>,
    pub focus_tracker: Arc<FocusTracker>,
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
    *ctx.state.write().unwrap() = next;
    let _ = ctx.app.emit(
        "live://state",
        serde_json::json!({
            "state": next,
            "osArmed": ctx.os_armed.load(Ordering::SeqCst),
        }),
    );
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
        while let Some(utterance) = rx.recv().await {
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
                    if let Err(err) = run_local_text_turn(&ctx, &clean).await {
                        emit_transcript(&ctx.app, "model", &format!("Ошибка исполнителя: {err}"));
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

/// Executes a single user command in Local STT mode (or via HUD/text input):
/// 1) Fast local parser ($0, <15ms),
/// 2) Else single fresh screenshot + ambient context + optional Hindsight recall -> Executor model.
pub async fn run_local_text_turn(ctx: &LocalTurnContext, raw_text: &str) -> Result<String, String> {
    let text = raw_text.trim();
    if text.is_empty() {
        return Ok(String::new());
    }

    let settings = ctx.settings.read().unwrap().clone();
    let armed = ctx.os_armed.load(Ordering::SeqCst);
    let monitor_id = *ctx.vision_target.read().unwrap();
    let started = Instant::now();

    // Restore focus to user's target app before any desktop action
    let _ = ctx.focus_tracker.restore_previous();

    // Tier 0: Zero-LLM Fast Command
    if settings.fast_local_commands && armed {
        if let Some(action) = fast_commands::parse_fast_command(text) {
            let _esc = EscapeHookGuard::arm(
                &ctx.app,
                settings.global_escape_stop,
                Arc::clone(&ctx.gui_epoch),
            );
            let mon = *ctx.last_monitor.read().unwrap();
            let exec_opts = build_exec_options(ctx, &settings, monitor_id);
            let app_c = ctx.app.clone();
            let res = tokio::task::spawn_blocking(move || {
                os::execute_with_options(action, &app_c, mon.as_ref(), &exec_opts)
            })
            .await
            .map_err(|_| "fast_command_panicked".to_string())?
            .map_err(|e| e.message)?;

            let ok = res
                .get("ok")
                .and_then(|v| v.as_bool())
                .unwrap_or_else(|| res.get("error").is_none());
            let verified = res.get("verified").and_then(|v| v.as_bool()).unwrap_or(true);
            let reply = if ok && verified {
                "Выполнено (быстрая локальная команда)".to_string()
            } else if ok {
                "Команда отправлена, но изменение окна не подтверждено — проверьте экран."
                    .to_string()
            } else {
                let err = res
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("failed");
                format!("Не удалось выполнить команду ({err})")
            };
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
            emit_transcript(&ctx.app, "model", &reply);
            ctx.telemetry.emit(&ctx.app, false);
            return Ok(reply);
        }
    }

    // Tier 1: Gather ambient context + optional Hindsight recall + 1 fresh screenshot
    let ambient = tokio::task::spawn_blocking(collect_ambient_context)
        .await
        .ok()
        .map(|c| c.to_prompt_summary())
        .unwrap_or_default();

    let mut memory_block = String::new();
    if settings.hindsight_enabled && settings.hindsight_auto_recall {
        let h_cfg = HindsightConfig::from_settings(&settings);
        let h_key = crate::credentials::get_live_hindsight();
        if let Ok(recalled) = memory::recall(&h_cfg, h_key.as_deref(), text, Some("low")).await {
            if let Some(formatted) = memory::format_memories_for_prompt(&recalled, 1200) {
                ctx.telemetry.inc_memory_recall();
                memory_block = formatted;
            }
        }
    }

    let frame = tokio::task::spawn_blocking(move || vision::capture_frame_fresh(monitor_id))
        .await
        .map_err(|_| "vision_capture_panicked".to_string())?
        .map_err(|e| format!("vision_capture_failed: {}", e.message))?;
    *ctx.last_monitor.write().unwrap() = Some(frame.monitor);
    ctx.telemetry.inc_frame_sent();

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

    let plan = executor::plan_gui_task(&settings, &prompt, &frame.jpeg).await?;
    ctx.telemetry.inc_executor_call();

    let mut summary = plan.answer.clone();
    let mut exec_ok = true;
    if !plan.steps.is_empty() {
        let all_annotations = plan
            .steps
            .iter()
            .all(|s| matches!(s, GuiStep::Label { .. } | GuiStep::Box { .. } | GuiStep::Line { .. }));
        if armed || all_annotations {
            let before_fg = os::get_foreground_window_info().map(|f| (f.process, f.title));
            let _esc = EscapeHookGuard::arm(
                &ctx.app,
                settings.global_escape_stop,
                Arc::clone(&ctx.gui_epoch),
            );
            let exec_opts = build_exec_options(ctx, &settings, monitor_id);
            let app_clone = ctx.app.clone();
            let monitor = frame.monitor;
            let action = OsAction::GuiBatch {
                steps: plan.steps.clone(),
            };
            let res = tokio::task::spawn_blocking(move || {
                os::execute_with_options(action, &app_clone, Some(&monitor), &exec_opts)
            })
            .await
            .map_err(|_| "gui_batch_panicked".to_string())?
            .map_err(|e| e.message)?;
            if res.get("ok").and_then(|v| v.as_bool()) == Some(false) {
                exec_ok = false;
                let reason = res
                    .get("reason")
                    .or_else(|| res.get("error"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("aborted");
                summary = format!("{summary} (остановлено: {reason})");
            } else if !all_annotations {
                tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                vision::drop_cached_frame();
                let after_fg = os::get_foreground_window_info().map(|f| (f.process, f.title));
                let after_frame =
                    tokio::task::spawn_blocking(move || vision::capture_frame_fresh(monitor_id))
                        .await
                        .ok()
                        .and_then(|r| r.ok());
                if let Some(af) = after_frame {
                    let screen_changed = frame.fingerprint.is_meaningfully_different(&af.fingerprint);
                    let fg_changed = before_fg != after_fg;
                    if !screen_changed && !fg_changed {
                        summary = format!(
                            "{summary} (внимание: экран и активное окно визуально не изменились — проверьте результат)"
                        );
                    }
                }
            }
        } else {
            exec_ok = false;
            summary = format!(
                "{summary} (для выполнения {} шагов включите «Управление ПК»)",
                plan.steps.len()
            );
        }
    }

    emit_action_log(
        &ctx.app,
        "executor",
        &settings.executor_model,
        &format!("{} ({} steps)", summary, plan.steps.len()),
        "executor",
        started.elapsed().as_millis() as u64,
        exec_ok,
    );
    emit_transcript(&ctx.app, "model", &summary);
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
}
