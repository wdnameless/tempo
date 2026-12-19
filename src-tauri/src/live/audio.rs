//! Audio streaming and playback for Gemini Live.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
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

/// Adaptive reference-aware acoustic echo-gate state for `LiveWatcher`.
///
/// Tracks the speaker-to-mic bleed ratio dynamically against the live playback
/// RMS so speaker bleed stays attenuated during long narrations, while normal
/// user speech immediately triggers barge-in (opening full gain with a 1.2s
/// hangover and signalling instant local playback flush).
#[derive(Debug)]
pub(crate) struct EchoGateState {
    loud_streak: u8,
    barge_in_hangover_samples: usize,
    /// Estimated speaker-to-mic bleed ratio (mic_rms / speaker_rms).
    bleed_ratio: f32,
}

impl Default for EchoGateState {
    fn default() -> Self {
        Self {
            loud_streak: 0,
            barge_in_hangover_samples: 0,
            bleed_ratio: 0.18,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct EchoGateDecision {
    pub gain: f32,
    pub barge_in: bool,
}

/// Floor threshold during quiet gaps / headphones mode (normal human voice is ~0.028–0.07 RMS).
const ECHO_GATE_MIN_BARGE_IN_RMS: f32 = 0.026;
/// Ceiling threshold even when speakers are very loud so deliberate speech always breaks through.
const ECHO_GATE_MAX_BARGE_IN_RMS: f32 = 0.068;
/// Attenuation applied to low-level speaker bleed while agent speaks (-24 dB).
const ECHO_GATE_ATTENUATION: f32 = 0.06;
/// Keep mic wide open for 1.2s after barge-in onset so the full interrupting phrase reaches Gemini.
const ECHO_GATE_HANGOVER_SAMPLES: usize = 16_000 * 1200 / 1000;

pub(crate) fn compute_echo_gate_decision(
    pcm16k_mono: &[f32],
    agent_playing: bool,
    speaker_rms: f32,
    headphones_mode: bool,
    state: &mut EchoGateState,
) -> EchoGateDecision {
    if !agent_playing {
        state.loud_streak = 0;
        state.barge_in_hangover_samples = 0;
        return EchoGateDecision {
            gain: 1.0,
            barge_in: false,
        };
    }
    if pcm16k_mono.is_empty() {
        return EchoGateDecision {
            gain: 1.0,
            barge_in: false,
        };
    }
    let sum: f64 = pcm16k_mono.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
    let rms = (sum / pcm16k_mono.len() as f64).sqrt() as f32;

    // Headphones mode: zero attenuation, instant barge-in on normal voice onset.
    if headphones_mode {
        let barge_in = if rms >= 0.024 {
            state.loud_streak = state.loud_streak.saturating_add(1);
            state.loud_streak >= 2
        } else {
            state.loud_streak = 0;
            false
        };
        return EchoGateDecision {
            gain: 1.0,
            barge_in,
        };
    }

    // Dynamic threshold scales with real-time speaker RMS so pauses between words
    // drop to ECHO_GATE_MIN_BARGE_IN_RMS while loud playback stays echo-resistant.
    let dynamic_threshold = (speaker_rms * state.bleed_ratio * 2.1)
        .clamp(ECHO_GATE_MIN_BARGE_IN_RMS, ECHO_GATE_MAX_BARGE_IN_RMS);

    if rms >= dynamic_threshold {
        state.loud_streak = state.loud_streak.saturating_add(1);
        if state.loud_streak >= 2 {
            state.barge_in_hangover_samples = ECHO_GATE_HANGOVER_SAMPLES;
            return EchoGateDecision {
                gain: 1.0,
                barge_in: true,
            };
        }
    } else {
        state.loud_streak = 0;
        // Slowly adapt bleed estimate while speaker is clearly active and mic is quiet.
        if speaker_rms > 0.05 && state.barge_in_hangover_samples == 0 {
            let observed_ratio = (rms / speaker_rms).clamp(0.05, 0.55);
            state.bleed_ratio = state.bleed_ratio * 0.92 + observed_ratio * 0.08;
        }
    }

    if state.barge_in_hangover_samples > 0 {
        state.barge_in_hangover_samples = state
            .barge_in_hangover_samples
            .saturating_sub(pcm16k_mono.len());
        return EchoGateDecision {
            gain: 1.0,
            barge_in: false,
        };
    }

    EchoGateDecision {
        gain: ECHO_GATE_ATTENUATION,
        barge_in: false,
    }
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
    /// Shared with `Playback`: live smoothed speaker RMS (`f32::to_bits`).
    speaker_rms: Arc<AtomicU32>,
    /// Shared with `LiveManager`: bypasses echo attenuation when wearing headphones.
    headphones_mode: Arc<AtomicBool>,
    /// Shared with `session_loop`: raised on sustained user barge-in for instant flush.
    barge_in_signal: Arc<AtomicBool>,
    echo_gate: Mutex<EchoGateState>,
}

impl LiveWatcher {
    pub fn new(
        outbound: Arc<AudioOutboundQueue>,
        muted: Arc<AtomicBool>,
        agent_playing: Arc<AtomicBool>,
        speaker_rms: Arc<AtomicU32>,
        headphones_mode: Arc<AtomicBool>,
        barge_in_signal: Arc<AtomicBool>,
    ) -> Self {
        Self {
            outbound,
            muted,
            agent_playing,
            speaker_rms,
            headphones_mode,
            barge_in_signal,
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
        let spk_rms = f32::from_bits(self.speaker_rms.load(Ordering::Relaxed));
        let headphones = self.headphones_mode.load(Ordering::Relaxed);
        let decision = if let Ok(mut gate) = self.echo_gate.lock() {
            compute_echo_gate_decision(pcm16k_mono, playing, spk_rms, headphones, &mut gate)
        } else {
            EchoGateDecision {
                gain: 1.0,
                barge_in: false,
            }
        };
        if decision.barge_in {
            self.barge_in_signal.store(true, Ordering::Release);
        }
        let gain = decision.gain;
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
    /// Smoothed playback RMS stored as f32 bits for adaptive reference echo-gate.
    current_rms: Arc<AtomicU32>,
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
            current_rms: Arc::new(AtomicU32::new(0.0f32.to_bits())),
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

        let rms = Self::fold_level(&self.level, &samples);
        self.current_rms.store(rms.to_bits(), Ordering::Relaxed);
        self.playing.store(true, Ordering::Relaxed);
        // Rodio mixer automatically resamples mono 24 kHz to system output rate
        let buffer = SamplesBuffer::new(1, 24000, samples);
        if let Ok(sink) = self.sink.lock() {
            sink.append(buffer);
        }
    }

    /// Folds one chunk's RMS into the smoothed level. Pure function of the
    /// previous value, so the dynamics are unit-testable without audio hardware.
    fn fold_level(slot: &Mutex<f32>, samples: &[i16]) -> f32 {
        let sum: f64 = samples.iter().map(|s| f64::from(*s) * f64::from(*s)).sum();
        let rms = ((sum / samples.len() as f64).sqrt() / f64::from(i16::MAX)) as f32;
        if let Ok(mut level) = slot.lock() {
            let w = if rms > *level { 0.55 } else { 0.18 };
            *level = *level + w * (rms - *level);
            return *level;
        }
        rms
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
        self.current_rms.store(0.0f32.to_bits(), Ordering::Relaxed);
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

    /// Shared smoothed playback RMS atomic (`f32::to_bits`) for reference echo-gate.
    pub fn rms_atomic(&self) -> Arc<AtomicU32> {
        Arc::clone(&self.current_rms)
    }

    /// Explicitly updates the shared playing flag (called after drain + acoustic tail).
    pub fn set_playing_flag(&self, active: bool) {
        self.playing.store(active, Ordering::Relaxed);
        if !active {
            self.current_rms.store(0.0f32.to_bits(), Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{compute_echo_gate_decision, EchoGateState, Playback, ECHO_GATE_ATTENUATION};
    use std::sync::Mutex;

    #[test]
    fn echo_gate_attenuates_speaker_bleed_but_allows_normal_voice_barge_in() {
        let mut gate = EchoGateState::default();
        let bleed = vec![0.02f32; 320]; // quiet speaker echo during loud playback
        let normal_voice = vec![0.075f32; 320]; // normal user speech interrupting

        // Idle: full gain, no barge-in
        let idle = compute_echo_gate_decision(&bleed, false, 0.20, false, &mut gate);
        assert!((idle.gain - 1.0).abs() < 1e-6);
        assert!(!idle.barge_in);

        // Agent speaking loudly + quiet speaker bleed -> attenuated
        let d1 = compute_echo_gate_decision(&bleed, true, 0.22, false, &mut gate);
        assert!((d1.gain - ECHO_GATE_ATTENUATION).abs() < 1e-6);
        assert!(!d1.barge_in);

        // Single transient loud click -> still attenuated (requires 2 consecutive chunks)
        let d2 = compute_echo_gate_decision(&normal_voice, true, 0.22, false, &mut gate);
        assert!((d2.gain - ECHO_GATE_ATTENUATION).abs() < 1e-6);
        assert!(!d2.barge_in);

        // Sustained user speech -> opens full gain + raises barge_in + hangover keeps mic open
        let d3 = compute_echo_gate_decision(&normal_voice, true, 0.22, false, &mut gate);
        assert!((d3.gain - 1.0).abs() < 1e-6);
        assert!(d3.barge_in);
        let hangover = compute_echo_gate_decision(&bleed, true, 0.22, false, &mut gate);
        assert!((hangover.gain - 1.0).abs() < 1e-6);
    }

    #[test]
    fn echo_gate_headphones_mode_passes_full_gain_and_detects_barge_in() {
        let mut gate = EchoGateState::default();
        let quiet_voice = vec![0.03f32; 320];
        let d1 = compute_echo_gate_decision(&quiet_voice, true, 0.25, true, &mut gate);
        assert!((d1.gain - 1.0).abs() < 1e-6);
        assert!(!d1.barge_in);
        let d2 = compute_echo_gate_decision(&quiet_voice, true, 0.25, true, &mut gate);
        assert!((d2.gain - 1.0).abs() < 1e-6);
        assert!(d2.barge_in);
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
