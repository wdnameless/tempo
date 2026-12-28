# Domain Context

## Ubiquitous Language
- **Screenshot**: A captured raster image of a screen region, monitor, window, or full desktop, plus its annotation scene.
- **Capture source**: What gets captured: `region | monitor(id) | window(id) | fullscreen`. NOT the overlay UI.
- **Capture overlay**: The fullscreen dimmed selection UI (drag a rectangle, pick monitor/window). NOT the annotation editor.
- **Annotation scene**: Ordered vector strokes (pen/marker/arrow/shapes/text/pixelate/crop) rendered over the screenshot. NOT the exported PNG bytes.
- **Annotate editor**: The toolbar + canvas UI that edits an annotation scene over a captured screenshot. NOT the capture overlay.
- **Export**: Copy-to-clipboard or save-to-file of the flattened (screenshot + scene) PNG. NOT autosave or history.
- **NOT history/gallery**: This slice has no screenshot library; deferred explicitly.

### Interview
- **Practice**: Start from Live → Mock interview or Interview → Practice. Gemini Live conducts a voice-only interview without desktop tools. Leaving practice ends the session.
- **Coach**: Choose an OpenRouter free model or a saved OpenAI-compatible provider. Practice sends the topic, interviewer question and latest candidate answer as text. Regular Interview → Settings can opt into question-only hints instead of using the chat model. Hints never go back to Live.
- **Provider profile**: A name, Base URL, model and key saved together on this device. Settings → AI and Interview → Settings share profiles but select their routes independently. Remote servers require HTTPS; local HTTP gateways must listen on loopback. Changing the endpoint requires re-entering the key.
- **Interview microphone (`interview_microphone`)**: Session-owned microphone transcription, separate from global dictation. It never pastes speech into the focused application.
- **System audio**: The selected playback stream, not speaker identification. With system audio on, remote speech drives auto-answer and microphone speech becomes notes.

### Live voice operator (`src-tauri/src/live/`, `LiveVoicePanel`)
- **Tier**: Execution path — Tier 0 internal modules, Tier 1 MCP stdio sidecars, Tier 2 GUI fallback primitives. NOT a priority level.
- **Guard verdict**: `Allow | Confirm | Deny` from `guard(level, auto_approve, class)`; OsConfirm always confirms. NOT the arm toggle.
- **Worker**: Call-id-keyed background tool task (`WorkerHandle`); self-removes on completion. NOT the audio/vision pumps.
- **Group**: One model turn's parallel calls sharing a `group_id`. NOT a chat thread.
- **Cancel scope**: `Survive` (Hermes runs) vs `Abandon` (local work) on interruption. NOT the confirm decline.
- **Grid**: `[0,1000]` integer click coordinates, monitor-relative. NOT fractions or pixels.
- **Cursor flash**: `live://cursor { x, y, action }` panel indicator of the last GUI target. NOT the OS cursor.
- **Vision target**: Explicit monitor id for capture; `None` = cursor-following. NOT the vision mode.
- **Dev router (`src-tauri/src/live/paseo.rs`)**: Direct Paseo/OMP CLI bridge (`Paseo.exe` + `ELECTRON_RUN_AS_NODE=1` + `CREATE_NO_WINDOW`) for `dev_*` tools. `DevTaskRequest` holds structured prompt inputs (`tier`, `goal`, `context`, `constraints`, `acceptance`), `OpenPaseoRun` tracks active Paseo sessions in `paseo_pump`, `GuardClass::DevSafe`/`DevWrite` gates read vs write dev tools, and `LiveJobKind::Paseo` tags OMP jobs in UI.
- **STT stream session (`StreamRouter`, `EngineManager`)**: Monotonic session-guarded streaming worker reusing cached `Arc<Model>` from `EngineManager`; clipboard restore defers asynchronously (`>=350ms`) gated by `GetClipboardSequenceNumber()`.
- **Core shell & sidebar modules (`src/services/sidebarModules.ts`, `LiveHubView`)**: 5-item default core sidebar (`live`, `stt`, `dashboard`, `day`, `settings`) with persisted opt-in `SidebarModulesConfig` for 7 `OptionalModuleId` sections.
## Domain Invariants
- Every export flattens the current screenshot + annotation scene to PNG; the scene is never exported separately.
- Capture always precedes annotation; the editor never opens without a backing screenshot.
- No GPL-licensed code enters the tree; Flameshot is a UX reference only (clean-room rule).

## Architectural Decision Records (ADRs)
### ADR-001: xcap for cross-platform capture
- **Context**: Existing capture seams are Windows-only (GDI/WGC); R14 demands macOS/Linux day one.
- **Decision**: New `screenshot::capture` module on `xcap` (Apache-2.0); existing ocr.rs/screen.rs paths stay untouched for OCR/recording.
- **Consequences**: One capture backend for screenshots; Wayland window-capture gap documented as degraded mode.
### ADR-002: canvas.ts as annotation engine
- **Context**: Excalidraw is heavy; R03 demands lightweight.
- **Decision**: Extend `src/services/canvas.ts` (arrow/line/pixelate/crop) instead of embedding Excalidraw.
- **Consequences**: Small bundle delta; no Excalidraw feature parity needed.
