# Recon — Alarms: no hourglass, no schedule panel

Tier T1. Files touched:
- `src/components/WinterCanvas.tsx` — new optional prop `showHourglass?: boolean` (default `true`), the central wireframe hourglasses + their centre star/halo are drawn only when it is on; ref synced in an effect (React refs must not be written during render — eslint `react-hooks/refs` caught the first attempt).
- `src/components/Alarms.tsx` — `<WinterCanvas showHourglass={false} />`; the `Расписание дня` disclosure button, its collapsible `AIScheduleIntake` card, its state and now-unused imports (`Sparkles`, `ChevronDown`, `AIScheduleIntake`) removed.
- `src/components/__tests__/Alarms.test.tsx` — the intake-toggle test became a removal contract (no `ai-schedule-intake`, no `toggle-ai-intake`).

Why removal is safe for the user's stated workflow: the AI sidebar already covers it — `AIChatDrawer` compiles `create_alarms` via `AICompilerService.compileIntent` (AIChatDrawer.tsx:451-461), shows the same confirmation card before writing, and persists through `applyAlarms`. `AIScheduleIntake.tsx` stays in the tree as a component with its own tests.

Acceptance check (observable):
- Alarms view: ambient canvas shows only grid + stars, no hourglass; no `Расписание дня` control; quick presets and `+ Новый будильник` unchanged.
- Pomodoro (Dashboard): hourglass still rendered (prop default true) — verified by screenshot.
- `bun run check` green (79 files, 821 tests).
