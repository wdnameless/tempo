# Requirements manifest: Gemini Live agent presence

Source: user message 2026-10-26 + Wave 0 widget answers. Every row carries a
verbatim quote; the oracle judges the running product against these, never
against the plan.

## R01 — No dictation visuals during Live
> «наша анимация записи не должна быть, когда мы делаем лайфчат»
Widget (`pill`): «Скрыть полностью».
While a Gemini Live session is active (`LiveManager::is_active()`), neither
the dictation pill (`DictationIndicator`) nor the STT float overlay may
render. The session owns the microphone; its visuals own the screen.

## R02 — Agent volume slider
> «должны быть ползунки громкости, чтобы я мог громкость Геминай агента менять»
Widget (`vol`): «Только агент».
A volume slider next to the agent visualizer controls the Gemini agent's
playback loudness live (rodio `Sink::set_volume`), persists across sessions,
and never touches the system volume. Mic gain is explicitly out of scope.

## R03 — Strict agent animation, researched
> «давай придумаем прикольную строгую анимацию, когда мы разговариваем с Геминай live»
> «проанализируй как реализована анимация здесь» (livekit/livekit, tinyhumansai/openhuman)
Widget (`anim`): «Строгие кольца».
The Live panel shows a strict agent mark: a centre core + 3 concentric rings
on SVG, breathing with the agent's real output level. Dynamics follow the
researched implementations, adapted to our stack:
- openhuman (`amplitudeLipsync.ts:36-47`): asymmetric attack/release
  smoothing (0.55/0.18) computed on the audio itself, no AnalyserNode —
  adapted: our audio lives in Rust/rodio, so RMS is computed per PCM chunk in
  `Playback::append` and exposed via the existing `micLevel`-style IPC tick;
- livekit/components-js (`BarVisualizer.tsx`, `useBarAnimator.ts`):
  per-state presentation — listening centre-pulse 500 ms, thinking fast pulse
  150 ms, speaking level-driven, connecting symmetric sweep — adapted from
  bars to ring cadence/opacity.
Zero new dependencies; the component stays within ~150 lines.

## Non-goals (said explicitly or decided on Wave 0)
- No Rive/mascot/face: rejected as un-strict and heavy (scout: Rive WebGL is
  the wrong weight for this panel).
- No `@livekit/components-react`: requires a Room/AgentSession transport we
  do not run (already documented in `LiveAudioVisualizer.tsx:5-8`).
- No mic gain / mic mute sliders (widget).
- No VPS/server work: this change is local UI + local IPC only.
