import { invoke } from '@tauri-apps/api/core';
import { repo } from './db';
import { isTauri } from './platform';
import { dayKey } from './stats';
import { getPref, setPref } from './settings';
import type { SessionRow } from './sessionStore';

export const LEMON_SQUEEZY_KEY_PREF = 'billing.lemonSqueezyApiKey';
export const DEFAULT_PAYMENT_URL_PREF = 'billing.defaultPaymentUrl';

export type Money = { amountCents: number; currency: string }; // integers only, R12
export type WeekRange = { startISO: string; endISO: string }; // inclusive, user's tz

export interface LineItem {
  entryId: string;
  projectId: string;
  date: string;
  hours: number;
  rateCents: number;
  amountCents: number;
  billable: boolean;
  projectName?: string;
  clientName?: string;
  currency?: string;
  note?: string;
  sessionId?: string | null;
  startedAt?: string;
  endedAt?: string;
  seconds?: number;
  invoiceRef?: string | null;
}

export interface InvoiceDraft {
  lines: LineItem[];
  totalCents: number;
  currency: string;
  paymentUrl: string | null;
  lang?: 'ru' | 'en';
  invoiceRef?: string;
  range?: WeekRange;
}

export interface TimeEntryInput {
  projectId: string;
  startedAt: string;
  endedAt: string;
  seconds?: number;
  note?: string;
  billable?: boolean;
  sessionId?: string | null;
  memberId?: string | null;
}

export interface ClientRow {
  id: string;
  name: string;
  email: string | null;
  note: string | null;
  updated_at: string;
  deleted_at: string | null;
}

export interface ProjectRow {
  id: string;
  client_id: string | null;
  name: string;
  rate_cents: number;
  currency: string;
  color: string | null;
  archived: number;
  updated_at: string;
  deleted_at: string | null;
}

export interface RoleRow {
  id: string;
  name: string;
  permissions: string | null;
  updated_at: string;
  deleted_at: string | null;
}

