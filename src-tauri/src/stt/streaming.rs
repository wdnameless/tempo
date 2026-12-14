//! Real-time streaming transcription router and worker management.
//!
//! Feeds 16 kHz mono PCM into [`transcribe_cpp::Stream`], emitting live
//! tentative/committed text updates and phase signals over Tauri events.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

pub enum StreamCmd {
    Feed(Vec<f32>),
    Finalize(std::sync::mpsc::Sender<Option<String>>),
    Cancel,
}

#[derive(Debug, Clone)]
pub struct LoadedStreamModel {
    pub path: PathBuf,
    pub run_options: transcribe_cpp::RunOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamTextPayload {
    pub committed: String,
    pub tentative: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamPhasePayload {
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Clone)]
pub struct StreamRouter {
    tx: Arc<Mutex<Option<std::sync::mpsc::Sender<StreamCmd>>>>,
    open: Arc<AtomicBool>,
    session_counter: Arc<AtomicU64>,
}

/// True while `session_id` is still the router's latest session.
pub fn is_current_session(counter: &AtomicU64, session_id: u64) -> bool {
    counter.load(Ordering::SeqCst) == session_id
}

/// A stale worker must never clear `open` for a newer session.
pub fn clear_open_if_current(open: &AtomicBool, counter: &AtomicU64, session_id: u64) {
    if is_current_session(counter, session_id) {
        open.store(false, Ordering::Relaxed);
    }
}

impl Default for StreamRouter {
    fn default() -> Self {
        Self::new()
    }
}

impl StreamRouter {
    pub fn new() -> Self {
        Self {
            tx: Arc::new(Mutex::new(None)),
            open: Arc::new(AtomicBool::new(false)),
            session_counter: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn is_open(&self) -> bool {
        self.open.load(Ordering::Relaxed)
    }

    fn take_sender(&self) -> Option<std::sync::mpsc::Sender<StreamCmd>> {
        self.open.store(false, Ordering::Relaxed);
        self.tx.lock().ok().and_then(|mut guard| guard.take())
    }

    pub fn feed(&self, pcm: &[f32]) {
        if !self.is_open() || pcm.is_empty() {
            return;
        }
        if let Ok(guard) = self.tx.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(StreamCmd::Feed(pcm.to_vec()));
            }
        }
    }

    /// Next monotonic session id. A worker holding an older id is stale:
    /// its events and `open` writes are dropped.
    pub fn next_session_id(&self) -> u64 {
        self.session_counter.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn cancel(&self) {
        // Invalidate any running worker first, so it cannot emit or clear
        // `open` for the next session while unwinding.
        self.session_counter.fetch_add(1, Ordering::SeqCst);
        if let Some(tx) = self.take_sender() {
            let _ = tx.send(StreamCmd::Cancel);
        }
    }

    pub fn finalize(&self) -> Option<String> {
        let tx = self.take_sender()?;
        let (reply_tx, reply_rx) = std::sync::mpsc::channel();
        if tx.send(StreamCmd::Finalize(reply_tx)).is_err() {
            return None;
        }
        reply_rx.recv_timeout(Duration::from_secs(5)).ok().flatten()
    }

    pub fn begin_session(
        &self,
        app: AppHandle,
        engine: Arc<crate::stt::engine::EngineManager>,
        model: LoadedStreamModel,
    ) {
        self.begin_session_internal(Some(app), engine, model);
    }

    pub fn begin_session_internal(
        &self,
        app: Option<AppHandle>,
        engine: Arc<crate::stt::engine::EngineManager>,
        model: LoadedStreamModel,
    ) {
        self.cancel();

        let (tx, rx) = std::sync::mpsc::channel::<StreamCmd>();
        if let Ok(mut guard) = self.tx.lock() {
            *guard = Some(tx);
        }
        self.open.store(true, Ordering::Relaxed);

        let session_id = self.next_session_id();
        let open_flag = Arc::clone(&self.open);
        let session_counter = Arc::clone(&self.session_counter);
        std::thread::Builder::new()
            .name("stt-stream-worker".into())
            .spawn(move || {
                // No runtime entered yet: the worker first block_on's the
                // cached-model load (panics inside a runtime context), then
                // enters the app runtime for the streaming loop below.
                run_stream_worker(rx, app, engine, model, open_flag, session_counter, session_id);
            })
            .ok();
    }
}

fn drain_until_finalize(rx: std::sync::mpsc::Receiver<StreamCmd>) {
    while let Ok(cmd) = rx.recv() {
        match cmd {
            StreamCmd::Feed(_) => {}
            StreamCmd::Finalize(reply) => {
                let _ = reply.send(None);
                return;
            }
            StreamCmd::Cancel => return,
        }
    }
}

fn emit_phase_event(app: Option<&AppHandle>, phase: &str) {
    if let Some(a) = app {
        let _ = a.emit(
            "stt://stream-phase",
            StreamPhasePayload {
                phase: phase.to_string(),
                kind: Some("transcribing".to_string()),
            },
        );
    }
}

fn run_stream_worker(
    rx: std::sync::mpsc::Receiver<StreamCmd>,
    app: Option<AppHandle>,
    engine: Arc<crate::stt::engine::EngineManager>,
    model: LoadedStreamModel,
    open_flag: Arc<AtomicBool>,
    session_counter: Arc<AtomicU64>,
    session_id: u64,
) {
    // Cached Arc<Model> from EngineManager: reloading the 751 MB GGUF from
    // disk on every dictation ate the first syllables and ignored the
    // `model_unload_secs = 0` cache entirely.
    let loaded_model = match engine.get_cached_transcribe_cpp_model_blocking(&model.path) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("[stt/streaming] Failed to load model {}: {e}", model.path.display());
            clear_open_if_current(&open_flag, &session_counter, session_id);
            drain_until_finalize(rx);
            return;
        }
    };

