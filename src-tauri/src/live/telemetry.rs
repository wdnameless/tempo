//! Real-time Live Agent telemetry, cost/savings estimator, and Skydive-style
//! action timeline events (`live://telemetry`, `live://action-log`).

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::sync::Mutex;
use std::collections::VecDeque;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// Published Gemini Live image-frame cost (~258–1120 tok/frame; conservative midpoint 512 tok @ $1/1M).
const USD_PER_FRAME: f64 = 0.000512;
/// Saved cost when a zero-LLM fast command or local UIA/OCR lookup avoids a full VLM turn (~$0.002).
const USD_PER_LOCAL_BYPASS: f64 = 0.002;
/// Published Gemini Live audio streaming cost (25 tok/s @ $3/1M).
const USD_PER_AUDIO_SEC: f64 = 0.000075;

/// Default Live context window fallback when the fetched `/v1beta/models`
/// catalog has not yet provided an explicit `inputTokenLimit`.
pub fn default_live_context_window(model: &str) -> u64 {
    let norm = model
        .trim()
        .to_lowercase()
        .trim_start_matches("models/")
        .to_string();
    if matches!(norm.as_str(), "gemini-4-live" | "gemini-live-1") {
        131_072
    } else {
        128_000
    }
}

#[derive(Debug, Default)]
pub struct Latencies(Mutex<VecDeque<u32>>);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LatencySummary {
    samples: usize,
    p50_ms: u32,
    p95_ms: u32,
}

impl Latencies {
    pub fn record(&self, elapsed: Duration) {
        let mut recent = self.0.lock().unwrap();
        if recent.len() == 128 {
            recent.pop_front();
        }
        recent.push_back(elapsed.as_millis().min(u32::MAX as u128) as u32);
    }

    fn summary(&self) -> Option<LatencySummary> {
        let mut values: Vec<_> = self.0.lock().unwrap().iter().copied().collect();
        let samples = values.len();
        if samples == 0 { return None; }
        values.sort_unstable();
        Some(LatencySummary {
            samples,
            p50_ms: values[(samples - 1) / 2],
            p95_ms: values[(samples * 95).div_ceil(100) - 1],
        })
    }
}

