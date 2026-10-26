# Tasks: live-batch

Dependency graph. Wave 3 launches the ready frontier (disjoint files);
the Hermes slice builds on the crash slice's status contract.

## Frontier 1 (parallel)
- [ ] T-crash-rust — Full `LiveStatus` at reconnect (`mod.rs:1166`) and
      await-arm (`mod.rs:1329`) emission sites. blocked-by: —
- [ ] T-crash-ts — Merge partial `live://state` over previous status in
      `liveVoice.subscribe`; `status.model` never undefined at render.
      blocked-by: —
- [ ] T-history — Buffer model chunks, final `live://transcript` on
      `TurnComplete`; frontend appends interim deltas, persists finals.
      blocked-by: —
- [ ] T-design — Single-config header, orb+hearing merge, pill hidden while
      drawer open. blocked-by: —

## Frontier 2 (after Frontier 1 green)
- [ ] T-hermes-core — `hermes.rs`: gateway client (dispatch/status/stop),
      key resolution, `hermes_dispatch`/`hermes_status` declarations +
      dispatcher arms, completion announced into the call. blocked-by:
      T-crash-rust
- [ ] T-access — `accessLevel` in settings (rust+ts+Settings UI), gates
      Hermes dispatch + OS tools. blocked-by: T-hermes-core

## Integration (parent)
- [ ] Full gate (clippy/cargo/tsc/vitest) + live smoke + blind oracle.
