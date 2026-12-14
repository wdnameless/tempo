# Proposal: track-b-live-dev-router

## Why
Tempo Live currently dispatches desktop tasks to OS primitives, MCP servers, and Hermes Gateway, but has no direct bridge to Paseo/OMP development sessions and no structured Voice -> Engineering Prompt workflow.

## What Changes
- Add `src-tauri/src/live/paseo.rs` invoking Paseo CLI directly via `Paseo.exe` (`ELECTRON_RUN_AS_NODE=1`, `CREATE_NO_WINDOW`) without `cmd.exe` newline truncation or console flashing.
- Add 6 `dev_*` tools (`dev_list_projects`, `dev_list_sessions`, `dev_inspect_session`, `dev_start_task`, `dev_send_followup`, `dev_stop_session`) with `GuardClass::DevSafe` / `GuardClass::DevWrite` and `LiveJobKind::Paseo`.
- Update `LIVE_SYSTEM_INSTRUCTION` with the unified router and Voice -> Structured Engineering Prompt contract.
- Add `paseo_pump` background poller in `session_loop.rs` and `LiveJobKind::Paseo` cancellation in `manager.rs`.
- Upgrade `ConfirmOsCard.tsx` and `LiveVoicePanel.tsx` to render structured engineering prompt previews and `OMP` job badges cleanly.
