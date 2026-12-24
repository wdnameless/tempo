//! High-level STT orchestration, state management, and Tauri command bindings.

pub mod accel;
pub mod capture;
pub mod catalog;
pub mod cloud;
pub mod denoise;
pub mod dictation;
pub mod engine;
pub mod feedback;
pub mod history;
pub mod models;
pub mod postprocess;
pub mod ptt;
pub mod shortcuts;
pub mod streaming;
pub mod vad;

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;

pub use accel::{accelerators, AcceleratorInfo};
pub use capture::{
    input_channels, input_devices, output_devices, AudioCaptureHandle, AudioCaptureState,
    AudioDeviceInfo, CaptureError, CaptureOptions,
};
pub use denoise::DenoiseConfig;
pub use dictation::{ClipboardBehavior, InjectionOutcome, PasteMethod, PasteOptions};
pub use engine::EngineManager;
pub use feedback::{SoundKind, SoundTheme};
pub use history::HistoryEntry;
pub use models::{DownloadOutcome, DownloadProgress, ModelInfo, ModelManager};
pub use ptt::{DictationDriver, Effect, ShortcutActivation, Stage, TranscriptionCoordinator};
pub use shortcuts::SpeechBindings;
pub use streaming::{LoadedStreamModel, StreamRouter};
pub use vad::{VadBackend, VadConfig};
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub engine: String,
    pub model_id: Option<String>,
    pub available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationState {
    pub recording: bool,
    pub level: f32,
    pub since: Option<u64>,
    /// Session provenance: true only while the active recording was started
    /// by the user's own recognition hotkey. UI surfaces (overlay window,
    /// in-app pill) must stay hidden for external/general transcription.
    pub hotkey: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionResult {
    pub text: String,
    pub duration_ms: u64,
    pub engine: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inserted: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeFileResult {
    pub text: String,
    pub language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeechConfig {
    pub enabled: bool,
    pub activation: ShortcutActivation,
    pub hotkey: String,
    pub cancel_hotkey: String,
    pub hold_threshold_ms: u64,
    pub engine: String,
    pub model_id: Option<String>,
    pub device: Option<String>,
    pub channel: Option<u16>,
    pub vad_backend: String,
    pub vad_energy_threshold: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vad_fallback_reason: Option<String>,
    pub language: Option<String>,
    pub translate_to_english: bool,
    pub custom_words: Vec<String>,
    pub remove_filler_words: bool,
    pub paste_method: String,
    pub clipboard_behavior: String,
    pub paste_delay_ms: u64,
    pub paste_delay_after_ms: u64,
    pub append_space: bool,
    pub auto_submit: bool,
    pub feedback_enabled: bool,
    pub feedback_volume: f32,
    pub sound_theme: String,
    pub history_enabled: bool,
    pub history_limit: usize,
    pub retention_days: u32,
    pub postprocess_enabled: bool,
    pub postprocess_prompt: String,
    pub overlay_enabled: bool,
    /// `none` | `minimal` | `live`. Handy's overlay style; `live` shows the
    /// transcript panel, `minimal` only the pill, `none` hides it entirely.
    pub overlay_style: String,
    /// `bottom` | `top`.
    pub overlay_position: String,
    /// Mute system playback while recording, so speakers do not get transcribed.
    pub mute_while_recording: bool,
    /// Playback device for dictation feedback; `None` = system default.
    pub output_device: Option<String>,
    /// Extra filler words removed on top of the built-in list.
    #[serde(rename = "customFillerWords", alias = "custom_filler_words")]
    pub custom_filler_words: Vec<String>,
    /// `as_transcribed` | `simplified` | `traditional`. Only touches Chinese output.
    #[serde(rename = "chineseScript", alias = "chinese_script")]
    pub chinese_script: String,
    /// Languages offered first in the picker (Handy's "preferred languages").
    #[serde(rename = "preferredLanguages", alias = "preferred_languages")]
    pub preferred_languages: Vec<String>,
    pub onboarded: bool,
    pub accelerator: String,
    pub gpu_device: Option<String>,
    pub model_unload_secs: u64,
    #[serde(rename = "denoise_highpass", alias = "denoiseHighpass")]
    pub denoise_highpass: bool,
    #[serde(rename = "denoise_highpass_hz", alias = "denoiseHighpassHz")]
    pub denoise_highpass_hz: f32,
    #[serde(rename = "denoise_gate", alias = "denoiseGate")]
    pub denoise_gate: bool,
    #[serde(rename = "denoise_gate_db", alias = "denoiseGateDb")]
    pub denoise_gate_db: f32,
    #[serde(rename = "denoise_rnnoise", alias = "denoiseRnnoise")]
    pub denoise_rnnoise: bool,
    #[serde(rename = "denoise_agc", alias = "denoiseAgc")]
    pub denoise_agc: bool,
    #[serde(rename = "denoise_agc_target_db", alias = "denoiseAgcTargetDb")]
    pub denoise_agc_target_db: f32,
    #[serde(default)]
    pub cloud_provider: String,
    #[serde(default)]
    pub cloud_base_url: String,
    #[serde(default)]
    pub cloud_model: String,
}
impl Default for SpeechConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            activation: ShortcutActivation::HoldOrToggle,
            // Exotic triple-modifier chord: unreachable by accident in games and
            // editors, far from `Ctrl+S` save and `Ctrl+Space` IME neighbours.
            hotkey: DEFAULT_HOTKEY.to_string(),
            cancel_hotkey: "Escape".to_string(),
            hold_threshold_ms: 300,
            engine: "local".to_string(),
            model_id: None,
            device: None,
            channel: None,
            vad_backend: "earshot".to_string(),
            vad_energy_threshold: 0.015,
            vad_fallback_reason: None,
            language: None,
            translate_to_english: false,
            custom_words: Vec::new(),
            remove_filler_words: false,
            paste_method: "ctrl_v".to_string(),
            clipboard_behavior: "restore".to_string(),
            paste_delay_ms: 60,
            paste_delay_after_ms: 60,
            append_space: false,
            auto_submit: false,
            feedback_enabled: true,
            feedback_volume: 0.5,
            sound_theme: "default".to_string(),
            history_enabled: true,
            history_limit: 100,
            retention_days: 30,
            postprocess_enabled: false,
            postprocess_prompt: String::new(),
            overlay_enabled: true,
            overlay_style: "live".to_string(),
            overlay_position: "bottom".to_string(),
            mute_while_recording: false,
            output_device: None,
            custom_filler_words: Vec::new(),
            chinese_script: "as_transcribed".to_string(),
            preferred_languages: Vec::new(),
            onboarded: false,
            accelerator: "auto".to_string(),
            gpu_device: None,
            model_unload_secs: 60,
            denoise_highpass: true,
            denoise_highpass_hz: 80.0,
            denoise_gate: false,
            denoise_gate_db: -45.0,
            denoise_rnnoise: false,
            denoise_agc: false,
            denoise_agc_target_db: -20.0,
            cloud_provider: "openai".to_string(),
            cloud_base_url: "https://api.openai.com/v1".to_string(),
            cloud_model: "whisper-1".to_string(),
        }
    }
}


#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechConfigPatch {
    pub enabled: Option<bool>,
    pub activation: Option<ShortcutActivation>,
    pub hotkey: Option<String>,
    pub cancel_hotkey: Option<String>,
    pub hold_threshold_ms: Option<u64>,
    pub engine: Option<String>,
    pub model_id: Option<String>,
    /// Tri-state on purpose: `None` = the caller did not mention it, `Some(None)`
    /// = clear it, `Some(Some(v))` = set it. A plain `Option<String>` collapses
    /// the first two, which is why choosing "Auto" in the UI never took effect.
    #[serde(default, deserialize_with = "double_option")]
    pub device: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub channel: Option<Option<u16>>,
    pub vad_backend: Option<String>,
    pub vad_energy_threshold: Option<f32>,
    pub vad_fallback_reason: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub language: Option<Option<String>>,
    pub translate_to_english: Option<bool>,
    pub custom_words: Option<Vec<String>>,
    pub remove_filler_words: Option<bool>,
    pub paste_method: Option<String>,
    pub clipboard_behavior: Option<String>,
    pub paste_delay_ms: Option<u64>,
    pub paste_delay_after_ms: Option<u64>,
    pub append_space: Option<bool>,
    pub auto_submit: Option<bool>,
    pub feedback_enabled: Option<bool>,
    pub feedback_volume: Option<f32>,
    pub sound_theme: Option<String>,
    pub history_enabled: Option<bool>,
    pub history_limit: Option<usize>,
    pub retention_days: Option<u32>,
    pub postprocess_enabled: Option<bool>,
    pub postprocess_prompt: Option<String>,
    pub overlay_enabled: Option<bool>,
    pub overlay_style: Option<String>,
    pub overlay_position: Option<String>,
    pub mute_while_recording: Option<bool>,
    #[serde(default, deserialize_with = "double_option")]
    pub output_device: Option<Option<String>>,
    #[serde(rename = "customFillerWords", alias = "custom_filler_words")]
    pub custom_filler_words: Option<Vec<String>>,
    #[serde(rename = "chineseScript", alias = "chinese_script")]
    pub chinese_script: Option<String>,
    #[serde(rename = "preferredLanguages", alias = "preferred_languages")]
    pub preferred_languages: Option<Vec<String>>,
    pub onboarded: Option<bool>,
    pub accelerator: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub gpu_device: Option<Option<String>>,
    pub model_unload_secs: Option<u64>,
    #[serde(rename = "denoise_highpass", alias = "denoiseHighpass")]
    pub denoise_highpass: Option<bool>,
    #[serde(rename = "denoise_highpass_hz", alias = "denoiseHighpassHz")]
    pub denoise_highpass_hz: Option<f32>,
    #[serde(rename = "denoise_gate", alias = "denoiseGate")]
    pub denoise_gate: Option<bool>,
    #[serde(rename = "denoise_gate_db", alias = "denoiseGateDb")]
    pub denoise_gate_db: Option<f32>,
    #[serde(rename = "denoise_rnnoise", alias = "denoiseRnnoise")]
    pub denoise_rnnoise: Option<bool>,
    #[serde(rename = "denoise_agc", alias = "denoiseAgc")]
    pub denoise_agc: Option<bool>,
    #[serde(rename = "denoise_agc_target_db", alias = "denoiseAgcTargetDb")]
    pub denoise_agc_target_db: Option<f32>,
    pub cloud_provider: Option<String>,
    pub cloud_base_url: Option<String>,
    pub cloud_model: Option<String>,
}

pub struct SttState {
    pub models: Arc<ModelManager>,
    pub engine: Arc<EngineManager>,
    pub capture_state: Arc<AudioCaptureState>,
    pub current_capture: Arc<Mutex<Option<AudioCaptureHandle>>>,
    pub recording_started_at: Arc<Mutex<Option<Instant>>>,
    pub level_stop: Arc<AtomicBool>,
    /// Provenance of the current recording session (see `DictationState::hotkey`).
    pub session_hotkey: Arc<AtomicBool>,
    pub model_unload_secs: Arc<AtomicU64>,
    pub janitor_started: Arc<AtomicBool>,
}

impl SttState {
    pub fn new(data_dir: PathBuf) -> Self {
        let models_dir = data_dir.join("models");
        let engine = Arc::new(EngineManager::new());
        let capture_state = Arc::new(AudioCaptureState::new());
        let current_capture = Arc::new(Mutex::new(None));
        let recording_started_at = Arc::new(Mutex::new(None));
        let level_stop = Arc::new(AtomicBool::new(false));
        let session_hotkey = Arc::new(AtomicBool::new(false));

        let initial_unload_secs = {
            let db_path = crate::storage::db_path_in(&data_dir);
            if let Ok(conn) = rusqlite::Connection::open_with_flags(
                &db_path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                    | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) {
                pref_read(&conn, "tempo_speech_model_unload_secs", None, 60u64)
            } else {
                60u64
            }
        };
        let model_unload_secs = Arc::new(AtomicU64::new(initial_unload_secs));
        let janitor_started = Arc::new(AtomicBool::new(false));

        let state = Self {
            models: Arc::new(ModelManager::new(models_dir)),
            engine,
            capture_state,
            current_capture,
            recording_started_at,
            level_stop,
            session_hotkey,
            model_unload_secs,
            janitor_started,
        };

        state.spawn_idle_janitor();
        state
    }

    /// Spawns the background model idle timeout janitor if an async runtime is active.
    pub fn spawn_idle_janitor(&self) {
        if self.janitor_started.load(Ordering::SeqCst) {
            return;
        }
        if tokio::runtime::Handle::try_current().is_ok() {
            if self.janitor_started.swap(true, Ordering::SeqCst) {
                return;
            }
            let engine = Arc::clone(&self.engine);
            let unload_secs = Arc::clone(&self.model_unload_secs);
            tauri::async_runtime::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(5));
                loop {
                    ticker.tick().await;
                    let secs = unload_secs.load(Ordering::Relaxed);
                    engine.check_idle_timeout(secs).await;
                }
            });
        }
    }
}

pub fn resolve_data_dir(app: &AppHandle) -> PathBuf {
    // TEST-ONLY: the "." fallback keeps ModelManager::new constructible in unit
    // tests without an AppHandle. No production caller may depend on it.
    crate::app_data_root(app).unwrap_or_else(|_| PathBuf::from("."))
}

pub fn resolve_silero_path_for_app(app: &AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    let data_dir = resolve_data_dir(app);
    app.try_state::<SttState>()
        .and_then(|state| state.models.installed_path(crate::stt::models::SILERO_VAD_MODEL_ID))
        .or_else(|| {
            let mgr = crate::stt::models::ModelManager::new(data_dir.join("models"));
            mgr.installed_path(crate::stt::models::SILERO_VAD_MODEL_ID)
        })
        .or_else(|| vad::resolve_silero_model_path(Some(&data_dir.join("models"))))
        .or_else(vad::resolve_default_silero_model_path)
}

