# Design: autonomous-operator-suite

## Slice 1 (Epic 3): Self-Configuration & Self-Improvement (`self_config.rs`)

### Architecture
A decoupled vertical slice `src-tauri/src/live/self_config.rs` owns all self-configuration operations so neither `dispatch.rs` nor `extensions/mod.rs` bloats:

| Tool | Class | Behavior |
|---|---|---|
| `tempo_config_get` | Read-only (`DevSafe`) | Returns active `LiveSettings` (model, voice, language, accessLevel, endpointingMs, interruptionMode, autoApprove, mcpServers), `skillsDir`, `pluginsDir`, and active counts. |
| `tempo_config_update` | Write (`DevWrite`, confirm at `Ask`, deny at `Apps`) | Applies validated patch to `LiveSettings` (excluding destructive bypasses), records a JSON rollback snapshot, emits `live://config-updated` so the frontend persists prefs via `setPref`. |
| `tempo_skill_list` | Read-only (`DevSafe`) | Lists discovered `SKILL.md` skills from `ExtensionsManager` (`id`, `name`, `description`, `enabled`, `triggers`, `path`). |
| `tempo_skill_install` | Write (`DevWrite`) | Creates or updates `<data_dir>/skills/<id>/SKILL.md` either from `instructions` text or by importing a local markdown file (`source_path`, checked against `is_sensitive_path`), enables it, records snapshot, emits `ext://skills-updated`, and injects updated skill instructions into the live session via `ContextInject`. |
| `tempo_skill_toggle` | Write (`DevWrite`) | Enables/disables a skill by `id`, persists state, emits `ext://skills-updated`. |
| `tempo_skill_delete` | Write (`DevWrite`) | Saves backup snapshot then deletes `<id>` from `skills_dir`, emits `ext://skills-updated`. |
| `tempo_mcp_list` | Read-only (`DevSafe`) | Lists configured MCP servers (`name`, `program`, `args`, `cwd`, `readOnlyTools`) and currently discovered `mcp__*` tool names. |
| `tempo_mcp_register` | Write (`DevWrite`) | Validates spec (`name` without `__`, non-empty `program`), optionally probes it (`test_first: true` default), adds/updates `LiveSettings.mcp_servers`, syncs `McpSupervisor`, discovers its tools immediately (hot-reload), pushes updated declarations to Gemini Live via `push_tool_update` (`contextUpdate`), and emits `live://config-updated` so frontend persists `tempo_live_mcp_servers`. |
| `tempo_mcp_remove` | Write (`DevWrite`) | Removes server by `name`, kills any checked-out child for that server, clears its `mcp_tools`, pushes updated tool list via `push_tool_update`, and emits `live://config-updated`. |
| `tempo_mcp_test` | Read-only (`DevSafe`) | Probes either a named configured server or an ad-hoc `{name, program, args, cwd, env}` spec and returns latency, tool count/summaries (with `readOnly` flags), and resources. |

### Safety & Persistence Guarantees
1. **No Hermes required**: `LIVE_SYSTEM_INSTRUCTION` directs the Live agent to configure Tempo, skills, and MCP servers directly via `tempo_config_*`, `tempo_skill_*`, and `tempo_mcp_*`.
2. **Rollback-ready snapshots**: Every mutating self-config call writes a lightweight timestamped JSON backup in `<data_dir>/checkpoints/self_config/` (capped ring of 30 entries) so Epic 2's rollback engine can undo config/skill/MCP changes atomically.
3. **Frontend Pref Sync**: Because `LiveSettings` prefs are persisted by the webview (`settings.ts`), backend self-config mutations emit `live://config-updated` carrying the updated `LiveSettings` payload; `LiveVoice` / `liveSettings.ts` listens and writes the normalized fields to `setPref` without re-invoking `live_settings_set`.
4. **Hot MCP Activation**: `tempo_mcp_register` and `tempo_mcp_remove` update `McpSupervisor` + `mcp_tools` even while a Live session is active (for that single server only, without touching unrelated in-flight servers) and call `push_tool_update()` so Gemini can call the newly registered MCP tools immediately.

---

## Slice 2 (Epic 2): Live Task Ledger, DAG & Rollback
- **Backend**: `src-tauri/src/live/task_ledger.rs` + `src-tauri/src/live/checkpoints.rs`
  - Unified `AgentTaskRecord { id, parent_id, depends_on, kind, title, status, created_at_ms, updated_at_ms, logs, checkpoint_id, rollback_available }`.
  - Pre-action checkpoint capture for `fs_write_file`, `fs_edit_file`, `git_checkout`, `git_commit`, `tempo_config_*`, `tempo_skill_*`, `tempo_mcp_*`.
  - Tauri commands: `live_tasks_list`, `live_task_create`, `live_task_approve`, `live_task_cancel`, `live_task_rollback`, plus `live://task-updated` events.
- **Frontend**: `src/services/liveTasks.ts` + `src/components/LiveTasksDrawer.tsx` integrated into `LiveHubView.tsx` / `LiveVoicePanel.tsx`.
  - Live DAG dependency graph (nodes + blocking edges), status badges, step logs, Approve / Cancel / Rollback controls.
  - Optional toggle `"Зеркалировать в To-Do (Агент)"` syncing tasks into a dedicated `"Агент"` list via `src/services/tasks.ts`.

---

## Slice 3 (Epic 1): Interview Live Transcript, Cues & Voice Fact-Checker
- **Backend**: `interview_fact_check(query, context)` command in `src-tauri/src/interview/mod.rs` calling `crate::live::web::search_web` with fast timeout + structured citations.
- **Frontend**:
  - `src/services/interview/factCheck.ts`: pure voice trigger parser (`«проверь …»`, `«фактчек …»`, `«fact check …»`, configurable trigger phrases) + fact-check verdict card model.
  - `src/services/interview/session.ts` & `InterviewView.tsx`: rolling full-conversation dual-speaker transcript (`me` / `them` with timestamps) continuously fed into streaming hint/reply generation, plus instant fact-check cards via voice trigger, button, or shortcut, mirrored in `PillPanel.tsx`.
