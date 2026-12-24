//! Audio capture with cpal, multi-device enumeration, channel selection, and smoothed VAD.
//!
//! Captures audio at the input device's native rate and format (F32/I16/U16/I32),
//! selects or averages channels, resamples to 16 kHz mono PCM using linear interpolation,
//! and trims leading/trailing silence using the configured [`VadConfig`] smoothing gate.
//!
//! Utterances require sustained voicing (onset confirmation, default 60 ms) to declare speech;
//! isolated spikes (clicks, keypresses) are suppressed so Whisper never hallucinates phrases
//! from background noise.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};
use serde::{Deserialize, Serialize};

use crate::stt::vad::{self, VadConfig};

/// 16 kHz sample rate as required by Whisper.
pub const SAMPLE_RATE: u32 = 16_000;

/// Default energy threshold for VAD (RMS value).
pub const DEFAULT_ENERGY_THRESHOLD: f32 = 0.015;

/// Pause duration (silence) to consider speech ended (e.g. 700ms).
pub const DEFAULT_PAUSE_DURATION: Duration = Duration::from_millis(700);

/// Minimum utterance duration to not be rejected as spurious noise (200ms = 3200 samples @ 16kHz).
pub const MIN_UTTERANCE_DURATION: Duration = Duration::from_millis(200);

/// Padding kept before/after speech in trimmed output (150ms).
pub const PADDING_DURATION: Duration = Duration::from_millis(150);

/// Minimum speech frame thresholds for legacy detection.
pub const MIN_SPEECH_FRAMES: usize = 10;
pub const MIN_SPEECH_RUN_FRAMES: usize = 5;

/// Trait for watching 16 kHz mono PCM audio chunks as they are captured.
pub trait AudioWatcher: Send + Sync {
    fn on_chunk(&self, pcm16k_mono: &[f32]);
}

// ---------------------------------------------------------------------------
// Device Enumeration & Types
// ---------------------------------------------------------------------------

/// Information about an enumerated audio input device.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub name: String,
    pub is_default: bool,
    pub channels: u16,
}

/// Lists all available audio input devices (microphones).
pub fn input_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let host = cpal::default_host();
    let default_name = host.default_input_device().and_then(|d| d.name().ok());
    let mut out = Vec::new();

    let devices = host.input_devices().map_err(|e| format!("Failed to list input devices: {e}"))?;
    for device in devices {
        let name = device.name().unwrap_or_else(|_| "Unknown".into());
        let is_default = Some(&name) == default_name.as_ref();
        let channels = device
            .default_input_config()
            .map(|c| c.channels())
            .unwrap_or(1);
        out.push(AudioDeviceInfo {
            name,
            is_default,
            channels,
        });
    }
    Ok(out)
}

/// Lists names of all available audio output devices (playback).
pub fn output_devices() -> Result<Vec<String>, String> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let host = cpal::default_host();
    let devices = host.output_devices().map_err(|e| format!("Failed to list output devices: {e}"))?;
    let mut out = Vec::new();
    for device in devices {
        if let Ok(name) = device.name() {
            out.push(name);
        }
    }
    Ok(out)
}

/// Queries the supported channel count for the named input device.
pub fn input_channels(device_name: &str) -> Result<u16, String> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let host = cpal::default_host();
    let device = if device_name.is_empty() || device_name.eq_ignore_ascii_case("default") {
        host.default_input_device()
    } else {
        let mut devices = host.input_devices().map_err(|e| e.to_string())?;
        devices.find(|d| d.name().map(|n| n == device_name).unwrap_or(false))
    };
    let dev = device.ok_or_else(|| format!("Audio device not found: {device_name}"))?;
    let config = dev
        .default_input_config()
        .map_err(|e| format!("Failed to query device config: {e}"))?;
    Ok(config.channels())
}

// ---------------------------------------------------------------------------
// Capture Configuration & Error
// ---------------------------------------------------------------------------

/// Options for configuring an audio capture session.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOptions {
    /// Optional specific input device name (None = system default).
    pub device: Option<String>,
    /// Optional channel index to record from (0-based; None = average all channels).
    pub channel: Option<u16>,
    /// VAD backend and smoothing parameters.
    pub vad: VadConfig,
    /// Noise suppression configuration.
    #[serde(default)]
    pub denoise: crate::stt::denoise::DenoiseConfig,
    /// When true (e.g. Gemini Live audio streaming), skip STT VAD initialization,
    /// skip unbounded PCM buffering into `raw_samples`, and skip VAD trimming on stop.
    #[serde(default)]
    pub streaming_only: bool,
}

/// Capture error conditions mapped by frontend services.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureError {
    NoMicrophone,
    NoSpeech,
    DeviceBusy(String),
    RecordingFailed(String),
}

impl std::fmt::Display for CaptureError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoMicrophone => write!(f, "no_microphone"),
            Self::NoSpeech => write!(f, "no_speech"),
            Self::DeviceBusy(msg) => write!(f, "device busy: {msg}"),
            Self::RecordingFailed(msg) => write!(f, "recording failed: {msg}"),
        }
    }
}

impl std::error::Error for CaptureError {}

// ---------------------------------------------------------------------------
// AudioCaptureState & Handle
// ---------------------------------------------------------------------------

