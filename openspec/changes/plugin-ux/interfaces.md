# Interfaces — plugin-ux (frozen before Wave 3)

## 0. Каналы и владельцы

| Путь | Владелец | Никто больше не пишет |
|---|---|---|
| `obsidian-plugin/src/alarmsPanel.ts` | builder A | да |
| `obsidian-plugin/src/progress.ts` (новый) | builder A | да |
| `obsidian-plugin/src/stats.ts` (только `unrecordDone` и счётчики) | builder A | да |
| `obsidian-plugin/__tests__/progress.test.ts` (новый), `__tests__/alarmsPanel*.test.ts` | builder A | да |
| `obsidian-plugin/src/settings.ts` | builder B | да |
| `obsidian-plugin/src/widget.ts` | builder B | да |
| `obsidian-plugin/src/statsView.ts` | builder B | да |
| `obsidian-plugin/__tests__/settings*.test.ts`, `__tests__/widget*.test.ts` | builder B | да |
| `obsidian-plugin/src/journal.ts` (только `removeAlarmDone`) | builder A | да |
| `obsidian-plugin/src/i18n.ts` | **оба, половины** (§5) | ключи не пересекаются |
| `obsidian-plugin/styles.css` | **оба, половины** (§6) | классы не пересекаются |
| `obsidian-plugin/main.ts` | оркестратор сводит после волны 3 (§7) | да |
| `openspec/changes/plugin-ux/**` | оркестратор | да |
| `src/**`, `src-tauri/**` (Tempo) | **никто** | — |

## 1. Прогресс дня — одна функция на три представления

```ts
// src/progress.ts (владелец: builder A)
export type TodayStatus = 'done' | 'passed' | 'waiting' | 'disabled';

export interface AlarmToday {
  alarm: SetupAlarm;
  status: TodayStatus;
  /** Когда прозвенит (или когда прозвенел) сегодня; null если сегодня не звонит. */
  atToday: number | null;
  /** Отложен ли (epoch ms), иначе null. */
  snoozedUntil: number | null;
}

export interface DayProgress {
  done: number;
  total: number;      // выключенные не считаются
  remaining: number;
  byAlarm: AlarmToday[];
}

/**
 * Статусы и прогресс дня. `doneRecords` — settings.stats.done.
 * Выключенный будильник → 'disabled' и не входит в total.
 * Время прошло, записи за сегодня нет → 'passed'. Запись есть → 'done'.
 */
export function summariseDay(
  alarms: SetupAlarm[],
  doneRecords: { at: string; id: string }[],
  now: Date,
  snoozeTarget?: (id: string) => number | null,
): DayProgress;

/** Локальный ключ дня YYYY-MM-DD — тот же, что в stats.ts. */
export function localDayKey(d: Date): string;

/** Группа времени суток: утро 05–11, день 12–16, вечер 17–21, ночь 22–04. */
export type DayPart = 'morning' | 'day' | 'evening' | 'night';
export function dayPartOf(time: string): DayPart;
```

## 2. Снятие отметки (владелец: builder A)

```ts
// src/stats.ts
/** Убирает отметки этого будильника за указанный локальный день. Возвращает новый объект. */
export function unrecordDone(stats: StatsData, id: string, dayKey: string): StatsData;

// src/journal.ts
/**
 * Удаляет из месячного журнала строку отметки этого будильника за этот день.
 * Возвращает true, если строка найдена и удалена; false — если её нет (это не ошибка).
 */
export function removeAlarmDone(path: string, alarmLabel: string, dayKey: string, at: Date): Promise<boolean>;
```

## 3. Панель (владелец: builder A)

```ts
// src/alarmsPanel.ts
export interface AlarmsPanelOptions {
  …существующие (onToggleAlarm, onDeleteAlarm, onImportClick, onCreateClick, onEditClick,
   onSnoozeRequest, getSnoozedUntil, onStatsClick, getAlarms)…
  /** Отметить «сделано» из строки. Пишет статистику и журнал теми же функциями, что экран звонка. */
  onMarkDone?: (alarm: SetupAlarm, at: Date) => Promise<void> | void;
  /** Снять отметку за сегодня. */
  onUnmarkDone?: (alarm: SetupAlarm, at: Date) => Promise<void> | void;
  /** Записи отметок для статусов строк: () => settings.stats.done */
  getDoneRecords?: () => { at: string; id: string }[];
  /** Состояние свёрнутых групп: сохраняется в settings.ui.collapsedGroups. */
  getCollapsedGroups?: () => string[];
  onToggleGroup?: (group: DayPart) => Promise<void> | void;
}
```
Разметка строки сохраняет существующие классы (`.tempo-alarm-row`, `.tempo-alarm-time`, `.tempo-alarm-label`,
`.tempo-alarm-toggle`, `.tempo-alarm-edit-btn`, `.tempo-alarm-delete-btn`, `.tempo-snooze-menu`) и добавляет
`.tempo-alarm-note`, `.tempo-alarm-status`, `.tempo-alarm-done-btn`, `.tempo-day-group`, `.tempo-day-progress`.

