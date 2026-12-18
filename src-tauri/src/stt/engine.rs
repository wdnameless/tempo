// src-tauri/src/stt/engine.rs
// Manages local Whisper model inference with transcribe-cpp, lazy load, cancel token, and idle unloading.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use transcribe_cpp::{
    Backend, CancelToken, Model, ModelOptions, RunExtension, RunOptions, Session, Task,
    WhisperRunOptions,
};

pub const DEFAULT_IDLE_UNLOAD_SECS: u64 = 60;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TranscribeOptions {
    pub language: Option<String>,
    pub translate_to_english: bool,
    pub custom_words: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedModel {
    pub path: PathBuf,
    pub engine: String,
    pub location: String, // "ram" | "vram" | "auto"
}

/// Builds transcribe-cpp [`RunOptions`] from high-level speech configuration.
///
/// Maps:
/// - `language`: `None` or `"auto"` -> `None` (autodetect); otherwise `Some(code)`
/// - `translate_to_english`: sets `task = Task::Translate` and `target_language = Some("en")`
/// - `custom_words`: formats into `WhisperRunOptions.initial_prompt` decode bias
pub fn build_run_options(opts: &TranscribeOptions) -> RunOptions {
    let language = opts.language.as_deref().and_then(|l| {
        let trimmed = l.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
            None
        } else {
            // Keep the caller's casing. Lower-casing "ru-RU" to "ru-ru" made the
            // streaming API reject the session ("unsupported language"), so live
            // text never appeared while batch transcription worked.
            Some(trimmed.to_string())
        }
    });

    let joined_words = opts.custom_words.join(", ");
    let family = if joined_words.trim().is_empty() {
        None
    } else {
        Some(RunExtension::Whisper(WhisperRunOptions {
            initial_prompt: Some(joined_words),
            ..Default::default()
        }))
    };

    RunOptions {
        language,
        task: if opts.translate_to_english {
            Task::Translate
        } else {
            Task::Transcribe
        },
        target_language: opts.translate_to_english.then(|| "en".to_string()),
        family,
        ..Default::default()
    }
}

/// Handy parity (`cpp_translation_task`): downgrade Translate to Transcribe
/// unless the model advertises `supports_translate` and the source is not
/// English. Sending Translate blindly makes models reject the run.
pub fn gate_translate_task(run_options: &mut RunOptions, supports_translate: bool) {
    let wants_translate = run_options.target_language.as_deref() == Some("en");
    let source_is_en = run_options.language.as_deref().is_some_and(|l| {
        l.eq_ignore_ascii_case("en") || l.to_ascii_lowercase().starts_with("en-")
    });
    if wants_translate && (!supports_translate || source_is_en) {
        run_options.task = Task::Transcribe;
        run_options.target_language = None;
    }
}

pub struct EngineManager {
    inner: Mutex<EngineState>,
    pub router: Arc<crate::stt::streaming::StreamRouter>,
    accel_cache: Arc<std::sync::RwLock<(String, Option<String>)>>,
}
pub type WhisperEngine = EngineManager;

struct EngineState {
    loaded_model_path: Option<PathBuf>,
    loaded_engine: Option<String>,
    accelerator: String,
    gpu_device: Option<String>,
    model: Option<Arc<Model>>,
    session: Option<Session>,
    onnx_model: Option<Box<dyn transcribe_rs::SpeechModel + Send>>,
    last_used: Instant,
    active_cancel: Option<CancelToken>,
}
impl Default for EngineManager {
    fn default() -> Self {
        Self::new()
    }
}