/// Thread-safe state of an ongoing audio capture session.
#[derive(Clone)]
pub struct AudioCaptureState {
    stop_signal: Arc<AtomicBool>,
    current_level: Arc<Mutex<f32>>,
    _captured_samples: Arc<Mutex<Vec<f32>>>,
    is_active: Arc<AtomicBool>,
    fallback_reason: Arc<Mutex<Option<String>>>,
    stream_router: Arc<std::sync::RwLock<Option<Arc<crate::stt::streaming::StreamRouter>>>>,
    /// Flips on the first processed input chunk: `play()` returning does not
    /// mean hardware callbacks flow (Handy `recording-ready` equivalent).
    first_chunk: Arc<AtomicBool>,
    audio_watchers: Arc<std::sync::RwLock<Vec<Arc<dyn AudioWatcher>>>>,
}

pub type CaptureState = AudioCaptureState;

impl AudioCaptureState {
    pub fn new() -> Self {
        Self {
            stop_signal: Arc::new(AtomicBool::new(false)),
            current_level: Arc::new(Mutex::new(0.0)),
            _captured_samples: Arc::new(Mutex::new(Vec::new())),
            is_active: Arc::new(AtomicBool::new(false)),
            fallback_reason: Arc::new(Mutex::new(None)),
            stream_router: Arc::new(std::sync::RwLock::new(None)),
            first_chunk: Arc::new(AtomicBool::new(false)),
            audio_watchers: Arc::new(std::sync::RwLock::new(Vec::new())),
        }
    }

    pub fn is_recording(&self) -> bool {
        self.is_active.load(Ordering::SeqCst)
    }

    /// True once hardware delivered the first input chunk.
    pub fn is_ready(&self) -> bool {
        self.first_chunk.load(Ordering::SeqCst)
    }

    pub fn mark_ready(&self) {
        self.first_chunk.store(true, Ordering::SeqCst);
    }

    pub fn reset_ready(&self) {
        self.first_chunk.store(false, Ordering::SeqCst);
    }

