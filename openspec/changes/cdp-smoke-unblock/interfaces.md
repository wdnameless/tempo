# Interfaces: cdp-smoke-unblock

## 1. Владельцы файлов

| Срез | Владелец | Файлы |
|---|---|---|
| CdpPort | @fixer | src-tauri/src/lib.rs (setup + builder), src-tauri/tauri.conf.json (create:false), unit-тест гейта |
| SmokeGreen | @fixer | scripts/app-qa.mjs (env проброс), scripts/cdp.mjs (A/B до PASS), отчёт в recon.md |
| MatrixIds | @fixer | src/App.tsx (allowlist — 1 строка), ListsView.tsx + RecordingsView.tsx (root testid — по 1 строке), существующие тесты при нужде |
| MatrixRun | @fixer | scripts/cdp.mjs (`--scenario matrix`), отчёт в recon.md |

Запретная зона: stage-1 файлы (aiCompiler/stats/alarmEvents/AIChatDrawer/Dashboard) — только чтение;
чужие handy-parity файлы (lib.rs вне setup-блока, capture/vad/dictation/mod, AudioSettings, CustomWordsSettings, i18n).

## 2. Тройной гейт CDP-порта (заморожено)

```
TEMPO_ENABLE_REMOTE_DEBUG=1  (явный флаг)
TEMPO_REMOTE_DEBUG_PORT=<1024..65535 valid u16>  (иначе — ноль args)
#[cfg(debug_assertions)]  (release всегда молчит)
```

Поведение: без флага — окно строится как раньше, ноль args. С флагом в debug —
`--remote-debugging-port=N` через `.additional_browser_args()`. Вторичные окна:
тот же args или изолированный user-data-dir (на выбор исполнителя, зафиксировать в recon).

## 3. Швы сценариев

```
node scripts/app-qa.mjs            # резолв бинаря + свободный порт + env + запуск
node scripts/cdp.mjs --port <p> --scenario A       # тревога→событие→статистика → PASS + .tmp/scenario-a-stats.png
node scripts/cdp.mjs --port <p> --scenario B       # диалог→черновик→будильники → PASS + .tmp/scenario-b-plan.png
node scripts/cdp.mjs --port <p> --scenario matrix  # 14 вьюх → таблица PASS/FAIL + .tmp/matrix-<view>.png
```

Ожидания: fonts.ready + readyState complete + 300ms debounce; ретраи 3×; assert по DOM.

## 4. Матрица 14 вьюх (route → render-signal → assert)

| # | view | route | render-signal | assert |
|---|---|---|---|---|
| 1 | dashboard | dashboard | ambient-tasks-panel | панели рендерятся |
| 2 | alarms | alarms | alarms-view-root | root + список |
| 3 | day | day | all-day-strip | полоса дня |
| 4 | calendar | calendar | calendar-day-cell-* | ячейки месяца |
| 5 | tasks | tasks | priority-dot-* / task-row | список (или пустое состояние) |
| 6 | lists | lists | lists-view-root (NEW) | root |
| 7 | notes | notes | notes-tab-tree | дерево/список |
| 8 | drawings | drawings | drawings-view | root |
| 9 | recordings | recordings | recordings-view-root (NEW) | root |
| 10 | player | player | player-tab-* | табы (via allowlist fix) |
| 11 | stats | stats | heatmap-grid / alarms-stats-card | сетка/карточка |
| 12 | stt | stt | speech-panel | панель |
| 13 | translate | translate | mode-tab-docs | табы |
| 14 | settings | settings | shortcuts-list | список |
