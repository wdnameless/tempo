# Proposal — Invoic-style billing core in Alarmer

## Why
User: «Проанализируй наши слабые места» + «Я хочу добавить в наш софт этот функционал» (Invoic: time-tracking that turns into money). The analysis confirmed Alarmer has the hard half built — a Rust timer that auto-logs focus sessions, weekly aggregations, a stats surface — and none of the money half: no projects, no rates, no weekly timesheet, no invoice, no billing state. This change adds exactly that money half, sized for one freelancer, with the database shaped for a team later.

## What
- **Billing domain**: clients, projects with hourly rates, members and roles (schema now, solo UI), and time entries — linked to existing focus sessions plus hand-entered rows.
- **Weekly timesheet**: who did what, billable hours and amounts, in the Stats area.
- **One-click invoice**: from a week's unbilled entries, RU + EN templates, multi-currency with amounts as entered (no rate fetching), leaving the app through OS print to PDF.
- **Lemon Squeezy**: a payment-link field on the invoice working today with a hand-pasted URL; the API client ships behind the key check with an explicit «not configured» state until the user's key arrives (blocked item, not a stub).

## Non-goals
Webhooks/server, automatic payment acceptance, Harvest import, calendar integration, resource planning, SEO/marketing. The legacy bridge (`store.ts`) is not extended. Nothing in this change alters the alarm or timer behaviour.
