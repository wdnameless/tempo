# Tasks — billing-core

Backend slice (`feat/billing-backend`): schema + services. No UI.
- [ ] B1. Migration 0008 + schema: `clients`, `projects`, `rates`, `time_entries`, `members`, team roles; wire `SCHEMAS`, `TableSql` + `get_table_sql`, `SCHEMA_VERSION_LATEST`, `db.ts` `Table` + `VALID_TABLES`. R03, R07, R14
- [ ] B2. Native ranged queries over IPC: entries by project + week (`WHERE started_at BETWEEN ? AND ? AND project_id = ?`), unbilled entries; Rust + TS tests. Traps: keep `row_to_json` positional order in lockstep with SELECT. R14, R03
- [ ] B3. `src/services/billing.ts`: line-item aggregation (hours × rate), invoice builder, money math exact to the cent in the display currency, Lemon Squeezy link field + key-checked placeholder client. TS tests including non-round amounts. R04, R06, R08, R09, R12
- [ ] B4. Link focus sessions to entries (session id reference) + hand-entry CRUD service. R05

UI slice (`feat/billing-ui`), blocked-by: B1 (schema), B3 (builder signatures). No Rust.
- [ ] U1. Billing section in Stats area: weekly timesheet grid (billable toggle per row), manual entry add/edit/delete. R03, R05
- [ ] U2. Invoice view: RU + EN templates, multi-currency labels, rendered through an OS-print path; «Generate from this week» wired to the builder. R04, R06, R10
- [ ] U3. Lemon Squeezy key field (Settings) + status UI: pasted link field works now; without a key the surface says «not configured» and never fails silently. R08, R09
- [ ] U4. i18n keys for all new RU+EN strings; no hardcoded currency/date words. R06

Integration (orchestrator, after both slices land).
- [ ] I1. Merge both branches, run `bun run check` + `cargo test`, exercise the loop in the real app (scripts/app-qa.mjs + scripts/cdp.mjs): track focus → timesheet → invoice → print path. R02, R13
