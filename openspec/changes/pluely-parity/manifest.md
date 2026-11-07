# Requirements manifest: pluely-parity (T2)

Source: user brief 2026-11-04 + screenshot + Wave 0 widget (2 rounds). Oracle judges the running product against these rows only.

## Requirement rows (machine-readable)

| ID | Verbatim user quote | Status |
|---|---|---|
| R01 | «я хочу копию 1 в 1 по функционалу который у нас есть» | in-spec |
| R02 | widget method: «Функционал 1:1, код свой» | in-spec |
| R03 | widget shell: «Пилюля + таб» | in-spec |
| R04 | widget stt: «Движок TEMPO + loopback» | in-spec |
| R05 | widget proof: «Чеклист + CDP smoke» | in-spec |
| R06 | widget shell_scope: «Шелл остаётся TEMPO» | in-spec |
| R07 | widget shortcuts: «Контекстный Esc + 9 как есть» | in-spec |

## R01 — Functional copy 1:1 of what Pluely does [in-spec]

> «я хочу копию 1 в 1 по функционалу который у нас есть»

Parity groups (from 48-behavior inventory): (a) pill overlay: floating always-on-top draggable bar, Dictation/Meeting modes, waveform/mic/AI indicators, pin, stealth toggle, code-mode button, opacity 20–100%; (b) live loop: dual-stream mic+loopback with me/them tags, flush timers, turn-gate banner with force-answer, instant RU/EN fillers before first token, auto-ask vs manual + monologue buffer; (c) answer modes: interview/thought (amber trace, copy excludes trace)/livecode (plan→code→narration); (d) feed: subtitle rows, correction pencil → vocab, thumbs up/down + dislike reasons → style, rule-candidate banner, behavior-watch prompt; (e) dashboard: chats search+export incl. view/:id audio/attach/manual-send, prompts search+templates+wizard, shortcuts rebind+recorder+conflicts, screenshot configs, audio devices+levels, responses presets, models hub (TEMPO catalog), dev-space providers+keys+model discovery+ping; (f) RAG: resume/vacancy upload+paste+toggles, job profiles, memory search hits in prompt; (g) TEMPO scoring preserved (Pluely lacks it — must not regress).
Pass: CDP checklist per group on running product.

## R02 — Own code, no GPL in tree [in-spec]

> widget method: «Функционал 1:1, код свой»

Implementers never open D:/WORK/Pluely sources; behavior reference = this manifest + inventory anchors read by orchestrator only. Pass: clean-room grep 0; CONTEXT.md no-GPL intact.

## R03 — Pill + tab shell [in-spec]

> widget shell: «Пилюля + таб»

Live session floats in `interview-pill` window over calls; history/settings stay in the Interview tab. Pass: CDP drives pill window (show/hide/drag/pin/opacity), tab keeps 5 sub-tabs.

## R04 — TEMPO engine + loopback [in-spec]

> widget stt: «Движок TEMPO + loopback»

Dual-stream «я/собеседник» on TEMPO transcribe-cpp + WASAPI loopback; no sidecar/ports/binaries. Pass: two tagged streams assemble; grep 9877/pluely-asr clean.

## R05 — Checklist + CDP proof [in-spec]

> widget proof: «Чеклист + CDP smoke»

Acceptance = behavior checklist executed via CDP transcripts, not demos. Pass: oracle.md cites CDP evidence per R01 group.

## R06 — TEMPO shell stays [in-spec]

> widget shell_scope: «Шелл остаётся TEMPO»

Tray/updater/autostart/single-instance remain TEMPO's; Pluely shell texts not ported. Pass: tray menu + updater endpoint unchanged.

## R07 — Contextual Esc + 9 Pluely keys [in-spec]

> widget shortcuts: «Контекстный Esc + 9 как есть»

Ctrl+\, Ctrl+Shift+D/M/A/I/K/L/S + arrows as in Pluely; Esc hides visible pill else cancels dictation. Pass: key events verified via CDP + registry lists them rebindable.

## Non-goals (Wave 1 scoping)

- Pluely app shell (tray/updater/autostart/single-instance), pluely-asr sidecar, sqlite-vec, cloud STT providers, mermaid/cytoscape/shiki.
- PDF/DOCX parsing: decided inside RAG slice (new dep or defer).
- TEMPO scoring/report cards: preserved, not removed (superset over Pluely).
