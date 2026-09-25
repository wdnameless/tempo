# Recon — AI provider settings were reverted on every launch

Tier T1. Root cause, with evidence.

## What the user sees
«ИИ провайдер которого я добавляю не сохраняется». In the live DB (`D:\progg\Tempo\data\tempo.db`) the AI keys are back to their defaults (`https://api.openai.com/v1`, `gpt-4o-mini`) even though the user had set the real gateway and `gemini-3-pro-high`.

## Why
`runLegacyMigration()` (`src/services/store.ts:275`) imports the pre-Tempo store from `%APPDATA%\com.alarmer.smart\alarmer.json` (present on this machine, dated to the 0.3.x app, and it carries `aiSettings: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', … }`).

Entity tables were guarded — each insert block is skipped when its table already has rows — but the two settings blocks were not:
- `preferences` → `setPref(tempo_*, v)` for **every** key, unconditionally;
- `aiSettings` → `setPref('tempo_ai_base_url' | 'tempo_ai_model' | …)`, unconditionally.

`runLegacyMigration()` runs from `StoreService.hydrate()` and from `dbReady()` — i.e. on every launch. So each start wrote the 0.3.x values over whatever the user had just chosen in Settings → AI. Confirmed in the code path and by the DB state; the migration also never recorded that it had run.

## Fix
- The import is now one-shot: a `tempo_legacy_import_done` flag is written at the end, and a set flag short-circuits before the legacy file is even read.
- Both settings blocks now skip any key that the new build has already set (`getPref(target) !== undefined`), so an old file can never resurrect over a newer choice; keys the new build has never seen still arrive.

## Acceptance check (observable)
- Change the provider/model in Settings → restart the app → the value is still there; `alarmer.json` no longer overwrites it.
- Fresh install path unchanged: with no flag and no newer values, the legacy import still moves preferences and AI settings.
- Regression tests: `dbAndMigrator.test.ts` gains «a legacy file must not overwrite AI settings the user has since changed» and «runs the legacy import once, not on every launch».
- `bun run check` green (79 files / 823 tests).
