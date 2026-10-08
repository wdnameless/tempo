# Recon — plugin hardening (journal-stats atomicity + persisted ring dedup)

## Touched

- `src/completion.ts` (new): `completeWithJournal` — journal-first, stats
  untouched on journal failure; no obsidian imports.
- `main.ts`: 3 completion sites rewired (phase/done/list collapsed to
  `recordSession` + `recordDone`); `hydrateLastRung` + `onLastRungChanged`
  wired before `ringEngine.start()`.
- `src/ringEngine.ts`: `hydrateLastRung`/`serializeLastRung`/`prune(48h)`/
  `onLastRungChanged` hook; both `lastRungMinute.set` sites via `recordRung`.
- `src/settings.ts`: optional `lastRung?: Record<string,string>`, normalized
  (plain object, string values, cap 500).
- `src/i18n.ts`: `completionJournalFailed` ru+en.
- Tests: `__tests__/completion.test.ts` (new), `ringEngine.test.ts` appended.

## Acceptance check (executed)

- `tsc --noEmit` clean; `vitest` 218 → 229 green; `esbuild production` green.
- Bundle smoke on built `main.js`: journal-fail → stats untouched + Notice;
  journal-disabled → stats applied; reload same minute → 0 re-rings.
- Vault bundle identical after deploy; vault `data.json` untouched
  (alarms 16, done 114 = user activity).
