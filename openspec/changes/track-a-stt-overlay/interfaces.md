# Interfaces: track-a-stt-overlay

## Rust (`src-tauri/src/stt/` & `src-tauri/src/lib.rs`)
1. `EngineManager::get_or_load_transcribe_cpp_model(&self, model_path: &Path) -> Result<Arc<transcribe_cpp::Model>, String>`
   - Reuses `state.model` if `loaded_model_path == Some(model_path)` and `loaded_engine` is `"whisper"` or `"transcribecpp"`.
   - Updates `state.last_used = Instant::now()`.
   - Also provides `pub fn get_cached_transcribe_cpp_model_blocking(&self, model_path: &Path) -> Result<Arc<transcribe_cpp::Model>, String>` (or async called inside `Handle::block_on`) so `run_stream_worker` reuses the exact cached `Arc<Model>` without reloading 751 MB from disk.
2. `dictation::clipboard_restore_delay_ms(configured_ms: u64) -> u64`
   - Pure helper returning `configured_ms.max(350)` for safe Win32 `Ctrl+V` / `Shift+Insert` clipboard consumption.
3. `dictation::should_restore_clipboard(seq_after_set: u32, seq_now: u32) -> bool`
   - Pure helper returning `seq_after_set == seq_now` (prevents overwriting a clipboard item the user copied after dictation).
4. `lib::configure_overlay_window_win32(window: &tauri::WebviewWindow)` & `lib::show_overlay_no_activate(window: &tauri::WebviewWindow) -> Result<(), String>`
   - One-time Win32 style setup at window creation (no `set_decorations` toggling on wake).
   - Non-activating reveal via `ShowWindow(hwnd, SW_SHOWNOACTIVATE)` + `SetWindowPos(..., SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW)` without stealing focus or calling `restore_foreground`.
5. `stt/mod.rs` stop pipeline order:
   - `deliver_text` → emit `stt://dictation-stopped` + `hide_overlay` + `notify_processing_finished` → detached `tokio::task::spawn_blocking` for WAV write + `history::insert` + `history::prune`.

## Frontend (`src/overlay/RecordingOverlay.tsx`, `src/overlay/overlay.css`, `src/components/DictationIndicator.tsx`)
1. `RecordingOverlay`: preserve all existing `data-testid` attributes (`recording-overlay`, `overlay-live-panel`, `overlay-live-text`, `overlay-committed-text`, `overlay-tentative-text`, `overlay-placeholder-text`, `overlay-pill`, `overlay-spinner`, `overlay-status-text`, `overlay-wave`, `overlay-wave-bar`, `overlay-timer`, `overlay-cancel-button`, `overlay-stop-button`) and `RecordingOverlayProps`.
2. Waveform bar updates driven by `barRefs.current[i]` (`style.transform = scaleY(...)`, `style.opacity = ...`, `dataset.idle = ...`) inside `requestAnimationFrame` without React `setLevels` state churn.
3. `DictationIndicator`: shorten exit fade from 200 ms to ≤50 ms (or immediate on `dictation-stopped`).
