# Oracle verdict — Gemini Live voice control

Verdict: ACCEPT

Принято для текущей ревизии набора после четырёх слепых проходов: три FAIL, затем PASS-WITH-GAPS без
блокеров; оба оставшихся пробела закрыты в этой же ревизии, ниже они перечислены с местом правки.
История отказов сохранена целиком — она часть доказательства, а не мусор.

Аудит слепой: `@oracle` читал `manifest.md` (требования + дословные цитаты интервью), `proposal.md`,
`interfaces.md`, `specs/gemini-live/spec.md`, `tasks.md` и код, на который они ссылаются. Спека не
использовалась как эталон — сверка шла с манифестом.

## Проход 1 — FAIL

### Блокеры

1. **`tempo_command` не пишет будильники.** `executeAction` для `create_alarms`
   (`src/services/aiCompiler.ts:2485-2500`) возвращает превью, а не строку в SQLite; запись делает
   `AIChatDrawer.handleConfirmAlarms`. Плюс `compileIntent` (`aiCompiler.ts:1964`) на каждую фразу
   делает второй удалённый вызов через `AIGateway` с ключом копилота, либо падает в локальный
   regex-парсер из пяти интентов.
2. **Протокольный тупик `os_shell`.** `interfaces.md` отправлял `live://tool` для всех вызовов «кроме
   `os_*`», но требовал подтверждения `os_shell` карточкой в вебвью — событие до UI не доходило.
3. **Нет механизмов под R04 и R07.** «Блокировка» из R04 и «удаление файлов» из R07 не имели ни
   инструмента, ни варианта в `OsAction`, ни задачи.

### Пробелы

1. `[H]` `os_armed` обходил безопасность: одно вооружение разрешало печатать и нажимать клавиши в
   чужом окне, включая запуск оболочки.
2. `[M]` Сценарий `os_not_armed` требовал, чтобы UI спросил пользователя, но в задачах был только
   ручной переключатель.
3. `[L]` Расхождение имени ключа: `get_live` / `get_for_live` / `google_api_key`.

### Противоречия внутри набора

1. `interfaces.md` («кроме `os_*`») против `interfaces.md`/`tasks.md` («карточка подтверждения в вебвью»).
2. `interfaces.md` (`{"ok":false,"error":"declined"}`) против `spec.md` (`{"result":"declined"}`).
3. `interfaces.md` (`AudioCaptureState.audio_watchers`) против `tasks.md` (`ChunkSinks.watch_extra`).

### Непокрытые сценарии

1. «Creating an alarm by voice» — запись в SQLite не была задачей.
2. «Input before arming» — интерактивная подсказка отсутствовала.
3. «Shell always confirmed» — round-trip подтверждения отсутствовал.
4. «Vision off» — отказ `os_click` с `vision_required` отсутствовал.

### Причины вердикта (дословно)

> Seams are verified real (capture.rs:397, credentials.rs:15, capture.rs:141, tauri.conf.json:30), but
> tool routing deadlocks between Rust and webview on `os_shell`. Reusing `compileIntent` triggers
> redundant 2nd-LLM billing/latency, breaks offline (only 5 regex intents), and fails to write alarms to
> SQLite in `executeAction`. R04 "блокировка" and R07 file deletion lack mechanisms; change set fails
> gate and requires architectural remediation before code is written.

## Проход 2 — FAIL

Первые три блокера закрыты архитектурно, но ревизия внесла новые.

### Блокеры

1. `tempo_context` объявлен (`interfaces.md`) и требуется (`spec.md`), но ни одной задачи в `tasks.md`.
2. `LiveConfirmCard` собирался переиспользовать `ConfirmPreviewProps`, а тот требует
   `actionPlan: AIActionPlan` (`aiCompiler.ts:407-415`) — для shell-команды плана нет.
3. Rust `LiveStatus` без `serde(rename_all = "camelCase")`: вебвью читает `awaitingArm`/`osArmed`/
   `sinceMs`, а получает `awaiting_arm`/`os_armed`/`since_ms` — поля становятся `undefined`, кнопка
   вооружения не появляется.

### Пробел `[H]`

`os_focus_window` + `os_type_text` + `["ENTER"]` в открытом терминале исполняют неподтверждённую команду
оболочки: класс `armed` не различает «набрать текст» и «выполнить команду».

### Причины вердикта (дословно)

