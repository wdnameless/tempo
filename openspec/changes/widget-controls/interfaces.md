# Interfaces — widget-controls (frozen before Wave 3)

## 0. Каналы и владельцы

| Путь | Владелец | Никто больше не пишет |
|---|---|---|
| `obsidian-plugin/src/widget.ts` | builder A | да |
| `obsidian-plugin/__tests__/widget*.test.ts` | builder A | да |
| `obsidian-plugin/src/ringEngine.ts` | builder B | да |
| `obsidian-plugin/src/alarmsPanel.ts` (§3 только переключатель) | builder B | да |
| `obsidian-plugin/__tests__/ringEngine.test.ts`, `__tests__/alarmsPanel.test.ts` | builder B | да |
| `obsidian-plugin/src/i18n.ts` | **оба, половины** (§4) | ключи не пересекаются |
| `obsidian-plugin/styles.css` | **оба, половины** (§5) | классы не пересекаются |
| `obsidian-plugin/main.ts` | оркестратор сводит после волны 3 (§6) | да |
| `openspec/changes/widget-controls/**` | оркестратор | да |
| `src/**`, `src-tauri/**` (Tempo) | **никто** | — |

## 1. Расписание как состояние (владелец: builder B)

```ts
// src/settings.ts — поле в TempoCompanionSettings
scheduleEnabled?: boolean;   // отсутствует = true; normalizeSettings ставит true

// src/ringEngine.ts — гейт стоит ДО выдачи кого-либо
export class RingEngine {
  /** Пока false — ни один звонок не выдаётся: ни обычный, ни отложенный, ни восстановленный. */
  setScheduleEnabled(enabled: boolean): void;
  isScheduleEnabled(): boolean;
}
```
Требования к поведению: `due()` и `tick()` (включая ветку blackout-восстановления) возвращают пусто при
выключенном расписании; `alarm.enabled` **не трогается**; отсрочка не сбрасывается — она просто не
срабатывает, пока расписание выключено.

## 2. Виджет (владелец: builder A)

```ts
// src/widget.ts
export interface WidgetCallbacks {
  onToggleAlarms: () => void;
  onOpenStats?: () => void;
  /** Открыть настройки плагина сразу. */
  onOpenSettings?: () => void;
  /** Переключить всё расписание; состояние читается через getScheduleEnabled. */
  onToggleSchedule?: () => Promise<void> | void;
  /** Текущее состояние расписания, чтобы кнопка показывала верное направление. */
  getScheduleEnabled?: () => boolean;
}

export interface WidgetSize {
  width: number;
  height: number;
}
export const WIDGET_MIN_SIZE: WidgetSize;    // 180 × 120
export const WIDGET_MAX_SIZE: WidgetSize;    // 640 × 480
export const WIDGET_DEFAULT_SIZE: WidgetSize;

export class TempoWidget {
  /** Размер из настроек; вызывается один раз при монтировании. */
  applySize(size?: WidgetSize | null): void;
  /** Текущий размер контейнера — то, что сохраняет main.ts при отпускании ручки. */
  getSize(): WidgetSize;
  /** Вызывается при завершении растягивания (mouseup), не на каждое движение. */
  onResizeEnd?: (size: WidgetSize) => void;
  /** Показывает «расписание выключено» вместо ближайшей тренировки. */
  setScheduleEnabled(enabled: boolean): void;
  /** Обновляет иконку и подсказку кнопки расписания. */
  refreshScheduleButton(): void;
}
```
Кнопки: `start/pause`, `skip`, `reset`, `alarms`, `stats`, `settings`, `schedule` — иконки через
`setIcon`, у каждой `aria-label` и `title` из i18n. Ручек растягивания восемь: `n`, `s`, `e`, `w`,
`ne`, `nw`, `se`, `sw`; классы `.tempo-widget-resize-<handle>`.

## 3. Панель будильников (владелец: builder B)

```ts
// src/alarmsPanel.ts — добавление к AlarmsPanelOptions
/** Переключатель всего расписания в шапке панели. */
scheduleEnabled?: boolean;
onToggleSchedule?: () => Promise<void> | void;
```
Разметка шапки сохраняет существующие кнопки и добавляет `.tempo-alarms-schedule-toggle` с подписью
состояния (`Расписание выключено` / `Расписание включено`).

## 4. i18n — разделение ключей

| Префикс | Владелец | Примеры |
|---|---|---|
| `widgetBtn*`, `widgetResize*`, `widgetSize*` | builder A | `widgetBtnSettings`, `widgetBtnScheduleOff`, `widgetBtnScheduleOn`, `widgetResizeHandle` |
| `schedule*` | builder B | `scheduleOff`, `scheduleOn`, `scheduleOffHint`, `scheduleToggleTitle`, `scheduleAlarmsActive(n, m)` |

## 5. Стили — разделение классов

| Префикс | Владелец |
|---|---|
| `.tempo-widget-controls` (правки), `.tempo-widget-resize-*`, `.tempo-widget-icon-btn` | builder A |
| `.tempo-alarms-schedule-toggle*` | builder B |

Правки общих классов: `.tempo-widget-controls` получает `flex-wrap: wrap` и `min-width: 0` у детей —
это R01. Цвета — только переменные Obsidian.

## 6. Сводка после волны 3 (делает оркестратор)

- `main.ts`: `widget` получает `onOpenSettings` (`app.setting.openTabById('tempo-companion')`),
  `onToggleSchedule` (пишет `settings.scheduleEnabled`, зовёт `ringEngine.setScheduleEnabled`,
  обновляет виджет и панель), `getScheduleEnabled`, `applySize(settings.ui?.widgetSize)` при монтировании
  и `onResizeEnd` → сохранение `ui.widgetSize`; панель получает `scheduleEnabled`/`onToggleSchedule`.
- Проверка: `cd obsidian-plugin && bunx tsc --noEmit && bun run test && node esbuild.config.mjs production`,
  затем `node deploy.mjs --vault "D:/OBSIDIAN SPACE"`.

## 7. Проверки

| Проверка | Команда/шаг |
|---|---|
| Типы и тесты | `cd obsidian-plugin && bunx tsc --noEmit && bun run test` |
| Кнопки в границах | живое измерение: координаты каждой кнопки внутри прямоугольника виджета при минимуме, максимуме и по умолчанию |
| Иконки и подсказки | у каждой кнопки есть `aria-label` и `title`; клик выполняет то же действие |
| Растягивание | тянем угол → размер изменился и ограничен; после перезапуска размер тот же (`data.json`) |
| Расписание | выключить → `due()` для минуты звонка пуст и живого звонка нет; включить → звонок снова; **наборы `enabled` до и после совпадают**; отложенный не срабатывает при выключенном |
| Регрессия | 122 прежних теста плагина зелёные; отметка/снятие, отсрочка, импорт, редактор |
