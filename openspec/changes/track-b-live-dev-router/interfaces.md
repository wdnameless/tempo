# Interfaces: track-b-live-dev-router

## Rust (`src-tauri/src/live/`)
1. `paseo::DevTaskRequest`:
   `{ project_path: String, title: String, tier: String, goal: String, context: Option<String>, constraints: Option<String>, acceptance: Option<String>, use_worktree: bool, provider: Option<String> }`
2. Pure testable helpers in `paseo.rs`:
   - `compose_structured_dev_prompt(req: &DevTaskRequest) -> String`
   - `format_confirm_preview(req: &DevTaskRequest) -> String`
   - `parse_projects_json(raw: &str) -> Result<Vec<PaseoProject>, String>`
   - `parse_sessions_json(raw: &str) -> Result<Vec<PaseoSessionSummary>, String>`
   - `parse_inspect_json(raw: &str) -> Result<PaseoSessionDetail, String>`
   - `parse_paseo_cmd_bundled_path(cmd_contents: &str) -> Option<PathBuf>`
3. `types.rs`:
   - `GuardClass::{DevSafe, DevWrite}`: `DevSafe => Allow` always; `DevWrite`: `Ask => Confirm` (or `Allow` if `auto_approve`), `Apps => Deny`, `Full => Allow`.
   - `LiveJobKind::Paseo` (`#[serde(rename = "paseo")]`).
   - `route_tool_call`: `dev_list_*`/`dev_inspect_*` -> `(Tier::Internal, CancelScope::Abandon)`; `dev_start_task`/`dev_send_followup`/`dev_stop_session` -> `(Tier::Internal, CancelScope::Survive)`.
4. Wire confirm kinds emitted on `live://confirm`:
   - `"dev_task"`, `"dev_followup"`, `"dev_stop"`.
5. Wire job kind emitted on `live://job`:
   - `"paseo"`.

## Frontend (`src/services/liveVoice.ts`, `src/components/ConfirmOsCard.tsx`, `src/components/LiveVoicePanel.tsx`, `src/services/i18n.ts`)
1. `LiveJobKind = 'hermes' | 'mcp' | 'paseo'`.
2. `LiveConfirmRequest.kind` supports `'dev_task' | 'dev_followup' | 'dev_stop'` in addition to existing kinds.
3. `ConfirmOsCard`: renders accent engineering prompt preview (`max-h-60 overflow-y-auto`, prompt label, approve label) for `dev_*` kinds while preserving `data-testid="confirm-os-card"`, `confirm-os-kind`, `confirm-os-command`, `confirm-os-approve-btn`, `confirm-os-decline-btn`.
4. `LiveVoicePanel`: renders `OMP` badge/label for `job.kind === 'paseo'` with cancel support.
