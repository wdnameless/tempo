# Interfaces — billing-core

Seams live on the consumer side: the UI slice consumes signatures, the backend slice owns them. No shallow pass-through wrappers; no Rust in UI tickets.

## Backend seam (owned by `feat/billing-backend`, consumed by UI)

Totals and line items:
```ts
// src/services/billing.ts
export type Money = { amountCents: number; currency: string }; // integers only, R12
export type WeekRange = { startISO: string; endISO: string };   // inclusive, user's tz
export interface LineItem { entryId: string; projectId: string; date: string; hours: number; rateCents: number; amountCents: number; billable: boolean }
export interface InvoiceDraft { lines: LineItem[]; totalCents: number; currency: string; paymentUrl: string | null }
export function weekTimesheet(range: WeekRange): Promise<LineItem[]>;
export function invoiceFromWeek(range: WeekRange, opts: { lang: 'ru' | 'en'; paymentUrl?: string }): Promise<InvoiceDraft>;
export function markInvoiced(entryIds: string[], invoiceRef: string): Promise<void>;
```

Entries and sessions:
```ts
export interface TimeEntryInput { projectId: string; startedAt: string; endedAt: string; note?: string; billable?: boolean; sessionId?: string | null }
export function addTimeEntry(input: TimeEntryInput): Promise<string>; // returns entry id
export function setEntryBillable(entryId: string, billable: boolean): Promise<void>;
```

Lemon Squeezy placeholder (R08/R09):
```ts
export function lemonConfigured(): Promise<boolean>; // key present?
export function lemonStatusText(): 'configured' | 'not-configured';
export function createPaymentLink(): Promise<never>; // throws `LemonSqueezyNotConfigured` until a real key lands; never a silent stub
```

Schema (migration 0008): `clients`, `projects` (client_id, rate_cents, currency), `rates` (history per project/member), `time_entries` (project_id, member_id, session_id nullable, started_at, ended_at, seconds, billable, invoice_ref nullable), `members`, `roles`. SQL is ranged by `(started_at, project_id)` — no `SELECT *` scans (R14). Frontend `db.ts` gains matching `Table` + `VALID_TABLES` entries.

## UI seam (owned by `feat/billing-ui`)

- Host: a new Billing section in the Stats area (`StatsView` region, new `Billing*.tsx` files — no edits to the timer or alarm views).
- Manual entries + billable toggles call the service functions above; invoice renders from `InvoiceDraft` and exits via the existing OS print path.
- All new strings in `i18n.ts` RU+EN; currency labels never hardcoded.

## Merge order (orchestrator)
Backend branch first → UI branch rebases onto it → single integration pass runs `bun run check` + `cargo test` + in-app loop (`app-qa.mjs` + `cdp.mjs`), then one oracle per slice + a final integration oracle (T3 rule).
