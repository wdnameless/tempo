# Oracle — widget-controls (blind acceptance vs manifest.md + the running artifact)

Verdict: **ACCEPT** (round 2, fresh independent pair; round 1 was REJECT on both passes)

Model: `nullform-gateway/gemini-3.8-flash-high` → flash-class → two independent blind passes; ACCEPT only
when both agree. Each round is a *pair*, a REJECT from either forces a fix round and then a **fresh pair**.
Passes were separate oracle agents, blind (forbidden to read our specs, `design.md`, `tasks.md`,
`interfaces.md`, `recon.md`, or each other), judging the **running artifact** — live Obsidian 1.13.7 over
CDP, with the user's real data — against the user's verbatim words.

## Round 1 — REJECT (both passes, same axis)

Both passes measured the widget's controls against its own frame and found them **escaping vertically**:
at 180×120 the buttons sat at y 1044…1104 against a frame ending at 1008, and at 240×160 they still
overflowed by 34 px. The schedule switch, the settings button, the resize handles and persistence all
passed in the same run, so the reject was narrow and specific.

Why my own check had passed: I measured only the left and right edges (`escapeTotal: 0`) — I fixed the axis
I had measured and never measured the second one. The user's report was horizontal clipping; the same bug
existed vertically and I had not looked.

**Fix round 1**: the widget body became a scroll container, so nothing is ever drawn outside the frame.
Tests replaced the stylesheet-text assertion with measured-box assertions.

## Round 1b — REJECT again (my own measurement, not a pass)

The scroll stopped the bleeding but the sizes were still dishonest: measured, one row of seven icons needs
~169 px and two rows ~222 px, while the minimum was 120 and the default 160. So the widget opened with its
own buttons below the fold — the user would have had to scroll to pause their own timer. That is not
"buttons fixed", it is buttons hidden.

**Fix round 2**: the body keeps the scroll as a safety net for the unforeseen (a long training label, a
future control), and the sizes now describe the content — `WIDGET_MIN_SIZE` 180×235 (two rows) and
`WIDGET_DEFAULT_SIZE` 280×240 (one row).

## Round 2 — ACCEPT (fresh pair, both agree)

Consolidated evidence, each item measured live:

| R## | Result | Evidence |
|---|---|---|
| R01 | PASS | three sizes measured — 180×235 (buttons 1744…1868 inside 1716…1896), 280×240, 640×480 — all buttons inside, `bodyScrollTop: 0`; pass B additionally swept 21 widths from 180 to 280 in 5 px steps: **0 overflows, 0 scroll** |
| R02 | PASS | seven icon buttons, each an SVG with a non-empty `aria-label` and `title` naming its action |
| R03 | PASS | the settings button opens Obsidian settings with `tempo-companion` as the active tab |
| R04 | PASS | eight handles present; a live drag on `se` resized 340×260 → 390×300, clamping at both bounds |
| R05 | PASS | a dragged size (320×250) survived a plugin reload |
| R06 | PASS | at 180 px width the seven buttons reflow to two rows with `scrollHeight == clientHeight`; a very long training label truncates without breaking the layout |
| R07 | PASS | one switch; no ring from the scheduled, the deferred or the blackout path while off |
| R08 | PASS | all 16 alarms kept identical `enabled` values before, during and after the off/on cycle |
| R09 | PASS | state visible on the widget and in the panel, and it persists across a reload |
| R10 | PASS | with the schedule off: scheduled 0, deferred 0, blackout 0 rings — while statistics and the journal keep working |
| R11 | PASS | one shared `settings.scheduleEnabled`; toggling from either surface updates the other |
| R12 | PASS | regressions clean: 13 plugin suites (150 tests) and 82 root suites (869 tests) green; ring, deferral, marking done, import/export and custom sounds intact |
| R13 | PASS | theme variables only (`--interactive-accent`, `--text-muted`, `--text-on-accent`); icons inherit the theme colour |

Restoration, verified by both passes: 16 alarms with identical enabled flags, 16 completion records,
18 journal rows, widget size `{width: 340, height: 260}`, `scheduleEnabled: true`, volume 0.15 — all the
user's own data, untouched.

## Defects found while verifying (all fixed)

1. **Controls escaped the frame vertically** (round 1). Fixed with a scroll container — but see 2.
2. **The size constants were below the content's real need**, so the widget opened with its buttons below
   the fold. Fixed by deriving the sizes from measured content: minimum 180×235, default 280×240.
3. **`normalizeSettings` dropped `widgetSize` on every load** — it rebuilt `ui` from a fixed pair of fields,
   so a resized widget lost its size at each restart. Fixed with `normalizeUiPrefs`, which carries every
   field explicitly, plus a regression test.
4. The first version of that normaliser let a half-written `{ width }` through a spread; caught by the test
   written for defect 3.

## Test gaps the passes named explicitly (honest limits, not defects)

- **`widget.test.ts` cannot see the real layout engine**: no CSS reflow, no font metrics, no partially
  wrapping flex rows. That is exactly where both geometry defects lived. Pass B compensated by sweeping 21
  widths live; the suite itself still cannot.
- `ringEngine.test.ts` cannot catch interaction with Obsidian's own timer behaviour (blackout, consumed-once)
  while the schedule is off; verified live instead — 0 rings slipped through.
- `settings.test.ts` cannot catch a corrupt or half-written `data.json` crashing the load; verified live
  (`normalizeUiPrefs` drops a partial size safely).
- **`main.ts` remains untested by unit tests** — it imports `obsidian`. The wiring of the widget callbacks,
  the resize persistence and the schedule propagation are proven by live observation only.

## Residual risks carried to the report

- Dragging the widget itself is still done by its header; only resizing uses the eight handles.
- One size for all screen resolutions: the widget keeps its pixel size if the display changes.
- The widget's position (`bottom`/`right`) is not persisted, as before.
- The schedule switch is one global flag; there is no per-weekday schedule.
