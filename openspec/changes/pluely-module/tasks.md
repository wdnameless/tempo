# Tasks: pluely-module

Dependency graph. Wave 3 launches the ready frontier (disjoint files).

## Frontier 1 — slice 1 (parallel, this session)

- [x] T-rust — `src-tauri/src/interview/` (mod/store), migrations, `interview_*` commands + handler registration. Zone: src-tauri/**. blocked-by: —
- [x] T-ui — `InterviewView` + session/answers services + App.tsx nav/tab wiring + locales. Zone: src/**. blocked-by: — (contract frozen in interfaces.md)

## Integration (parent)

- [x] Gate: `bun run check` + `cargo test` green; CDP smoke (tab renders, session starts); reviewer delete-list; blind oracle vs manifest.md. → oracle.md ACCEPT 2026-11-03.

## Follow-up slices (scheduled, blocked-by: slice 1 ACCEPT)

- [x] S2 — chats history UI + prompts CRUD UI (R02b). Shipped 2026-11-03: history.ts client, HistoryPanel, PromptsPanel, TurnBubble, InterviewView sub-tabs, default-prompt wiring; gates tsc 0 / eslint clean / vitest 27/27 + CDP smoke.
- [x] S3 — RAG upload (.txt/.md) + toggles (R02c). Shipped 2026-11-03: migration 11 interview_docs, 4 doc commands, ContextPanel (FileReader upload ≤200KB, toggles, two-click delete), Reference injection in buildPrompt (4k cap), session-cached enabled docs; gates tsc 0 / eslint clean / vitest 38/38 / cargo 7/7 / clippy 0 + CDP smoke.
- [x] S4 — scoring + corrections + self-learning (R02d). Shipped 2026-11-03: migration 12 rules+scores, 6 commands, scoring.ts (prompt+parse+clamp), RulesPanel Learn tab, capture buttons both feeds, Rules injection in system (5x500), score action in HistoryPanel; gates tsc 0 / eslint clean / vitest 64/64 / cargo 12/12 / clippy 0 + CDP smoke.
