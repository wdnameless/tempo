# Recon — Alarms canvas redesign + two real defects

Worktree: `D:/WORK/Alarmer/.tmp/wt-alarms-canvas` (branch `slice/alarms-canvas`), isolated from the sibling STT session that holds the main checkout's lane gate.

## Bug 1 (P0): mirror-persist wipes alarms created outside App state
`StoreService.persist({ alarms })` (`src/services/store.ts:483-499`) treats the passed array as **the whole set**: every DB row not in it is soft-deleted (`alarmsRepo.remove(id)`).

- `AIScheduleIntake.handleApply` writes via `applyAlarms()` (`src/services/alarms.ts:276`) → inserts rows, emits `data-changed('alarms')` → `App` re-reads (`src/App.tsx:354`) and re-renders — but the intake's own `onApplied` does not hand the new list to App.
- Meanwhile `Alarms.tsx` `onUpdateAlarms` (`src/App.tsx:602`) persists the *stale* list, and its stale closure deletes the newcomer.

Evidence from the user's live DB (`sync_outbox` journal, `D:\progg\Tempo\data\tempo.db`):
```
118 insert  alarm_...rw4fe  "Разминка: 5-7 минут ходьбы"
127 delete  alarm_...rw4fe  deleted_at=17:25:59.640
130 delete  alarm_...rw4fe  deleted_at=17:25:59.681
```
Three AI alarms the user could see in the ringing/missed banner are `deleted_at NOT NULL` → list shows 0, "No alarms".

## Bug 2 (P1): intake primary button invisible
`AIScheduleIntake.tsx:213` / `:367` use `bg-[var(--accent)] text-white`. The active theme's accent is white (`--accent: #ffffff`), so the button is white-on-white with no border — matches the user's screenshot.

## Feature: Pomodoro-like surface
Pomodoro lives on `DashboardView` (`src/components/DashboardView.tsx`) with `WinterCanvas` full-bleed background + floating translucent panels; Alarms is a plain scrolling column of cards on flat `var(--bg)`.

Acceptance check (observable):
- Alarms view renders full-bleed background (canvas) with transparent panels over it; list is the hero; creation is one obvious action; buttons legible on the active (white-accent) theme.
- After AI intake apply, the created alarms survive and appear in the list (no `deleted_at` on fresh rows).

Files touched: `src/services/store.ts` (persist), `src/App.tsx` (wiring), `src/components/Alarms.tsx`, `src/components/AIScheduleIntake.tsx`, `src/components/AlarmEditorSheet.tsx`, `src/App.tsx` padding, i18n labels.
