//! Audio streaming and playback for Gemini Live.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use base64::Engine as _;
use rodio::{buffer::SamplesBuffer, OutputStream, OutputStreamHandle, Sink};
use tokio::sync::Notify;

use crate::live::{LiveError, LiveErrorCode};
use crate::stt::capture::AudioWatcher;

const MAX_AUDIO_QUEUE_CHUNKS: usize = 50;

/// Adaptive barge-in hesitation filter: ignores short vocal fillers/hesitations
/// ("э-э", "ммм", brief coughs < `min_sustained_ms`) so the agent neither interrupts
/// itself on noise nor cuts off a user who paused mid-thought.
#[derive(Debug, Clone)]
pub struct HesitationFilter {
    rms_threshold: f32,
    min_sustained_ms: u32,
    accumulated_speech_ms: u32,
    silence_grace_ms: u32,
    consecutive_silence_ms: u32,
}

impl HesitationFilter {
    pub fn new(rms_threshold: f32, min_sustained_ms: u32) -> Self {
        Self {
            rms_threshold: rms_threshold.clamp(0.005, 0.5),
            min_sustained_ms: min_sustained_ms.clamp(120, 1500),
            accumulated_speech_ms: 0,
            silence_grace_ms: 90,
            consecutive_silence_ms: 0,
        }
    }

    pub fn reset(&mut self) {
        self.accumulated_speech_ms = 0;
        self.consecutive_silence_ms = 0;
    }

    /// Feeds one audio frame's RMS energy and duration in ms.
    /// Returns `true` ONLY once sustained intentional speech reaches `min_sustained_ms`.
    pub fn feed(&mut self, rms: f32, chunk_ms: u32) -> bool {
        if rms >= self.rms_threshold {
            self.consecutive_silence_ms = 0;
            self.accumulated_speech_ms = self.accumulated_speech_ms.saturating_add(chunk_ms);
            self.accumulated_speech_ms >= self.min_sustained_ms
        } else {
            self.consecutive_silence_ms = self.consecutive_silence_ms.saturating_add(chunk_ms);
            if self.consecutive_silence_ms > self.silence_grace_ms {
                self.accumulated_speech_ms = 0;
            }
            false
        }
    }
}

impl Default for HesitationFilter {
    fn default() -> Self {
        Self::new(0.035, 350)
    }
}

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
    /// Shared with `LiveManager.mic_muted`: while set, chunks drop before
    /// the queue so the model hears silence but the session stays alive.
    muted: Arc<AtomicBool>,
}

impl LiveWatcher {
    pub fn new(outbound: Arc<AudioOutboundQueue>, muted: Arc<AtomicBool>) -> Self {
        Self { outbound, muted }
    }
}

