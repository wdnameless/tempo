//! Audio streaming and playback for Gemini Live.

use std::collections::VecDeque;
use std::num::{NonZeroU16, NonZeroU32};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use base64::Engine as _;
use rodio::{OutputStream, Sink};
use tokio::sync::Notify;
use wsola::TimeStretch;

use crate::live::{LiveError, LiveErrorCode};
use crate::stt::capture::AudioWatcher;
use super::types::clamp_speech_rate;

#[path = "echo_cancel.rs"]
mod echo_cancel;
#[path = "playback_stream.rs"]
mod playback_stream;
use echo_cancel::{EchoCanceller, EchoReference};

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
    loud_samples: usize,
    dip_samples: usize,
    barge_in_hangover_samples: usize,
    /// Estimated speaker-to-mic bleed ratio (mic_rms / speaker_rms).
    bleed_ratio: f32,
}

impl Default for EchoGateState {
    fn default() -> Self {
        Self {
            loud_streak: 0,
            loud_samples: 0,
            dip_samples: 0,
            barge_in_hangover_samples: 0,
            bleed_ratio: 0.14,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct EchoGateDecision {
    pub gain: f32,
    pub barge_in: bool,
}

/// Floor threshold during speaker playback without headphones (blocks residual post-AEC echo
/// while allowing normal conversational close-mic speech to interrupt promptly).
const ECHO_GATE_MIN_BARGE_IN_RMS: f32 = 0.028;
/// Ceiling threshold during loud speaker playback so loud speakers don't self-interrupt,
/// while normal close-mic user speech breaks through effortlessly.
const ECHO_GATE_MAX_BARGE_IN_RMS: f32 = 0.11;
/// Mute quiet speaker bleed completely (0.0) while agent speaks without headphones so
/// Gemini Live's server-side AGC/VAD never hears its own voice and self-interrupts.
const ECHO_GATE_ATTENUATION: f32 = 0.0;
/// Keep mic wide open for 2.2s after barge-in onset so the full interrupting phrase reaches Gemini.
const ECHO_GATE_HANGOVER_SAMPLES: usize = 16_000 * 2200 / 1000;
/// Sustained speech duration (140 ms) required to confirm intentional barge-in without waiting
/// through long syllables.
const ECHO_GATE_BARGE_IN_SAMPLES: usize = 16_000 * 140 / 1000;
/// Brief consonant/syllable dip grace (60 ms) so natural speech cadence does not reset onset.
const ECHO_GATE_DIP_GRACE_SAMPLES: usize = 16_000 * 60 / 1000;

pub(crate) fn compute_echo_gate_decision(
    pcm16k_mono: &[f32],
    agent_playing: bool,
    speaker_rms: f32,
    headphones_mode: bool,
    state: &mut EchoGateState,
) -> EchoGateDecision {
    if !agent_playing {
        state.loud_streak = 0;
        state.loud_samples = 0;
        state.dip_samples = 0;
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

    // Headphones mode: zero attenuation, fast barge-in on normal voice onset.
    if headphones_mode {
        state.loud_samples = 0;
        state.dip_samples = 0;
        let barge_in = if rms >= 0.018 {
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

    // Dynamic threshold scales with real-time speaker RMS (after NLMS AEC) so speaker bleed
    // stays muted while natural close-mic user speech breaks through quickly.
    let dynamic_threshold = (speaker_rms * state.bleed_ratio * 2.1)
        .clamp(ECHO_GATE_MIN_BARGE_IN_RMS, ECHO_GATE_MAX_BARGE_IN_RMS);

    if rms >= dynamic_threshold {
        state.dip_samples = 0;
        state.loud_samples = state.loud_samples.saturating_add(pcm16k_mono.len());
        if state.loud_samples >= ECHO_GATE_BARGE_IN_SAMPLES {
            state.barge_in_hangover_samples = ECHO_GATE_HANGOVER_SAMPLES;
            return EchoGateDecision {
                gain: 1.0,
                barge_in: true,
            };
        }
        // Single transient loud click (< 60ms) stays muted; once speech onset builds past
        // 60ms, open gain immediately so the first syllables reach Gemini Live intact.
        if state.loud_samples >= ECHO_GATE_DIP_GRACE_SAMPLES {
            return EchoGateDecision {
                gain: 1.0,
                barge_in: false,
            };
        }
    } else {
        if state.loud_samples > 0 {
            state.dip_samples = state.dip_samples.saturating_add(pcm16k_mono.len());
            if state.dip_samples > ECHO_GATE_DIP_GRACE_SAMPLES {
                state.loud_samples = 0;
                state.dip_samples = 0;
            }
        }
        // Slowly adapt bleed estimate while speaker is clearly active and mic is quiet.
        if speaker_rms > 0.05 && state.barge_in_hangover_samples == 0 && state.loud_samples == 0 {
            let observed_ratio = (rms / speaker_rms).clamp(0.05, 0.45);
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
    tx: std::sync::mpsc::SyncSender<MicFrame>,
    muted: Arc<AtomicBool>,
    playing: Arc<AtomicBool>,
    rms: Arc<AtomicU32>,
    headphones: Arc<AtomicBool>,
    reference: Arc<EchoReference>,
}

struct MicFrame {
    samples: Vec<f32>,
    at: usize,
    playing: bool,
    rms: f32,
    headphones: bool,
}

impl LiveWatcher {
    pub fn new(
        outbound: Arc<AudioOutboundQueue>,
        muted: Arc<AtomicBool>,
        playback: &Playback,
        headphones: Arc<AtomicBool>,
        barge_in_signal: Arc<AtomicBool>,
    ) -> Result<Self, String> {
        let (tx, rx) = std::sync::mpsc::sync_channel::<MicFrame>(12);
        let reference = playback.reference.clone();
        let mut echo = EchoCanceller::new(reference.clone());
        let silence = muted.clone();
        std::thread::Builder::new().name("live-mic".into()).spawn(move || {
            let mut gate = EchoGateState::default();
            let mut bytes = Vec::new();
            for mut frame in rx {
                if silence.load(Ordering::Acquire) { continue; }
                if frame.playing && !frame.headphones {
                    echo.process_at(&mut frame.samples, frame.at);
                }
                let decision = compute_echo_gate_decision(
                    &frame.samples, frame.playing, frame.rms, frame.headphones, &mut gate,
                );
                if decision.barge_in {
                    barge_in_signal.store(true, Ordering::Release);
                }
                bytes.clear();
                bytes.reserve(frame.samples.len() * 2);
                for sample in frame.samples {
                    let value = (sample * decision.gain).clamp(-1.0, 1.0);
                    let pcm = (value * if value < 0.0 { 32768.0 } else { 32767.0 }) as i16;
                    bytes.extend_from_slice(&pcm.to_le_bytes());
                }
                if !silence.load(Ordering::Acquire) {
                    outbound.push(base64::engine::general_purpose::STANDARD.encode(&bytes));
                }
            }
        }).map_err(|e| format!("live_mic_worker: {e}"))?;
        Ok(Self {
            tx, muted, playing: playback.playing_flag(), rms: playback.rms_atomic(),
            headphones, reference,
        })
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
        let _ = self.tx.try_send(MicFrame {
            at: self.reference.position(),
            samples: pcm16k_mono.to_vec(),
            playing: self.playing.load(Ordering::Acquire),
            rms: f32::from_bits(self.rms.load(Ordering::Relaxed)),
            headphones: self.headphones.load(Ordering::Relaxed),
        });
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
    /// Persisted playback speed, re-applied after every sink swap.
    speed: Mutex<f32>,
    /// Shared flag true while queued audio is playing out of the speakers.
    playing: Arc<AtomicBool>,
    /// Smoothed playback RMS stored as f32 bits for adaptive reference echo-gate.
    current_rms: Arc<AtomicU32>,
    reference: Arc<EchoReference>,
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
    stream: playback_stream::Stream,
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

fn new_stretcher(speed: f32) -> TimeStretch {
    let mut stretcher = TimeStretch::new(
        NonZeroU32::new(24_000).expect("non-zero sample rate"),
        NonZeroU16::new(1).expect("non-zero channel count"),
    )
    .expect("valid wsola configuration");
    stretcher.set_tempo(clamp_speech_rate(speed));
    stretcher
}

fn feed_stretcher(
    stretcher: &mut TimeStretch,
    scratch: &mut Vec<f32>,
    samples: &[i16],
    out: &mut Vec<f32>,
) {
    if samples.is_empty() {
        return;
    }
    let input: Vec<f32> = samples
        .iter()
        .map(|&sample| f32::from(sample) / 32768.0)
        .collect();
    stretcher.push(&input);
    let frame = stretcher.min_output_buff_size();
    if scratch.len() < frame {
        scratch.resize(frame, 0.0);
    }
    loop {
        match stretcher.pull(&mut scratch[..frame]) {
            Ok(written) if written > 0 => out.extend_from_slice(&scratch[..written]),
            _ => break,
        }
    }
}

fn drain_stretcher(stretcher: &mut TimeStretch, scratch: &mut Vec<f32>, out: &mut Vec<f32>) {
    let frame = stretcher.min_output_buff_size();
    if scratch.len() < frame {
        scratch.resize(frame, 0.0);
    }
    stretcher.set_draining();
    loop {
        match stretcher.pull(&mut scratch[..frame]) {
            Ok(written) if written > 0 => out.extend_from_slice(&scratch[..written]),
            _ => break,
        }
    }
    stretcher.reset();
}

impl Playback {
    pub fn new() -> Result<Self, LiveError> {
        Self::with_output(true)
    }

    pub fn with_output(enabled: bool) -> Result<Self, LiveError> {
        let mut playback = Self {
            state: Mutex::new(PlaybackState {
                enabled,
                gate: TurnGate::default(),
                output: None,
            }),
            level: Mutex::new(0.0),
            volume: Mutex::new(1.0),
            speed: Mutex::new(1.0),
            playing: Arc::new(AtomicBool::new(false)),
            current_rms: Arc::new(AtomicU32::new(0)),
            reference: Arc::new(EchoReference::new()),
        };
        if enabled {
            let output = playback.open_output()?;
            playback.state.get_mut().unwrap().output = Some(output);
        }
        Ok(playback)
    }

    fn open_output(&self) -> Result<ActiveOutput, LiveError> {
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

        let opened = match init_rx.recv_timeout(std::time::Duration::from_secs(5)) {
            Ok(opened) => opened,
            Err(e) => {
                let _ = stop_tx.send(());
                return Err(LiveError {
                    code: LiveErrorCode::Unknown,
                    message: format!("Timed out or failed initializing audio output thread: {e}"),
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
        let (stream, renderer) = playback_stream::Stream::new(
            self.volume(), self.speed(), self.playing_flag(), self.rms_atomic(), self.reference.clone()
        ).map_err(|e| LiveError {
            code: LiveErrorCode::Unknown,
            message: format!("Failed to start Live audio worker: {e}"),
        })?;
        sink.append(renderer);
        Ok(ActiveOutput {
            stream,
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
        if samples.is_empty() {
            return;
        }

        Self::fold_level(&self.level, &samples);
        if let Some(output) = &state.output {
            output.stream.push(samples);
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
        if let Ok(state) = self.state.lock() {
            if let Some(output) = state.output.as_ref() {
                output.stream.set_volume(v);
            }
        }
    }

    /// Stored gain, for tests and for re-applying after a sink swap.
    pub fn volume(&self) -> f32 {
        self.volume.lock().map(|v| *v).unwrap_or(1.0)
    }

    pub fn set_speed(&self, speed: f32) {
        let v = clamp_speech_rate(speed);
        if let Ok(mut stored) = self.speed.lock() {
            *stored = v;
        }
        if let Ok(state) = self.state.lock() {
            if let Some(output) = &state.output {
                output.stream.set_speed(v);
            }
        }
    }

    pub fn speed(&self) -> f32 {
        self.speed.lock().map(|v| *v).unwrap_or(1.0)
    }

    pub fn flush(&self) {
        self.flush_for("stop");
    }

    pub(super) fn flush_for(&self, reason: &'static str) {
        if let Ok(mut state) = self.state.lock() {
            state.gate.on_end_turn();
            if let Some(output) = &state.output {
                output.stream.flush(reason);
            }
            self.set_playing_flag(false);
        }
    }

    pub fn set_output_enabled(&self, enabled: bool) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "playback state unavailable".to_string())?;
        if state.enabled == enabled {
            return Ok(());
        }
        if !enabled {
            state.enabled = false;
            self.set_playing_flag(false);
            if let Ok(mut level) = self.level.lock() {
                *level = 0.0;
            }
            drop(state.output.take());
            return Ok(());
        }
        let output = self.open_output().map_err(|e| e.message)?;
        state.output = Some(output);
        state.enabled = true;
        state.gate.on_enabled();
        Ok(())
    }

    pub fn end_turn(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.gate.on_end_turn();
            if let Some(output) = &state.output {
                output.stream.end();
            }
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
                    .map(|output| output.stream.active())
                    .unwrap_or(false)
            })
            .unwrap_or(false)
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
    use super::{
        compute_echo_gate_decision, drain_stretcher, feed_stretcher, new_stretcher, EchoGateState,
        HesitationFilter, Playback, PlaybackState, TurnGate, ECHO_GATE_ATTENUATION,
        ECHO_GATE_BARGE_IN_SAMPLES,
    };
    use std::sync::atomic::{AtomicBool, AtomicU32};
    use std::sync::{Arc, Mutex};

    #[test]
    fn wsola_speed_change_shortens_audio_without_raising_pitch() {
        const RATE: f32 = 24_000.0;
        const FREQ: f32 = 440.0;
        let input: Vec<i16> = (0..24_000)
            .map(|i| {
                let sample = (2.0 * std::f32::consts::PI * FREQ * i as f32 / RATE).sin();
                (sample * f32::from(i16::MAX)) as i16
            })
            .collect();
        let mut stretcher = new_stretcher(1.5);
        let mut scratch = Vec::new();
        let mut out = Vec::new();
        for chunk in input.chunks(480) {
            feed_stretcher(&mut stretcher, &mut scratch, chunk, &mut out);
        }
        drain_stretcher(&mut stretcher, &mut scratch, &mut out);

        let expected = input.len() as f32 / 1.5;
        assert!(
            (out.len() as f32) > expected * 0.75 && (out.len() as f32) < expected * 1.3,
            "unexpected stretched length: {} (expected ~{expected})",
            out.len()
        );
        let start = out.len() / 8;
        let end = out.len() - start;
        let core = &out[start..end];
        let crossings = core
            .windows(2)
            .filter(|w| (w[0] <= 0.0 && w[1] > 0.0) || (w[0] >= 0.0 && w[1] < 0.0))
            .count();
        let seconds = core.len() as f32 / RATE;
        let measured = crossings as f32 / 2.0 / seconds;
        assert!(
            (measured - FREQ).abs() < 40.0,
            "pitch shifted: measured {measured} Hz instead of {FREQ} Hz"
        );
    }

    #[test]
    fn wsola_streaming_has_no_discontinuities_at_minimal_and_fast_tempo() {
        const RATE: f32 = 24_000.0;
        let input: Vec<i16> = (0..24_000)
            .map(|i| {
                let t = i as f32 / RATE;
                let env = 0.35 + 0.65 * (2.0 * std::f32::consts::PI * 3.0 * t).sin().abs();
                let sample = env * (2.0 * std::f32::consts::PI * 220.0 * t).sin();
                (sample * f32::from(i16::MAX)) as i16
            })
            .collect();
        for tempo in [1.0, 1.2, 1.5] {
            let mut stretcher = new_stretcher(tempo);
            let mut scratch = Vec::new();
            let mut out = Vec::new();
            for chunk in input.chunks(480) {
                feed_stretcher(&mut stretcher, &mut scratch, chunk, &mut out);
            }
            drain_stretcher(&mut stretcher, &mut scratch, &mut out);
            let max_jump = out
                .windows(2)
                .map(|w| (w[1] - w[0]).abs())
                .fold(0.0f32, f32::max);
            assert!(
                max_jump < 0.25,
                "click/discontinuity at tempo {tempo}: max sample jump {max_jump}"
            );
        }
    }

    #[test]
    fn echo_gate_attenuates_speaker_bleed_but_allows_normal_voice_barge_in() {
        let mut gate = EchoGateState::default();
        let bleed = vec![0.02f32; 320]; // quiet speaker echo during loud playback
        let normal_voice = vec![0.14f32; 320]; // deliberate close-mic speech interrupting

        // Idle: full gain, no barge-in
        let idle = compute_echo_gate_decision(&bleed, false, 0.20, false, &mut gate);
        assert!((idle.gain - 1.0).abs() < 1e-6);
        assert!(!idle.barge_in);

        // Agent speaking loudly + quiet speaker bleed -> muted (gain=0.0)
        let d1 = compute_echo_gate_decision(&bleed, true, 0.22, false, &mut gate);
        assert!((d1.gain - ECHO_GATE_ATTENUATION).abs() < 1e-6);
        assert!(!d1.barge_in);

        // Single transient loud click -> still muted (sustained onset required)
        let d2 = compute_echo_gate_decision(&normal_voice, true, 0.22, false, &mut gate);
        assert!((d2.gain - ECHO_GATE_ATTENUATION).abs() < 1e-6);
        assert!(!d2.barge_in);

        // Sustained user speech (>=140ms) with brief consonant dip -> opens full gain + raises barge_in
        let part1 = vec![0.14f32; ECHO_GATE_BARGE_IN_SAMPLES / 2];
        let dip = vec![0.005f32; 320]; // 20ms syllable dip within 60ms grace
        let part2 = vec![0.14f32; ECHO_GATE_BARGE_IN_SAMPLES / 2];
        let _ = compute_echo_gate_decision(&part1, true, 0.22, false, &mut gate);
        let _ = compute_echo_gate_decision(&dip, true, 0.22, false, &mut gate);
        let d3 = compute_echo_gate_decision(&part2, true, 0.22, false, &mut gate);
        assert!((d3.gain - 1.0).abs() < 1e-6);
        assert!(d3.barge_in);
        let hangover = compute_echo_gate_decision(&bleed, true, 0.22, false, &mut gate);
        assert!((hangover.gain - 1.0).abs() < 1e-6);
    }

    #[test]
    fn echo_gate_blocks_loud_speaker_echo_and_allows_deliberate_barge_in() {
        let mut gate = EchoGateState::default();
        let speaker_echo = vec![0.045f32; ECHO_GATE_BARGE_IN_SAMPLES];
        let deliberate_voice = vec![0.14f32; ECHO_GATE_BARGE_IN_SAMPLES];
        // Speaker echo at 0.045 RMS during loud playback must stay muted (0.0) and never self-interrupt
        let muted = compute_echo_gate_decision(&speaker_echo, true, 0.35, false, &mut gate);
        assert_eq!(muted.gain, 0.0);
        assert!(!muted.barge_in, "speaker echo must not self-interrupt");
        // Deliberate close-mic speech breaks through
        let spoken = compute_echo_gate_decision(&deliberate_voice, true, 0.35, false, &mut gate);
        assert!(spoken.barge_in, "deliberate speech must interrupt playback");
        assert!((spoken.gain - 1.0).abs() < 1e-6);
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

    #[test]
    #[ignore = "requires a Windows output device; uses silent PCM and no microphone"]
    fn device_drains_short_and_accelerated_turns_after_flush() {
        use std::time::{Duration, Instant};
        let player = Playback::new().unwrap();
        let silence = [0u8; 960];
        for (rate, frames) in [(1.0, 3), (1.2, 24), (1.5, 24), (0.7, 12)] {
            player.set_speed(rate);
            player.push(&silence);
            player.flush_for("test_interrupt");
            for _ in 0..frames { player.push(&silence); }
            player.end_turn();
            let start = Instant::now();
            let mut heard = false;
            while player.is_active() {
                heard |= player.playing.load(std::sync::atomic::Ordering::Acquire);
                assert!(start.elapsed() < Duration::from_secs(3), "stuck at {rate}");
                std::thread::sleep(Duration::from_millis(2));
            }
            assert!(heard, "output stream never consumed PCM at {rate}");
            player.set_playing_flag(false);
        }
    }

    #[test]
    fn muted_playback_needs_no_device_and_drops_audio() {
        let playback = Playback::with_output(false).expect("muted playback must not open a device");
        assert!(!playback.is_active());
        playback.set_volume(0.4);
        assert_eq!(playback.volume(), 0.4);
        playback.set_speed(1.25);
        assert_eq!(playback.speed(), 1.25);
        playback.set_speed(4.0);
        assert_eq!(playback.speed(), 1.5);
        playback.set_speed(0.0);
        assert_eq!(playback.speed(), 0.7);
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
        assert_eq!(playback.speed(), 0.7);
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
            speed: Mutex::new(1.0),
            playing: Arc::new(AtomicBool::new(false)),
            current_rms: Arc::new(AtomicU32::new(0.0f32.to_bits())),
            reference: Arc::new(super::EchoReference::new()),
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
