# Proposal: Live batch — crash, design, full history, Hermes bridge

## Why
The Live voice agent works but is fenced in: a reconnect crashes the whole
UI (partial `live://state` without `model`), the panel shows the running
config twice in two places, model answers never reach the conversation
history (backend never finalizes them), and the agent can only launch
allow-listed apps. The user wants a universal voice operator: Gemini Live
for the conversation, Hermes for real computer work, with a user-chosen
access level.

## What changes
1. **Crash (R01).** Backend emits full `LiveStatus` at the reconnect and
   await-arm sites; frontend merges partial `live://state` payloads over the
   previous status instead of replacing it.
2. **Design (R02).** Panel header shows one running config (model short id +
   voice); the mic-bars strip merges into the orb block as a labelled
   "hearing" row; the dictation pill is hidden whenever the assistant drawer
   is open so it cannot cover the chat input.
3. **History (R03).** Backend buffers model transcript chunks per turn and
   emits one final `live://transcript` on `TurnComplete`; frontend appends
   interim model deltas instead of overwriting, persists final turns.
4. **Hermes bridge (R04).** New `hermes_dispatch` / `hermes_status` tools:
   fire-and-forget run via the local Hermes gateway (`POST
   127.0.0.1:8642/v1/runs`), status polls, completion announced back into
   the Live call. New `accessLevel` setting (`ask` / `apps` / `full`)
   gates Hermes dispatch and the existing OS tools; default `ask`.

## Non-goals
No changes to Hermes itself; no new VPS/server work; no STT changes; no
migration of old history rows. Call restarts still apply on model/voice
switch (unchanged).
