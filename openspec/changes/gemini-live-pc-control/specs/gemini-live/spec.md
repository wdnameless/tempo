## ADDED Requirements

### Requirement: Rust-owned Live session
Tempo MUST open the Gemini Live session from the Rust process, MUST read the API key from the OS
credential store, and MUST NOT place the key in preferences, events, logs, or the webview.

#### Scenario: No key configured
- **WHEN** the user starts a voice session and no `google-live-key` entry is stored in the OS
  credential store
- **THEN** the status event carries `error.code = "no_key"` with a human message, no WebSocket is
  opened, and the UI offers the key field in Settings

#### Scenario: Key present
- **WHEN** the user starts a session with a stored key
- **THEN** the Rust client connects to
  `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`,
  sends `setup` with `generationConfig.responseModalities = ["AUDIO"]`, and reports `listening` only
  after `setupComplete` arrives

#### Scenario: Key rejected
- **WHEN** Google answers the `setup` with an error frame or closes with 1007/1011
- **THEN** the UI shows `error.code = "auth"` (or `quota` for 429) with Google's reason, and the
  session is not reported as running

### Requirement: Continuous voice conversation
Tempo MUST stream microphone audio as 16 kHz 16-bit little-endian PCM and MUST play model audio as
24 kHz PCM through the existing audio stack, without a second capture implementation.

#### Scenario: Speaking and hearing
- **WHEN** a session is active and the user speaks
- **THEN** mono 16 kHz chunks reach `realtimeInput.audio` with `mimeType = "audio/pcm;rate=16000"`
  and the model's reply is audible from the default output device

#### Scenario: Barge-in
- **WHEN** the user speaks while the model is talking
- **THEN** the server's `interrupted` flag stops queued playback immediately and the status returns
  to `listening`

#### Scenario: Microphone busy with dictation
- **WHEN** local dictation is recording and the user starts a voice session
- **THEN** the start is refused with `error.code = "busy"` and nothing is recorded

### Requirement: Tempo actions from voice
Tempo MUST expose its existing action catalog to the model through a single `tempo_command`
function, executed by the existing compiler and dispatcher in the webview.

#### Scenario: Creating an alarm by voice
- **WHEN** the user says "поставь будильник на 07:00 Утренняя зарядка" and the model calls `tempo_command`
- **THEN** `compileLocalIntent` yields `create_alarms` with `confirmClass = "safe"` (alarm intent branch,
  `aiCompiler.ts:2252` → `parseLocalAlarms`), `applyAlarmDrafts` inserts the row through `applyAlarms`,
  and the function response reports the time read back from the written row, not from the plan

#### Scenario: Harmless command
- **WHEN** the model calls `tempo_command` with an action whose `confirmClass` is `"safe"`
- **THEN** it is executed without a confirmation card and the outcome is reported back to the model

#### Scenario: Unknown or unparsable command
- **WHEN** the compiler returns `noop` or fails
- **THEN** the function response is an explicit failure and the model is instructed to say so, never
  to claim success

### Requirement: Confirmation for destructive actions
Tempo MUST require explicit user confirmation for every destructive action and MUST NOT execute it
on a voice "yes" alone.

#### Scenario: Destructive action from voice
- **WHEN** the model requests a `tempo_command` whose plan carries `confirmClass = "danger"` (e.g.
  `delete_alarms`, which `getActionConfirmClass` derives from `DANGER_ACTIONS`)
- **THEN** `LiveConfirmCard` appears, the model's function response stays pending, and nothing is
  deleted unless the user clicks confirm

#### Scenario: Declined
- **WHEN** the user dismisses the card
- **THEN** the function response is `{"ok":false,"error":"declined"}` and the model is told the action
  did not happen

### Requirement: Operating system control
Tempo MUST control windows, applications, input, shell, volume, screen locking and file recycling
through named tools, MUST NOT accept arbitrary executable paths, and MUST require a one-time UI
gesture before synthetic input.

#### Scenario: Launching an allowed application
- **WHEN** the model calls `os_launch_app` with a name present in the allowlist file `apps.json` in the
  app data directory
- **THEN** the process starts and the model receives its pid; an unknown name is refused with
  `{"ok":false,"error":"app_not_allowed","allowed":[...]}` carrying the current allowlist, so the model
  can retry with a real name instead of guessing a path

#### Scenario: Input before arming
- **WHEN** the model calls `os_click`, `os_type_text`, `os_press_keys`, `os_move_mouse` or
  `os_scroll` while `os_armed` is false
- **THEN** nothing is injected, the response is `{"ok":false,"error":"os_not_armed"}`, the status carries
  `awaitingArm = true`, and the panel shows a button that arms the session on one click