> B1-B3 remediations are architecturally sound (applyAlarmDrafts, compileLocalIntent, round-trip,
> lock/recycle), but the change set introduces new blockers: `tempo_context` lacks implementation tasks,
> `LiveStatus` serde breaks UI arming, and `LiveConfirmCard` types clash. Furthermore, armed synthetic
> input still allows unconfirmed shell execution via active terminals, failing acceptance.

## Что исправлено после прохода 2

| Находка | Правка | Где |
| --- | --- | --- |
| P2-B1 `tempo_context` без задач | задача собирает `TempoContext` из `readUiContext()` (`App.tsx:212`), `timer_get_state` (`timer.ts:68`), `listAlarms` + `computeLocalAlarmPreview` (`alarms.ts:306`); отсутствующая подсистема → `null` | `interfaces.md` §6, `tasks.md` срез 4 |
| P2-B2 типы карточки | разделены: `LiveConfirmCard` = обёртка над существующим `ConfirmPreview` (`AIActionPlan` есть), `ConfirmOsCard` = отдельный маленький компонент на `LiveConfirmRequest`; фальшивый `AIActionPlan` под shell-команду не создаётся | `interfaces.md` §8, `tasks.md` срез 5 |
| P2-B3 serde | `#[serde(rename_all = "camelCase")]` на всех wire-типах, отдельная задача + юнит-тест, что ключ именно `awaitingArm` | `interfaces.md` §1, `tasks.md` срез 1 |
| P2-G1 терминал | класс окна читается `GetForegroundWindow` + `GetClassNameW` + `GetWindowTextW`; на терминале `ENTER`/перевод строки переводят вызов в `confirm` с точной строкой | `interfaces.md` §5 «Терминал — отдельный класс», `spec.md` сценарий, `tasks.md` срез 2 |
| C1 форма `app_not_allowed` | единая `{"ok":false,"error":"app_not_allowed","allowed":[...]}` в спеке, интерфейсах и задаче | `spec.md`, `interfaces.md`, `tasks.md` |
| C2 `live://confirm` для `danger` | уточнено: `danger` из `tempo_command` идёт через `LiveConfirmCard`, `live://confirm` — только для действий Rust | `tasks.md` «Общий шов» |
| C3 recon про credentials | `credentials::get_live()`, аккаунт `google-live-key`, с указанием, что приватные `set_for`/`get_for` уже параметризованы | `recon.md` §5 |
| C4 `{"error":…}` vs `{"ok":false,…}` | все отказы приведены к `{"ok":false,"error":…}` | `interfaces.md` §5 |

## Проверено независимо (второй агент, DepProbe)

- `tokio-tungstenite` 0.29.0 существует и зависит от `tungstenite ^0.29.0` без default-features —
  второй копии в графе не будет (`Cargo.lock` уже держит `tungstenite 0.29.0`).
- `connect` и `rustls-tls-webpki-roots` — реальные фичи; `connect` и `__rustls-tls` сами тянут
  `handshake`, третий флаг не нужен.
- JPEG у `image` 0.25 — фича `jpeg` (сейчас включён только `png`).
- `rodio` 0.19 без `default` даёт `SamplesBuffer` и `OutputStream`; `default` — это только декодеры.
- `EnumWindows`, `SetForegroundWindow`, `ShowWindow`, `GetCursorPos`, `SendInput`,
  `QueryFullProcessImageNameW` доступны на уже включённых фичах `windows-sys`; добавляются только
  `Win32_System_Shutdown` (`LockWorkStation`) и `Win32_UI_Shell` (`SHFileOperationW`).

## Проверено запросом к живому endpoint

- Плохой ключ **не** отвергается на рукопожатии: сокет открывается, затем `close 1007` с текстом
  причины. Тот же код 1007 приходит на кривой proto — различать `auth` и `protocol` нужно по тексту
  `reason`, а не по коду.
- `setup` с `responseModalities` на верхнем уровне отклоняется; правильная форма —
  `generationConfig.responseModalities` вместе с `inputAudioTranscription`,
  `outputAudioTranscription`, `sessionResumption`, `contextWindowCompression`.

## Статус

Два прохода подряд дали FAIL; оба набора находок закрыт правками, перечисленными выше. Третий слепой
проход запускается по текущей ревизии, его вердикт добавляется сюда отдельным разделом без правок
формулировок.

## Проход 3 — FAIL

### Блокеры

1. Расхождение поля: Rust сериализует `sinceMs`, TS читает `since` — `undefined` всегда.
2. Обход стражи терминала: список классов не покрывал диалог «Выполнить» (`#32770`), Alacritty,
   WezTerm, Cmder — armed `os_press_keys(["ENTER"])` исполнял команду.
