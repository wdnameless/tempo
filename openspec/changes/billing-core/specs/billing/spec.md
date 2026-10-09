# Spec delta — billing core

## ADDED Requirements

### Requirement: Projects with hourly rates
The app MUST let the user define projects with a client, an hourly rate and a currency. R03, R06.

#### Scenario: Create a project
- **WHEN** the user creates project «Acme site» for client «Acme» at 100 EUR/hour
- **THEN** the project persists and its rate is used for all subsequent line items.

### Requirement: Time entries from focus sessions and manual rows
Billable time MUST come from two sources: focus sessions attributed to a project, and hand-entered rows. R05.

#### Scenario: Focus session becomes billable
- **WHEN** a focus session ends and its project is set
- **THEN** the time appears in that week's timesheet with the project's rate applied.

#### Scenario: Manual entry
- **WHEN** the user adds «2h 30m, Acme site, 2026-10-07»
- **THEN** it appears in the same timesheet, editable and deletable.

### Requirement: Weekly timesheet
The app MUST show a weekly tabular timesheet: entries grouped by day/project with hours and amounts, and a per-row billable toggle. R03.

#### Scenario: Week review
- **WHEN** the user opens the timesheet for a week with mixed billable and non-billable rows
- **THEN** totals reflect only billable rows, and toggling a row updates totals immediately.

### Requirement: One-click invoice
One action MUST build an invoice from a week's unbilled entries with correct per-line and total amounts. R04, R12.

#### Scenario: Generate invoice
- **WHEN** the week holds 3 unbilled entries totalling 7.5 hours at 100 EUR/hour
- **THEN** the invoice shows each line and a 750.00 EUR total, exact to the cent.

### Requirement: Invoice output and languages
The invoice MUST render in RU and EN with the chosen currency, and leave the app through the OS print path as PDF. R06, R10.

#### Scenario: RU invoice to PDF
- **WHEN** the user picks RU, RUB, prints the invoice
- **THEN** the printed document carries RU labels, RUB amounts, and no English leak.

### Requirement: Lemon Squeezy payment link (placeholder until key)
The invoice MUST carry a payment-link field that works with a pasted URL today; the API client MUST stay behind the user's key and the UI MUST say «not configured» rather than fail silently. R08, R09.

#### Scenario: No key configured
- **WHEN** no Lemon Squeezy key is stored
- **THEN** the integration surface shows «not configured» and the invoice still generates with an empty link field.

### Requirement: Team-ready schema
The new tables MUST include members, rates and roles so a team mode can ship later without a schema redesign, while the UI stays solo. R07.

#### Scenario: Schema inspection
- **WHEN** a reviewer reads migration 0008
- **THEN** members/rates/roles tables exist with the relations the UI slice does not yet consume.

### Requirement: Native ranged queries
Timesheet and invoice queries MUST run as ranged SQL over IPC, never as full-table scans into JS. R14.

#### Scenario: Large history
- **WHEN** the database holds thousands of sessions
- **THEN** opening a weekly timesheet issues a bounded `started_at BETWEEN ? AND ?`-style query and renders without a full-scan freeze.
