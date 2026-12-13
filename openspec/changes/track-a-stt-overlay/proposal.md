# Proposal: track-a-stt-overlay

## Why
1. `StreamRouter` (`src-tauri/src/stt/streaming.rs:183`) calls `transcribe_cpp::Model::load_with()` from disk on every single dictation press, reloading 751 MB `nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf` every time and ignoring `EngineManager`'s cached `Arc<Model>` and `model_unload_secs = 0`.
2. `deliver_text()` (`src-tauri/src/stt/dictation.rs:577-616`) restores the previous clipboard after only `delay_after_ms = 60 ms`. Heavy apps (Electron, browsers, IDE, Telegram) often process `Ctrl+V` after 100–250 ms and end up pasting the *previous* clipboard entry.
3. `stt/mod.rs:1357-1396` runs synchronous WAV disk write + SQLite `history::insert` + `history::prune` before emitting `stt://dictation-stopped` and calling `hide_overlay()`, keeping the overlay spinning long after text is ready.
4. `lib.rs:340-439` + `stt/mod.rs:809,1213` repeatedly call `set_decorations(false)` and `window.show()` on a fullscreen transparent WebView2 window on every wake (and again on `recording -> transcribing`), triggering Windows DWM white titlebar strip (`"Tempo STT"`) and frame artifacts.
5. `RecordingOverlay.tsx:88-122` calls `setLevels()` inside `requestAnimationFrame` (60 React re-renders/sec), and `DictationIndicator.tsx` adds a 200 ms exit delay.

## What Changes
- Share cached `Arc<Model>` from `EngineManager` with `StreamRouter` and guard streaming sessions with monotonic session IDs.
- Make clipboard restore non-blocking and safe: capture `GetClipboardSequenceNumber()` right after setting dictated text, return `Inserted` immediately after `SendInput`, and restore `saved` asynchronously after `max(delay_after_ms, 350) ms` ONLY if sequence number is unchanged. Add retry loop to `get_clipboard_text()`.
- Move WAV file write + SQLite history insert/prune into a detached background `spawn_blocking` task AFTER `hide_overlay()` and `stt://dictation-stopped`.
- Strip Win32 caption/border styles once on overlay creation (`WS_POPUP`, `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST`, DWM borderless/no-round), stop calling `set_decorations(false)` on every wake, show via `SW_SHOWNOACTIVATE`, and skip redundant `show` when already visible.
- Refactor `RecordingOverlay.tsx` waveform to direct DOM `ref` `transform: scaleY(...)` updates (0 React re-renders per frame) and tighten exit transitions.