impl EngineManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(EngineState {
                loaded_model_path: None,
                loaded_engine: None,
                accelerator: "auto".to_string(),
                gpu_device: None,
                model: None,
                session: None,
                onnx_model: None,
                last_used: Instant::now(),
                active_cancel: None,
            }),
            router: Arc::new(crate::stt::streaming::StreamRouter::new()),
            accel_cache: Arc::new(std::sync::RwLock::new(("auto".to_string(), None))),
        }
    }

    /// Configures the compute accelerator and GPU device preference.
    /// If the configuration changed, unloads any previously loaded model so
    /// the new backend applies to the next transcript.
    pub async fn configure(&self, accelerator: &str, gpu_device: Option<&str>) {
        let mut state = self.inner.lock().await;
        let new_accel = if accelerator.trim().is_empty() {
            "auto"
        } else {
            accelerator.trim()
        };
        let new_gpu = gpu_device.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

        let changed = state.accelerator != new_accel || state.gpu_device != new_gpu;
        if changed {
            state.accelerator = new_accel.to_string();
            state.gpu_device = new_gpu.clone();
            state.session = None;
            state.model = None;
            state.onnx_model = None;
            state.loaded_model_path = None;
            state.loaded_engine = None;
        }
        if let Ok(mut cache) = self.accel_cache.write() {
            *cache = (new_accel.to_string(), new_gpu);
        }
    }

    /// Cached-model predicate: same path, a transcribe-cpp-family engine
    /// (`transcribecpp`/`whisper`), and an `Arc<Model>` actually present.
    /// Pure so the reuse decision is unit-testable without a 751 MB model.
    /// Returns the cached `Arc<Model>` without touching disk when the same
    /// model is already loaded; otherwise loads once and caches it.
    /// `model_unload_secs = 0` therefore keeps streaming off disk entirely.
    pub async fn get_or_load_transcribe_cpp_model(
        &self,
        model_path: &Path,
    ) -> Result<Arc<Model>, String> {
        let mut state = self.inner.lock().await;
        if cached_transcribecpp_model_matches(
            state.loaded_model_path.as_deref(),
            state.loaded_engine.as_deref(),
            state.model.is_some(),
            model_path,
        ) {
            state.last_used = Instant::now();
            return Ok(Arc::clone(state.model.as_ref().expect("predicate checked Some")));
        }

        let path_str = model_path
            .to_str()
            .ok_or_else(|| "Invalid model path characters".to_string())?;
        let (backend, device) = match state.accelerator.to_ascii_lowercase().as_str() {
            "cpu" => (Backend::Cpu, None),
            "gpu" => {
                let dev = crate::stt::accel::resolve_gpu_device(state.gpu_device.as_deref());
                (Backend::Auto, dev)
            }
            _ => (Backend::Auto, None),
        };
        let model = Model::load_with(
            path_str,
            &ModelOptions {
                backend,
                device,
                ..Default::default()
            },
        )
            .map_err(|e| format!("Failed to load transcribe-cpp model: {e}"))?;
        let arc_model = Arc::new(model);
        state.session = None;
        state.onnx_model = None;
        state.loaded_model_path = Some(model_path.to_path_buf());
        state.loaded_engine = Some("transcribecpp".to_string());
        state.model = Some(Arc::clone(&arc_model));
        state.last_used = Instant::now();
        Ok(arc_model)
    }

    /// Blocking wrapper for bare threads (`run_stream_worker`): drives
    /// [`Self::get_or_load_transcribe_cpp_model`] on a fresh current-thread
    /// runtime. MUST NOT be called from an async task — use the async fn.
    pub fn get_cached_transcribe_cpp_model_blocking(
        &self,
        model_path: &Path,
    ) -> Result<Arc<Model>, String> {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.block_on(async move { self.get_or_load_transcribe_cpp_model(model_path).await })
        } else {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("Failed to build runtime: {e}"))?;
            rt.block_on(async move { self.get_or_load_transcribe_cpp_model(model_path).await })
        }
    }

    /// Releases any loaded model session to keep idle CPU/RAM footprint minimal (R46).
    pub async fn unload(&self) {
        let mut state = self.inner.lock().await;
        state.session = None;
        state.model = None;
        state.onnx_model = None;
        state.loaded_model_path = None;
        state.loaded_engine = None;
    }

    /// Transcribes 16 kHz mono f32 samples using the specified engine and model path.
    pub async fn transcribe_samples(
        &self,
        engine: &str,
        model_path: PathBuf,
        pcm: &[f32],
        options: &RunOptions,
    ) -> Result<String, String> {
        let norm_engine = engine.trim().to_ascii_lowercase();
        if norm_engine == "whisper" {
            self.transcribe_transcribe_cpp("whisper", model_path, pcm, options).await
        } else if norm_engine == "transcribecpp" || norm_engine == "transcribe-cpp" {
            self.transcribe_transcribe_cpp("transcribecpp", model_path, pcm, options).await
        } else {
            self.transcribe_onnx(&norm_engine, model_path, pcm, options).await
        }
    }

    async fn transcribe_transcribe_cpp(
        &self,
        engine_name: &str,
        model_path: PathBuf,
        pcm: &[f32],
        options: &RunOptions,
    ) -> Result<String, String> {
        let label = if engine_name == "whisper" {
            "Whisper"
        } else {
            "transcribe-cpp"
        };

        if engine_name != "whisper" && !model_path.is_file() {
            return Err(format!("Model file not found: {}", model_path.display()));
        }

        let (cancel_token, session, model_arch) = {
            let mut state = self.inner.lock().await;

            // Check if model path/engine changed or model is absent.
            let need_reload = match (&state.loaded_model_path, &state.loaded_engine, &state.model) {
                (Some(p), Some(e), Some(_)) => p != &model_path || e != engine_name,
                _ => true,
            };

            if need_reload {
                state.session = None;
                state.model = None;
                state.onnx_model = None;

                let path_str = model_path
                    .to_str()
                    .ok_or_else(|| "Invalid model path characters".to_string())?;

                let (backend, device) = match state.accelerator.to_ascii_lowercase().as_str() {
                    "cpu" => (Backend::Cpu, None),
                    "gpu" => {
                        let dev = crate::stt::accel::resolve_gpu_device(state.gpu_device.as_deref());
                        (Backend::Auto, dev)
                    }
                    _ => (Backend::Auto, None),
                };

                let model_options = ModelOptions {
                    backend,
                    device,
                    ..Default::default()
                };
                let model = Model::load_with(path_str, &model_options)
                    .map_err(|e| format!("Failed to load {label} model: {e}"))?;
                let arc_model = Arc::new(model);
                let session = arc_model
                    .session()
                    .map_err(|e| format!("Failed to create {label} session: {e}"))?;

                state.model = Some(arc_model);
                state.session = Some(session);
                state.loaded_model_path = Some(model_path.clone());
                state.loaded_engine = Some(engine_name.to_string());
            } else if state.session.is_none() {
                // `get_or_load_transcribe_cpp_model` (streaming path) caches `state.model`
                // with `state.session = None`. Rebuild a fresh session on demand instead of
                // failing batch fallback with "Session missing".
                let arc_model = state
                    .model
                    .as_ref()
                    .ok_or_else(|| format!("Cached {label} model missing"))?;
                let session = arc_model
                    .session()
                    .map_err(|e| format!("Failed to create {label} session: {e}"))?;
                state.session = Some(session);
            }

            state.last_used = Instant::now();
            let cancel = CancelToken::new();
            state.active_cancel = Some(cancel.clone());

            let arch = state.model.as_ref().map(|m| m.arch()).unwrap_or_default();

            // Take session out temporarily for run
            let session = state.session.take().ok_or_else(|| "Session missing".to_string())?;
            (cancel, session, arch)
        };

        let pcm_vec = pcm.to_vec();
        let cancel_clone = cancel_token.clone();
        let mut run_options = options.clone();
        if model_arch != "whisper" {
            if let Some(RunExtension::Whisper(_)) = &run_options.family {
                run_options.family = None;
            }
        }

        // Reconcile language with model capabilities if specified.
        let model_caps = session.model().capabilities().ok();
        gate_translate_task(
            &mut run_options,
            model_caps.as_ref().is_some_and(|c| c.supports_translate),
        );
        if let Some(lang) = &run_options.language {
            if let Some(caps) = model_caps.as_ref() {
                if !caps.languages.is_empty() {
                    let trimmed = lang.trim();
                    let exact = caps.languages.iter().find(|l| l.eq_ignore_ascii_case(trimmed));
                    if let Some(matched) = exact {
                        run_options.language = Some(matched.clone());
                    } else {
                        let base = trimmed.split(&['-', '_'][..]).next().unwrap_or(trimmed);
                        let prefix_match = caps.languages.iter().find(|l| {
                            let l_base = l.split(&['-', '_'][..]).next().unwrap_or(l.as_str());
                            l_base.eq_ignore_ascii_case(base)
                        });
                        if let Some(matched) = prefix_match {
                            run_options.language = Some(matched.clone());
                        } else if caps.supports_language_detect {
                            run_options.language = None;
                        } else {
                            // Handy parity: no detect + unusable intent → concrete
                            // language (prefer English), never hand the engine junk.
                            let en = caps
                                .languages
                                .iter()
                                .find(|l| {
                                    l.split(&['-', '_'][..])
                                        .next()
                                        .is_some_and(|b| b.eq_ignore_ascii_case("en"))
                                });
                            if let Some(matched) = en.or_else(|| caps.languages.first()) {
                                run_options.language = Some(matched.clone());
                            }
                        }
                    }
                }
            }
        }

        // Run transcription on blocking thread pool
        let run_res = tokio::task::spawn_blocking(move || {
            let mut sess = session;
            sess.set_cancel_token(&cancel_clone);
            let result = sess.run(&pcm_vec, &run_options);
            (sess, result)
        })
        .await
        .map_err(|e| format!("Transcription task panicked: {e}"))?;

        let (returned_session, result) = run_res;

        // Restore session
        {
            let mut state = self.inner.lock().await;
            state.session = Some(returned_session);
            state.active_cancel = None;
            state.last_used = Instant::now();
        }

        match result {
            Ok(transcript) => Ok(transcript.text.trim().to_string()),
            Err(e) => {
                if cancel_token.is_cancelled() {
                    Err("cancelled".to_string())
                } else {
                    Err(format!("Transcription failed: {e}"))
                }
            }
        }
    }

    async fn transcribe_onnx(
        &self,
        engine: &str,
        model_path: PathBuf,
        pcm: &[f32],
        options: &RunOptions,
    ) -> Result<String, String> {
        let onnx_model = {
            let mut state = self.inner.lock().await;

            let need_reload = match (&state.loaded_model_path, &state.loaded_engine) {
                (Some(p), Some(e)) => p != &model_path || e != engine,
                _ => true,
            };

            if need_reload {
                state.session = None;
                state.model = None;
                state.onnx_model = None;

                match state.accelerator.to_ascii_lowercase().as_str() {
                    "cpu" => transcribe_rs::set_ort_accelerator(transcribe_rs::OrtAccelerator::CpuOnly),
                    _ => transcribe_rs::set_ort_accelerator(transcribe_rs::OrtAccelerator::Auto),
                }

                let loaded: Box<dyn transcribe_rs::SpeechModel + Send> = match engine {
                    "gigaam" => {
                        let m = transcribe_rs::onnx::gigaam::GigaAMModel::load(
                            &model_path,
                            &transcribe_rs::onnx::Quantization::Int8,
                        )
                        .map_err(|e| format!("Failed to load GigaAM model: {e}"))?;
                        Box::new(m)
                    }
                    "parakeet" => {
                        let m = transcribe_rs::onnx::parakeet::ParakeetModel::load(
                            &model_path,
                            &transcribe_rs::onnx::Quantization::Int8,
                        )
                        .map_err(|e| format!("Failed to load Parakeet model: {e}"))?;
                        Box::new(m)
                    }
                    "canary" => {
                        let m = transcribe_rs::onnx::canary::CanaryModel::load(
                            &model_path,
                            &transcribe_rs::onnx::Quantization::Int8,
                        )
                        .map_err(|e| format!("Failed to load Canary model: {e}"))?;
                        Box::new(m)
                    }
                    "sensevoice" => {
                        let m = transcribe_rs::onnx::sense_voice::SenseVoiceModel::load(
                            &model_path,
                            &transcribe_rs::onnx::Quantization::Int8,
                        )
                        .map_err(|e| format!("Failed to load SenseVoice model: {e}"))?;
                        Box::new(m)
                    }
                    "cohere" => {
                        let m = transcribe_rs::onnx::cohere::CohereModel::load(
                            &model_path,
                            &transcribe_rs::onnx::Quantization::Int8,
                        )
                        .map_err(|e| format!("Failed to load Cohere model: {e}"))?;
                        Box::new(m)
                    }
                    "moonshine" => {
                        if model_path.join("streaming_config.json").is_file()
                            || model_path.to_string_lossy().contains("streaming")
                        {
                            let m = transcribe_rs::onnx::moonshine::StreamingModel::load(
                                &model_path,
                                4,
                                &transcribe_rs::onnx::Quantization::default(),
                            )
                            .map_err(|e| format!("Failed to load Moonshine Streaming model: {e}"))?;
                            Box::new(m)
                        } else {
                            let m = transcribe_rs::onnx::moonshine::MoonshineModel::load(
                                &model_path,
                                transcribe_rs::onnx::moonshine::MoonshineVariant::Base,
                                &transcribe_rs::onnx::Quantization::default(),
                            )
                            .map_err(|e| format!("Failed to load Moonshine model: {e}"))?;
                            Box::new(m)
                        }
                    }
                    _ => return Err(format!("unknown_engine: Unsupported engine '{engine}'")),
                };

                state.onnx_model = Some(loaded);
                state.loaded_model_path = Some(model_path.clone());
                state.loaded_engine = Some(engine.to_string());
            }

            state.last_used = Instant::now();
            state.onnx_model.take().ok_or_else(|| "ONNX model missing".to_string())?
        };

        let pcm_vec = pcm.to_vec();
        let tr_opts = transcribe_rs::TranscribeOptions {
            language: options.language.clone(),
            translate: options.task == Task::Translate,
            leading_silence_ms: None,
            trailing_silence_ms: None,
        };

        let (returned_model, result) = tokio::task::spawn_blocking(move || {
            let mut m = onnx_model;
            let res = m.transcribe(&pcm_vec, &tr_opts);
            (m, res)
        })
        .await
        .map_err(|e| format!("ONNX task panicked: {e}"))?;

        {
            let mut state = self.inner.lock().await;
            state.onnx_model = Some(returned_model);
            state.last_used = Instant::now();
        }

        match result {
            Ok(res) => Ok(res.text.trim().to_string()),
            Err(e) => Err(format!("ONNX transcription failed: {e}")),
        }
    }

    /// Convenience wrapper using default [`RunOptions`].
    pub async fn transcribe_samples_default(
        &self,
        engine: &str,
        model_path: PathBuf,
        pcm: &[f32],
    ) -> Result<String, String> {
        self.transcribe_samples(engine, model_path, pcm, &RunOptions::default()).await
    }
    /// Cancels currently running transcription if any.
    pub async fn cancel_current(&self) {
        let state = self.inner.lock().await;
        if let Some(cancel) = &state.active_cancel {
            cancel.cancel();
        }
    }

    /// Returns true if a model is currently loaded in memory.
    pub async fn is_loaded(&self) -> bool {
        let state = self.inner.lock().await;
        state.loaded_model_path.is_some() || state.session.is_some() || state.model.is_some() || state.onnx_model.is_some()
    }

    /// Returns information about the currently loaded model in memory, if any.
    pub async fn loaded_model(&self) -> Option<LoadedModel> {
        let state = self.inner.lock().await;
        let path = state.loaded_model_path.clone()?;
        let engine = state.loaded_engine.clone().unwrap_or_default();
        let location = match state.accelerator.to_ascii_lowercase().as_str() {
            "cpu" => "ram",
            "gpu" => "vram",
            _ => "auto",
        }
        .to_string();
        Some(LoadedModel {
            path,
            engine,
            location,
        })
    }

    /// Background janitor check: if idle for > unload_secs, unloads the model.
    /// If unload_secs == 0, model is never unloaded on idle.
    pub async fn check_idle_timeout(&self, unload_secs: u64) {
        let mut state = self.inner.lock().await;
        let is_loaded = state.loaded_model_path.is_some()
            || state.session.is_some()
            || state.model.is_some()
            || state.onnx_model.is_some();
        let is_active = state.active_cancel.is_some();
        if should_unload_on_idle(
            is_loaded,
            is_active,
            state.last_used,
            Instant::now(),
            unload_secs,
        ) {
            state.session = None;
            state.model = None;
            state.onnx_model = None;
            state.loaded_model_path = None;
            state.loaded_engine = None;
        }
    }

    /// True while a local STT transcription is actively executing on CPU/GPU.
    pub async fn is_busy(&self) -> bool {
        let state = self.inner.lock().await;
        state.active_cancel.is_some()
    }

    /// Immediately unloads any cached STT model from RAM/VRAM when no
    /// transcription is in flight (e.g. when a Gemini Live voice session starts).
    /// Returns true if a loaded model was released.
    pub async fn unload_if_idle(&self) -> bool {
        let mut state = self.inner.lock().await;
        if state.active_cancel.is_some() {
            return false;
        }
        let is_loaded = state.loaded_model_path.is_some()
            || state.session.is_some()
            || state.model.is_some()
            || state.onnx_model.is_some();
        if !is_loaded {
            return false;
        }
        state.session = None;
        state.model = None;
        state.onnx_model = None;
        state.loaded_model_path = None;
        state.loaded_engine = None;
        true
    }
    /// Returns the cached accelerator preference and GPU device synchronously.
    pub fn get_accelerator(&self) -> (String, Option<String>) {
        if let Ok(guard) = self.accel_cache.read() {
            guard.clone()
        } else {
            ("auto".to_string(), None)
        }
    }

    /// Access the associated stream router.
    pub fn router(&self) -> Arc<crate::stt::streaming::StreamRouter> {
        Arc::clone(&self.router)
    }

    /// Checks if the model at `model_path` supports streaming speech-to-text.
    /// Returns `Ok(false)` for non-streaming models or invalid formats without failing.
    pub async fn stream_begin(&self, model_path: PathBuf, _opts: &RunOptions) -> Result<bool, String> {
        if !model_path.is_file() {
            return Ok(false);
        }

        // Check if model already loaded in memory
        {
            let state = self.inner.lock().await;
            if let (Some(loaded_path), Some(model)) = (&state.loaded_model_path, &state.model) {
                if loaded_path == &model_path {
                    return Ok(model.capabilities().map(|c| c.supports_streaming).unwrap_or(false));
                }
            }
        }

        // Reuse (and populate) the cache instead of loading-and-discarding:
        // the probe used to reload the full model only to throw it away, then
        // the stream worker loaded it yet again.
        match self.get_or_load_transcribe_cpp_model(&model_path).await {
            Ok(m) => Ok(m.capabilities().map(|c| c.supports_streaming).unwrap_or(false)),
            Err(_) => Ok(false),
        }
    }

    /// Feeds PCM to the streaming router.
    pub fn stream_feed(&self, pcm: &[f32]) -> Option<transcribe_cpp::StreamText> {
        self.router.feed(pcm);
        None
    }

    /// Finalizes the streaming session and returns the transcribed text.
    pub async fn stream_finalize(&self) -> Option<String> {
        self.router.finalize()
    }
}

