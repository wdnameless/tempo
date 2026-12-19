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

    pub fn clear(&self) {
        if let Ok(mut q) = self.queue.lock() {
            q.clear();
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

/// Acoustic echo-gate state for `LiveWatcher`: suppresses low-level speaker
/// bleed while the agent is speaking long narrations so Gemini's server-side
/// VAD does not false-trigger `Interrupted` on its own playback, while still
/// allowing deliberate loud user barge-in immediately.
#[derive(Debug, Default)]
pub(crate) struct EchoGateState {
    loud_streak: u8,
    barge_in_hangover_samples: usize,
}

const ECHO_GATE_BARGE_IN_RMS: f32 = 0.085;
const ECHO_GATE_ATTENUATION: f32 = 0.025;
const ECHO_GATE_HANGOVER_SAMPLES: usize = 16_000 * 500 / 1000; // 500ms

pub(crate) fn compute_echo_gate_gain(
    pcm16k_mono: &[f32],
    agent_playing: bool,
    state: &mut EchoGateState,
) -> f32 {
    if !agent_playing {
        state.loud_streak = 0;
        state.barge_in_hangover_samples = 0;
        return 1.0;
    }
    if pcm16k_mono.is_empty() {
        return 1.0;
    }
    let sum: f64 = pcm16k_mono.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    let rms = (sum / pcm16k_mono.len() as f64).sqrt() as f32;
    if rms >= ECHO_GATE_BARGE_IN_RMS {
        state.loud_streak = state.loud_streak.saturating_add(1);
        if state.loud_streak >= 2 {
            state.barge_in_hangover_samples = ECHO_GATE_HANGOVER_SAMPLES;
            return 1.0;
        }
    } else {
        state.loud_streak = 0;
    }
    if state.barge_in_hangover_samples > 0 {
        state.barge_in_hangover_samples = state
            .barge_in_hangover_samples
            .saturating_sub(pcm16k_mono.len());
        return 1.0;
    }
    ECHO_GATE_ATTENUATION
}

/// Watches input 16 kHz mono f32 samples from microphone, converts to 16-bit PCM LE,
/// encodes as base64, and pushes to the bounded outbound queue.
pub struct LiveWatcher {
    outbound: Arc<AudioOutboundQueue>,
    /// Shared with `LiveManager.mic_muted`: while set, chunks drop before
    /// the queue so the model hears silence but the session stays alive.
    muted: Arc<AtomicBool>,
    /// Shared with `Playback`: true while queued agent speech is still playing
    /// out of the speakers (including after `TurnComplete` until sink drains).
    agent_playing: Arc<AtomicBool>,
    echo_gate: Mutex<EchoGateState>,
}

impl LiveWatcher {
    pub fn new(
        outbound: Arc<AudioOutboundQueue>,
        muted: Arc<AtomicBool>,
        agent_playing: Arc<AtomicBool>,
    ) -> Self {
        Self {
            outbound,
            muted,
            agent_playing,
            echo_gate: Mutex::new(EchoGateState::default()),
        }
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
        let playing = self.agent_playing.load(Ordering::Relaxed);
        let gain = if let Ok(mut gate) = self.echo_gate.lock() {
            compute_echo_gate_gain(pcm16k_mono, playing, &mut gate)
        } else {
            1.0
        };
        let mut pcm_bytes = Vec::with_capacity(pcm16k_mono.len() * 2);
        for &s in pcm16k_mono {
            let clamped = (s * gain).clamp(-1.0, 1.0);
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
    handle: OutputStreamHandle,
    sink: Mutex<Sink>,
    /// Smoothed output level 0..1. OpenHuman's asymmetric weights: fast attack
    /// (0.55) so onsets snap, slow release (0.18) so offsets melt.
    level: Mutex<f32>,
    /// Persisted gain, re-applied whenever the sink is (re)created: a barge-in
    /// flush installs a fresh sink, which would otherwise reset to unity.
    volume: Mutex<f32>,
    /// Shared flag true while queued audio is playing out of the speakers.
    playing: Arc<AtomicBool>,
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
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Timed out or failed initializing audio output thread: {e}"),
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
            level: Mutex::new(0.0),
            volume: Mutex::new(1.0),
            playing: Arc::new(AtomicBool::new(false)),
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

        Self::fold_level(&self.level, &samples);
        self.playing.store(true, Ordering::Relaxed);
        // Rodio mixer automatically resamples mono 24 kHz to system output rate
        let buffer = SamplesBuffer::new(1, 24000, samples);
        if let Ok(sink) = self.sink.lock() {
            sink.append(buffer);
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
        if let Ok(sink) = self.sink.lock() {
            sink.set_volume(v);
        }
    }

    /// Stored gain, for tests and for re-applying after a sink swap.
    pub fn volume(&self) -> f32 {
        self.volume.lock().map(|v| *v).unwrap_or(1.0)
    }

    /// Barge-in: stops current playback and immediately installs a fresh sink
    /// on the existing OutputStreamHandle.
    pub fn flush(&self) {
        self.playing.store(false, Ordering::Relaxed);
        if let Ok(mut sink_guard) = self.sink.lock() {
            sink_guard.stop();
            if let Ok(new_sink) = Sink::try_new(&self.handle) {
                new_sink.set_volume(self.volume());
                *sink_guard = new_sink;
            }
        }
    }

    /// Checks whether audio is currently playing or queued.
    pub fn is_active(&self) -> bool {
        self.sink.lock().map(|s| !s.empty()).unwrap_or(false)
    }

    /// Shared flag used by `LiveWatcher` for speaker echo suppression.
    pub fn playing_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.playing)
    }

    /// Explicitly updates the shared playing flag (called after drain + acoustic tail).
    pub fn set_playing_flag(&self, active: bool) {
        self.playing.store(active, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::{compute_echo_gate_gain, EchoGateState, Playback, ECHO_GATE_ATTENUATION};
    use std::sync::Mutex;

    #[test]
    fn echo_gate_attenuates_speaker_bleed_but_allows_deliberate_barge_in() {
        let mut gate = EchoGateState::default();
        let bleed = vec![0.03f32; 320]; // speaker echo
        let loud = vec![0.18f32; 320]; // deliberate user voice

        // Idle: full gain
        assert!((compute_echo_gate_gain(&bleed, false, &mut gate) - 1.0).abs() < 1e-6);

        // Agent speaking + quiet speaker echo -> attenuated
        assert!(
            (compute_echo_gate_gain(&bleed, true, &mut gate) - ECHO_GATE_ATTENUATION).abs() < 1e-6
        );
        // Single transient loud click -> still attenuated (requires 2 consecutive loud chunks)
        assert!(
            (compute_echo_gate_gain(&loud, true, &mut gate) - ECHO_GATE_ATTENUATION).abs() < 1e-6
        );
        // Sustained deliberate user speech -> opens full gain + hangover
        assert!((compute_echo_gate_gain(&loud, true, &mut gate) - 1.0).abs() < 1e-6);
        assert!((compute_echo_gate_gain(&bleed, true, &mut gate) - 1.0).abs() < 1e-6);
    }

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
}
