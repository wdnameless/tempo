# Recon: cdp-smoke-unblock + deep-analytics (stage 2)

## Wave 0/1 facts (3 scouts, 2026-10-21)

- Wry 0.55.1 (tauri 2.11.5): app sets no AdditionalBrowserArguments; Wry calls
  put_AdditionalBrowserArguments (autoplay + feature disables) → WebView2 v155
  suppresses env override. Injection: tauri.conf create:false + from_config in
  .setup() + .additional_browser_args() under triple gate. Secondary windows must
  share args or isolate user-data (0x8007139F risk).
- Analytics HAVE: StatsDigest flat counts, get_stats_digest/get_alarm_history/
  query_focus, perAlarm totals. LACK: missedByWeekday/Hour, WoW deltas, adherence
  trends, trigger thresholds. Cheapest: alarmStats() loop, computeStatsDigest seam.
  Budget risk: 50 raw events ~1.5k tokens → scalars only.
- Matrix: 14 views mapped; MISSING testids: lists, recordings; App.tsx:327 omits
  player from tempo:navigate allowlist. Flake risks: canvas rAF, 1s/30s tickers,
  audio polling → assert DOM, screenshot secondary.

## G2 gate: PASS (no missing/untraceable/conflicts).

## Build waves

1. cdp/T1 CdpPort + cdp/T3 MatrixIds + da/T1 MissPatterns + da/T2 WeekCompare (disjoint).
2. cdp/T2 SmokeGreen (←T1) + cdp/T4 MatrixRun (←T1,T3) + da/T3 AdviceTriggers (←T1,T2).
3. da/T4 BudgetGuard + da/T5 VerifyMock (←T3).
4. Oracles per slice.

## Appendix: Secondary Windows Strategy (T1 CdpPort)

- **Choice**: `share args` (shared browser arguments).
- **Rationale**: WebView2 v155 shares the browser process (`msedgewebview2.exe`) per user-data-dir. By sharing `--remote-debugging-port=N` across webview builders, secondary windows (mini-overlay, translate popup, screenshot/ocr overlays, VK login) join the same DevTools target list, eliminating `0x8007139F` configuration conflicts. Helper `tempo_lib::apply_cdp_args()` chains `cdp_additional_browser_args()` on every `WebviewWindowBuilder`.
- **Runtime Version Observed**:
  - WebView2 Runtime: `155.0.4283.62` (`C:\Program Files (x86)\Microsoft\EdgeWebView\Application\155.0.4283.62`)
  - Tauri: `2.11.5`
  - Wry: `0.55.1`

## T2 SmokeGreen Execution Report

- **Status**: PASS
- **Environment Passthrough**: `TEMPO_ENABLE_REMOTE_DEBUG=1` and `TEMPO_REMOTE_DEBUG_PORT=<dynamic_port>` passed to spawned child process in `scripts/app-qa.mjs`.
- **Frontend Dev Server**: `scripts/app-qa.mjs` verifies `http://localhost:1420` availability before launch and triggers non-blocking auto-start if not running.
- **IPC Bridge**: In Tauri v2 without `withGlobalTauri`, `scripts/cdp.mjs` bridges `window.__TAURI__.core.invoke` to `window.__TAURI_INTERNALS__.invoke` with standard `{ table, row }` and `{ table }` parameters.
- **Scenario A (alarm -> event -> stats)**: PASS
  - Evidence screenshot: `.tmp/scenario-a-stats.png`
  - Flow: Once-alarm scheduled -> `alarm_events` fired row verified in SQLite -> `tempo:navigate` to `stats` -> StatsView DOM asserted -> screenshot with `fonts.ready` + 300ms debounce.
- **Scenario B (dialogue -> draft -> alarms)**: PASS
  - Evidence screenshot: `.tmp/scenario-b-plan.png`
  - Flow: AI drawer opened via button -> plan dialogue intent processed -> `[data-testid="ai-plan-preview"]` rendered -> `[data-testid="ai-plan-confirm"]` clicked -> created alarms verified in SQLite -> screenshot with `fonts.ready` + 300ms debounce.
## T4 MatrixRun Execution Report

- **Command**: `node scripts/cdp.mjs --port <port> --scenario matrix`
- **Result**: PASS (14/14 views green, 14 screenshots generated)
- **Retry Strategy**: 3× retries per view with 500ms backoff
- **Rendering Invariant**: `document.fonts.ready` + `document.readyState === 'complete'` + 300ms debounce before every screenshot
- **Evidence Screenshots**: 14 files in `.tmp/matrix-<view>.png`

| # | view | route | signal | status | notes | screenshot |
|---|---|---|---|---|---|---|
| 1 | dashboard | dashboard | ambient-tasks-panel | PASS | Panels rendered | `.tmp/matrix-dashboard.png` |
| 2 | alarms | alarms | alarms-view-root | PASS | Root + list rendered | `.tmp/matrix-alarms.png` |
| 3 | day | day | all-day-strip | PASS | Day strip / timeline rendered | `.tmp/matrix-day.png` |
| 4 | calendar | calendar | calendar-day-cell-* | PASS | Month cells rendered | `.tmp/matrix-calendar.png` |
| 5 | tasks | tasks | priority-dot-* / task-row | PASS | Task list / empty state rendered | `.tmp/matrix-tasks.png` |
| 6 | lists | lists | lists-view-root (NEW) | PASS | Root rendered | `.tmp/matrix-lists.png` |
| 7 | notes | notes | notes-tab-tree | PASS | Notes tree tab rendered | `.tmp/matrix-notes.png` |
| 8 | drawings | drawings | drawings-view | PASS | Root rendered | `.tmp/matrix-drawings.png` |
| 9 | recordings | recordings | recordings-view-root (NEW) | PASS | Root rendered | `.tmp/matrix-recordings.png` |
| 10 | player | player | player-tab-* | PASS | Tabs rendered via allowlist | `.tmp/matrix-player.png` |
| 11 | stats | stats | heatmap-grid / alarms-stats-card | PASS | Heatmap grid / alarms stats card rendered | `.tmp/matrix-stats.png` |
| 12 | stt | stt | speech-panel | PASS | Speech panel rendered | `.tmp/matrix-stt.png` |
| 13 | translate | translate | mode-tab-docs | PASS | Docs mode tab rendered | `.tmp/matrix-translate.png` |
| 14 | settings | settings | shortcuts-list | PASS | Shortcuts list rendered | `.tmp/matrix-settings.png` |
