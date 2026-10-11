# Billing and Time Tracking

## What this section does
- Client directory and associated projects.
- Hourly billing rates in integer cents (`rate_cents`) and currencies (EUR, USD, RUB).
- Timesheet: manual time entries and logged intervals.
- Classification into billable (`billable`) and non-billable hours.
- Invoice generation across date ranges with line item breakdowns.
- Payment links and Lemon Squeezy integration.

## Typical tasks
1. Add client and project: open Projects, create client, then add project with rate.
2. Log time: click "Add entry" in timesheet, pick project, set duration and billable flag.
3. Generate invoice: select project and date range, click "Generate invoice".
4. Set payment link: provide default payment URL or configure Lemon Squeezy key.
5. Export invoice: copy draft details in Russian or English.

## Hotkeys
- No dedicated shortcut for billing.

## Limitations
- Currency values are stored strictly as integer cents to avoid rounding drift.
- Deleting clients, projects, or invoices is irreversible.