export interface MemberRow {
  id: string;
  name: string;
  email: string | null;
  role_id: string | null;
  default_rate_cents: number;
  currency: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface RateRow {
  id: string;
  project_id: string;
  member_id: string | null;
  rate_cents: number;
  currency: string;
  effective_from: string;
  effective_to: string | null;
  updated_at: string;
  deleted_at: string | null;
}

export interface TimeEntryRow {
  id: string;
  project_id: string;
  member_id: string | null;
  session_id: string | null;
  started_at: string;
  ended_at: string;
  seconds: number;
  note: string | null;
  billable: number;
  invoice_ref: string | null;
  updated_at: string;
  deleted_at: string | null;
}

export interface ClientInput {
  name: string;
  email?: string;
  note?: string;
}

export interface ProjectInput {
  name: string;
  clientId?: string | null;
  rateCents: number;
  currency: string;
  color?: string;
}

export class LemonSqueezyNotConfigured extends Error {
  constructor(message = 'Lemon Squeezy is not configured') {
    super(message);
    this.name = 'LemonSqueezyNotConfigured';
    Object.setPrototypeOf(this, LemonSqueezyNotConfigured.prototype);
  }
}

const clientsTable = repo<ClientRow>('clients');
const projectsTable = repo<ProjectRow>('projects');
const ratesTable = repo<RateRow>('rates');
const entriesTable = repo<TimeEntryRow>('time_entries');
const sessionsTable = repo<SessionRow>('sessions');

/**
 * Exact integer-cents calculation from integer seconds and integer hourly rateCents.
 * Uses half-up integer rounding: floor((seconds * rateCents + 1800) / 3600).
 * Never produces floating-point cents.
 */
export function calculateAmountCents(seconds: number, rateCents: number): number {
  const secInt = Math.max(0, Math.trunc(Math.round(Number(seconds) || 0)));
  const rateInt = Math.max(0, Math.trunc(Math.round(Number(rateCents) || 0)));
  if (secInt === 0 || rateInt === 0) return 0;
  // BigInt prevents overflow and float precision loss on large totals
  const num = BigInt(secInt) * BigInt(rateInt) + 1800n;
  return Number(num / 3600n);
}

/**
 * Formats integer cents in the given currency and locale without float rounding issues.
 */
export function formatMoneyCents(
  amountCents: number,
  currency = 'EUR',
  lang: 'ru' | 'en' = 'en',
): string {
  const cents = Math.trunc(Math.round(Number(amountCents) || 0));
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.trunc(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const sep = lang === 'ru' ? ',' : '.';
  const cur = (currency || 'EUR').toUpperCase();
  return `${sign}${whole}${sep}${frac} ${cur}`;
}

function computeSeconds(input: TimeEntryInput): number {
  if (typeof input.seconds === 'number' && Number.isFinite(input.seconds) && input.seconds >= 0) {
    return Math.trunc(Math.round(input.seconds));
  }
  const startMs = Date.parse(input.startedAt);
  const endMs = Date.parse(input.endedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return 0;
  }
  return Math.trunc(Math.round((endMs - startMs) / 1000));
}

function toEntryDateKey(startedAt: string): string {
  const d = new Date(startedAt);
  if (Number.isNaN(d.getTime())) {
    return startedAt.slice(0, 10);
  }
  return dayKey(d);
}

function resolveRate(
  entry: TimeEntryRow,
  projectsById: Map<string, ProjectRow>,
  rates: RateRow[],
): { rateCents: number; currency: string; projectName: string; clientId: string | null } {
  const project = projectsById.get(entry.project_id);
  const matchingRate = rates.find((r) => {
    if (r.deleted_at) return false;
    if (r.project_id !== entry.project_id) return false;
    if (entry.member_id && r.member_id && r.member_id !== entry.member_id) return false;
    if (r.effective_from && entry.started_at < r.effective_from) return false;
    if (r.effective_to && entry.started_at > r.effective_to) return false;
    return true;
  });

  const rateCents = matchingRate
    ? Math.trunc(Math.round(Number(matchingRate.rate_cents) || 0))
    : Math.trunc(Math.round(Number(project?.rate_cents) || 0));
  const currency = matchingRate?.currency || project?.currency || 'EUR';
  const projectName = project?.name || entry.project_id;
  const clientId = project?.client_id ?? null;

  return { rateCents, currency, projectName, clientId };
}

function entryToLineItem(
  entry: TimeEntryRow,
  projectsById: Map<string, ProjectRow>,
  clientsById: Map<string, ClientRow>,
  rates: RateRow[],
): LineItem {
  const seconds = Math.max(0, Math.trunc(Math.round(Number(entry.seconds) || 0)));
  const billable = Boolean(entry.billable);
  const { rateCents, currency, projectName, clientId } = resolveRate(entry, projectsById, rates);
  const amountCents = billable ? calculateAmountCents(seconds, rateCents) : 0;
  const hours = Math.round((seconds / 3600) * 10000) / 10000;
  const clientName = clientId ? clientsById.get(clientId)?.name : undefined;

  return {
    entryId: entry.id,
    projectId: entry.project_id,
    date: toEntryDateKey(entry.started_at),
    hours,
    rateCents,
    amountCents,
    billable,
    projectName,
    clientName,
    currency,
    note: entry.note ?? undefined,
    sessionId: entry.session_id ?? null,
    startedAt: entry.started_at,
    endedAt: entry.ended_at,
    seconds,
    invoiceRef: entry.invoice_ref ?? null,
  };
}

/**
 * Queries active time entries using the native ranged SQL IPC path (`time_entries:range`),
 * falling back to filtered `repo('time_entries').all()` only when the ranged IPC mock is absent.
 */
export async function listTimeEntries(
  range?: WeekRange,
  projectId?: string,
): Promise<TimeEntryRow[]> {
  if (range && isTauri()) {
    try {
      const spec = JSON.stringify({
        startISO: range.startISO,
        endISO: range.endISO,
        projectId: projectId ?? null,
      });
      const rangedRows = await invoke<TimeEntryRow[] | undefined>('db_changed_since', {
        table: 'time_entries:range',
        iso: spec,
      });
      if (Array.isArray(rangedRows)) {
        return rangedRows.filter((r) => !r.deleted_at);
      }
    } catch {
      // Fallback for unit test mocks that only stub db_list
    }
  }

  const all = await entriesTable.all();
  return all
    .filter((row) => {
      if (row.deleted_at) return false;
      if (projectId && row.project_id !== projectId) return false;
      if (range) {
        if (row.started_at < range.startISO || row.started_at > range.endISO) return false;
      }
      return true;
    })
    .sort((a, b) => a.started_at.localeCompare(b.started_at));
}

/**
 * Queries active unbilled billable entries using the native ranged SQL IPC path (`time_entries:unbilled`).
 */
export async function listUnbilledEntries(
  range?: WeekRange,
  projectId?: string,
): Promise<TimeEntryRow[]> {
  if (isTauri()) {
    try {
      const spec = JSON.stringify({
        startISO: range?.startISO ?? null,
        endISO: range?.endISO ?? null,
        projectId: projectId ?? null,
      });
      const unbilledRows = await invoke<TimeEntryRow[] | undefined>('db_changed_since', {
        table: 'time_entries:unbilled',
        iso: spec,
      });
      if (Array.isArray(unbilledRows)) {
        return unbilledRows.filter(
          (r) => !r.deleted_at && Boolean(r.billable) && (!r.invoice_ref || r.invoice_ref === ''),
        );
      }
    } catch {
      // Fallback for unit test mocks that only stub db_list
    }
  }

  const rows = await listTimeEntries(range, projectId);
  return rows.filter((r) => Boolean(r.billable) && (!r.invoice_ref || r.invoice_ref === ''));
}

async function hydrateEntries(
  entriesPromise: Promise<TimeEntryRow[]>,
): Promise<{ lines: LineItem[]; projects: ProjectRow[]; projectsById: Map<string, ProjectRow> }> {
  const [entries, projects, clients, rates] = await Promise.all([
    entriesPromise,
    listProjects(),
    listClients(),
    ratesTable.all(),
  ]);
  const projectsById = new Map(projects.map((p) => [p.id, p]));
  const clientsById = new Map(clients.map((c) => [c.id, c]));
  const lines = entries.map((entry) => entryToLineItem(entry, projectsById, clientsById, rates));
  return { lines, projects, projectsById };
}

export async function weekTimesheet(range: WeekRange, projectId?: string): Promise<LineItem[]> {
  const { lines } = await hydrateEntries(listTimeEntries(range, projectId));
  return lines;
}

export async function invoiceFromWeek(
  range: WeekRange,
  opts: { lang: 'ru' | 'en'; paymentUrl?: string; currency?: string; projectId?: string },
): Promise<InvoiceDraft> {
  const { lines: rawLines, projects, projectsById } = await hydrateEntries(
    listUnbilledEntries(range, opts.projectId),
  );
  let lines = rawLines;

  if (opts.currency) {
    const targetCur = opts.currency.toUpperCase();
    lines = lines.filter((l) => (l.currency || 'EUR').toUpperCase() === targetCur);
  }

  let totalCents = 0;
  for (const line of lines) {
    if (line.billable) {
      totalCents += Math.trunc(Math.round(line.amountCents));
    }
  }

  const resolvedCurrency = (
    opts.currency ||
    lines[0]?.currency ||
    (opts.projectId ? projectsById.get(opts.projectId)?.currency : undefined) ||
    projects[0]?.currency ||
    'EUR'
  ).toUpperCase();

  const explicitUrl = opts.paymentUrl?.trim();
  const savedDefaultUrl = getPref<string>(DEFAULT_PAYMENT_URL_PREF, '').trim();
  const paymentUrl = explicitUrl || savedDefaultUrl || null;

  return {
    lines,
    totalCents,
    currency: resolvedCurrency,
    paymentUrl,
    lang: opts.lang,
    range,
  };
}

export async function markInvoiced(entryIds: string[], invoiceRef: string): Promise<void> {
  const ref = invoiceRef.trim();
  if (!ref) {
    throw new Error('invoiceRef must not be empty');
  }
  for (const id of entryIds) {
    if (!id) continue;
    await entriesTable.update(id, { invoice_ref: ref });
  }
}

export async function addTimeEntry(input: TimeEntryInput): Promise<string> {
  if (!input.projectId || !input.projectId.trim()) {
    throw new Error('projectId is required');
  }
  const seconds = computeSeconds(input);
  const billable = input.billable === undefined ? 1 : input.billable ? 1 : 0;

  const inserted = await entriesTable.insert({
    project_id: input.projectId,
    member_id: input.memberId ?? null,
    session_id: input.sessionId ?? null,
    started_at: input.startedAt,
    ended_at: input.endedAt,
    seconds,
    note: input.note ?? null,
    billable,
    invoice_ref: null,
  });
  return inserted.id;
}

export async function updateTimeEntry(
  entryId: string,
  patch: Partial<TimeEntryInput>,
): Promise<void> {
  const dbPatch: Partial<Omit<TimeEntryRow, 'id' | 'updated_at' | 'deleted_at'>> = {};
  if (patch.projectId !== undefined) dbPatch.project_id = patch.projectId;
  if (patch.memberId !== undefined) dbPatch.member_id = patch.memberId;
  if (patch.sessionId !== undefined) dbPatch.session_id = patch.sessionId;
  if (patch.startedAt !== undefined) dbPatch.started_at = patch.startedAt;
  if (patch.endedAt !== undefined) dbPatch.ended_at = patch.endedAt;
  if (patch.note !== undefined) dbPatch.note = patch.note ?? null;
  if (patch.billable !== undefined) dbPatch.billable = patch.billable ? 1 : 0;

  if (patch.seconds !== undefined) {
    dbPatch.seconds = Math.max(0, Math.trunc(Math.round(patch.seconds)));
  } else if (patch.startedAt !== undefined && patch.endedAt !== undefined) {
    const startMs = Date.parse(patch.startedAt);
    const endMs = Date.parse(patch.endedAt);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs) {
      dbPatch.seconds = Math.trunc(Math.round((endMs - startMs) / 1000));
    }
  }

  await entriesTable.update(entryId, dbPatch);
}

export async function deleteTimeEntry(entryId: string): Promise<void> {
  await entriesTable.remove(entryId);
}

export async function setEntryBillable(entryId: string, billable: boolean): Promise<void> {
  await entriesTable.update(entryId, { billable: billable ? 1 : 0 });
}

/**
 * Links an existing focus session (`sessions.id`) to a billing project (`time_entries.session_id`).
 * If an active time entry already references `sessionId`, updates it; otherwise creates one.
 */
export async function linkSessionToProject(
  sessionId: string,
  projectId: string,
  opts?: {
    startedAt?: string;
    endedAt?: string;
    durationSec?: number;
    note?: string;
    billable?: boolean;
  },
): Promise<string> {
  if (!sessionId || !projectId) {
    throw new Error('sessionId and projectId are required');
  }

  const existingEntries = await entriesTable.all();
  const existing = existingEntries.find((e) => !e.deleted_at && e.session_id === sessionId);
  if (existing) {
    const patch: Partial<Omit<TimeEntryRow, 'id' | 'updated_at' | 'deleted_at'>> = {
      project_id: projectId,
    };
    if (opts?.note !== undefined) patch.note = opts.note;
    if (opts?.billable !== undefined) patch.billable = opts.billable ? 1 : 0;
    if (opts?.durationSec !== undefined) {
      patch.seconds = Math.max(0, Math.trunc(Math.round(opts.durationSec)));
    }
    await entriesTable.update(existing.id, patch);
    return existing.id;
  }

  let startedAt = opts?.startedAt;
  let endedAt = opts?.endedAt;
  let durationSec = opts?.durationSec;

  if (!startedAt || durationSec === undefined) {
    const sessionRow = await sessionsTable.byId(sessionId);
    if (sessionRow) {
      startedAt = startedAt ?? sessionRow.started_at;
      durationSec = durationSec ?? (Number(sessionRow.duration_sec) || 0);
      endedAt =
        endedAt ??
        sessionRow.ended_at ??
        new Date(Date.parse(sessionRow.started_at) + durationSec * 1000).toISOString();
    }
  }

  const finalStartedAt = startedAt ?? new Date().toISOString();
  const finalSeconds = Math.max(0, Math.trunc(Math.round(durationSec ?? 0)));
  const finalEndedAt =
    endedAt ?? new Date(Date.parse(finalStartedAt) + finalSeconds * 1000).toISOString();

  return addTimeEntry({
    projectId,
    startedAt: finalStartedAt,
    endedAt: finalEndedAt,
    seconds: finalSeconds,
    note: opts?.note,
    billable: opts?.billable ?? true,
    sessionId,
  });
}

// Clients & Projects CRUD

export async function listClients(): Promise<ClientRow[]> {
  const rows = await clientsTable.all();
  return rows.filter((r) => !r.deleted_at);
}

export async function addClient(input: ClientInput): Promise<ClientRow> {
  return clientsTable.insert({
    name: input.name.trim(),
    email: input.email?.trim() || null,
    note: input.note?.trim() || null,
  });
}

export async function updateClient(id: string, patch: Partial<ClientInput>): Promise<ClientRow> {
  const dbPatch: Partial<Omit<ClientRow, 'id' | 'updated_at' | 'deleted_at'>> = {};
  if (patch.name !== undefined) dbPatch.name = patch.name.trim();
  if (patch.email !== undefined) dbPatch.email = patch.email.trim() || null;
  if (patch.note !== undefined) dbPatch.note = patch.note.trim() || null;
  return clientsTable.update(id, dbPatch);
}

export async function deleteClient(id: string): Promise<void> {
  await clientsTable.remove(id);
}

export async function listProjects(): Promise<ProjectRow[]> {
  const rows = await projectsTable.all();
  return rows.filter((r) => !r.deleted_at);
}

export async function addProject(input: ProjectInput): Promise<ProjectRow> {
  const rateCents = Math.max(0, Math.trunc(Math.round(Number(input.rateCents) || 0)));
  const currency = (input.currency || 'EUR').trim().toUpperCase() || 'EUR';
  return projectsTable.insert({
    name: input.name.trim(),
    client_id: input.clientId ?? null,
    rate_cents: rateCents,
    currency,
    color: input.color ?? null,
    archived: 0,
  });
}

export async function updateProject(
  id: string,
  patch: Partial<ProjectInput> & { archived?: boolean },
): Promise<ProjectRow> {
  const dbPatch: Partial<Omit<ProjectRow, 'id' | 'updated_at' | 'deleted_at'>> = {};
  if (patch.name !== undefined) dbPatch.name = patch.name.trim();
  if (patch.clientId !== undefined) dbPatch.client_id = patch.clientId ?? null;
  if (patch.rateCents !== undefined) {
    dbPatch.rate_cents = Math.max(0, Math.trunc(Math.round(Number(patch.rateCents) || 0)));
  }
  if (patch.currency !== undefined) {
    dbPatch.currency = patch.currency.trim().toUpperCase() || 'EUR';
  }
  if (patch.color !== undefined) dbPatch.color = patch.color ?? null;
  if (patch.archived !== undefined) dbPatch.archived = patch.archived ? 1 : 0;
  return projectsTable.update(id, dbPatch);
}

export async function deleteProject(id: string): Promise<void> {
  await projectsTable.remove(id);
}

// Lemon Squeezy integration status & placeholder client (R08, R09)

export function getLemonApiKey(): string {
  const envKey =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_LEMON_SQUEEZY_API_KEY === 'string'
      ? import.meta.env.VITE_LEMON_SQUEEZY_API_KEY.trim()
      : '';
  if (envKey.length > 0) return envKey;
  const prefKey = getPref<string>(LEMON_SQUEEZY_KEY_PREF, '');
  return typeof prefKey === 'string' ? prefKey.trim() : '';
}

export async function setLemonApiKey(key: string): Promise<void> {
  await setPref(LEMON_SQUEEZY_KEY_PREF, key.trim());
}

export async function lemonConfigured(): Promise<boolean> {
  return getLemonApiKey().length > 0;
}

export function lemonStatusText(): 'configured' | 'not-configured' {
  return getLemonApiKey().length > 0 ? 'configured' : 'not-configured';
}

export async function createPaymentLink(
  _opts?: { amountCents?: number; currency?: string; description?: string },
): Promise<never> {
  const hasKey = await lemonConfigured();
  if (!hasKey) {
    throw new LemonSqueezyNotConfigured(
      'Lemon Squeezy API key is not configured. Add a key or paste a payment link manually.',
    );
  }
  throw new LemonSqueezyNotConfigured(
    'Lemon Squeezy store/variant IDs are not configured yet. Paste a payment link manually.',
  );
}
