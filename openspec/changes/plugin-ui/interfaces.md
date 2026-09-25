# Interfaces — plugin-ui (frozen before Wave 3)

## 0. Каналы и владельцы

| Путь | Владелец | Никто больше не пишет |
|---|---|---|
| `obsidian-plugin/src/editor.ts` (новый) | builder UI | да |
| `obsidian-plugin/src/alarmsPanel.ts` | builder UI | да |
| `obsidian-plugin/src/ringView.ts` | builder UI | да |
| `obsidian-plugin/src/model.ts` (только валидация и типы звука) | builder UI | да |
| `obsidian-plugin/__tests__/editor.test.ts`, `__tests__/alarmsPanel*.test.ts` | builder UI | да |
| `obsidian-plugin/src/sounds.ts` | builder Audio/Stats | да |
| `obsidian-plugin/src/stats.ts` (новый) | builder Audio/Stats | да |
| `obsidian-plugin/src/statsView.ts` (новый) | builder Audio/Stats | да |
| `obsidian-plugin/src/settings.ts` | builder Audio/Stats | да |
| `obsidian-plugin/__tests__/sounds.test.ts`, `stats.test.ts` | builder Audio/Stats | да |
| `obsidian-plugin/src/i18n.ts` | **оба, половины** (см. §5) | ключи не пересекаются |
| `obsidian-plugin/styles.css` | **оба, половины** (см. §6) | классы не пересекаются |
| `obsidian-plugin/main.ts` | оркестратор сводит после волны 3 | да |
| `openspec/changes/plugin-ui/**` | оркестратор | да |
| `src-tauri/**`, `src/**` (приложение Tempo) | **никто** — эта задача плагинная | — |

## 1. Модель звука (общая, замораживается сразу)

`alarm.sound` остаётся строкой — обратная совместимость с уже импортированными будильниками:

```
"beep"              → встроенный профиль (как сейчас)
"default"           → звук по умолчанию из настроек (как сейчас)
"melody:<id>"       → своя мелодия из settings.customSounds.melodies[id]
"assets/loud.mp3"   → путь к файлу в хранилище (слэш или расширение → файл)
```

```ts
// model.ts (владелец: builder UI)
export const MELODY_PREFIX = 'melody:';
export const MELODY_ID = (id: string) => `${MELODY_PREFIX}${id}`;
export function isMelodyRef(sound: string): boolean;
export function melodyRefId(sound: string): string | null;
export function isFileRef(sound: string): boolean;          // есть слэш или расширение
export function isBuiltinSound(sound: string): sound is BuiltinSoundProfile;  // уже есть

export interface AlarmDraft {
  label: string; time: string; repeat: AlarmRepeat; days: number[]; date: string | null;
  intervalMinutes: number | null; windowStart: string | null; windowEnd: string | null;
  note: string | null; sound: string; enabled: boolean;
}
export type DraftValidation = { ok: true; alarm: SetupAlarm } | { ok: false; field: keyof AlarmDraft; error: string };
/** Единственная валидация для ручного ввода и импорта. Пустой id → новый будильник. */
export function validateAlarmDraft(draft: AlarmDraft, existingId?: string): DraftValidation;
```

## 2. Мелодия и источник звука (владелец: builder Audio/Stats)

```ts
// sounds.ts
export interface MelodyNote { freq: number; durationSecs: number }   // freq 40..8000, duration 0.05..5
export interface Melody { id: string; name: string; notes: MelodyNote[]; cadence: number }

export type SoundSource =
  | { kind: 'profile'; id: string }
  | { kind: 'melody'; melody: Melody }
  | { kind: 'file'; data: ArrayBuffer; ext: string };

/** Разбирает строку из alarm.sound в источник. Файл читает вызывающий (нужен vault). */
export function describeSound(sound: string, ctx: {
  melodies: Record<string, Melody>;
  defaultSound: string;
}): { kind: 'profile' | 'melody' | 'file'; ref: string };

export class SoundPlayer {
  /** Играет источник; при неудаче — дефолтный профиль и причина. Циклично, пока не stop(). */
  playSource(source: SoundSource, volume: number, fallbackId?: string):
    Promise<{ playedProfile: string; fallback: boolean; reason?: string }>;
  /** Резолвит строку и играет; file-источник читается через переданный загрузчик. */
  playAlarm(sound: string, opts: {
    volume: number; defaultSound: string; melodies: Record<string, Melody>;
    readFile?: (path: string) => Promise<ArrayBuffer | null>;
  }): Promise<{ playedProfile: string; fallback: boolean; reason?: string }>;
  stop(): void;
}
```

## 3. Статистика (владелец: builder Audio/Stats)

