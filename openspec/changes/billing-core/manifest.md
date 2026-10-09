# Requirements Manifest — Billing core + weaknesses analysis

Date: 2026-10-09. Lane T3. Interview: confirmed via widget (see Wave 0 answers).

| ID | Requirement | Verbatim source | Status |
|----|-------------|-----------------|--------|
| R01 | Analyse weak spots, product + technical | «Проанализируй наши слабые места» + analysis: product+tech | in-ticket |
| R02 | Add the functionality from the video | «Я хочу добавить в наш софт этот функционал https://www.youtube.com/watch?v=NKnqb4aGkSo» | in-spec |
| R03 | Time-tracking core: projects, hourly rates, weekly timesheet | suite: «Полное ядро: проекты, ставки, таймшит, счёт» | in-spec |
| R04 | One-click invoice generated from tracked time | transcript «одной кнопкой счёт выставляется» + suite answer | in-spec |
| R05 | Time source: focus sessions + manual entries | source: «Фокус-сессии + ручные записи» | in-spec |
| R06 | Invoice in RU+EN, multi-currency, no rate fetching | currency: «Мультивалютность и два языка» (amounts as entered) | in-spec |
| R07 | Team-ready schema from day one (members + rates + roles), solo UI | users: «Соло сейчас, схема с заделом на команду», team-ready: «Полная модель команды сразу» | in-spec |
| R08 | Lemon Squeezy payment links via the user's own key | pay-v1: «Я хочу использовать lemon squeezy» | placeholder |
| R09 | Explicit «not configured» UI while no Lemon Squeezy key exists — never silent | agreed at confirmation gate | in-spec |
| R10 | Invoice leaves the app via OS print to PDF | invoice-output: «Печать через ОС (print → PDF)» | in-spec |
| R11 | Explicitly OUT: webhooks/server, automatic payment acceptance, Harvest import, calendar integration, resource planning, SEO/marketing from the video | agreed at confirmation gate | dropped |
| R12 | Money math exact to the cent in the display currency | implicit requirement from «точный расчёт» in the video brief; interview rule | in-spec |
| R13 | No second billing code path: new code must not duplicate what exists (nothing billing-shaped exists — green field) | LAW 2 / BillingSurfaceMap «none exist» over invoice/billing/payment/stripe/pdf/csv | in-spec |
| R14 | Timesheet queries stay native SQL (ranged, indexed) — no full-table IPC scans | TechAuditor ceiling ≈10k rows / ~5MB / >1s freeze | in-spec |

## Status key
`placeholder` R08: blocked on the user's Lemon Squeezy account + API key (pay-accounts answer). The invoice payment-link field works with a hand-pasted URL; the API client ships behind the key check with the R09 empty state.
`dropped` R11: user's own quoted confirmation («Подтверждаю, вперёд» on the stated OUT list).

## Requirements → tickets (forward trace)
- slicing-A (backend): R03 schema (projects/clients/rates/entries/members), R05 sessions link, R07 team tables, R12 money math, R14 native queries
- slicing-B (UI): R03 timesheet view, R04 invoice + R06 RU/EN + R10 print path, R05 manual entries, R08 placeholder client + R09 empty state
- Ticket records land in `openspec/changes/billing-core/tasks.md` (Wave 2).
