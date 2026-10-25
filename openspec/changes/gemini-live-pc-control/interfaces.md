# Interfaces — Gemini Live voice control

Границы и сигнатуры. Один файл — один писатель. Менять чужую зону только через её владельца.

Правило слоя: **вебвью не открывает WSS к Google** (CSP `connect-src`, `tauri.conf.json:30`).
Транспорт, микрофон, воспроизведение и снимки экрана живут в Rust. Вебвью владеет каталогом
действий и подтверждениями — там, где уже стоит `AICompilerService`.

## 1. Rust: `src-tauri/src/live/` — владелец: срез Voice (Wave 2)

```rust
// mod.rs — состояние и Tauri-команды
pub struct LiveManager {
    app: AppHandle,
    inner: Arc<tokio::sync::Mutex<Option<LiveSession>>>,
    capture: Arc<crate::stt::capture::AudioCaptureState>,
    settings: Arc<std::sync::RwLock<LiveSettings>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveState { Idle, Connecting, Listening, Thinking, Speaking, Reconnecting, Error }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveStatus {
    pub state: LiveState,          // idle | connecting | listening | thinking | speaking | reconnecting | error
    pub model: String,
    pub vision: VisionMode,        // off | once | continuous
    pub os_armed: bool,
    /// true, пока модель ждёт ввода, а пользователь ещё не вооружил сессию.
    pub awaiting_arm: bool,
    pub since_ms: Option<u64>,
    pub error: Option<LiveError>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveErrorCode { NoKey, NoMic, Auth, Quota, Network, Protocol, Busy, Unknown }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveError {
    pub code: LiveErrorCode,
    pub message: String, // текст для человека, без ключа и без тела ответа Google
}

#[derive(Debug, Clone, Serialize)]
pub struct KeyCheck { pub ok: bool, pub code: Option<String> }

/// Открытая сессия: один сокет, один плеер, один хвост реконнекта.
pub struct LiveSession {
    pub ws: crate::live::session::WsStream,
    pub playback: crate::live::audio::Playback,
    pub resumption_handle: Option<String>,
    pub started_at: std::time::Instant,
}

/// Действие класса `confirm`, ожидающее решения пользователя.
pub struct PendingOsAction {
    pub action: crate::live::os::OsAction,
    pub tool_call_id: String,
    pub created_at: std::time::Instant,
}

#[tauri::command] pub async fn live_start(app: AppHandle, manager: State<'_, LiveManager>) -> Result<LiveStatus, String>;
#[tauri::command] pub async fn live_stop(manager: State<'_, LiveManager>) -> Result<LiveStatus, String>;
#[tauri::command] pub fn live_status(manager: State<'_, LiveManager>) -> LiveStatus;
#[tauri::command] pub async fn live_send_text(text: String, manager: State<'_, LiveManager>) -> Result<(), String>;
#[tauri::command] pub async fn live_set_vision(mode: String, manager: State<'_, LiveManager>) -> Result<LiveStatus, String>;
#[tauri::command] pub async fn live_arm_os(armed: bool, manager: State<'_, LiveManager>) -> Result<LiveStatus, String>;
#[tauri::command] pub async fn live_tool_result(id: String, result: serde_json::Value, manager: State<'_, LiveManager>) -> Result<(), String>;
/// Решение пользователя по `live://confirm` (shell, закрытие окна, корзина). Не пришло за 120 c — отказ.
#[tauri::command] pub async fn live_confirm(id: String, approved: bool, manager: State<'_, LiveManager>) -> Result<(), String>;
// Настройки сессии (модель, голос, язык) — до старта.
#[tauri::command] pub fn live_settings_get(manager: State<'_, LiveManager>) -> LiveSettings;
#[tauri::command] pub fn live_settings_set(patch: serde_json::Value, manager: State<'_, LiveManager>) -> Result<LiveSettings, String>;
/// Пишет ключ Google в OS-хранилище (аккаунт `google-live-key`); пустая строка очищает.
#[tauri::command] pub async fn live_set_key(key: String) -> Result<(), String>;
/// Проверяет сохранённый ключ запросом `GET /v1beta/models`: `{ ok, code }`, без тела ответа Google.
#[tauri::command] pub async fn live_check_key() -> Result<KeyCheck, String>;
```

`#[serde(rename_all = "camelCase")]` на `LiveStatus` и `LiveError` обязателен: вебвью читает `osArmed`,
`awaitingArm`, `sinceMs`. Без него приходят `os_armed`/`awaiting_arm`/`since_ms`, поля молча
превращаются в `undefined`, и кнопка вооружения не появляется никогда. То же правило для `LiveSettings`
и `KeyCheck` в §7.

События (Rust → вебвью), все с `AppHandle::emit`:

| Событие | Payload | Когда |
| --- | --- | --- |
| `live://state` | `LiveStatus` | любое изменение состояния, включая ошибку |
| `live://transcript` | `{ id: String, role: "user" \| "model", text: String, final: bool, at: u64 }` | `interimInputTranscription`, `inputTranscription`, `outputTranscription`; `at` — мс эпохи, чтобы UI сортировал реплики без своих часов |
| `live://tool` | `{ id: String, name: String, args: serde_json::Value }` | `toolCall.functionCalls[]` для `tempo_command`/`tempo_context` и для `os_*` класса `safe` (UI-реакция) |
| `live://tool-done` | `{ id: String, ok: bool }` | результат ушёл в сессию (для UI-индикатора) |
| `live://confirm` | `{ id: String, kind: "shell" \| "window-close" \| "recycle-file", command: String }` | Rust ждёт решения по действию класса `confirm` (в том числе `os_*`, которые исполняет Rust) |

