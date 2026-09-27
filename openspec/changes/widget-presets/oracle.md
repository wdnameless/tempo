# Oracle — widget-presets (blind acceptance vs manifest.md + the running artifact)

Verdict: **ACCEPT** (round 2, fresh independent pair; round 1 was REJECT from one pass and ACCEPT from the
other, which forces a fix round and then a fresh pair)

Model: `nullform-gateway/gemini-3.8-flash-high` → flash-class → two independent blind passes; ACCEPT only
when both agree. Passes were separate oracle agents, blind (forbidden to read our specs, `design.md`,
`tasks.md`, `interfaces.md`, `recon.md`, or each other), judging the **running artifact** — live Obsidian
1.13.7 over CDP with the user's real vault — against the user's verbatim words.

## Round 1 — split verdict (one ACCEPT, one REJECT) → fix round

Pass A accepted; it read the clock's internal snapshot, which was correct. Pass B rejected on the surface the
user actually looks at, and its reproducer held:

- **R05 REJECT — a preset never reached the widget.** Live: with the clock idle at `25:00`, pressing `50/10`
  changed the settings and the clock (`totalSeconds 1500 → 3000`) while `.tempo-widget-time` stayed
  **`25:00`**. Cause: `PomodoroClock.updateConfig` wrote the new durations and notified no subscribers, so the
  widget, ring and sand kept the previous values until the next tick or a restart. The user's complaint was
  "pomodoro settings on the widget screen" — a preset that appears to do nothing is exactly that complaint
  unaddressed.
- **A second, quieter defect in the same method**: applying a preset *mid-phase* rewrote that phase's total
  (`1500 → 3000` with 24 minutes still remaining), which would have thrown the progress ring from 0 % to 50 %
  in the middle of a phase.

My own measurement reproduced both before the fix: `digits: "25:00"` after the press, and
`total: 3000, remaining: 3000` on an idle clock that should have shown 50 minutes only after the phase
restarted.

### Fix round (myself, in `src/pomodoro.ts` — the orchestrator's area)
- `updateConfig` notifies its subscribers, so the digits, ring and sand follow a preset immediately.
- A running phase remembers the total it started with (`phaseTotalForRunningPhase`), set when a phase starts
  and cleared when it ends, so a config change applies to the **next** phase. A mid-phase change keeps
  `totalSeconds` and the countdown intact.
- Three regression tests added; **two of them are red on the previous code** (verified by stashing the source
  and re-running), which is what makes them a guard rather than decoration.

## Round 2 — ACCEPT (fresh pair, both agree)

| R## | Result | Evidence |
|---|---|---|
| R01 | PASS | the Audio dropdown and the editor's dropdown both offer **12** options — default, 7 profiles, 4 vault files; pass C re-checked the counts match exactly |
| R02 | PASS | `playAlarm('default')` with the configured file returned `{playedProfile: "file", fallback: false}`; a second, different configured file behaved the same |
| R03 | PASS | a missing default fell back to `beep` with its reason (`Audio file not found or empty: "…"`), and the settings row shows a warning rather than staying silent |
| R04 | PASS | the widget renders four preset buttons — `25/5`, `50/10`, `15/3`, `45/15` |
| R05 | PASS | **idle**: pressing `50/10` moved `.tempo-widget-time` from `25:00` to `50:00` with no settings screen. **Mid-phase**: at ~35 s in, digits kept counting down (`49:51 → 49:18`) with `totalSeconds` staying `3000` — no stretch, no ring jump (pass A measured offsets `86.14 → 86.09 → 85.91 → 85.73`) |
| R06 | PASS | a manual edit after a preset stuck (`focusMin 42` persisted, digits became `42:00`) and the other fields kept the preset's values |
| R07 | PASS | all 11 buttons inside the frame at the minimum (180×260), the default (280×260) and 340×260, with 0 px overflow |
| R08 | PASS | ring, hourglass (sand at the top when idle), schedule switch (`true → false → true`), deferral, marking done and import/export all behaved |
| R09 | PASS | theme variables only; the pass listed the ones in use |

Restoration, reported by both passes: 16 alarms, widget size `{340, 260}`, `scheduleEnabled: true`, timings
25/10/15/4, `defaultAlarmSound` `"0. Files/tick.mp3"`, no temporary alarms left, no modals open.

**Note on the completion counts.** My earlier reads showed 17 completion records and 20 journal rows; they
now read **19 and 24**. Every pass that marked something reported restoring it exactly, and the newer entries
are the user's own training alarms (the same chair sets that fire through the day) — the user has been
marking them, as they did at 11:17. I did **not** delete them: they are real history, and the honest position
is that I cannot attribute every record between the passes with certainty. Nothing here indicates a plugin
defect; the counts are the user's data.

## Defects found and fixed

1. **The presets row broke the widget's minimum size** — measured: at 180×235 the eleventh button sat 41 px
   outside the frame, because the minimum had been sized for seven controls before the presets existed. The
   minimum is now 180×260, derived from measured content (238 px + padding), and the geometry test asserts on
   **every** button in the widget rather than only the controls row.
2. **`updateConfig` did not notify subscribers** — a preset never reached the widget (round 1, R05).
3. **A preset stretched a running phase** — the phase's total was rewritten mid-countdown.

## Test gaps the passes named (honest limits)

- `widget.test.ts` cannot see real layout or a real `createSvg`; both the geometry break and an earlier
  plugin-killing crash lived exactly there. Passes compensated with live rectangle measurements.
- `pomodoro.test.ts` cannot see the rendered digits. The stale-widget defect was invisible to it until the
  regression tests above were written; the pass's advice — check the pixels, not only the snapshot — is
  recorded here because it caught what the suite missed.
- **`main.ts` still has no unit test** (it imports `obsidian`); the preset wiring and the vault-file listing
  are proven by live observation only.

## Residual risks

- The hourglass and ring still update once per second, so the sand moves in steps — one source of time, by
  design.
- A preset is values, not a named mode: the settings do not record which preset is "active".
- Two oracle attempts were lost to time limits (one aborted at 30 minutes, one vanished without output); the
  accepted pair is the deep pass A plus the time-boxed pass C.
