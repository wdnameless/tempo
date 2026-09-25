# Oracle — plugin-ui (blind acceptance vs manifest.md + the running artifact)

Verdict: **ACCEPT** (round 2, fresh independent pair; round 1 was REJECT)

Model: `nullform-gateway/gemini-3.8-flash-high` → flash-class → two independent blind passes; ACCEPT only
when both agree. Every pass was a separate oracle agent, blind (forbidden to read our specs, `design.md`,
`tasks.md`, `interfaces.md`, this file, or each other's findings) and judging the **running artifact** —
live Obsidian 1.13.7 over CDP, plus the plugin's real `data.json` — against the user's verbatim words.

A REJECT from either pass forces a fix round and then a **fresh pair**; the previous pair's ACCEPT does not
carry over.

## Round 1 — REJECT (both passes, independent findings)

**Pass A** found two missing entry points and one cosmetic defect:
- **R08** — the alarm editor had no way to hear the sound before saving (`editor.ts` built the sound
  `<select>` with no preview control), while the settings tab had one. The user asked to *make* custom
  sounds; being unable to hear one where you choose it is half the feature.
- **R13** — the floating widget could not reach the statistics (`widget.ts` had only `onToggleAlarms`).
- `alarmsPanel.ts` never called `renderList()` on first paint, so the panel was blank for a second.

**Pass B**, attacking the same artifact from a different angle, found a defect pass A missed entirely and
which neither we nor pass A had seen because both only created `daily` alarms:

- **CRITICAL, R01/R02** — choosing «интервал» in the editor displayed `30` and `09:00`–`18:00`, but the
  draft behind those fields stayed `null`, so Save refused with `Invalid intervalMinutes "null"`. The
  validation was correct; the *form* never seeded its state when the repeat kind changed. The interval
  repeat — the one kind the user's own alarms actually use — was unreachable from the editor.
- **R06** — the editor could not assign a vault audio file at all, so the file half of "custom sounds" was
  only reachable through the player API, not through the UI.

Pass B's structural note is the useful part: `editor.test.ts` hand-built drafts and validated them, so it
tested `validateAlarmDraft` and never the modal's own DOM state. The gap and the defect were the same thing.

## Fix round (owner: @fixer EditorAndSnooze)
- Repeat-kind switching seeds the draft with the values currently displayed, for all five kinds, with the
  invariant *"switch the kind, press Save without touching anything, and it must succeed with exactly the
  values that were on screen"*. Tests now drive the modal's own `select` through a change event for each
  kind instead of hand-building drafts.
- Sound preview button in the editor, playing through the injected `SoundPlayer` (profile, `melody:<id>`
  and vault file), stopping on a second press and on close, reporting the fallback reason.
- Vault file assignment (path input plus a picker over `app.vault.getFiles()` filtered by audio extension).
- Panel renders on first paint and re-reads the live list through `getAlarms`, so a new alarm appears
  without reopening it.
- Widget gained an optional `onOpenStats` and a statistics control.

## Round 2 — ACCEPT (fresh pair, agrees)

Both fresh passes ACCEPT, on evidence executed against the current tree.

| R## | Result | Evidence |
|---|---|---|
| R01 | PASS | live `EditorModal` created and saved an alarm; fields mapped into `settings.alarms` |
| R02 | PASS | all five kinds switched **and saved without touching a field** — `once`, `daily (days:[])`, `days (days:[5])`, `date (2026-09-25)`, `interval (30 min, 09:00–18:00)` |
| R03 | PASS | panel shows `Создать` in the header and 16 `Изменить` buttons across the rows, rendered on first paint |
| R04 | PASS | live `+5` stopped the sound, closed the modal, set a 5-minute target, **suppressed the scheduled minute and rang at the target** |
| R05 | PASS | row-level snooze set the target and rendered `• Snoozed: 5m left` live |
| R06 | PASS | a real vault file (`Recording …m4a`) was selected in the editor, stored as `alarm.sound`, and played: `{playedProfile: 'file', fallback: false}` |
| R07 | PASS | a user melody played through the same player: `{playedProfile: 'My Test Chime', fallback: false}` |
| R08 | PASS | preview toggled `Preview → Stop` (`.is-playing`, `soundPlayer.playing === true`) and stopped on the second press |
| R09 | PASS | a missing file and a missing melody each fell back **with a stated reason**, never silence |
| R10 | PASS | statistics modal rendered the streak card, three period cards and the 7-day strip |
| R11 | PASS | statistics recorded into `data.json` and functional with the journal redirected away |
| R12 | PASS | a completed phase and a checked «Сделал» both moved the numbers immediately, no restart |
| R13 | PASS | statistics reachable from the palette command, the widget button and the panel button |
| R14 | PASS | import replaced the alarms while leaving `stats` and `customSounds` intact |
| R15 | PASS | Cancel closed the editor with alarms and statistics byte-identical |
| R16 | PASS | every new string present in both RU and EN |
| R17 | PASS | writes confined to the plugin's `data.json` and the configured journal folder; the real journal's mtime untouched |
| R18 | PASS | 86 plugin tests green; pomodoro, ring engine, panel and widget functional live |

Restoration, reported by both passes: 16 alarms before → 16 after (every temporary alarm deleted), the
journal file byte-identical (pass B recorded its SHA-1), volume back to `0.15`, `journalFolder` back to
`Journal/Tempo`, timings 25/10/15/4, statistics empty, zero modals left open.

## Test gaps the passes named explicitly (honest limits, not defects)

- **`main.ts` wiring still has no unit test** — it imports `obsidian` and cannot be loaded by vitest. The
  editor's preview-player injection, the panel's `getAlarms` accessor, the widget's stats callback and the
  ring→stats hooks are proven by live observation only. This is the same seam that hid the round-1 defect.
- `ringEngine.test.ts` cannot see the ring modal's dismissal or the `+5` button; only the engine state.
- The panel and the widget have no vitest suites at all; their behaviour lives in the live checks.
- `settings` loading of a pre-`stats` `data.json` is proven live (`normalizeSettings` backfills) but has no
  dedicated regression test of its own.
- Real OS file-picker cancellation, hardware audio absence and vault permission errors remain unverifiable
  in this harness.

## Residual risks carried to the report

- **Interval throttling in an unfocused window**: Chromium slows `setInterval`, so a phase boundary may be
  noticed a few seconds late while Obsidian is in the background. The clock derives its remaining time from
  `phaseEndsAt`, so it does not drift, and a tick gap now runs the missed-alarm path instead of losing the
  ring silently — but the ring itself is not instant while the window is hidden.
- **Statistics and `completedToday` are the plugin's own counters**, not synchronised with Tempo's.
- **Deferral is session state**: restarting Obsidian clears it, matching how Tempo's scheduler treats snooze.
- The round-1 defects repeat the lesson from the previous change: a suite that exercises the *pure function*
  while the *form* or the *wiring* is what ships broken will stay green through both.
