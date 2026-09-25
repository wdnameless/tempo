# Recon — adaptivity, text display, white accents

Tier T1. User: «Проблемы с адаптивностью и проблемы с отображением текста, акценты слишком белые» with a screenshot of the chat drawer covering the Alarms screen.

## Defect 1 — text invisible on the accent fill
`AIChatDrawer.tsx:738` — the user's message bubble was `bg-[var(--accent)] text-white`. With the accent at `#FFFFFF` that is white-on-white: the white slab in the screenshot with unreadable text. The same pair appeared on the model row, custom-model OK, alarm apply, and send buttons. Fixed by using the token that exists for exactly this (`--accent-fg`, already defined in `index.css:25`) plus an inline `color: var(--accent-fg, #000)` fallback, as `Alarms.tsx` already does for its primary button.

## Defect 2 — adaptivity: the drawer covered the app
`AIChatDrawer.tsx:506` was `fixed right-0 bottom-0 z-40` — an overlay, so `<main>` never shrank and the Alarms screen lost its right edge (the «+ Новый будильник» button, the clock badge, the row toggles). The drawer is now an in-flow flex sibling of `<main>` (`relative flex flex-col shrink-0 h-full`), so the main area contracts by `drawerWidth`. The width drag clamps to `window.innerWidth - 360` so the content area cannot be squeezed to nothing.

## Defect 3 — accents too white
`ACCENTS.white` was `#FFFFFF` and used as a solid fill on large surfaces, which reads as a light-theme patch inside an OLED-black app and glares. Now:
- the white accent is a cooled off-white `#E6E6EA` (CSS default matched in `index.css:24`);
- large surfaces stopped being accent fills at all — the user bubble is `bg-[var(--elevated)] border border-[var(--accent)]/35` with normal text, so the accent reads as a tint and stays legible for saturated accents too.

## Also cleaned
The designer's first pass introduced local aliases (`--surface-active`, `--foreground`, `--text-secondary`) that were not defined globally. Replaced with the design system's own tokens (`--elevated`, `--text`, `--text-muted`) so there is one vocabulary; `AIScheduleIntake.tsx:185` had the same stray token.

## Acceptance check (observable)
- Drawer open at 1280×800 and 1000×700: Alarms header (count, clock, create) and every row's toggle fully visible.
- Chat's user message legible on the white accent (dark text on tinted surface).
- Accent switch to blue/amber: solid fills keep `--accent-fg` text, tints stay readable.
- `bun run check` green (79 files / 825 tests).
