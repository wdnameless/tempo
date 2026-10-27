# Tasks: voice-operator

Dependency graph. Wave 3 launches the ready frontier (disjoint files).

## Frontier 1 (parallel)
- [ ] T-sse — SSE progress stream in `hermes.rs` + narration pump in the
      session loop. blocked-by: —
- [ ] T-tool — `hermes_task` declaration + dispatcher arm + access gating.
      blocked-by: —
- [ ] T-profile — cli-anything operator profile doc + attach to dispatch.
      blocked-by: —

## Integration (parent)
- [ ] Full gate (clippy/cargo/tsc/vitest) + live Hermes smoke + blind oracle.