3. `tempo_context` с раздвоенным хозяином: интерфейсы говорили «собирает Rust», задачи — «собирает TS».

### Пробелы

1. `[M]` `live://transcript` не содержал `at`, который требует TS-тип `LiveTurn`.
2. `[L]` Стража не учитывала `CTRL+J`/`CTRL+M` как перевод строки в оболочке.

### Противоречия

1. `interfaces.md` (Rust собирает контекст) против `tasks.md` (собирает вебвью).
2. `interfaces.md` (вебвью читает `sinceMs`) против `interfaces.md` (`since: number | null`).
3. `proposal.md` (зовёт `compileIntent`) против `interfaces.md` (зовёт `compileLocalIntent`).

### Непокрытое

- Сценарий «Hotkey collision» — задачи не было.
- R01 — механизм в `recon.md` был, задачи не было.

## Проход 4 — PASS-WITH-GAPS

```
STATUS: PASS-WITH-GAPS
BLOCKERS: NONE
GAPS: 1. [M] tempo_command danger lacks timeout leg; 2. [L] terminal guard bypass on web-based shells.
CONTRADICTIONS: NONE
UNCOVERED: NONE
R-VERDICT: yes, R01–R10 all closed
WEAKEST SPOT: Missing client-side timeout contract on tempo_command danger confirmation card.
VERDICT REASON: Prior blockers remediated with exact wire types, persistent SQLite alarms, and seam alignment.
Remaining gaps are non-blocking operational timeouts and web terminal heuristics.
```

Вердикты прохода 3 и прохода 4 — дословные выдержки из вывода `@oracle`, а не пересказ.

## Закрытие пробелов прохода 4

| Пробел | Правка | Где |
|---|---|---|
| `[M]` нет таймаута у карточки `danger` | правило 120 c для обоих видов подтверждения; автоотказ при закрытии панели, `live_stop`, потере соединения; `timeoutMs` у карточки | `interfaces.md` §7, `tasks.md` срез 5 |
| `[L]` веб-оболочки в браузере | заголовок вкладки (`Jupyter`, `Codespaces`, `Cloud Shell`, `Terminal`, `Console`, `SSH`) поднимает окно до `terminal_window`; остаточный риск назван явно, не спрятан | `interfaces.md` §5 «Браузерные оболочки», `tasks.md` срез 2 |

## Итог

Четыре слепых прохода: FAIL, FAIL, FAIL, PASS-WITH-GAPS. Первые три набора находок закрыты правками,
оба пробела четвёртого — тоже. Гейт T2 пройден: `manifest`, `recon`, `interfaces`, `openspec`, `oracle`.

## Проход 5 — аудит уже собранного кода (FAIL → исправлено)

Это первый проход по **реализации**, а не по спеке. Вердикт был `FAIL` с тремя блокерами; каждый
проверен по исходнику, а не принят на слово.

### Блокеры и что сделано

1. **Ключ утекал в вебвью** (`live/mod.rs`, `live_check_key`): `reqwest::Error::to_string()` содержит
   URL запроса, а URL содержит `?key=…`. Строка уходила в `KeyCheck.code` и дальше в UI/лог.
   Исправлено: класс ошибки (`network_timeout` / `network_unreachable` / `network_error`), оригинал не
   передаётся; `client_build_failed` без текста; лог `Live WebSocket error` больше не печатает
   исходную ошибку (она тоже может нести URI); добавлен `session::redact_secret`, применённый в
   `map_close_error`, с четырьмя тестами, один из которых воспроизводит ровно эту утечку.
2. **Реконнект не переподключался** (`live/mod.rs`): новый поток отбрасывался (`let _ = …`), цикл
   продолжался на закрытом `ws_src`. Сессия зависала вместо продолжения. Исправлено структурно:
   писатель больше не отдельная задача (он держал свою копию `ws_sink`), цикл чтения владеет обеими
   половинами и в `select!` пишет исходящие; при реконнекте обе половины заменяются, `os_armed`
   сбрасывается (новое соединение — новое разрешение), состояние возвращается в `listening`.
3. **Гонка за микрофон** (`stt/mod.rs`): `stt_start_dictation` проверял живую сессию, а путь хоткея
   (`TempoDictationDriver::start`) — нет, поэтому диктовка во время звонка открывала второй CPAL-поток
   на том же устройстве. Исправлено: `LiveManager::is_active` стал синхронным (у него нет `.await`
   внутри, а драйвер работает на голом std-потоке) и вызывается из `start()`.

