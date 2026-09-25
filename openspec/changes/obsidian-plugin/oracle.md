# Oracle — obsidian-plugin (blind acceptance vs manifest.md + the running artifact)

Verdict: **ACCEPT** (round 3, fresh independent pair; rounds 1 and 2 were REJECT)

Model: `nullform-gateway/gemini-3.8-flash-high` → flash-class → two independent blind passes required;
ACCEPT only when both agree. All passes were run by separate oracle agents, blind (they were forbidden to
read our specs, `design.md`, `tasks.md`, `interfaces.md`, this file or each other's findings) and against
the **running artifact** — live Obsidian 1.13.7 over CDP/CLI, plus the real Tempo database — never against
our own spec.

Each round is a *pair* of passes; a REJECT from either forces a fix round and then a **fresh pair** — the
previous pair's ACCEPT does not carry over.

## Round 1 — REJECT (both passes), fixture-shaped root cause

Both passes independently found the same critical defect: **the shipped export wrote the wrong sound.**

`src-tauri/src/setup_export.rs` read preferences raw, but Tempo stores every preference through
`JSON.stringify`, so a string preference arrives as `"beep"` — quotes included. `is_known_sound("\"beep\"")`
failed every branch, the resolver fell through to `DEFAULT_FALLBACK_SOUND = "gentle"`, and all 16 alarms
exported as `gentle` while the app itself has always rung `beep` (R12 broken in the shipped path).

Pass B found a second, independent defect pass A missed: **`autoStart` was never read from anywhere real.**
The value lives only in the timer's own state file (`%APPDATA%/Alarmer/alarmer.json` →
`tempo_pomodoro_settings`), written by `timer.rs:428-450` and read back by `timer.rs:305-350`. The SQLite
preference it was read from does not exist, so every export carried a hardcoded `false` and the four
durations were right only by coincidence — the hardcoded fallback defaults happened to equal the user's
current values.

Why the suite was green through both: the tests wrote raw unquoted values and never touched the timer state
file. Both defects lived exactly in the gap between *what the app writes* and *what the fixture writes*.

**Fix round 1** (@fixer TempoExport): `clean_pref_string` decodes JSON-encoded preferences (the pattern
`alarm_sound.rs:359-395` already used); pomodoro settings resolve from the timer state file first, with the
SQLite preference as fallback; permanent tests added for both.

## Round 2 — REJECT (plugin pass), the clock never ran

- **Tempo side: ACCEPT.** Live probe against the real database now reports `sound=beep` on all 16 alarms,
  `pomodoro.default = "beep"`, `25/10/15/4` read from the timer file. The `sound=gentle` line is gone.
- **Plugin side: REJECT.** `grep -c "clock.tick" main.ts` → **0**. The only registered interval was the
  10-second state persistence, so `PomodoroClock` set `running`/`phaseEndsAt` and then time stopped:
  `remainingSeconds` sat at 60 across three reads 40 seconds apart, no phase completed, `onPhaseComplete`
  never fired, the end sound never played, and the journal never received a focus row (R02, R04).
  The class itself was fully correct — `__tests__/pomodoro.test.ts` drove `tick()` by hand — so the untested
  unit was the *wiring*, which is what shipped broken.

**Fix round 2** (@fixer ObsidianPlugin): `registerInterval(window.setInterval(() => this.clock.tick(), 1000))`
in `main.ts`; a test that advances phases through an interval loop instead of hand-called ticks.

## Round 3 — ACCEPT (fresh pair, agrees)

Both fresh passes ACCEPT, on evidence executed against the current tree. Pass A's first attempt died on a
gateway network error and was re-run; its replacement is the `OracleFreshA2` pass below.

Consolidated per-requirement evidence (each item observed live, commands executed):

