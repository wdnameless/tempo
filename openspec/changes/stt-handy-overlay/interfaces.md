# Interfaces: stt-handy-overlay

## Backend → frontend events (new)
| Event | Payload | Producer | Consumer |
|-------|---------|----------|----------|
| `stt://stream-text` | `{ committed: string, tentative: string }` | streaming worker | overlay |
| `stt://stream-phase` | `{ phase: "listening"\|"finalizing"\|"done", kind: "transcribing" }` | streaming worker | overlay |
| `stt://overlay-show` | `{ state: "recording"\|"streaming"\|"transcribing" }` | mod.rs lifecycle | overlay |
| `stt://overlay-hide` | `{}` | mod.rs lifecycle | overlay |
| `stt://dictation-level` | `{ level: number }` (existing, reused for 9-bar wave) | capture | overlay + indicator |

## Rust public API (new)
```rust
// stt/streaming.rs — owner: @fixer
pub struct StreamRouter { /* mpsc sender, Clone */ }
impl StreamRouter {
    pub fn new() -> Self;
    pub fn feed(&self, pcm: &[f32]);          // no-op when closed
    pub fn begin_session(&self, app: AppHandle, engine: Arc<EngineManager>, model: LoadedStreamModel);
    pub fn finalize(&self) -> Option<String>; // final text or None
    pub fn cancel(&self);
}
// stt/engine.rs — owner: @fixer
impl EngineManager {
    pub async fn stream_begin(&self, model_path: PathBuf, opts: &RunOptions) -> Result<bool, String>; // false = not streamable
    pub fn stream_feed(&self, pcm: &[f32]) -> Option<StreamText>;
    pub async fn stream_finalize(&self) -> Option<String>;
}
// stt/mod.rs — owner: @fixer
pub fn ensure_overlay_window(app: &AppHandle);
pub fn show_overlay(app: &AppHandle, state: &str);
pub fn hide_overlay(app: &AppHandle);
```

## Frontend (new)
- `src/overlay/main.tsx`, `src/overlay/RecordingOverlay.tsx`, `src/overlay/overlay.css` — owner: @designer
- `src/overlay/index.html` — vite multi-page entry (`rollupOptions.input.overlay`)
- Overlay subscribes: `stt://overlay-show/hide`, `stt://stream-text/phase`, `stt://dictation-level`
- `DictationIndicator.tsx` — owner: @designer — returns null while overlay visible
  (tracks `stt://overlay-show/hide` locally)

## Zone ownership (no overlap)
- @fixer: `src-tauri/src/stt/streaming.rs` (new), `engine.rs`, `capture.rs` (hook only), `mod.rs` (window+events)
- @designer: `src/overlay/*` (new), `DictationIndicator.tsx`, `tauri.conf.json` (overlay window entry only if needed — prefer runtime `WebviewWindowBuilder` like Handy, no config change)
