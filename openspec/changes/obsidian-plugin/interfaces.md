# Interfaces — obsidian-plugin (frozen before Wave 3)

## 0. Каналы и владельцы

| Путь | Владелец | Никто больше не пишет |
|---|---|---|
| `obsidian-plugin/src/**` | builder плагина | да |
| `obsidian-plugin/package.json`, `esbuild.config.mjs`, `tsconfig.json`, `styles.css`, `deploy.mjs` | builder плагина | да |
| `obsidian-plugin/__tests__/**` | builder плагина | да |
| `src-tauri/src/setup_export.rs`, `src-tauri/src/lib.rs` (регистрация команды), `src-tauri/src/storage/schema.rs` (только чтение) | builder Tempo | да |
| `src/services/setupExport.ts` | builder Tempo | да |
| `src/components/SettingsView.tsx`, `src/services/i18n.ts` | builder Tempo (только свои вставки) | да |
| `src/services/__tests__/setupExport.test.ts` | builder Tempo | да |
| `.gitignore`, корневой `package.json` (скрипты) | builder Tempo | да |
| `openspec/changes/obsidian-plugin/**` | оркестратор | да |

Общий контракт — **файл `tempo-setup` JSON**. Обе стороны пишут его по одной схеме; ни одна сторона
не читает чужие исходники, только этот документ.

## 1. Документ `tempo-setup` (v1) — единственный канал

```jsonc
{
  "format": "tempo-setup",          // обязательно, литерал
  "version": 1,                      // обязательно, целое
  "exportedAt": "2026-09-25T12:00:00.000Z",
  "app": { "name": "Tempo", "version": "0.23.12" },
  "pomodoro": {
    "focusMin": 50,                  // 10..120
    "shortRestMin": 10,              // 1..30
    "longRestMin": 20,               // 5..60
    "longBreakEvery": 4,             // 1..12
    "autoStart": false,
    "endSound": "chime",             // id профиля Tempo или null
    "ticks": { "enabled": true, "volume": 0.5 },
    "alarmVolume": 0.15,             // 0..1, громкость звонка
    "defaultAlarmSound": "beep"      // разрешённый профиль по умолчанию
  },
  "alarms": [{
    "id": "sched_chair_1115",
    "label": "Сет на стуле (Пресс и кор)",
    "time": "11:15",                 // HH:MM, локальное время
    "repeat": "daily",               // once|daily|days|date|interval
    "days": [],                      // 0=Вс..6=Сб (как scheduler.rs), только для repeat=days
    "date": null,                    // YYYY-MM-DD, только для repeat=date
    "intervalMinutes": null,         // >0, только для repeat=interval
    "windowStart": null,             // HH:MM, только для interval
    "windowEnd": null,               // HH:MM, только для interval
    "enabled": true,
    "sound": "beep",                 // УЖЕ разрешённый профиль (см. §2), не "default"
    "voicePrompt": null,
    "note": "Сет на стуле (3 мин): …"
  }]
}
```

Правила: `alarms` — все строки с `deleted_at IS NULL` (и `enabled: true`, и `enabled: false`);
`days` — воскресенье-базовые; `sound` — результат резолва, а не `"default"`; ключи ИИ, чат, задачи,
заметки, предпочтения и пути к пользовательским аудиофайлам в документ не входят.

## 2. Резолв звука (обязан совпасть на обеих сторонах)

`override(pref tempo_alarm_sound_override_<id>)` → `alarm.sound` (если известен) →
`tempo_alarm_sound_default` → `tempo_alarm_sound_profile` → `gentle`.
Известные профили: `gentle · chime · arpeggio · bell · radar · energetic · beep`.
Неизвестное значение (путь к файлу) → пишется как есть, плагин откатывается на дефолт и сообщает.

## 3. Tempo → Rust (`src-tauri/src/setup_export.rs`)

```rust
/// Собирает документ tempo-setup v1 из БД. Только чтение.
pub fn build_setup_document(app: &tauri::AppHandle) -> Result<String, String>;

/// Сохраняет документ через диалог ОС. Err("cancelled") — пользователь закрыл диалог.
#[tauri::command]
pub async fn setup_export_save(app: tauri::AppHandle) -> Result<Option<String>, String>; // путь либо None
```
Регистрируется в `lib.rs` рядом с `vault::*`. `Cargo.toml`: `tauri-plugin-dialog` уже подключён;
при необходимости добавить `"dialog:allow-save"` в `src-tauri/capabilities/default.json`.

