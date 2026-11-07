// src-tauri/src/interview/loopback.rs
//! Windows WASAPI loopback capture pump, dual-stream speech transcription,
//! and LLM pre-warming for the interview module.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// Dual-stream speech segment payload emitted on `interview://stream`.
/// Text-only over IPC: speaker tags are `me | them`. Loopback pump emits `them`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct InterviewStreamPayload {
    pub stream: String,
    pub text: String,
    #[serde(rename = "final")]
    pub is_final: bool,
}

/// Computes Root Mean Square (RMS) energy over a slice of PCM audio samples.
pub fn calculate_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f32 = samples.iter().map(|&s| s * s).sum();
    (sum_sq / samples.len() as f32).sqrt()
}

/// Pre-warms TCP/TLS connection to the configured AI base URL.
/// Returns Ok(()) if connection succeeded or was reached; returns Err with description on failure.
pub async fn warm_llm_connection(base_url: &str, timeout: Duration) -> Result<(), String> {
    let raw = base_url.trim();
    if raw.is_empty() {
        return Err("empty base_url".to_string());
    }

    let url_str = if !raw.starts_with("http://") && !raw.starts_with("https://") {
        format!("https://{}", raw)
    } else {
        raw.to_string()
    };

    let client = reqwest::Client::builder()
        .connect_timeout(timeout)
        .timeout(timeout)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let res = client.get(&url_str).send().await;
    match res {
        Ok(_) => Ok(()),
        Err(e) => {
            if e.is_connect() || e.is_timeout() {
                Err(format!("connection failed or timed out: {e}"))
            } else {
                // If the remote server responded (even 404/401/etc.), the TCP + TLS
                // connection was established successfully.
                Ok(())
            }
        }
    }
}

/// Transcribes 16 kHz mono f32 PCM samples using the app's existing STT engine path.
pub async fn transcribe_pcm(app: &AppHandle, pcm: &[f32]) -> Result<String, String> {
    let state = app
        .try_state::<crate::stt::SttState>()
        .ok_or_else(|| "STT state not initialized".to_string())?;

    let cfg = crate::stt::load_speech_config(app);

    if cfg.engine == "cloud" {
        let (text, _) = crate::stt::cloud::transcribe_cloud(pcm, 16000, None, None, None)
            .await
            .map_err(|e| e.to_string())?;
        return Ok(text);
    }

    let model_id = cfg.model_id.as_deref().unwrap_or("whisper-small");
    let (resolved_model_id, model_path) = match state.models.installed_path(model_id) {
        Some(p) => (model_id.to_string(), p),
        None => {
            let list = state.models.list().await;
            match list.into_iter().find_map(|m| {
                if m.installed {
                    m.path.map(|p| (m.id, std::path::PathBuf::from(p)))
                } else {
                    None
                }
            }) {
                Some((id, path)) => (id, path),
                None => {
                    return Err(format!("no_model: Model '{model_id}' is not installed"));
                }
            }
        }
    };

    let engine_name = state
        .models
        .resolve_engine(&resolved_model_id)
        .await
        .map_err(|e| e.to_string())?;
    let run_options = crate::stt::run_options_from_cfg(&cfg);
    let text = state
        .engine
        .transcribe_samples(&engine_name, model_path, pcm, &run_options)
        .await?;
    Ok(text)
}

// ---------------------------------------------------------------------------
// Loopback Device Abstraction & Controller
// ---------------------------------------------------------------------------

/// Audio capture device backend trait for loopback recording.
pub trait LoopbackDevice: Send + Sync + 'static {
    fn start_capture(
        &self,
        device_id: Option<&str>,
        should_stop: Arc<AtomicBool>,
        init_result: Arc<Mutex<Option<Result<(), String>>>>,
    ) -> Result<(), String>;
}

/// Controller managing loopback lifecycle, start/stop idempotency, and device rebinding.
pub struct LoopbackController {
    device: Box<dyn LoopbackDevice>,
    running: Arc<AtomicBool>,
    current_device: Mutex<Option<String>>,
    stop_signal: Mutex<Option<Arc<AtomicBool>>>,
}