| R## | Result | Evidence |
|---|---|---|
| R01 | PASS | `plugin id=tempo-companion` → enabled, v1.0.0; loaded with zero console errors |
| R02 | PASS | widget rendered: `FOCUS / 1 OF 4 / 25:00 / Today: 0 / Start / Skip / Reset / Alarms`; clock advanced 01:00→00:45 and phases changed focus→shortRest→longRest with the widget following |
| R03 | PASS | `clock.snapshot()` = 1500 s focus / 600 s rest from the imported 25/10/15/4 |
| R04 | PASS | `RingModal` showed time `17:00`, full label and the **376-char** note; exactly one ring per minute (single listener, one delivery at 15:40:01) |
| R05 | PASS | mute toggled `Mute → Sound Muted` with the modal still open; `#tempo-ring-done-check` closed it and wrote the row |
| R06 | PASS | alarms panel listed 16 rows with time, label, repeat, live countdown (`• in 15m`) and toggle |
| R07 | PASS | all 9 `tempo-companion:*` commands registered in `app.commands.commands` |
| R08 | PASS | `cargo test setup_export` 4 passed; document carries `format: "tempo-setup"`, `version: 1` |
| R09 | PASS | all 16 live alarms exported; AI base URL and keys excluded |
| R10 | PASS | file-picker import with `ConfirmReplaceModal`; report carries counts and skips |
| R11 | PASS | 16/16 alarms match `tempo.db` field-by-field (including `days: [3]`, `17:00`); `date` and `once` covered by tests |
| R12 | PASS | 7 profiles synthesized in `sounds.ts`; unknown profile falls back with a stated reason |
| R13 | PASS | re-import of the same file: 16 → 16 alarms, 0 duplicates; corrupt JSON rejected without mutation; source file untouched |
| R14 | PASS | scratch journal gained Dataview-readable rows; the user's real journal was never touched |
| R15 | PASS | ringing is entirely in-process (`setInterval` in Obsidian); no daemons, cron or scheduled tasks |
| R16 | PASS | `enabledPlugins.has('pomodoro-widget') === false` |
| R17 | PASS | settings tab registered with timings, audio, journal folder, import/export, last-import status |
| R18 | PASS | source and tests in `obsidian-plugin/`, built by esbuild, installed by `deploy.mjs` |
| R19 | PASS | 16 alarms and `pomodoroState` persist in `data.json` and restore on reload |
| R20 | PASS | filesystem audit: nothing written outside the plugin folder and the configured journal folder |
| R21i | PASS | export document contains no AI keys, no credentials and no user audio contents |

Gates: `bunx tsc --noEmit` exit 0 · plugin suite 42 passed / 7 files · `bun run check` 869 passed ·
`bun run test:rust` 303 passed · `main.js` 75 947 bytes, deployed copy IDENTICAL to the build.
Both passes reported the user's vault `untouched` (16 alarms, 25/10/15/4, volume 0.15, `Journal/Tempo`).

## Test gaps the passes named explicitly (honest limits, not defects)

- **`main.ts` wiring is not covered by vitest** — it imports `obsidian`, so no unit test can load it. The
  1-second clock driver and the ring subscription were verified by live observation only. This is exactly
  the seam that hid the round-2 defect, and it remains the weakest link in the suite.
- `scheduler.test.ts` cannot catch live-interval behaviour, DST jumps across system sleep, or a timezone
  mismatch between `Date` parsing and Obsidian's display.
- `importExport.test.ts` cannot catch real OS file-picker cancellation or confirmation-modal cancellation.
- `sounds.test.ts` cannot catch hardware audio absence or a muted master volume (synthesis is asserted, not
  loudness).
- `journal.test.ts` cannot catch real vault permission errors or disk-full conditions; `setup_export.rs`
  cannot catch Tauri dialog cancellation or OS write-permission errors.

## Residual risks carried to the report

- **Interval throttling in an unfocused window**: Chromium slows `setInterval`, so the countdown can jump in
  larger steps while Obsidian is in the background. The clock derives remaining time from `phaseEndsAt`
  against the wall clock rather than counting ticks, so it does not drift or stall — but a phase boundary
  may be noticed a few seconds late when the window is hidden.
- **Rings only while Obsidian runs** (R15, the user's own choice): Tempo stays the "always rings" ringer, so
  both can ring when Obsidian is open.
- `completedToday` counts plugin sessions only; it is not synchronised with Tempo's counter.
- The round-1 defects show the general pattern worth remembering: **a fixture that does not reproduce the
  app's real encoding will pass while the shipped path is wrong.** Both defects were invisible to a green
  suite and obvious the moment the real database was read.
