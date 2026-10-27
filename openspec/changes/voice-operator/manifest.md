# Requirements manifest: voice-operator (T2)

Source: user messages 2026-10-27 + T1 recon `.workflow/recon-cli-anything.md`.
Verbatim quotes per row; oracle judges the running product against these.

## R01 — Delegate to Hermes when the task exceeds local tools
> «Я хочу чтобы наш ИИ агент мог полностью управлять пк и если не может то
> будет использовать других агентов»
Gemini (Tempo Live) gets a `hermes_task` tool: natural-language task →
Hermes gateway run. The model decides local vs delegate; delegation works
for open-ended tasks (dev work, multi-step chores), not just allow-listed apps.

## R02 — Open Hermes, prompt it, narrate progress
> «Например открывать мой hermes agent и писать промты туда и объяснять мне
> и следить за прогресс»
Firing a Hermes run streams progress events (SSE `tool.started` /
`tool.completed` / `reasoning.available`) into spoken narration: the user
hears what Hermes is doing while it works, plus a final spoken summary.
Progress also lands in the Live transcript as model turns.

## R03 — Ship the cli-anything operator profile
> «Делай» (approving: «SSE-прогресс в наррацию + hermes_task тул у Gemini +
> опциональный cli-anything профиль для Hermes-агентов»)
Tempo ships a profile doc telling Hermes agents to prefer `cli-anything-<app>`
CLIs for deterministic app control (GIMP/Blender/LibreOffice/…) over fragile
GUI automation, with Windows invocation rules (`python.exe -m …`, no bash
wrappers, no fcntl locking assumptions).

## Non-goals (Wave 1 scoping)
- OMP/Paseo backends: architecture allows more dispatch backends, but only
  Hermes ships in this change.
- New access levels: existing AccessLevel ask/apps/full gates Hermes dispatch
  (shipped); no new levels.
- No changes to Hermes itself or to cli-anything upstream.
