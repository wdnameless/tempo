# Spec delta: gemini-live-presence

## ADDED Requirements

### Requirement: Agent presence mark
The Live panel SHALL render an agent presence mark (core + 3 rings) driven by
the agent's real output level with per-state cadence.

#### Scenario: speaking breathes with real audio
- GIVEN a live session in `speaking` state receiving model audio
- WHEN PCM chunks arrive in `Playback::append`
- THEN the rings expand/brighten proportionally to the smoothed RMS within one
  125 ms tick, and settle when audio stops.

#### Scenario: thinking pulses without audio
- GIVEN a live session in `thinking` state
- WHEN no audio flows for 1 s
- THEN the rings pulse on a ~150 ms cadence at rest amplitude (no fake voice).

### Requirement: Agent volume control
The panel SHALL expose an agent volume slider that changes playback loudness
live and persists across sessions, without touching system volume.

#### Scenario: slider changes loudness immediately
- GIVEN a live session with the slider at 1.0
- WHEN the user drags it to 0.5
- THEN `live_set_volume(0.5)` is invoked, the sink gain changes within one
  tick, and the value survives a session restart.

## MODIFIED Requirements

### Requirement: Dictation visuals suppressed during Live
While a Live session is active, the dictation pill and STT overlay SHALL NOT
render.

#### Scenario: pill stays hidden during a call
- GIVEN an active Live session (`is_active()`)
- WHEN dictation-level events or `show_overlay("recording")` fire
- THEN `DictationIndicator` renders null and no `stt://overlay-show` reaches
  the overlay window; after the session ends, both work as before.

### Requirement: Live audio levels
`Playback` SHALL expose the agent output level alongside the existing mic
level, smoothed with asymmetric attack/release (0.55/0.18).

#### Scenario: agent level follows model audio only
- GIVEN appended PCM chunks of known RMS
- WHEN `live_agent_level` is read
- THEN it returns ≈ chunk RMS smoothed toward it faster on attack than on
  release, and user microphone input does not affect it.