/// True when the cached model may serve `wanted`: same path, engine in the
/// transcribe-cpp family, and an `Arc<Model>` present.
pub fn cached_transcribecpp_model_matches(
    loaded_path: Option<&Path>,
    loaded_engine: Option<&str>,
    has_model: bool,
    wanted: &Path,
) -> bool {
    has_model
        && loaded_path == Some(wanted)
        && matches!(loaded_engine, Some("transcribecpp" | "whisper"))
}

/// Returns true if the engine should unload the model given its idle state and timeout setting.
pub fn should_unload_on_idle(
    is_loaded: bool,
    is_active: bool,
    last_used: Instant,
    now: Instant,
    unload_secs: u64,
) -> bool {
    if unload_secs == 0 || !is_loaded || is_active {
        return false;
    }
    now.saturating_duration_since(last_used) > Duration::from_secs(unload_secs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_run_options_language_mapping() {
        // None -> autodetect
        let ro = build_run_options(&TranscribeOptions::default());
        assert_eq!(ro.language, None);
        assert_eq!(ro.target_language, None);
        assert_eq!(ro.task, Task::Transcribe);

        // "auto" -> None
        let ro_auto = build_run_options(&TranscribeOptions {
            language: Some("auto".to_string()),
            translate_to_english: false,
            custom_words: Vec::new(),
        });
        assert_eq!(ro_auto.language, None);

        // "ru" -> Some("ru")
        let ro_ru = build_run_options(&TranscribeOptions {
            language: Some("ru".to_string()),
            translate_to_english: false,
            custom_words: Vec::new(),
        });
        assert_eq!(ro_ru.language, Some("ru".to_string()));
        assert_eq!(ro_ru.task, Task::Transcribe);
    }

    #[test]
    fn test_build_run_options_translate_to_english() {
        let ro = build_run_options(&TranscribeOptions {
            language: Some("de".to_string()),
            translate_to_english: true,
            custom_words: Vec::new(),
        });
        assert_eq!(ro.language, Some("de".to_string()));
        assert_eq!(ro.task, Task::Translate);
        assert_eq!(ro.target_language, Some("en".to_string()));
    }

    #[test]
    fn test_gate_translate_downgrades_when_unsupported() {
        let mut ro = build_run_options(&TranscribeOptions {
            language: Some("de".to_string()),
            translate_to_english: true,
            custom_words: Vec::new(),
        });
        gate_translate_task(&mut ro, false);
        assert_eq!(ro.task, Task::Transcribe);
        assert_eq!(ro.target_language, None);
    }

    #[test]
    fn test_gate_translate_skips_english_source() {
        let mut ro = build_run_options(&TranscribeOptions {
            language: Some("en".to_string()),
            translate_to_english: true,
            custom_words: Vec::new(),
        });
        gate_translate_task(&mut ro, true);
        assert_eq!(ro.task, Task::Transcribe);
        assert_eq!(ro.target_language, None);
    }

    #[test]
    fn test_gate_translate_keeps_supported_non_english() {
        let mut ro = build_run_options(&TranscribeOptions {
            language: Some("de".to_string()),
            translate_to_english: true,
            custom_words: Vec::new(),
        });
        gate_translate_task(&mut ro, true);
        assert_eq!(ro.task, Task::Translate);
        assert_eq!(ro.target_language, Some("en".to_string()));
    }

    #[test]
    fn test_build_run_options_custom_words_initial_prompt() {
        let words = vec!["Tempo".to_string(), "Alarmer".to_string(), "Whisper".to_string()];
        let ro = build_run_options(&TranscribeOptions {
            language: None,
            translate_to_english: false,
            custom_words: words,
        });

        match ro.family {
            Some(RunExtension::Whisper(w)) => {
                assert_eq!(w.initial_prompt, Some("Tempo, Alarmer, Whisper".to_string()));
            }
            _ => panic!("Expected WhisperRunOptions extension"),
        }
    }

    impl EngineManager {
        async fn set_test_idle_state(&self, loaded: bool, active: bool, last_used: Instant) {
            let mut state = self.inner.lock().await;
            state.loaded_model_path = if loaded {
                Some(PathBuf::from("dummy.bin"))
            } else {
                None
            };
            state.active_cancel = if active {
                Some(CancelToken::new())
            } else {
                None
            };
            state.last_used = last_used;
        }
    }

    #[test]
    fn cached_model_matches_only_same_path_cpp_engine_with_model() {
        let wanted = PathBuf::from("nemotron.gguf");
        let loaded = Some(PathBuf::from("nemotron.gguf"));
        assert!(cached_transcribecpp_model_matches(
            loaded.as_deref(),
            Some("transcribecpp"),
            true,
            &wanted
        ));
        assert!(cached_transcribecpp_model_matches(
            loaded.as_deref(),
            Some("whisper"),
            true,
            &wanted
        ));
        assert!(!cached_transcribecpp_model_matches(
            loaded.as_deref(),
            Some("gigaam"),
            true,
            &wanted
        ));
        assert!(!cached_transcribecpp_model_matches(
            loaded.as_deref(),
            Some("transcribecpp"),
            false,
            &wanted
        ));
        assert!(!cached_transcribecpp_model_matches(
            Some(PathBuf::from("other.gguf").as_path()),
            Some("transcribecpp"),
            true,
            &wanted
        ));
        assert!(!cached_transcribecpp_model_matches(
            None,
            None,
            true,
            &wanted
        ));
    }

    #[tokio::test]
    async fn get_or_load_transcribecpp_model_errors_on_missing_file() {
        let engine = EngineManager::new();
        let res = engine
            .get_or_load_transcribe_cpp_model(&PathBuf::from("nonexistent-model.gguf"))
            .await;
        assert!(res.is_err(), "missing model must error, got ok");
        assert!(!engine.is_loaded().await);
    }

    #[test]
    fn test_should_unload_on_idle_decision() {
        let now = Instant::now();
        let t_recent = now - Duration::from_secs(10);
        let t_old = now - Duration::from_secs(100);

        // 1. Not loaded -> false
        assert!(!should_unload_on_idle(false, false, t_old, now, 60));

        // 2. Active cancel -> false
        assert!(!should_unload_on_idle(true, true, t_old, now, 60));

        // 3. unload_secs == 0 -> false
        assert!(!should_unload_on_idle(true, false, t_old, now, 0));

        // 4. Elapsed < unload_secs -> false
        assert!(!should_unload_on_idle(true, false, t_recent, now, 60));

        // 5. Elapsed == unload_secs -> false
        let t_exact = now - Duration::from_secs(60);
        assert!(!should_unload_on_idle(true, false, t_exact, now, 60));

        // 6. Elapsed > unload_secs -> true
        assert!(should_unload_on_idle(true, false, t_old, now, 60));
    }

    #[tokio::test]
    async fn test_check_idle_timeout_unloads_when_expired() {
        let engine = EngineManager::new();
        let t0 = Instant::now() - Duration::from_secs(100);
        engine.set_test_idle_state(true, false, t0).await;
        assert!(engine.is_loaded().await);

        // unload_secs = 60; elapsed = 100s -> should unload
        engine.check_idle_timeout(60).await;
        assert!(!engine.is_loaded().await);
    }

    #[tokio::test]
    async fn test_check_idle_timeout_retains_when_not_expired() {
        let engine = EngineManager::new();
        let t0 = Instant::now() - Duration::from_secs(30);
        engine.set_test_idle_state(true, false, t0).await;
        assert!(engine.is_loaded().await);

        // unload_secs = 60; elapsed = 30s -> should NOT unload
        engine.check_idle_timeout(60).await;
        assert!(engine.is_loaded().await);
    }

    #[tokio::test]
    async fn test_check_idle_timeout_retains_when_zero_secs() {
        let engine = EngineManager::new();
        let t0 = Instant::now() - Duration::from_secs(1000);
        engine.set_test_idle_state(true, false, t0).await;
        assert!(engine.is_loaded().await);

        // unload_secs = 0 (never unload) -> should NOT unload
        engine.check_idle_timeout(0).await;
        assert!(engine.is_loaded().await);
    }

    #[tokio::test]
    async fn test_check_idle_timeout_retains_when_active() {
        let engine = EngineManager::new();
        let t0 = Instant::now() - Duration::from_secs(100);
        engine.set_test_idle_state(true, true, t0).await;
        assert!(engine.is_loaded().await);

        // active transcription in flight -> should NOT unload
        engine.check_idle_timeout(60).await;
        assert!(engine.is_loaded().await);
    }

    #[tokio::test]
    async fn test_engine_dispatch_routes_by_engine_name() {
        let engine = EngineManager::new();
        let samples = vec![0.0f32; 1600];
        let options = RunOptions::default();

        // Whisper dispatch: routes to WhisperModel loader
        let whisper_res = engine
            .transcribe_samples("whisper", PathBuf::from("nonexistent-whisper.bin"), &samples, &options)
            .await;
        assert!(whisper_res.is_err());
        let whisper_err = whisper_res.unwrap_err();
        assert!(
            whisper_err.contains("Whisper"),
            "Expected whisper loader error, got: {whisper_err}"
        );

        // GigaAM dispatch: routes to GigaAM loader
        let giga_res = engine
            .transcribe_samples("gigaam", PathBuf::from("nonexistent-gigaam-dir"), &samples, &options)
            .await;
        assert!(giga_res.is_err());
        let giga_err = giga_res.unwrap_err();
        assert!(
            giga_err.contains("GigaAM"),
            "Expected gigaam loader error, got: {giga_err}"
        );

        // transcribecpp dispatch: routes to transcribe-cpp loader and gives clear error on missing file
        let tcpp_res = engine
            .transcribe_samples("transcribecpp", PathBuf::from("nonexistent-model.gguf"), &samples, &options)
            .await;
        assert!(tcpp_res.is_err());
        let tcpp_err = tcpp_res.unwrap_err();
        assert!(
            tcpp_err.contains("Model file not found"),
            "Expected clear missing file error, got: {tcpp_err}"
        );
    }

    #[tokio::test]
    async fn test_real_end_to_end_moonshine_load_and_transcribe() {
        use tempfile::tempdir;
        let dir = tempdir().unwrap();
        let archive_path = dir.path().join("moonshine-tiny-streaming-en.tar.gz");
        let model_dir = dir.path().join("moonshine-tiny-streaming-en");

        let client = reqwest::Client::new();
        let resp = client
            .get("https://blob.handy.computer/moonshine-tiny-streaming-en.tar.gz")
            .send()
            .await;
        let resp = match resp {
            Ok(r) if r.status().is_success() => r,
            _ => {
                eprintln!("Skipping end-to-end test: blob.handy.computer unavailable");
                return;
            }
        };

        let bytes = resp.bytes().await.expect("Failed to get model bytes");
        std::fs::write(&archive_path, &bytes).expect("Failed to write archive");

        crate::stt::models::extract_archive_safe(&archive_path, &model_dir)
            .expect("Extraction failed");
        crate::stt::models::verify_model_files(&model_dir, "moonshine")
            .expect("Model verification failed");
        std::fs::write(model_dir.join(".complete"), "ok").expect("Marker failed");

        // A voiced tone proves the engine loads and runs, but it is not speech:
        // the engine answers with an empty string, which is the honest result for
        // a signal with no words in it. Point TEMPO_TEST_WAV at a real recording
        // to check that the engine actually hears.
        let (pcm, expect_words) = match std::env::var("TEMPO_TEST_WAV") {
            Ok(path) if !path.is_empty() => {
                (read_wav_as_f32_mono(&std::path::PathBuf::from(&path)), true)
            }
            _ => {
                let sample_rate = 16000;
                let num_samples = (sample_rate as f64 * 1.5) as usize;
                let mut pcm = Vec::with_capacity(num_samples);
                for i in 0..num_samples {
                    let t = i as f64 / sample_rate as f64;
                    let pitch = 130.0;
                    let glottal = (2.0 * std::f64::consts::PI * pitch * t).sin();
                    let f1 = (2.0 * std::f64::consts::PI * 600.0 * t).sin() * 0.5;
                    let f2 = (2.0 * std::f64::consts::PI * 1700.0 * t).sin() * 0.3;
                    pcm.push((glottal * (f1 + f2) * 0.3) as f32);
                }
                (pcm, false)
            }
        };

        let engine = EngineManager::new();
        let res = engine
            .transcribe_samples("moonshine", model_dir, &pcm, &RunOptions::default())
            .await;
        assert!(res.is_ok(), "Transcription should succeed, got: {:?}", res);
        let text = res.unwrap();
        println!("Moonshine heard: {text:?}");
        if expect_words {
            assert!(
                !text.trim().is_empty(),
                "a real recording must produce words, not an empty string"
            );
        }
    }

    /// Reads a 16 kHz mono WAV into the f32 samples the engines take.
    fn read_wav_as_f32_mono(path: &std::path::Path) -> Vec<f32> {
        let mut reader = hound::WavReader::open(path).expect("test wav must open");
        let spec = reader.spec();
        assert_eq!(spec.channels, 1, "test wav must be mono");
        assert_eq!(spec.sample_rate, 16000, "test wav must be 16 kHz");
        let samples: Vec<f32> = match spec.sample_format {
            hound::SampleFormat::Int => reader
                .samples::<i16>()
                .map(|s| s.expect("sample") as f32 / i16::MAX as f32)
                .collect(),
            hound::SampleFormat::Float => reader.samples::<f32>().map(|s| s.expect("sample")).collect(),
        };
        samples
    }

    #[test]
    fn test_transcribecpp_engine_name_roundtrips_through_settings() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::migrations::migrate(&conn).expect("migration must succeed");
        crate::stt::pref_write(&conn, "tempo_speech_engine", &"transcribecpp".to_string()).unwrap();
        let read_engine = crate::stt::pref_read_string(
            &conn,
            "tempo_speech_engine",
            Some("alarmer_speech_engine"),
            "local",
        );
        assert_eq!(read_engine, "transcribecpp");
    }

    #[tokio::test]
    async fn test_unload_if_idle_and_busy_guard() {
        let engine = EngineManager::new();
        assert!(!engine.is_busy().await);
        // Nothing loaded yet -> false
        assert!(!engine.unload_if_idle().await);

        // Simulate a loaded idle model path
        {
            let mut st = engine.inner.lock().await;
            st.loaded_model_path = Some(PathBuf::from("whisper-large.bin"));
            st.loaded_engine = Some("whisper".to_string());
        }
        assert!(engine.loaded_model().await.is_some());
        // Unload succeeds when idle
        assert!(engine.unload_if_idle().await);
        assert!(engine.loaded_model().await.is_none());

        // Simulate an active transcription -> unload_if_idle must refuse and is_busy must be true
        {
            let mut st = engine.inner.lock().await;
            st.loaded_model_path = Some(PathBuf::from("whisper-large.bin"));
            st.active_cancel = Some(CancelToken::new());
        }
        assert!(engine.is_busy().await);
        assert!(!engine.unload_if_idle().await);
        assert!(engine.loaded_model().await.is_some());
    }

    #[tokio::test]
    async fn test_real_nemotron_transcription() {
        let nemotron_path = PathBuf::from(r"C:\Users\Administrator\.cache\huggingface\hub\models--handy-computer--nemotron-3.5-asr-streaming-0.6b-gguf\snapshots\6d44e540bc31b0de1dbe174a3cea87f53a7f22fb\nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf");
        if !nemotron_path.is_file() {
            eprintln!("Skipping test_real_nemotron_transcription: model file not found");
            return;
        }

        let wav_path = PathBuf::from(r"D:\WORK\Alarmer\.tmp\ru16k.wav");
        if !wav_path.is_file() {
            eprintln!("Skipping test_real_nemotron_transcription: ru16k.wav not found");
            return;
        }

        let pcm = read_wav_as_f32_mono(&wav_path);
        let raw_m = Model::load(&nemotron_path).expect("load raw model");
        println!("Nemotron arch: {:?}", raw_m.arch());
        println!("Nemotron variant: {:?}", raw_m.variant());
        let caps = raw_m.capabilities();
        println!("Nemotron caps: {:?}", caps);

        let engine = EngineManager::new();
        let opts = RunOptions {
            language: Some("ru".to_string()),
            ..Default::default()
        };
        let res = engine
            .transcribe_samples("transcribecpp", nemotron_path, &pcm, &opts)
            .await;
        println!("Nemotron transcription result: {res:?}");
        assert!(res.is_ok(), "Nemotron transcription failed: {res:?}");
        let text = res.unwrap();
        println!("Nemotron text: {text:?}");
        assert!(!text.trim().is_empty(), "Transcribed text should not be empty");
    }

    #[tokio::test]
    async fn test_real_parakeet_ultra_transcription_if_present() {
        let model_path = PathBuf::from(r"D:\progg\Tempo\data\models\parakeet-ultra-Q8_0.gguf");
        let wav_path = PathBuf::from(r"D:\progg\Tempo\data\stt-audio\7f623266-b28e-40af-be9e-1319d80f3b6d.wav");
        if !model_path.is_file() || !wav_path.is_file() {
            return;
        }
        let pcm = read_wav_as_f32_mono(&wav_path);
        let engine = EngineManager::new();
        let opts = RunOptions {
            language: Some("ru".to_string()),
            ..Default::default()
        };
        let res = engine
            .transcribe_samples("transcribecpp", model_path, &pcm, &opts)
            .await;
        println!("Parakeet Ultra result: {res:?}");
        assert!(res.is_ok(), "Parakeet Ultra transcription failed: {res:?}");
        assert!(!res.unwrap().trim().is_empty(), "Parakeet Ultra returned empty text");
    }
}
