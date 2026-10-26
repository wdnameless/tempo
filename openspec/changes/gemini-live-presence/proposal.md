# Proposal: Gemini Live agent presence

## Why
During a Gemini Live call the screen shows two competing voices: the Live
panel's mic bars and the dictation pill / STT overlay with its own waveform
(R01). The agent itself has no face — the panel animates the *user's*
microphone while Gemini speaks — and its loudness is not adjustable without
touching the system volume (R02, R03). Research (livekit/components-js,
tinyhumansai/openhuman, scout reports in session) gives us the dynamics; the
work is adapting them to our stack (React 19 + Rust rodio playback).

## What changes
1. **Pill suppression (R01).** `show_overlay` returns early while
   `LiveManager::is_active()`; `DictationIndicator` subscribes to live status
   and renders nothing while the session is live. The existing mic guard in
   the dictation path already blocks the second CPAL stream — this closes the
   visual half.
2. **Agent volume (R02).** `Playback` gains a persisted `volume: f32`
   (`LiveSettings`, applied via `Sink::set_volume` on every append and on a
   new `live_set_volume` IPC command); a slider sits next to the agent mark
   in `LiveVoicePanel`.
3. **Agent mark (R03).** New `AgentPresence` SVG component: centre core + 3
   strict concentric rings. Ring radius/opacity follow the agent's real
   output RMS, computed per PCM chunk in `Playback::append`, smoothed with
   openhuman's asymmetric attack/release (0.55/0.18), exposed via the
   existing `micLevel`-style IPC tick (new `LiveVoice.agentLevel()`).
   Listening/thinking/connecting cadences follow LiveKit's state sequencer
   (500 ms / 150 ms / sweep), translated from bars to ring pulse.
   `LiveAudioVisualizer` keeps the mic bars below; both signals coexist, each
   labelled.

## Non-goals
Rive/mascot, `@livekit/components-react`, mic gain/mute, any server work —
see `manifest.md`.

## Risks
- IPC tick at 8 fps for a second level: same cost as the existing mic tick,
  proven cheap; no new channel, same pattern.
- `Sink::set_volume` on barge-in sink swap: volume must be re-applied to the
  fresh sink or the slider silently stops working — covered by a unit test.
