# Recon — Billing core (projects, rates, timesheet, invoice)

Worktree-isolated slices. Scout claims spot-checked: `SettingsView.tsx` is 1996 lines (largest), schema latest is v7 (`migrations.rs:6`), no billing code exists (`invoice|stripe|lemon` greps empty in `src/`, `src-tauri/src/`).

## Files touched
- Slice `billing-backend` (worktree `.worktrees/billing-backend`): `src-tauri/src/storage/{schema.rs,migrations.rs,repo.rs}` (migration 0008: clients/projects/rates/timesheet-entries/members + ranged SQL), `src/services/billing.ts` (new: aggregates + invoice builder + money math), `src/services/db.ts` (`Table` + `VALID_TABLES` entries).
- Slice `billing-ui` (worktree `.worktrees/billing-ui`): `src/components/StatsView.tsx` (new Billing section host) + new `src/components/Billing*.tsx`, `src/services/i18n.ts` (RU/EN invoice labels), print stylesheet.

## Key facts the build must respect
- New tables: entries in `schema.rs` SCHEMAS, `repo.rs` TableSql + `get_table_sql`, migration v8 + `SCHEMA_VERSION_LATEST`, `db.ts` Table + VALID_TABLES. Trap: `row_to_json` uses positional `row.get_ref(i)` bound to SELECT column order — drift silently corrupts.
- No parametrized SQL date/project queries over IPC exist today; timesheets must add `WHERE started_at BETWEEN ? AND ? AND project_id = ?` natively — do NOT ship all rows to JS (`listSessions().all()` already full-scans; ceiling ≈10k rows / ~5MB IPC / >1s UI freeze).
- 250ms Rust tick + 1Hz `timer://tick` to 5 React subscribers + 60fps WinterCanvas rAF: do not add subscribers that re-render on tick.
- Zero coverage today: `services/timer.ts`, `services/settings.ts`, `services/session.ts`, SQL range/project aggregation — new code cannot lean on them being tested.

## Acceptance check (observable)
- `bun run check` and `cargo test` green; the manifest R## rows verified in the real app via `scripts/app-qa.mjs` + `scripts/cdp.mjs` (per the standing rule: UI/behaviour only in the app, on an allocated port).