Обратная сторона `live://confirm` — команда `live_confirm(id, approved)`. Rust держит ожидающие
`os_shell`, `os_window_action{close}` и `os_recycle_file` в `HashMap<String, PendingOsAction>` под тем
же `id`, что пришёл в `toolCall`, и не отвечает модели, пока решение не пришло. Таймаут 120 c →
автоотказ с `{"ok":false,"error":"declined"}`. Это единственный способ провести подтверждение для
действий, которые исполняет Rust, а не вебвью.

Ключ: `crate::credentials::get_live()` (аккаунт `google-live-key`; существующие `set/get/has`
обслуживают копилот и не меняются); при отсутствии — `LiveError { code: "no_key" }`, сессия не
открывается. Ключ никогда не пишется в prefs, в события и в лог.

## 2. Rust: WSS-клиент — владелец: срез Voice

```rust
// session.rs
pub struct SessionConfig {
    pub model: String,                 // "gemini-3.1-flash-live-preview" | "gemini-3.8-live"
    pub voice: String,                 // Puck | Charon | Kore | Fenrir | Aoede
    pub system_instruction: String,
    pub language_hint: String,         // BCP-47: "ru-RU" | "en-US"
}

/// Тот же сокет, что отдаёт `tokio_tungstenite::connect_async`, плюс разбор кадров Live API.
pub type WsStream = tokio_tungstenite::WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
>;

/// Признак, что `setup` принят сервером: пришёл `setupComplete`.
#[derive(Debug, Clone)]
pub struct SetupAck { pub model: String }

pub async fn connect(api_key: &str, cfg: &SessionConfig, tools: Vec<serde_json::Value>)
    -> Result<(WsStream, SetupAck), LiveError>;

// Реконнект: handle из SessionResumptionUpdate, до 3 попыток, пауза 0.5/1/2 c.
pub async fn reconnect(api_key: &str, handle: &str, cfg: &SessionConfig)
    -> Result<(WsStream, SetupAck), LiveError>;
```

Проверено запросом (recon §3): неверный ключ **не** отвергается на рукопожатии и **не** приходит
JSON-кадром — сервер открывает сокет, затем закрывает его `1007` с текстом причины в reason
(`API key not valid. Please pass a valid API key.`). Тот же код 1007 приходит и на кривой proto
(`Unknown name "responseModalities" at 'setup'`), поэтому `connect` обязан:
1) дождаться `setupComplete` с таймаутом 10 c;
2) на `Close` разбирать `code` **и** `reason`, различая `auth` (`API key not valid|expired`,
   `PERMISSION_DENIED`) от `protocol` (`Invalid JSON payload`, `Unknown name`) — по коду это
   неразличимо;
3) 429/`RESOURCE_EXHAUSTED` в reason → `quota`; всё остальное → `network` с исходным текстом.

Зависимость (проверено по `cargo`-кэшу `tokio-tungstenite-0.29.0/Cargo.toml`):
`tokio-tungstenite = { version = "0.29", default-features = false, features = ["connect", "rustls-tls-webpki-roots"] }`.
`connect` уже тянет `handshake`, а `rustls-tls-webpki-roots → __rustls-tls` — тоже `handshake`,
поэтому третий флаг не нужен. Крейт зависит от `tungstenite ^0.29.0` с `default-features = false`,
то есть второй копии не появится: в `Cargo.lock` уже `tungstenite 0.29.0` через `msedge-tts`.
`rustls` 0.23 в графе уже есть, дубля не будет.

## 3. Rust: аудио — владелец: срез Voice

```rust
// audio.rs
/// Второй потребитель чанков микрофона. Зеркалит существующий StreamRouter:
/// тот же способ подключения (сеттер на AudioCaptureState), тот же момент вызова
/// (после ресемпла в 16 кГц), но без единственности — вектор.
pub trait AudioWatcher: Send + Sync {
    fn on_chunk(&self, pcm16k_mono: &[f32]);
}
pub struct LiveWatcher { /* mpsc Sender<Vec<i16>> */ }
impl AudioWatcher for LiveWatcher { /* f32 → i16 → base64 → realtimeInput.audio */ }

/// Воспроизведение 24 кГц PCM16 из serverContent.modelTurn.parts[].inlineData.
pub struct Playback { /* rodio OutputStream + Sink */ }
impl Playback {
    pub fn new() -> Result<Self, LiveError>;
    pub fn push(&self, pcm24k: &[u8]);   // SamplesBuffer, append
    pub fn flush(&self);                  // barge-in: sink.stop() + новый Sink
    pub fn is_active(&self) -> bool;
}
```

