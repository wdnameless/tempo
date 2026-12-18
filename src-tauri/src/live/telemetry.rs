//! Real-time Live Agent telemetry, cost/savings estimator, and Skydive-style
//! action timeline events (`live://telemetry`, `live://action-log`).

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

/// Published Gemini Live image-frame cost (~258–1120 tok/frame; conservative midpoint 512 tok @ $1/1M).
const USD_PER_FRAME: f64 = 0.000512;
/// Saved cost when a zero-LLM fast command or local UIA/OCR lookup avoids a full VLM turn (~$0.002).
const USD_PER_LOCAL_BYPASS: f64 = 0.002;
/// Published Gemini Live audio streaming cost (25 tok/s @ $3/1M).
const USD_PER_AUDIO_SEC: f64 = 0.000075;

#[derive(Debug, Default)]
pub struct LiveTelemetry {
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
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveTelemetrySnapshot {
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

    pub fn record_usage(&self, prompt_tokens: u64, response_tokens: u64, total_tokens: u64) {
        let total = total_tokens.max(prompt_tokens.saturating_add(response_tokens));
        self.prompt_tokens.store(prompt_tokens, Ordering::Relaxed);
        self.response_tokens.store(response_tokens, Ordering::Relaxed);
        self.context_tokens.store(total, Ordering::Relaxed);
    }

    pub fn reset(&self) {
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
    let ev = LiveActionLogEvent {
        id: uuid::Uuid::new_v4().to_string(),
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
    fn telemetry_tracks_counters_and_estimates_savings() {
        let t = LiveTelemetry::default();
        t.reset();
        t.frames_sent.fetch_add(10, Ordering::Relaxed);
        t.frames_skipped_dedup.fetch_add(40, Ordering::Relaxed);
        t.frames_skipped_speech_gate.fetch_add(20, Ordering::Relaxed);
        t.uia_hits.fetch_add(3, Ordering::Relaxed);
        t.ocr_hits.fetch_add(2, Ordering::Relaxed);
        t.fast_commands_hit.fetch_add(4, Ordering::Relaxed);
        t.record_usage(12_000, 1_500, 13_500);
        let snap = t.snapshot(false);
        assert_eq!(snap.frames_sent, 10);
        assert_eq!(snap.frames_skipped_dedup, 40);
        assert_eq!(snap.uia_hits, 3);
        assert_eq!(snap.prompt_tokens, 12_000);
        assert_eq!(snap.response_tokens, 1_500);
        assert_eq!(snap.context_tokens, 13_500);
        assert!(snap.estimated_saved_usd > snap.estimated_session_usd);
        t.reset();
        assert_eq!(t.snapshot(false).context_tokens, 0);
    }
}