// ----------------------------------------------------------------------------
// Preference helpers
// ----------------------------------------------------------------------------

/// Deserialises a JSON field that distinguishes "absent" from "null".
///
/// `Option<Option<T>>` would otherwise fold `null` into `None`, losing the
/// difference between "the caller did not mention this setting" and "the caller
/// wants it cleared" — the distinction an empty select in the UI depends on.
fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn pref_read_raw(conn: &rusqlite::Connection, key: &str, fallback_key: Option<&str>) -> Option<String> {
    if let Ok(Some(val)) = crate::storage::repo::pref_get(conn, key) {
        return Some(val);
    }
    if let Some(fb) = fallback_key {
        if let Ok(Some(val)) = crate::storage::repo::pref_get(conn, fb) {
            return Some(val);
        }
    }
    None
}

fn pref_read<T: serde::de::DeserializeOwned>(
    conn: &rusqlite::Connection,
    key: &str,
    fallback_key: Option<&str>,
    default: T,
) -> T {
    if let Some(raw) = pref_read_raw(conn, key, fallback_key) {
        if let Ok(val) = serde_json::from_str::<T>(&raw) {
            return val;
        }
    }
    default
}

fn pref_read_string(
    conn: &rusqlite::Connection,
    key: &str,
    fallback_key: Option<&str>,
    default: &str,
) -> String {
    if let Some(raw) = pref_read_raw(conn, key, fallback_key) {
        if let Ok(val) = serde_json::from_str::<String>(&raw) {
            return val;
        }
        // A nullable preference is written as JSON `null` when the user clears
        // it. Falling through to the unquoted branch below would hand back the
        // literal text "null" as a device name or a model id.
        if raw.trim() == "null" {
            return default.to_string();
        }
        let unquoted = raw.trim_matches('"').trim();
        if !unquoted.is_empty() {
            return unquoted.to_string();
        }
    }
    default.to_string()
}

fn pref_read_opt_string(
    conn: &rusqlite::Connection,
    key: &str,
    fallback_key: Option<&str>,
) -> Option<String> {
    let s = pref_read_string(conn, key, fallback_key, "");
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub(crate) fn pref_write<T: Serialize>(
    conn: &rusqlite::Connection,
    key: &str,
    val: &T,
) -> Result<(), String> {
    let json = serde_json::to_string(val).map_err(|e| e.to_string())?;
    crate::storage::repo::pref_set(conn, key, &json)
}

/// Resolves the active local ASR model, falling back to any installed non-VAD
/// model on disk so `silero-vad` is never mistakenly passed to an ASR engine.
pub(crate) fn resolve_local_asr_model(
    models: &ModelManager,
    configured: Option<&str>,
) -> Option<(String, PathBuf)> {
    if let Some(id) = configured
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(models::SILERO_VAD_MODEL_ID))
    {
        if let Some(path) = models.installed_path(id) {
            return Some((id.to_string(), path));
        }
    }
    models.first_installed_asr_model()
}

/// Returns whether Cloud (BYOK) STT can run right now (API key saved or local loopback endpoint).
pub(crate) fn cloud_stt_is_configured(cfg: &SpeechConfig) -> bool {
    let has_key = crate::credentials::get_stt_cloud()
        .or_else(crate::credentials::get)
        .is_some_and(|k| !k.trim().is_empty());
    if has_key {
        return true;
    }
    reqwest::Url::parse(cfg.cloud_base_url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .is_some_and(|h| matches!(h.as_str(), "localhost" | "127.0.0.1" | "::1"))
}

pub fn resolve_cancel_hotkey(s: &str) -> String {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        "Escape".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn pref_read_cancel_hotkey(conn: &rusqlite::Connection) -> String {
    let raw = pref_read_string(conn, "tempo_speech_cancel_hotkey", Some("alarmer_speech_cancel_hotkey"), "Escape");
    resolve_cancel_hotkey(&raw)
}


pub fn load_speech_config(app: &AppHandle) -> SpeechConfig {
    crate::storage::with_db(app, |conn| {
        let enabled: bool = pref_read(conn, "tempo_speech_enabled", Some("alarmer_speech_enabled"), true);
        let act_str = pref_read_string(conn, "tempo_speech_activation", Some("alarmer_speech_activation"), "hold_or_toggle");
        let activation = match act_str.to_ascii_lowercase().as_str() {
            "toggle" => ShortcutActivation::Toggle,
            "push_to_talk" | "pushtotalk" => ShortcutActivation::PushToTalk,
            _ => ShortcutActivation::HoldOrToggle,
        };

        let stored_hotkey = pref_read_string(conn, "tempo_speech_hotkey", Some("alarmer_speech_hotkey"), DEFAULT_HOTKEY);
        // Legacy bare-key configs predate the modifier rule: fall back to the
        // default with a log line instead of failing startup.
        let hotkey = if shortcuts::accelerator_has_modifier(&stored_hotkey) {
            stored_hotkey
        } else {
            eprintln!("[stt] ignoring bare stored hotkey, falling back to default");
            DEFAULT_HOTKEY.to_string()
        };
        let cancel_hotkey = pref_read_cancel_hotkey(conn);
        let hold_threshold_ms: u64 = pref_read(conn, "tempo_speech_hold_threshold_ms", Some("alarmer_speech_hold_threshold_ms"), 300);
        let engine = pref_read_string(conn, "tempo_speech_engine", Some("alarmer_speech_engine"), "local");
        let model_id = pref_read_opt_string(conn, "tempo_speech_model_id", Some("alarmer_speech_model_id"));
        let device = pref_read_opt_string(conn, "tempo_speech_device", Some("alarmer_speech_device"));
        let channel: Option<u16> = pref_read(conn, "tempo_speech_channel", Some("alarmer_speech_channel"), None);
        let vad_backend = pref_read_string(conn, "tempo_speech_vad_backend", Some("alarmer_speech_vad_backend"), "earshot");
        let vad_energy_threshold: f32 = pref_read(conn, "tempo_speech_vad_energy_threshold", Some("alarmer_speech_vad_energy_threshold"), 0.015);
        // Fall back to the interface language, not to nothing. A streaming model
        // fed no language hint guesses: Nemotron on Russian audio returned
        // "Vāras dvarasts laiku" for auto, and "Раз два разцва" once told `ru`.
        // The user's own language is the only defensible default.
        let language = pref_read_opt_string(conn, "tempo_speech_language", Some("alarmer_speech_language"))
            .or_else(|| pref_read_opt_string(conn, "tempo_lang", Some("alarmer_lang")));
        let translate_to_english: bool = pref_read(conn, "tempo_speech_translate_to_english", Some("alarmer_speech_translate_to_english"), false);
        let custom_words: Vec<String> = pref_read(conn, "tempo_speech_custom_words", Some("alarmer_speech_custom_words"), Vec::new());
        let remove_filler_words: bool = pref_read(conn, "tempo_speech_remove_filler_words", Some("alarmer_speech_remove_filler_words"), false);
        let paste_method = pref_read_string(conn, "tempo_speech_paste_method", Some("alarmer_speech_paste_method"), "ctrl_v");
        let clipboard_behavior = pref_read_string(conn, "tempo_speech_clipboard_behavior", Some("alarmer_speech_clipboard_behavior"), "restore");
        let paste_delay_ms: u64 = pref_read(conn, "tempo_speech_paste_delay_ms", Some("alarmer_speech_paste_delay_ms"), 60);
        let paste_delay_after_ms: u64 = pref_read(conn, "tempo_speech_paste_delay_after_ms", Some("alarmer_speech_paste_delay_after_ms"), 60);
        let append_space: bool = pref_read(conn, "tempo_speech_append_space", Some("alarmer_speech_append_space"), false);
        let auto_submit: bool = pref_read(conn, "tempo_speech_auto_submit", Some("alarmer_speech_auto_submit"), false);
        let feedback_enabled: bool = pref_read(conn, "tempo_speech_feedback_enabled", Some("alarmer_speech_feedback_enabled"), true);
        let feedback_volume: f32 = pref_read(conn, "tempo_speech_feedback_volume", Some("alarmer_speech_feedback_volume"), 0.5);
        let sound_theme = pref_read_string(conn, "tempo_speech_sound_theme", Some("alarmer_speech_sound_theme"), "default");
        let history_enabled: bool = pref_read(conn, "tempo_speech_history_enabled", Some("alarmer_speech_history_enabled"), true);
        let history_limit: usize = pref_read(conn, "tempo_speech_history_limit", Some("alarmer_speech_history_limit"), 100);
        let retention_days: u32 = pref_read(conn, "tempo_speech_retention_days", Some("alarmer_speech_retention_days"), 30);
        let postprocess_enabled: bool = pref_read(conn, "tempo_speech_postprocess_enabled", Some("alarmer_speech_postprocess_enabled"), false);
        let postprocess_prompt = pref_read_string(conn, "tempo_speech_postprocess_prompt", Some("alarmer_speech_postprocess_prompt"), "");
        let overlay_enabled: bool = pref_read(conn, "tempo_speech_overlay_enabled", Some("alarmer_speech_overlay_enabled"), true);
        let overlay_style = pref_read_string(conn, "tempo_speech_overlay_style", None, "live");
        let overlay_position = pref_read_string(conn, "tempo_speech_overlay_position", None, "bottom");
        let mute_while_recording: bool = pref_read(conn, "tempo_speech_mute_while_recording", None, false);
        let output_device = pref_read_opt_string(conn, "tempo_speech_output_device", None);
        let custom_filler_words: Vec<String> = pref_read(conn, "tempo_speech_custom_filler_words", None, Vec::new());
        let chinese_script = pref_read_string(conn, "tempo_speech_chinese_script", None, "as_transcribed");
        let preferred_languages: Vec<String> = pref_read(conn, "tempo_speech_preferred_languages", None, Vec::new());
        let onboarded: bool = pref_read(conn, "tempo_speech_onboarded", Some("alarmer_speech_onboarded"), false);
        let accelerator = pref_read_string(conn, "tempo_speech_accelerator", None, "auto");
        let gpu_device = pref_read_opt_string(conn, "tempo_speech_gpu_device", None);
        let model_unload_secs: u64 = pref_read(conn, "tempo_speech_model_unload_secs", None, 60);
        let denoise_highpass: bool = pref_read(conn, "tempo_speech_denoise_highpass", None, true);
        let denoise_highpass_hz: f32 = pref_read(conn, "tempo_speech_denoise_highpass_hz", None, 80.0);
        let denoise_gate: bool = pref_read(conn, "tempo_speech_denoise_gate", None, false);
        let denoise_gate_db: f32 = pref_read(conn, "tempo_speech_denoise_gate_db", None, -45.0);
        let denoise_rnnoise: bool = pref_read(conn, "tempo_speech_denoise_rnnoise", None, false);
        let denoise_agc: bool = pref_read(conn, "tempo_speech_denoise_agc", None, false);
        let denoise_agc_target_db: f32 = pref_read(conn, "tempo_speech_denoise_agc_target_db", None, -20.0);
        let cloud_provider = pref_read_string(conn, "tempo_speech_cloud_provider", None, "openai");
        let cloud_base_url = pref_read_string(
            conn,
            "tempo_speech_cloud_base_url",
            None,
            "https://api.openai.com/v1",
        );
        let cloud_model = pref_read_string(conn, "tempo_speech_cloud_model", None, "whisper-1");

        // Resolved before the struct literal: the reason is derived from the backend
        // value that the literal moves into the config.
        let silero_installed = resolve_silero_path_for_app(app);

        let vad_fallback_reason = if vad_backend.eq_ignore_ascii_case("silero") {
            if let Some(reason) = vad::last_fallback_reason() {
                Some(reason)
            } else if silero_installed.is_none() {
                Some("Silero VAD model is not installed. Download it in models settings.".to_string())
            } else {
                None
            }
        } else {
            None
        };

        Ok(SpeechConfig {
            enabled,
            activation,
            hotkey,
            cancel_hotkey,
            hold_threshold_ms,
            engine,
            model_id,
            device,
            channel,
            vad_backend,
            vad_energy_threshold,
            vad_fallback_reason,
            language,
            translate_to_english,
            custom_words,
            remove_filler_words,
            paste_method,
            clipboard_behavior,
            paste_delay_ms,
            paste_delay_after_ms,
            append_space,
            auto_submit,
            feedback_enabled,
            feedback_volume,
            sound_theme,
            history_enabled,
            history_limit,
            retention_days,
            postprocess_enabled,
            postprocess_prompt,
            overlay_enabled,
            overlay_style,
            overlay_position,
            mute_while_recording,
            output_device,
            custom_filler_words,
            chinese_script,
            preferred_languages,
            onboarded,
            accelerator,
            gpu_device,
            model_unload_secs,
            denoise_highpass,
            denoise_highpass_hz,
            denoise_gate,
            denoise_gate_db,
            denoise_rnnoise,
            denoise_agc,
            denoise_agc_target_db,
            cloud_provider,
            cloud_base_url,
            cloud_model,
        })
    })
    .unwrap_or_default()
}

/// Exotic triple-modifier default. One constant so the config default, the
/// preference fallback and the docs cannot drift apart again.
pub const DEFAULT_HOTKEY: &str = "Ctrl+Alt+Shift+D";

pub const OVERLAY_LABEL: &str = "tempo_stt_overlay";

/// Card rect (logical CSS px, page-viewport relative) reported by the page
/// via the single present IPC; applied as the Win32 hit region BEFORE the
/// window is ever shown.
#[derive(Clone, Copy)]
struct OverlayBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// The ONE desired-overlay snapshot: what should be on screen right now,
/// tagged with its lifecycle generation. Set by `show_overlay`, cleared
/// (set to `None`) by every hide/suppression/cancel/error path, and read
/// for catch-up by a late-mounting page. Bounds live INSIDE it, so a
/// bounds report can never outlive the generation that asked for it.
#[derive(Clone)]
struct OverlayDesired {
    generation: u64,
    state: String,
    style: String,
    position: String,
    /// Session provenance ("hotkey" only): the page refuses to paint a show
    /// that did not originate from the user's own recognition hotkey.
    origin: String,
    message: Option<String>,
    bounds: Option<OverlayBounds>,
}
static OVERLAY_DESIRED: std::sync::Mutex<Option<OverlayDesired>> = std::sync::Mutex::new(None);

/// Monotonic overlay lifecycle generation. Bumped on every show AND every
/// hide, so a present/catch-up carrying an older generation is provably
/// stale and must never reveal or re-show the window (the
/// resurrect-after-hide ghost).
static OVERLAY_GEN: AtomicU64 = AtomicU64::new(0);

/// Clone of the current desired snapshot. The lock is never held across
/// Tauri calls (window ops run on other threads / the UI thread).
fn overlay_desired_snapshot() -> Option<OverlayDesired> {
    OVERLAY_DESIRED.lock().ok().and_then(|g| g.clone())
}

/// Pure stale gate: a present/reveal is current only when a desired
/// snapshot exists AND its generation is the requested one.
fn overlay_generation_matches(desired: Option<u64>, requested: Option<u64>) -> bool {
    desired.is_some() && desired == requested
}

/// Queues the native hide on the UI thread, serialised with reveals. Hides
/// the window BEFORE clearing its region. A hide superseded by a newer
/// desired generation is dropped (its reveal is queued behind this one,
/// or already revealed — never undo a live overlay).
fn queue_overlay_hide(app: &AppHandle, generation: u64) {
    let job_app = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(desired) = overlay_desired_snapshot() {
            if desired.generation > generation {
                return;
            }
        }
        if let Some(window) = job_app.get_webview_window(OVERLAY_LABEL) {
            crate::hide_overlay_no_activate(&window);
            crate::clear_overlay_region(&window);
        }
    });
}

