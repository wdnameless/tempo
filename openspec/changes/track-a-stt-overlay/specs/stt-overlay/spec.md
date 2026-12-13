# Spec: stt-overlay

## Requirements

### Requirement: Streaming model reuse
`StreamRouter` MUST reuse the cached `Arc<transcribe_cpp::Model>` from `EngineManager` rather than reloading the GGUF model from disk on each dictation session.

#### Scenario: Second dictation reuses loaded streaming model
- WHEN a streaming dictation starts with the same model path already loaded in `EngineManager`
- THEN `EngineManager::get_or_load_transcribe_cpp_model` MUST return the cached `Arc<Model>` without calling `Model::load_with` again.

### Requirement: Safe clipboard restore after dictation paste
`dictation::deliver_text` MUST NOT overwrite the clipboard with the saved value before target applications have processed `Ctrl+V` / `Shift+Insert`, and MUST NOT clobber newer user clipboard contents.

#### Scenario: Restore waits safely and checks clipboard sequence
- WHEN `deliver_text` pastes via `Ctrl+V` or `Shift+Insert` with `ClipboardBehavior::Restore`
- THEN it MUST wait at least `max(delay_after_ms, 350)` ms asynchronously before restoring the saved clipboard text, and MUST restore only if `GetClipboardSequenceNumber()` still matches the post-set sequence number.

### Requirement: Frameless non-activating overlay without white titlebar strip
On Windows, `stt-overlay` MUST strip titlebar/border styles once at creation and reveal via non-activating Win32 calls without re-toggling `set_decorations(false)` or flashing a white caption strip.

#### Scenario: Transition from recording to transcribing does not re-show window
- WHEN `show_overlay` is called while `stt-overlay` is already visible
- THEN it MUST emit `stt://overlay-show` without calling `set_decorations(false)` or `window.show()`.

### Requirement: Fast overlay hide and 60fps ref-driven waveform
After dictation text is delivered, the overlay MUST hide immediately before WAV archival and SQLite history writes, and `RecordingOverlay` MUST animate waveform bars via DOM refs without 60Hz React state updates.

#### Scenario: Background history persistence
- WHEN transcription finishes and `deliver_text` completes
- THEN `stt://dictation-stopped` and `hide_overlay` MUST fire before WAV file creation and SQLite history persistence complete.