impl LoopbackController {
    pub fn new(device: Box<dyn LoopbackDevice>) -> Self {
        Self {
            device,
            running: Arc::new(AtomicBool::new(false)),
            current_device: Mutex::new(None),
            stop_signal: Mutex::new(None),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn current_device(&self) -> Option<String> {
        self.current_device
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Idempotent start. If already running on the same device, returns Ok(()).
    /// If device changed while running, rebinds by stopping previous capture and starting anew.
    pub fn start(&self, device_id: Option<String>) -> Result<(), String> {
        let is_running = self.is_running();
        let cur_dev = self.current_device();

        if is_running && cur_dev == device_id {
            return Ok(());
        }

        if is_running {
            let _ = self.stop();
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let init_result: Arc<Mutex<Option<Result<(), String>>>> = Arc::new(Mutex::new(None));

        if let Err(e) = self.device.start_capture(
            device_id.as_deref(),
            Arc::clone(&stop_flag),
            Arc::clone(&init_result),
        ) {
            self.running.store(false, Ordering::SeqCst);
            return Err(e);
        }

        let cleanup_failure = || {
            stop_flag.store(true, Ordering::SeqCst);
            self.running.store(false, Ordering::SeqCst);
            if let Ok(mut cur) = self.current_device.lock() {
                *cur = None;
            }
            if let Ok(mut sig) = self.stop_signal.lock() {
                *sig = None;
            }
        };

        let deadline = Instant::now() + Duration::from_millis(500);
        let mut ready = false;
        loop {
            if let Ok(guard) = init_result.lock() {
                if let Some(res) = &*guard {
                    match res {
                        Ok(()) => {
                            ready = true;
                            break;
                        }
                        Err(err) => {
                            let err_msg = err.clone();
                            drop(guard);
                            cleanup_failure();
                            return Err(err_msg);
                        }
                    }
                }
            }
            if Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        if !ready {
            if let Ok(guard) = init_result.lock() {
                if let Some(res) = &*guard {
                    match res {
                        Ok(()) => ready = true,
                        Err(err) => {
                            let err_msg = err.clone();
                            drop(guard);
                            cleanup_failure();
                            return Err(err_msg);
                        }
                    }
                }
            }
        }

        if !ready {
            cleanup_failure();
            return Err("Loopback capture initialization timed out".to_string());
        }

        if let Ok(mut guard) = self.stop_signal.lock() {
            *guard = Some(stop_flag);
        }
        if let Ok(mut guard) = self.current_device.lock() {
            *guard = device_id;
        }
        self.running.store(true, Ordering::SeqCst);
        Ok(())
    }


    /// Idempotent stop. If already stopped, returns Ok(()).
    pub fn stop(&self) -> Result<(), String> {
        if !self.running.swap(false, Ordering::SeqCst) {
            return Ok(());
        }

        if let Ok(mut guard) = self.stop_signal.lock() {
            if let Some(flag) = guard.take() {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if let Ok(mut guard) = self.current_device.lock() {
            *guard = None;
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Windows WASAPI Implementation
// ---------------------------------------------------------------------------

#[cfg(windows)]
pub struct WindowsWasapiDevice {
    app: Mutex<AppHandle>,
}

#[cfg(windows)]
impl WindowsWasapiDevice {
    pub fn new(app: AppHandle) -> Self {
        Self {
            app: Mutex::new(app),
        }
    }

    pub fn update_app(&self, app: AppHandle) {
        if let Ok(mut guard) = self.app.lock() {
            *guard = app;
        }
    }
}

#[cfg(windows)]
impl LoopbackDevice for WindowsWasapiDevice {
    fn start_capture(
        &self,
        device_id: Option<&str>,
        should_stop: Arc<AtomicBool>,
        init_result: Arc<Mutex<Option<Result<(), String>>>>,
    ) -> Result<(), String> {
        let app = self
            .app
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let dev_id_owned = device_id.unwrap_or("default").to_string();

        std::thread::Builder::new()
            .name("interview-loopback-pump".into())
            .spawn(move || {
                run_wasapi_loopback_pump(app, &dev_id_owned, should_stop, init_result);
            })
            .map_err(|e| format!("Failed to spawn loopback pump thread: {e}"))?;

        Ok(())
    }
}

#[cfg(windows)]
fn run_wasapi_loopback_pump(
    app: AppHandle,
    dev_id: &str,
    should_stop: Arc<AtomicBool>,
    init_result: Arc<Mutex<Option<Result<(), String>>>>,
) {
    let set_err = |msg: String| {
        eprintln!("[interview/loopback] {msg}");
        if let Ok(mut g) = init_result.lock() {
            if g.is_none() {
                *g = Some(Err(msg));
            }
        }
    };
    let set_ok = || {
        if let Ok(mut g) = init_result.lock() {
            if g.is_none() {
                *g = Some(Ok(()));
            }
        }
    };

    let _ = wasapi::initialize_mta();
    let enumerator = match wasapi::DeviceEnumerator::new() {
        Ok(e) => e,
        Err(e) => {
            set_err(format!("Failed to create DeviceEnumerator: {e}"));
            return;
        }
    };

    let device = if dev_id == "default" || dev_id.is_empty() {
        enumerator.get_default_device(&wasapi::Direction::Render)
    } else {
        enumerator
            .get_device_collection(&wasapi::Direction::Render)
            .and_then(|col| {
                let count = col.get_nbr_devices()?;
                for i in 0..count {
                    if let Ok(d) = col.get_device_at_index(i) {
                        if let Ok(id) = d.get_id() {
                            if id == dev_id {
                                return Ok(d);
                            }
                        }
                    }
                }
                col.get_device_at_index(0)
            })
    };

    let device = match device {
        Ok(d) => d,
        Err(e) => {
            set_err(format!("Failed to get loopback device: {e}"));
            return;
        }
    };

    let mut audio_client = match device.get_iaudioclient() {
        Ok(ac) => ac,
        Err(e) => {
            set_err(format!("Failed to get audio client: {e}"));
            return;
        }
    };

    let desired_format =
        wasapi::WaveFormat::new(32, 32, &wasapi::SampleType::Float, 44100, 2, None);
    let min_time = match audio_client.get_device_period() {
        Ok((_, m)) => m,
        Err(_) => 100000,
    };

    let mode = wasapi::StreamMode::EventsShared {
        autoconvert: true,
        buffer_duration_hns: min_time,
    };

    if let Err(e) =
        audio_client.initialize_client(&desired_format, &wasapi::Direction::Capture, &mode)
    {
        set_err(format!("WASAPI initialize_client error: {e}"));
        return;
    }

    let h_event = match audio_client.set_get_eventhandle() {
        Ok(h) => h,
        Err(e) => {
            set_err(format!("WASAPI event handle error: {e}"));
            return;
        }
    };

    let capture_client = match audio_client.get_audiocaptureclient() {
        Ok(cc) => cc,
        Err(e) => {
            set_err(format!("WASAPI capture client error: {e}"));
            return;
        }
    };

    if let Err(e) = audio_client.start_stream() {
        set_err(format!("WASAPI start_stream error: {e}"));
        return;
    }

    set_ok();
    const SAMPLE_RATE: u32 = 44100;
    const BLOCK_SIZE: usize = 4410; // ~100 ms
    const SILENCE_TIMEOUT_SAMPLES: usize = 30870; // ~700 ms silence
    const MAX_UTTERANCE_SAMPLES: usize = 441000; // ~10 s max
    const MIN_UTTERANCE_SAMPLES: usize = 17640; // ~400 ms min

    let cfg_vad = crate::stt::load_speech_config(&app);
    let energy_threshold = if cfg_vad.vad_energy_threshold > 0.0 {
        (cfg_vad.vad_energy_threshold * 0.8).max(0.005)
    } else {
        0.008
    };

    let mut deque_raw = std::collections::VecDeque::new();
    let mut mono_accumulator = Vec::with_capacity(BLOCK_SIZE);
    let mut pre_roll = std::collections::VecDeque::with_capacity(8820);
    let mut utterance = Vec::with_capacity(SAMPLE_RATE as usize * 4);
    let mut has_speech = false;
    let mut silence_samples = 0usize;

    while !should_stop.load(Ordering::SeqCst) {
        if h_event.wait_for_event(100).is_ok()
            && capture_client.read_from_device_to_deque(&mut deque_raw).is_ok()
        {
            while deque_raw.len() >= 8 {
                let b0 = deque_raw.pop_front().unwrap_or(0);
                let b1 = deque_raw.pop_front().unwrap_or(0);
                let b2 = deque_raw.pop_front().unwrap_or(0);
                let b3 = deque_raw.pop_front().unwrap_or(0);
                let s_left = f32::from_le_bytes([b0, b1, b2, b3]);

                let b4 = deque_raw.pop_front().unwrap_or(0);
                let b5 = deque_raw.pop_front().unwrap_or(0);
                let b6 = deque_raw.pop_front().unwrap_or(0);
                let b7 = deque_raw.pop_front().unwrap_or(0);
                let s_right = f32::from_le_bytes([b4, b5, b6, b7]);

                let mono = (s_left + s_right) * 0.5;
                mono_accumulator.push(mono);

                if mono_accumulator.len() >= BLOCK_SIZE {
                    let block = std::mem::take(&mut mono_accumulator);
                    let rms = calculate_rms(&block);

                    if rms >= energy_threshold {
                        if !has_speech {
                            has_speech = true;
                            utterance.extend(pre_roll.drain(..));
                        }
                        silence_samples = 0;
                        utterance.extend_from_slice(&block);
                    } else if has_speech {
                        silence_samples += block.len();
                        utterance.extend_from_slice(&block);
                        if silence_samples >= SILENCE_TIMEOUT_SAMPLES {
                            let samples_to_send = std::mem::take(&mut utterance);
                            has_speech = false;
                            silence_samples = 0;
                            dispatch_utterance(&app, samples_to_send, SAMPLE_RATE);
                        }
                    } else {
                        for s in block {
                            if pre_roll.len() >= 8820 {
                                pre_roll.pop_front();
                            }
                            pre_roll.push_back(s);
                        }
                    }

                    if has_speech && utterance.len() >= MAX_UTTERANCE_SAMPLES {
                        let samples_to_send = std::mem::take(&mut utterance);
                        has_speech = false;
                        silence_samples = 0;
                        dispatch_utterance(&app, samples_to_send, SAMPLE_RATE);
                    }
                }
            }
        }
    }

    if has_speech && utterance.len() >= MIN_UTTERANCE_SAMPLES {
        dispatch_utterance(&app, utterance, SAMPLE_RATE);
    }

    let _ = audio_client.stop_stream();
}

#[cfg(windows)]
fn dispatch_utterance(app: &AppHandle, raw_samples: Vec<f32>, sample_rate: u32) {
    if raw_samples.len() < 17640 {
        return;
    }
    let pcm_16k = crate::stt::capture::resample_linear(&raw_samples, sample_rate, 16000);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match transcribe_pcm(&app, &pcm_16k).await {
            Ok(text) => {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    let payload = InterviewStreamPayload {
                        stream: "them".to_string(),
                        text: trimmed.to_string(),
                        is_final: true,
                    };
                    let _ = app.emit("interview://stream", payload);
                }
            }
            Err(e) => {
                eprintln!("[interview/loopback] Transcription error: {e}");
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Global Loopback State & Commands
// ---------------------------------------------------------------------------

/// State payload emitted on `interview://loopback-state`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LoopbackStatePayload {
    pub capturing: bool,
}

/// Emits the current loopback capture state to the frontend.
/// Never fails or surfaces emit errors to caller.
pub fn emit_loopback_state(app: &AppHandle, capturing: bool) {
    let _ = app.emit(
        "interview://loopback-state",
        LoopbackStatePayload { capturing },
    );
}

#[cfg(windows)]
static LOOPBACK_CONTROLLER: Mutex<Option<LoopbackController>> = Mutex::new(None);

#[cfg(windows)]
#[tauri::command]
pub async fn interview_loopback_start(
    app: AppHandle,
    device_id: Option<String>,
) -> Result<(), String> {
    let mut guard = LOOPBACK_CONTROLLER.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        let device = Box::new(WindowsWasapiDevice::new(app.clone()));
        *guard = Some(LoopbackController::new(device));
    }
    if let Some(controller) = &*guard {
        controller.start(device_id)?;
    }
    drop(guard);
    emit_loopback_state(&app, true);
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
pub async fn interview_loopback_stop(app: AppHandle) -> Result<(), String> {
    let guard = LOOPBACK_CONTROLLER.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(controller) = &*guard {
        controller.stop()?;
    }
    drop(guard);
    emit_loopback_state(&app, false);
    Ok(())
}

#[cfg(windows)]
pub fn is_loopback_running() -> bool {
    let guard = LOOPBACK_CONTROLLER.lock().unwrap_or_else(|e| e.into_inner());
    guard.as_ref().map(|c| c.is_running()).unwrap_or(false)
}
// Non-Windows implementations
#[cfg(not(windows))]
#[tauri::command]
pub async fn interview_loopback_start(
    _app: AppHandle,
    _device_id: Option<String>,
) -> Result<(), String> {
    Err("unsupported".to_string())
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn interview_loopback_stop(_app: AppHandle) -> Result<(), String> {
    Err("unsupported".to_string())
}

#[cfg(not(windows))]
pub fn is_loopback_running() -> bool {
    false
}


/// Returns whether loopback capture pump is currently running.
/// Works on all OS (returns false on non-Windows).
#[tauri::command]
pub fn interview_loopback_status() -> bool {
    is_loopback_running()
}
/// Helper to toggle loopback state. Used by keyboard shortcuts and UI triggers.
pub async fn toggle_loopback(app: &AppHandle) -> Result<bool, String> {
    #[cfg(windows)]
    {
        if is_loopback_running() {
            interview_loopback_stop(app.clone()).await?;
            Ok(false)
        } else {
            interview_loopback_start(app.clone(), None).await?;
            Ok(true)
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("unsupported".to_string())
    }
}

/// Pre-warms the AI provider connection using the configured AI baseUrl.
/// Discards response, logs errors on failure, but never fails hard (always returns Ok(())).
#[tauri::command]
pub async fn interview_warm_llm(app: AppHandle) -> Result<(), String> {
    let base_url = crate::storage::with_db(&app, |conn| {
        let u = crate::storage::repo::pref_get(conn, "tempo_ai_base_url")?
            .or_else(|| {
                crate::storage::repo::pref_get(conn, "alarmer_ai_base_url")
                    .ok()
                    .flatten()
            })
            .unwrap_or_else(|| "https://api.openai.com/v1".to_string());
        Ok(u)
    })
    .unwrap_or_else(|_| "https://api.openai.com/v1".to_string());

    if let Err(e) = warm_llm_connection(&base_url, Duration::from_secs(3)).await {
        eprintln!("[interview] warm_llm to {base_url} failed: {e}");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[derive(Default)]
    struct MockLoopbackDevice {
        start_count: AtomicUsize,
        devices: Mutex<Vec<Option<String>>>,
        fail_on_start: AtomicBool,
    }

    impl LoopbackDevice for Arc<MockLoopbackDevice> {
        fn start_capture(
            &self,
            device_id: Option<&str>,
            _should_stop: Arc<AtomicBool>,
            init_result: Arc<Mutex<Option<Result<(), String>>>>,
        ) -> Result<(), String> {
            self.start_count.fetch_add(1, Ordering::SeqCst);
            self.devices
                .lock()
                .unwrap()
                .push(device_id.map(|s| s.to_string()));
            if self.fail_on_start.load(Ordering::SeqCst) {
                if let Ok(mut g) = init_result.lock() {
                    *g = Some(Err("mock device initialization failed".to_string()));
                }
            } else {
                if let Ok(mut g) = init_result.lock() {
                    *g = Some(Ok(()));
                }
            }
            Ok(())
        }
    }

    #[test]
    fn test_interview_stream_payload_serde() {
        let payload = InterviewStreamPayload {
            stream: "them".to_string(),
            text: "Hello, can you hear me?".to_string(),
            is_final: true,
        };

        let json = serde_json::to_string(&payload).expect("serialize payload");
        assert!(json.contains(r#""stream":"them""#));
        assert!(json.contains(r#""text":"Hello, can you hear me?""#));
        assert!(json.contains(r#""final":true"#));

        let deserialized: InterviewStreamPayload =
            serde_json::from_str(&json).expect("deserialize payload");
        assert_eq!(deserialized, payload);
    }

    #[test]
    fn test_interview_stream_payload_deserialization_variants() {
        let json_me = r#"{"stream":"me","text":"What is your experience?","final":false}"#;
        let parsed_me: InterviewStreamPayload =
            serde_json::from_str(json_me).expect("deserialize me stream");
        assert_eq!(parsed_me.stream, "me");
        assert_eq!(parsed_me.text, "What is your experience?");
        assert!(!parsed_me.is_final);

        let json_them = r#"{"stream":"them","text":"I have five years in Rust.","final":true}"#;
        let parsed_them: InterviewStreamPayload =
            serde_json::from_str(json_them).expect("deserialize them stream");
        assert_eq!(parsed_them.stream, "them");
        assert_eq!(parsed_them.text, "I have five years in Rust.");
        assert!(parsed_them.is_final);
    }

    #[test]
    fn test_calculate_rms() {
        assert_eq!(calculate_rms(&[]), 0.0);

        let silence = vec![0.0f32; 100];
        assert_eq!(calculate_rms(&silence), 0.0);

        let constant = vec![1.0f32; 100];
        assert!((calculate_rms(&constant) - 1.0).abs() < 1e-5);

        let wave = vec![0.5f32, -0.5f32, 0.5f32, -0.5f32];
        assert!((calculate_rms(&wave) - 0.5).abs() < 1e-5);
    }

    #[test]
    fn test_loopback_controller_start_stop_idempotency() {
        let mock = Arc::new(MockLoopbackDevice::default());
        let controller = LoopbackController::new(Box::new(Arc::clone(&mock)));

        assert!(!controller.is_running());
        assert_eq!(controller.current_device(), None);

        // 1. Initial start
        assert!(controller.start(None).is_ok());
        assert!(controller.is_running());
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 1);
        assert_eq!(controller.current_device(), None);

        // 2. Second start with identical device (idempotent, no second start_capture)
        assert!(controller.start(None).is_ok());
        assert!(controller.is_running());
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 1);

        // 3. First stop
        assert!(controller.stop().is_ok());
        assert!(!controller.is_running());
        assert_eq!(controller.current_device(), None);

        // 4. Second stop (idempotent, no error)
        assert!(controller.stop().is_ok());
        assert!(!controller.is_running());
    }

    #[test]
    fn test_loopback_controller_device_rebind() {
        let mock = Arc::new(MockLoopbackDevice::default());
        let controller = LoopbackController::new(Box::new(Arc::clone(&mock)));

        // Start on device-1
        assert!(controller.start(Some("device-1".to_string())).is_ok());
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 1);
        assert_eq!(controller.current_device(), Some("device-1".to_string()));

        // Start again on same device (idempotent)
        assert!(controller.start(Some("device-1".to_string())).is_ok());
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 1);

        // Change device to device-2 -> rebind
        assert!(controller.start(Some("device-2".to_string())).is_ok());
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 2);
        assert_eq!(controller.current_device(), Some("device-2".to_string()));
        assert!(controller.is_running());

        // Rebind back to default device (None)
        assert!(controller.start(None).is_ok());
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 3);
        assert_eq!(controller.current_device(), None);

        assert!(controller.stop().is_ok());
        assert!(!controller.is_running());
    }

    #[tokio::test]
    async fn test_warm_llm_ok_path() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock server");
        let port = listener.local_addr().expect("local addr").port();
        let base_url = format!("http://127.0.0.1:{port}");

        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                let response = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n";
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });

        let res = warm_llm_connection(&base_url, Duration::from_secs(2)).await;
        assert!(res.is_ok(), "Expected warm_llm to succeed, got: {res:?}");
    }

    #[tokio::test]
    async fn test_warm_llm_timeout_path() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock server");
        let port = listener.local_addr().expect("local addr").port();
        let base_url = format!("http://127.0.0.1:{port}");

        tokio::spawn(async move {
            if let Ok((_stream, _)) = listener.accept().await {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        });

        let res = warm_llm_connection(&base_url, Duration::from_millis(50)).await;
        assert!(res.is_err(), "Expected timeout to return Err, got: {res:?}");
        let err_msg = res.unwrap_err();
        assert!(
            err_msg.contains("timed out")
                || err_msg.contains("timeout")
                || err_msg.contains("connection failed"),
            "Error message should mention timeout/connection: {err_msg}"
        );
    }

    #[test]
    fn test_loopback_state_payload_serde() {
        let payload = LoopbackStatePayload { capturing: true };
        let json = serde_json::to_string(&payload).expect("serialize payload");
        assert!(json.contains(r#""capturing":true"#));

        let deserialized: LoopbackStatePayload =
            serde_json::from_str(&json).expect("deserialize payload");
        assert_eq!(deserialized, payload);

        let payload_false = LoopbackStatePayload { capturing: false };
        let json_false = serde_json::to_string(&payload_false).expect("serialize false payload");
        assert!(json_false.contains(r#""capturing":false"#));
    }

    #[test]
    #[cfg(windows)]
    fn test_loopback_status_reflects_start_stop_mock() {
        let mock = Arc::new(MockLoopbackDevice::default());
        let controller = LoopbackController::new(Box::new(Arc::clone(&mock)));
        *LOOPBACK_CONTROLLER.lock().unwrap() = Some(controller);

        assert!(!interview_loopback_status());

        LOOPBACK_CONTROLLER.lock().unwrap().as_ref().unwrap().start(None).unwrap();
        assert!(interview_loopback_status());

        LOOPBACK_CONTROLLER.lock().unwrap().as_ref().unwrap().stop().unwrap();
        assert!(!interview_loopback_status());

        *LOOPBACK_CONTROLLER.lock().unwrap() = None;
    }

    #[test]
    #[cfg(not(windows))]
    fn test_loopback_status_non_windows() {
        assert!(!interview_loopback_status());
    }

    #[test]
    fn test_loopback_controller_start_failure_leaves_running_false() {
        let mock = Arc::new(MockLoopbackDevice::default());
        mock.fail_on_start.store(true, Ordering::SeqCst);
        let controller = LoopbackController::new(Box::new(Arc::clone(&mock)));

        assert!(!controller.is_running());
        assert_eq!(controller.current_device(), None);

        let res = controller.start(Some("device-broken".to_string()));
        assert!(res.is_err());
        assert_eq!(res.unwrap_err(), "mock device initialization failed");

        // running MUST be false, current_device MUST be None
        assert!(!controller.is_running());
        assert_eq!(controller.current_device(), None);
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 1);

        // After failure, starting again with a working device succeeds
        mock.fail_on_start.store(false, Ordering::SeqCst);
        assert!(controller.start(Some("device-ok".to_string())).is_ok());
        assert!(controller.is_running());
        assert_eq!(controller.current_device(), Some("device-ok".to_string()));
        assert_eq!(mock.start_count.load(Ordering::SeqCst), 2);

        assert!(controller.stop().is_ok());
        assert!(!controller.is_running());
    }
}