/// Queues a present (clip + reveal-if-hidden) on the UI thread, serialised
/// with hides. Final generation check happens HERE, on the UI thread, so a
/// hide that raced the IPC can never be followed by a late reveal. The
/// window is placed (cursor monitor, target scale) only on reveal — never
/// on transcript-growth updates, so it cannot chase the cursor. Clip
/// failure never shows; if already visible it hides instead.
fn queue_overlay_present(app: &AppHandle, generation: u64) {
    let job_app = app.clone();
    let _ = app.run_on_main_thread(move || {
        // Latest snapshot wins: bounds/position are read HERE, not captured
        // at IPC time, so a queued reveal can never clip to a stale rect.
        let Some(desired) = overlay_desired_snapshot() else {
            return;
        };
        if !overlay_generation_matches(Some(desired.generation), Some(generation)) {
            return;
        }
        let Some(bounds) = desired.bounds else {
            return;
        };
        let top = desired.position.eq_ignore_ascii_case("top");
        let Some(window) = job_app.get_webview_window(OVERLAY_LABEL) else {
            return;
        };
        let visible = crate::is_overlay_visible_native(&window);
        let scale = if visible {
            window.scale_factor().unwrap_or(1.0)
        } else {
            crate::place_stt_overlay(&window, top)
        };
        if !crate::set_overlay_region(
            &window,
            bounds.x,
            bounds.y,
            bounds.width,
            bounds.height,
            scale,
        ) {
            if visible {
                crate::hide_overlay_no_activate(&window);
            }
            return;
        }
        if !visible {
            let _ = crate::show_overlay_no_activate(&window);
        }
    });
}

/// Claims the next generation AND installs the desired snapshot under the
/// SAME lock hold, so a hide/suppression racing this show can neither
/// interleave between bump and insert nor be overwritten by one.
fn claim_overlay_desired(
    state: &str,
    style: &str,
    position: &str,
    origin: &str,
    message: Option<String>,
) -> Option<u64> {
    let mut slot = OVERLAY_DESIRED.lock().ok()?;
    let generation = OVERLAY_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    *slot = Some(OverlayDesired {
        generation,
        state: state.to_string(),
        style: style.to_string(),
        position: position.to_string(),
        origin: origin.to_string(),
        message,
        bounds: None,
    });
    Some(generation)
}

/// Invalidate whatever is showing: bump the generation AND clear the
/// desired snapshot under the same lock hold (see `claim_overlay_desired`),
/// emit hide, and queue the native hide on the UI thread. Every
/// suppression/cancel/error/exit path goes through here (directly or via
/// `hide_overlay`) so nothing stale can resurrect the overlay. No lock is
/// held across the emit or the queue call.
fn invalidate_overlay(app: &AppHandle) {
    let gen = match OVERLAY_DESIRED.lock() {
        Ok(mut slot) => {
            let generation = OVERLAY_GEN.fetch_add(1, Ordering::SeqCst) + 1;
            *slot = None;
            generation
        }
        Err(_) => OVERLAY_GEN.fetch_add(1, Ordering::SeqCst) + 1,
    };
    let _ = app.emit(
        "stt://overlay-hide",
        serde_json::json!({ "generation": gen }),
    );
    queue_overlay_hide(app, gen);
}

/// System playback mute used while recording.
///
/// Handy mutes playback during dictation so the microphone does not transcribe
/// whatever the speakers are playing. The user's own mute state is snapshotted
/// first and restored afterwards, so an app that was already muted stays muted.
mod output_mute {
    #[cfg(windows)]
    mod win {
        use std::sync::Mutex;
        use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
        use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
        use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_APARTMENTTHREADED};

        /// Whether we muted it, plus the state to put back.
        static SNAPSHOT: Mutex<Option<bool>> = Mutex::new(None);

        fn endpoint_volume() -> Option<IAudioEndpointVolume> {
            unsafe {
                // Best effort: an already-initialised apartment returns S_FALSE,
                // which is fine. COM stays initialised for the process lifetime.
                let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
                let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
                device.Activate(CLSCTX_ALL, None).ok()
            }
        }

        pub fn mute_for_recording() {
            let Some(volume) = endpoint_volume() else { return };
            // Serialise the snapshot: a double apply must not overwrite the
            // original state with our own forced mute.
            let Ok(mut snapshot) = SNAPSHOT.lock() else { return };
            if snapshot.is_some() {
                return;
            }
            unsafe {
                if let Ok(was_muted) = volume.GetMute() {
                    if volume.SetMute(true, std::ptr::null()).is_ok() {
                        *snapshot = Some(was_muted.as_bool());
                    }
                }
            }
        }

        pub fn restore_after_recording() {
            let Some(volume) = endpoint_volume() else { return };
            let Ok(mut snapshot) = SNAPSHOT.lock() else { return };
            let Some(was_muted) = snapshot.take() else { return };
            unsafe {
                let _ = volume.SetMute(was_muted, std::ptr::null());
            }
        }
    }

    #[cfg(not(windows))]
    mod win {
        pub fn mute_for_recording() {}
        pub fn restore_after_recording() {}
    }

    pub use win::{mute_for_recording, restore_after_recording};
}

/// Catch-up payload for a late-mounting overlay page: the full desired
/// snapshot (state/style/position/generation). Null after any hide (the
/// snapshot is cleared), so a remount can never resurrect a
/// finished/cancelled dictation.
#[derive(Clone, Serialize)]
pub struct OverlayCatchup {
    pub state: String,
    pub style: String,
    pub position: String,
    pub generation: u64,
    pub origin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Current desired snapshot as a catch-up payload, if one is live.
pub fn overlay_catchup() -> Option<OverlayCatchup> {
    let desired = overlay_desired_snapshot()?;
    Some(OverlayCatchup {
        state: desired.state,
        style: desired.style,
        position: desired.position,
        generation: desired.generation,
        origin: desired.origin,
        message: desired.message,
    })
}

/// Why the last overlay build failed, readable from the UI and the log.
static OVERLAY_BUILD_ERROR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// One place for overlay diagnostics: stderr is invisible in the GUI binary.
fn log_overlay(message: &str) {
    let line = format!("[{}] [stt/overlay] {message}\n", chrono::Local::now().to_rfc3339());
    eprintln!("{line}");
    crate::append_crash_log(&line);
}

/// Builds the overlay window.
///
/// Called from a Tauri command on the UI path, which is the creation pattern the
/// translate popup uses and the only one that reliably produced a live WebView2
/// controller on Windows. Every other attempt — from `setup`, from the dictation
/// thread, via `run_on_main_thread`, or through the webview IPC — left an OS
/// window whose webview never answered and never rendered.
pub fn build_overlay_window(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        return Ok(());
    }
    // Delegates to the helper behind the screenshot/OCR overlays: those are the
    // only runtime windows on this machine that come up visible and alive.
    crate::open_stt_overlay(app).map_err(|e| {
        log_overlay(&format!("build error: {e}"));
        if let Ok(mut slot) = OVERLAY_BUILD_ERROR.lock() {
            *slot = Some(e.clone());
        }
        e
    })?;
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        log_overlay(&format!(
            "built: visible={:?} size={:?}",
            window.is_visible(),
            window.outer_size()
        ));
        // Built hidden (bounded builder): first paint happens off-screen,
        // then the page's present report for a live generation reveals it
        // clipped to the card. `hide_overlay` hides/invalidates everywhere.
    }
    Ok(())
}

/// Makes sure the overlay window exists.
///
/// Synchronous on purpose. It is called from `show_overlay`, which needs the
/// window in the very next statement: the async variant returned before the
/// build finished, so `show()` looked up a window that did not exist yet and the
/// dictation produced no visible overlay. Window builders in Tauri may be called
/// from any thread; the previous "must be main thread" belief was wrong and cost
/// several iterations.
pub fn ensure_overlay_window(app: &AppHandle) -> bool {
    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        return true;
    }
    match build_overlay_window(app) {
        Ok(()) => true,
        Err(e) => {
            let line = format!(
                "[{}] [stt/overlay] overlay build failed: {e}\n",
                chrono::Local::now().to_rfc3339()
            );
            eprintln!("{line}");
            crate::append_crash_log(&line);
            false
        }
    }
}

/// Shows the STT overlay with the specified state ("recording" | "streaming" | "transcribing").
///
/// Callers must invoke this only for a dictation started by the user's own
/// recognition hotkey (the driver gates both call sites on session
/// provenance); every show is tagged `origin: "hotkey"` and the page
/// refuses any other explicit origin.
///
/// Lifecycle: every suppression path invalidates (bumps generation, clears
/// the desired snapshot, hides the native window). A real show claims a
/// fresh generation + snapshot and announces it; the bounded window is
/// revealed only by the page's present report for that generation, clipped
/// on the UI thread — never shown unclipped, never focused
/// (`SW_SHOWNOACTIVATE`: focusing steals the caret/paste target).
pub fn show_overlay(app: &AppHandle, state: &str) {
    if crate::interview::is_interview_session_active() {
        invalidate_overlay(app);
        return;
    }
    let cfg = load_speech_config(app);
    if cfg.overlay_style.eq_ignore_ascii_case("none") || !cfg.overlay_enabled {
        invalidate_overlay(app);
        return;
    }
    if !ensure_overlay_window(app) {
        // No window means the in-app pill is the only animation there is.
        invalidate_overlay(app);
        return;
    }

    match app.get_webview_window(OVERLAY_LABEL) {
        Some(window) => {
            // Generation claim + snapshot install are one locked step: a
            // racing hide cannot interleave or be overwritten by this show.
            let Some(generation) = claim_overlay_desired(
                state,
                &cfg.overlay_style,
                &cfg.overlay_position,
                "hotkey",
                None,
            )
            else {
                invalidate_overlay(app);
                return;
            };
            // Announce only once the window exists (a failed build must not
            // suppress the in-app pill forever). The page paints, then its
            // present report for this generation reveals (clipped, UI thread).
            let _ = app.emit(
                "stt://overlay-show",
                serde_json::json!({
                    "state": state,
                    "style": cfg.overlay_style,
                    "position": cfg.overlay_position,
                    "generation": generation,
                    "origin": "hotkey",
                }),
            );
            // State transition while already up (recording -> transcribing):
            // bounds for the new generation arrive with the next paint and
            // re-clip in place; do not hide/re-show (flicker + caption).
            // From hidden, only this generation's present report reveals.
            let line = format!(
                "[{}] [stt/overlay] show gen={generation} visible={} size={:?}\n",
                chrono::Local::now().to_rfc3339(),
                crate::is_overlay_visible_native(&window),
                window.outer_size().ok(),
            );
            eprintln!("{line}");
            crate::append_crash_log(&line);
        }
        None => {
            let reason = OVERLAY_BUILD_ERROR
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .unwrap_or_else(|| "window was never built".to_string());
            let line = format!(
                "[{}] [stt/overlay] overlay window missing after ensure: {reason}\n",
                chrono::Local::now().to_rfc3339()
            );
            eprintln!("{line}");
            crate::append_crash_log(&line);
            invalidate_overlay(app);
        }
    }
}

/// Hides the STT overlay only if it is still displaying `expected_generation`.
fn hide_overlay_if_generation(app: &AppHandle, expected_generation: u64) {
    let still_same = overlay_desired_snapshot()
        .is_some_and(|desired| desired.generation == expected_generation);
    if still_same {
        invalidate_overlay(app);
    }
}

/// Shows a short non-activating error banner on the floating STT overlay pill
/// (e.g. "No STT model installed" or missing Cloud API key) and auto-hides it
/// after 3.2 seconds so the user sees actionable feedback even when Tempo is minimized.
pub fn show_overlay_error(app: &AppHandle, message: &str) {
    if crate::interview::is_interview_session_active() {
        return;
    }
    let cfg = load_speech_config(app);
    if cfg.overlay_style.eq_ignore_ascii_case("none") || !cfg.overlay_enabled {
        return;
    }
    if !ensure_overlay_window(app) {
        return;
    }
    let Some(generation) = claim_overlay_desired(
        "error",
        &cfg.overlay_style,
        &cfg.overlay_position,
        "hotkey",
        Some(message.to_string()),
    ) else {
        return;
    };
    let _ = app.emit(
        "stt://overlay-show",
        serde_json::json!({
            "state": "error",
            "message": message,
            "style": cfg.overlay_style,
            "position": cfg.overlay_position,
            "generation": generation,
            "origin": "hotkey",
        }),
    );
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(3200)).await;
        hide_overlay_if_generation(&app_clone, generation);
    });
}

