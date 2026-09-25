# Oracle verdicts — alarms-overhaul (double acceptance, flash-class model)

Verdict: ACCEPT (after one REJECT round)

Model: nullform-gateway/gemini-3.8-flash-high → flash-class → two independent blind passes; ACCEPT requires both.

## Round 1 — both passes REJECT

### OverhaulOracle1 — REJECT
R01 next-ring hero ✅ (`Alarms.tsx:494-508`, test `Alarms.test.tsx:427`), R02 nearest-first + collapsed rest ✅ (`Alarms.tsx:470-476,642-673`), R03 note in full ✅ (`Alarms.tsx:583-591`), R04 history ✅ (`migrations.rs:449`, `alarmEvents.ts:49`, `AlarmCenter.tsx:216`, `StatsView.tsx:376`).
**R05 REJECT**: `resolveAlarmSound` had no runtime callsite; `AlarmCenter.tsx:157` passed `alarm.sound` raw; `sound.ts:181` mapped `'default'` → `gentle`; `alarm_sound.rs:228` did the same on the Rust path. **R06 REJECT**: the default-sound control was a non-functioning placebo.

### OverhaulOracle2 — REJECT
Same R05 verdict plus two findings the first pass missed:
- **two key vocabularies**: `sound.ts` read `alarmer_alarm_sound_${id}` / `alarmer_custom_alarm_sound` while the new module wrote `tempo_alarm_sound_override_${id}` — nothing connected them;
- **existing rows are indistinguishable**: alarms created when `'gentle'` was the hardcoded default kept `sound='gentle'`, which the editor treats as an explicit override, so a default change could never reach them;
- `AlarmCenter.test.tsx:25` mocked `'../services/sound'`, a path that does not exist, so that suite had never used its mock (stderr showed the real `SoundService` running).

Both oracles also confirmed: `bun run check` 858 passed / 81 files, `cargo test` 299 passed — the suites were green while the feature was broken, which is exactly why the acceptance had to be blind.

## Fix round (owner: @fixer FixDefaultSound)
- One canonical vocabulary: profile + override resolve through `alarmSound.ts`; volume reads `tempo_alarm_volume` with `alarmer_alarm_volume` as a read-only fallback so no setting is lost.
- One-time idempotent normalisation (`tempo_legacy_alarm_sound_normalized`, pattern copied from `tempo_legacy_import_done`) turns legacy unoverridden `gentle` rows into `default`; a row with an override is never touched. Wired into `StoreService.hydrate()`.
- `sound.ts` resolves through the single point; the Rust ringer also resolves rather than falling back to `gentle`.
- Dead mock path fixed; the regression test «rings with the app-wide default sound when the alarm carries no choice of its own» was written first, failed for the real reason, and now passes.

## Round 2 — re-verification
- `bun run check`: **861 passed / 81 files** (was 858).
- `cargo test`: **299 passed**, 0 failed.
- The regression test is red if `resolveAlarmSound` is removed from the ring path (it was red before the fix for exactly that class of reason).

Residual risks carried to the report:
- The strength A/B alternation cannot be expressed as «every second day» by the alarm model (weekdays only): A is pinned to Mon/Fri, B to Wed, with `--flip` for the next week.
- `missed` is recorded when the app is opened, so a day the app was never launched shows no miss.