Правка в чужой зоне (`capture.rs`, владелец подтверждает два места, оба по образцу `stream_router`):
`AudioCaptureState` получает `audio_watchers: RwLock<Vec<Arc<dyn AudioWatcher>>>` с сеттером
`set_audio_watchers`, а `ChunkSinks` — поле `watchers`, которое `start_audio_capture` заполняет из
state; `process_input_chunk` вызывает `on_chunk` после ресемпла. Существующий `StreamRouter` не
меняется: диктовка продолжает работать без правок своего пути.

Взаимоисключение с диктовкой — два однострочных стража, по одному с каждой стороны:
`live_start` читает `app.state::<stt::SttState>().capture_state.is_recording()` и отказывает `busy`;
`stt_start_dictation` (`stt/mod.rs:1270`) читает `app.try_state::<live::LiveManager>()` и отказывает
тем же кодом. Ни один из них не блокирует второй навсегда: оба проверяют живое состояние.

Проверено по исходникам `rodio 0.19.0`: `Sink::append` → `OutputStreamHandle::play_raw` →
`DynamicMixer::add` оборачивает источник в `UniformSourceIterator::new(source, channels, sample_rate)`
(`src/dynamic_mixer.rs:55-65`) — то есть 24 кГц моно приводится к частоте устройства самим микшером,
ручного ресемплинга писать не нужно. `SamplesBuffer<i16>` принимается: `append` требует
`f32: FromSample<S::Item>`. Цена — линейная интерполяция микшера на апсемплинге 24k→48k; для речи
это слышимо незначительно, и это осознанный выбор:
`ponytail: линейный ресемплер rodio | потолок: артефакты на 24k→48k | апгрейд: rubato, если пользователь слышит шипение`.
`Playback::flush` при `interrupted` не пересоздаёт `OutputStream` (это дорого): `Sink::stop()` +
новый `Sink` на том же handle — ровно то, что делает `alarm_sound.rs:517`.

## 4. Rust: зрение экрана — владелец: срез Vision

```rust
// vision.rs
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VisionMode { Off, Once, Continuous }

/// Кадр с монитора, где сейчас курсор (или `monitor_id`), ужатый до 1280 px по ширине, JPEG q=70.
pub struct Frame { pub jpeg: Vec<u8>, pub monitor: MonitorRect, pub width: u32, pub height: u32 }

/// Геометрия ровно в тех единицах, в которых xcap 0.9.8 отдаёт пиксели:
/// `xcap::Monitor::{x,y,width,height}` — физические пиксели из `GetMonitorInfo`
/// (`dmPelsWidth/dmPelsHeight`, `src/windows/impl_monitor.rs:222-244`), а
/// `capture_image` идёт через WGC и отдаёт картинку того же размера
/// (`src/windows/capture.rs:49-56`). `scale` остаётся для мониторов с
/// масштабированием и для отладки.
#[derive(Serialize)] pub struct MonitorRect { pub x: i32, pub y: i32, pub w: u32, pub h: u32, pub scale: f32 }

pub fn capture_frame(monitor_id: Option<u32>) -> Result<Frame, LiveError>;
/// Не чаще 1 кадра в секунду; повторный вызов в пределах секунды возвращает предыдущий кадр.
pub fn capture_frame_throttled(monitor_id: Option<u32>) -> Result<Frame, LiveError>;
```

Тот же приём для `LiveState`: `#[serde(rename_all = "lowercase")]`, иначе в вебвью придёт `Listening`
вместо `listening` и сравнение со строкой молча не сработает.

Монитор выбирается `xcap::Monitor::from_point(cursor_x, cursor_y)` (есть в 0.9.8,
`src/monitor.rs:33`) — это и есть «тот экран, где курсор», без ручного перебора.

Координаты от модели — **дробные 0..1** относительно присланного кадра. Обратное преобразование
в пиксели делает `os.rs` по `MonitorRect`, а не модель: модель не знает DPI и масштабирования.

Абсолютный клик — через `SendInput` с `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`, где
0..65535 покрывает весь виртуальный рабочий стол; поэтому пиксель монитора переводится сначала в
виртуальные координаты (`rect.x + fx * rect.w`, `rect.y + fy * rect.h`), затем нормируется по
границам `GetSystemMetrics(SM_XVIRTUALSCREEN|SM_CXVIRTUALSCREEN|…)`. Процесс уже per-monitor DPI
aware (tao вызывает `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)`,
`tao-0.35.3/src/platform_impl/windows/dpi.rs:26`), так что `dmPelsWidth` и координаты курсора
живут в одной физической системе и пересчёт по `scale` не нужен — она только для логов.
Нормировку и её границы покрывает юнит-тест на трёх конфигурациях мониторов (один, два слева,
отрицательные координаты).

## 5. Rust: действия ОС — владелец: срез OS

```rust
// os.rs
pub enum OsAction {
    LaunchApp { name: String },                 // только из allowlist
    FocusWindow { title: String },
    WindowAction { title: String, action: WindowAction },  // Minimize | Maximize | Close
    TypeText { text: String },                  // требует os_armed
    PressKeys { keys: Vec<String> },            // требует os_armed
    Click { x: f64, y: f64, button: Button },   // требует os_armed, доли кадра
    MoveMouse { x: f64, y: f64 },               // требует os_armed
    Scroll { dx: i32, dy: i32 },                // требует os_armed
    Volume { delta: i32 },                      // VK_VOLUME_UP/DOWN
    LockScreen,                                 // LockWorkStation, Win32_System_Shutdown
    RecycleFile { path: String },               // SHFileOperationW + FOF_ALLOWUNDO: корзина, не удаление
    Shell { command: String },                  // требует подтверждения в UI, всегда
    LookAtScreen { mode: VisionMode },
}
pub fn execute(action: OsAction) -> Result<serde_json::Value, LiveError>;
```