impl AudioWatcher for LiveWatcher {
    fn on_chunk(&self, pcm16k_mono: &[f32]) {
        if pcm16k_mono.is_empty() {
            return;
        }
        if self.muted.load(Ordering::SeqCst) {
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
///
/// Also the agent's loudness meter: every pushed chunk folds its RMS into a
/// smoothed level the panel polls, so the presence mark breathes with what the
/// user actually hears rather than with a second probe.
pub struct Playback {
    state: Mutex<PlaybackState>,
    /// Smoothed output level 0..1. OpenHuman's asymmetric weights: fast attack
    /// (0.55) so onsets snap, slow release (0.18) so offsets melt.
    level: Mutex<f32>,
    /// Persisted gain, re-applied whenever the sink is (re)created: a barge-in
    /// flush installs a fresh sink, which would otherwise reset to unity.
    volume: Mutex<f32>,
}

#[derive(Default)]
struct TurnGate {
    in_turn: bool,
    suppressed: bool,
}

impl TurnGate {
    fn on_push(&mut self) {
        self.in_turn = true;
    }

    fn on_enabled(&mut self) {
        if self.in_turn {
            self.suppressed = true;
        }
    }

    fn on_end_turn(&mut self) {
        self.in_turn = false;
        self.suppressed = false;
    }

    fn allows(&self) -> bool {
        !self.suppressed
    }
}

struct PlaybackState {
    enabled: bool,
    gate: TurnGate,
    output: Option<ActiveOutput>,
}

struct ActiveOutput {
    handle: OutputStreamHandle,
    sink: Sink,
    stop_tx: std::sync::mpsc::Sender<()>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for ActiveOutput {
    fn drop(&mut self) {
        self.sink.stop();
        let _ = self.stop_tx.send(());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Playback {
    pub fn new() -> Result<Self, LiveError> {
        Self::with_output(true)
    }

    pub fn with_output(enabled: bool) -> Result<Self, LiveError> {
        let output = if enabled {
            Some(Self::open_output(1.0)?)
        } else {
            None
        };
        Ok(Self {
            state: Mutex::new(PlaybackState {
                enabled,
                gate: TurnGate::default(),
                output,
            }),
            level: Mutex::new(0.0),
            volume: Mutex::new(1.0),
        })
    }

    fn open_output(volume: f32) -> Result<ActiveOutput, LiveError> {
        let (init_tx, init_rx) = std::sync::mpsc::sync_channel(1);
        let (stop_tx, stop_rx) = std::sync::mpsc::channel();

        let thread = std::thread::spawn(move || {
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

        let opened = match init_rx.recv() {
            Ok(opened) => opened,
            Err(e) => {
                let _ = thread.join();
                return Err(LiveError {
                    code: LiveErrorCode::Unknown,
                    message: format!("Failed to initialize audio output thread: {e}"),
                });
            }
        };
        let handle = match opened {
            Ok(handle) => handle,
            Err(e) => {
                let _ = thread.join();
                return Err(LiveError {
                    code: LiveErrorCode::Unknown,
                    message: format!("Failed to open audio output: {e}"),
                });
            }
        };

        let sink = match Sink::try_new(&handle) {
            Ok(sink) => sink,
            Err(e) => {
                let _ = stop_tx.send(());
                let _ = thread.join();
                return Err(LiveError {
                    code: LiveErrorCode::Unknown,
                    message: format!("Failed to create audio sink: {e}"),
                });
            }
        };
        sink.set_volume(volume);
        Ok(ActiveOutput {
            handle,
            sink,
            stop_tx,
            thread: Some(thread),
        })
    }

    /// Appends a 24 kHz mono PCM16 LE byte slice to the rodio sink.
    // `as_chunks` is still unstable on this toolchain; `chunks_exact(2)` is the
    // stable spelling of the same thing and cannot silently mispair bytes.
    #[allow(clippy::chunks_exact_to_as_chunks)]
    pub fn push(&self, pcm24k: &[u8]) {
        if pcm24k.len() < 2 {
            return;
        }

        let mut state = match self.state.lock() {
            Ok(state) => state,
            Err(_) => return,
        };
        state.gate.on_push();
        if !state.enabled || !state.gate.allows() {
            return;
        }

        let samples: Vec<i16> = pcm24k
            .chunks_exact(2)
            .map(|c| i16::from_le_bytes([c[0], c[1]]))
            .collect();
        Self::fold_level(&self.level, &samples);
        // Rodio mixer automatically resamples mono 24 kHz to system output rate
        let buffer = SamplesBuffer::new(1, 24000, samples);
        if let Some(output) = state.output.as_ref() {
            output.sink.append(buffer);
        }
    }

    /// Folds one chunk's RMS into the smoothed level. Pure function of the
    /// previous value, so the dynamics are unit-testable without audio hardware.
    fn fold_level(slot: &Mutex<f32>, samples: &[i16]) {
        let sum: f64 = samples.iter().map(|s| f64::from(*s) * f64::from(*s)).sum();
        let rms = ((sum / samples.len() as f64).sqrt() / f64::from(i16::MAX)) as f32;
        if let Ok(mut level) = slot.lock() {
            let w = if rms > *level { 0.55 } else { 0.18 };
            *level = *level + w * (rms - *level);
        }
    }

    /// Swaps the smoothed output level with 0.0. The panel polls this; between
    /// polls silence must decay rather than stick at the last peak.
    pub fn take_level(&self) -> f32 {
        self.level
            .lock()
            .map(|mut l| std::mem::replace(&mut *l, 0.0))
            .unwrap_or(0.0)
            .clamp(0.0, 1.0)
    }

    /// Sets playback gain (0 = mute, 1 = unity, up to 1.5 for quiet voices).
    pub fn set_volume(&self, volume: f32) {
        let v = volume.clamp(0.0, 1.5);
        if let Ok(mut stored) = self.volume.lock() {
            *stored = v;
        }
        if let Ok(state) = self.state.lock() {
            if let Some(output) = state.output.as_ref() {
                output.sink.set_volume(v);
            }
        }
    }

    /// Stored gain, for tests and for re-applying after a sink swap.
    pub fn volume(&self) -> f32 {
        self.volume.lock().map(|v| *v).unwrap_or(1.0)
    }

    /// Barge-in: stops current playback and immediately installs a fresh sink
    /// on the existing OutputStreamHandle.
    pub fn flush(&self) {
        let volume = self.volume();
        if let Ok(mut state) = self.state.lock() {
            if let Some(output) = state.output.as_mut() {
                output.sink.stop();
                if let Ok(new_sink) = Sink::try_new(&output.handle) {
                    new_sink.set_volume(volume);
                    output.sink = new_sink;
                }
            }
        }
    }

    pub fn set_output_enabled(&self, enabled: bool) -> Result<(), String> {
        let volume = self.volume();
        let mut state = self
            .state
            .lock()
            .map_err(|_| "playback state unavailable".to_string())?;
        if state.enabled == enabled {
            return Ok(());
        }
        if !enabled {
            state.enabled = false;
            if let Ok(mut level) = self.level.lock() {
                *level = 0.0;
            }
            drop(state.output.take());
            return Ok(());
        }
        let output = Self::open_output(volume).map_err(|e| e.message)?;
        state.output = Some(output);
        state.enabled = true;
        state.gate.on_enabled();
        Ok(())
    }

    pub fn end_turn(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.gate.on_end_turn();
        }
    }

    /// Checks whether audio is currently playing or queued.
    pub fn is_active(&self) -> bool {
        self.state
            .lock()
            .map(|state| {
                state
                    .output
                    .as_ref()
                    .map(|output| !output.sink.empty())
                    .unwrap_or(false)
            })
            .unwrap_or(false)
    }
}

#[cfg(test)]
mod tests {
    use super::{HesitationFilter, Playback, PlaybackState, TurnGate};
    use std::sync::Mutex;

    #[test]
    fn silence_folds_to_zero() {
        let slot = Mutex::new(0.9);
        for _ in 0..200 {
            Playback::fold_level(&slot, &[0; 64]);
        }
        assert!(*slot.lock().unwrap() < 0.001);
    }

    #[test]
    fn full_scale_folds_toward_one() {
        let slot = Mutex::new(0.0);
        for _ in 0..200 {
            Playback::fold_level(&slot, &[i16::MAX; 64]);
        }
        assert!(*slot.lock().unwrap() > 0.999);
    }

    #[test]
    fn attack_is_faster_than_release() {
        let up = Mutex::new(0.0);
        Playback::fold_level(&up, &[i16::MAX; 64]);
        let attack_step = *up.lock().unwrap();
        let down = Mutex::new(1.0);
        Playback::fold_level(&down, &[0; 64]);
        let release_step = 1.0 - *down.lock().unwrap();
        assert!(attack_step > release_step * 2.0);
    }

    #[test]
    fn muted_playback_needs_no_device_and_drops_audio() {
        let playback = Playback::with_output(false).expect("muted playback must not open a device");
        assert!(!playback.is_active());
        playback.set_volume(0.4);
        assert_eq!(playback.volume(), 0.4);
        let loud = [0xFF, 0x7F].repeat(64);
        for _ in 0..50 {
            playback.push(&loud);
        }
        assert_eq!(playback.take_level(), 0.0);
        assert!(!playback.is_active());
        playback.flush();
        playback.end_turn();
        assert!(playback.set_output_enabled(false).is_ok());
        assert_eq!(playback.volume(), 0.4);
    }

    #[test]
    fn gate_suppresses_reenabled_turn_until_end_turn() {
        let mut gate = TurnGate::default();
        gate.on_push();
        assert!(gate.allows());
        gate.on_enabled();
        assert!(!gate.allows());
        gate.on_push();
        assert!(!gate.allows());
        gate.on_end_turn();
        assert!(gate.allows());
    }

    #[test]
    fn gate_reopens_between_turns() {
        let mut gate = TurnGate::default();
        gate.on_push();
        gate.on_end_turn();
        gate.on_enabled();
        assert!(gate.allows());
        gate.on_push();
        assert!(gate.allows());
    }

    #[test]
    fn gate_clears_when_turn_ends_while_muted() {
        let mut gate = TurnGate::default();
        gate.on_push();
        gate.on_enabled();
        assert!(!gate.allows());
        gate.on_end_turn();
        gate.on_enabled();
        assert!(gate.allows());
    }

    #[test]
    fn playback_push_gates_on_suppression_and_end_turn() {
        let playback = Playback {
            state: Mutex::new(PlaybackState {
                enabled: true,
                gate: TurnGate::default(),
                output: None,
            }),
            level: Mutex::new(0.0),
            volume: Mutex::new(1.0),
        };
        let loud = [0xFF, 0x7F].repeat(64);

        playback.push(&loud);
        assert!(playback.take_level() > 0.0);

        assert!(playback.set_output_enabled(false).is_ok());
        playback.push(&loud);
        assert_eq!(playback.take_level(), 0.0);

        {
            let mut state = playback.state.lock().unwrap();
            state.enabled = true;
            state.gate.on_enabled();
        }
        playback.push(&loud);
        assert_eq!(playback.take_level(), 0.0);

        playback.end_turn();
        playback.push(&loud);
        assert!(playback.take_level() > 0.0);
    }

    #[test]
    fn hesitation_filter_ignores_short_filler_and_triggers_on_sustained_speech() {
        let mut f = HesitationFilter::default(); // 350ms threshold
        // Short "ммм" / cough (200ms) followed by silence -> must NOT trigger barge-in
        assert!(!f.feed(0.08, 100));
        assert!(!f.feed(0.08, 100));
        assert!(!f.feed(0.005, 120)); // > 90ms silence resets accumulator
        assert!(!f.feed(0.08, 100));

        // Sustained intentional speech (400ms with a tiny 50ms micro-gap) -> triggers!
        f.reset();
        assert!(!f.feed(0.09, 100));
        assert!(!f.feed(0.09, 100));
        assert!(!f.feed(0.01, 50)); // brief dip within 90ms grace
        assert!(!f.feed(0.09, 100));
        assert!(f.feed(0.09, 100)); // 400ms >= 350ms -> intentional barge-in
    }
}
