# Requirements Manifest — Alarms canvas redesign (T2)

Date: 2026-09-24. Isolated worktree `slice/alarms-canvas`.

| ID | Requirement | Verbatim source | Status |
|----|-------------|-----------------|--------|
| R01 | Много свободного места на экране будильников | «я хочу много свободного места» | in-spec |
| R02 | Удобный функционал создания будильников | «и удобный функционал создания будильников» | in-spec |
| R03 | Вкладка будильников выглядит как вкладка Pomodoro | «Чтобы он был похож на вот нашу вкладу pomodoro» | in-spec |
| R04 | Интерфейс будильников в целом не устраивает | «Мне не нравиться наш интерфейс» | in-spec |
| R05 | (defect) Созданные ИИ будильники должны сохраняться, а не пропадать | user screenshot: list «0 / No alarms» while «Пропущено сегодня: 3» | in-spec |
| R06 | (defect) Кнопки на вкладке будильников должны быть видимы на активной теме | user screenshot: white-on-white «Расставить будильники» | in-spec |

## Evidence for R05 (from the user's live DB journal)
`alarms` rows `alarm_...rw4fe`, `...c1wo3`, `...alop6` (Разминка / Силовой блок / Вечерняя прогулка):
`insert` then `op: delete` within the same second — soft-deleted, so the list reads empty while the Rust scheduler had already rung them.
Root cause: `StoreService.persist({alarms})` deletes every DB row absent from the array it is handed (`src/services/store.ts:483-499`), and the Alarms screen hands it a stale list.

## Non-goals
- Rust scheduler, repeat semantics, ringing overlay logic — untouched.
- Other screens (Tasks, Notes, Pomodoro internals) — untouched except App padding for the canvas.
