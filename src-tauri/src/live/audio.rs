//! Audio streaming and playback for Gemini Live.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use base64::Engine as _;
use rodio::{buffer::SamplesBuffer, OutputStream, OutputStreamHandle, Sink};
use tokio::sync::Notify;

use crate::live::{LiveError, LiveErrorCode};
use crate::stt::capture::AudioWatcher;

const MAX_AUDIO_QUEUE_CHUNKS: usize = 50;

/// Bounded queue for outbound audio chunks that drops oldest items on backpressure.
pub struct AudioOutboundQueue {
    queue: Mutex<VecDeque<String>>,
    notify: Notify,
}

impl AudioOutboundQueue {
    pub fn new() -> Self {
        Self {
            queue: Mutex::new(VecDeque::with_capacity(MAX_AUDIO_QUEUE_CHUNKS)),
            notify: Notify::new(),
        }
    }

    pub fn push(&self, base64_pcm16: String) {
        if let Ok(mut q) = self.queue.lock() {
            if q.len() >= MAX_AUDIO_QUEUE_CHUNKS {
                // Drop oldest chunk on backpressure
                q.pop_front();
            }
            q.push_back(base64_pcm16);
            self.notify.notify_one();
        }
    }

    pub async fn pop(&self) -> String {
        loop {
            {
                if let Ok(mut q) = self.queue.lock() {
                    if let Some(item) = q.pop_front() {
                        return item;
                    }
                }
            }
            self.notify.notified().await;
        }
    }
}

impl Default for AudioOutboundQueue {
    fn default() -> Self {
        Self::new()
    }
}

/// Watches input 16 kHz mono f32 samples from microphone, converts to 16-bit PCM LE,
/// encodes as base64, and pushes to the bounded outbound queue.
pub struct LiveWatcher {
    outbound: Arc<AudioOutboundQueue>,
}

impl LiveWatcher {
    pub fn new(outbound: Arc<AudioOutboundQueue>) -> Self {
        Self { outbound }
    }
}

impl AudioWatcher for LiveWatcher {
    fn on_chunk(&self, pcm16k_mono: &[f32]) {
        if pcm16k_mono.is_empty() {
            return;
        }
        let mut pcm_bytes = Vec::with_capacity(pcm16k_mono.len() * 2);
        for &s in pcm16k_mono {
            let clamped = s.clamp(-1.0, 1.0);
            let sample_i16 = if clamped < 0.0 {
                (clamped * 32768.0) as i16
            } else {
                (clamped * 32767.0) as i16
            };
            pcm_bytes.extend_from_slice(&sample_i16.to_le_bytes());
        }

        let b64 = base64::engine::general_purpose::STANDARD.encode(&pcm_bytes);
        self.outbound.push(b64);
    }
}

/// Continuous rodio-based 24 kHz mono playback for model response audio.
pub struct Playback {
    handle: OutputStreamHandle,
    sink: Mutex<Sink>,
    _stop_tx: std::sync::mpsc::Sender<()>,
}

impl Playback {
    pub fn new() -> Result<Self, LiveError> {
        let (init_tx, init_rx) = std::sync::mpsc::sync_channel(1);
        let (stop_tx, stop_rx) = std::sync::mpsc::channel();

        std::thread::spawn(move || {
            let (stream, handle) = match OutputStream::try_default() {
                Ok(pair) => pair,
                Err(e) => {
                    let _ = init_tx.send(Err(e.to_string()));
                    return;
                }
            };
            let _ = init_tx.send(Ok(handle));
            let _ = stop_rx.recv();
            drop(stream);
        });

        let handle = init_rx
            .recv()
            .map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Failed to initialize audio output thread: {e}"),
            })?
            .map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Failed to open audio output: {e}"),
            })?;

        let sink = Sink::try_new(&handle).map_err(|e| LiveError {
            code: LiveErrorCode::Unknown,
            message: format!("Failed to create audio sink: {e}"),
        })?;

        Ok(Self {
            handle,
            sink: Mutex::new(sink),
            _stop_tx: stop_tx,
        })
    }

    /// Appends a 24 kHz mono PCM16 LE byte slice to the rodio sink.
    // `as_chunks` is still unstable on this toolchain; `chunks_exact(2)` is the
    // stable spelling of the same thing and cannot silently mispair bytes.
    #[allow(clippy::chunks_exact_to_as_chunks)]
    pub fn push(&self, pcm24k: &[u8]) {
        let samples: Vec<i16> = pcm24k
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();

        if samples.is_empty() {
            return;
        }

        // Rodio mixer automatically resamples mono 24 kHz to system output rate
        let buffer = SamplesBuffer::new(1, 24000, samples);
        if let Ok(sink) = self.sink.lock() {
            sink.append(buffer);
        }
    }

    /// Barge-in: stops current playback and immediately installs a fresh sink
    /// on the existing OutputStreamHandle.
    pub fn flush(&self) {
        if let Ok(mut sink_guard) = self.sink.lock() {
            sink_guard.stop();
            if let Ok(new_sink) = Sink::try_new(&self.handle) {
                *sink_guard = new_sink;
            }
        }
    }

    /// Checks whether audio is currently playing or queued.
    pub fn is_active(&self) -> bool {
        self.sink.lock().map(|s| !s.empty()).unwrap_or(false)
    }
}
