# Tasks: track-b-live-dev-router

- [ ] **B1 (Rust `@fixer`, worktree `track-b-live-rust`)**: Implement `live/paseo.rs`, `dev_*` tools, `GuardClass::DevSafe/DevWrite`, `LiveJobKind::Paseo`, updated `LIVE_SYSTEM_INSTRUCTION`, `paseo_pump`, and unit tests.
- [ ] **B2 (UI `@designer`, worktree `track-b-live-ui`)**: Upgrade `ConfirmOsCard.tsx`, `LiveVoicePanel.tsx`, `liveVoice.ts`, `i18n.ts` and tests for `dev_*` prompt preview cards and `paseo`/`OMP` job tracking.
- [ ] **B3 (Orchestrator)**: Merge both branches cleanly, verify `cargo test --lib live::`, `cargo clippy -D warnings`, `bun run check`.
