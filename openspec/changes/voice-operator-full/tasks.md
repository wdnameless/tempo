# Tasks: voice-operator-full

Dependency graph. T3 launches one T2 slice per ready frontier in an
isolated worktree; integration oracle at the end.

## Slice A — Live duplex hardening (T2)
- [x] A1 — Endpointing/interruption settings (LiveSettings fields +
      `live_settings_set` keys + Settings UI). blocked-by: —
- [x] A2 — Bundled-field parse + interaction-status TurnComplete deferral
      in `session.rs`/`mod.rs`. blocked-by: A1
- [x] A3 — Resumption history normalization (tool→text rewrite). blocked-by: A2

## Slice B — 3-tier router (T2)
- [x] B1 — MCP stdio client (`live/mcp.rs`: spawn, JSON-RPC, tools/list,
      tools/call) + unit tests over stub server. blocked-by: —
- [x] B2 — Server supervisor (config, spawn, health, restart) + Tier 1
      routing in dispatcher. blocked-by: B1
- [x] B3 — Grouped parallel calls (shared group id, single re-trigger) +
      per-call cancel on interruption. blocked-by: B2
- [x] B4 — GUI fallback coord audit ([0,1000]→DPI per monitor). blocked-by: —

## Slice C — Async dispatcher (T2)
- [x] C1 — Call-id-keyed worker pool, FunctionResponse re-injection.
      blocked-by: B3
- [x] C2 — Guard matrix (access level × auto_approve × tool class).
      blocked-by: C1

## Slice D — Host binding (T2)
- [x] D1 — Dynamic tool register/unregister + silent context inject
      commands. blocked-by: C1
- [x] D2 — Mic mute toggle + monitor/window switch + cursor-feedback
      event. blocked-by: D1

## Integration (parent)
- [x] Full gate (clippy/cargo/tsc/vitest) + live smoke + blind oracle.
