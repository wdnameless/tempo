# Interfaces — plugin-polish (frozen before Wave 3)

## 0. Каналы и владельцы

| Путь | Владелец | Никто больше не пишет |
|---|---|---|
| `obsidian-plugin/src/settings.ts` (слияние вкладок, пресеты) | builder A | да |
| `obsidian-plugin/src/editor.ts` (один список звуков) | builder A | да |
| `obsidian-plugin/src/alarmsPanel.ts` (§3 только строка звука) | builder A | да |
| `obsidian-plugin/__tests__/settings*.test.ts`, `editor.test.ts` | builder A | да |
| `obsidian-plugin/src/widget.ts` (кольцо и часы) | builder B | да |
| `obsidian-plugin/src/progressRing.ts` (новый) | builder B | да |
| `obsidian-plugin/__tests__/widget*.test.ts`, `__tests__/progressRing.test.ts` (новый) | builder B | да |
| `obsidian-plugin/src/i18n.ts` | **оба, половины** (§4) | ключи не пересекаются |
| `obsidian-plugin/styles.css` | **оба, половины** (§5) | классы не пересекаются |
| `obsidian-plugin/main.ts` | оркестратор сводит после волны 3 (§6) | да |
| `src/**`, `src-tauri/**` (Tempo) | **никто** | — |

## 1. Вкладки и пресеты (владелец: builder A)

```ts
// src/settings.ts
export type SettingsTabId = 'timings' | 'audio' | 'journal' | 'stats';   // 'customSounds' слита в 'audio'

export interface PomodoroPreset {
  id: string;              // 'classic25', 'deep50', 'short15' …
  focus: number;
  short: number;
  long: number;
  every: number;
}
export const POMODORO_PRESETS: PomodoroPreset[];
/** Применяет пресет к переданным настройкам и возвращает их же (мутация на месте, как ручная правка). */
export function applyPomodoroPreset(settings: TempoCompanionSettings, preset: PomodoroPreset): void;
```
`normalizeUiPrefs` переводит старое значение `'customSounds'` в `'audio'` (иначе вкладка «исчезнет» у того,
кто её выбрал).

## 2. Один список звуков (владелец: builder A)

```ts
// src/editor.ts
/** Одна опция списка звуков: значение — то, что ложится в alarm.sound. */
export interface SoundOption {
  value: string;                        // 'beep' | 'melody:<id>' | '0. Files/tick.mp3' | 'default'
  label: string;                        // человекочитаемая подпись с пометкой типа
  group: 'default' | 'profile' | 'melody' | 'file';
}
/** Собирает единый список из настроек. Чистая — тестируется без Obsidian. */
export function buildSoundOptions(input: {
  defaultSound: string;
  melodies: Record<string, { name?: string }>;
  configuredFile?: string | null;
  vaultFiles?: string[];               // пути аудио из хранилища, если доступны
  current?: string;                    // текущий звук будильника, чтобы его всегда было видно в списке
}): SoundOption[];
```
В разметке редактора остаётся **один** `select.tempo-ed-sound-select`; поле
`tempo-ed-file-input`/`tempo-ed-file-select` удаляется. Дополнительно — кнопка «как в настройках»
(`.tempo-ed-sound-usecurrent`).

`alarm.sound` формат не меняет: `describeSound` в `src/sounds.ts` остаётся единственным разбором.

## 3. Строка звука в списке будильников (владелец: builder A)

```ts
// src/alarmsPanel.ts — добавление в строку, без новых опций
/** Подпись звука для строки: имя профиля, имя мелодии или имя файла. */
export function describeAlarmSound(sound: string, melodies: Record<string, { name?: string }>): string;
```
Разметка: `.tempo-alarm-sound` в существующем `subtextEl`, рядом с повтором и отсчётом.

## 4. i18n — разделение ключей

| Префикс | Владелец | Примеры |
|---|---|---|
| `soundGroup*`, `soundUseCurrent*`, `soundCurrentNone`, `pomoPreset*` | builder A | `soundGroupProfiles`, `soundGroupMelodies`, `soundGroupFiles`, `soundUseCurrent`, `soundUseCurrentNone`, `pomoPresets`, `pomoPresetApplied(name)` |
| `ring*`, `hourglass*` | builder B | `widgetRingLabel`, `widgetHourglassLabel`, `widgetRingPhaseFocus`… |

## 5. Стили — разделение классов

| Префикс | Владелец |
|---|---|
| `.tempo-ed-sound-*`, `.tempo-alarm-sound`, `.tempo-set-preset*` | builder A |
| `.tempo-widget-ring*`, `.tempo-widget-hourglass*` | builder B |

Цвета — только переменные Obsidian. Размеры кольца и часов берутся из переменных, чтобы виджет оставался
растягиваемым.

## 6. Сводка после волны 3 (делает оркестратор)

- `main.ts`: `EditorModal` получает `vaultFiles` (список аудио из `app.vault.getFiles()`) и текущий
  `configuredFile`, чтобы список звуков был полным; панель будильников получает `melodies` для подписи звука.
- Проверка: `cd obsidian-plugin && bunx tsc --noEmit && bun run test && node esbuild.config.mjs production`,
  затем `node deploy.mjs --vault "D:/OBSIDIAN SPACE"`.

## 7. Проверки

| Проверка | Команда/шаг |
|---|---|
| Типы и тесты | `cd obsidian-plugin && bunx tsc --noEmit && bun run test` |
| Вкладки | на вкладке Audio есть профили, файл и мелодии; вкладки «Custom Sounds» нет; старый `ui.settingsTab='customSounds'` открывает Audio |
| Один список | `buildSoundOptions` даёт профили, мелодии и файлы с разными группами; выбранный сохранён; в редакторе ровно один `select` звука |
| Кнопка «как в настройках» | ставит тот же файл; при пустых настройках ничего не ломает и сообщает причину |
| Пресеты | применение меняет числа и подсказку; последующая ручная правка сохраняется |
| Кольцо | прогресс ≈ 60 % при 10 из 25 минут остатка; на паузе не меняется; фазы различаются |
| Часы | уровень песка идёт от полного к пустому за фазу; на паузе стоит; в простое наверху; при смене фазы переворачиваются |
| Виджет | контроль всё ещё внутри рамки на минимуме (измерение) |
| Регрессия | 150 прежних тестов плагина зелёные; звонок, отсрочка, отметки, расписание |
