# Proposal: pluely-parity

## Why

TEMPO 0.28.0 ships an interview *tab* (~30% of Pluely): mic-only single stream, no floating overlay, no dual-speaker loop, no thought/livecode modes, no corrections/feedback learning, no stealth. The user demands functional copy 1:1 of what Pluely does.

## What changes

Six slices over the frozen TEMPO seams (own code, GPL stays out):

1. **P1 pill shell (R03, R06, R07).** `interview-pill` window: floating draggable bar, Dictation/Meeting modes, indicators, pin/stealth/opacity, 10 shortcuts with contextual Esc, shortcut manager UI.
2. **P2 dual-stream loop (R04, R01b).** WASAPI loopback + mic with me/them tags, flush timers, turn-gate banner + force-answer, RU/EN fillers, auto-ask/manual + monologue buffer, net pre-warm.
3. **P3 answer modes + feed (R01c, R01d).** Thought-trace container, livecode plan→code→narration, subtitle feed, correction pencil → vocab, thumbs + dislike reasons, rule-candidate banner, behavior-watch.
4. **P4 dashboard (R01e).** Chats search/export + thread view, prompts search/templates/wizard, screenshot configs, audio devices, responses presets, models hub on TEMPO catalog, dev-space providers.
5. **P5 RAG + memory (R01f).** Resume/vacancy upload+paste+toggles, job profiles, FTS5 memory search injected in prompt. PDF/DOCX decided in-slice.
6. **P6 hardening + oracle.** Full checklist CDP, Stage B, blind oracle vs manifest.

## Non-goals

Pluely shell, sidecar, sqlite-vec, cloud STT, heavy renderers. Scoring preserved (superset).