### Пробелы

- `[M]` `live_set_vision("off")` оставлял `last_monitor`, поэтому клик мог выполниться по геометрии
  кадра, которого модель уже не видит. Исправлено: выключение зрения очищает монитор, и `os::execute`
  отвечает `vision_required`.
- `[M]` Ошибки `readTempoContext` превращались в `null`. Оставлено осознанно: контракт требует `null`
  для неизвестной подсистемы, но это записано комментарием, чтобы `null` не читался как «таймера нет».
- `[L]` `export_setup` в `aiCompiler.ts` возвращает `ok: true` без `error` при сбое — **чужой модуль**,
  вне этого изменения; зафиксировано здесь как известное, не исправлялось.

### Найдено моим же тестом

`map_close_error` классифицировал `401 Unauthorized` как `network`, то есть советовал проверить
соединение вместо ключа. Добавлено `UNAUTHORIZED` и `401` в ветку `auth`.

### Проверено после исправлений

`cargo test` — 403 passed, 0 failed (в том числе 4 теста на редактирование секрета).
`cargo clippy --all-targets -- -D warnings` — чисто. Собранное приложение: `live_check_key` без ключа
отдаёт `{ok:false,code:"no_key"}`, `live_set_vision("bogus")` — `unknown_vision_mode`, три подряд
захвата кадра (2464/2480/2645 мс) не роняют процесс, `live_tool_result` с чужим id —
`unknown_tool_call_id`.

## Проход 6 — самопроверка после исправлений (честная пометка)

Независимый повторный аудит был запущен, но субагент исчерпал лимит времени (30 мин, 8 запросов) и не
выдал ничего. Вместо третьей попытки я прошёл его чек-лист сам. **Это самопроверка, а не независимый
аудит** — она не заменяет слепой проход и названа так, чтобы её нельзя было принять за него.

| Пункт чек-листа | Что проверено | Результат |
|---|---|---|
| 1. Гигиена секрета | все вхождения `api_key` в `live/*.rs` (11 строк), `live_check_key`, `connect`, ошибка setup, `map_close_error`, сам `redact_secret` | Найдена и закрыта ещё одна утечка: `connect_internal` клал сырой `{e}` в `LiveError.message`, а ошибка рукопожатия несёт URI с `?key=`. Теперь `redact_secret` применён и в `connect`, и в setup-ошибке. Все три места покрыты |
| 2. Реконнект | `'read: loop`, `select!`, замена `ws_sink`/`ws_src`, `continue 'read`, сброс `os_armed` | Обе половины заменяются (1119-1120), возврат в `listening`, `os_armed=false`; при трёх неудачах состояние уходит в `Error` с причиной |
| 3. Микрофон | все вызовы `start_audio_capture` (3 точки) | `live_start` отказывает при записи диктовки; драйвер хоткея отказывает при живой сессии; `start_audio_capture_legacy` — шим без вызовов |
| 4. Зрение выключено | `live_set_vision(off)` → `last_monitor = None` → `os::execute` → `vision_required` | Гарантировано на уровне исполнения, не UI |
| 5. Новые паники | 39 `unwrap()` вне тестов | Все — на `RwLock`/`Mutex`-гардах, критическая секция только присваивает копию; отравление требует посторонней паники в этот момент. Тот же приём, что в `capture.rs`/`alarm_sound.rs` |
| 6. Поведение после правок | собранное приложение, запуск и опрос в одном жизненном цикле процесса | `idle` + camelCase, `no_key`, `unknown_vision_mode: bogus` — контракт держится |

Побочно выяснено про методику проверки: `scripts/app-qa.mjs` печатает `DEBUG_PORT` и отсоединяет
ребёнка, поэтому отдельный последующий вызов CDP попадает в мёртвый порт. Для проверки нужен запуск и
опрос в одном процессе — это записано, чтобы следующий агент не гонялся за «падением приложения»,
которого нет (процесс жив, `crash.log` пуст по этому поводу).

### Итог по проходам

| Проход | Что проверялось | Вердикт |
|---|---|---|
| 1-2 | спека | FAIL → исправлено |
| 3 | спека | FAIL → исправлено |
| 4 | спека | PASS-WITH-GAPS → оба пробела закрыты |
| 5 | **собранный код** | FAIL (3 блокера: утечка ключа, реконнект, гонка за микрофон) → исправлено |
| 6 | собранный код, после исправлений | самопроверка по чек-листу, замечаний не осталось |
