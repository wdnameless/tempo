# Recon: TTS reliability + Handy-like playback animation

## Reported

«TTS не работает корректно, нет анимации чтобы я видел звук пишется как в handy,
и не всегда считывает голос».

## Root causes found live

1. **Voice could never be chosen (main bug).** `SettingsView` had only a *test*
   button — no voice picker. `alarmer_voice_id` therefore stayed at its `none`
   default, and `soundService.speak()` early-returns on `none`. Every
   soundService path (alarms, AI chat replies, timer announcements) was
   permanently silent; only TranslatorPanel/QuickPopup worked because they
   hardcode a voice. That is exactly «не всегда считывает»: it spoke only where
   the voice was hardcoded.
2. **No playback feedback.** Nothing in the UI showed that TTS was playing, so a
   queued or slow line looked identical to a dead one.
3. Test-only race: `handleVoiceTest` reads React state `selectedVoice`, while the
   test clicked synchronously after `fireEvent.change` — stale value, test
   red. Production is unaffected (a human click is a later tick).

## Fix

- `SettingsView`: voice `<select>` bound to `alarmer_voice_id` (CLOUD_VOICES,
  `voice-select`), test button uses the selected voice + phrase matching its
  language (`Проверка голоса Tempo` / `Tempo voice test`). Default stays `none`
  by design — now it is the user's choice, not a dead end.
- `soundService.speak` returns the underlying promise (awaitable; existing
  fire-and-forget callers unchanged).
- `EdgeTtsService`: playback events `play-start | play-end | stop` +
  `subscribe()` + `getAudioEl()`.
- `TtsIndicator.tsx` (new, Handy language): pill with pulsing dot, 9 waveform
  bars driven by an `AnalyserNode` on the real audio element, CSS-bounce fallback
  when Web Audio is unavailable, elapsed timer, stop button,
  `data-testid="tts-indicator"`, respects reduced motion, token styling.
  Mounted in `App.tsx`.
- Lint-clean implementation: no `setState` inside effect branches, no ref writes
  during render (analyser availability decided in the event handler).

## Verification

- Unit: speechAndLanguage 15, sound 10, SettingsView 22 — targeted green.
- Full gate: `bun run check` 117 files / **1201 tests** (was 1197, +4).
- Live CDP (real UI path, translator speak button): indicator visible during
  speech (`visible=true`), hidden after end (`hidden-after=true`), screenshots
  `.tmp/tts-indicator.png`, `.tmp/tts-indicator2.png`.
- Harness note: importing the service module from CDP creates a second module
  instance after HMR; verification must go through real UI clicks.

## Acceptance

- [x] Voice selectable in UI; test uses it
- [x] soundService paths can speak (awaitable)
- [x] Handy-style indicator visible while speaking, gone after
- [x] Gate green, live proof captured
