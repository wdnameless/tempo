# Recon: weakspot-qa-ui

## FixUiWeakspots (D-UI1–D-UI8)

- **D-UI1**: `main.tsx` renders `DbFatalError` screen with error message and retry button (`location.reload()`) instead of a blank screen when DB initialization fails.
- **D-UI2**: `SpeechPanel.tsx` replaces nested `<label><Toggle /><input /></label>` with a single `<Toggle>` control and separate `<label htmlFor="speech-global-toggle">`, resolving WCAG violation and duplicate toggle events.
- **D-UI3 & D-UI8**: `PlayerView.tsx` collapses side panels into tab controls (`Player` / `Playlists` / `Queue`) below 1100px or when AI drawer is open. When collapsed, tab bar replaces headings and heading divs are hidden; in 3-column mode headings are preserved and tab bar is hidden.
- **D-UI4**: `NotesView.tsx` provides a back-to-list button (`data-testid="notes-back-to-list-btn"`) in the narrow empty state, escaping the navigation trap.
- **D-UI5**: `DashboardView.tsx` dispatches `tempo:navigate` with `{ noteId }` payload on note click; `NotesView.tsx` listens to `tempo:navigate` with `{ noteId }` and selects/loads that exact note.
- **D-UI6**: Unified design tokens (`--surface-hover`, `--surface-active`, `--surface-elevated`, `--border-strong`, `--accent-amber`) added to `index.css`; hardcoded colors replaced in touched files.
- **D-UI7**: A11y keyboard support (`role="button"`, `tabIndex={0}`, Enter/Space key handlers) added to Calendar time-slots & event-cards, and PlayerView playlist & queue items.

## Intentional Behavior & Contract Changes

1. **Dashboard Note Navigation (`DashboardView.test.tsx`)**:
   - Note item click intentionally dispatches `CustomEvent('tempo:navigate', { detail: { noteId } })` instead of bare string `'notes'`.
   - `DashboardView.test.tsx:350` updated to expect `event.detail` matching `expect.objectContaining({ noteId: 'note-1' })`.
   - All Notes button (`ambient-notes-all`) continues to dispatch bare `'notes'`.
   - `NotesView.tsx` consumes `{ noteId }` payload to directly open and display the selected note.

## FlagshipDashboardAi (T2)

- **Flagship Visual Language Tokens**: Added `--surface-glass`, `--surface-card`, `--accent-glow`, `--danger`, `--danger-soft`, `--danger-border` to `index.css`.
- **Dashboard & AI Co-Pilot Consistency**: Floating ambient panels in `DashboardView.tsx` and preview cards in `AIChatDrawer.tsx` use unified `--surface-glass` backdrop-blur treatment and tokenized borders.
- **ThemeColors Bridge Removed**: `DashboardView.tsx` and `AIChatDrawer.tsx` removed internal dependencies and bridges on `ThemeColors`, using pure CSS custom properties exclusively.
- **Preview Cards Polish**: `ai-plan-preview` and `ai-confirm-preview-card` upgraded with flagship typography, tokenized danger banners, and clean action buttons while freezing testids (`ai-plan-preview`, `ai-plan-confirm`, `ai-plan-cancel`, `ai-confirm-btn`, `ai-cancel-btn`).
- **Visual Proof (State Method)**: Automated visual proof suite added in `src/components/__tests__/FlagshipVisualProof.test.tsx` verifying empty states, populated dashboard layouts, and preview cards.

## SmokeLive (T4)

### Harness Improvements
- **`scripts/app-qa.mjs`**:
  - Added multi-candidate binary resolution (`TEMPO_EXE`, `src-tauri/target/debug/tempo.exe`, `%LOCALAPPDATA%/Tempo/tempo.exe`, `D:/progg/Tempo/tempo.exe`).
  - Added `--user-data-dir` profile partitioning per run (`mkdtempSync` under `.tmp/qa-ud-*`) and propagated via both `WEBVIEW2_USER_DATA_FOLDER` and `--user-data-dir` argument.
  - Dynamic OS port allocation preserved.
- **`scripts/cdp.mjs`**:
  - Implemented scenario runner CLI: `--scenario A` and `--scenario B`.
  - Scenario A (alarm→event→stats): schedules once-alarm +1min, verifies fired event row in `alarm_events`, navigates to `StatsView`, awaits rendered stats, and captures debounced screenshot (`.tmp/scenario-a-stats.png`).
  - Scenario B (dialogue→draft→alarms): stubs plan dialogue draft intent (`tempo:ai-draft-plan`), verifies `[data-testid="ai-plan-preview"]`, clicks `[data-testid="ai-plan-confirm"]`, verifies created alarms in list, and captures debounced screenshot (`.tmp/scenario-b-plan.png`).
  - Strict timing discipline: all screenshots debounced after `document.fonts.ready` + `readyState === 'complete'` + 300ms delay; no sleep-guessing, explicit polling loops with deadlines.

### Live Execution Results
- **Scenario A (alarm→event→stats)**: **FAIL** (Blocker: CDP port unreachable)
- **Scenario B (dialogue→draft→alarms)**: **FAIL** (Blocked on Scenario A CDP prerequisite)

### Blocker Evidence & Root Cause
- Process execution verified: `scripts/app-qa.mjs` launches `tempo.exe`, which spawns `msedgewebview2.exe` with user-data partitioned to `.tmp/qa-ud-*`.
- Edge WebView2 Runtime v155.0.4283.62 ignores `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>` when instantiated through Wry.
- Inspection of running `msedgewebview2.exe` process arguments:
  ```
  msedgewebview2.exe --embedded-browser-webview=1 --webview-exe-name=tempo.exe --webview-exe-version=0.25.3 --user-data-dir="D:\TEMPO\repo\.tmp\qa-ud-...\EBWebView" --noerrdialogs --embedded-browser-webview-dpi-awareness=2 --autoplay-policy=no-user-gesture-required --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection ...
  ```
  Because Wry explicitly passes `options.put_AdditionalBrowserArguments` for autoplay policy and feature disables, WebView2 native loader suppresses external environment variable overrides.
- In accordance with constraints (no modifications to `src/` or `src-tauri/`), app source was not modified to work around the harness limitation.