#[derive(Debug, Default)]
pub struct LiveTelemetry {
    pub caption_latency: Latencies,
    pub frame_latency: Latencies,
    pub executor_latency: Latencies,
    pub started_at_ms: AtomicU64,
    pub frames_sent: AtomicU64,
    pub frames_skipped_dedup: AtomicU64,
    pub frames_skipped_speech_gate: AtomicU64,
    pub fast_commands_hit: AtomicU64,
    pub uia_hits: AtomicU64,
    pub ocr_hits: AtomicU64,
    pub executor_calls: AtomicU64,
    pub memory_recalls: AtomicU64,
    pub memory_retains: AtomicU64,
    pub prompt_tokens: AtomicU64,
    pub response_tokens: AtomicU64,
    pub context_tokens: AtomicU64,
    pub peak_context_tokens: AtomicU64,
    pub compression_count: AtomicU64,
    pub context_window_tokens: AtomicU64,
    pub ambient_filtered: AtomicU64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveTelemetrySnapshot {
    pub caption_latency: Option<LatencySummary>,
    pub frame_latency: Option<LatencySummary>,
    pub executor_latency: Option<LatencySummary>,
    pub frames_sent: u64,
    pub frames_skipped_dedup: u64,
    pub frames_skipped_speech_gate: u64,
    pub fast_commands_hit: u64,
    pub uia_hits: u64,
    pub ocr_hits: u64,
    pub executor_calls: u64,
    pub memory_recalls: u64,
    pub memory_retains: u64,
    pub prompt_tokens: u64,
    pub response_tokens: u64,
    pub context_tokens: u64,
    pub peak_context_tokens: u64,
    pub compression_count: u64,
    pub context_window_tokens: u64,
    pub ambient_filtered: u64,
    pub estimated_session_usd: f64,
    pub estimated_saved_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveActionLogEvent {
    pub id: String,
    pub at_ms: u64,
    pub kind: String,
    pub label: String,
    pub detail: String,
    pub source: String,
    pub duration_ms: u64,
    pub ok: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl LiveTelemetry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn inc_frame_sent(&self) {
        self.frames_sent.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_frame_skipped_dedup(&self) {
        self.frames_skipped_dedup.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_frame_skipped_speech_gate(&self) {
        self.frames_skipped_speech_gate.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_fast_command(&self) {
        self.fast_commands_hit.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_uia_hit(&self) {
        self.uia_hits.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_ocr_hit(&self) {
        self.ocr_hits.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_executor_call(&self) {
        self.executor_calls.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_memory_recall(&self) {
        self.memory_recalls.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_memory_retain(&self) {
        self.memory_retains.fetch_add(1, Ordering::Relaxed);
    }

    pub fn inc_ambient_filtered(&self) {
        self.ambient_filtered.fetch_add(1, Ordering::Relaxed);
    }

    pub fn set_context_window(&self, limit: u64) {
        if limit > 0 {
            self.context_window_tokens.store(limit, Ordering::Relaxed);
        }
    }

    pub fn record_usage(&self, prompt_tokens: u64, response_tokens: u64, _total_tokens: u64) {
        if response_tokens > 0 {
            self.response_tokens.store(response_tokens, Ordering::Relaxed);
        }
        let prev = self.context_tokens.load(Ordering::Relaxed);
        if prompt_tokens == 0 {
            return;
        }
        self.prompt_tokens.store(prompt_tokens, Ordering::Relaxed);
        let occupancy = prompt_tokens;

        if prev >= 32_000 && occupancy.saturating_mul(100) <= prev.saturating_mul(85) {
            self.compression_count.fetch_add(1, Ordering::Relaxed);
        }
        self.context_tokens.store(occupancy, Ordering::Relaxed);
        let prev_peak = self.peak_context_tokens.load(Ordering::Relaxed);
        if occupancy > prev_peak {
            self.peak_context_tokens.store(occupancy, Ordering::Relaxed);
        }
    }

    pub fn reset(&self) {
        for series in [&self.frame_latency, &self.caption_latency, &self.executor_latency] {
            series.0.lock().unwrap().clear();
        }
        self.started_at_ms.store(now_ms(), Ordering::SeqCst);
        self.frames_sent.store(0, Ordering::SeqCst);
        self.frames_skipped_dedup.store(0, Ordering::SeqCst);
        self.frames_skipped_speech_gate.store(0, Ordering::SeqCst);
        self.fast_commands_hit.store(0, Ordering::SeqCst);
        self.uia_hits.store(0, Ordering::SeqCst);
        self.ocr_hits.store(0, Ordering::SeqCst);
        self.executor_calls.store(0, Ordering::SeqCst);
        self.memory_recalls.store(0, Ordering::SeqCst);
        self.memory_retains.store(0, Ordering::SeqCst);
        self.prompt_tokens.store(0, Ordering::SeqCst);
        self.response_tokens.store(0, Ordering::SeqCst);
        self.context_tokens.store(0, Ordering::SeqCst);
        self.peak_context_tokens.store(0, Ordering::SeqCst);
        self.compression_count.store(0, Ordering::SeqCst);
        self.ambient_filtered.store(0, Ordering::SeqCst);
    }

    pub fn snapshot(&self, audio_streaming_active: bool) -> LiveTelemetrySnapshot {
        let frames_sent = self.frames_sent.load(Ordering::Relaxed);
        let frames_skipped_dedup = self.frames_skipped_dedup.load(Ordering::Relaxed);
        let frames_skipped_speech_gate = self.frames_skipped_speech_gate.load(Ordering::Relaxed);
        let fast_commands_hit = self.fast_commands_hit.load(Ordering::Relaxed);
        let uia_hits = self.uia_hits.load(Ordering::Relaxed);
        let ocr_hits = self.ocr_hits.load(Ordering::Relaxed);
        let executor_calls = self.executor_calls.load(Ordering::Relaxed);
        let memory_recalls = self.memory_recalls.load(Ordering::Relaxed);
        let memory_retains = self.memory_retains.load(Ordering::Relaxed);
        let prompt_tokens = self.prompt_tokens.load(Ordering::Relaxed);
        let response_tokens = self.response_tokens.load(Ordering::Relaxed);
        let context_tokens = self.context_tokens.load(Ordering::Relaxed);
        let peak_context_tokens = self.peak_context_tokens.load(Ordering::Relaxed);
        let compression_count = self.compression_count.load(Ordering::Relaxed);
        let context_window_tokens = self.context_window_tokens.load(Ordering::Relaxed);
        let ambient_filtered = self.ambient_filtered.load(Ordering::Relaxed);

        let started = self.started_at_ms.load(Ordering::Relaxed);
        let elapsed_secs = if audio_streaming_active && started > 0 {
            now_ms().saturating_sub(started) as f64 / 1000.0
        } else {
            0.0
        };

        let raw_cost = (frames_sent as f64) * USD_PER_FRAME
            + elapsed_secs * USD_PER_AUDIO_SEC
            + (executor_calls as f64) * 0.0004;
        let raw_saved = ((frames_skipped_dedup + frames_skipped_speech_gate) as f64) * USD_PER_FRAME
            + ((fast_commands_hit + uia_hits + ocr_hits) as f64) * USD_PER_LOCAL_BYPASS;

        LiveTelemetrySnapshot {
            caption_latency: self.caption_latency.summary(),
            frame_latency: self.frame_latency.summary(),
            executor_latency: self.executor_latency.summary(),
            frames_sent,
            frames_skipped_dedup,
            frames_skipped_speech_gate,
            fast_commands_hit,
            uia_hits,
            ocr_hits,
            executor_calls,
            memory_recalls,
            memory_retains,
            prompt_tokens,
            response_tokens,
            context_tokens,
            peak_context_tokens,
            compression_count,
            context_window_tokens,
            ambient_filtered,
            estimated_session_usd: (raw_cost * 10_000.0).round() / 10_000.0,
            estimated_saved_usd: (raw_saved * 10_000.0).round() / 10_000.0,
        }
    }

    pub fn emit(&self, app: &AppHandle, audio_streaming_active: bool) {
        let _ = app.emit("live://telemetry", self.snapshot(audio_streaming_active));
    }
}

pub fn emit_action_log(
    app: &AppHandle,
    kind: &str,
    label: &str,
    detail: &str,
    source: &str,
    duration_ms: u64,
    ok: bool,
) {
    emit_tool_action_log(app, &uuid::Uuid::new_v4().to_string(), kind, label, detail, source, duration_ms, ok);
}

#[allow(clippy::too_many_arguments)]
pub(super) fn emit_tool_action_log(
    app: &AppHandle,
    id: &str,
    kind: &str,
    label: &str,
    detail: &str,
    source: &str,
    duration_ms: u64,
    ok: bool,
) {
    let ev = LiveActionLogEvent {
        id: id.into(),
        at_ms: now_ms(),
        kind: kind.to_string(),
        label: label.to_string(),
        detail: detail.chars().take(180).collect(),
        source: source.to_string(),
        duration_ms,
        ok,
    };
    let _ = app.emit("live://action-log", &ev);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cumulative_usage_is_not_a_live_window_sample() {
        let t = LiveTelemetry::new();
        t.record_usage(0, 100, 143_000);
        assert_eq!(t.snapshot(false).context_tokens, 0);
        t.record_usage(47_000, 40, 145_000);
        assert_eq!(t.snapshot(false).context_tokens, 47_000);
    }

    #[test]
    fn latencies_are_bounded_and_reset_between_sessions() {
        let t = LiveTelemetry::new();
        for ms in 1..=140 { t.frame_latency.record(Duration::from_millis(ms)); }
        let frame = t.snapshot(false).frame_latency.unwrap();
        assert_eq!((frame.samples, frame.p50_ms, frame.p95_ms), (128, 76, 134));
        t.reset();
        assert!(t.snapshot(false).frame_latency.is_none());
    }

    #[test]
    fn telemetry_tracks_counters_and_estimates_savings() {
        let t = LiveTelemetry::default();
        t.reset();
        t.frames_sent.fetch_add(10, Ordering::Relaxed);
        t.frames_skipped_dedup.fetch_add(40, Ordering::Relaxed);
        t.frames_skipped_speech_gate.fetch_add(20, Ordering::Relaxed);
        t.uia_hits.fetch_add(3, Ordering::Relaxed);
        t.ocr_hits.fetch_add(2, Ordering::Relaxed);
        t.fast_commands_hit.fetch_add(4, Ordering::Relaxed);
        t.set_context_window(default_live_context_window("gemini-4-live"));
        t.record_usage(200_000, 1_500, 201_500);
        // Response-only sub-frame (prompt=0) must NOT overwrite context_tokens
        t.record_usage(0, 420, 420);
        let snap = t.snapshot(false);
        assert_eq!(snap.frames_sent, 10);
        assert_eq!(snap.frames_skipped_dedup, 40);
        assert_eq!(snap.uia_hits, 3);
        assert_eq!(snap.prompt_tokens, 200_000);
        assert_eq!(snap.response_tokens, 420);
        assert_eq!(snap.context_tokens, 200_000);
        assert_eq!(snap.peak_context_tokens, 200_000);
        assert_eq!(snap.context_window_tokens, 131_072);
        assert_eq!(snap.compression_count, 0);
        assert!(snap.estimated_saved_usd > snap.estimated_session_usd);

        // Sliding-window compression drop >= 15% increments compression_count & keeps peak
        t.record_usage(128_000, 300, 128_300);
        let compressed = t.snapshot(false);
        assert_eq!(compressed.context_tokens, 128_000);
        assert_eq!(compressed.peak_context_tokens, 200_000);
        assert_eq!(compressed.compression_count, 1);

        t.reset();
        assert_eq!(t.snapshot(false).context_tokens, 0);
        assert_eq!(t.snapshot(false).compression_count, 0);
    }
}
