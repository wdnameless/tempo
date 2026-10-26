# Interfaces: live-batch

Ousterhout: narrow consumer seams, deep implementations. Ownership is
disjoint per task; shared contracts frozen below.

## Shared contracts (frozen)
- `live://state` payloads are PARTIAL by contract: consumers merge over the
  previous status. Producers SHOULD send full `LiveStatus`; any subset is
  legal. `model`/`vision`/flags absent ⇒ keep previous.
- `live://transcript` turns: `{ id, role, text, final, at }`. Backends MUST
  emit exactly one `final: true` per spoken turn. Interim chunks share the
  turn's stable id prefix (`<turn-uuid>:<seq>`); frontend appends by prefix.
- Hermes gateway base `http://127.0.0.1:8642`, bearer `API_SERVER_KEY`.

## Rust: crash (T-crash-rust, owner: fixer)
- `mod.rs` reconnect site → full `LiveStatus { state: Reconnecting, model:
  session_cfg.model.clone(), … }` (same shape as TurnComplete site).
- `mod.rs` await-arm site → full `LiveStatus` incl. `since_ms`/`error`.
- No new exports. Tests: emission-shape unit tests on the two sites.

## TS: crash (T-crash-ts, owner: fixer)
- `liveVoice.subscribe`: `cachedStatus = { ...cachedStatus, ...status }`
  with `??` fallbacks; `LiveVoicePanel` renders
  `(status.model ?? '').replace(...)`.
- No new exports. Tests: partial-payload merge test.

## Rust+TS: history (T-history, owner: fixer)
- `session.rs`: accumulate `OutputTranscription` text per turn; on
  `TurnComplete` emit final model turn (stable id).
- `LiveVoicePanel`: interim model chunks append by id-prefix; final turns
  persist via existing `appendLiveHistory`.
- No new IPC. Tests: parser finalization test; panel append test.

## TS: design (T-design, owner: designer)
- `LiveVoicePanel`: header = state dot + label + ONE config line
  (`{model-short} · {voice}`); orb block gains hearing row;
  `App.tsx`: `<DictationIndicator />` rendered only when `!isAiOpen`.
- No new exports. Tests: existing panel tests updated, no new suites.

## Rust: Hermes core (T-hermes-core, owner: fixer)
- New `src-tauri/src/live/hermes.rs`:
  `pub async fn dispatch(key, base, input, session_id) -> Result<HermesRun, HermesError>`
  `pub async fn status(key, base, run_id) -> Result<HermesRunStatus, HermesError>`
  `pub fn resolve_key() -> Result<String, HermesError>` (.env read; NO prompt surface)
  `pub enum HermesError { Unreachable, Unauthorized, Rejected(String), Timeout }`
- Tool declarations `hermes_dispatch {input, session_id?}`,
  `hermes_status {run_id}`; dispatcher arms: dispatch→`Confirm` unless
  access full; completion polled by session loop, announced via
  `live://transcript` model turn + TTS.
- Tests: client unit tests against mock HTTP (no live gateway needed).

## Rust+TS: access levels (T-access, owner: fixer)
- `LiveSettings.access_level: AccessLevel` (`ask|apps|full`, default `ask`,
  serde-defaulted); `live_settings_set` accepts `accessLevel`.
- Gates: `ask` ⇒ Hermes dispatch needs confirm card; `apps` ⇒ allow-list
  only, no Hermes; `full` ⇒ Hermes + OS tools without per-call confirm
  (shell/close keep confirm always).
- `SettingsView`: access-level select in the voice section.
- Tests: gate matrix test (level × tool → allowed/confirm/denied).

## Domain ownership
- `live/mod.rs` status emissions → T-crash-rust; `hermes.rs` new file →
  T-hermes-core; `liveVoice.ts`+panel → T-crash-ts/T-history/T-design
  (sequenced, one writer at a time per file — parent serializes).
