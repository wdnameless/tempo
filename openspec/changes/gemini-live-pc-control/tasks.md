# Tasks — Gemini Live voice control

Порядок: срез 1 обязателен для среза 2; срезы 2–5 после него идут параллельно, зоны не пересекаются.

## Покрытие требований

| Требование | Где закрывается |
|---|---|
| R01 разбор трёх источников | срез 0 (`recon.md` §4) |
| R02 WSS из Rust, ключ в keyring | срез 1 (`session.rs`, `credentials::get_live`, `live_set_key`) |
| R03 действия Tempo голосом | срез 4 (`installLiveToolHost`, `applyAlarmDrafts`) |
| R04 управление ОС + allowlist | срез 2 (`os.rs`, `apps.json`, `os_lock_screen`) |
| R05 зрение экрана ≤1 к/с | срез 3 (`vision.rs`, `os_look_at_screen`) |
| R06 хоткей + кнопка в чате | срез 1 (хоткей) + срез 5 (`AIChatDrawer`) |
| R07 подтверждение разрушительного | срез 4 (`LiveConfirmCard`) + срез 2 (`live://confirm`, `ConfirmOsCard`) |
| R08 лимиты сессии, реконнект | срез 1 (`goAway`, `sessionResumption`, `contextWindowCompression`) |
| R09 видимое состояние и транскрипт | срез 1 (`live://state`, `live://transcript`) + срез 5 (панель) |
| R10 честный отказ | срез 1 (`LiveErrorCode`, разбор `Close` reason) + срез 5 (сообщения по коду) |

## Срез 0 — разбор источников (R01) · владелец: orchestrator

- [x] Прочитать `livekit/livekit` (Go SFU), `livekit/agents` (Python/Node), Agents UI (shadcn) и
      документацию Live API; записать вывод в `recon.md` §4 таблицей «что взято / что отклонено и почему»
- [x] Сверить утверждения репозиториев с фактическим поведением: LiveKit-агент — серверный участник,
      turn-detection и barge-in уже есть в Live API, Agents UI тянет несуществующий в проекте
      Tailwind-слой

**Приёмка среза:** `recon.md` §4 называет по каждому из трёх источников конкретную причину «берём» или
«не берём», и это причина, а не пересказ README.

## Срез 1 — транспорт (Rust) · владелец: voice-transport

- [ ] `src-tauri/Cargo.toml`: `tokio-tungstenite` 0.29 (`connect` + `rustls-tls-webpki-roots`,
      `default-features = false`); фича `jpeg` к `image`; второй `tungstenite` в графе не появляется
      (проверить `cargo tree -d`)
- [ ] `src-tauri/src/live/mod.rs`: `LiveManager`, `LiveStatus`, `LiveState`, `LiveError`, команды
      `live_start` / `live_stop` / `live_status` / `live_send_text` / `live_arm_os` / `live_set_vision`
      / `live_tool_result` / `live_confirm` / `live_settings_get` / `live_settings_set` / `live_set_key`
      / `live_check_key`
