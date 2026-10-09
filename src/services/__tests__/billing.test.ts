import { describe, it, expect, vi, beforeEach } from 'vitest';
import { repo } from '../db';
import { resetSettingsCacheForTesting, setPref } from '../settings';
import {
  calculateAmountCents,
  formatMoneyCents,
  weekTimesheet,
  invoiceFromWeek,
  markInvoiced,
  addTimeEntry,
  updateTimeEntry,
  deleteTimeEntry,
  setEntryBillable,
  linkSessionToProject,
  addClient,
  listClients,
  addProject,
  listProjects,
  lemonConfigured,
  lemonStatusText,
  setLemonApiKey,
  createPaymentLink,
  LemonSqueezyNotConfigured,
  DEFAULT_PAYMENT_URL_PREF,
  type ClientRow,
  type ProjectRow,
  type RateRow,
  type TimeEntryRow,
} from '../billing';

const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));
vi.mock('../platform', () => ({
  isTauri: () => true,
}));

interface InMemoryBillingDb {
  clients: ClientRow[];
  projects: ProjectRow[];
  rates: RateRow[];
  time_entries: TimeEntryRow[];
  sessions: Array<{
    id: string;
    kind: string;
    started_at: string;
    ended_at: string | null;
    duration_sec: number;
    completed: number;
    task_id: string | null;
    updated_at: string;
    deleted_at: string | null;
  }>;
}

