# Requirements manifest: Live batch (crash + design + history + Hermes)

Source: user message 2026-10-27 + 3 screenshots. Verbatim quotes per row;
the oracle judges the running product against these, never against the plan.

## R01 — No render crash on reconnect
> «Еще есть ошибки» + boundary screenshot `Cannot read properties of
> undefined (reading 'replace')` with component stack through AIChatDrawer.
Root cause proven: `src-tauri/src/live/mod.rs:1168` emits partial
`live://state` `{"state": "reconnecting"}` without `model`; the subscriber
overwrites the full status, and `LiveVoicePanel` `status.model.replace`
throws. Same latent shape at `mod.rs:1332` (missing `sinceMs`/`error`).
Fix: backend emits full `LiveStatus` at both sites; frontend merges partial
payloads defensively (missing fields keep previous values, never undefined).

## R02 — Unbroken Live panel design
> «Во-первых, поломанный дизайн.»
Screenshot evidence: header shows `Listening...` + model id while selects
below show a different model (`gemini-3.8-live` vs `gemini-3.1-flash` —
snapshot vs setting divergence); mic-bars block duplicates the orb block;
`TRANSCRIBING... HOLD_OR_TOGGLE` pill overlaps the chat input area.
Fix: single source of truth in the header (running config, not double
display), one signature visual (orb absorbs state label; mic bars stay only
as the "hearing" strip), dictation pill never renders over the drawer input.

## R03 — Complete conversation history
> «не полная converstations history» (screenshot: only `Вы` turns, zero
> Gemini turns).
Fix at the scout-proven drop point (Wave 1 recon): model turns must appear
in the panel list and persist via `liveHistory` exactly like user turns.

## R04 — Hermes as the computer-control backend
> «я хочу чтобы он мог работать с hermes agent или через него»
> «Сейчас у него список доступных приложений»
Tempo Live agent gains full-computer operation by dispatching through the
Hermes agent runtime on this machine (interface per scout report), replacing
the fixed allow-listed app launcher for open-ended tasks. Safety: Hermes
dispatch requires the existing OS-arm gate; every dispatch is logged with the
prompt + result summary; read-only probes need no arm.

## Non-goals
- No changes to Hermes itself (external runtime; Tempo is a client only).
- No new VPS/server work; no STT pipeline changes.
- No migration of old `liveHistory` rows (additive fields only).
