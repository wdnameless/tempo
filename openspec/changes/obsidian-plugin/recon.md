# Recon — obsidian-plugin (T2, Wave 1)

## Что уже есть в репозитории (reuse > extend > create)

| Что | Где | Как используем |
|---|---|---|
| Модель будильника, повторы, окно | `src/services/alarms.ts` (`Alarm`, `alarmFromRow`, `resolveAlarmSound`) | форма переноса повторяет её один-в-один |
| Семантика повторов | `src-tauri/src/scheduler.rs:154` `rings_on`, `Repeat` | `days` — **воскресенье-базовые** (`num_days_from_sunday`), окно `window_start/window_end` для `interval` |
| Звук | `src-tauri/src/alarm_sound.rs` (`BUILTIN_PROFILES`, `NoteSpec`, `Harmonic`, `cadence`) | таблицы профилей копируются в плагин как данные, синтез — WebAudio |
| Тайминги помодоро | `src-tauri/src/timer.rs` (`TimerSnapshot`, `set_pomodoro_settings`, `MIN/MAX_*`) | в сетап идут `focus_min/short_rest_min/long_rest_min/auto_start` + `long_break_every` из настроек |
| Резолв звука | `src/services/alarmSound.ts` (`resolveAlarmSound`) | экспорт обязан пройти тот же путь (override pref → alarm.sound → default pref → `gentle`) |
| Диалоги ОС | `src-tauri/src/vault.rs:265` `vault_pick_folder` через `tauri-plugin-dialog` | рядом появляется save-dialog для экспорта |
| Кнопки/секции настроек | `src/components/SettingsView.tsx` (секция `integrations`) | кнопка экспорта встаёт туда |
| i18n | `src/services/i18n.ts` (ru+en пары ключей) | все подписи через ключи |
| Тесты | `vitest` (`vitest.config.ts` include `src/**`), `cargo test` | плагин получает собственный `test:plugin` (vitest из `obsidian-plugin/`) |

## Чего нет и почему появляется новое

- `StoreService.exportJson()` есть, но **UI-кнопки нет** и формат — вся база (включая `preferences`,
  чат, задачи). Будильники там лежат строками таблицы (`days` — JSON-строка, `enabled` — 0/1) и без
  разрешённого звука. Слой представления сетапа отсутствует — создаём.
- Плагин — новая поверхность; в репозитории нет ни `obsidian`, ни esbuild.

## Живые данные (проверено на `D:/progg/Tempo/data/tempo.db`)

- 16 активных будильников (`deleted_at IS NULL`), все включены: сеты на стуле, силовой блок А/Б,
  прогулка, питание, подготовка.
- Звук у всех — `default`; фактическое значение по умолчанию — `beep` (`tempo_alarm_sound_profile`),
  громкость `tempo_alarm_volume = 0.15`.
- Тайминги: `tempo_block_focus_min=50`, `tempo_block_rest_min=10`; `long_break_minutes`/`long_break_every`
  в предпочтениях отсутствуют → берутся дефолты приложения (20 / 4).
- Хранилище Obsidian: `D:/OBSIDIAN SPACE` (desktop, Obsidian.exe `D:/progg/Obsidian/Obsidian.exe`),
  плагины в `.obsidian/plugins/`, установленный пример — `pomodoro-widget` (**включён** в
  `community-plugins.json` → R16).

## Границы и приёмка (observable)

- Экспорт: файл создан, `format: "tempo-setup"`, в нём 16 будильников, ключа ИИ нет.
- Импорт: в плагине 16 будильников, повторы и звуки совпадают с Tempo; повторный импорт того же
  файла не создаёт дублей.
- Звонок: в назначенную минуту появляется экран со **полным** текстом, sound играет, mute замолкает
  без закрытия, галочка закрывает и добавляет одну строку в `Journal/Tempo/YYYY-MM.md`.
- Помодоро: фокус 50 мин → короткий отдых 10; на 4-м фокусе — длинный отдых 20; счётчик «N из 4».
- Тесты: `bun run check` (tsc + eslint + vitest) и `cargo test` зелёные; плагин — `bun run test:plugin`
  и загрузка в реальном Obsidian (`console` без ошибок, виджет виден).