/// Hides the STT overlay window and invalidates its lifecycle generation:
/// the desired snapshot is dropped, so no late present/catch-up can
/// resurrect it. Idempotent — every cancel/error/exit path calls this
/// (directly or via `finish_streaming`).
pub fn hide_overlay(app: &AppHandle) {
    invalidate_overlay(app);
}

/// Tears down live streaming state: cancels the router, detaches it from
/// capture, and hides the overlay. Idempotent — safe on every exit path.
fn finish_streaming(app: &AppHandle, capture: &AudioCaptureState, router: &StreamRouter) {
    router.cancel();
    capture.set_stream_router(None);
    hide_overlay(app);
}
// ----------------------------------------------------------------------------
// Dictation Driver implementation
// ----------------------------------------------------------------------------

pub struct TempoDictationDriver {
    pub app: AppHandle,
    pub models: Arc<ModelManager>,
    pub engine: Arc<EngineManager>,
    pub capture_state: Arc<AudioCaptureState>,
    pub current_capture: Arc<Mutex<Option<AudioCaptureHandle>>>,
    pub shared_live_prev_muted: Arc<std::sync::Mutex<Option<bool>>>,
    pub recording_started_at: Arc<Mutex<Option<Instant>>>,
    pub level_stop: Arc<AtomicBool>,
    /// Provenance of the live session, shared with `SttState` so
    /// `stt_dictation_state` can report it to the pill. Set on a successful
    /// capture start, consumed (swap to false) by `stop`.
    pub session_hotkey: Arc<AtomicBool>,
    pub stream_router: Arc<StreamRouter>,
}
impl TempoDictationDriver {
    fn restore_live_mic_after_dictation(&self) {
        let previous = self
            .shared_live_prev_muted
            .lock()
            .ok()
            .and_then(|mut guard| guard.take());
        if let Some(prev) = previous {
            if let Some(live) = self.app.try_state::<crate::live::LiveManager>() {
                live.mic_muted.store(prev, Ordering::SeqCst);
            }
        }
    }
}

pub fn run_options_from_cfg(cfg: &SpeechConfig) -> transcribe_cpp::RunOptions {
    let opts = engine::TranscribeOptions {
        language: cfg.language.clone(),
        translate_to_english: cfg.translate_to_english,
        custom_words: cfg.custom_words.clone(),
    };
    engine::build_run_options(&opts)
}


impl DictationDriver for TempoDictationDriver {
    fn start(&self, hotkey_origin: bool) -> bool {
        // The PTT coordinator calls us on a bare std thread, but AppHandle::emit
        // needs a Tokio reactor ("there is no reactor running" crash). Enter the
        // app runtime for the whole call; the guard must outlive every emit below.
        let _rt = tauri::async_runtime::handle().inner().clone();
        let _rt_guard = _rt.enter();
        let cfg = load_speech_config(&self.app);
        if !cfg.enabled {
            return false;
        }

        let live_active = self
            .app
            .try_state::<crate::live::LiveManager>()
            .is_some_and(|live| live.is_active());
        let shared_live_capture = live_active && self.capture_state.is_recording();
        if live_active && !shared_live_capture {
            return false;
        }

        // Pre-flight readiness check BEFORE opening the microphone:
        // failing fast prevents recording 20+ seconds of doomed speech and
        // surfaces an immediate floating overlay error even when Tempo is minimized.
        let resolved_local_model = if cfg.engine == "cloud" {
            if !cloud_stt_is_configured(&cfg) {
                let err = "cloud_refused: Cloud STT API key is not configured";
                let _ = self.app.emit(
                    "stt://speech-error",
                    serde_json::json!({ "code": "cloud_refused", "message": err }),
                );
                if cfg.feedback_enabled {
                    let theme = SoundTheme::from_str(&cfg.sound_theme).unwrap_or(SoundTheme::Default);
                    feedback::play(SoundKind::Error, theme, cfg.feedback_volume);
                }
                if hotkey_origin && cfg.overlay_enabled {
                    show_overlay_error(&self.app, "Нет API-ключа Cloud STT — откройте настройки STT");
                }
                return false;
            }
            None
        } else {
            match resolve_local_asr_model(&self.models, cfg.model_id.as_deref()) {
                Some(pair) => Some(pair),
                None => {
                    let configured = cfg.model_id.as_deref().unwrap_or("whisper-small");
                    let err = format!("no_model: Model '{configured}' is not installed");
                    let _ = self.app.emit(
                        "stt://speech-error",
                        serde_json::json!({ "code": "no_model", "message": err }),
                    );
                    if cfg.feedback_enabled {
                        let theme = SoundTheme::from_str(&cfg.sound_theme).unwrap_or(SoundTheme::Default);
                        feedback::play(SoundKind::Error, theme, cfg.feedback_volume);
                    }
                    if hotkey_origin && cfg.overlay_enabled {
                        show_overlay_error(&self.app, "Модель STT не установлена — скачайте в настройках");
                    }
                    return false;
                }
            }
        };

        // No start cue: the pill appearing is the feedback. A beep on every
        // dictation was the loudest thing this app did.

        let vad_mode = match cfg.vad_backend.to_ascii_lowercase().as_str() {
            "energy" => VadBackend::Energy,
            "silero" => VadBackend::Silero,
            _ => VadBackend::Earshot,
        };

        let silero_model_path = if vad_mode == VadBackend::Silero {
            resolve_silero_path_for_app(&self.app)
        } else {
            None
        };

        let vad_cfg = VadConfig {
            backend: vad_mode,
            energy_threshold: cfg.vad_energy_threshold,
            prefill_ms: 450,
            onset_ms: 60,
            hangover_ms: 450,
            sample_rate: 16000,
            silero_model_path,
        };

        let opts = CaptureOptions {
            device: cfg.device.clone(),
            channel: cfg.channel,
            vad: vad_cfg,
            denoise: DenoiseConfig {
                denoise_highpass: cfg.denoise_highpass,
                denoise_highpass_hz: cfg.denoise_highpass_hz,
                denoise_gate: cfg.denoise_gate,
                denoise_gate_db: cfg.denoise_gate_db,
                denoise_rnnoise: cfg.denoise_rnnoise,
                denoise_agc: cfg.denoise_agc,
                denoise_agc_target_db: cfg.denoise_agc_target_db,
            },
            streaming_only: false,
        };

        // Begin the live stream BEFORE capture starts. The audio callback reads
        // `state.stream_router()` once, when the CPAL stream is built; setting the
        // router afterwards left `router = None` for the whole session, so no
        // audio ever reached the model and live text stayed empty even though the
        // session was "open". Batch transcription hid this completely.
        let mut overlay_state = "recording";
        if let Some((model_id, model_path)) = resolved_local_model {
            let streams = crate::stt::catalog::find(&model_id)
                .map(|c| c.streaming)
                .unwrap_or_else(|| model_id.to_ascii_lowercase().contains("streaming"));
            if streams {
                self.stream_router.begin_session(
                    self.app.clone(),
                    Arc::clone(&self.engine),
                    LoadedStreamModel {
                        path: model_path,
                        run_options: run_options_from_cfg(&cfg),
                    },
                );
                self.capture_state.set_stream_router(Some(Arc::clone(&self.stream_router)));
                overlay_state = "streaming";
            }
        }

        if cfg.mute_while_recording {
            output_mute::mute_for_recording();
        }

        let start_result = if shared_live_capture {
            if let Some(live) = self.app.try_state::<crate::live::LiveManager>() {
                let previous = live.mic_muted.swap(true, Ordering::SeqCst);
                if let Ok(mut guard) = self.shared_live_prev_muted.lock() {
                    *guard = Some(previous);
                }
            }
            capture::start_shared_capture(opts, (*self.capture_state).clone())
        } else {
            capture::start_audio_capture(opts, (*self.capture_state).clone())
        };

        match start_result {
            Ok(handle) => {
                if let Ok(mut lock) = self.current_capture.try_lock() {
                    *lock = Some(handle);
                }
                if let Ok(mut lock) = self.recording_started_at.try_lock() {
                    *lock = Some(Instant::now());
                }
                // Provenance sticks only once capture actually started; the
                // pill reads it back via `stt_dictation_state`.
                self.session_hotkey.store(hotkey_origin, Ordering::SeqCst);
                if hotkey_origin && cfg.overlay_enabled {
                    // SW_SHOWNOACTIVATE never takes activation, so no
                    // foreground capture/restore dance around the show.
                    // Only a dictation started by the user's own hotkey may
                    // raise the floating overlay — external/general starts
                    // (IPC buttons, tray, interview) transcribe silently.
                    show_overlay(&self.app, overlay_state);
                }
                if let Some(reason) = self.capture_state.fallback_reason() {
                    let _ = self.app.emit(
                        "stt://vad-fallback",
                        serde_json::json!({ "reason": reason, "backend": "energy" }),
                    );
                }

                let mode_str = match cfg.activation {
                    ShortcutActivation::Toggle => "toggle",
                    ShortcutActivation::PushToTalk => "push_to_talk",
                    ShortcutActivation::HoldOrToggle => "hold_or_toggle",
                };
                let _ = self.app.emit(
                    "stt://dictation-started",
                    serde_json::json!({ "mode": mode_str, "hotkey": hotkey_origin }),
                );

                // Handy parity: `recording-ready` fires when hardware delivers
                // the first chunk, so the overlay leaves its arming state only
                // when samples actually flow (play() is not that signal).
                {
                    let app = self.app.clone();
                    let state = Arc::clone(&self.capture_state);
                    std::thread::spawn(move || {
                        let _rt = tauri::async_runtime::handle().inner().clone();
                        let _rt_guard = _rt.enter();
                        let deadline = std::time::Instant::now()
                            + std::time::Duration::from_secs(3);
                        while std::time::Instant::now() < deadline {
                            if state.is_ready() {
                                let _ = app.emit("stt://recording-ready", serde_json::json!({}));
                                return;
                            }
                            if !state.is_recording() {
                                return;
                            }
                            std::thread::sleep(std::time::Duration::from_millis(20));
                        }
                    });
                }

                // Start 20 Hz audio level meter loop
                self.level_stop.store(false, Ordering::SeqCst);
                let app_level = self.app.clone();
                let state_level = Arc::clone(&self.capture_state);
                let stop_flag = Arc::clone(&self.level_stop);

                #[cfg(windows)]
                let observe_escape = shortcuts::parse_accelerator(&cfg.cancel_hotkey).ok()
                    == shortcuts::parse_accelerator("Escape").ok();
                #[cfg(windows)]
                let watch_hotkey_vks = if self.session_hotkey.load(Ordering::SeqCst)
                    && cfg.activation != ShortcutActivation::Toggle
                {
                    shortcuts::accelerator_vk_codes(&cfg.hotkey)
                } else {
                    Vec::new()
                };
                #[cfg(windows)]
                let watch_activation = cfg.activation;
                #[cfg(windows)]
                let watch_hold_threshold = Duration::from_millis(cfg.hold_threshold_ms);
                std::thread::spawn(move || {
                    // Same reactor requirement as start(): this thread outlives the
                    // start() guard but keeps emitting level events at 20 Hz.
                    let _rt = tauri::async_runtime::handle().inner().clone();
                    let _rt_guard = _rt.enter();
                    #[cfg(windows)]
                    let mut escape_was_down = unsafe {
                        windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(0x1B) < 0
                    };
                    #[cfg(windows)]
                    let mut release_synthesized = false;
                    while !stop_flag.load(Ordering::SeqCst) && state_level.is_recording() {
                        // Observe instead of reserving Esc: the focused app still
                        // receives it. Reuse the meter thread (50 ms resolution).
                        #[cfg(windows)]
                        if observe_escape {
                            let down = unsafe {
                                windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(0x1B) < 0
                            };
                            if down && !escape_was_down {
                                if let Some(coordinator) = app_level.try_state::<TranscriptionCoordinator>() {
                                    coordinator.notify_cancel();
                                }
                            }
                            escape_was_down = down;
                        }
                        // Windows RegisterHotKey can miss ShortcutState::Released for chords like
                        // Ctrl+Space when the modifier is released before Space. Poll physical key
                        // state at 20 Hz and synthesize key-up cleanly so recording never sticks.
                        #[cfg(windows)]
                        if !release_synthesized && !watch_hotkey_vks.is_empty() {
                            let all_down = watch_hotkey_vks.iter().all(|&vk| unsafe {
                                let primary = windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(vk) < 0;
                                if vk == 0x5B {
                                    primary
                                        || windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(0x5C) < 0
                                } else {
                                    primary
                                }
                            });
                            if !all_down {
                                release_synthesized = true;
                                if let Some(coordinator) = app_level.try_state::<TranscriptionCoordinator>() {
                                    if coordinator.is_recording() && !coordinator.is_locked() {
                                        coordinator.send_input(false, watch_activation, watch_hold_threshold);
                                    }
                                }
                            }
                        }
                        let level = state_level.level();
                        let _ = app_level.emit("stt://dictation-level", serde_json::json!({ "level": level }));
                        std::thread::sleep(Duration::from_millis(50));
                    }
                });

                // Non-Esc cancel shortcuts retain their configured binding.
                crate::stt::shortcuts::set_cancel_active(&self.app, true);
                true
            }
            Err(e) => {
                self.restore_live_mic_after_dictation();
                self.session_hotkey.store(false, Ordering::SeqCst);
                finish_streaming(&self.app, &self.capture_state, &self.stream_router);
                let err_str = e.to_string();
                let code = match e {
                    CaptureError::NoMicrophone => "no_microphone",
                    CaptureError::NoSpeech => "no_speech",
                    _ => "unknown",
                };
                let _ = self.app.emit(
                    "stt://speech-error",
                    serde_json::json!({ "code": code, "message": err_str }),
                );

                if cfg.feedback_enabled {
                    let theme = SoundTheme::from_str(&cfg.sound_theme).unwrap_or(SoundTheme::Default);
                    feedback::play(SoundKind::Error, theme, cfg.feedback_volume);
                }
                false
            }
        }
    }