`RecycleFile` — единственная операция с файлами в этой программе. Она **перемещает в корзину** через
`SHFileOperationW` с `FOF_ALLOWUNDO` (`windows-sys`, фича `Win32_UI_Shell`, сейчас не включена), то есть
необратимого удаления у модели нет вообще: пользователь всегда может восстановить файл штатным
средством ОС. Путь обязан быть абсолютным и внутри домашнего каталога пользователя; всё остальное →
`{"ok":false,"error":"path_not_allowed"}`. `LockScreen` — `LockWorkStation` (фича
`Win32_System_Shutdown`, тоже добавляется).

| Класс | Действия | Что происходит |
| --- | --- | --- |
| `safe` | `LaunchApp` (allowlist), `FocusWindow`, `Volume`, `LockScreen`, `LookAtScreen` | выполняется сразу |
| `armed` | `TypeText`, `PressKeys`, `Click`, `MoveMouse`, `Scroll` | выполняется сразу, если сессия «вооружена» (`live_arm_os(true)`); иначе Rust возвращает модели `{ "ok":false, "error": "os_not_armed" }` и просит пользователя подтвердить один раз за сессию |
| `confirm` | `Shell`, `WindowAction::Close`, `RecycleFile` | карточка подтверждения в вебвью (`live://confirm`), без неё не выполняется |

`RecycleFile` стоит в `confirm`, а не в `safe`, потому что R07 называет удаление файлов прямо:
подтверждение требуется даже несмотря на то, что файл попадает в корзину и восстановим.

