# Interfaces: pluely-module (slice 1)

Ousterhout: narrow consumer seams, deep implementations. Zones disjoint. Clean-room: implementers MUST NOT open D:/WORK/Pluely sources.

## Shared contracts (frozen)

- Naming: `interview` everywhere (code/commands/tables/i18n). UI label «Интервью». No `pluely` identifiers in shipped code.
- Roles: turn.role ∈ `question | answer | note`. Scenario ∈ `interview | chat | code`.
- TTS is OUT (user decision Oct 2026): no speech playback in InterviewView; STT language hints preserve tag casing and default to UI language (`tempo_lang`).
- Audio/AI reuse: frontend calls the EXISTING TEMPO stt invoke path and AI gateway service (T-ui reads src/services/stt.ts + AI service; no new Rust for audio/AI).

## Rust: interview store (T-rust, owner: fixer)

- NEW `src-tauri/src/interview/mod.rs`: `#[tauri::command]` fns following lib.rs convention; T-rust also edits `lib.rs` (`mod interview;` + handler lines, disjoint region).
  Commands: `interview_create_session(title?) -> id`, `interview_append_turn(session_id, role, text)`, `interview_list_sessions() -> [{id,title,updated_at}]`, `interview_get_session(id) -> {session, turns[]}`, `interview_delete_session(id)`, `interview_list_prompts()`, `interview_save_prompt(name, body)`, `interview_delete_prompt(id)`, `interview_set_default_prompt(id?)`.
- NEW `src-tauri/src/interview/store.rs`: rusqlite access via the existing storage connection helper (T-rust reads storage/ convention; no new pool).
- EDIT `src-tauri/src/storage/migrations.rs`: migration N+1 creates `interview_sessions(id TEXT PK, title TEXT, scenario TEXT DEFAULT 'interview', created_at INTEGER, updated_at INTEGER)`, `interview_turns(id TEXT PK, session_id TEXT, role TEXT, text TEXT, created_at INTEGER)`, `interview_prompts(id TEXT PK, name TEXT, body TEXT, is_default INTEGER DEFAULT 0, updated_at INTEGER)`; monotonic updated_at like the existing convention.
- Tests: store unit tests (create→append→get→delete, prompt default uniqueness) via `cargo test interview`.

## Frontend: live loop + feed (T-ui, owner: fixer)

- NEW `src/services/interview/session.ts`: assembler — `pushFinal(text)` accumulates; `flush()` emits a question on the 1200ms silence timer or manual trigger; scenario profiles `{flushMs, maxHistory, answerLen}` for interview/chat/code (own constants). Pure, unit-tested.
- NEW `src/services/interview/answers.ts`: `buildPrompt({scenario, base, history, question})` (base from default prompt or a short built-in RU/EN base; history cap; length cap) + `streamAnswer(prompt, onToken)` via the existing TEMPO AI streaming path. Unit-tested prompt builder.
- NEW `src/components/interview/InterviewView.tsx`: session controls (start/stop), live status, feed (question/answer/note bubbles), manual «Ответить» + «Остановить», error/empty states. Tailwind + var(--*) tokens, no new deps. `data-testid="interview-view"`.
- EDIT `src/App.tsx`: NavSection `{id:'interview', ...}` + ScreenId `'interview'` + getTabLabel + render `<InterviewView/>` + add to the p-0 list. EDIT locale files: `navInterview`, `interview_*` strings (RU+EN where locales exist).
- Tests: vitest for assembler + prompt builder; no DOM tests (CDP smoke is parent-owned).

## Domain ownership

- src-tauri/** → T-rust only. src/** + locales → T-ui only. lib.rs handler lines vs App.tsx lines never collide across agents. Shared contract changes need parent approval.