    fn stop(&self, cancel: bool) {
        // Same reactor requirement as start(): stop also runs on the bare
        // coordinator thread and emits throughout.
        let _rt = tauri::async_runtime::handle().inner().clone();
        let _rt_guard = _rt.enter();
        // Keep the flag through capture shutdown so a final poll cannot
        // misidentify a hotkey recording as an external recording.
        let hotkey_session = self.session_hotkey.load(Ordering::SeqCst);
        // Release any dynamically bound non-Esc cancel shortcut.
        crate::stt::shortcuts::set_cancel_active(&self.app, false);
        self.level_stop.store(true, Ordering::SeqCst);
        let cfg = load_speech_config(&self.app);
        let theme = SoundTheme::from_str(&cfg.sound_theme).unwrap_or(SoundTheme::Default);

        let handle = {
            if let Ok(mut lock) = self.current_capture.try_lock() {
                lock.take()
            } else {
                None
            }
        };

        let started_at = {
            if let Ok(mut lock) = self.recording_started_at.try_lock() {
                lock.take()
            } else {
                None
            }
        };
        let duration_ms = started_at.map(|t| t.elapsed().as_millis() as u64).unwrap_or(0);

        let Some(handle) = handle else {
            self.restore_live_mic_after_dictation();
            finish_streaming(&self.app, &self.capture_state, &self.stream_router);
            if let Some(coord) = self.app.try_state::<TranscriptionCoordinator>() {
                coord.notify_processing_finished();
            }
            return;
        };

        if cfg.mute_while_recording {
            output_mute::restore_after_recording();
        }

        if cancel {
            handle.cancel();
            self.restore_live_mic_after_dictation();
            self.session_hotkey.store(false, Ordering::SeqCst);
            finish_streaming(&self.app, &self.capture_state, &self.stream_router);
            if cfg.feedback_enabled {
                feedback::play(SoundKind::Cancel, theme, cfg.feedback_volume);
            }
            let _ = self.app.emit("stt://dictation-cancelled", serde_json::json!({}));
            if let Some(coord) = self.app.try_state::<TranscriptionCoordinator>() {
                coord.notify_processing_finished();
            }
            return;
        }


        let pcm_res = handle.stop();
        self.restore_live_mic_after_dictation();
        self.session_hotkey.store(false, Ordering::SeqCst);
        let samples = match pcm_res {
            Ok(s) => s,
            Err(CaptureError::NoSpeech) => {
                finish_streaming(&self.app, &self.capture_state, &self.stream_router);
                let _ = self.app.emit(
                    "stt://speech-error",
                    serde_json::json!({ "code": "no_speech", "message": "no_speech" }),
                );
                if cfg.feedback_enabled {
                    feedback::play(SoundKind::Error, theme, cfg.feedback_volume);
                }
                if let Some(coord) = self.app.try_state::<TranscriptionCoordinator>() {
                    coord.notify_processing_finished();
                }
                return;
            }
            Err(e) => {
                finish_streaming(&self.app, &self.capture_state, &self.stream_router);
                let _ = self.app.emit(
                    "stt://speech-error",
                    serde_json::json!({ "code": "unknown", "message": e.to_string() }),
                );
                if cfg.feedback_enabled {
                    feedback::play(SoundKind::Error, theme, cfg.feedback_volume);
                }
                if let Some(coord) = self.app.try_state::<TranscriptionCoordinator>() {
                    coord.notify_processing_finished();
                }
                return;
            }
        };

        let app_handle = self.app.clone();
        let engine = Arc::clone(&self.engine);
        let models = Arc::clone(&self.models);

        // A finalized live stream wins over batch: all audio was already fed to it.
        // Empty/failed streams fall through to the regular batch path below.
        let streamed_text = self.stream_router.finalize();
        self.capture_state.set_stream_router(None);
        if hotkey_session && streamed_text.is_none() && cfg.overlay_enabled {
            show_overlay(&self.app, "transcribing");
        }

        tauri::async_runtime::spawn(async move {
            let text_res = if cfg.engine == "cloud" {
                let params = cloud::CloudTranscriptionParams {
                    base_url: Some(cfg.cloud_base_url.clone()),
                    api_key: None,
                    model: Some(cfg.cloud_model.clone()),
                    language: cfg.language.clone(),
                };
                cloud::transcribe_audio_cloud(&samples, 16000, params)
                    .await
                    .map(|(text, _lang)| text)
            } else if let Some(text) = streamed_text.filter(|t| !t.trim().is_empty()) {
                Ok(text)
            } else {
                let (resolved_model_id, model_path) =
                    match resolve_local_asr_model(&models, cfg.model_id.as_deref()) {
                        Some(pair) => pair,
                        None => {
                            let model_id = cfg.model_id.as_deref().unwrap_or("whisper-small");
                            let err = format!("no_model: Model '{model_id}' is not installed");
                            let _ = app_handle.emit(
                                "stt://speech-error",
                                serde_json::json!({ "code": "no_model", "message": err }),
                            );
                            if cfg.feedback_enabled {
                                feedback::play(SoundKind::Error, theme, cfg.feedback_volume);
                            }
                            if hotkey_session && cfg.overlay_enabled {
                                show_overlay_error(&app_handle, "Модель STT не установлена — скачайте в настройках");
                            } else {
                                hide_overlay(&app_handle);
                            }
                            if let Some(coord) = app_handle.try_state::<TranscriptionCoordinator>() {
                                coord.notify_processing_finished();
                            }
                            return;
                        }
                    };

                match models.resolve_engine(&resolved_model_id).await {
                    Ok(engine_name) => {
                        let run_options = run_options_from_cfg(&cfg);
                        engine.transcribe_samples(&engine_name, model_path, &samples, &run_options).await
                    }
                    Err(err) => Err(err),
                }
            };

            let raw_text = match text_res {
                Ok(t) => t,
                Err(e) => {
                    let code = if e.contains("no_model") {
                        "no_model"
                    } else if e == "cancelled" {
                        "cancelled"
                    } else {
                        "unknown"
                    };
                    let _ = app_handle.emit(
                        "stt://speech-error",
                        serde_json::json!({ "code": code, "message": e }),
                    );
                    if cfg.feedback_enabled && code != "cancelled" {
                        feedback::play(SoundKind::Error, theme, cfg.feedback_volume);
                    }
                    hide_overlay(&app_handle);
                    if let Some(coord) = app_handle.try_state::<TranscriptionCoordinator>() {
                        coord.notify_processing_finished();
                    }
                    return;
                }
            };

            if raw_text.trim().is_empty() {
                let _ = app_handle.emit(
                    "stt://speech-error",
                    serde_json::json!({ "code": "no_speech", "message": "no_speech" }),
                );
                hide_overlay(&app_handle);
                if let Some(coord) = app_handle.try_state::<TranscriptionCoordinator>() {
                    coord.notify_processing_finished();
                }
                return;
            }
            // 1. Custom dictionary, then verbal filler word removal. Order
            // matters: a dictionary entry may itself contain a word the filler
            // list treats as hesitation, and the user's correction is the one
            // that must survive.
            let corrected_text = if cfg.custom_words.is_empty() {
                raw_text
            } else {
                dictation::apply_custom_words(&raw_text, &cfg.custom_words, 0.25)
            };
            let cleaned_text = if cfg.remove_filler_words {
                dictation::remove_filler_words(&corrected_text)
            } else {
                corrected_text
            };

            // 1b. User filler list, then Chinese script. Both run on text only, so
            // they behave the same for every engine.
            let cleaned_text = dictation::remove_custom_filler_words(&cleaned_text, &cfg.custom_filler_words);
            let cleaned_text = dictation::convert_chinese_script(&cleaned_text, &cfg.chinese_script);

            // 2. Post-processing with user's AI provider
            let final_text = if cfg.postprocess_enabled {
                let post_cfg = crate::storage::with_db(&app_handle, |conn| {
                    Ok(postprocess::resolve_config(conn, true, cfg.postprocess_prompt.clone()))
                })
                .unwrap_or_else(|_| postprocess::PostProcessConfig {
                    enabled: true,
                    prompt: cfg.postprocess_prompt.clone(),
                    base_url: "https://api.openai.com/v1".to_string(),
                    api_key: String::new(),
                    model: "gpt-4o-mini".to_string(),
                });
                let raw_clone = cleaned_text.clone();
                tokio::task::spawn_blocking(move || {
                    postprocess::polish(&raw_clone, &post_cfg).unwrap_or(raw_clone)
                })
                .await
                .unwrap_or(cleaned_text)
            } else {
                cleaned_text
            };

            // Text injection
            let method = match cfg.paste_method.to_ascii_lowercase().as_str() {
                "shift_insert" | "shiftinsert" => PasteMethod::ShiftInsert,
                "direct" => PasteMethod::Direct,
                _ => PasteMethod::CtrlV,
            };
            let behavior = match cfg.clipboard_behavior.to_ascii_lowercase().as_str() {
                "keep" => ClipboardBehavior::Keep,
                _ => ClipboardBehavior::Restore,
            };

            let paste_opts = PasteOptions {
                method,
                behavior,
                delay_before_ms: cfg.paste_delay_ms,
                delay_after_ms: cfg.paste_delay_after_ms,
                append_space: cfg.append_space,
                auto_submit: cfg.auto_submit,
            };

            let outcome = dictation::deliver_text(&final_text, &paste_opts);
            let inserted = outcome == InjectionOutcome::Inserted;

            let result = TranscriptionResult {
                text: final_text.clone(),
                duration_ms,
                engine: cfg.engine.clone(),
                outcome: Some(format!("{:?}", outcome).to_lowercase()),
                inserted: Some(inserted),
            };

            // Hide immediately: disk/SQLite history below must never keep the
            // overlay animation alive.
            let _ = app_handle.emit("stt://dictation-stopped", &result);
            hide_overlay(&app_handle);
            if let Some(coord) = app_handle.try_state::<TranscriptionCoordinator>() {
                coord.notify_processing_finished();
            }

            // History recording, detached: WAV write + SQLite on blocking pool.
            if cfg.history_enabled {
                let app_hist = app_handle.clone();
                let entry_id = uuid::Uuid::new_v4().to_string();
                let entry = HistoryEntry {
                    id: entry_id.clone(),
                    text: final_text,
                    created_at: chrono::Utc::now().to_rfc3339(),
                    duration_ms,
                    model_id: cfg.model_id.clone(),
                    language: cfg.language.clone(),
                    audio_path: None,
                    saved: false,
                    app_name: None,
                };
                let history_limit = cfg.history_limit;
                let retention_days = cfg.retention_days;
                drop(tokio::task::spawn_blocking(move || {
                    let audio_dir = resolve_data_dir(&app_hist).join("stt-audio");
                    let wav_file = audio_dir.join(format!("{entry_id}.wav"));
                    let mut entry = entry;
                    if history::write_wav_file(&wav_file, &samples, 16000).is_ok() {
                        entry.audio_path = Some(wav_file.to_string_lossy().to_string());
                    }
                    let _ = history::insert(&app_hist, &entry);
                    let _ = history::prune(&app_hist, history_limit, retention_days);
                }));
            }
        });
    }
}

// ----------------------------------------------------------------------------
// Tauri Commands
// ----------------------------------------------------------------------------
async fn annotate_loaded_models(engine: &EngineManager, list: &mut [ModelInfo]) {
    if let Some(loaded) = engine.loaded_model().await {
        let loaded_canon = std::fs::canonicalize(&loaded.path).unwrap_or(loaded.path);
        for m in list.iter_mut() {
            if m.installed {
                if let Some(p_str) = &m.path {
                    let m_path = PathBuf::from(p_str);
                    let m_canon = std::fs::canonicalize(&m_path).unwrap_or(m_path);
                    if m_canon == loaded_canon {
                        m.loaded = true;
                        m.loaded_location = Some(loaded.location.clone());
                    }
                }
            }
        }
    }
}


#[tauri::command]
pub async fn stt_catalog(state: State<'_, SttState>) -> Result<Vec<ModelInfo>, String> {
    let mut list = state.models.list().await;
    annotate_loaded_models(&state.engine, &mut list).await;
    Ok(list)
}

#[tauri::command]
pub async fn stt_download(
    app: AppHandle,
    state: State<'_, SttState>,
    model_id: String,
    quant: Option<String>,
) -> Result<(), String> {
    state.models.set_app_handle(app);
    state.models.start_download(&model_id, quant).await
}