#### Scenario: Arming does not survive
- **WHEN** the session stops, reconnects, or a new session starts
- **THEN** `os_armed` is false again and all synthetic input tools refuse until the user arms again

#### Scenario: Typing into a terminal cannot become execution
- **WHEN** the focused window is a terminal (class or title identifies a shell host) and the model calls
  `os_press_keys` with `ENTER`, or `os_type_text` with text containing a newline
- **THEN** the call is escalated to the `confirm` class, the card shows the exact line that would reach
  the shell, and nothing is injected until the user approves

#### Scenario: Shell always confirmed
- **WHEN** the model calls `os_shell` or `os_window_action` with `close`
- **THEN** Rust emits `live://confirm` with the exact command and does not answer the model until the
  user approves or 120 seconds pass, which counts as a decline

#### Scenario: Locking the screen
- **WHEN** the model calls `os_lock_screen`
- **THEN** the workstation locks immediately without a confirmation card

#### Scenario: Recycling a file
- **WHEN** the model calls `os_recycle_file` with an absolute path inside the user's home directory
- **THEN** a confirmation card appears and, once approved, the file moves to the Recycle Bin with undo
  available; a path outside the home directory or a relative path is refused with
  `{"ok":false,"error":"path_not_allowed"}` before any card is shown

### Requirement: Screen vision
Tempo MUST send screen frames to the session as JPEG no more than once per second, MUST convert
model-provided normalized coordinates into pixels using the captured monitor geometry, and MUST
refuse pointer actions that depend on a frame when vision is off.

#### Scenario: Looking at the screen
- **WHEN** the model calls `os_look_at_screen` with `once`
- **THEN** one JPEG of the monitor under the cursor is sent, and the next `os_click` maps its 0..1
  coordinates onto that monitor's real rectangle

#### Scenario: Frame budget
- **WHEN** two frames are requested within one second
- **THEN** the second request reuses the previous frame instead of capturing again

#### Scenario: Vision off
- **WHEN** vision is `off`
- **THEN** no frame is captured or sent, and `os_click`/`os_move_mouse` refuse with
  `{"ok":false,"error":"vision_required"}` instead of clicking at a guessed position

### Requirement: Session survives platform limits
Tempo MUST handle `GoAway`, `sessionResumptionUpdate` and context compression so that a long
session is not silently terminated, and MUST show reconnection as its own state.

#### Scenario: Connection reset by the server
- **WHEN** a `goAway` arrives and the socket closes
- **THEN** the client reconnects with the last resumption handle, the transcript continues, and the
  status shows `reconnecting` until `setupComplete`

#### Scenario: Resume impossible
- **WHEN** the handle is rejected or three reconnect attempts fail
- **THEN** the status becomes `error` with code `network` and the UI offers to start a new session

### Requirement: Visible state and honest failure
Tempo MUST show the live transcript and session state, and every failure MUST name its cause.

#### Scenario: Transcript
- **WHEN** input, interim input, or output transcriptions arrive
- **THEN** they appear in the panel with the speaker role and are marked final when complete

#### Scenario: Missing microphone
- **WHEN** no input device is available
- **THEN** the status becomes `error` with code `no_mic` and the settings shortcut is offered

### Requirement: Two entry points only
Tempo MUST start the session from a global shortcut and from the chat panel, and MUST NOT listen
for a wake word.

#### Scenario: Shortcut
- **WHEN** the user presses `Ctrl+Alt+Space` with no session active
- **THEN** the session starts, the panel opens, and pressing it again stops the session

#### Scenario: Hotkey collision
- **WHEN** the configured accelerator is already registered by the app or the OS
- **THEN** saving it fails with the existing `hotkey_taken` message and the previous value is kept

### Requirement: Tempo context awareness
Tempo MUST answer `tempo_context` with the application's real current state rather than a guess, and
MUST return `unknown` fields explicitly when the state is not available.

#### Scenario: Asking what is running
- **WHEN** the model calls `tempo_context`
- **THEN** the response carries the current screen id, the running timer with remaining seconds, and
  the next alarm with its time, each omitted-or-null when that subsystem has nothing to report

#### Scenario: Nothing running
- **WHEN** no timer runs and no alarm is scheduled
- **THEN** the response is `{"ok":true,"timer":null,"nextAlarm":null,"screen":"dashboard"}` and the
  model is instructed not to invent a countdown

### Requirement: No secret leaks
Tempo MUST keep the API key out of every surface an observer can read.

#### Scenario: Error text
- **WHEN** any failure is reported in the UI or a log line
- **THEN** the message contains no key material and no full Google response body — only the mapped
  code and a trimmed reason

#### Scenario: Settings round-trip
- **WHEN** the user opens the voice settings after entering a key
- **THEN** the field shows a placeholder, never the stored value