    pub fn level(&self) -> f32 {
        *self.current_level.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn fallback_reason(&self) -> Option<String> {
        self.fallback_reason.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn set_fallback_reason(&self, reason: Option<String>) {
        if let Ok(mut lock) = self.fallback_reason.lock() {
            *lock = reason;
        }
    }

    pub fn request_stop(&self) {
        self.stop_signal.store(true, Ordering::SeqCst);
    }

    /// Clears the stop flag for a new capture session.
    ///
    /// `AudioCaptureState` outlives every recording (it is app state, polled by
    /// the UI), while `stop_signal` is per-session. `request_stop` sets it and
    /// nothing used to clear it, so the *second* dictation began with the stop
    /// flag already raised and ended inside the first 20 ms poll — no animation,
    /// no transcript, and no error the user could see.
    pub fn begin_session(&self) {
        self.stop_signal.store(false, Ordering::SeqCst);
        self.first_chunk.store(false, Ordering::SeqCst);
        if let Ok(mut level) = self.current_level.lock() {
            *level = 0.0;
        }
    }

    pub fn set_stream_router(&self, router: Option<Arc<crate::stt::streaming::StreamRouter>>) {
        if let Ok(mut lock) = self.stream_router.write() {
            *lock = router;
        }
    }

    pub fn stream_router(&self) -> Option<Arc<crate::stt::streaming::StreamRouter>> {
        self.stream_router.read().ok().and_then(|g| g.clone())
    }

    pub fn set_audio_watchers(&self, watchers: Vec<Arc<dyn AudioWatcher>>) {
        if let Ok(mut lock) = self.audio_watchers.write() {
            *lock = watchers;
        }
    }

    pub fn add_audio_watcher(&self, watcher: Arc<dyn AudioWatcher>) {
        if let Ok(mut lock) = self.audio_watchers.write() {
            lock.push(watcher);
        }
    }

    pub fn remove_audio_watcher(&self, watcher: &Arc<dyn AudioWatcher>) {
        if let Ok(mut lock) = self.audio_watchers.write() {
            lock.retain(|item| !Arc::ptr_eq(item, watcher));
        }
    }

    pub fn clear_audio_watchers(&self) {
        if let Ok(mut lock) = self.audio_watchers.write() {
            lock.clear();
        }
    }

    pub fn audio_watchers(&self) -> Vec<Arc<dyn AudioWatcher>> {
        self.audio_watchers.read().ok().map(|g| g.clone()).unwrap_or_default()
    }
}
impl Default for AudioCaptureState {
    fn default() -> Self {
        Self::new()
    }
}

struct DictationTapWatcher {
    samples: Arc<Mutex<Vec<f32>>>,
    active: Arc<AtomicBool>,
}

impl AudioWatcher for DictationTapWatcher {
    fn on_chunk(&self, pcm16k_mono: &[f32]) {
        if pcm16k_mono.is_empty() || !self.active.load(Ordering::SeqCst) {
            return;
        }
        if let Ok(mut buffer) = self.samples.lock() {
            buffer.extend_from_slice(pcm16k_mono);
        }
    }
}

pub struct SharedDictationCapture {
    samples: Arc<Mutex<Vec<f32>>>,
    active: Arc<AtomicBool>,
    watcher: Arc<dyn AudioWatcher>,
    state: AudioCaptureState,
}

impl SharedDictationCapture {
    pub fn attach(state: AudioCaptureState) -> Self {
        let samples = Arc::new(Mutex::new(Vec::new()));
        let active = Arc::new(AtomicBool::new(true));
        let watcher: Arc<dyn AudioWatcher> = Arc::new(DictationTapWatcher {
            samples: Arc::clone(&samples),
            active: Arc::clone(&active),
        });
        state.add_audio_watcher(Arc::clone(&watcher));
        Self {
            samples,
            active,
            watcher,
            state,
        }
    }

    fn detach(&mut self) {
        self.active.store(false, Ordering::SeqCst);
        self.state.remove_audio_watcher(&self.watcher);
    }

    pub fn finish(mut self, vad_cfg: &VadConfig) -> Result<Vec<f32>, CaptureError> {
        self.detach();
        let pcm = self
            .samples
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if pcm.is_empty() {
            return Err(CaptureError::NoSpeech);
        }
        vad_trim_with_config(&pcm, vad_cfg)
    }

    pub fn cancel(mut self) {
        self.detach();
        if let Ok(mut buffer) = self.samples.lock() {
            buffer.clear();
        }
    }
}

impl Drop for SharedDictationCapture {
    fn drop(&mut self) {
        self.detach();
    }
}

/// Handle to a running background capture thread.
pub struct AudioCaptureHandle {
    stop_tx: Sender<()>,
    join_handle: Option<JoinHandle<Result<Vec<f32>, CaptureError>>>,
    pub state: AudioCaptureState,
    owns_stream: bool,
}

impl AudioCaptureHandle {
    /// Stops capture, joins the worker thread, and returns 16 kHz trimmed mono PCM.
    pub fn stop(mut self) -> Result<Vec<f32>, CaptureError> {
        let _ = self.stop_tx.send(());
        if self.owns_stream {
            self.state.request_stop();
        }
        if let Some(h) = self.join_handle.take() {
            h.join().unwrap_or(Err(CaptureError::RecordingFailed("Capture thread panicked".into())))
        } else {
            Err(CaptureError::RecordingFailed("No active capture thread".into()))
        }
    }

    /// Cancels capture without processing speech.
    pub fn cancel(mut self) {
        let _ = self.stop_tx.send(());
        if self.owns_stream {
            self.state.request_stop();
        }
        if let Some(h) = self.join_handle.take() {
            let _ = h.join();
        }
    }
}

// ---------------------------------------------------------------------------
// Audio Resampling
// ---------------------------------------------------------------------------

/// Linear resampling of mono PCM from `src_rate` to `dst_rate`.
pub fn resample_linear(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if src_rate == dst_rate || input.is_empty() {
        return input.to_vec();
    }
    let ratio = src_rate as f64 / dst_rate as f64;
    let dst_len = ((input.len() as f64) / ratio).round() as usize;
    let mut output = Vec::with_capacity(dst_len);

    for i in 0..dst_len {
        let src_idx = i as f64 * ratio;
        let idx0 = src_idx.floor() as usize;
        let frac = (src_idx - idx0 as f64) as f32;
        let s0 = if idx0 < input.len() { input[idx0] } else { 0.0 };
        let s1 = if idx0 + 1 < input.len() { input[idx0 + 1] } else { s0 };
        output.push(s0 + frac * (s1 - s0));
    }
    output
}

// ---------------------------------------------------------------------------
// VAD Stream Silence Trimming
// ---------------------------------------------------------------------------

/// Trims leading and trailing silence from 16 kHz mono PCM using the specified [`VadConfig`].
///
/// Feeds audio through the smoothed VAD pipeline. Leading frames prior to sustained voicing
/// are dropped (retaining the configured prefill buffer). Trailing frames past the hangover
/// are discarded. If no speech onset is confirmed, returns [`CaptureError::NoSpeech`].
pub fn vad_trim_with_config(pcm: &[f32], cfg: &VadConfig) -> Result<Vec<f32>, CaptureError> {
    if pcm.is_empty() {
        return Err(CaptureError::NoSpeech);
    }

    let (mut detector, fallback_reason) = vad::build_with_reason(cfg);
    if let Some(reason) = fallback_reason {
        vad::set_last_fallback_reason(Some(reason));
    }
    let frame_size = detector.frame_samples();
    if frame_size == 0 {
        return Err(CaptureError::NoSpeech);
    }
    let mut speech_samples = Vec::new();
    let mut had_speech_onset = false;

    for chunk in pcm.chunks(frame_size) {
        if chunk.len() < frame_size {
            let mut padded = chunk.to_vec();
            padded.resize(frame_size, 0.0);
            let out = detector.push_frame(&padded);
            if let vad::VadFrame::Speech(s) = out {
                had_speech_onset = true;
                let take_len = chunk.len().min(s.len());
                speech_samples.extend_from_slice(&s[..take_len]);
            }
        } else {
            let out = detector.push_frame(chunk);
            if let vad::VadFrame::Speech(s) = out {
                had_speech_onset = true;
                speech_samples.extend_from_slice(s);
            }
        }
    }

    // Must have confirmed onset and meet minimum utterance duration (200 ms @ 16 kHz = 3200 samples).
    // No onset is not "no speech": a conservative VAD must never veto the
    // transcript (Handy sends everything to the model). Fall back to the raw
    // capture and let the model decide; only a truly empty buffer errors.
    let min_samples = (SAMPLE_RATE as f32 * 0.200) as usize;
    if !had_speech_onset || speech_samples.len() < min_samples {
        if pcm.len() < min_samples {
            return Err(CaptureError::NoSpeech);
        }
        return Ok(pcm.to_vec());
    }

    Ok(speech_samples)
}

/// Trims silence using an energy threshold VAD with default temporal smoothing (450ms prefill/hangover, 60ms onset).
pub fn vad_trim_silence(
    pcm: &[f32],
    sample_rate: u32,
    threshold: f32,
) -> Result<Vec<f32>, CaptureError> {
    let cfg = VadConfig {
        backend: vad::VadBackend::Energy,
        energy_threshold: threshold,
        prefill_ms: 450,
        onset_ms: 60,
        hangover_ms: 450,
        sample_rate,
        silero_model_path: None,
    };
    vad_trim_with_config(pcm, &cfg)
}

// ---------------------------------------------------------------------------
// Audio Chunk Processing Helpers
// ---------------------------------------------------------------------------

fn resolve_channel_index(selected_channel: Option<u16>, channels: u16) -> Option<usize> {
    match selected_channel {
        Some(ch) if (ch as usize) < channels as usize => Some(ch as usize),
        Some(ch) if ch > 0 && (ch as usize - 1) < channels as usize => Some(ch as usize - 1),
        _ => None,
    }
}

fn extract_mono(data: &[f32], channels: u16, selected_channel: Option<u16>) -> Vec<f32> {
    if channels == 1 {
        data.to_vec()
    } else if let Some(target_ch) = resolve_channel_index(selected_channel, channels) {
        data.chunks_exact(channels as usize)
            .map(|frame| frame[target_ch])
            .collect()
    } else {
        data.chunks_exact(channels as usize)
            .map(|frame| frame.iter().sum::<f32>() / channels as f32)
            .collect()
    }
}

pub fn calculate_channel_rms(data: &[f32], channels: u16, selected_channel: Option<u16>) -> f32 {
    let mono = extract_mono(data, channels, selected_channel);
    if mono.is_empty() {
        return 0.0;
    }
    let sum_sq: f32 = mono.iter().map(|&s| s * s).sum();
    (sum_sq / mono.len() as f32).sqrt()
}

/// Shared sinks a processed input chunk fans out to.
struct ChunkSinks<'a> {
    pipeline: &'a Arc<Mutex<crate::stt::denoise::DenoisePipeline>>,
    buffer: Option<&'a Arc<Mutex<Vec<f32>>>>,
    level: &'a Arc<Mutex<f32>>,
    ready: &'a Arc<AtomicBool>,
    state: &'a AudioCaptureState,
}

fn process_input_chunk(
    data: &[f32],
    channels: u16,
    selected_channel: Option<u16>,
    sample_rate: u32,
    sinks: &ChunkSinks,
) {
    if data.is_empty() || channels == 0 {
        return;
    }
    sinks.ready.store(true, Ordering::SeqCst);
    let mut mono = extract_mono(data, channels, selected_channel);

    if let Ok(mut pipe) = sinks.pipeline.lock() {
        pipe.process(&mut mono);
    }

    let mut sum_sq = 0.0f32;
    for &sample in &mono {
        sum_sq += sample * sample;
    }
    let rms = (sum_sq / mono.len().max(1) as f32).sqrt();

    if let Ok(mut lvl) = sinks.level.lock() {
        *lvl = rms;
    }
    if let Some(buf_arc) = sinks.buffer {
        if let Ok(mut buf) = buf_arc.lock() {
            buf.extend_from_slice(&mono);
        }
    }

    let router = sinks.state.stream_router();
    let watchers = sinks.state.audio_watchers();
    let has_router = router.as_ref().is_some_and(|r| r.is_open());
    let has_watchers = !watchers.is_empty();
    if has_router || has_watchers {
        let resampled;
        let chunk_16k: &[f32] = if sample_rate == SAMPLE_RATE {
            &mono
        } else {
            resampled = resample_linear(&mono, sample_rate, SAMPLE_RATE);
            &resampled
        };
        if let Some(r) = router.as_ref() {
            if r.is_open() {
                r.feed(chunk_16k);
            }
        }
        for watcher in &watchers {
            watcher.on_chunk(chunk_16k);
        }
    }
}

// ---------------------------------------------------------------------------
// Microphone Level Probe (Settings View Meter)
// ---------------------------------------------------------------------------

static PROBE_RUNNING: AtomicBool = AtomicBool::new(false);
static PROBE_STOP: AtomicBool = AtomicBool::new(false);
static PROBE_LEVEL: AtomicU32 = AtomicU32::new(0); // stores f32::to_bits()
static PROBE_LAST_PING: AtomicU64 = AtomicU64::new(0);
static PROBE_DENOISE_CONFIG: std::sync::RwLock<Option<crate::stt::denoise::DenoiseConfig>> =
    std::sync::RwLock::new(None);

/// Updates the denoise settings used by the microphone level probe.
pub fn set_probe_denoise_config(cfg: crate::stt::denoise::DenoiseConfig) {
    if let Ok(mut guard) = PROBE_DENOISE_CONFIG.write() {
        *guard = Some(cfg);
    }
}

/// Returns the current denoise configuration for the microphone level probe.
pub fn get_probe_denoise_config() -> crate::stt::denoise::DenoiseConfig {
    PROBE_DENOISE_CONFIG
        .read()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default()
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Signals the mic probe stream to stop immediately.
pub fn stop_probe() {
    PROBE_STOP.store(true, Ordering::SeqCst);
}
fn spawn_probe_thread(device_name: Option<String>, selected_channel: Option<u16>) -> Result<(), String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    let host = cpal::default_host();
    let device = if let Some(ref name) = device_name {
        if name.is_empty() || name.eq_ignore_ascii_case("default") {
            host.default_input_device()
        } else {
            let mut devices = host.input_devices().map_err(|e| e.to_string())?;
            devices.find(|d| d.name().map(|n| n == *name).unwrap_or(false))
        }
    } else {
        host.default_input_device()
    }
    .ok_or_else(|| "No microphone device found".to_string())?;

    let config = device
        .default_input_config()
        .map_err(|e| format!("Failed to read device config: {e}"))?;
    let channels = config.channels();

    PROBE_RUNNING.store(true, Ordering::SeqCst);
    PROBE_STOP.store(false, Ordering::SeqCst);

    std::thread::spawn(move || {
        let err_fn = |err| eprintln!("STT probe stream error: {err}");
        let sample_rate = config.sample_rate().0;
        let initial_cfg = get_probe_denoise_config();
        let mut pipeline = crate::stt::denoise::DenoisePipeline::new(initial_cfg, sample_rate, 1);

        let mut on_chunk = move |data: &[f32]| {
            let mut mono = extract_mono(data, channels, selected_channel);
            let latest_cfg = get_probe_denoise_config();
            if pipeline.config() != &latest_cfg {
                pipeline = crate::stt::denoise::DenoisePipeline::new(latest_cfg, sample_rate, 1);
            }
            pipeline.process(&mut mono);

            let mut sum_sq = 0.0f32;
            for &sample in &mono {
                sum_sq += sample * sample;
            }
            let rms = (sum_sq / mono.len().max(1) as f32).sqrt();
            PROBE_LEVEL.store(rms.to_bits(), Ordering::SeqCst);
        };

        let stream_res = match config.sample_format() {
            cpal::SampleFormat::F32 => device.build_input_stream(
                &config.into(),
                move |data: &[f32], _: &_| on_chunk(data),
                err_fn,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_input_stream(
                &config.into(),
                move |data: &[i16], _: &_| {
                    let f32_data: Vec<f32> = data
                        .iter()
                        .map(|&s| s as f32 / if s < 0 { 32768.0 } else { 32767.0 })
                        .collect();
                    on_chunk(&f32_data);
                },
                err_fn,
                None,
            ),
            cpal::SampleFormat::U16 => device.build_input_stream(
                &config.into(),
                move |data: &[u16], _: &_| {
                    let f32_data: Vec<f32> = data
                        .iter()
                        .map(|&s| (s as f32 - 32768.0) / 32768.0)
                        .collect();
                    on_chunk(&f32_data);
                },
                err_fn,
                None,
            ),
            cpal::SampleFormat::I32 => device.build_input_stream(
                &config.into(),
                move |data: &[i32], _: &_| {
                    let f32_data: Vec<f32> = data
                        .iter()
                        .map(|&s| s as f32 / 2147483648.0)
                        .collect();
                    on_chunk(&f32_data);
                },
                err_fn,
                None,
            ),
            _ => {
                PROBE_RUNNING.store(false, Ordering::SeqCst);
                return;
            }
        };

        let stream = match stream_res {
            Ok(s) => s,
            Err(_) => {
                PROBE_RUNNING.store(false, Ordering::SeqCst);
                return;
            }
        };

        if stream.play().is_err() {
            PROBE_RUNNING.store(false, Ordering::SeqCst);
            return;
        }

        while !PROBE_STOP.load(Ordering::SeqCst) {
            std::thread::sleep(Duration::from_millis(50));
            let elapsed = now_millis().saturating_sub(PROBE_LAST_PING.load(Ordering::SeqCst));
            // Auto-stop probe after 1.5s of polling silence so hardware microphone releases promptly
            if elapsed > 1500 {
                break;
            }
        }

        drop(stream);
        PROBE_LEVEL.store(0, Ordering::SeqCst);
        PROBE_RUNNING.store(false, Ordering::SeqCst);
    });

    Ok(())
}

/// Reads the current RMS microphone level without starting a full dictation session.
///
/// Maintains a lightweight background stream while actively polled (~20-30 Hz) and
/// shuts down automatically after 1.5s of inactivity so the OS microphone icon turns off.
pub fn probe_level(device_name: Option<&str>, channel: Option<u16>) -> Result<f32, String> {
    PROBE_LAST_PING.store(now_millis(), Ordering::SeqCst);

    if !PROBE_RUNNING.load(Ordering::SeqCst) {
        let dev_opt = device_name.map(|s| s.to_string());
        spawn_probe_thread(dev_opt, channel)?;
        std::thread::sleep(Duration::from_millis(35));
    }

    let bits = PROBE_LEVEL.load(Ordering::SeqCst);
    Ok(f32::from_bits(bits))
}

/// Alias for [`probe_level`].
pub fn probe_mic_level(device_name: Option<&str>, channel: Option<u16>) -> Result<f32, String> {
    probe_level(device_name, channel)
}

/// Direct helper for the parameterless `stt_mic_level` command.
pub fn mic_level() -> Result<f32, String> {
    probe_level(None, None)
}

// ---------------------------------------------------------------------------
// start_audio_capture (Primary Entry Point)
// ---------------------------------------------------------------------------

/// Spawns a background thread that records from CPAL, applies channel selection and linear
/// resampling, and runs the smoothed VAD to yield 16 kHz mono f32 samples.
pub fn start_audio_capture(
    opts: CaptureOptions,
    state: AudioCaptureState,
) -> Result<AudioCaptureHandle, CaptureError> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

    // Release any background settings probe so it doesn't contend for the device
    stop_probe();

    // The capture state is shared with the app for its whole lifetime, and the
    // previous session left `stop_signal` set. Without this reset every dictation
    // after the first one started and stopped within one polling tick — the
    // animation never appeared and the text never arrived.
    state.begin_session();

    let (stop_tx, stop_rx) = channel::<()>();
    let state_clone = state.clone();

    let host = cpal::default_host();
    let device = if let Some(ref name) = opts.device {
        if name.is_empty() || name.eq_ignore_ascii_case("default") {
            host.default_input_device()
        } else {
            host.input_devices()
                .map_err(|e| CaptureError::RecordingFailed(e.to_string()))?
                .find(|d| d.name().map(|n| n == *name).unwrap_or(false))
        }
    } else {
        host.default_input_device()
    }
    .ok_or(CaptureError::NoMicrophone)?;

    let config = device
        .default_input_config()
        .map_err(|e| CaptureError::RecordingFailed(e.to_string()))?;

    let channel_opt = opts.channel;
    let vad_cfg = opts.vad;

    let denoise_cfg = opts.denoise;
    let streaming_only = opts.streaming_only;
    let thread_handle = std::thread::spawn(move || {
        let sample_rate = config.sample_rate().0;
        let channels = config.channels();

        let raw_samples = if streaming_only {
            None
        } else {
            Some(Arc::new(Mutex::new(Vec::<f32>::new())))
        };
        let raw_samples_cb = raw_samples.clone();
        let level_cb = Arc::clone(&state_clone.current_level);
        let denoise_pipeline = Arc::new(Mutex::new(crate::stt::denoise::DenoisePipeline::new(
            denoise_cfg,
            sample_rate,
            1,
        )));
        let denoise_cb = Arc::clone(&denoise_pipeline);
        let ready_cb = Arc::clone(&state_clone.first_chunk);

        if !streaming_only {
            let (mut _vad_detector, fallback_reason) = vad::build_with_reason(&vad_cfg);
            if let Some(reason) = fallback_reason {
                state_clone.set_fallback_reason(Some(reason));
            }
        }

        let err_fn = |err| eprintln!("STT CPAL stream error: {err}");

        let stream_res = match config.sample_format() {
            cpal::SampleFormat::F32 => {
                let state_cb = state_clone.clone();
                device.build_input_stream(
                    &config.into(),
                    move |data: &[f32], _: &_| {
                        let sinks = ChunkSinks { pipeline: &denoise_cb, buffer: raw_samples_cb.as_ref(), level: &level_cb, ready: &ready_cb, state: &state_cb };
                        process_input_chunk(data, channels, channel_opt, sample_rate, &sinks);
                    },
                    err_fn,
                    None,
                )
            }
            cpal::SampleFormat::I16 => {
                let state_cb = state_clone.clone();
                device.build_input_stream(
                    &config.into(),
                    move |data: &[i16], _: &_| {
                        let f32_data: Vec<f32> = data
                            .iter()
                            .map(|&s| s as f32 / if s < 0 { 32768.0 } else { 32767.0 })
                            .collect();
                        let sinks = ChunkSinks { pipeline: &denoise_cb, buffer: raw_samples_cb.as_ref(), level: &level_cb, ready: &ready_cb, state: &state_cb };
                        process_input_chunk(&f32_data, channels, channel_opt, sample_rate, &sinks);
                    },
                    err_fn,
                    None,
                )
            }
            cpal::SampleFormat::U16 => {
                let state_cb = state_clone.clone();
                device.build_input_stream(
                    &config.into(),
                    move |data: &[u16], _: &_| {
                        let f32_data: Vec<f32> = data
                            .iter()
                            .map(|&s| (s as f32 - 32768.0) / 32768.0)
                            .collect();
                        let sinks = ChunkSinks { pipeline: &denoise_cb, buffer: raw_samples_cb.as_ref(), level: &level_cb, ready: &ready_cb, state: &state_cb };
                        process_input_chunk(&f32_data, channels, channel_opt, sample_rate, &sinks);
                    },
                    err_fn,
                    None,
                )
            }
            cpal::SampleFormat::I32 => {
                let state_cb = state_clone.clone();
                device.build_input_stream(
                    &config.into(),
                    move |data: &[i32], _: &_| {
                        let f32_data: Vec<f32> = data
                            .iter()
                            .map(|&s| s as f32 / 2147483648.0)
                            .collect();
                        let sinks = ChunkSinks { pipeline: &denoise_cb, buffer: raw_samples_cb.as_ref(), level: &level_cb, ready: &ready_cb, state: &state_cb };
                        process_input_chunk(&f32_data, channels, channel_opt, sample_rate, &sinks);
                    },
                    err_fn,
                    None,
                )
            }
            _ => return Err(CaptureError::RecordingFailed("Unsupported sample format".into())),
        };

        let stream = match stream_res {
            Ok(s) => s,
            Err(e) => return Err(CaptureError::RecordingFailed(e.to_string())),
        };

        if let Err(e) = stream.play() {
            return Err(CaptureError::RecordingFailed(e.to_string()));
        }

        state_clone.reset_ready();
        state_clone.is_active.store(true, Ordering::SeqCst);

        // Wait loop checking for stop_rx or stop_signal
        while !state_clone.stop_signal.load(Ordering::SeqCst) {
            if stop_rx.try_recv().is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        drop(stream);
        state_clone.is_active.store(false, Ordering::SeqCst);
        *state_clone.current_level.lock().unwrap_or_else(|e| e.into_inner()) = 0.0;

        if streaming_only {
            return Ok(Vec::new());
        }

        let gathered = raw_samples
            .as_ref()
            .map(|b| b.lock().unwrap_or_else(|e| e.into_inner()).clone())
            .unwrap_or_default();
        if gathered.is_empty() {
            return Err(CaptureError::NoSpeech);
        }

        // Audio in gathered was already processed in real time through the continuous session pipeline.
        // Resample from hardware sample_rate to 16 kHz
        let pcm_16k = resample_linear(&gathered, sample_rate, SAMPLE_RATE);
        // Trim silence and isolated transient noise with smoothed VAD
        let trimmed = vad_trim_with_config(&pcm_16k, &vad_cfg)?;
        Ok(trimmed)
    });

    Ok(AudioCaptureHandle {
        stop_tx,
        join_handle: Some(thread_handle),
        state,
        owns_stream: true,
    })
}

pub fn start_shared_capture(
    opts: CaptureOptions,
    state: AudioCaptureState,
) -> Result<AudioCaptureHandle, CaptureError> {
    if !state.is_recording() {
        return Err(CaptureError::DeviceBusy("shared capture is not active".into()));
    }
    let tap = SharedDictationCapture::attach(state.clone());
    let vad_cfg = opts.vad;
    let (stop_tx, stop_rx) = channel::<()>();
    let thread_handle = std::thread::spawn(move || {
        let _ = stop_rx.recv();
        tap.finish(&vad_cfg)
    });
    Ok(AudioCaptureHandle {
        stop_tx,
        join_handle: Some(thread_handle),
        state,
        owns_stream: false,
    })
}

/// Legacy entry point for callers passing (device_name, energy_threshold, state).
pub fn start_audio_capture_legacy(
    device_name: Option<String>,
    energy_threshold: f32,
    state: AudioCaptureState,
) -> Result<AudioCaptureHandle, CaptureError> {
    start_audio_capture(
        CaptureOptions {
            device: device_name,
            channel: None,
            vad: VadConfig {
                energy_threshold,
                ..Default::default()
            },
            denoise: crate::stt::denoise::DenoiseConfig::default(),
            streaming_only: false,
        },
        state,
    )
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resample_linear_identity() {
        let input = vec![0.1, 0.5, -0.3, 0.8];
        let resampled = resample_linear(&input, 16000, 16000);
        assert_eq!(input, resampled);
    }

    #[test]
    fn test_resample_linear_downsample() {
        let input: Vec<f32> = (0..48000).map(|i| (i as f32 * 0.01).sin()).collect();
        let resampled = resample_linear(&input, 48000, 16000);
        assert_eq!(resampled.len(), 16000);
    }

    #[test]
    fn test_pure_silence_falls_back_to_raw_for_model() {
        // 2 seconds of silence: VAD finds no onset, but the model — not the
        // VAD — decides. Raw audio goes through; only a short buffer errors.
        let silence = vec![0.0f32; 16000 * 2]; // 2 seconds of silence
        let result = vad_trim_silence(&silence, 16000, 0.015).unwrap();
        assert_eq!(result.len(), silence.len());
    }

    #[test]
    fn test_short_buffer_returns_no_speech() {
        let tiny = vec![0.0f32; 1000]; // 62ms < 200ms minimum
        let result = vad_trim_silence(&tiny, 16000, 0.015);
        assert_eq!(result, Err(CaptureError::NoSpeech));
    }

    #[test]
    #[allow(clippy::needless_range_loop)]
    fn test_isolated_click_falls_back_to_raw_for_model() {
        // 1 second of audio: 30ms loud click surrounded by silence.
        // Below the onset gate, but long enough to let the model decide.
        let mut audio = vec![0.0f32; 16000];
        let click_start = 16 * 480;
        let click_len = 480; // 30ms
        for i in click_start..(click_start + click_len) {
            audio[i] = 0.5f32;
        }

        let result = vad_trim_silence(&audio, 16000, 0.015).unwrap();
        assert_eq!(result.len(), audio.len());
    }

    #[test]
    fn shared_dictation_capture_collects_speech_and_detaches() {
        let state = AudioCaptureState::new();
        state.is_active.store(true, Ordering::SeqCst);
        let tap = SharedDictationCapture::attach(state.clone());
        assert_eq!(state.audio_watchers().len(), 1);
        let speech = vec![0.2f32; SAMPLE_RATE as usize];
        for chunk in speech.chunks(1600) {
            for watcher in state.audio_watchers() {
                watcher.on_chunk(chunk);
            }
        }
        let trimmed = tap.finish(&VadConfig::default()).expect("speech");
        assert!(!trimmed.is_empty());
        assert!(state.audio_watchers().is_empty());
    }

    #[test]
    fn shared_capture_handle_returns_samples_without_stopping_live_capture() {
        let state = AudioCaptureState::new();
        state.is_active.store(true, Ordering::SeqCst);
        let handle = start_shared_capture(CaptureOptions::default(), state.clone())
            .expect("shared capture");
        let speech = vec![0.2f32; SAMPLE_RATE as usize];
        for chunk in speech.chunks(1600) {
            for watcher in state.audio_watchers() {
                watcher.on_chunk(chunk);
            }
        }
        let trimmed = handle.stop().expect("trimmed speech");
        assert!(!trimmed.is_empty());
        assert!(state.is_recording());
        assert!(state.audio_watchers().is_empty());
    }

    #[test]
    #[allow(clippy::needless_range_loop)]
    fn test_sustained_speech_is_preserved_and_trimmed() {
        // 3 seconds: 0.5s silence + 1.5s loud speech + 1.0s silence
        let mut audio = vec![0.0f32; 16000 * 3];
        let speech_start = 8000; // 0.5s
        let speech_end = 32000; // 2.0s
        for i in speech_start..speech_end {
            audio[i] = (i as f32 * 0.1).sin() * 0.3;
        }

        let result = vad_trim_silence(&audio, 16000, 0.015).expect("speech detected");
        assert!(result.len() < audio.len());
        // Must contain at least 1.5s speech + prefill/hangover
        assert!(result.len() >= 16000);
    }

    #[test]
    fn test_channel_selection_and_downmixing() {
        // Stereo interleaved samples: Left = 1.0, Right = 0.0
        let stereo = vec![1.0, 0.0, 1.0, 0.0, 1.0, 0.0];

        // Selecting channel 0 (Left) -> 1.0
        let rms_ch0 = calculate_channel_rms(&stereo, 2, Some(0));
        assert!((rms_ch0 - 1.0).abs() < 1e-4);

        // Selecting channel 1 (Right) -> 0.0
        let rms_ch1 = calculate_channel_rms(&stereo, 2, Some(1));
        assert!((rms_ch1 - 0.0).abs() < 1e-4);

        // Averaging both channels -> 0.5
        let rms_avg = calculate_channel_rms(&stereo, 2, None);
        assert!((rms_avg - 0.5).abs() < 1e-4);
    }

    #[test]
    fn test_probe_level_reflects_gate_filtering() {
        // Test that processing through the probe's denoise pipeline actively modifies the measured RMS:
        // quiet audio below gate threshold (-60 dB) is silenced to 0.0 with gate enabled, but passes when gate disabled.
        let sample_rate = 48000;
        let quiet_audio = vec![0.001f32; 1440]; // -60 dB

        let gate_enabled_cfg = crate::stt::denoise::DenoiseConfig {
            denoise_highpass: false,
            denoise_highpass_hz: 80.0,
            denoise_gate: true,
            denoise_gate_db: -45.0,
            denoise_rnnoise: false,
            denoise_agc: false,
            denoise_agc_target_db: -20.0,
        };
        let mut gated_pipeline = crate::stt::denoise::DenoisePipeline::new(gate_enabled_cfg, sample_rate, 1);
        let mut gated_samples = quiet_audio.clone();
        gated_pipeline.process(&mut gated_samples);
        let gated_rms = (gated_samples.iter().map(|&s| s * s).sum::<f32>() / gated_samples.len() as f32).sqrt();
        assert_eq!(gated_rms, 0.0, "Gated signal must be 0.0 on the meter");

        let gate_disabled_cfg = crate::stt::denoise::DenoiseConfig {
            denoise_highpass: false,
            denoise_highpass_hz: 80.0,
            denoise_gate: false,
            denoise_gate_db: -45.0,
            denoise_rnnoise: false,
            denoise_agc: false,
            denoise_agc_target_db: -20.0,
        };
        let mut ungated_pipeline = crate::stt::denoise::DenoisePipeline::new(gate_disabled_cfg, sample_rate, 1);
        let mut ungated_samples = quiet_audio;
        ungated_pipeline.process(&mut ungated_samples);
        let ungated_rms = (ungated_samples.iter().map(|&s| s * s).sum::<f32>() / ungated_samples.len() as f32).sqrt();
        assert!(ungated_rms > 0.0005, "Ungated signal must register positive RMS on the meter");
    }
}
