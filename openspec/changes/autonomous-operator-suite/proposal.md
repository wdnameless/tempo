# Proposal: autonomous-operator-suite

## Why
Tempo already provides a Gemini Live voice operator, an Extensions subsystem (`SKILL.md` + script plugins + MCP), and an Interview assistant, yet three critical gaps keep the user dependent on external agents (Hermes) or manual UI clicks:
1. **No self-configuration**: The Live agent cannot inspect or update its own Tempo configuration, install/toggle skills, or register/test MCP servers directly via the filesystem and Tauri backend without delegating to Hermes.
2. **Opaque background execution**: Delegated tasks, subagents, MCP calls, and file/git mutations lack a unified real-time process ledger with task dependencies (DAG), confirmation gating, optional To-Do mirroring, and atomic state rollback inside the Live chat UI.
3. **Interview real-time gaps**: The Interview module needs a continuous dual-speaker live transcript accumulating full dialogue context, automatic real-time reply cues grounded in that context, and an instant voice-triggered (plus hotkey/button) web fact-checker during live calls.

## Delivery Order (3 Vertical Slices, T2–T3)
1. **Epic 3 — Agent Self-Configuration & Self-Improvement (zero Hermes dependency)**
   - Direct Live tools (`tempo_config_*`, `tempo_skill_*`, `tempo_mcp_*`) backed by a dedicated `src-tauri/src/live/self_config.rs` slice + `ExtensionsManager` + `LiveManager`.
   - Filesystem-backed skill install (inline content or local `.md` path), live MCP registration with probe test and hot tool-list refresh (`push_tool_update`), and persisted `live://settings-synced` frontend sync.
   - Pre-mutation config/skill/MCP snapshots (foundation for Epic 2 rollback).
   - Remove Hermes dependency for Tempo self-configuration from `LIVE_SYSTEM_INSTRUCTION`.
2. **Epic 2 — Live Task Ledger, Dependency Graph (DAG) & State Rollback**
   - Unified backend+frontend process ledger tracking every background job, subagent, and mutating tool call (`pending_approval` → `blocked_by_dep` → `running` → `completed` / `failed` / `cancelled` / `rolled_back`).
   - Built-in chat drawer/panel in `LiveHubView` / `LiveVoicePanel` with DAG dependency visualization (`dependsOn`), live step logs, approval/cancel controls, and one-click rollback via pre-action checkpoints (file content snapshots, git `HEAD`/stash refs, config snapshots).
   - Optional mirroring of agent tasks into a dedicated `"Агент"` list in Tempo's To-Do store (`src/services/tasks.ts`).
3. **Epic 1 — Interview Live Transcript, Real-Time Reply Cues & Voice Fact-Checking**
   - Continuous dual-stream (`them` / `me`) live transcript with timestamps and rolling full-conversation context window fed into streaming reply/hint generation.
   - Real-time cue cards triggered automatically on interviewer utterances.
   - Voice-triggered web fact-checker (`«проверь…»`, `«фактчек…»`, `«fact check…»`) + hotkey/button trigger routed through `live/web.rs` (`web_search`) returning verdict + cited sources in both `InterviewView` and the stealth `Pill` overlay.

## Confirmed Design Decisions
- **Sequence**: Epic 3 → Epic 2 → Epic 1.
- **Interview Fact-Check Trigger**: Voice keyword phrases (`«проверь…»`, `«фактчек…»`, `«fact check…»`) in mic stream + hotkey/button fallback.
- **To-Do Integration**: Unified Processes/DAG/Rollback panel inside Live chat + optional mirror toggle to a dedicated `"Агент"` list in Tempo To-Do.

## Non-goals
- No dependency on Hermes for Tempo self-management.
- No bypass of user confirmation cards for mutating config/MCP/skill/disk operations in `Ask` mode.
- No breaking changes to existing `LiveSettings` or SQLite schemas (all new fields default cleanly).
