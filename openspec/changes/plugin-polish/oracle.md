# Oracle — plugin-polish (blind acceptance vs manifest.md + the running artifact)

Verdict: **ACCEPT** (both independent passes agree, no defects)

Model: `nullform-gateway/gemini-3.8-flash-high` → flash-class → two independent blind passes; ACCEPT only
when both agree. The passes were separate oracle agents, blind (forbidden to read our specs, `design.md`,
`tasks.md`, `interfaces.md`, `recon.md`, or each other), judging the **running artifact** — live Obsidian
1.13.7 over CDP, with the user's real vault — against the user's verbatim words.

## Evidence

| R## | Result | Evidence |
|---|---|---|
| R01 | PASS | tabs are `Timings, Audio, Journal, Statistics`; Audio renders the profile picker, the volume, the vault file (`0. Files/tick.mp3`) and the melodies, each with a preview |
| R02 | PASS | no Custom Sounds tab exists, and its contents are all reachable inside Audio |
| R03 | PASS | the editor has exactly **one** `select.tempo-ed-sound-select` with 12 entries — default, seven profiles and **four vault files**; `.tempo-ed-file-select` is gone |
| R04 | PASS | the "same as in settings" button moved the select from `default` to `0. Files/tick.mp3` and the saved alarm **persisted** that sound |
| R05 | PASS | the row renders `• 📁 File: 0. Files/tick.mp3`, distinguishing a file from a profile |
| R06 | PASS | the hint reads `focus 25 → rest 10, long 15 after every 4` |
| R07 | PASS | four presets (`25/5/15 ×4`, `50/10/20 ×4`, `15/3/10 ×4`, `45/15/30 ×3`); applying 50/10/20 set the fields, and a following manual edit to 45 stuck and updated the hint |
| R08 | PASS | measured while running: `remaining 57 → ringOffset 83.56`, then `53 → 77.7` — the ring tracks the phase |
| R09 | PASS | the SVG class changes per phase (`-focus`, `-short-rest`, `-long-rest`) with the digits still readable |
| R10 | PASS | sand measured while running: `0.95` (top height 9.5) then `0.8833` (8.83) — it drains across the phase |
| R11 | PASS | pause froze both (`0.8833 / 77.7` twice, identical); idle sits at `1.0` (height 10); a phase change adds `is-flipped` and `data-flipped="true"` |
| R12 | PASS | styles use theme variables only (`--interactive-accent`, `--text-muted`, `--background-secondary`) |
| R13 | PASS | schedule toggled `true → false → true`, the widget fitted its frame at 340×260 (`scroll 338×258`), the export schema holds `tempo-setup` with 16 alarms, and a 10-minute deferral still works |

Restoration reported by both passes: 16 alarms, 17 completion records, 20 journal rows (the user's own),
widget size `{340, 260}`, `scheduleEnabled: true`, timings back to 25/10/15/4. Pass A created and deleted its
test alarm (16 → 17 → 16). Pass B left the widget size at `{284, 448}`; I restored the user's `{340, 260}` and
verified it in the running widget.

## Defects found while verifying (fixed before acceptance)

1. **The ring and hourglass crashed the entire plugin on load.** Obsidian's `createSvg` feeds `cls` to
   `classList.add`, which rejects a token containing a space — and every call site passed two classes
   (`'tempo-widget-ring tempo-widget-ring-focus'`). The exception escaped the widget constructor, so
   `onload` died partway: `settings`, `clock` and `ringEngine` existed while `widget` did not, **no command
   was registered**, and the only visible symptom was `Cannot read properties of undefined (reading 'unmount')`
   from `onunload`. The test double accepted the spaced string, which is why 150 tests stayed green.
2. **The same class of bug existed a second time.** After the mock was made to throw as Obsidian does, it
   immediately flagged another call site passing a spaced class through `createEl`.
3. My own SVG regression test initially failed because the double exposes `addClass` rather than `classList`;
   the helper now accepts either.

The lesson is the one this project keeps repeating: the mock was more forgiving than the platform, so the
suite could not see the crash. Making the double strict was the fix that mattered — it found a second
instance on its own.

## Test gaps the passes named explicitly (honest limits, not defects)

- `widget.test.ts` cannot see real layout or the real `createSvg`; the crash above lived exactly there.
  Pass B compensated by measuring rectangles live at the minimum size.
- `progressRing.test.ts` is pure arithmetic; the rendered SVG values were verified live (`stroke-dashoffset`,
  sand heights, the flip attribute).
- `editor.test.ts` cannot mount the real Obsidian modal; the single-select behaviour and the "same as in
  settings" button were verified live.
- **`main.ts` still has no unit test** — it imports `obsidian`. The wiring of the new editor options and the
  vault file listing is proven by live observation only.

## Residual risks carried to the report

- A preset is a starting point, not a mode: a following manual edit wins, which is intended but means the
  settings do not record "which preset is active".
- The hourglass and ring are drawn once per clock tick (1 s), so the sand moves in visible steps rather than
  continuously — a deliberate trade for keeping one source of time.
- The sound format (`beep` | `melody:<id>` | path) is unchanged, so an alarm exported before this change
  resolves exactly as it did.
