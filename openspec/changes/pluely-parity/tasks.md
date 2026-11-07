# Tasks: pluely-parity

Dependency graph. Wave 3 launches the ready frontier (disjoint files).

## Frontier P1 — pill shell (first; unlocks P2/P3 surfaces)
- [x] P1-rust — `interview-pill` window builder + show/hide/drag/pin/opacity commands + stealth command + 10 shortcuts + Esc context. Zone: src-tauri/**. blocked-by: —
- [x] P1-ui — PillBar + docked panel + modes switch + indicators + opacity slider + shortcut manager screen. Zone: src/components/interview/pill/** + shortcuts screen. blocked-by: — (contract frozen)

## Frontier P2 — dual-stream loop (needs P1 commands for pill feed)
- [x] P2-rust — loopback pump + dual-stream events + net pre-warm. Zone: src-tauri/src/interview/loopback.rs + events. blocked-by: P1-rust
- [x] P2-ui — dual tags, turn-gate banner, fillers, auto-ask/manual, monologue buffer. Zone: src/services/interview/{dualStream,turnGate,fillers}.ts + PillFeed. blocked-by: P1-ui

## Frontier P3 — modes + feed (needs P2 assembler)
- [x] P3 — thought/livecode render + subtitle feed + corrections + thumbs/reasons + rule banner + behavior-watch. Zone: src/** interview. blocked-by: P2-ui

## Frontier P4 — dashboard (parallel with P3)
- [x] P4 — chats export/thread, prompts search/templates/wizard, screenshot/audio/responses/models/dev-space screens. Zone: src/** interview + settings. blocked-by: P1-ui

## Frontier P5 — RAG + memory (needs P4 settings surface)
- [x] P5 — resume/vacancy/job profiles + FTS5 memory + prompt grounding (+PDF/DOCX decision). Zone: src-tauri/src/interview/memory.rs + src/**. blocked-by: P4

## Integration (parent)
- [x] P6 — full checklist CDP + Stage B + blind oracle vs manifest.md.
