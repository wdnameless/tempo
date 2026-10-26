# Tasks: gemini-live-presence

Dependency order: shared contract (frozen in `interfaces.md`) → slices in
parallel → integration + oracle. One owner per file; zones are disjoint.

## A. Audio slice (Rust playback + volume) — owner: audio
- [ ] `audio.rs`: chunk RMS + `take_level()` + `set_volume()` + barge-in
      re-apply; `LiveSettings.volume` with serde default.
- [ ] `live/mod.rs` + `lib.rs`: `live_agent_level`, `live_set_volume` commands.
- [ ] Rust unit tests: RMS of silence ≈ 0, of full-scale ≈ 1; attack/release
      asymmetry direction; volume clamp; fresh sink inherits volume.
- [ ] Gate: `cargo clippy -D warnings`, `cargo test --lib`.

## B. Panel slice (presence + slider + agent level) — owner: panel
- [ ] `AgentPresence.tsx`: SVG core + 3 rings, state cadences, reduced-motion
      freeze, ≤150 lines, `data-testid="agent-presence"`.
- [ ] `liveVoice.ts`: `agentLevel()`, `setVolume()`.
- [ ] `LiveVoicePanel.tsx`: presence + `live-agent-volume` slider + agent tick.
- [ ] Vitest: slider invokes `live_set_volume` with clamped value; presence
      renders per-state `data-state`; tick stops when session leaves live.
- [ ] Gate: `tsc`, affected vitest files.

## C. Pill slice (suppression) — owner: pill
- [ ] `stt/mod.rs::show_overlay`: early return on `LiveManager::is_active()`.
- [ ] `DictationIndicator.tsx`: subscribe to live status, render null while live.
- [ ] Tests: Rust test that overlay-show is not emitted while live (mock via
      existing command harness); vitest that the pill renders null on a live
      status emission and returns after idle.
- [ ] Gate: `cargo test --lib portable/live/stt`, affected vitest files.

## D. Integration (parent)
- [ ] Full gate: clippy / cargo / tsc / vitest.
- [ ] Live smoke in the real app: start a Live session, confirm the pill and
      overlay stay hidden, move the slider, watch the rings breathe.
- [ ] Blind oracle vs `manifest.md` R01–R03.
