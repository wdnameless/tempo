# Recon — Gemini Live voice control

Всё ниже проверено по файлам этого дерева или запросом к живому endpoint. Где вывод сделан
рассуждением, стоит `[INFERENCE]`.

## 1. Что уже есть в Tempo (швы, которые переиспользуем)

| Шов | Файл | Факт |
|-----|------|------|
| Микрофон 16 кГц моно f32, денойз, VAD | `src-tauri/src/stt/capture.rs:644` `start_audio_capture` | `CaptureOptions` → `AudioCaptureHandle`; `process_input_chunk` уже ресемплит в 16 кГц и отдаёт чанки в sink |
| Fan-out аудио-чанков | `capture.rs:397` `ChunkSinks.router` | ровно один sink — `stt::streaming::StreamRouter`; второго потребителя нет |
| Воспроизведение PCM | `src-tauri/src/alarm_sound.rs:567` | `rodio::OutputStream` + `Sink`, `SamplesBuffer` уже используются |
| Ключ в ОС-хранилище | `src-tauri/src/credentials.rs:50-60` | `set` / `get` / `has` поверх keyring — ровно один аккаунт `ai-api-key`; приватные `set_for`/`get_for` уже принимают имя, так что второй аккаунт `google-live-key` добавляется двумя шимами |
| HTTP из Rust | `src-tauri/src/ai.rs` | уже обходит CSP вебвью и не кладёт ключ в `alarmer.json`; там же обоснование |
| Снимок экрана | `src-tauri/src/screenshot/capture.rs:300,339` | `capture_source`, `capture_by_id`, `image_to_png_bytes` на `xcap` |
| Ввод текста | `src-tauri/src/stt/dictation.rs:510,758` | `SendInput` с сохранением/восстановлением буфера; только текст и три чата Ctrl+C/Ctrl+V/Ctrl+Shift+Insert |
| Глобальные хоткеи | `src-tauri/src/lib.rs:1156` `register_shortcuts` | `tauri-plugin-global-shortcut`, конфликт ловится `shortcuts::validate` |
| Каталог действий | `src/services/aiCompiler.ts` | `AIActionPlan` — ~100 действий, `executeAction` — единственная точка исполнения, `DANGER_ACTIONS` — 13 записей |
| Настройки | `src/services/settings.ts:35,65` | `getPref` / `setPref` / `subscribePrefs` |
| Проверка в приложении | `scripts/app-qa.mjs`, `scripts/cdp.mjs` | порт выдаёт ОС, `TEMPO_EXE` переопределяет бинарь |

## 2. Чего нет

- `tokio-tungstenite` в графе нет: `tungstenite 0.29` присутствует только как транзитивная
  зависимость `msedge-tts` (`src-tauri/Cargo.lock:3455,6972`). Для WSS из Rust нужна новая
  зависимость с `rustls`.
- CSP `connect-src` (`src-tauri/tauri.conf.json:30`) не содержит `generativelanguage.googleapis.com`.
  Вебвью физически не может открыть сессию сам — транспорт обязан жить в Rust (тот же довод, что
  записан в шапке `ai.rs`).
- Управления мышью/клавиатурой вне текста нет: `grep` по `mouse_event|SetCursorPos|keybd_event`
  даёт пусто; есть только `SendInput` для текстовых чатов.
- Чтения UI-дерева (UIA/`oleacc`) нет — `GetForegroundWindow` используется только для проверки
  elevation.
- Второго аудио-sink'а нет: `ChunkSinks.router` — единственная точка раздачи.

## 3. Live API — проверено запросом

```
GET  /v1beta/models?key=INVALID → 400 API_KEY_INVALID (host, путь, контракт ошибки живые)
WSS  ...BidiGenerateContent?key=INVALID → соединение ОТКРЫВАЕТСЯ, затем close 1007 "API key not valid"
```

Второй факт важен: **плохой ключ не отвергается на рукопожатии и не приходит JSON-кадром**. Причина
приходит как WebSocket close с кодом 1007 и текстом в reason — `close 1007 API key not valid. Please
pass a valid API key.` Значит `connect` обязан смотреть на `Close`-кадр и его reason, а не только
парсить JSON-сообщения.

Третий факт: **та же 1007 используется для кривого proto**. Проверено: `setup` с
`responseModalities` на верхнем уровне даёт `close 1007 Invalid JSON payload received. Unknown name
"responseModalities" at 'setup'`, а `setup` с `generationConfig.responseModalities` +
`inputAudioTranscription` + `outputAudioTranscription` + `sessionResumption` + `contextWindowCompression`
проходит валидацию и падает уже на авторизации. То есть различать `auth` и `protocol` нужно по тексту
reason, а не по коду: 1007 означает и то, и другое. Пример из quickstart-документации Google в части
`responseModalities` неполон; реализация обязана опираться на `https://ai.google.dev/api/live`.

