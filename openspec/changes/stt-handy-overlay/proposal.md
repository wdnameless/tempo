# STT Handy-style overlay

## Why
Dictation feedback today lives only inside the main window (`DictationIndicator`).
Handy shows a floating pill with a 9-bar waveform over every window plus a live
transcript panel for streaming models. Users asked for the same, in Tempo tones.

## What changes
- New `stt/streaming.rs`: `StreamRouter` (mpsc) + worker feeding 16 kHz PCM into
  `transcribe_cpp::Stream`, emitting `stt://stream-text` / `stt://stream-phase`.
- `stt/engine.rs`: streaming session support (begin/feed/finalize/text) behind
  the existing `EngineManager`; only for models with `supports_streaming`.
- `stt/capture.rs`: per-chunk hook feeding the router while recording.
- `stt/mod.rs`: overlay window mgmt (`tempo_stt_overlay`, always-on-top,
  transparent, focusable=false, skip-taskbar, bottom-center); show/hide on
  dictation lifecycle; mic levels as 9 smoothed bars event.
- New frontend `src/overlay/`: `RecordingOverlay` pill + live text panel,
  Tempo accent tones, `streaming` vs `recording` states.
- `DictationIndicator`: hidden while the overlay window is visible.
- Non-streaming models: wave only, then "Распознаём…" (existing behavior, new style).

## Non-goals
- Top/bottom placement (bottom only), scrollback history, post-processing in overlay.
- FFT mic buckets (scalar level + frontend smoothing, 9 bars).
