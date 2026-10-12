# Tasks: stt-handy-overlay

- [ ] B1 StreamRouter + worker (`stt/streaming.rs`): mpsc feed, StreamText emit, finalize/cancel
- [ ] B2 EngineManager streaming API: begin (capability check via `supports_streaming`), feed, finalize, text
- [ ] B3 Capture hook: feed 16 kHz mono chunks to router while recording (gated by streaming session active)
- [ ] B4 Overlay window lifecycle: create once (hidden), show/hide/position bottom-center, no-focus
- [ ] B5 Lifecycle wiring: start→show(recording|streaming), stop→finalize→transcribing→hide, cancel/error→hide
- [ ] F1 Overlay entry: index.html + main.tsx + vite input; subscribes to 5 events
- [ ] F2 Pill: 9-bar wave (smoothed level), Tempo accent, timer, recording/transcribing states
- [ ] F3 Live panel: committed + tentative text, appears only for streaming state
- [ ] F4 DictationIndicator suppression while overlay visible
- [ ] F5 Tests: overlay states, stream-text render, indicator suppression
- [ ] INT cargo test + vitest + clippy green; smoke with Nemotron streaming
- [ ] ORA blind oracle vs manifest R01–R06
