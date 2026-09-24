# Proposal — Alarms canvas redesign (Pomodoro-like surface) + alarm-loss fix

## Why
User: «Мне не нравиться наш интерфейс, я хочу много свободного места и удобный функционал создания будильников. Чтобы он был похож на вот нашу вкладу pomodoro».

Two concrete defects found while investigating the empty list in the same screenshots:
- alarms created by the AI intake are soft-deleted seconds after insertion (`StoreService.persist` mirror-delete with a stale list) — the list shows 0 while the backend rings them;
- the intake primary button renders white-on-white on the active white-accent theme.

## What
- Alarms view moves onto a full-bleed ambient canvas with floating translucent panels — the same visual language as Pomodoro (`DashboardView` + `WinterCanvas`), so the tab keeps its own space instead of a flat scrolling column.
- Creation becomes one obvious action; the editor opens as a compact sheet; quick presets stay as chips; the list is the hero with generous spacing.
- `create_alarms` intake result flows to App state so the mirror-persist cannot delete fresh rows; the persist path stops treating a partial list as "delete everything else".
- Primary buttons use an accent-contrast colour pair that is legible for white accents.

## Non-goals
- No changes to scheduler.rs, repeat semantics or the ringing takeover.
- No new dependencies; reuse `WinterCanvas`, existing theme tokens and UI kit.
