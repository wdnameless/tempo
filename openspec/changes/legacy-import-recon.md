# Recon — AI provider settings were reverted on every launch (two defects, one symptom)

Tier T1. Files: `src/services/store.ts`, `src/services/db.ts`, `src/services/__tests__/dbAndMigrator.test.ts`.

## Symptom
«ИИ провайдер которого я добавляю не сохраняется». Live DB showed the AI keys back at their defaults (`https://api.openai.com/v1`, `gpt-4o-mini`) right after the user had set the real gateway and `gemini-3-pro-high`.

## Defect 1 — the legacy import ran on every launch
`runLegacyMigration()` imports the 0.3.x store from `%APPDATA%\com.alarmer.smart\alarmer.json` (present on this machine; carries `aiSettings: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }`). Entity tables were guarded per table, but `preferences` and `aiSettings` were re-applied unconditionally — and the function runs from `dbReady()` and `StoreService.hydrate()`, i.e. every start.

## Defect 2 — the guards read a cache that was not filled yet
`dbReady()` ran `runLegacyMigration()` **before** `initSettingsCache()`. `getPref()` reads only the in-memory cache, so on a real launch every guard saw `undefined` and the import proceeded regardless. This is why the first fix (a one-shot flag read through `getPref`) did not work in the live app: the flag was in the database, the cache was empty, and the old file won again.

Verified live on the deployed build: `db_list` showed `tempo_legacy_import_done=true`, yet a restart still produced `tempo_ai_model="gpt-4o-mini"` — the flag was written by the same cold-cache path.

## Fix
1. `dbReady()` warms the settings cache **before** the migration (`initSettingsCache()` first, then `runLegacyMigration()`), so guards see real values.
2. The migration is one-shot: `tempo_legacy_import_done` is written at the end and short-circuits the next run.
3. Both settings blocks skip any key the new build already has, so an old file can never resurrect over a newer choice.

## Acceptance check (observable)
- Change the provider/model in Settings → restart → the value is still there.
- Fresh install unchanged: with no flag and no newer values, the legacy file still moves preferences and AI settings.
- Tests: «a legacy file must not overwrite AI settings the user has since changed», «warms the settings cache before importing the legacy file» (asserts call order, fresh module registry because `dbReady` memoises), «runs the legacy import once, not on every launch».
- `bun run check` green (79 files / 824 tests).
