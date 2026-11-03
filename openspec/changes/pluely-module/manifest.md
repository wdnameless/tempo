# Requirements manifest: pluely-module (T2)

Source: user brief + Wave 0 widget 2026-11-03. Oracle judges the running product against these rows only.
## Requirement rows (machine-readable)

| ID | Verbatim user quote | Status |
|---|---|---|
| R01 | «хочу встроить этот софт в наш софт как отдельный модуль» | in-spec |
| R02a | «Весь Pluely целиком» (widget scope; slice 1 live core) | in-spec |
| R02b | «Весь Pluely целиком» (widget scope; slice 2 chats+prompts) | done |
| R02c | «Весь Pluely целиком» (widget scope; slice 3 RAG upload) | done |
| R02d | «Весь Pluely целиком» (widget scope; slice 4 scoring+learning) | done |
| R03 | widget license: «Clean-room реимплементация» | in-spec |
| R04 | widget ux: «Новый таб в главном окне» | in-spec |
| R05 | widget stt: «Оставить движок TEMPO» | in-spec |


## R01 — Pluely as a separate module inside TEMPO [slice 1: in-spec]

> «хочу встроить этот софт в наш софт как отдельный модуль»

Module lives as its own vertical slice (own nav tab, own Rust module, own DB tables). Pass: tab «Интервью» present; module code isolated under interview/ zones.

## R02a — Live interview core: listen → assemble → answer → feed [slice 1: in-spec]

> «Весь Pluely целиком» (widget scope; this row = slice 1 core)

Live loop: TEMPO STT transcripts assemble into questions, streaming AI answers render in a feed. Pass: CDP smoke starts a session and an answer turn appears in the feed.

## R02b — Chats history + system prompts [slice 2: done 2026-11-03]

> «Весь Pluely целиком» (widget scope; scheduled follow-up, tasks.md S2)

Conversation list + view + delete; prompt profiles CRUD + default. Shipped in S2 (HistoryPanel, PromptsPanel, default wiring); verified by CDP smoke.

## R02c — RAG context: resume/JD upload + toggles [slice 3: done 2026-11-03]

> «Весь Pluely целиком» (widget scope; scheduled follow-up, tasks.md S3)

.txt/.md upload, prompt injection toggles. Shipped in S3 (interview_docs, ContextPanel, Reference injection); verified by CDP smoke + DB rows.

## R02d — Mock-interview scoring + corrections + self-learning [slice 4: done 2026-11-03]

> «Весь Pluely целиком» (widget scope; scheduled follow-up, tasks.md S4)

Score/разбор, «взять как правило», learned rules applied. Shipped in S4 (interview_rules/scores, scoring.ts, RulesPanel, capture buttons, Rules injection); verified by CDP smoke + DB rows. Live capture click needs a real answer turn (LLM key) — path code-reviewed + client-tested.

## R03 — Clean-room: no GPL code enters TEMPO [slice 1: in-spec]

> widget license: «Clean-room реимплементация»

Implementers never open D:/WORK/Pluely sources; all code is TEMPO-native and original; CONTEXT.md no-GPL rule intact. Pass: reviewer confirms; no Pluely identifiers/strings in tree (grep).

## R04 — New tab in the main window [slice 1: in-spec]

> widget ux: «Новый таб в главном окне»

No separate window/pill in slice 1. Pass: CDP clicks sidebar → interview view renders.

## R05 — TEMPO STT engine, no sidecar [slice 1: in-spec]

> widget stt: «Оставить движок TEMPO»

No pluely-asr.exe, no TCP 9877–9882, no new binaries. Pass: grep clean; loop uses existing stt invoke path.

## Non-goals (Wave 1 scoping)

- Pluely pages covered by TEMPO equivalents are NOT reimplemented: audio devices, models catalog, shortcuts, screenshot, AI providers/dev-space, settings shell, updater, tray.
- Overlay pill / separate window: only if a later slice demands it.
- PDF parsing for RAG: slice 3 ships .txt/.md; .pdf deferred to its own decision (new dep).
- Cloud STT: pipeline stays local per TEMPO invariants.