```ts
// stats.ts
export interface SessionRecord { at: string; minutes: number; phase: 'focus' }   // at = ISO local
export interface DoneRecord { at: string; id: string; label: string }
export interface DayAggregate { sessions: number; minutes: number; done: number }
export interface StatsData {
  sessions: SessionRecord[];      // сырые события, обрезаются по retention
  done: DoneRecord[];
  days: Record<string, DayAggregate>;   // ключ YYYY-MM-DD (локальный)
  retentionDays: number;          // 400 по умолчанию
}
export const EMPTY_STATS: StatsData;

export function recordSession(stats: StatsData, at: Date, minutes: number): StatsData;   // чистая, новый объект
export function recordDone(stats: StatsData, at: Date, id: string, label: string): StatsData;
export function pruneStats(stats: StatsData, now: Date): StatsData;                      // удаляет сырое старше retention, агрегаты не трогает
export interface StatsSummary { sessions: number; minutes: number; done: number; streak: number; perDay: { date: string; minutes: number; done: number }[] }
export function summarise(stats: StatsData, now: Date, days: number): StatsSummary;      // days = 1 | 7 | 30
export function formatMinutes(total: number, locale: 'ru' | 'en'): string;               // «8 ч 20 мин» / «8h 20m»
export function pluralSessions(n: number, locale: 'ru' | 'en'): string;                  // «1 сессия/2 сессии/5 сессий»
```

`StatsView` — `Modal` с тремя блоками (сегодня / 7 / 30), полосой по дням и серией; рисует только из
переданного `StatsData`, файлы не читает.

## 4. Настройки (владелец: builder Audio/Stats)

```ts
export interface CustomSounds {
  melodies: Record<string, Melody>;      // id → мелодия
  filePath: string | null;               // последний выбранный файл (для быстрого выбора)
}
export interface TempoCompanionSettings {
  …существующие поля…
  stats: StatsData;                      // отсутствует в старых data.json → EMPTY_STATS
  customSounds: CustomSounds;            // отсутствует → { melodies: {}, filePath: null }
}
```
Новые секции настроек: «Свои звуки» (создать/править/удалить мелодию, выбрать файл, прослушать) и
«Статистика» (кнопка открытия экрана, срок хранения).

## 5. i18n — разделение ключей (без пересечений)

| Ключи | Владелец | Примеры |
|---|---|---|
| `ed*`, `snooze*` | builder UI | `edTitleNew`, `edTitleEdit`, `edLabel`, `edTime`, `edRepeatOnce`…`edInterval`, `edDays`, `edDate`, `edWindow`, `edNote`, `edSound`, `edSave`, `edCancel`, `edErrTime`, `snooze5/10/15/30`, `snoozeUntil`, `snoozeFromList` |
| `sound*`, `stats*` | builder Audio/Stats | `soundMelodyNew`, `soundMelodyName`, `soundAddNote`, `soundFreq`, `soundDuration`, `soundPreview`, `soundPickFile`, `soundFileMissing`, `statsTitle`, `statsToday`, `stats7`, `stats30`, `statsSessions`, `statsMinutes`, `statsDone`, `statsStreak`, `statsOpen`, `statsRetention` |

## 6. Стили — разделение классов

| Префикс | Владелец |
|---|---|
| `.tempo-ed-*`, `.tempo-alarm-*` (дополнения), `.tempo-snooze-*` | builder UI |
| `.tempo-sound-*`, `.tempo-stats-*` | builder Audio/Stats |

## 7. Сводка после волны 3 (делает оркестратор)

- `main.ts`: регистрация команд `tempo-create-alarm`, `tempo-stats`, `tempo-custom-sounds`; передача
  `stats` в `recordSession`/`recordDone` из `PomodoroClock.onPhaseComplete` и `RingModal.onDone`;
  передача `readFile` (через `app.vault`) в `SoundPlayer.playAlarm`; открытие `StatsView` из виджета и
  панели будильников.
- Проверка: `cd obsidian-plugin && bunx tsc --noEmit && bun run test && node esbuild.config.mjs production`,
  затем `node deploy.mjs --vault "D:/OBSIDIAN SPACE"`.

## 8. Проверки (кто чем доказывает)

| Проверка | Команда/шаг |
|---|---|
| Типы и тесты плагина | `cd obsidian-plugin && bunx tsc --noEmit && bun run test` |
| Новые тесты редактора | создание/правка/отмена/валидация всех пяти повторов |
| Новые тесты отсрочки | `snooze` подавляет штатную минуту, звонит один раз в отложенную |
| Новые тесты звука | профиль/мелодия/файл, откат при битом файле, чтение файла не пишет в хранилище |
| Новые тесты статистики | запись события, периоды 1/7/30, серия, обрезка сырого, старый `data.json` без `stats` |
| Живая приёмка | Obsidian 1.13.7: создать будильник на +2 мин → звонит; отложить на 1 мин → звонит снова; прослушать файл и мелодию; открыть статистику после фазы и «Сделал» |
| Регрессия | прежние 42 теста и живой импорт сетапа |
