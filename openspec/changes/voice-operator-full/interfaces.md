# Interfaces: voice-operator-full

Ousterhout: narrow consumer seams, deep implementations. One writer per
file per slice; parent serializes shared-file slices.

## Shared contracts (frozen)
- All Live traffic stays on existing rails: 15 `live_*` Tauri commands +
  `live://state|transcript|tool(-done)|confirm` events. New commands follow
  `live_<verb>_<noun>` naming and return `Result<T, String>`.
- Rust-only product code (tokio). MCP servers run as child processes over
  stdio; no new runtime dependencies beyond `rmcp`-class crates if needed
  (prefer hand-rolled JSON-RPC over stdio to avoid dependency weight —
  decide in B1 with a 30-line spike both ways).
- Access levels ask/apps/full keep their meaning; `auto_approve` is a
  separate boolean pref defaulting to false.

## Slice A: duplex hardening (owner: T2-A)
- `live/session.rs`: `parse_server_message` handles bundled fields;
  `ServerEvent` gains `InteractionIdle(bool)` internal signal (not emitted).
- `live/mod.rs`: TurnComplete arm defers while interaction active + 800ms
  silence watchdog; resumption builder rewrites tool turns to text.
- `LiveSettings`: `endpointing_ms: u64`, `interruption_mode: String`
  (`server`|`local`), serde-defaulted; `live_settings_set` keys.
- Tests: parser unit tests (bundled, deferral), watchdog test with mock
  clock, normalization test. No live API needed.

## Slice B: router (owner: T2-B)
- New `live/mcp.rs`: `pub struct McpClient { spawn, list_tools,
  call_tool, close }`, `pub struct McpSupervisor { add_server, health,
  restart }`, `pub enum McpError { Spawn, Io, Protocol, Timeout }`.
- `live/mod.rs` dispatcher: `route_tool_call(name) -> Tier`; parallel group
  `group_id: String` shared across one model turn's calls; `cancel_scope`
  per call (Hermes runs survive interruption, OS actions cancel).
- `live/os.rs` + `live/vision.rs`: `pub fn grid_to_physical(x01k, y01k,
  monitor) -> (i32, i32)` with per-monitor DPI; audit existing click path.
- Tests: MCP client over stub stdio server; routing table test; group-id
  test; coord mapping test per DPI fixtures.

## Slice C: dispatcher (owner: T2-C)
- `live/mod.rs`: `pending_tools: HashMap<call_id, WorkerHandle>`;
  `spawn_tool_worker(call)`; re-injection via existing ToolResponse path;
  guard fn `pub fn guard(level, auto_approve, class) -> GuardVerdict
  { Allow, Confirm, Deny }`.
- Tests: worker completion re-injects; guard matrix exhaustive test.

## Slice D: host binding (owner: T2-D)
- Commands: `live_tools_register(declarations)`,
  `live_tools_unregister(names)`, `live_inject_context(text)`,
  `live_set_mic_muted(bool)`, `live_set_vision_target(monitor|window)`.
- Event: `live://cursor { x, y, action }` on GUI fallback executions.
- TS: `liveVoice.ts` methods + `LiveVoicePanel` indicators (no redesign).
- Tests: command round-trips; event emission test.

## Domain ownership
- `live/session.rs` → A; `live/mcp.rs` new → B; `live/mod.rs` dispatcher
  regions → B/C sequenced by parent; `live/os.rs`+`vision.rs` coords → B;
  host commands → D; TS Live files → D.