describe('Billing service (billing.ts)', () => {
  let state: InMemoryBillingDb;
  let idSeq = 0;

  beforeEach(() => {
    mockInvoke.mockReset();
    resetSettingsCacheForTesting();
    idSeq = 0;
    state = {
      clients: [],
      projects: [],
      rates: [],
      time_entries: [],
      sessions: [],
    };

    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      const now = '2026-10-09T12:00:00Z';
      if (cmd === 'db_pref_set') {
        return undefined;
      }
      if (cmd === 'db_changed_since') {
        const table = String(args?.table ?? '');
        const iso = String(args?.iso ?? '{}');
        if (table === 'time_entries:range') {
          const spec = JSON.parse(iso) as {
            startISO: string;
            endISO: string;
            projectId: string | null;
          };
          return state.time_entries
            .filter(
              (r) =>
                !r.deleted_at &&
                r.started_at >= spec.startISO &&
                r.started_at <= spec.endISO &&
                (!spec.projectId || r.project_id === spec.projectId),
            )
            .sort((a, b) => a.started_at.localeCompare(b.started_at));
        }
        if (table === 'time_entries:unbilled') {
          const spec = JSON.parse(iso) as {
            startISO: string | null;
            endISO: string | null;
            projectId: string | null;
          };
          return state.time_entries
            .filter(
              (r) =>
                !r.deleted_at &&
                r.billable === 1 &&
                (!r.invoice_ref || r.invoice_ref === '') &&
                (!spec.startISO || r.started_at >= spec.startISO) &&
                (!spec.endISO || r.started_at <= spec.endISO) &&
                (!spec.projectId || r.project_id === spec.projectId),
            )
            .sort((a, b) => a.started_at.localeCompare(b.started_at));
        }
        return [];
      }
      if (cmd === 'db_list') {
        const table = String(args?.table ?? '') as keyof InMemoryBillingDb;
        const rows = state[table] ?? [];
        return rows.filter((r) => !r.deleted_at);
      }
      if (cmd === 'db_get') {
        const table = String(args?.table ?? '') as keyof InMemoryBillingDb;
        const id = String(args?.id ?? '');
        const rows = state[table] ?? [];
        return rows.find((r) => r.id === id) ?? null;
      }
      if (cmd === 'db_insert') {
        const table = String(args?.table ?? '') as keyof InMemoryBillingDb;
        const rowData = (args?.row ?? {}) as Record<string, unknown>;
        idSeq += 1;
        const created = {
          ...rowData,
          id: (rowData.id as string) || `${table}-${idSeq}`,
          updated_at: now,
          deleted_at: null,
        };
        (state[table] as unknown as Array<Record<string, unknown>>).push(created);
        return created;
      }
      if (cmd === 'db_update') {
        const table = String(args?.table ?? '') as keyof InMemoryBillingDb;
        const id = String(args?.id ?? '');
        const patch = (args?.patch ?? {}) as Record<string, unknown>;
        const rows = state[table] as unknown as Array<Record<string, unknown>>;
        const idx = rows.findIndex((r) => r.id === id);
        if (idx === -1) throw new Error(`Row ${id} not found in ${table}`);
        rows[idx] = { ...rows[idx], ...patch, updated_at: now };
        return rows[idx];
      }
      if (cmd === 'db_delete') {
        const table = String(args?.table ?? '') as keyof InMemoryBillingDb;
        const id = String(args?.id ?? '');
        const rows = state[table] as unknown as Array<Record<string, unknown>>;
        const idx = rows.findIndex((r) => r.id === id);
        if (idx !== -1) {
          rows[idx] = { ...rows[idx], deleted_at: now, updated_at: now };
        }
        return undefined;
      }
      return undefined;
    });
  });

  it('whitelists all 6 billing tables in db.ts repo()', () => {
    for (const table of ['clients', 'projects', 'roles', 'members', 'rates', 'time_entries'] as const) {
      expect(() => repo(table)).not.toThrow();
    }
  });

  it('computes exact integer cents on non-round amounts (e.g. 2.5h x €33.33 = 8333 cents)', () => {
    // 2.5 hours = 9000 seconds; €33.33 = 3333 cents
    // 2.5 * 3333 = 8332.5 -> rounds half-up to 8333 cents (€83.33)
    const cents = calculateAmountCents(9000, 3333);
    expect(cents).toBe(8333);
    expect(Number.isInteger(cents)).toBe(true);

    // 1h 20m = 4800 seconds at €99.99 (9999 cents) -> 13332 cents (€133.32)
    const cents2 = calculateAmountCents(4800, 9999);
    expect(cents2).toBe(13332);
    expect(Number.isInteger(cents2)).toBe(true);

    expect(formatMoneyCents(8333, 'EUR', 'en')).toBe('83.33 EUR');
    expect(formatMoneyCents(8333, 'RUB', 'ru')).toBe('83,33 RUB');
  });

  it('builds weekly timesheet and one-click invoice using native ranged IPC queries', async () => {
    const client = await addClient({ name: 'Acme', email: 'pay@acme.test' });
    const project = await addProject({
      name: 'Acme site',
      clientId: client.id,
      rateCents: 10000, // 100.00 EUR/h
      currency: 'EUR',
    });

    expect(await listClients()).toHaveLength(1);
    expect(await listProjects()).toHaveLength(1);

    // 3 unbilled billable entries in week totalling 7.5 hours (2.5h + 3h + 2h) at 100 EUR/h = 750.00 EUR
    const e1 = await addTimeEntry({
      projectId: project.id,
      startedAt: '2026-10-05T09:00:00Z',
      endedAt: '2026-10-05T11:30:00Z',
      note: 'Design system',
      billable: true,
    });
    const e2 = await addTimeEntry({
      projectId: project.id,
      startedAt: '2026-10-06T10:00:00Z',
      endedAt: '2026-10-06T13:00:00Z',
      note: 'Frontend build',
      billable: true,
    });
    const e3 = await addTimeEntry({
      projectId: project.id,
      startedAt: '2026-10-07T14:00:00Z',
      endedAt: '2026-10-07T16:00:00Z',
      note: 'QA pass',
      billable: true,
    });
    // Non-billable entry in the same week
    const e4 = await addTimeEntry({
      projectId: project.id,
      startedAt: '2026-10-08T09:00:00Z',
      endedAt: '2026-10-08T10:00:00Z',
      note: 'Internal standup',
      billable: false,
    });
    // Entry outside the week
    await addTimeEntry({
      projectId: project.id,
      startedAt: '2026-09-20T09:00:00Z',
      endedAt: '2026-09-20T12:00:00Z',
      note: 'Previous month',
      billable: true,
    });

    const week = {
      startISO: '2026-10-05T00:00:00Z',
      endISO: '2026-10-11T23:59:59Z',
    };

    const sheet = await weekTimesheet(week);
    expect(sheet).toHaveLength(4);
    expect(mockInvoke).toHaveBeenCalledWith('db_changed_since', {
      table: 'time_entries:range',
      iso: JSON.stringify({
        startISO: week.startISO,
        endISO: week.endISO,
        projectId: null,
      }),
    });

    const billableTotal = sheet.reduce((acc, l) => acc + l.amountCents, 0);
    expect(billableTotal).toBe(75000); // 750.00 EUR

    // Toggle e4 to billable (+1h = +10000 cents), then back to non-billable
    await setEntryBillable(e4, true);
    const sheetAfterToggleOn = await weekTimesheet(week);
    expect(sheetAfterToggleOn.reduce((acc, l) => acc + l.amountCents, 0)).toBe(85000);

    await setEntryBillable(e4, false);

    // Generate invoice from week (RU and EN)
    await setPref(DEFAULT_PAYMENT_URL_PREF, 'https://pay.lemonsqueezy.com/buy/custom-123');
    const draftRu = await invoiceFromWeek(week, { lang: 'ru' });
    expect(draftRu.lines).toHaveLength(3);
    expect(draftRu.totalCents).toBe(75000);
    expect(draftRu.currency).toBe('EUR');
    expect(draftRu.lang).toBe('ru');
    expect(draftRu.paymentUrl).toBe('https://pay.lemonsqueezy.com/buy/custom-123');

    // Mark e1, e2, e3 as invoiced -> subsequent invoiceFromWeek for the same week is empty
    await markInvoiced([e1, e2, e3], 'INV-2026-001');
    const draftAfter = await invoiceFromWeek(week, { lang: 'en' });
    expect(draftAfter.lines).toHaveLength(0);
    expect(draftAfter.totalCents).toBe(0);
  });

  it('links focus sessions to time entries and supports manual entry update/delete', async () => {
    const project = await addProject({
      name: 'Client Portal',
      rateCents: 3333, // €33.33/h
      currency: 'EUR',
    });

    // Seed a focus session in SQLite sessions table
    state.sessions.push({
      id: 'focus-sess-42',
      kind: 'pomodoro',
      started_at: '2026-10-07T08:00:00Z',
      ended_at: '2026-10-07T10:30:00Z',
      duration_sec: 9000, // 2.5h
      completed: 1,
      task_id: null,
      updated_at: '2026-10-07T10:30:00Z',
      deleted_at: null,
    });

    const entryId = await linkSessionToProject('focus-sess-42', project.id, {
      note: 'Deep work sprint',
    });
    expect(entryId).toBeTruthy();

    // Re-linking the same session updates existing entry instead of duplicating
    const sameEntryId = await linkSessionToProject('focus-sess-42', project.id, {
      note: 'Updated sprint note',
    });
    expect(sameEntryId).toBe(entryId);

    const week = {
      startISO: '2026-10-05T00:00:00Z',
      endISO: '2026-10-11T23:59:59Z',
    };
    const sheet = await weekTimesheet(week);
    expect(sheet).toHaveLength(1);
    expect(sheet[0].sessionId).toBe('focus-sess-42');
    expect(sheet[0].hours).toBe(2.5);
    expect(sheet[0].amountCents).toBe(8333); // 2.5h * €33.33 = €83.33

    // Update manual entry duration and delete
    await updateTimeEntry(entryId, { seconds: 3600 });
    const sheetUpdated = await weekTimesheet(week);
    expect(sheetUpdated[0].amountCents).toBe(3333);

    await deleteTimeEntry(entryId);
    const sheetDeleted = await weekTimesheet(week);
    expect(sheetDeleted).toHaveLength(0);
  });

  it('reports Lemon Squeezy not-configured status and throws LemonSqueezyNotConfigured without a key', async () => {
    expect(await lemonConfigured()).toBe(false);
    expect(lemonStatusText()).toBe('not-configured');

    await expect(createPaymentLink()).rejects.toThrow(LemonSqueezyNotConfigured);
    await expect(createPaymentLink()).rejects.toThrow(/not configured/i);

    await setLemonApiKey('lsq_test_key_123');
    expect(await lemonConfigured()).toBe(true);
    expect(lemonStatusText()).toBe('configured');

    // Placeholder client still throws LemonSqueezyNotConfigured rather than returning a fake URL
    await expect(createPaymentLink()).rejects.toThrow(LemonSqueezyNotConfigured);
  });
});