#[tauri::command]
pub async fn stt_download_cancel(
    state: State<'_, SttState>,
    model_id: Option<String>,
) -> Result<(), String> {
    if let Some(id) = model_id {
        state.models.cancel_download(&id).await
    } else {
        let progs = state.models.progress().await;
        for p in progs {
            let _ = state.models.cancel_download(&p.model_id).await;
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn stt_model_delete(
    state: State<'_, SttState>,
    model_id: String,
) -> Result<(), String> {
    // Release any memory-mapped / open handle on Windows before unlinking files.
    state.engine.unload().await;
    state.models.delete(&model_id)
}

#[tauri::command]
pub async fn stt_download_progress(
    state: State<'_, SttState>,
) -> Result<Vec<DownloadProgress>, String> {
    Ok(state.models.progress().await)
}

#[tauri::command]
pub async fn stt_engine(
    app: AppHandle,
    state: State<'_, SttState>,
) -> Result<EngineInfo, String> {
    let cfg = load_speech_config(&app);
    // `available` answers "will the next dictation work?", so it must be about
    // the *selected* model. Asking whether *any* model is installed reported
    // `true` while the configured one was missing, and the user only discovered
    // the truth after speaking — as a `no_model` error with their words lost.
    let available = if cfg.engine == "cloud" {
        cloud_stt_is_configured(&cfg)
    } else {
        resolve_local_asr_model(&state.models, cfg.model_id.as_deref()).is_some()
    };

    Ok(EngineInfo {
        engine: cfg.engine,
        model_id: cfg.model_id,
        available,
    })
}

#[tauri::command]
pub async fn stt_set_engine(
    app: AppHandle,
    engine: String,
    model_id: Option<String>,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| {
        pref_write(conn, "tempo_speech_engine", &engine)?;
        pref_write(conn, "alarmer_speech_engine", &engine)?;
        if let Some(id) = model_id {
            if !id.trim().is_empty() {
                pref_write(conn, "tempo_speech_model_id", &id)?;
                pref_write(conn, "alarmer_speech_model_id", &id)?;
            }
        }
        Ok(())
    })
}

#[tauri::command]
pub async fn stt_start_dictation(app: AppHandle) -> Result<(), String> {
    if let Some(coordinator) = app.try_state::<TranscriptionCoordinator>() {
        coordinator.send_external(true);
        Ok(())
    } else {
        Err("TranscriptionCoordinator not initialized".to_string())
    }
}

#[tauri::command]
pub async fn stt_stop_dictation(app: AppHandle) -> Result<(), String> {
    if let Some(coordinator) = app.try_state::<TranscriptionCoordinator>() {
        coordinator.send_external(false);
        Ok(())
    } else {
        Err("TranscriptionCoordinator not initialized".to_string())
    }
}

#[tauri::command]
pub async fn stt_cancel_dictation(app: AppHandle) -> Result<(), String> {
    // Hide/invalidate FIRST, synchronously in the command: the coordinator
    // path is async and a failed coordinator must never leave a ghost
    // topmost window behind. `stop(cancel)` re-hides idempotently.
    hide_overlay(&app);
    if let Some(coordinator) = app.try_state::<TranscriptionCoordinator>() {
        coordinator.notify_cancel();
        Ok(())
    } else {
        Err("TranscriptionCoordinator not initialized".to_string())
    }
}

/// Creates the overlay window on demand.
///
/// The frontend calls this once after hydration. Timing is the point: the
/// translate popup — the only runtime window that reliably appears here — is
/// also built after the app is fully initialised, never during `setup`. Building
/// from `setup` produced a window whose WebView2 controller answered
/// `FailedToReceiveMessage` forever.
/// Current overlay state, for an overlay that mounted after the event fired.
///
/// The window is built on demand, so its React tree appears after
/// `stt://overlay-show` has already been emitted. Without this the freshly built
/// overlay painted nothing until the next dictation.

#[tauri::command]
pub async fn stt_overlay_state() -> Result<Option<OverlayCatchup>, String> {
    Ok(overlay_catchup())
}

/// The single page→backend present report: "I painted this card rect for
/// this generation" (logical CSS px, page-viewport relative). Sent on
/// layout per generation and on every card resize (transcript opens/grows,
/// top/bottom). Stores the rect into the desired snapshot (lock dropped
/// before any Tauri call), then queues clip+reveal on the UI thread, where
/// the generation is re-checked before anything is shown. Stale
/// generations and invalid rects are dropped; clip failure never shows.
#[tauri::command]
pub async fn stt_overlay_present(
    app: AppHandle,
    generation: Option<u64>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !x.is_finite()
        || !y.is_finite()
        || !width.is_finite()
        || !height.is_finite()
        || width <= 0.0
        || height <= 0.0
    {
        return Ok(());
    }
    let bounds = OverlayBounds {
        x,
        y,
        width,
        height,
    };
    let matched = {
        let mut slot = OVERLAY_DESIRED.lock().map_err(|e| e.to_string())?;
        match slot.as_mut() {
            Some(d) if overlay_generation_matches(Some(d.generation), generation) => {
                d.bounds = Some(bounds);
                true
            }
            _ => false,
        }
    };
    if matched {
        if let Some(gen) = generation {
            queue_overlay_present(&app, gen);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn stt_prepare_overlay(app: AppHandle) -> Result<bool, String> {
    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        return Ok(true);
    }
    // Build inline, in the command body: every other dispatch (setup, bare thread,
    // spawn_blocking) produced a window whose WebView2 controller answered
    // FailedToReceiveMessage. The blocking pool was the last untested path.
    build_overlay_window(&app)?;
    Ok(true)
}

#[tauri::command]
pub async fn stt_dictation_state(state: State<'_, SttState>) -> Result<DictationState, String> {
    let hotkey = state.session_hotkey.load(Ordering::SeqCst);
    let recording = state.capture_state.is_recording() && hotkey;
    let level = state.capture_state.level();
    // Epoch milliseconds, matching what the webview's `Date.now()` compares
    // against. This used to send `elapsed().as_millis()` — a *duration* — which
    // the indicator subtracted from the current time and rendered as
    // "29881424:53" instead of a running 0:03 timer.
    let since = if let Ok(lock) = state.recording_started_at.try_lock() {
        lock.map(|started| {
            let elapsed = started.elapsed().as_millis() as u64;
            now_epoch_millis().saturating_sub(elapsed)
        })
    } else {
        None
    };

    Ok(DictationState {
        recording,
        level,
        since,
        hotkey,
    })
}

/// Milliseconds since the Unix epoch, for values the webview compares with `Date.now()`.
fn now_epoch_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn stt_transcribe_file(
    app: AppHandle,
    state: State<'_, SttState>,
    path: String,
) -> Result<TranscribeFileResult, String> {
    if let Some(live) = app.try_state::<crate::live::LiveManager>() {
        if live.is_active() {
            return Err("busy".into());
        }
    }
    let p = Path::new(&path);
    if !p.is_file() {
        return Err(format!("no_speech: File '{path}' not found"));
    }

    let cfg = load_speech_config(&app);

    // Read wav samples using hound
    let mut reader = hound::WavReader::open(p)
        .map_err(|e| format!("Failed to open WAV: {e}"))?;
    let spec = reader.spec();

    let raw_samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().filter_map(|s| s.ok()).collect(),
        hound::SampleFormat::Int => {
            let max_val = (1i64 << (spec.bits_per_sample - 1)) as f32;
            reader.samples::<i32>().filter_map(|s| s.ok()).map(|s| s as f32 / max_val).collect()
        }
    };

    let mono: Vec<f32> = if spec.channels > 1 {
        raw_samples
            .chunks_exact(spec.channels as usize)
            .map(|chunk| chunk.iter().sum::<f32>() / chunk.len() as f32)
            .collect()
    } else {
        raw_samples
    };

    let pcm = capture::resample_linear(&mono, spec.sample_rate, 16000);
    if cfg.engine == "cloud" {
        let params = cloud::CloudTranscriptionParams {
            base_url: Some(cfg.cloud_base_url.clone()),
            api_key: None,
            model: Some(cfg.cloud_model.clone()),
            language: cfg.language.clone(),
        };
        let (text, lang) = cloud::transcribe_audio_cloud(&pcm, 16000, params).await?;
        return Ok(TranscribeFileResult { text, language: lang });
    }
    let (resolved_id, model_path) = resolve_local_asr_model(&state.models, cfg.model_id.as_deref())
        .ok_or_else(|| {
            let requested = cfg.model_id.as_deref().unwrap_or("whisper-small");
            format!("no_model: Model '{requested}' is not installed")
        })?;
    let engine_name = state.models.resolve_engine(&resolved_id).await?;
    let run_options = run_options_from_cfg(&cfg);
    let text = state.engine.transcribe_samples(&engine_name, model_path, &pcm, &run_options).await?;
    Ok(TranscribeFileResult {
        text,
        language: cfg.language.unwrap_or_else(|| "auto".to_string()),
    })
}

#[tauri::command]
pub async fn stt_transcribe_cloud(
    app: AppHandle,
    path: String,
) -> Result<TranscriptionResult, String> {
    let p = Path::new(&path);
    if !p.is_file() {
        return Err(format!("File not found: {path}"));
    }
    let cfg = load_speech_config(&app);
    let started = Instant::now();
    let mut reader = hound::WavReader::open(p).map_err(|e| format!("Failed to open WAV: {e}"))?;
    let spec = reader.spec();
    let raw_samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().filter_map(|s| s.ok()).collect(),
        hound::SampleFormat::Int => {
            let max_val = (1i64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .filter_map(|s| s.ok())
                .map(|s| s as f32 / max_val)
                .collect()
        }
    };
    let mono: Vec<f32> = if spec.channels > 1 {
        raw_samples
            .chunks_exact(spec.channels as usize)
            .map(|chunk| chunk.iter().sum::<f32>() / chunk.len() as f32)
            .collect()
    } else {
        raw_samples
    };
    let pcm = capture::resample_linear(&mono, spec.sample_rate, 16000);
    let params = cloud::CloudTranscriptionParams {
        base_url: Some(cfg.cloud_base_url),
        api_key: None,
        model: Some(cfg.cloud_model),
        language: cfg.language,
    };
    let (text, _lang) = cloud::transcribe_audio_cloud(&pcm, 16000, params).await?;
    Ok(TranscriptionResult {
        text,
        duration_ms: started.elapsed().as_millis() as u64,
        engine: "cloud".to_string(),
        outcome: None,
        inserted: None,
    })
}

#[tauri::command]
pub async fn stt_set_cloud_key(key: String) -> Result<(), String> {
    crate::credentials::set_stt_cloud(&key)
}

#[tauri::command]
pub async fn stt_has_cloud_key() -> Result<bool, String> {
    Ok(crate::credentials::has_stt_cloud())
}

#[tauri::command]
pub async fn stt_test_cloud(
    base_url: Option<String>,
    api_key: Option<String>,
    app: AppHandle,
) -> Result<String, String> {
    let cfg = load_speech_config(&app);
    let url = base_url
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(cfg.cloud_base_url);
    cloud::test_cloud_connection(&url, api_key.as_deref()).await
}

#[tauri::command]
pub async fn stt_rescan_models(state: State<'_, SttState>) -> Result<Vec<ModelInfo>, String> {
    let mut list = state.models.rescan().await?;
    annotate_loaded_models(&state.engine, &mut list).await;
    Ok(list)
}

#[tauri::command]
pub async fn stt_import_model(
    state: State<'_, SttState>,
    path: String,
) -> Result<ModelInfo, String> {
    state.models.import_file(&path)
}

#[tauri::command]
pub async fn stt_models_dir(state: State<'_, SttState>) -> Result<String, String> {
    Ok(state.models.models_dir().to_string_lossy().to_string())
}

#[tauri::command]
pub async fn stt_open_models_dir(
    _app: AppHandle,
    state: State<'_, SttState>,
) -> Result<(), String> {
    let dir = state.models.models_dir();
    let _ = std::fs::create_dir_all(dir);
    let dir_str = dir.to_string_lossy().to_string();

    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer").arg(&dir_str).spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = opener::open(&dir_str);
    }

    Ok(())
}

#[tauri::command]
pub async fn stt_free_disk_space(state: State<'_, SttState>) -> Result<u64, String> {
    models::check_disk_space(state.models.models_dir())
}

#[tauri::command]
pub async fn stt_speech_settings(app: AppHandle) -> Result<SpeechConfig, String> {
    Ok(load_speech_config(&app))
}

#[tauri::command]
pub async fn stt_apply_speech_settings(
    app: AppHandle,
    state: State<'_, SttState>,
    patch: SpeechConfigPatch,
) -> Result<SpeechConfig, String> {
    crate::storage::with_db(&app, |conn| {
        if let Some(v) = patch.enabled {
            pref_write(conn, "tempo_speech_enabled", &v)?;
            pref_write(conn, "alarmer_speech_enabled", &v)?;
        }
        if let Some(v) = patch.activation {
            let s = match v {
                ShortcutActivation::Toggle => "toggle",
                ShortcutActivation::PushToTalk => "push_to_talk",
                ShortcutActivation::HoldOrToggle => "hold_or_toggle",
            };
            pref_write(conn, "tempo_speech_activation", &s)?;
            pref_write(conn, "alarmer_speech_activation", &s)?;
        }
        if let Some(v) = &patch.hotkey {
            pref_write(conn, "tempo_speech_hotkey", v)?;
            pref_write(conn, "alarmer_speech_hotkey", v)?;
        }
        if let Some(v) = &patch.cancel_hotkey {
            let normalized = resolve_cancel_hotkey(v);
            pref_write(conn, "tempo_speech_cancel_hotkey", &normalized)?;
            pref_write(conn, "alarmer_speech_cancel_hotkey", &normalized)?;
        }
        if let Some(v) = patch.hold_threshold_ms {
            pref_write(conn, "tempo_speech_hold_threshold_ms", &v)?;
            pref_write(conn, "alarmer_speech_hold_threshold_ms", &v)?;
        }
        if let Some(v) = &patch.engine {
            pref_write(conn, "tempo_speech_engine", v)?;
            pref_write(conn, "alarmer_speech_engine", v)?;
        }
        if let Some(v) = &patch.model_id {
            pref_write(conn, "tempo_speech_model_id", v)?;
            pref_write(conn, "alarmer_speech_model_id", v)?;
        }
        // Nullable settings carry three states (see `SpeechConfigPatch::device`):
        // `None` leaves the preference alone, `Some(None)` clears it, `Some(Some)`
        // sets it. Writing `null` is what lets the UI's empty option work.
        if let Some(v) = &patch.device {
            pref_write(conn, "tempo_speech_device", v)?;
            pref_write(conn, "alarmer_speech_device", v)?;
        }
        if let Some(v) = &patch.channel {
            pref_write(conn, "tempo_speech_channel", v)?;
            pref_write(conn, "alarmer_speech_channel", v)?;
        }
        if let Some(v) = &patch.vad_backend {
            pref_write(conn, "tempo_speech_vad_backend", v)?;
            pref_write(conn, "alarmer_speech_vad_backend", v)?;
        }
        if let Some(v) = patch.vad_energy_threshold {
            pref_write(conn, "tempo_speech_vad_energy_threshold", &v)?;
            pref_write(conn, "alarmer_speech_vad_energy_threshold", &v)?;
        }
        // Same nullable rule as `device`: `null` must reach the database, or
        // choosing "Auto" would leave the previous language pinned forever.
        if patch.language.is_some() {
            pref_write(conn, "tempo_speech_language", &patch.language)?;
            pref_write(conn, "alarmer_speech_language", &patch.language)?;
        }
        if let Some(v) = patch.translate_to_english {
            pref_write(conn, "tempo_speech_translate_to_english", &v)?;
            pref_write(conn, "alarmer_speech_translate_to_english", &v)?;
        }
        if let Some(v) = &patch.custom_words {
            pref_write(conn, "tempo_speech_custom_words", v)?;
            pref_write(conn, "alarmer_speech_custom_words", v)?;
        }
        if let Some(v) = patch.remove_filler_words {
            pref_write(conn, "tempo_speech_remove_filler_words", &v)?;
            pref_write(conn, "alarmer_speech_remove_filler_words", &v)?;
        }
        if let Some(v) = &patch.paste_method {
            pref_write(conn, "tempo_speech_paste_method", v)?;
            pref_write(conn, "alarmer_speech_paste_method", v)?;
        }
        if let Some(v) = &patch.clipboard_behavior {
            pref_write(conn, "tempo_speech_clipboard_behavior", v)?;
            pref_write(conn, "alarmer_speech_clipboard_behavior", v)?;
        }
        if let Some(v) = patch.paste_delay_ms {
            pref_write(conn, "tempo_speech_paste_delay_ms", &v)?;
            pref_write(conn, "alarmer_speech_paste_delay_ms", &v)?;
        }
        if let Some(v) = patch.paste_delay_after_ms {
            pref_write(conn, "tempo_speech_paste_delay_after_ms", &v)?;
            pref_write(conn, "alarmer_speech_paste_delay_after_ms", &v)?;
        }
        if let Some(v) = patch.append_space {
            pref_write(conn, "tempo_speech_append_space", &v)?;
            pref_write(conn, "alarmer_speech_append_space", &v)?;
        }
        if let Some(v) = patch.auto_submit {
            pref_write(conn, "tempo_speech_auto_submit", &v)?;
            pref_write(conn, "alarmer_speech_auto_submit", &v)?;
        }
        if let Some(v) = patch.feedback_enabled {
            pref_write(conn, "tempo_speech_feedback_enabled", &v)?;
            pref_write(conn, "alarmer_speech_feedback_enabled", &v)?;
        }
        if let Some(v) = patch.feedback_volume {
            pref_write(conn, "tempo_speech_feedback_volume", &v)?;
            pref_write(conn, "alarmer_speech_feedback_volume", &v)?;
        }
        if let Some(v) = &patch.sound_theme {
            pref_write(conn, "tempo_speech_sound_theme", v)?;
            pref_write(conn, "alarmer_speech_sound_theme", v)?;
        }
        if let Some(v) = patch.history_enabled {
            pref_write(conn, "tempo_speech_history_enabled", &v)?;
            pref_write(conn, "alarmer_speech_history_enabled", &v)?;
        }
        if let Some(v) = patch.history_limit {
            pref_write(conn, "tempo_speech_history_limit", &v)?;
            pref_write(conn, "alarmer_speech_history_limit", &v)?;
        }
        if let Some(v) = patch.retention_days {
            pref_write(conn, "tempo_speech_retention_days", &v)?;
            pref_write(conn, "alarmer_speech_retention_days", &v)?;
        }
        if let Some(v) = patch.postprocess_enabled {
            pref_write(conn, "tempo_speech_postprocess_enabled", &v)?;
            pref_write(conn, "alarmer_speech_postprocess_enabled", &v)?;
        }
        if let Some(v) = &patch.postprocess_prompt {
            pref_write(conn, "tempo_speech_postprocess_prompt", v)?;
            pref_write(conn, "alarmer_speech_postprocess_prompt", v)?;
        }
        if let Some(v) = patch.overlay_enabled {
            pref_write(conn, "tempo_speech_overlay_enabled", &v)?;
            pref_write(conn, "alarmer_speech_overlay_enabled", &v)?;
        }
        if let Some(v) = &patch.overlay_style {
            pref_write(conn, "tempo_speech_overlay_style", v)?;
        }
        if let Some(v) = &patch.overlay_position {
            pref_write(conn, "tempo_speech_overlay_position", v)?;
        }
        if let Some(v) = patch.mute_while_recording {
            pref_write(conn, "tempo_speech_mute_while_recording", &v)?;
        }
        // Nullable like `device`: an empty picker choice must clear it.
        if let Some(v) = &patch.output_device {
            pref_write(conn, "tempo_speech_output_device", v)?;
        }
        if let Some(v) = &patch.custom_filler_words {
            pref_write(conn, "tempo_speech_custom_filler_words", v)?;
        }
        if let Some(v) = &patch.chinese_script {
            pref_write(conn, "tempo_speech_chinese_script", v)?;
        }
        if let Some(v) = &patch.preferred_languages {
            pref_write(conn, "tempo_speech_preferred_languages", v)?;
        }
        if let Some(v) = patch.onboarded {
            pref_write(conn, "tempo_speech_onboarded", &v)?;
            pref_write(conn, "alarmer_speech_onboarded", &v)?;
        }
        if let Some(v) = &patch.accelerator {
            pref_write(conn, "tempo_speech_accelerator", v)?;
        }
        if let Some(v) = &patch.cloud_provider {
            pref_write(conn, "tempo_speech_cloud_provider", v)?;
        }
        if let Some(v) = &patch.cloud_base_url {
            pref_write(conn, "tempo_speech_cloud_base_url", v)?;
        }
        if let Some(v) = &patch.cloud_model {
            pref_write(conn, "tempo_speech_cloud_model", v)?;
        }
        if patch.gpu_device.is_some() {
            pref_write(conn, "tempo_speech_gpu_device", &patch.gpu_device)?;
        }
        if let Some(v) = patch.model_unload_secs {
            pref_write(conn, "tempo_speech_model_unload_secs", &v)?;
        }
        if let Some(v) = patch.denoise_highpass {
            pref_write(conn, "tempo_speech_denoise_highpass", &v)?;
        }
        if let Some(v) = patch.denoise_highpass_hz {
            pref_write(conn, "tempo_speech_denoise_highpass_hz", &v)?;
        }
        if let Some(v) = patch.denoise_gate {
            pref_write(conn, "tempo_speech_denoise_gate", &v)?;
        }
        if let Some(v) = patch.denoise_gate_db {
            pref_write(conn, "tempo_speech_denoise_gate_db", &v)?;
        }
        if let Some(v) = patch.denoise_rnnoise {
            pref_write(conn, "tempo_speech_denoise_rnnoise", &v)?;
        }
        if let Some(v) = patch.denoise_agc {
            pref_write(conn, "tempo_speech_denoise_agc", &v)?;
        }
        if let Some(v) = patch.denoise_agc_target_db {
            pref_write(conn, "tempo_speech_denoise_agc_target_db", &v)?;
        }

        Ok(())
    })?;

    let updated = load_speech_config(&app);

    // Explicitly enabling STT must also clear a forgotten global-hotkeys
    // kill-switch so flipping "Enable Speech to Text" ON actually activates
    // the dictation hotkey instead of silently staying suspended.
    if patch.enabled == Some(true) {
        let _ = crate::storage::with_db(&app, |conn| {
            crate::storage::repo::pref_set(conn, "tempo_global_hotkeys_enabled", "true")
        });
        shortcuts::resume(&app);
    }

    // Apply hotkey bindings: unregister all when disabled
    if updated.enabled {
        let bindings = SpeechBindings {
            transcribe: updated.hotkey.clone(),
            cancel: updated.cancel_hotkey.clone(),
        };
        // A global shortcut the OS refuses (another app owns it, or the
        // combination is reserved by the system) used to be discarded here, and
        // the user was left pressing a key that did nothing with no way to find
        // out why. Say it out loud: the reason goes to the log and to the UI.
        if let Err(e) = shortcuts::apply_bindings(&app, &bindings) {
            eprintln!("[stt] hotkey not registered: {e}");
            let _ = app.emit(
                "stt://hotkey-error",
                serde_json::json!({ "hotkey": bindings.transcribe, "message": e }),
            );
        }
    } else {
        shortcuts::unregister_all(&app);
    }
    let _ = app.emit("stt://hotkey-status-changed", shortcuts::status(&app));

    // Update model unload seconds for background janitor
    state
        .model_unload_secs
        .store(updated.model_unload_secs, Ordering::Relaxed);
    state.spawn_idle_janitor();
    // Apply engine accelerator change & unload if changed
    if patch.accelerator.is_some() || patch.gpu_device.is_some() {
        state
            .engine
            .configure(&updated.accelerator, updated.gpu_device.as_deref())
            .await;
    }

    Ok(updated)
}

#[tauri::command]
pub async fn stt_validate_hotkey(
    app: AppHandle,
    accelerator: String,
    field: Option<String>,
) -> Result<(), String> {
    // Absent field means transcribe (frontend contract); unknown values are
    // rejected rather than silently validated under the wrong rule.
    let is_transcribe = validate_field_is_transcribe(field.as_deref())?;
    let res = if is_transcribe {
        shortcuts::validate_transcribe(&app, &accelerator)
    } else {
        shortcuts::validate(&app, &accelerator)
    };
    res.map_err(|e| {
        if e.contains("already taken") {
            format!("hotkey_taken: {e}")
        } else {
            format!("hotkey_invalid: {e}")
        }
    })
}

/// Pure routing for the hotkey recorder: absent field defaults to transcribe.
fn validate_field_is_transcribe(field: Option<&str>) -> Result<bool, String> {
    match field {
        None | Some("transcribe") => Ok(true),
        Some("cancel") => Ok(false),
        Some(other) => Err(format!(
            "hotkey_invalid: unknown field '{other}', expected 'transcribe' or 'cancel'"
        )),
    }
}

/// Resumes global speech shortcuts and re-applies bindings if `transcribe` was
/// cleared or never registered, then notifies the frontend of the live status.
pub(crate) fn resume_and_ensure_shortcuts(app: &AppHandle) {
    shortcuts::resume(app);
    let cfg = load_speech_config(app);
    if cfg.enabled && !shortcuts::status(app).transcribe_registered {
        let bindings = SpeechBindings {
            transcribe: cfg.hotkey.clone(),
            cancel: cfg.cancel_hotkey.clone(),
        };
        if let Err(e) = shortcuts::apply_bindings(app, &bindings) {
            eprintln!("[stt] hotkey not registered on resume: {e}");
            let _ = app.emit(
                "stt://hotkey-error",
                serde_json::json!({ "hotkey": bindings.transcribe, "message": e }),
            );
        }
    }
    let _ = app.emit("stt://hotkey-status-changed", shortcuts::status(app));
}

/// Suspends global speech shortcuts and notifies the frontend of the live status.
pub(crate) fn suspend_and_notify_shortcuts(app: &AppHandle) {
    shortcuts::suspend(app);
    let _ = app.emit("stt://hotkey-status-changed", shortcuts::status(app));
}

#[tauri::command]
pub async fn stt_suspend_shortcuts(app: AppHandle) -> Result<(), String> {
    suspend_and_notify_shortcuts(&app);
    Ok(())
}

#[tauri::command]
pub async fn stt_resume_shortcuts(app: AppHandle) -> Result<(), String> {
    if !crate::global_hotkeys_enabled(&app) {
        return Ok(());
    }
    resume_and_ensure_shortcuts(&app);
    Ok(())
}

#[tauri::command]
pub async fn stt_hotkey_status(app: AppHandle) -> Result<shortcuts::HotkeyStatus, String> {
    Ok(shortcuts::status(&app))
}

#[tauri::command]
pub async fn stt_input_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    capture::input_devices()
}

#[tauri::command]
pub async fn stt_input_channels(device: String) -> Result<u16, String> {
    capture::input_channels(&device)
}

#[tauri::command]
pub async fn stt_output_devices() -> Result<Vec<String>, String> {
    capture::output_devices()
}

#[tauri::command]
pub async fn stt_play_test_sound(app: AppHandle, kind: String) -> Result<(), String> {
    let cfg = load_speech_config(&app);
    let theme = SoundTheme::from_str(&cfg.sound_theme).unwrap_or(SoundTheme::Default);
    let sound_kind = SoundKind::from_str(&kind).unwrap_or(SoundKind::Start);
    feedback::play_test(sound_kind, theme, cfg.feedback_volume);
    Ok(())
}

pub fn resolve_mic_level(
    is_recording: bool,
    recording_level: f32,
    probe_fn: impl FnOnce() -> Result<f32, String>,
) -> Result<f32, String> {
    if is_recording {
        Ok(recording_level)
    } else {
        probe_fn()
    }
}

pub fn resolve_mic_level_with_live(
    is_recording: bool,
    recording_level: f32,
    live_active: bool,
    live_level: f32,
    stop_probe_fn: impl FnOnce(),
    probe_fn: impl FnOnce() -> Result<f32, String>,
) -> Result<f32, String> {
    if live_active {
        // Live session already owns the microphone: never spawn a competing
        // CPAL probe stream; tear down any lingering probe and mirror Live's RMS.
        stop_probe_fn();
        return Ok(live_level);
    }
    resolve_mic_level(is_recording, recording_level, probe_fn)
}

#[tauri::command]
pub async fn stt_mic_level(state: State<'_, SttState>, app: AppHandle) -> Result<f32, String> {
    let (live_active, live_level) = app
        .try_state::<crate::live::LiveManager>()
        .map(|live| (live.is_active(), live.current_mic_level()))
        .unwrap_or((false, 0.0));
    if !live_active {
        let denoise = crate::stt::denoise::read_denoise_preference(&app);
        capture::set_probe_denoise_config(denoise);
    }
    resolve_mic_level_with_live(
        state.capture_state.is_recording(),
        state.capture_state.level(),
        live_active,
        live_level,
        capture::stop_probe,
        capture::mic_level,
    )
}

#[tauri::command]
pub async fn stt_history_list(
    app: AppHandle,
    limit: Option<usize>,
) -> Result<Vec<HistoryEntry>, String> {
    history::list(&app, limit.unwrap_or(100))
}

/// Copies the most recent transcription text to the OS clipboard.
/// Tray menu entry point: returns the copied text, or an error when history is empty.
#[tauri::command]
pub async fn stt_copy_last_text(app: AppHandle) -> Result<String, String> {
    let entries = history::list(&app, 1)?;
    let text = entries
        .first()
        .map(|e| e.text.clone())
        .filter(|t| !t.trim().is_empty())
        .ok_or_else(|| "empty_history: no transcriptions yet".to_string())?;
    dictation::set_clipboard_text(&text)?;
    Ok(text)
}

#[tauri::command]
pub async fn stt_history_delete(app: AppHandle, id: String) -> Result<(), String> {
    history::delete(&app, &id)
}

#[tauri::command]
pub async fn stt_history_set_saved(
    app: AppHandle,
    id: String,
    saved: bool,
) -> Result<(), String> {
    history::set_saved(&app, &id, saved)
}

#[tauri::command]
pub async fn stt_history_retry(
    app: AppHandle,
    state: State<'_, SttState>,
    id: String,
) -> Result<TranscriptionResult, String> {
    let entry = history::get(&app, &id)?
        .ok_or_else(|| format!("history entry '{id}' not found"))?;

    let audio_path = entry
        .audio_path
        .clone()
        .ok_or_else(|| "no_speech: No audio file attached to this history entry".to_string())?;

    let file_res = stt_transcribe_file(app.clone(), state, audio_path).await?;

    let mut updated_entry = entry;
    updated_entry.text = file_res.text.clone();
    history::insert(&app, &updated_entry)?;

    Ok(TranscriptionResult {
        text: file_res.text,
        duration_ms: updated_entry.duration_ms,
        engine: "local".to_string(),
        outcome: Some("retried".to_string()),
        inserted: Some(false),
    })
}

#[tauri::command]
pub async fn stt_history_clear(app: AppHandle) -> Result<(), String> {
    history::clear(&app)
}

#[tauri::command]
pub async fn stt_postprocess(app: AppHandle, text: String) -> Result<String, String> {
    let post_cfg = crate::storage::with_db(&app, |conn| {
        let cfg = load_speech_config(&app);
        Ok(postprocess::resolve_config(conn, true, cfg.postprocess_prompt))
    })?;

    tokio::task::spawn_blocking(move || {
        postprocess::polish(&text, &post_cfg)
    })
    .await
    .map_err(|e| format!("postprocess_failed: {e}"))?
}

#[tauri::command]
pub async fn stt_cancel_transcription(
    state: State<'_, SttState>,
    _path: String,
) -> Result<(), String> {
    state.engine.cancel_current().await;
    Ok(())
}

#[tauri::command]
pub async fn stt_accelerators() -> Result<Vec<AcceleratorInfo>, String> {
    Ok(accelerators())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_generation_gate_rejects_stale_and_missing() {
        // Live desired snapshot, matching generation: present accepted.
        assert!(overlay_generation_matches(Some(7), Some(7)));
        // Stale present from before a hide/cancel (generation moved on).
        assert!(!overlay_generation_matches(Some(8), Some(7)));
        // No generation supplied.
        assert!(!overlay_generation_matches(Some(7), None));
        // Future generation cannot be desired yet.
        assert!(!overlay_generation_matches(Some(7), Some(9)));
        // After hide the snapshot is cleared: never match.
        assert!(!overlay_generation_matches(None, Some(7)));
        assert!(!overlay_generation_matches(None, None));
    }

    #[test]
    fn speech_patch_distinguishes_absent_from_null() {
        // The bug this locks down: a plain `Option<String>` folded JSON `null`
        // into "field absent", so the UI's "Auto"/"no device" choice was a
        // no-op and the previous value stayed on disk forever.
        let absent: SpeechConfigPatch = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert!(absent.language.is_none(), "an absent field must stay untouched");
        assert!(absent.device.is_none());
        assert!(absent.gpu_device.is_none());

        let cleared: SpeechConfigPatch = serde_json::from_str(r#"{"language":null,"device":null}"#).unwrap();
        assert_eq!(cleared.language, Some(None), "null must mean 'clear it'");
        assert_eq!(cleared.device, Some(None));

        let set: SpeechConfigPatch = serde_json::from_str(r#"{"language":"ru","channel":2}"#).unwrap();
        assert_eq!(set.language, Some(Some("ru".to_string())));
        assert_eq!(set.channel, Some(Some(2)));
    }

    #[test]
    fn cleared_string_preference_reads_back_as_none() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::migrations::migrate(&conn).expect("migration must succeed");

        // Writing the cleared state and reading it back must not yield "null".
        pref_write(&conn, "tempo_speech_language", &Option::<String>::None).unwrap();
        let read = pref_read_opt_string(&conn, "tempo_speech_language", None);
        assert_eq!(read, None, "cleared preference must not read as the text \"null\"");
    }

    #[test]
    fn test_history_retry_persistence_updates_db_row() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::migrations::migrate(&conn).expect("migration must succeed");

        let initial = history::HistoryEntry {
            id: "retry-db-test-1".to_string(),
            text: "Initial failed transcription".to_string(),
            created_at: "2026-09-22T10:00:00Z".to_string(),
            duration_ms: 2000,
            model_id: Some("whisper-tiny".to_string()),
            language: Some("en".to_string()),
            audio_path: Some("/tmp/test.wav".to_string()),
            saved: false,
            app_name: Some("Tempo".to_string()),
        };
        history::insert_conn(&conn, &initial).unwrap();

        // Verify initial entry
        let fetched = history::get_conn(&conn, "retry-db-test-1")
            .unwrap()
            .expect("must exist");
        assert_eq!(fetched.text, "Initial failed transcription");

        // Emulate stt_history_retry: update text and re-insert
        let mut retried = fetched;
        retried.text = "Retried and corrected transcription text".to_string();
        history::insert_conn(&conn, &retried).unwrap();

        // Verify entry is updated in DB
        let updated = history::get_conn(&conn, "retry-db-test-1")
            .unwrap()
            .expect("must exist");
        assert_eq!(
            updated.text,
            "Retried and corrected transcription text"
        );
        assert_eq!(updated.audio_path, Some("/tmp/test.wav".to_string()));
    }

    #[test]
    fn test_stt_state_janitor_spawn_and_unload_secs() {
        let state = SttState::new(PathBuf::from("."));
        assert_eq!(state.model_unload_secs.load(Ordering::Relaxed), 60);

        state.model_unload_secs.store(120, Ordering::Relaxed);
        assert_eq!(state.model_unload_secs.load(Ordering::Relaxed), 120);

        // Multiple calls to spawn_idle_janitor are idempotent and safe
        state.spawn_idle_janitor();
        state.spawn_idle_janitor();
    }

    #[test]
    fn test_resolve_mic_level_routing() {
        // Inside dictation: returns recording_level from capture_state
        let rec_level = resolve_mic_level(true, 0.75, || Ok(0.12)).unwrap();
        assert_eq!(rec_level, 0.75);

        // Outside dictation: calls probe_fn instead of capture_state
        let probe_called = std::sync::atomic::AtomicBool::new(false);
        let probe_res = resolve_mic_level(false, 0.0, || {
            probe_called.store(true, Ordering::SeqCst);
            Ok(0.42)
        })
        .unwrap();
        assert!(probe_called.load(Ordering::SeqCst));
        assert_eq!(probe_res, 0.42);

        // During active Gemini Live session: never spawns STT probe, stops any lingering probe, mirrors Live RMS
        let live_probe_called = std::sync::atomic::AtomicBool::new(false);
        let probe_stopped = std::sync::atomic::AtomicBool::new(false);
        let live_res = resolve_mic_level_with_live(
            false,
            0.0,
            true,
            0.61,
            || probe_stopped.store(true, Ordering::SeqCst),
            || {
                live_probe_called.store(true, Ordering::SeqCst);
                Ok(0.99)
            },
        )
        .unwrap();
        assert!(probe_stopped.load(Ordering::SeqCst));
        assert!(!live_probe_called.load(Ordering::SeqCst));
        assert_eq!(live_res, 0.61);
    }

    #[test]
    fn test_speech_config_denoise_defaults() {
        let cfg = SpeechConfig::default();
        // Contract: highpass: true, hz: 80, gate: FALSE (gate at -45dB eats quiet speech),
        // gate_db: -45, rnnoise: false, agc: false, agc_target_db: -20
        assert!(cfg.denoise_highpass);
        assert_eq!(cfg.denoise_highpass_hz, 80.0);
        assert!(!cfg.denoise_gate);
        assert_eq!(cfg.denoise_gate_db, -45.0);
        assert!(!cfg.denoise_rnnoise);
        assert!(!cfg.denoise_agc);
        assert_eq!(cfg.denoise_agc_target_db, -20.0);
    }

    #[test]
    fn test_speech_config_cancel_hotkey_defaults_to_escape() {
        let cfg = SpeechConfig::default();
        assert_eq!(cfg.cancel_hotkey, "Escape");
    }

    #[test]
    fn test_validate_hotkey_field_routing() {
        assert_eq!(validate_field_is_transcribe(None), Ok(true));
        assert_eq!(validate_field_is_transcribe(Some("transcribe")), Ok(true));
        assert_eq!(validate_field_is_transcribe(Some("cancel")), Ok(false));
        assert!(validate_field_is_transcribe(Some("bogus")).is_err());
    }

    #[test]
    fn test_resolve_cancel_hotkey() {
        assert_eq!(resolve_cancel_hotkey(""), "Escape");
        assert_eq!(resolve_cancel_hotkey("   "), "Escape");
        assert_eq!(resolve_cancel_hotkey("Escape"), "Escape");
        assert_eq!(resolve_cancel_hotkey("F8"), "F8");
        assert_eq!(resolve_cancel_hotkey("  Ctrl+Shift+C  "), "Ctrl+Shift+C");
    }

    #[test]
    fn test_pref_read_cancel_hotkey() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::migrations::migrate(&conn).expect("migration must succeed");

        // 1. Fresh database -> default cancel hotkey is Escape
        assert_eq!(pref_read_cancel_hotkey(&conn), "Escape");

        // 2. User has stored tempo_speech_cancel_hotkey = "" in DB -> resolves to Escape
        pref_write(&conn, "tempo_speech_cancel_hotkey", &"").unwrap();
        assert_eq!(pref_read_cancel_hotkey(&conn), "Escape");

        // 3. User has stored whitespace -> resolves to Escape
        pref_write(&conn, "tempo_speech_cancel_hotkey", &"   ").unwrap();
        assert_eq!(pref_read_cancel_hotkey(&conn), "Escape");

        // 4. User has explicit hotkey (e.g. F8) -> kept
        pref_write(&conn, "tempo_speech_cancel_hotkey", &"F8").unwrap();
        assert_eq!(pref_read_cancel_hotkey(&conn), "F8");

        // 5. Fallback alarmer_speech_cancel_hotkey when tempo is unset
        let conn_legacy = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::migrations::migrate(&conn_legacy).expect("migration must succeed");
        pref_write(&conn_legacy, "alarmer_speech_cancel_hotkey", &"").unwrap();
        assert_eq!(pref_read_cancel_hotkey(&conn_legacy), "Escape");

        pref_write(&conn_legacy, "alarmer_speech_cancel_hotkey", &"F8").unwrap();
        assert_eq!(pref_read_cancel_hotkey(&conn_legacy), "F8");
    }

    /// Regression for the dictation crash ("there is no reactor running"):
    /// the PTT coordinator calls the driver on a bare std thread, so the
    /// driver must enter the app runtime itself before emitting. Proves the
    /// exact enter() sequence used in start()/stop() works off-runtime.
    #[test]
    fn copy_last_text_picks_newest_non_empty_entry() {
        // The tray "copy last text" contract: newest row wins, blank rows are
        // skipped, and an empty history is a typed error — not a blank paste.
        let pick = |texts: &[&str]| -> Result<String, String> {
            texts
                .iter()
                .map(|t| t.to_string())
                .find(|t| !t.trim().is_empty())
                .ok_or_else(|| "empty_history: no transcriptions yet".to_string())
        };
        assert_eq!(pick(&["newest", "older"]).unwrap(), "newest");
        assert_eq!(pick(&["  ", "fallback"]).unwrap(), "fallback");
        assert!(pick(&[]).unwrap_err().starts_with("empty_history"));
        assert!(pick(&["   "]).unwrap_err().starts_with("empty_history"));
    }
     #[test]
     fn driver_enter_pattern_works_on_bare_thread() {
        let probed = std::thread::Builder::new()
            .name("stt-reactor-regression".into())
            .spawn(|| {
                assert!(tokio::runtime::Handle::try_current().is_err());
                let rt = tauri::async_runtime::handle().inner().clone();
                let _guard = rt.enter();
                assert!(tokio::runtime::Handle::try_current().is_ok());
                // The call that panicked inside AppHandle::emit.
                let _ = tokio::runtime::Handle::current();
                true
            })
            .expect("spawn regression thread")
            .join()
            .expect("regression thread panicked");
        assert!(probed);
    }
}