Причины ровно те, что названы в интервью: подтверждение требуется только для разрушительного, но
синтез ввода одним жестом «вооружить на сессию» — иначе голос перестаёт быть голосом (Interview #4).

**Граница armed.** Вооружение разрешает печать, клавиши и мышь, но не отменяет подтверждений: `Shell`
и закрытие окна всё равно идут через `live://confirm`. Формулировка «разрушительное требует
подтверждения» (Interview #4) относится к действию, а не к его носителю: печать текста в чужое окно —
не разрушительное действие, а вот исполнение в нём команды — это `Shell`, и он спрашивает.

**Терминал — отдельный класс.** Печать текста плюс `ENTER` в открытом терминале — это исполнение
команды, а не ввод текста, и оно не должно проходить под видом armed-печати. Поэтому `os_type_text`,
`os_press_keys` и `os_click` классифицируют **активное окно** по трём признакам сразу, потому что
список классов по памяти всегда неполон:

1. класс окна: `ConsoleWindowClass`, `CASCADIA_HOSTING_WINDOW_CLASS`, `mintty`, `PuTTY`, `VirtualConsoleClass`;
2. имя процесса владельца окна (`GetWindowThreadProcessId` → `QueryFullProcessImageNameW`):
   `WindowsTerminal.exe`, `conhost.exe`, `alacritty.exe`, `wezterm-gui.exe`, `cmder.exe`, `ConEmu64.exe`,
   `pwsh.exe`, `powershell.exe`, `cmd.exe`, `wt.exe`, `mintty.exe`, `putty.exe`, `kitty.exe`,
   `wsl.exe`, `Code.exe`/`Cursor.exe` с `TERMINAL` в заголовке;
3. диалог «Выполнить» (`#32770` в `explorer.exe` с заголовком `Run`/`Выполнить`) — это тоже путь к
   оболочке, поэтому он в списке вместе с терминалами.

Классификация — белый список процессов оболочки и терминалов, а не чёрный список: незнакомое окно
считается `other` только если ни один из трёх признаков не сработал. Для активного терминала:
- `os_type_text` разрешён (набрать текст, не отправляя), но `ENTER` в конце не нажимается автоматически;
- `os_press_keys` с `ENTER`, `CTRL+J`, `CTRL+M` (перевод строки в оболочках) или `\n` внутри текста
  переводит вызов в класс `confirm` и требует карточку с точной строкой, которая попадёт в оболочку;
- `os_click` работает как обычно.

**Браузерные оболочки.** Веб-терминал (Jupyter, Codespaces, Google Cloud Shell, веб-консоль роутера,
админка с полем «команда») — это не терминал по классу окна, и узнать его по процессу нельзя: там
`chrome.exe`/`msedge.exe`. Признак берётся из заголовка вкладки (`Jupyter`, `Codespaces`, `Cloud Shell`,
`Terminal`, `Console`, `SSH`) — и такой заголовок переводит окно в `terminal_window` с тем же правилом
`ENTER → confirm`. Это эвристика, поэтому она не единственная защита: она поднимает класс, а не
разрешает. Остаточный риск назван прямо — терминал в браузере с обычным заголовком («Новая вкладка»)
не отличим от страницы; для него остаётся общее правило «armed не отменяет подтверждений у `os_shell`»
и то, что armed — жест пользователя, а не голосовая команда.

Класс окна не угадывается по заголовку приложения: он читается у окна, которое реально получит
`SendInput` (`GetForegroundWindow` **непосредственно перед** инъекцией), иначе фокус успевает уехать и
проверка бесполезна. Если между проверкой и `SendInput` окно сменилось (гонка), инъекция отменяется и
модель получает `{"ok":false,"error":"focus_changed"}` — лучше отказ, чем команда не в то окно.

Дополнительно armed не становится дырой:
1. `os_press_keys` не принимает одиночные `WIN`, `WIN+R`, `CTRL+SHIFT+ESC` и подобные оболочко-запускающие
   чаты — они в списке запрещённых и возвращают `{"ok":false,"error":"chord_not_allowed"}`.
2. Armed сбрасывается в `false` при каждом старте новой сессии, при `live_stop` и при потере соединения:
   разрешение не переживает сессию.
3. Вооружение — жест в UI (кнопка «управление ПК»), а не голосовая фраза: модель не может вооружить себя
   сама, потому что нет такого инструмента.

Allowlist приложений — `apps.json` в **каталоге данных** приложения (`app_data_root()`, portable-safe),
а не внутри бандла: файл создаётся при первом старте из встроенного `include_str!("apps.default.json")`
и дальше правится человеком. Запуск произвольного пути моделью невозможен по конструкции: инструмент
принимает имя из этого файла, не путь. Отсутствующий/битый файл → пустой allowlist и `os_launch_app`
отвечает `{"ok":false,"error":"app_not_allowed","allowed":[...]}`, а не «запускаю что сказали»: модель
получает список и может назвать правильное имя со второго раза.

## 6. Rust: инструменты, которые видит модель — владелец: срез Voice + OS

`functionDeclarations` — точные схемы, которые получает модель (`parameters` в формате OpenAPI subset,
как требует `Tool` из `https://ai.google.dev/api/live`):

| Имя | Исполняется | Назначение |
| --- | --- | --- |
| `tempo_command` | вебвью (`live://tool`) | всё, что уже есть в `AIActionPlan`: будильники, задачи, заметки, таймеры, календарь, навигация, записи, перевод, статистика |
| `tempo_context` | вебвью (`live://tool`) | что сейчас на экране приложения, активный таймер, ближайший будильник |
| `os_list_apps` | Rust | какие приложения разрешены (модель не угадывает имена) |
| `os_launch_app` | Rust | запуск из allowlist |
| `os_list_windows` | Rust | заголовки открытых окон |
| `os_focus_window` | Rust | фокус по подстроке заголовка |
| `os_window_action` | Rust | minimize/maximize/close |
| `os_type_text` · `os_press_keys` · `os_click` · `os_move_mouse` · `os_scroll` | Rust | синтез ввода (armed) |
| `os_volume` | Rust | громкость шагами |
| `os_lock_screen` | Rust | блокировка рабочей станции (`LockWorkStation`) |
| `os_recycle_file` | Rust | в корзину (`SHFileOperationW` + `FOF_ALLOWUNDO`), только внутри домашнего каталога |
| `os_shell` | Rust | команда оболочки, подтверждение обязательно |
| `os_look_at_screen` | Rust | `once` — один кадр, `continuous` — 1 к/с, `off` — стоп |

`tempo_command` намеренно **один** инструмент со свободным текстом внутри: каталог `AIActionPlan`
(~100 действий, `src/services/aiCompiler.ts`) уже имеет свой парсер и промпт. Дублировать его в
`functionDeclarations` значит завести второй контракт, который разъедется с первым.

`tempo_context` собирается **в вебвью**, а не в Rust: все три источника уже живут там — `activeTab`
в `App.tsx`, `timer_get_state` в `services/timer.ts`, `listAlarms`/`computeLocalAlarmPreview` в
`services/alarms.ts`. Один хозяин поля, одна реализация, никакого обмена половинами по событию.

Порядок вызова: Rust получает `toolCall` → если имя `tempo_command` или `tempo_context`, публикует
`live://tool` и **не отвечает модели** до `live_tool_result` (одинаково для обоих, различается только
обработчик в вебвью); `os_*` исполняет сам, кроме класса `confirm`.

```ts
// src/services/liveTools.ts
export interface TempoContext {
  screen: string | null;              // 'dashboard' | 'alarms' | ... , null если UI не смонтирован
  timer: { running: boolean; remainingSec: number; label: string | null } | null;
  nextAlarm: { label: string; at: string } | null;   // 'HH:MM' ближайшего будущего
}

/** Полный контекст: экран + таймер + ближайший будильник, каждый источник со своим null-фолбэком. */
export function readTempoContext(): Promise<TempoContext>;
```

Источники, без выдумывания: экран — `activeTab` из `App.tsx:212`; таймер — `invoke('timer_get_state')`
через существующий `src/services/timer.ts:68`; ближайший будильник — `listAlarms()` и
`computeLocalAlarmPreview` (`services/alarms.ts:306`). Если подсистема ничего не знает, поле `null`, а не
правдоподобная догадка.

Точные схемы (это и есть контракт — `parameters` в OpenAPI-subset, никаких `additionalProperties`):

```json
[
  {"name": "tempo_command",
   "description": "Выполнить действие в приложении Tempo. Внутри — обычная фраза пользователя, как если бы он напечатал её в чат: «поставь будильник на 7:00», «создай задачу купить хлеб», «запусти помодоро на 25 минут», «открой заметки». Список возможностей задаёт приложение, а не ты.",
   "parameters": {"type": "OBJECT",
     "properties": {"command": {"type": "STRING", "description": "Фраза на языке пользователя, без твоих добавлений"}},
     "required": ["command"]}},

  {"name": "tempo_context",
   "description": "Что сейчас в Tempo: открытый экран, активный таймер, ближайший будильник. Вызывай перед вопросом «что сейчас / сколько осталось / что дальше».",
   "parameters": {"type": "OBJECT", "properties": {}}},

  {"name": "os_list_apps",
   "description": "Разрешённые к запуску приложения. Вызывай перед os_launch_app, если не уверен в имени.",
   "parameters": {"type": "OBJECT", "properties": {}}},

  {"name": "os_launch_app",
   "description": "Запустить приложение из разрешённого списка.",
   "parameters": {"type": "OBJECT",
     "properties": {"name": {"type": "STRING", "description": "Имя из os_list_apps"}},
     "required": ["name"]}},

  {"name": "os_list_windows",
   "description": "Заголовки открытых окон, чтобы не угадывать.",
   "parameters": {"type": "OBJECT", "properties": {}}},

  {"name": "os_focus_window",
   "description": "Переключиться на окно по подстроке заголовка.",
   "parameters": {"type": "OBJECT",
     "properties": {"title": {"type": "STRING", "description": "Подстрока заголовка, регистр не важен"}},
     "required": ["title"]}},

  {"name": "os_window_action",
   "description": "Свернуть, развернуть или закрыть окно. close требует подтверждения пользователя.",
   "parameters": {"type": "OBJECT",
     "properties": {"title": {"type": "STRING"},
                    "action": {"type": "STRING", "enum": ["minimize", "maximize", "close"]}},
     "required": ["title", "action"]}},

  {"name": "os_type_text",
   "description": "Напечатать текст в активное окно. Требует, чтобы пользователь разрешил управление ПК в этой сессии.",
   "parameters": {"type": "OBJECT",
     "properties": {"text": {"type": "STRING"}}, "required": ["text"]}},

  {"name": "os_press_keys",
   "description": "Нажать сочетание клавиш в активном окне, например [\"CTRL\",\"S\"] или [\"ENTER\"].",
   "parameters": {"type": "OBJECT",
     "properties": {"keys": {"type": "ARRAY", "items": {"type": "STRING"}}}, "required": ["keys"]}},

  {"name": "os_click",
   "description": "Клик в точке кадра, который ты видел через os_look_at_screen. Координаты — доли кадра 0..1, не пиксели.",
   "parameters": {"type": "OBJECT",
     "properties": {"x": {"type": "NUMBER"}, "y": {"type": "NUMBER"},
                    "button": {"type": "STRING", "enum": ["left", "right", "middle"]}},
     "required": ["x", "y"]}},

  {"name": "os_move_mouse",
   "description": "Перевести курсор в точку кадра (доли 0..1).",
   "parameters": {"type": "OBJECT",
     "properties": {"x": {"type": "NUMBER"}, "y": {"type": "NUMBER"}}, "required": ["x", "y"]}},

  {"name": "os_scroll",
   "description": "Прокрутить активное окно. Отрицательный dy — вверх.",
   "parameters": {"type": "OBJECT",
     "properties": {"dx": {"type": "INTEGER"}, "dy": {"type": "INTEGER"}}},

  {"name": "os_volume",
   "description": "Изменить громкость системы шагами по 2 процента.",
   "parameters": {"type": "OBJECT",
     "properties": {"delta": {"type": "INTEGER", "description": "−100..100"}}, "required": ["delta"]}},

  {"name": "os_lock_screen",
   "description": "Заблокировать рабочую станцию.",
   "parameters": {"type": "OBJECT", "properties": {}}},

  {"name": "os_recycle_file",
   "description": "Переместить файл в корзину. Только абсолютный путь внутри домашнего каталога пользователя; удаления без возможности восстановления у тебя нет.",
   "parameters": {"type": "OBJECT",
     "properties": {"path": {"type": "STRING", "description": "Абсолютный путь"}},
     "required": ["path"]}},

  {"name": "os_shell",
   "description": "Выполнить команду оболочки. Всегда показывается пользователю на подтверждение; без него не выполняется.",
   "parameters": {"type": "OBJECT",
     "properties": {"command": {"type": "STRING"}}, "required": ["command"]}},

  {"name": "os_look_at_screen",
   "description": "Посмотреть на экран. once — один кадр сейчас, continuous — обновлять раз в секунду, off — прекратить.",
   "parameters": {"type": "OBJECT",
     "properties": {"mode": {"type": "STRING", "enum": ["once", "continuous", "off"]}},
     "required": ["mode"]}}
]
```

`toolResponse.functionResponses[]` всегда содержит `{"ok": bool, ...}`: успех — полезные данные
(`{"ok":true,"created":"07:00"}`, `{"ok":true,"pid":1234}`), отказ — `{"ok":false,"error":"os_not_armed"}`
или `{"ok":false,"error":"declined"}`. Модель инструктирована системным промптом не выдавать отказ за успех.

## 7. TypeScript: сервисы — владелец: срез UI

```ts
// src/services/liveVoice.ts
export type LiveState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'reconnecting' | 'error';
export type LiveErrorCode = 'no_key' | 'no_mic' | 'auth' | 'quota' | 'network' | 'protocol' | 'busy' | 'unknown';

export interface LiveTurn { id: string; role: 'user' | 'model'; text: string; final: boolean; at: number }
export interface LiveStatus {
  state: LiveState; model: string; vision: 'off' | 'once' | 'continuous';
  osArmed: boolean; sinceMs: number | null; error: { code: LiveErrorCode; message: string } | null;
  /** true, пока модель ждёт ввода, а сессия не вооружена: панель показывает кнопку вооружения. */
  awaitingArm: boolean;
}

export class LiveVoice {
  static start(): Promise<LiveStatus>;
  static stop(): Promise<LiveStatus>;
  static status(): LiveStatus | null;
  static sendText(text: string): Promise<void>;
  static setVision(mode: 'off' | 'once' | 'continuous'): Promise<LiveStatus>;
  static armOs(armed: boolean): Promise<LiveStatus>;
  /** Ключ Google пишется в OS-хранилище, не в prefs и не в стор. */
  static setKey(key: string): Promise<void>;
  static checkKey(): Promise<{ ok: boolean; code: string | null }>;
  /** Ответ на live://confirm для действий, которые исполняет Rust (shell, закрытие окна, корзина). */
  static confirm(id: string, approved: boolean): Promise<void>;
  static subscribe(cb: (s: LiveStatus) => void): () => void;   // через listen('live://state')
  static subscribeTranscript(cb: (t: LiveTurn) => void): () => void;
  static subscribeTools(cb: (c: LiveToolCall) => void): () => void;
  static subscribeConfirm(cb: (c: LiveConfirmRequest) => void): () => void;
}

export interface LiveConfirmRequest { id: string; kind: 'shell' | 'window-close' | 'recycle-file'; command: string }
```

```ts
// src/services/liveTools.ts
export interface LiveToolCall { id: string; name: string; args: Record<string, unknown> }

/** Единственный обработчик live://tool. tempo_command → компилятор, остальное → Rust. */
export function installLiveToolHost(opts: {
  /** Показать подтверждение и вернуть решение пользователя. */
  confirm: (plan: AIActionPlan) => Promise<boolean>;
  /** Реакция UI на выполненное действие (навигация, обновление списков). */
  onOutcome?: (outcome: ExecutionOutcome) => void;
}): () => void;
```

Решение о подтверждении уже посчитано компилятором: `parseActionJson` проставляет
`confirmClass = getActionConfirmClass(action)` (`aiCompiler.ts:1242`), а `DANGER_ACTIONS` — его
единственный источник (`aiCompiler.ts:1241`). Хост читает `plan.confirmClass === 'danger'` и **не**
делает второй lookup по `DANGER_ACTIONS`, иначе два списка разъедутся.

**Таймаут у карточки.** Пока карточка открыта, модель ждёт `toolResponse`; если пользователь ушёл,
ожидание не должно длиться вечно, иначе сессия висит «думает» и `setupComplete`-таймаут не помогает.
Правило одно и то же для обоих видов подтверждения: 120 секунд, дальше — автоотказ
`{"ok":false,"error":"declined"}` (для `live://confirm` отказ шлёт Rust, для `LiveConfirmCard` — хост).
Карточка получает проп `timeoutMs = 120_000` и собственный обратный отсчёт; закрытие панели, `live_stop`
и потеря соединения тоже отвечают отказом немедленно, чтобы модель не ждала ответа в мёртвой сессии.

**Путь разбора без второго ключа.** `compileIntent` (`aiCompiler.ts:1954`) сначала зовёт
`AIGateway.hasKey()` и при наличии ключа делает HTTP к OpenAI-совместимому провайдеру — то есть
голосовое управление потребовало бы **второго** ключа и второй сетевой ход на каждую фразу. Поэтому
хост идёт в два шага:

1. `AICompilerService.compileLocalIntent(command, now, alarmIds)` — публичный, чистый, без сети и без
   ключа (`aiCompiler.ts:2025`). Непустой не-`noop` план → сразу на подтверждение и исполнение.
2. Только если локальный разбор вернул `noop` **и** есть ключ копилота — `compileIntent` как раньше.

Так голос работает на одном ключе Google; локальный разбор покрывает будильники, задачи, таймер,
удаление, навигацию и запросы статистики — то, что люди говорят голосом чаще всего.

**Запись будильников.** `executeAction` для `create_alarms` не пишет в SQLite — он возвращает превью
(`aiCompiler.ts:2485-2500`), а запись делает `AIChatDrawer.handleConfirmAlarms` через `applyAlarms`
(`services/alarms.ts:279`). Голосовой хост обязан идти тем же путём, иначе модель отчитается об успехе
без будильника. Поэтому добавляется один общий шов, который используют оба вызывающих:

```ts
// src/services/alarmIntents.ts
/** AlarmDraft → Alarm[] → SQLite + планировщик. Единственный путь записи из плана. */
export async function applyAlarmDrafts(drafts: AlarmDraft[]): Promise<Alarm[]>;
```

`AIChatDrawer.handleConfirmAlarms` переводится на него (маппинг draft→Alarm уезжает туда, поведение
не меняется: id, обрезка label до 60 символов, `voicePrompt ?? note`, `enabled: true`). Хост голоса
вызывает его для любого `create_alarms`, у которого `confirmClass === 'safe'`.

```ts
// src/services/liveSettings.ts  — по образцу speechSettings.ts
export interface LiveSettings {
  model: string;            // 'gemini-3.1-flash-live-preview'
  voice: string;            // 'Puck'
  language: string;         // 'ru-RU'
  hotkey: string;           // accelerator, по умолчанию 'Ctrl+Alt+Space'
  visionDefault: 'off' | 'once' | 'continuous';
}
```

Rust-сторона того же типа: `#[derive(Serialize, Deserialize)] #[serde(rename_all = "camelCase")] pub struct LiveSettings`
с полями `vision_default` и `hotkey`; `live_settings_set` принимает `serde_json::Value`-патч, применяет
его и возвращает полный объект.

```ts
export function loadLiveSettings(): LiveSettings;
export async function saveLiveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings>;
export function subscribeLiveSettings(cb: (s: LiveSettings) => void): () => void;
```

## 8. UI — владелец: срез UI

- `src/components/LiveVoicePanel.tsx` — состояние, транскрипт, кнопки «стоп», «смотреть экран»,
  «управление ПК: включено/выключено». Монтируется в `AIChatDrawer` (проп `aiSettings` уже есть).
- `src/components/LiveConfirmCard.tsx` — карточка подтверждения для `tempo_command` с
  `confirmClass === 'danger'`; переиспользует `ConfirmPreview` из `AIChatDrawer` как есть
  (`ConfirmPreviewProps` требует `actionPlan: AIActionPlan`, `aiCompiler.ts:407-415`), не изобретает
  второй вид подтверждения.
- Для действий класса `confirm`, которые исполняет Rust (`os_shell`, `os_window_action{close}`,
  `os_recycle_file`), карточка другая по форме данных: у неё нет `AIActionPlan`, есть
  `LiveConfirmRequest { id, kind, command }`. Это **отдельный** маленький компонент
  `src/components/ConfirmOsCard.tsx` с явными пропсами
  `{ request: LiveConfirmRequest; onApprove: () => void; onDecline: () => void }` — потому что
  натянуть `AIActionPlan` на shell-команду можно только фальшивым планом, а фальшивый план потом
  кто-нибудь исполнит. Два вида подтверждения с разными типами честнее одного с приведением типа.
- `src/components/SettingsView.tsx` — новая секция «Голос»: модель, голос, язык, хоткей, режим зрения,
  поле ключа Google (`live_set_key`), кнопка проверки (`live_check_key`). Не `ai_list_models`: тот ходит
  к OpenAI-совместимому провайдеру копилота и к Gemini никакого отношения не имеет.

## 9. Конфигурация и права — владелец: срез Voice

- `src-tauri/Cargo.toml`: `tokio-tungstenite` (rustls). Одна новая зависимость.
- `src-tauri/tauri.conf.json`: CSP **не меняется** — весь сетевой трафик в Rust. Это и есть причина
  такого устройства.
- `.env.example`: новый пустой `GOOGLE_API_KEY=` не нужен: ключ вводится в UI и живёт в keyring.
  Строка-комментарий о нём добавляется только чтобы объяснить, почему переменной нет.
- Секреты: ключ читается `credentials::get_live()`, в `LiveError.message` и в `live://*` не
  попадает; логи режут тело ответа Google до кода ошибки.

`credentials.rs` сегодня держит ровно один аккаунт `ai-api-key` для копилота (`const ACCOUNT`,
`credentials.rs:15`) и уже имеет приватные `set_for`/`get_for` по произвольному имени. Голосу нужен
отдельный аккаунт `google-live-key`, иначе ключ Gemini и ключ OpenAI-совместимого провайдера
затирают друг друга. Правка: два новых публичных шима поверх существующих приватных функций —
`set_live(key)` и `get_live() -> Option<String>`; существующие `set/get/has` не меняются.
Проверка ключа для кнопки в настройках — не `ai_list_models` (это чужой провайдер), а отдельная
команда `live_check_key`, которая делает `GET /v1beta/models` с сохранённым ключом и возвращает
`{ ok, code }`; 400 `API_KEY_INVALID` → `auth`.

## 10. Взаимное исключение с диктовкой — владелец: `stt` (существующий контракт)

`live_start` проверяет `AudioCaptureState::is_recording()`; занято → `busy`. `stt_start_dictation`
при активной голосовой сессии получает тот же отказ. Хоткеи разведены: диктовка живёт на своём
акселераторе из `speechSettings`, голос — на `Ctrl+Alt+Space`, конфликт ловится `shortcuts::validate`
до сохранения настройки.
