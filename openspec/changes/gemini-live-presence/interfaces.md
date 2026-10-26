# Interfaces: gemini-live-presence

Consumers first: `LiveVoicePanel` renders `AgentPresence` + slider and reads
two levels; `DictationIndicator` and the overlay window read live status.
Owners: one writer per file (zones below are disjoint).

## IPC (new, Tauri commands in `src-tauri/src/live/mod.rs` + `lib.rs` registration)
- `live_agent_level() -> f64`
  Returns the smoothed agent output RMS (0..1) since the last tick, then
  decays it. Mirrors `live_mic_level`. Pure read; never blocks the audio path.
- `live_set_volume(volume: f32) -> LiveStatus`
  Clamps 0..=1.5, persists into `LiveSettings`, applies to the live `Sink`
  immediately. Returns the fresh status so the panel stays in sync.

## Rust internals (`src-tauri/src/live/audio.rs`, owner: audio slice)
- `Playback::append(&self, pcm: &[u8])` — additionally computes chunk RMS and
  folds it into `level: Mutex<f32>` with attack 0.55 / release 0.18.
- `Playback::take_level(&self) -> f32` — swaps the accumulator with 0.0.
- `Playback::set_volume(&self, v: f32)` — clamps, stores, `sink.set_volume(v)`.
- `LiveSettings.volume: f32` (default 1.0), serde `default` for old configs.
- Barge-in sink swap re-applies the stored volume (the silent-break trap).

## TS service (`src/services/liveVoice.ts`, owner: panel slice)
- `LiveVoice.agentLevel(): Promise<number>` — invokes `live_agent_level`,
  returns 0 outside Tauri or on error (same contract as `micLevel()`).
- `LiveVoice.setVolume(v: number): Promise<LiveStatus>` — invokes
  `live_set_volume`.

## Components
- `src/components/AgentPresence.tsx` (new, owner: panel slice)
  ```tsx
  export type AgentPresenceState = 'idle' | 'connecting' | 'listening'
    | 'thinking' | 'speaking' | 'reconnecting' | 'error';
  interface AgentPresenceProps { level: number | null; state: AgentPresenceState; size?: number; }
  ```
  Pure SVG, no deps: core circle + 3 rings; rAF-free (CSS transitions driven
  by the 8 fps prop tick, same as `LiveAudioVisualizer`). `prefers-reduced-motion`
  freezes rings at rest opacity. ≤150 lines.
- `src/components/LiveVoicePanel.tsx` (owner: panel slice) — renders
  `AgentPresence` + `<input type="range" data-testid="live-agent-volume">`
  above the transcript; polls `agentLevel()` on the same tick as `micLevel()`.
- `src/components/DictationIndicator.tsx` (owner: pill slice) — subscribes to
  `LiveVoice.subscribe`; renders `null` while state is live. No new props.
- `src-tauri/src/stt/mod.rs::show_overlay` (owner: pill slice) — early return
  while `LiveManager::is_active()` (same `try_state` pattern as the mic guard
  at `mod.rs:892`).

## Shared contract (frozen before Wave 3)
- Live states are the existing `LiveState` enum; `is_active()` is the single
  predicate both suppressions use — no second definition of "live".
- Levels are 0..1 floats; smoothing lives in Rust, presentation in CSS.
- Volume 0..1.5 (1.0 = unity); persisted in the same store as `LiveSettings`.
