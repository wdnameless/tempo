# Interfaces — widget-presets (frozen before Wave 3)

## 0. Каналы и владельцы

| Путь | Владелец | Никто больше не пишет |
|---|---|---|
| `obsidian-plugin/src/settings.ts` (список дефолта) | builder A | да |
| `obsidian-plugin/__tests__/settings*.test.ts` | builder A | да |
| `obsidian-plugin/src/widget.ts` (пресеты) | builder B | да |
| `obsidian-plugin/__tests__/widget*.test.ts` | builder B | да |
| `obsidian-plugin/src/i18n.ts` | **оба, половины** (§3) | ключи не пересекаются |
| `obsidian-plugin/styles.css` | **оба, половины** (§4) | классы не пересекаются |
| `obsidian-plugin/main.ts` | оркестратор сводит после волны 3 (§5) | да |
| `src/**`, `src-tauri/**` (Tempo) | **никто** | — |

## 1. Список звуков по умолчанию (владелец: builder A)

```ts
// src/settings.ts — внутри renderAudio, вместо перебора BUILTIN_SOUND_PROFILES
/** Единственный источник пунктов для списка: тот же, что у редактора будильника. */
// buildSoundOptions уже экспортируется из src/editor.ts и принимает:
//   { defaultSound, melodies, configuredFile, vaultFiles, current }
// Здесь current = settings.defaultAlarmSound, а выбор пишется в settings.defaultAlarmSound.
```
Правила: значений в списке — не меньше, чем в редакторе (профили + файл + мелодии); выбор сохраняется
через существующий `saveSettings()`; при выборе файла/мелодии рядом показывается прослушивание (кнопка уже
есть в этой строке) и **причина**, если файл не читается.

```ts
// src/settings.ts — новая чистая функция для проверки выбора
/** Подпись выбранного звука по умолчанию + причина, если он неиграбелен. */
export function describeDefaultSound(
  sound: string,
  melodies: Record<string, { name?: string }>,
): { label: string; kind: 'default' | 'profile' | 'melody' | 'file'; warning?: string };
```

## 2. Пресеты на виджете (владелец: builder B)

```ts
// src/widget.ts
export interface WidgetCallbacks {
  …существующие…
  /** Применить помодоро-пресет. Реализация пишет те же поля, что ручная правка. */
  onApplyPreset?: (preset: PomodoroPreset) => Promise<void> | void;
  /** Пресеты для отрисовки кнопок; отсутствие — кнопок нет. */
  getPresets?: () => PomodoroPreset[];
}
```
Разметка: `.tempo-widget-presets` в существующей колонке, кнопки `.tempo-widget-preset-btn` с подписью
вида `25/5`. `PomodoroPreset` импортируется как тип из `src/settings.ts` (не дублируется).

## 3. i18n — разделение ключей

| Префикс | Владелец | Примеры |
|---|---|---|
| `defaultSound*` | builder A | `defaultSoundCustom`, `defaultSoundMissing(path)` |
| `widgetPresets*` | builder B | `widgetPresetsLabel`, `widgetPresetApplied(name)` |

## 4. Стили — разделение классов

| Префикс | Владелец |
|---|---|
| `.tempo-set-defaultsound-*` | builder A |
| `.tempo-widget-presets`, `.tempo-widget-preset-btn` | builder B |

Цвета — только переменные Obsidian.

## 5. Сводка после волны 3 (делает оркестратор)

- `main.ts`: виджет получает `getPresets: () => POMODORO_PRESETS` и
  `onApplyPreset: (preset) => { applyPomodoroPreset(this.settings, preset); await this.saveSettings();
  this.onSettingsChanged(); this.refreshTrainingInfo(); }` — тот же путь, что у кнопок в настройках.
- В настройках строка дефолтного звука получает `vaultFiles: this.audioFilesInVault()` и текущие мелодии —
  они уже передаются в редактор, берутся из того же места.
- Проверка: `cd obsidian-plugin && bunx tsc --noEmit && bun run test && node esbuild.config.mjs production`,
  затем `node deploy.mjs --vault "D:/OBSIDIAN SPACE"`.

## 6. Проверки

| Проверка | Команда/шаг |
|---|---|
| Типы и тесты | `cd obsidian-plugin && bunx tsc --noEmit && bun run test` |
| Список дефолта | тест: набор значений равен набору редактора; выбор файла и мелодии сохраняется в `defaultAlarmSound` |
| Битый дефолт | тест: `describeDefaultSound` даёт предупреждение; живой звонок играет профиль и показывает причину |
| Пресеты на виджете | тест: кнопки рисуются из переданных пресетов и зовут колбэк с нужным; после пресета ручная правка сохраняется |
| Геометрия | измерение в живом приложении на 180×235, 280×240, 340×260: все кнопки внутри рамки |
| Регрессия | 175 прежних тестов плагина зелёные; звонок, отсрочка, отметки, расписание, кольцо и песочные часы |