- [ ] `#[serde(rename_all = "camelCase")]` на каждом типе, который уходит в вебвью (`LiveStatus`,
      `LiveError`, `LiveSettings`, `KeyCheck`, payload'ы событий): иначе `awaitingArm`/`osArmed`/`sinceMs`
      приходят как `awaiting_arm`/`os_armed`/`since_ms`, превращаются в `undefined`, и кнопка
      вооружения не появляется никогда
- [ ] Юнит-тест сериализации: `serde_json::to_value(LiveStatus{..})` содержит ключ `awaitingArm` и не
      содержит `awaiting_arm`
- [ ] `src-tauri/src/live/session.rs`: `connect` (setup на `generationConfig.responseModalities`,
      `inputAudioTranscription`, `outputAudioTranscription`, `sessionResumption: {}`,
      `contextWindowCompression: { slidingWindow: {} }`; ожидание `setupComplete` ≤10 c; разбор
      `Close` с кодом и reason), цикл чтения (`serverContent`, `toolCall`, `goAway`,
      `sessionResumptionUpdate`), `reconnect` с handle, 3 попытки
- [ ] `src-tauri/src/live/audio.rs`: `AudioWatcher` + `LiveWatcher` (f32→i16→base64), `Playback`
      на `rodio` (24 кГц, `push`, `flush` по `interrupted`)
- [ ] `src-tauri/src/stt/capture.rs`: `AudioCaptureState.audio_watchers` + сеттер и поле `watchers` в
      `ChunkSinks` (владелец зоны подтверждает две правки; `StreamRouter` и путь диктовки не трогаются)
- [ ] `src-tauri/src/lib.rs`: регистрация команд в `generate_handler!`, хоткей `Ctrl+Alt+Space` в
      `register_shortcuts`, взаимное исключение с диктовкой
- [ ] Хоткей: сохранение акселератора голоса проходит `stt::shortcuts::validate` до записи в prefs;
      занятый акселератор → существующая ошибка `hotkey_taken`, прежнее значение остаётся. Повторное
      нажатие во время активной сессии её останавливает
- [ ] `credentials.rs`: добавить аккаунт `google-live-key` через существующие приватные `set_for`/`get_for`
      (`credentials.rs:15,26,45`) — публичные `set_live`/`get_live`; существующие `set/get/has` для
      копилота не трогать (иначе ключ Gemini затрёт ключ OpenAI-совместимого провайдера)
- [ ] Команда `live_check_key`: `GET /v1beta/models` сохранённым ключом → `{ ok, code }`
- [ ] Тесты: `#[cfg(test)]` на разбор серверных кадров (fixture-строки из документации Live API),
      на маппинг `error → LiveErrorCode`, на троттлинг кадров; без сети

**Приёмка среза:** `cargo test` зелёный; юнит-разбор кадра `toolCall` и `goAway` покрыт; `cargo tree -d`
не показывает второй `tungstenite`.

### Общий шов: `create_alarms` должен писать, а не показывать превью

`executeAction` для `create_alarms` (`aiCompiler.ts:2485-2500`) возвращает план как превью — запись делает
`AIChatDrawer.handleConfirmAlarms` (`AIChatDrawer.tsx:592-624`), вызывая `applyAlarms` из `services/alarms.ts:279`.
Голосовой хост не имеет права пройти этот путь мимо: без записи модель скажет «создал», а будильника не будет.
Поэтому общий шов выносится в `src/services/alarmIntents.ts`:

```ts
/** AlarmDraft (план) → Alarm[] → SQLite + планировщик. Единственный путь записи будильников из плана. */
export async function applyAlarmDrafts(drafts: AlarmDraft[]): Promise<Alarm[]>;
```

- Владелец: срез 1 (этот, до параллельных срезов), потому что его используют и чат, и голос.
- `AIChatDrawer.handleConfirmAlarms` переводится на него: удаляется дублирующий маппинг draft→Alarm,
  поведение (id, обрезка label до 60, `voicePrompt ?? note`, `enabled: true`) остаётся тем же.
- Голосовой хост вызывает его же для `confirmClass !== 'danger'`, поэтому «поставь будильник» пишет сразу.
- Для `danger` план сначала проходит карточку `LiveConfirmCard` (существующий `ConfirmPreview`,
  `confirmClass === 'danger'`), и только после подтверждения — тот же шов `applyAlarmDrafts`/`executeAction`.
  `live://confirm` здесь не участвует: он существует только для действий, которые исполняет Rust.

Без этого пункта R03 («голос ставит будильник») не выполняется: превью — не будильник.

## Срез 2 — действия ОС (Rust) · владелец: os-actions

- [ ] `src-tauri/src/live/os.rs`: `OsAction`, `execute`, allowlist из `apps.json` в `app_data_root()`
      (создаётся при первом старте из `include_str!("apps.default.json")`, пустой/битый файл → пустой
      allowlist, а не «запускай что сказали»)
- [ ] `Win32_System_Shutdown` (`LockWorkStation`) и `Win32_UI_Shell` (`SHFileOperationW`) добавить в
      `windows-sys` features; это две новые фичи поверх уже включённых девяти
- [ ] `os_lock_screen` — сразу, без подтверждения; `os_recycle_file` — класс `confirm`
      (`live://confirm`, kind `recycle-file`), `FOF_ALLOWUNDO`, путь обязан быть абсолютным и внутри
      домашнего каталога, иначе `path_not_allowed` ещё до карточки
- [ ] Запуск приложения через `std::process::Command` с `CREATE_NO_WINDOW`; отказ на неизвестное имя
- [ ] Окна: перечисление и фокус через `windows-sys` — `EnumWindows`, `SetForegroundWindow`,
      `ShowWindow`, `GetWindowThreadProcessId`, `GetCursorPos` лежат в
      `Win32::UI::WindowsAndMessaging`, `SendInput` — в `Win32::UI::Input::KeyboardAndMouse`,
      `QueryFullProcessImageNameW` — в `Win32::System::Threading`; все три фичи уже включены
      (`Cargo.toml:94`), добавлять ничего не нужно
- [ ] Ввод: клик/движение/скролл через `SendInput` (`MOUSEINPUT`), текст — `build_direct_sequence`,
      готовые чаты — `send_key_actions` (`dictation.rs:117,694`). Имена клавиш из `os_press_keys`
      (`"CTRL"`, `"S"`, `"ENTER"`) переводятся в VK **одной таблицей** в `os.rs`; существующие
      константы `VK_*` импортируются, а не переписываются. Неизвестное имя клавиши → отказ
      `{"ok":false,"error":"unknown_key"}`, никакой «примерно такой» клавиши
- [ ] Стража терминала: перед `os_type_text`/`os_press_keys`/`os_click` прочитать активное окно —
      `GetForegroundWindow` → `GetClassNameW`, `GetWindowTextW`, `GetWindowThreadProcessId` +
      `QueryFullProcessImageNameW` — и классифицировать по трём признакам (класс окна, имя процесса
      терминала/оболочки, диалог Run `#32770`). На терминале `ENTER`, `CTRL+J`, `CTRL+M` или перевод
      строки в тексте переводят вызов в класс `confirm` с точной строкой. Фокус перепроверяется
      непосредственно перед `SendInput`; смена окна → `{"ok":false,"error":"focus_changed"}` и никакой
      инъекции. Классификация — чистая функция, покрытая тестами на реальных именах классов и процессов
- [ ] Браузерные оболочки: заголовок вкладки с `Jupyter`/`Codespaces`/`Cloud Shell`/`Terminal`/`Console`/
      `SSH` поднимает окно до `terminal_window` с тем же правилом `ENTER → confirm`; остаточный риск
      (веб-терминал с нейтральным заголовком) записан комментарием рядом с функцией, не спрятан
- [ ] Громкость: `SendInput` с `VK_VOLUME_UP` (0xAF) / `VK_VOLUME_DOWN` (0xAE) — новых констант в
      `dictation.rs` нет, добавить их локально в `os.rs`, не расширяя чужой модуль
- [ ] `os_shell` и `os_window_action{close}` без подтверждения не исполняются: оба помечаются
      `confirm`, Rust публикует `live://confirm` и держит вызов в `PendingOsAction` до
      `live_confirm(id, approved)` или до таймаута 120 c (тогда отказ); модель все это время не
      получает `toolResponse`
- [ ] Тесты: чистая логика (`allowlist`, классификация `safe|armed|confirm`, нормировка клика в
      виртуальный рабочий стол) без реального ввода

**Приёмка среза:** тесты зелёные; `cargo tree -d` без новых дублей; ручной прогон `os_launch_app`
на разрешённом имени запускает процесс.

## Срез 3 — зрение (Rust) · владелец: vision

- [ ] `src-tauri/src/live/vision.rs`: `capture_frame`, `capture_frame_throttled` (≤1 к/с), сжатие до
      1280 px по ширине, JPEG q=70, `MonitorRect` из `xcap::Monitor::{x,y,width,height,scale_factor}`;
      выбор монитора — `xcap::Monitor::from_point(cursor)` (`xcap-0.9.8/src/monitor.rs:33`)
- [ ] Не переиспользовать `screenshot::capture::{capture_by_id, image_to_png_bytes}`: та функция
      жёстко кодирует PNG и возвращает `Vec<u8>` без геометрии. Взять оттуда только `xcap`-путь
      (`monitor.capture_image()`), а JPEG писать через `image::codecs::jpeg::JpegEncoder` —
      фича `jpeg` в `image` 0.25 сейчас выключена (`image = { …, features = ["png"] }`), добавить
- [ ] Отправка `realtimeInput.video` с `mimeType: "image/jpeg"`; `os_look_at_screen` `once|continuous|off`
- [ ] При `vision == Off` инструменты `os_click` и `os_move_mouse` отказывают с
      `{"ok":false,"error":"vision_required"}` — клик по невидимой цели не выполняется никогда
- [ ] Тесты: троттлинг; нормировка клика в виртуальный рабочий стол (`MOUSEEVENTF_ABSOLUTE |
      MOUSEEVENTF_VIRTUALDESK`) на трёх конфигурациях: один монитор, два в ряд, монитор с
      отрицательной координатой; отказ клика при `vision == Off`

**Приёмка среза:** ручной прогон: кадр уходит, модель отвечает про содержимое; при `off` кадров нет.

## Срез 4 — вебвью: хост инструментов · владелец: ui-host

- [ ] `src/services/liveVoice.ts`: обёртка над командами и `listen('live://*')`, типы из
      `interfaces.md §7`
- [ ] `src/services/liveTools.ts`: `tempo_context` — `readTempoContext()` собирает `TempoContext` из
      `activeTab` (`App.tsx:212`), `timer_get_state` (`timer.ts:68`) и `listAlarms` +
      `computeLocalAlarmPreview` (`alarms.ts:306`); отсутствующая подсистема → `null`, никогда не
      подставляется догадка; Rust на этот вызов `toolResponse` не шлёт, пока не придёт `live_tool_result`
- [ ] `src/services/liveTools.ts`: `installLiveToolHost` — `tempo_command` → сначала
      `AICompilerService.compileLocalIntent` (офлайн, без ключа, `aiCompiler.ts:2025`); если план
      `noop` и есть ключ копилота — `compileIntent`; затем `confirm`, если
      `plan.confirmClass === 'danger'` (класс уже проставлен из `DANGER_ACTIONS`, `aiCompiler.ts:1242`)
      → `executeAction` → `live_tool_result`; для `os_*` — прокси в Rust; каждый путь возвращает
      модели честный `{ ok, result }` или `{ ok:false, error }`
- [ ] `src/services/liveSettings.ts` по образцу `speechSettings.ts` (`getPref`/`setPref`/`subscribePrefs`)
- [ ] Тесты (vitest): `tempo_command` с безопасным действием не зовёт `confirm`; с `delete_alarms`
      зовёт и при отказе возвращает `declined`; неизвестное действие → честная ошибка

**Приёмка среза:** `bun run test` зелёный; тесты не трогают сеть и Rust.

## Срез 5 — UI · владелец: ui-panel

- [ ] `src/components/LiveVoicePanel.tsx`: состояние, транскрипт, «стоп», «смотреть экран»,
      «управление ПК», индикатор ошибки с кодом; при `awaitingArm` в панели появляется встроенная
      подсказка с кнопкой «Разрешить управление ПК» — единственный жест вооружения; `osArmed`
      сбрасывается в false при завершении сессии и при реконнекте
- [ ] `src/components/LiveConfirmCard.tsx` — обёртка над существующим `ConfirmPreview` для
      `tempo_command` с `confirmClass === 'danger'` (пропсы `ConfirmPreviewProps` уже содержат
      `actionPlan`, `aiCompiler.ts:407`); карточка автоотказывает через 120 c и при закрытии панели,
      `live_stop` или потере соединения — модель не ждёт ответа в мёртвой сессии
- [ ] `src/components/ConfirmOsCard.tsx` — отдельная карточка для `LiveConfirmRequest` (shell, закрытие
      окна, корзина): показывает точную команду, две кнопки, без фальшивого `AIActionPlan`; тот же
      таймаут 120 c, отказ шлёт Rust
- [ ] `AIChatDrawer.tsx`: кнопка «голос» и встроенная панель (проп `aiSettings` уже есть)
- [ ] `SettingsView.tsx`: секция «Голос» — модель, голос, язык, хоткей, режим зрения, поле ключа
      Google (через `live_set_key`, значение показывается плейсхолдером), кнопка проверки
      (`live_check_key` → `{ ok, code }`)
- [ ] Тесты (vitest + testing-library): панель показывает `no_key`, `auth`, `busy` разными сообщениями;
      подтверждение не даёт выполнить действие при отказе

**Приёмка среза:** `bun run check` зелёный.

## Срез 6 — сквозная проверка · владелец: orchestrator

- [ ] `bun run check` и `bun run test:rust`
- [ ] `node scripts/app-qa.mjs` → CDP: старт по хоткею, транскрипт в панели
- [ ] Живые ходы (нужен ключ пользователя): будильник, задачи, удаление с подтверждением, вопрос про
      экран, реконнект после kill соединения, неверный ключ
- [ ] Обновить `README.md` (раздел «Что умеет») и `.tempo-state.md`
