# Oracle — plugin-ux (blind acceptance vs manifest.md + the running artifact)

Verdict: **ACCEPT** (fresh independent pair, both passes agree)

Model: `nullform-gateway/gemini-3.8-flash-high` → flash-class → two independent blind passes required.
Every pass was a separate oracle agent, blind (forbidden to read our specs, `design.md`, `tasks.md`,
`interfaces.md`, `recon.md`, or each other's findings) and judging the **running artifact** — live Obsidian
1.13.7 over CDP, plus the user's real `data.json` and journal — against the user's verbatim words.

## Round 1 — both passes ACCEPT

| R## | Result | Evidence |
|---|---|---|
| R01 | PASS | panel partitions ahead-today (21:45) first, passed-today (00:45 … 20:15) next, the rest in day-part groups |
| R02 | PASS | a row's note renders multi-line (33.6px) and expands to 84px through its toggle (`Развернуть` → `Свернуть`) |
| R03 | PASS | `Waiting` / `Passed` / `Done` badges visible on the rows themselves |
| R04 | PASS | pressing done on a row took `stats.done` 5 → 6 **and** appended the matching journal row |
| R05 | PASS | done worked on a future alarm (23:30) and on a passed one (11:15) |
| R06 | PASS | unmark took the record 6 → 5 and the journal back to exactly 5 rows (SHA-256 restored) |
| R07 | PASS | collapsing a group persists into `settings.ui.collapsedGroups` across close/reopen |
| R08 | PASS | header shows `done 2 of 15` and `remaining: 13` |
| R09 | PASS | five settings tabs; switching persists `ui.settingsTab` |
| R10 | PASS | all four actions (Create alarm, Open statistics, Export, Import) present on the settings header |
| R11 | PASS | live hint `focus 25 → rest 10, long 15 after every 4`, with bounded inputs (10–120, 1–30, 5–60, 1–12) |
| R12 | PASS | widget reads `21:45 Сет на стуле (Осанка и кровоток) · done 2 of 15` |
| R13 | PASS | statistics shows the 7-day per-alarm block with counts (4 and 1) and the day dots |
| R14 | PASS | theme variables only (`--background-secondary`, `--interactive-accent`, `--text-normal`); all 13 suites green |
| R15 | PASS | editor opens, `ringEngine.due()` resolves and handles snooze, the custom sound path still resolves 300 930 bytes |

Both passes reported the user's data restored exactly: 16 alarms, 5 journal rows, 5 completion records,
volume `0.15`, timings `25/10/15/4`, `Journal/Tempo`; pass B recorded the journal's SHA-256 before and after
as identical.

## Defects found during verification (all fixed before acceptance)

These were caught by live checks, not by the blind passes — which is itself the point of the record:

1. **The alarms panel had no way to close it.** `Modal` only renders a close button when a title is set, and
   the panel set none — so the screen the user now enters most often could only be left with `Esc`. Fixed by
   setting the title plus an explicit close control, with a test asserting the affordance exists.
2. **My own interval threw on its first tick.** I registered the 30-second `refreshTrainingInfo()` interval
   *above* the widget construction in `main.ts`; the first tick read `this.widget` while it was still
   `undefined`, the exception escaped `onload`, and afterwards **every modal refused to open** (the editor,
   the statistics screen, the panel). This is exactly the `main.ts` seam no unit test can reach — the same
   seam that hid a defect in the previous change. Fixed by moving the interval below the widget construction,
   with a comment stating why the order matters.
3. **Two implementations of journal removal.** `journal.ts` ended up with a free `removeAlarmDone(path, …)`
   built on Node `fs` *and* a class method going through the vault adapter. The free one can never work in
   Obsidian (the path is vault-relative and the vault lives behind the adapter), yet it had its own passing
   test. Removed; the adapter-free logic that is actually worth testing stayed as
   `removeJournalRowContent`, and the tests now drive that instead of a disk.

Also removed while here: a duplicated `getVaultBasePath` helper in three files (one pure function now) and a
stray `instanceof FileSystemAdapter` that broke under test doubles.

## Test gaps the passes named explicitly (honest limits, not defects)

- `alarmsPanel.test.ts` runs against a mock DOM that ignores CSS and events — the night-hours ordering
  (22:00–02:00) was verified live with 00:45 and 23:30, not in the suite.
- `journal.test.ts` uses an in-memory adapter, so the real vault's write and unmark were proven live.
- `settings.test.ts` has no real tab lifecycle; repeated switching and persistence were checked in Obsidian.
- `widget.test.ts` runs without layout mount; the widget's line was checked live against the panel's numbers.
- `stats.test.ts` is pure arithmetic; the rendered grid, streak card and breakdown were checked live.
- **`main.ts` still has no unit test** — it imports `obsidian` and cannot load under vitest. The clock driver,
  the ring subscriptions and the new wiring (mark/unmark, the progress function, the widget refresh, the
  settings actions) are proven by live observation only. Defect 2 above came from precisely this gap.

## Residual risks carried to the report

- Day-part boundaries are fixed constants (morning 05–11, day 12–16, evening 17–21, night 22–04); a changed
  daily rhythm means editing them in code.
- Marking from the list writes the journal through the vault adapter: if the journal folder is unavailable the
  statistics still record while the journal row does not, and the existing notice reports it — the same
  behaviour the ring screen already had.
- The progress number counts only enabled alarms, which is deliberate (a switched-off alarm is not "due
  today"), but it means switching an alarm off changes the denominator.