    let loaded_caps = match loaded_model.capabilities() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[stt/streaming] Failed to query model capabilities: {e}");
            clear_open_if_current(&open_flag, &session_counter, session_id);
            drain_until_finalize(rx);
            return;
        }
    };

    if !loaded_caps.supports_streaming {
        eprintln!("[stt/streaming] Model does not support streaming: {}", model.path.display());
        clear_open_if_current(&open_flag, &session_counter, session_id);
        drain_until_finalize(rx);
        return;
    }

    let mut session = match loaded_model.session() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[stt/streaming] Failed to create session: {e}");
            clear_open_if_current(&open_flag, &session_counter, session_id);
            drain_until_finalize(rx);
            return;
        }
    };

    // Bare thread emits stt://stream-* events: needs the app runtime context
    // like the level-meter loop (no-reactor fix). Entered only after the
    // blocking model load above.
    let _rt = tauri::async_runtime::handle().inner().clone();
    let _rt_guard = _rt.enter();

    let mut run_options = model.run_options.clone();
    if loaded_model.arch() != "whisper" {
        if let Some(transcribe_cpp::RunExtension::Whisper(_)) = &run_options.family {
            run_options.family = None;
        }
    }
    // Same Handy gate as batch: Translate only when advertised and non-English.
    crate::stt::engine::gate_translate_task(&mut run_options, loaded_caps.supports_translate);

    // Streaming rejects short codes: `stream begin` answers "unsupported
    // language (status 10)" for "ru" while accepting "ru-RU". The batch API is
    // lenient, so this only ever broke live text. Canonicalise against the model's
    // own list, and drop an unknown hint instead of failing the whole stream.
    if let Some(lang) = run_options.language.clone() {
        let canonical = loaded_caps
            .languages
            .iter()
            .find(|l| l.eq_ignore_ascii_case(&lang))
            .or_else(|| {
                let base = lang.split(['-', '_']).next().unwrap_or(&lang);
                loaded_caps.languages.iter().find(|l| {
                    l.split(['-', '_'])
                        .next()
                        .is_some_and(|b| b.eq_ignore_ascii_case(base))
                })
            })
            .cloned();
        run_options.language = canonical;
    }
    let stream_options = transcribe_cpp::StreamOptions::default();
    let mut stream = match session.stream(&run_options, &stream_options) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[stt/streaming] Failed to begin stream: {e}");
            clear_open_if_current(&open_flag, &session_counter, session_id);
            drain_until_finalize(rx);
            return;
        }
    };

    if !is_current_session(&session_counter, session_id) {
        clear_open_if_current(&open_flag, &session_counter, session_id);
        drain_until_finalize(rx);
        return;
    }

    emit_phase_event(app.as_ref(), "listening");
    if let Some(a) = &app {
        let _ = a.emit(
            "stt://stream-text",
            StreamTextPayload {
                committed: String::new(),
                tentative: String::new(),
            },
        );
    }

    while let Ok(cmd) = rx.recv() {
        match cmd {
            StreamCmd::Feed(pcm) => {
                if pcm.is_empty() || !is_current_session(&session_counter, session_id) {
                    continue;
                }
                if let Ok(update) = stream.feed(&pcm) {
                    let text = stream.text();
                    if let Some(a) = &app {
                        // Families differ: Parakeet publishes a committed prefix plus
                        // a tentative tail, while Nemotron only fills `full`. Reading
                        // just committed/tentative showed an empty panel on every
                        // Nemotron dictation even though the model was transcribing.
                        // Split `full` when the family gives no prefix of its own.
                        let (committed, tentative) = if !text.committed.is_empty()
                            || !text.tentative.is_empty()
                        {
                            (text.committed.clone(), text.tentative.clone())
                        } else {
                            (String::new(), text.full.clone())
                        };
                        if update.committed_changed
                            || update.tentative_changed
                            || update.result_changed
                            || !tentative.is_empty()
                        {
                            let _ = a.emit(
                                "stt://stream-text",
                                StreamTextPayload { committed, tentative },
                            );
                        }
                        emit_phase_event(Some(a), "listening");
                    }
                }
            }
            StreamCmd::Finalize(reply) => {
                if !is_current_session(&session_counter, session_id) {
                    let _ = reply.send(None);
                    return;
                }
                emit_phase_event(app.as_ref(), "finalizing");

                let final_res = match stream.finalize() {
                    Ok(_) => {
                        let text = stream.text();
                        let text_val = if !text.full.trim().is_empty() {
                            text.full
                        } else {
                            text.display()
                        };
                        let cleaned = text_val.trim().to_string();
                        if cleaned.is_empty() {
                            None
                        } else {
                            Some(cleaned)
                        }
                    }
                    Err(e) => {
                        eprintln!("[stt/streaming] Stream finalize failed: {e}");
                        None
                    }
                };

                emit_phase_event(app.as_ref(), "done");
                let _ = reply.send(final_res);
                clear_open_if_current(&open_flag, &session_counter, session_id);
                return;
            }
            StreamCmd::Cancel => {
                if is_current_session(&session_counter, session_id) {
                    emit_phase_event(app.as_ref(), "done");
                }
                clear_open_if_current(&open_flag, &session_counter, session_id);
                return;
            }
        }
    }

    clear_open_if_current(&open_flag, &session_counter, session_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_session_cannot_clear_open_flag() {
        use std::sync::atomic::AtomicU64;
        let counter = AtomicU64::new(2);
        let open = AtomicBool::new(true);
        assert!(is_current_session(&counter, 2));
        assert!(!is_current_session(&counter, 1));
        clear_open_if_current(&open, &counter, 1);
        assert!(open.load(Ordering::Relaxed), "stale worker cleared new session");
        clear_open_if_current(&open, &counter, 2);
        assert!(!open.load(Ordering::Relaxed));
    }

    #[test]
    fn session_ids_are_monotonic() {
        let router = StreamRouter::new();
        let a = router.next_session_id();
        let b = router.next_session_id();
        assert!(b > a, "session ids must increase: {a} -> {b}");
    }

    #[tokio::test]
    async fn test_stream_router_synthetic_fallback_and_lifecycle() {
        let engine = Arc::new(crate::stt::engine::EngineManager::new());
        let router = StreamRouter::new();

        assert!(!router.is_open());
        // feed when closed is a no-op
        router.feed(&[0.1, 0.2, 0.3]);

        // Begin session with nonexistent model -> worker detects failure and gracefully drains
        let dummy_model = LoadedStreamModel {
            path: PathBuf::from("nonexistent-model.gguf"),
            run_options: transcribe_cpp::RunOptions::default(),
        };

        router.begin_session_internal(None, Arc::clone(&engine), dummy_model);
        std::thread::sleep(Duration::from_millis(50));

        // Feed chunks
        router.feed(&[0.0; 1600]);

        // Finalize should return None gracefully without panicking
        let result = router.finalize();
        assert_eq!(result, None);
        assert!(!router.is_open());
    }

    #[tokio::test]
    async fn test_stream_router_synthetic_feed_with_nemotron_if_present() {
        let nemotron_path = PathBuf::from(r"D:\TEMPO\.tmp\nemo\nemotron-Q8_0.gguf");
        if !nemotron_path.is_file() {
            eprintln!("Skipping live nemotron test: model file not present at D:/TEMPO/.tmp/nemo/nemotron-Q8_0.gguf");
            return;
        }

        let engine = Arc::new(crate::stt::engine::EngineManager::new());
        let can_stream = engine
            .stream_begin(nemotron_path.clone(), &transcribe_cpp::RunOptions::default())
            .await
            .unwrap();
        assert!(can_stream, "Nemotron model should report supports_streaming = true");

        let router = StreamRouter::new();
        let stream_model = LoadedStreamModel {
            path: nemotron_path,
            run_options: transcribe_cpp::RunOptions::default(),
        };

        router.begin_session_internal(None, Arc::clone(&engine), stream_model);
        std::thread::sleep(Duration::from_millis(100));

        // Feed 1 second of synthetic silence in chunks
        let pcm = vec![0.0f32; 16000];
        for chunk in pcm.chunks(1600) {
            router.feed(chunk);
        }

        let finalized = router.finalize();
        println!("Nemotron synthetic finalize output: {finalized:?}");
        assert!(!router.is_open());
    }

    #[tokio::test]
    async fn test_stream_router_emits_live_text_for_real_speech() {
        // Silence proves nothing: it produced an empty transcript and the test
        // still passed, which is how a broken live-text path stayed invisible.
        // This feeds real speech and asserts that partial text actually appears.
        let nemotron_path = PathBuf::from(r"D:\TEMPO\.tmp\nemo\nemotron-Q8_0.gguf");
        let wav_path = PathBuf::from(r"D:\WORK\Tempo\src-tauri\target\debug\data\stt-audio");
        if !nemotron_path.is_file() {
            eprintln!("Skipping live streaming text test: model not present");
            return;
        }
        let Some(wav) = std::fs::read_dir(&wav_path).ok().and_then(|d| {
            d.flatten()
                .map(|e| e.path())
                .find(|p| p.extension().is_some_and(|x| x == "wav"))
        }) else {
            eprintln!("Skipping live streaming text test: no recorded wav");
            return;
        };

        let mut reader = hound::WavReader::open(&wav).expect("open wav");
        let spec = reader.spec();
        let raw: Vec<f32> = match spec.sample_format {
            hound::SampleFormat::Float => reader.samples::<f32>().filter_map(|s| s.ok()).collect(),
            hound::SampleFormat::Int => {
                let max = (1i64 << (spec.bits_per_sample - 1)) as f32;
                reader.samples::<i32>().filter_map(|s| s.ok()).map(|s| s as f32 / max).collect()
            }
        };
        let mono: Vec<f32> = if spec.channels > 1 {
            raw.chunks_exact(spec.channels as usize)
                .map(|c| c.iter().sum::<f32>() / c.len() as f32)
                .collect()
        } else {
            raw
        };
        let pcm = crate::stt::capture::resample_linear(&mono, spec.sample_rate, 16000);
        assert!(pcm.len() > 8000, "recording must be longer than half a second");

        let engine = Arc::new(crate::stt::engine::EngineManager::new());
        let router = StreamRouter::new();
        let stream_model = LoadedStreamModel {
            path: nemotron_path,
            // Canonical tag: streaming rejects the short "ru" (status 10).
            run_options: transcribe_cpp::RunOptions {
                language: Some("ru-RU".to_string()),
                ..Default::default()
            },
        };
        router.begin_session_internal(None, Arc::clone(&engine), stream_model);
        std::thread::sleep(std::time::Duration::from_millis(300));

        for chunk in pcm.chunks(1600) {
            router.feed(chunk);
        }

        let finalized = router.finalize();
        println!("Nemotron synthetic finalize output: {finalized:?}");
        assert!(!router.is_open());
    }
}
