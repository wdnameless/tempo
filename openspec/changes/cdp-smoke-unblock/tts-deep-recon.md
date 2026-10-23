# Recon: TTS deep analysis — voice/script mismatch + dead fallback

## Live probe matrix (CDP, debug build)

| Case | Result |
|---|---|
| RU voices + RU text | OK (22–23KB MP3) |
| EN voices + EN text | OK (16–21KB) |
| EN voice + RU text | ERR `Synthesized 0 bytes` (Edge silent turn) |
| RU voice + EN text | OK (forgiving direction) |
| Unknown voice | ERR honest `not found in catalog` |
| Long/SSML/emoji/empty | OK / OK / OK / ERR 0-bytes (empty) |
| Full `speak()` mismatch path | resolves OK in 718ms, plays NOTHING |

## Root causes (all app-layer; network/protocol healthy since msedge-tts 0.4.1)

1. **F1 voice/script mismatch**: Edge returns a silent (0-byte) turn when the voice
   language mismatches Cyrillic text. No script detection, no voice auto-pick anywhere.
   Real hit: `soundService.speak` (alarms, AI replies, timers) with a saved EN voice
   + Russian strings; default voice test uses Jenny.
2. **F2 dead Google fallback**: `translate.google.com/translate_tts` HEAD probe fails
   both langs (FETCH-ERR, dead/CORS-blocked) — chain link always dead.
3. **F1b silent null**: Edge-throw → fallback-fail → `null` → `play` returns silently;
   `speak()` resolves successfully. User hears: pressed voice button → silence, no error.
4. Non-issues: playSrc (ended/error/timeout correct), queue/cache, SSML escaping,
   voice catalog, empty-text guard (UI trims; backend 0-bytes honest).

## Fix (src/services/edgeTts.ts + tests)

- `EdgeTtsService.resolveVoice(text, preferred)`: Cyrillic-majority → RU voice
  (keeps Dmitry if preferred Dmitry, else Svetlana); Latin-majority → EN voice
  (keeps Guy if Guy, else Jenny); mixed/empty → preferred unchanged. Applied in
  `speak()` before queueing; cache key uses resolved voice.
- Deleted dead Google-fallback block; `synthesize` returns `{ uri, reason }`.
- `play()` warns `TTS silent (<voice>): <reason>` on null instead of silent return.
- `speak()` contract unchanged (still resolves, never throws — callers unguarded).
- Tests: +4 (Cyrillic→Svetlana invoke, Latin→Jenny invoke, keep-preferred matrix,
  male-preference reroute). Suite 13/13.

## Verification

- Live CDP: same mismatch case 718ms silence → 3881ms real playback.
- `bun run check`: 117 files / 1197 tests green (was 1193, +4).

## Files touched

- src/services/edgeTts.ts, src/services/__tests__/speechAndLanguage.test.ts

## Acceptance

- [x] Mismatch speaks (rerouted) instead of silent resolve
- [x] Silence always carries a warn reason
- [x] Full gate green
