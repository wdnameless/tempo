# Interfaces: voice-operator

Ousterhout: narrow consumer seams, deep implementations. Zones are disjoint.

## Shared contracts (frozen)
- Narration reuses the existing announcement path: `live://transcript`
  model turn (`final: true`, id `<uuid>:final`) + `OutboundMsg::Text`.
  No new IPC events, no UI changes.
- Hermes gateway base + bearer auth unchanged (`hermes::DEFAULT_BASE_URL`,
  `resolve_key`). SSE is additive: polling remains the fallback.
- Access gates unchanged: `ask` confirms dispatch, `apps` denies with
  `access_denied_apps_only`, `full` pre-approves. `hermes_task` follows
  the same matrix as `hermes_dispatch`.

## Rust: SSE + narration (T-sse, owner: fixer)
- `live/hermes.rs`:
  `pub struct HermesProgress { pub kind: HermesProgressKind, pub text: String }`
  `pub enum HermesProgressKind { ToolStarted, ToolCompleted, Reasoning }`
  `pub async fn subscribe_progress(key, base, run_id) -> Result<mpsc::Receiver<HermesProgress>, HermesError>`
  (SSE `GET /v1/runs/{id}/events`, parses `tool.*`/`reasoning.*` events;
  returns error when the endpoint is missing so the caller falls back.)
- `live/mod.rs` session loop: per-run progress task, narration throttle
  (≥8s between spoken updates, skip while user speaks — reuse the VAD /
  speaking state already in the loop), completion path untouched.
- Tests: SSE parser unit tests over canned event streams; throttle unit
  test; mock-gateway integration test. No live gateway needed.

## Rust: hermes_task tool (T-tool, owner: fixer)
- `live/mod.rs::default_tool_declarations` gains `hermes_task {task,
  context?}` with a delegate-vs-local guidance prompt (RU, short).
- Dispatcher arm mirrors `hermes_dispatch` (same gates, same confirm card,
  same open-runs registry + logging). `hermes_status` unchanged.
- Tests: declaration present + dispatcher gate matrix for the new tool.

## Profile doc (T-profile, owner: fixer)
- New `src-tauri/src/live/hermes_operator_profile.md` (shipped via
  `include_str!`, no runtime file dependency): cli-anything preference
  rules, Windows invocation rules, progress-reporting format.
- Dispatch attaches the profile text to the Hermes `input` (prefix block).
- Tests: profile non-empty + attached (assert on composed input builder).

## Domain ownership
- `live/hermes.rs` SSE + `live/mod.rs` pump → T-sse; declarations +
  dispatcher arm → T-tool; profile doc + attach → T-profile. The three
  touch `live/mod.rs` in disjoint regions (pump / declarations+arm /
  none) — parent serializes if the merge conflicts.