## 4. Tempo → TS (`src/services/setupExport.ts`)

```ts
export const SETUP_FORMAT = 'tempo-setup';
export interface SetupDocument { format: 'tempo-setup'; version: number; exportedAt: string; app: {name:string;version:string}; pomodoro: PomodoroSetup; alarms: SetupAlarm[] }
export interface PomodoroSetup { focusMin:number; shortRestMin:number; longRestMin:number; longBreakEvery:number; autoStart:boolean; endSound:string|null; ticks:{enabled:boolean;volume:number}; alarmVolume:number; defaultAlarmSound:string }
export interface SetupAlarm { id:string; label:string; time:string; repeat:AlarmRepeat; days:number[]; date:string|null; intervalMinutes:number|null; windowStart:string|null; windowEnd:string|null; enabled:boolean; sound:string; voicePrompt:string|null; note:string|null }

/** Собирает документ из живого состояния (alarms + prefs). Ключи ИИ не читает. */
export async function buildSetupDocument(): Promise<SetupDocument>;
/** Открывает диалог сохранения и пишет файл. Вернёт путь или null (отмена). */
export async function exportSetupToFile(): Promise<string | null>;
/** Человекочитаемая сводка для UI: сколько будильников, во сколько экспорт. */
export function describeSetup(doc: SetupDocument): string;
```

## 5. Плагин (Obsidian) — публичные имена

```
obsidian-plugin/
  manifest.json     id "tempo-companion", isDesktopOnly true, minAppVersion "1.5.0"
  main.ts           TempoCompanionPlugin extends Plugin: onload/onunload, команды, ribbon, настройки
  src/model.ts      SetupDocument/SetupAlarm/PomodoroSetup (те же поля, что §1) + parseSetupDocument(unknown): Result
  src/scheduler.ts  nextRing(alarm, from): number|null; occurrencesBetween(alarm, from, to): number[]; describeRepeat(alarm): string
  src/ringEngine.ts class RingEngine { start(); stop(); snooze(id,min); due(now) } — единственный таймер звонков (1 tick/сек)
  src/sounds.ts     7 профилей Tempo как данные + play(profileId, volume) / stop() через AudioContext
  src/pomodoro.ts   class PomodoroClock { start/pause/reset/skip; snapshot(): PomodoroSnapshot } — фазы, N из 4, счёт за сегодня
  src/ringView.ts   полноэкранный экран звонка: label + note целиком, mute, «сделал»
  src/widget.ts     плавающий виджет: время, фаза, старт-пауза-сброс, кнопка списка
  src/alarmsPanel.ts список ближайших звонков (вкл/выкл, отсчёт, удалить)
  src/journal.ts    appendSession(row) / appendAlarmDone(alarm) → Journal/Tempo/YYYY-MM.md
  src/settings.ts   TempoCompanionSettings + SettingTab (импорт/экспорт, папка журнала, звук, громкость)
  src/importExport.ts  importSetupFromFile(): ImportReport; exportSetupToFile()
  src/i18n.ts       ru/en строки (язык Obsidian через moment.locale())
  styles.css        классы .tempo-*
```

`ImportReport = { imported: number; skipped: {label:string; reason:string}[]; pomodoroApplied: boolean }`.

## 6. Формат журнала (общий для обеих сторон, читается Dataview)

`Journal/Tempo/YYYY-MM.md`, одна таблица на месяц:

```markdown
| Время | Тип | Метка | Результат | Источник |
| --- | --- | --- | --- | --- |
| 2026-09-25 11:15 | Будильник | Сет на стуле (Пресс и кор) | Сделал | Obsidian |
| 2026-09-25 11:40 | Помодоро | Фокус 50 мин | Завершено | Obsidian |
```

## 7. Проверки (кто чем доказывает)

| Проверка | Команда/шаг |
|---|---|
| Tempo, типы и линт | `bun run check` (`tsc && eslint src && vitest run`) |
| Ядро | `bun run test:rust` (`cargo test`) |
| Экспорт живьём | запуск приложения → «Настройки → Интеграции → Экспорт для Obsidian» → файл на диске разобран `bun -e` |
| Плагин, логика | `bun run test:plugin` (vitest внутри `obsidian-plugin/`) |
| Плагин, загрузка | `node obsidian-plugin/deploy.mjs` → Obsidian запущен → консоль без ошибок, виджет и список видны |
