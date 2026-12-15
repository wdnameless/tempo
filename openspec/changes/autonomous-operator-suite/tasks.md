# Tasks: autonomous-operator-suite

## Epic 3 — Agent Self-Configuration & Self-Improvement (Priority 1)
- [x] **3.1** Create `src-tauri/src/live/self_config.rs` with rollback-ready checkpoint snapshots and pure logic for:
  - `config_get` / `config_update`
  - `skill_list` / `skill_install` (inline + local file import, secret-path guarded) / `skill_toggle` / `skill_delete`
  - `mcp_list` / `mcp_register` (with optional probe + single-server hot reload) / `mcp_remove` / `mcp_test`
- [x] **3.2** Register `self_config` module in `src-tauri/src/live/mod.rs` and declare all 10 `tempo_config_*` / `tempo_skill_*` / `tempo_mcp_*` tools in `src-tauri/src/live/commands.rs`.
- [x] **3.3** Wire dispatch arms in `src-tauri/src/live/dispatch.rs` (read-only → `DevSafe`, writes → `DevWrite` confirm gate + `live://config-updated` / `ext://skills-updated` events + `push_tool_update` hot MCP push).
- [x] **3.4** Update `LIVE_SYSTEM_INSTRUCTION` in `src-tauri/src/live/manager.rs` so the agent configures Tempo, skills, and MCP servers directly without delegating to Hermes.
- [x] **3.5** Wire frontend listener in `src/services/liveSettings.ts` / `src/services/liveVoice.ts` for `live://config-updated` so backend self-config edits persist into frontend prefs and immediately reflect in UI.
- [x] **3.6** Add unit tests in `self_config.rs`, `commands.rs`, and `liveSettings.test.ts`; run `cargo test --lib live::`, `vitest`, `tsc`, and `eslint`.

## Epic 2 — Live Task Ledger, DAG Dependencies & State Rollback (Priority 2)
- [x] **2.1** Build `src-tauri/src/live/checkpoints.rs` (file content snapshots, git HEAD/stash refs, config snapshots, atomic rollback with conflict check).
- [x] **2.2** Build `src-tauri/src/live/task_ledger.rs` (unified background task & subagent ledger with `dependsOn` DAG, cycle check, real-time `live://task-updated` events, Tauri commands).
- [x] **2.3** Wire automatic ledger registration + checkpoint creation in `dispatch.rs` / `task_runner.rs` for `fs_*`, `git_*`, `mcp__*`, `hermes_*`, `dev_*`, `os_shell`, `tempo_config_*`, `tempo_skill_*`, `tempo_mcp_*`.
- [x] **2.4** Build `src/services/liveTasks.ts` (live subscription + optional mirror to `"Агент"` list in `src/services/tasks.ts`) and `src/components/LiveTasksDrawer.tsx` (DAG view, statuses, Approve/Cancel/Rollback).
- [x] **2.5** Integrate `LiveTasksDrawer` into `LiveHubView.tsx` / `LiveVoicePanel.tsx` and cover with Rust + Vitest tests.

## Epic 1 — Interview Live Transcript, Real-Time Hints & Voice Fact-Checking (Priority 3)
- [ ] **1.1** Add `interview_fact_check` Tauri command in `src-tauri/src/interview/mod.rs` using `live::web::search_web` with source citations.
- [ ] **1.2** Create `src/services/interview/factCheck.ts` with pure voice trigger parser (`проверь`, `фактчек`, `fact check`, custom phrases) + unit tests.
- [ ] **1.3** Upgrade `InterviewView.tsx` & `session.ts` with continuous dual-speaker live transcript (`me` / `them` timestamps + rolling conversation context), automatic real-time hint/reply cards on interviewer turns, and instant fact-check cards (voice trigger + button + hotkey).
- [ ] **1.4** Mirror active cues and fact-check verdict cards in `PillPanel.tsx` and verify full test suite.