Ограничения сессии (`https://ai.google.dev/gemini-api/docs/live-api/session-management`):
аудио-сессия 15 минут без сжатия, соединение ~10 минут, `GoAway` с `timeLeft` перед обрывом,
`sessionResumption` продлевает сессию через несколько соединений, `contextWindowCompression`
снимает лимит 15 минут.
Аудио: вход 16 кГц 16-бит PCM LE, выход 24 кГц 16-бит PCM LE; видео — отдельные кадры JPEG ≤1 к/с.
Инструменты: `toolCall.functionCalls[]` → клиент отвечает `toolResponse.functionResponses[]` по `id`;
на 3.1 вызовы только синхронные.

## 4. LiveKit — что это на самом деле

| Репозиторий | Что даёт | Нужно Tempo? |
| --- | --- | --- |
| `livekit/livekit` | Go WebRTC SFU: комнаты, треки, диспетчеризация агентов, SIP, data tracks. Apache-2.0, один бинарь | Нет. Комната нужна, когда участников больше одного; у нас один пользователь и одно устройство |
| `livekit/agents` | Python/Node фреймворк: `AgentSession`, VAD, turn detection, шумоподавление, MCP, тесты, деплой | Частично: ценность в turn-detection и barge-in, но они уже бесплатны в Live API (`automaticActivityDetection`, `interrupted`) |
| Agents UI | Shadcn-компоненты (media controls, визуализаторы, транскрипт) под React | Только идеи: у Tempo своя дизайн-система и CSP; shadcn-регистр тянет Tailwind-слой, которого в проекте нет |

Ключевой архитектурный факт: в LiveKit агент — **серверный участник**. Инструменты, которым нужен
локальный ПК (окна, мышь, файлы), всё равно исполняются на клиенте и требуют RPC-моста. То есть
LiveKit добавляет процесс, сетевой хоп и протокол, не убирая ни одной локальной обязанности.
`[INFERENCE]` Задержка «микрофон → ответ» вырастет на кадрирование WebRTC и хоп до SFU; для
локального сценария это чистый минус.

