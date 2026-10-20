//! Real-time streaming transcription router and worker management.
//!
//! Feeds 16 kHz mono PCM into [`transcribe_cpp::Stream`], emitting live
//! tentative/committed text updates and phase signals over Tauri events.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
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

    pub fn cancel(&self) {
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

        let open_flag = Arc::clone(&self.open);
        std::thread::Builder::new()
            .name("stt-stream-worker".into())
            .spawn(move || {
                // Bare thread emits stt://stream-* events: needs the app
                // runtime context like the level-meter loop (no-reactor fix).
                let _rt = tauri::async_runtime::handle().inner().clone();
                let _rt_guard = _rt.enter();
                run_stream_worker(rx, app, engine, model, open_flag);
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
) {
    let (accel, gpu) = engine.get_accelerator();
    let (backend, device) = match accel.to_ascii_lowercase().as_str() {
        "cpu" => (transcribe_cpp::Backend::Cpu, None),
        "gpu" => {
            let dev = crate::stt::accel::resolve_gpu_device(gpu.as_deref());
            (transcribe_cpp::Backend::Auto, dev)
        }
        _ => (transcribe_cpp::Backend::Auto, None),
    };
    let model_options = transcribe_cpp::ModelOptions { backend, device };

    let path_str = match model.path.to_str() {
        Some(s) => s,
        None => {
            open_flag.store(false, Ordering::Relaxed);
            drain_until_finalize(rx);
            return;
        }
    };

    let loaded_model = match transcribe_cpp::Model::load_with(path_str, &model_options) {
        Ok(m) => m,
        Err(e) => {
            eprintln!("[stt/streaming] Failed to load model {path_str}: {e}");
            open_flag.store(false, Ordering::Relaxed);
            drain_until_finalize(rx);
            return;
        }
    };

    if !loaded_model.capabilities().supports_streaming {
        eprintln!("[stt/streaming] Model does not support streaming: {path_str}");
        open_flag.store(false, Ordering::Relaxed);
        drain_until_finalize(rx);
        return;
    }

    let mut session = match loaded_model.session() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[stt/streaming] Failed to create session: {e}");
            open_flag.store(false, Ordering::Relaxed);
            drain_until_finalize(rx);
            return;
        }
    };

    let mut run_options = model.run_options.clone();
    if loaded_model.arch() != "whisper" {
        if let Some(transcribe_cpp::RunExtension::Whisper(_)) = &run_options.family {
            run_options.family = None;
        }
    }
    // Same Handy gate as batch: Translate only when advertised and non-English.
    crate::stt::engine::gate_translate_task(&mut run_options, loaded_model.capabilities().supports_translate);
    let stream_options = transcribe_cpp::StreamOptions::default();
    let mut stream = match session.stream(&run_options, &stream_options) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[stt/streaming] Failed to begin stream: {e}");
            open_flag.store(false, Ordering::Relaxed);
            drain_until_finalize(rx);
            return;
        }
    };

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
                if pcm.is_empty() {
                    continue;
                }
                if let Ok(_update) = stream.feed(&pcm) {
                    let text = stream.text();
                    if let Some(a) = &app {
                        let _ = a.emit(
                            "stt://stream-text",
                            StreamTextPayload {
                                committed: text.committed,
                                tentative: text.tentative,
                            },
                        );
                        emit_phase_event(Some(a), "listening");
                    }
                }
            }
            StreamCmd::Finalize(reply) => {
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
                open_flag.store(false, Ordering::Relaxed);
                return;
            }
            StreamCmd::Cancel => {
                emit_phase_event(app.as_ref(), "done");
                open_flag.store(false, Ordering::Relaxed);
                return;
            }
        }
    }

    open_flag.store(false, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