## 4. Настройки и виджет (владелец: builder B)

```ts
// src/settings.ts
export type SettingsTabId = 'timings' | 'audio' | 'journal' | 'stats' | 'customSounds';
export interface UiPrefs {
  settingsTab?: SettingsTabId;        // вкладка, на которой открылись в прошлый раз
  collapsedGroups?: string[];         // свёрнутые группы списка
}
// TempoCompanionSettings получает ui?: UiPrefs; отсутствие читается как значения по умолчанию.

/** Живая подсказка под таймингами: «фокус 25 → отдых 5, длинный после 4-го». */
export function describeCycle(focus: number, short: number, long: number, every: number, locale: 'ru' | 'en'): string;

// src/widget.ts
export interface WidgetCallbacks {
  onToggleAlarms: () => void;
  onOpenStats?: () => void;
}
export interface WidgetTrainingInfo {
  /** Ближайшая тренировка сегодня; null если на сегодня всё закрыто. */
  next: { time: string; label: string } | null;
  done: number;
  total: number;
}
export class TempoWidget {
  /** Вызывается из main.ts: данные считает summariseDay, виджет только рисует. */
  setTrainingInfo(info: WidgetTrainingInfo): void;
}
```
Экран статистики получает блок «по тренировкам» за 7 дней — данные считает `summarise`/`summariseDay`,
рисунок `.tempo-stats-byalarm-*`.

## 5. i18n — разделение ключей

| Префикс | Владелец | Примеры |
|---|---|---|
| `today*`, `status*`, `mark*`, `dayPart*` | builder A | `todayTitle`, `todayProgress(done,total)`, `todayRemaining(n)`, `statusDone`, `statusPassed`, `statusWaiting`, `markDone`, `markUndone`, `dayPartMorning`…`dayPartNight`, `groupCollapsed` |
| `setTab*`, `setHint*`, `setAction*`, `widget*`, `statsByAlarm*` | builder B | `setTabTimings`…`setTabCustomSounds`, `setHintCycle(...)`, `setActionCreate`, `setActionStats`, `setActionExport`, `setActionImport`, `widgetNextTraining`, `widgetAllDoneToday`, `statsByAlarmTitle`, `statsByAlarmEmpty` |

## 6. Стили — разделение классов

| Префикс | Владелец |
|---|---|
| `.tempo-day-group*`, `.tempo-day-progress*`, `.tempo-alarm-note`, `.tempo-alarm-status*`, `.tempo-alarm-done*` | builder A |
| `.tempo-set-tabs*`, `.tempo-set-tab*`, `.tempo-set-actions*`, `.tempo-widget-training*`, `.tempo-stats-byalarm*` | builder B |

Цвета — только переменные Obsidian (`--background-*`, `--text-*`, `--interactive-accent`, `--text-muted`).

## 7. Сводка после волны 3 (делает оркестратор)

- `main.ts`: `onMarkDone`/`onUnmarkDone` → `recordDone`/`unrecordDone` + `journalManager.appendAlarmDone`/
  `removeAlarmDone`; `getDoneRecords`; `getCollapsedGroups`/`onToggleGroup` через `settings.ui`;
  `summariseDay` → `widget.setTrainingInfo(...)` при каждом тике и после отметки; `ui.settingsTab` при
  переключении вкладок.
- Проверка: `cd obsidian-plugin && bunx tsc --noEmit && bun run test && node esbuild.config.mjs production`,
  затем `node deploy.mjs --vault "D:/OBSIDIAN SPACE"`.

## 8. Проверки

| Проверка | Команда/шаг |
|---|---|
| Типы и тесты | `cd obsidian-plugin && bunx tsc --noEmit && bun run test` |
| Прогресс и статусы | `progress.test.ts`: сделано/пропущено/ждёт/выключен, границы времени суток, полночь, счёт без выключенных |
| Отметка из списка | отметка → одна запись в статистике и одна строка в журнале; повтор → одна; снятие → записей нет, другие дни целы |
| Вкладки | переключение показывает только свою группу; выбранная вкладка возвращается после перезапуска |
| Виджет | строка ближайшей тренировки и «сделано N из M»; «на сегодня всё» когда пусто |
| Статистика | блок по тренировкам за 7 дней, пустое состояние |
| Живая приёмка | Obsidian 1.13.7: отметить в списке → статистика и журнал изменились; снять → вернулось; вкладки; виджет |
| Регрессия | 93 прежних теста плагина зелёные; звонок, отсрочка, импорт, свои звуки |
