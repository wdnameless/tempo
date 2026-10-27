# Proposal: voice-operator

## Why
Tempo Live can already dispatch Hermes runs, but the user experience stops
at fire-and-forget: nothing is spoken until the run finishes, Gemini has no
dedicated "delegate this task" tool with guidance on when to use it, and
Hermes agents have no Tempo-side profile telling them to prefer
deterministic `cli-anything` CLIs over fragile GUI automation.

## What changes
1. **Progress narration (R02).** The Hermes completion poller is extended
   into a progress pump: it subscribes to the gateway SSE event stream
   (`GET /v1/runs/{id}/events`) per open run and turns `tool.started` /
   `tool.completed` / `reasoning.available` into short spoken Russian
   updates through the existing announcement path
   (`live://transcript` model turn + `OutboundMsg::Text`). Falls back to
   status polling when SSE is unavailable. Rate-limited so narration never
   talks over the user (max one update per ~8s, skipped while the user
   speaks).
2. **`hermes_task` tool (R01).** A new Gemini-facing tool declaration with a
   prompt that teaches the model when to delegate (open-ended, multi-step,
   dev work) vs handle locally (chat, Tempo-native actions, quick OS
   toggles). Same access gates as `hermes_dispatch` (ask/apps/full).
3. **cli-anything operator profile (R03).** A shipped markdown profile that
   Hermes agents receive with dispatched tasks: prefer
   `cli-anything-<app> --json` for app control, invoke via
   `python.exe -m …` on Windows, never assume bash/fcntl, report progress
   in short Russian status lines the narrator can speak.

## Non-goals
OMP/Paseo backends; new access levels; changes to Hermes or cli-anything
upstream. The old `hermes_dispatch` tool stays (contract unchanged).
