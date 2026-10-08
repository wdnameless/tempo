# Oracle — ai-schedule-intake (blind acceptance vs manifest.md + running artifact)

Verdict: **ACCEPT** (single independent pass, read-only, no defects found)

Model: 'nullform-gateway/gemini-3-8-flash-high' + [...]
agent: IntakeOracle, duration 2m31s.

## Evidence (measured, not claimed)

1. `obsidian-plugin/`: `npm run typecheck` exit 0; `npx vitest run` — 16 files /
   218 tests passed (baseline was 14/195); `node esbuild.config.mjs production` exit 0.
2. `node .tmp/bundle-intake-smoke.cjs` (built `main.js` + stub): `hasIntake: true`,
   drafts `["07:00 Зарядка [once]", "21:00 Отбой [once]"]`,
   `alarmsTouchedByParse: false`, `createdCount: 2` — exit 0.
3. `cmp obsidian-plugin/main.js` vs vault bundle — identical (0 bytes difference).
4. Vault `data.json`: `alarms: 16`, `stats.done: 113` — alarms unchanged; the done
   growth 19 → 113 is user activity over 2 weeks (first record 2026-09-25,
   retention 400, today +1), not test mutation — oracle never wrote to the vault.
5. `grep 08:00 src/aiIntake.ts` — only comments (lines 365, 410);
   `parseModelJson` skips invalid/missing times, `validateAlarmDraft` (line 509)
   is the single validation gate.

## Mapping

- R02 (paste plan → BYOK model → alarms): PROVEN.
- R04 (lives in Obsidian plugin; alarms untouched until Create): PROVEN.
- R06 (offline parser without key): PROVEN.

DEFECTS: none.
