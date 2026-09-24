# Interfaces — alarms-canvas

## Fixed contracts (Slice 1, @fixer — data safety + contrast)
- `src/services/store.ts` → `StoreService.persist(patch)`:
  - `patch.alarms` becomes a **delta/authoritative-when-complete** contract: the service MUST NOT delete rows absent from the array unless the caller explicitly asks (`replaceAlarms: true`).
  - New signature: `persist(patch: Partial<PersistedState> & { replaceAlarms?: boolean })`. Default `replaceAlarms` = false.
- `src/App.tsx` → alarm wiring: the list it hands to `persist` is whatever `listAlarms()` / `onUpdateAlarms` last returned; no stale closures delete fresh rows.
- Contrast: primary buttons use `text-[var(--bg)]` on `bg-[var(--accent)]` (same pair as the Pomodoro/new-alarm button), never `text-white`.

## Visual contract (Slice 2, @designer — canvas surface)
- `src/components/Alarms.tsx` renders `<div class="relative w-full h-full overflow-hidden">` with `WinterCanvas` as the ambient background (same component Pomodoro uses) and content in floating panels (`bg-black/40 backdrop-blur-xl border-white/10`, as in `DashboardView`).
- `src/App.tsx` mounts the Alarms tab with `p-0` (join the `['dashboard','drawings','stats','stt']` list) so the canvas spans the content area.
- Panels are scrollable independently; the alarm list is the hero, creation is a single action, presets stay chips.
- No new dependencies; reuse `WinterCanvas`, `Card`, `Toggle`, existing i18n keys.

## Ownership (disjoint zones)
- Slice 1 owns: `src/services/store.ts`, alarm-related wiring in `src/App.tsx` (persist calls), `src/components/AIScheduleIntake.tsx` (button classes + `onApplied` handoff).
- Slice 2 owns: `src/components/Alarms.tsx`, `src/components/AlarmEditorSheet.tsx` (contrast + spacing), `src/App.tsx` padding class, i18n labels.
- Conflict rule: both touch `src/App.tsx` → Slice 1 first, Slice 2 after (serialized, not parallel).

## Tests
- Slice 1: `store` persist test (unseen rows survive; explicit delete still removes one), intake apply → rows `deleted_at IS NULL`.
- Slice 2: Alarms renders canvas + hero list; primary button class carries `var(--bg)` foreground; existing `Alarms`/`AlarmEditing`/`AlarmCenter` suites stay green.