Единственный сценарий, где LiveKit выигрывает: телефон/второй ПК как пульт к этому ПК. В программу
не входит (Interview #1 — выбран Rust-native путь).

## 5. Решение

Голосовой слой — Rust-модуль `src-tauri/src/live/`:

- WSS к `BidiGenerateContent`, ключ из `credentials::get_live()` (аккаунт `google-live-key`; сегодня
  в модуле один аккаунт `ai-api-key` для копилота, приватные `set_for`/`get_for` уже параметризованы),
  `setup` на `generationConfig.responseModalities`,
  `inputAudioTranscription` + `outputAudioTranscription` включены (транскрипт для UI и для действий).
- Микрофон — существующий `start_audio_capture` с новым sink'ом (второй потребитель чанков), без
  второй реализации захвата.
- Воспроизведение 24 кГц — `rodio` в Rust, не через вебвью.
- **Один инструмент** `tempo_command(command_text)`: модель формулирует команду словами, Rust отдаёт
  её в вебвью, вебвью прогоняет существующий `AICompilerService.compileIntent` → подтверждение →
  `executeAction` → ответ возвращается в сессию. Каталог из ~100 действий не дублируется в
  `functionDeclarations`.
- Действия ОС — отдельные инструменты `os_*` (окна, запуск, ввод, громкость), потому что их в
  `AIActionPlan` нет.
- Кадр экрана — `xcap` → JPEG → `realtimeInput.video`, только по требованию модели или по хоткею.

## 6. Приёмка (как проверяется)

1. `bun run check` и `bun run test:rust` — зелёные.
2. `node scripts/app-qa.mjs` → CDP: сессия стартует по хоткею, в UI появляется транскрипт.
3. Живой ход «поставь будильник на 7:00» → строка в SQLite, ответ озвучен.
4. Живой ход «удали все будильники» → карточка подтверждения, без подтверждения ничего не удалено.
5. «Что на экране?» → кадр ушёл, ответ называет содержимое.
6. Обрыв WSS (kill соединения) → реконнект с `sessionResumption`, транскрипт продолжается.
7. Неверный ключ → сообщение с причиной (`API_KEY_INVALID`), не «успешно».

## 7. Сдвиг базы во время сборки (2026-10-25, 02:44)

Пока набор писался, рабочее дерево изменилось не мной — это правки пользователя, и они приняты как
новая база:

| Что изменилось | Последствие для плана |
|---|---|
| `msedge-tts` удалён из `Cargo.toml`, вместе с ним ушёл `tungstenite` (`grep -c` по `Cargo.lock` → 0) | `tokio-tungstenite` 0.29 — теперь **чистое добавление**, а не совмещение с уже стоящей версией. Утверждение «второй копии не будет» всё ещё верно, но по другой причине: первой копии больше нет |
| В `capture.rs` появился `begin_session()`, сбрасывающий `stop_signal` | Это ровно тот сброс, который нужен голосовой сессии перед стартом захвата; наш `AudioWatcher` встаёт рядом и не конфликтует |
| `SpeechConfigPatch` переведён на tri-state `Option<Option<T>>` | Голосовые настройки (`LiveSettings`) — отдельный тип, чужой патч не трогаем |
| Появился `src/services/geminiLive.ts` (webview-клиент WSS, нигде не импортируется) | **Не используется.** CSP `connect-src` не содержит `generativelanguage.googleapis.com`, поэтому этот файл физически не может открыть сессию в собранном приложении; плюс он шлёт `mediaChunks` (deprecated) и `generationConfig` не на своём уровне. Заменяется на `liveVoice.ts` поверх Rust-транспорта |
| `bun run check` красный: 1 ошибка в этом же `geminiLive.ts` (`no-useless-assignment`) | Базовая линия «до» = 1 ошибка в мёртвом файле; удаление файла — решение пользователя, не агента |

Проверено на момент сдвига: `Cargo.lock` содержит 36 упоминаний `rustls` (граф TLS есть),
`image` всё ещё только с `png`, `windows-sys` без `Win32_UI_Shell`/`Win32_System_Shutdown` — то есть
три правки зависимостей из плана остаются в силе.

## 8. Что проверено исполнением (не чтением)

Собранное приложение (`node scripts/app-qa.mjs`, CDP на выданном порту), вызовы через живой IPC:

| Проверка | Результат |
|---|---|
| `live_status` | `{"state":"idle","model":"gemini-3.1-flash-live-preview","vision":"off","osArmed":false,"awaitingArm":false,"sinceMs":null,"error":null}` — ровно camelCase из контракта |
| `live_check_key` без ключа | `{"ok":false,"code":"no_key"}` |
| `live_start` без ключа | отказ `no_key`, состояние `error` с причиной, `live_stop` возвращает `idle` |
| `live_tool_result` с неизвестным id | `unknown_tool_call_id`, а не тихий успех |
| `live_set_vision("bogus")` | **до фикса** молча коэрсился в `off` и возвращал успех; **после** — `unknown_vision_mode: bogus`. Причина одна на две точки: парсеров было два (`live_set_vision` и инструмент `os_look_at_screen`), теперь один `VisionMode::parse` |
| Захват кадра | первый `once` — 3008 мс (захват + JPEG), повторный в пределах секунды — 3 мс из кэша; троттлинг подтверждён на живом приложении |
| Панель в UI | открывается кнопкой в чате, показывает `Idle`, модель, чип `Once`, `PC: off`, красную кнопку стопа (скриншот `.tmp/live-panel.png`) |

Найдено и исправлено на этом этапе, помимо парсера зрения:

- `readTempoContext` читал таймер как `remainingSec`/`label`, а `TimerSnapshot` отдаёт `remaining_secs`
  и не имеет `label` вовсе — каждое чтение давало `undefined`;
- хост инструментов собирал `AISettings` руками с дефолтами `api.openai.com`/`gpt-4o-mini` вместо
  `DEFAULT_AI_SETTINGS`, то есть увёл бы пользователя OpenRouter к чужому провайдеру;
- карточки подтверждения держали колбэк из первого рендера в таймере на 120 с (stale closure);
- одна строка панели и пустое состояние печатали русский/английский текст мимо `i18n.ts`;
- `unwrap()` на разборе имени клавиши, достижимый только теоретически, заменён на `filter`.

Не проверено и требует ключа пользователя: реальный диалог, создание будильника голосом, ответ по
содержимому экрана, реконнект после обрыва, поведение при 429.

## 9. Почему голос не работал вообще (найдено на живом ключе)

Симптом: `live_start` возвращал `connecting`, через 10 секунд — `error: network, "Timed out waiting
for setupComplete (10s)"`. Ключ при этом валиден: `live_check_key` отдавал `{ok:true,code:"200"}`, а
прямой REST-запрос тем же ключом возвращал список моделей.

Причина — **формат кадра, а не сеть и не ключ**. Проверено прямым зондом сокета:

```
KIND: binary
RAW: {
```

Gemini Live шлёт кадры **бинарными** WS-сообщениями, внутри которых обычный JSON. Оба наших
читателя (`session.rs`, ожидание `setupComplete`; `mod.rs`, основной цикл) обрабатывали только
`Message::Text`. `setupComplete` не распознавался никогда: сокет молчал, ошибки не приходило, и
клиент сообщал таймаут — который выглядел как проблема сети и уводил разбор не туда.

Исправлено в двух местах: оба варианта (`Text` и `Binary`) нормализуются в строку до разбора.
После правки сессия доходит до `listening` и держится: проверено 8+ секунд подряд, `live_mic_level`
возвращает живой ненулевой уровень.

Побочно закрыто: отклонение `setup` сервером (`{"error":{...}}`) раньше выглядело точно как тишина
и тоже превращалось в таймаут. Теперь оно разбирается и отдаётся как `auth`/`quota`/`protocol`.

Инструмент проверки: ключ, вынутый из Credential Manager, читается как **UTF-16**; попытка
декодировать его как UTF-8 даёт строку с `\0` между символами и ложный вывод «ключ невалиден».
Все временные файлы с ключом удалены сразу после проверки.

Осталось непреодолённым и не является дефектом: если диктовка держит микрофон, `live_start`
возвращает `busy` — это стража взаимоисключения, и она срабатывает правильно.
