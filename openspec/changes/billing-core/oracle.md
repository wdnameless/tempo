# Oracle — billing-core (double acceptance, flash model)

Verdict: ACCEPT ×2 (passes: `OracleBackend`, `OracleUI`). Resolved oracle model: `nullform-gateway/gemini-3.8-flash-high` (flash-class → double acceptance required, both passes ran).

## Pass 1 — backend slice (`feat/billing-backend`, commit 1b3e56c)
- R03/R07 PROVEN: migration 0008 (`migrations.rs:360/388`), tables incl. members/rates/roles; executed: `cargo test --manifest-path src-tauri/Cargo.toml storage` → 46 passed, 0 failed.
- R12 PROVEN: integer-cents aggregator (`billing.ts:151`); executed: `bun x vitest run src/services/__tests__/billing.test.ts` → 5/5, incl. non-round case 2.5h × €33.33 = 8333 cents (`billing.test.ts:173`).
- R14 PROVEN: native ranged queries (`repo.rs:185`); positional-mapping lock test (`repo.rs:1938`).
- Lemon placeholder: throws `LemonSqueezyNotConfigured` without a key; no silent stub on the path.

## Pass 2 — UI slice (`feat/billing-ui`)
- R03/R05 PROVEN: billable toggle recomputes totals (`BillingTimesheet.tsx:109`, `Billing.test.tsx:84`); entry dialog saves `TimeEntryInput` (`BillingTimesheet.tsx:170`).
- R04 PROVEN: «Generate from this week» flows draft into `InvoiceView` (`BillingTimesheet.tsx:179`, `Billing.test.tsx:327`).
- R06 PROVEN: RU and EN templates, zero leak (`BillingInvoiceView.tsx:21`, `Billing.test.tsx:173/195/216`).
- R08/R09 PROVEN: key + pasted URL fields (`BillingLemonStatus.tsx:63`); not-configured renders, no Lemon call attempted (`Billing.test.tsx:265`).
- R10 PROVEN: `window.print()` + `@media print` (`BillingInvoiceView.tsx:43`, `Billing.test.tsx:234`).
- R13 PROVEN: `store.ts` untouched, no webhooks/autopay/marketing code.
- Executed: billing suites 22/22 pass.

## Post-acceptance fixes (own findings, verified by me, not the oracle)
- Billing section was hidden behind StatsView's empty-state early return on a fresh DB — fixed and re-verified in the live app (section mounts, totals €0.00).
- No reachable UI existed to create projects/clients/rates (entry dialog took free text) — added `BillingProjects.tsx` + project picker, executed live: project «Acme site / Acme / 100 EUR» created, entry 2.50h saved, invoice generated at €250.00, RU template renders, «Mark as invoiced» completes.
- Final `bun run check` on master: 891/893 pass. The 2 failures are pre-existing `CalendarView.test.tsx` cases that fail identically on clean `e87d007` (verified in a scratch worktree, since removed) and are outside this change's zones — reported, not touched.

## Integration verdict
The published seams (`weekTimesheet`, `invoiceFromWeek`, `markInvoiced`, `addTimeEntry`, `setEntryBillable`, `lemonConfigured`, `createPaymentLink`) are the ones the UI consumes, verified by the live end-to-end loop. Program ACCEPT.
