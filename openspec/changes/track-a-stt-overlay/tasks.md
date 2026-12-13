# Tasks: track-a-stt-overlay

## Wave 3 — Parallel Implementation
- [ ] **A1 (Rust `@fixer`, worktree `track-a-stt-rust`)**:
  - Reuse cached `Arc<Model>` from `EngineManager` in `StreamRouter` (`engine.rs`, `streaming.rs`); prevent stale finalize leakage via session token.
  - Fix clipboard paste race (`dictation.rs`): retry in `get_clipboard_text()`, sequence-checked async restore after `max(delay_after_ms, 350)` ms.
  - Fix overlay white strip & non-activating show (`lib.rs`, `stt/mod.rs`): one-time Win32 `WS_POPUP` + DWM borderless setup, `SW_SHOWNOACTIVATE`, skip redundant show when already visible, never call `set_decorations(false)` on wake.
  - Move WAV write + SQLite history insert/prune to background after `hide_overlay()` & `stt://dictation-stopped`.
  - Add/update unit tests (`cargo test --lib stt::`) and ensure `cargo clippy --all-targets -- -D warnings` is clean.
- [ ] **A2 (UI `@designer`, worktree `track-a-stt-ui`)**:
  - Refactor `RecordingOverlay.tsx` wave animation to ref-driven `scaleY` transforms (no 60Hz `setState`), harden `overlay.css` against frame/border flash, tighten `DictationIndicator.tsx` hide latency.
  - Verify `bun run check` and overlay/dictation vitest suites pass.

## Wave 3.5 & 4 — Review, Integration & Oracle
- [ ] **A3 (Orchestrator + `@reviewer`)**: Merge both worktrees cleanly, run full `cargo test --lib stt::`, `cargo clippy`, `bun run check`, `vitest`.
- [ ] **A4 (`@oracle`)**: Blind acceptance against `manifest.md` + build and live verification.
