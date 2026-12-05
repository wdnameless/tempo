import { describe, expect, it, vi, beforeEach } from 'vitest';
import { StoreService, alarmFromRow, alarmToRow } from '../store';
import { createNote, updateNote } from '../notes';

const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));
vi.mock('../platform', () => ({
  isTauri: () => true,
}));

function tableOf(args: unknown): string | undefined {
  if (!args || typeof args !== 'object' || !('table' in args)) return undefined;
  return typeof args.table === 'string' ? args.table : undefined;
}

function writtenRow(args: unknown): Record<string, unknown> {
  const empty: Record<string, unknown> = {};
  if (!args || typeof args !== 'object') return empty;
  const written = 'row' in args ? args.row : 'patch' in args ? args.patch : undefined;
  if (!written || typeof written !== 'object') return empty;
  return { id: 'gen-1', updated_at: '2026-09-19T00:00:00Z', deleted_at: null, ...written };
}

describe('audit-fixes R04 backup codec', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    StoreService.resetCache();
  });

  it('exportJson reads live repos, not a stale snapshot', async () => {
    let alarmLabel = 'Live Alarm';
    mockInvoke.mockImplementation((cmd, args) => {
      if (cmd === 'db_insert' || cmd === 'db_update') return Promise.resolve(writtenRow(args));
      if (cmd === 'db_list') {
        const table = tableOf(args);
        if (table === 'alarms') {
          return Promise.resolve([
            {
              id: 'a1', label: alarmLabel, time: '08:00', days: '[]',
              repeat: 'once', enabled: 1, sound: 'gentle',
              updated_at: '2026-09-19T00:00:00Z', deleted_at: null,
            },
          ]);
        }
        return Promise.resolve([]);
      }
      return Promise.resolve(undefined);
    });

    await StoreService.hydrate();
    alarmLabel = 'Changed After Hydrate';
    const json = await StoreService.exportJson();
    expect(json).toContain('Changed After Hydrate');
  });

  it('importJson round-trips alarms/tasks/notes/chat lossless incl done/roles/aiSettings/dynamicUi', async () => {
    // In-memory tables: inserts land, lists serve them — mimics the real backend.
    const tables: Record<string, Array<Record<string, unknown>>> = { alarms: [], tasks: [], notes: [], chat_messages: [] };
    mockInvoke.mockImplementation((cmd, args) => {
      const table = tableOf(args);
      if ((cmd === 'db_insert' || cmd === 'db_update') && table && table in tables) {
        const row = writtenRow(args);
        const list = tables[table]!;
        const ix = list.findIndex((r) => r.id === row.id);
        if (ix >= 0) list[ix] = { ...list[ix], ...row };
        else list.push(row);
        return Promise.resolve(row);
      }
      if (cmd === 'db_list' && table && table in tables) return Promise.resolve([...tables[table]!]);
      if (cmd === 'db_get' && args && typeof args === 'object' && 'id' in args) {
        const id = args.id;
        const found = Object.values(tables).flat().find((r) => r.id === id);
        return Promise.resolve(found ?? null);
      }
      return Promise.resolve(undefined);
    });

    const backup = JSON.stringify({
      schemaVersion: 1,
      alarms: [{ id: 'a1', title: 'Morning', label: 'Morning', time: '07:00', days: [1], repeat: 'days', enabled: true, sound: 'gentle' }],
      tasks: [{ id: 't1', title: 'Done task', done: true, priority: 0, position: 0, createdAt: '2026-09-19T00:00:00Z', completedAt: null }],
      notes: [{ id: 'n1', title: 'N', body: 'Hello', pinned: false, createdAt: '2026-09-19T00:00:00Z', updatedAt: '2026-09-19T00:00:00Z' }],
      chatMessages: [
        { id: 'c1', sender: 'assistant', text: 'Hi', timestamp: '2026-09-19T00:00:00Z', sessionId: 'default' },
        { id: 'c2', sender: 'user', text: 'Yo', timestamp: '2026-09-19T00:00:00Z', sessionId: 'default' },
      ],
      aiSettings: { baseUrl: 'https://x', model: 'm1', systemPrompt: 'sp', enabled: true, autoAdjustIntervals: true },
      dynamicUi: { dialSize: 123 } as unknown as Record<string, unknown>,
      preferences: {},
    });

    const imported = await StoreService.importJson(backup);
    expect(imported.tasks.find((t) => t.id === 't1')?.done).toBe(true);
    expect(imported.chatMessages.find((m) => m.id === 'c1')?.sender).toBe('assistant');
    expect(imported.chatMessages.find((m) => m.id === 'c2')?.sender).toBe('user');
    expect(imported.aiSettings.model).toBe('m1');
    expect(imported.aiSettings.enabled).toBe(true);
    expect(imported.dynamicUi).toMatchObject({ dialSize: 123 });

    const reExported = JSON.parse(await StoreService.exportJson()) as {
      tasks: Array<{ done: boolean }>;
      chatMessages: Array<{ sender: string }>;
    };
    expect(reExported.tasks.find((t) => t)?.done).toBe(true);
    expect(reExported.chatMessages.map((m) => m.sender)).toEqual(
      expect.arrayContaining(['assistant', 'user']),
    );
  });

  it('importJson accepts legacy backups (state wrapper + canonical shapes) or throws explicitly', async () => {
    mockInvoke.mockImplementation((cmd, args) => {
      if (cmd === 'db_insert' || cmd === 'db_update') return Promise.resolve(writtenRow(args));
      if (cmd === 'db_list') return Promise.resolve([]);
      return Promise.resolve(undefined);
    });

    const legacy = JSON.stringify({
      state: {
        alarms: [{ id: 'a9', title: 'Old', time: '06:00', days: [2], repeat: 'days', enabled: true, sound: 'gentle' }],
        tasks: [{ id: 't9', title: 'Old task', done: true }],
        notes: [{ id: 'n9', title: 'Old note', body: 'B' }],
        chatMessages: [{ id: 'c9', sender: 'system', text: 'S' }],
        aiSettings: { model: 'legacy-model' },
      },
    });
    const imported = await StoreService.importJson(legacy);
    expect(imported.alarms.some((a) => a.id === 'a9')).toBe(true);
    expect(imported.tasks.find((t) => t.id === 't9')?.done).toBe(true);
    expect(imported.aiSettings.model).toBe('legacy-model');

    await expect(StoreService.importJson('{ nope')).rejects.toThrow();
    await expect(StoreService.importJson('{"random": 1}')).rejects.toThrow(/резервную копию/);
  });
});

describe('audit-fixes R06 alarm mapper', () => {
  it('round-trips date/intervalMinutes/windowStart/windowEnd', () => {
    const row = {
      id: 'ax', label: 'L', time: '07:00', days: '[]', repeat: 'interval',
      enabled: 1, sound: 'gentle',
      date: '2026-12-06', interval_minutes: 45, window_start: '09:00', window_end: '18:00',
      updated_at: '2026-09-19T00:00:00Z', deleted_at: null,
    };
    const entity = alarmFromRow(row);
    expect(entity.date).toBe('2026-12-06');
    expect(entity.intervalMinutes).toBe(45);
    expect(entity.windowStart).toBe('09:00');
    expect(entity.windowEnd).toBe('18:00');
    const back = alarmToRow(entity);
    expect(back.date).toBe('2026-12-06');
    expect(back.interval_minutes).toBe(45);
    expect(back.window_start).toBe('09:00');
    expect(back.window_end).toBe('18:00');
    const again = alarmFromRow(back);
    expect(again.date).toBe('2026-12-06');
    expect(again.intervalMinutes).toBe(45);
  });
});

describe('audit-fixes R05 note write errors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('createNote rejects when the vault file write fails', async () => {
    mockInvoke.mockImplementation((cmd) => {
      if (cmd === 'vault_create' || cmd === 'vault_write') {
        return Promise.reject(new Error('disk full'));
      }
      if (cmd === 'db_get') return Promise.resolve(null);
      if (cmd === 'db_list') return Promise.resolve([]);
      if (cmd === 'db_insert') return Promise.resolve({});
      return Promise.resolve(null);
    });
    await expect(createNote({ title: 'T', body: 'draft text' })).rejects.toThrow();
  });

  it('updateNote rejects when the vault file write fails and keeps DB untouched', async () => {
    const note = {
      id: 'file:n.md', title: 'T', body_md: 'old', pinned: 0, path: 'n.md',
      updated_at: '2026-09-20T10:00:00Z', deleted_at: null,
    };
    mockInvoke.mockImplementation((cmd) => {
      if (cmd === 'vault_write') return Promise.reject(new Error('read-only FS'));
      if (cmd === 'db_get') return Promise.resolve(note);
      if (cmd === 'db_list') return Promise.resolve([note]);
      if (cmd === 'db_update') return Promise.resolve({ ...note });
      if (cmd === 'links_backlinks') return Promise.resolve([]);
      if (cmd === 'links_set') return Promise.resolve(1);
      if (cmd === 'db_reindex') return Promise.resolve(1);
      return Promise.resolve(null);
    });
    await expect(updateNote('file:n.md', { body: 'new draft' })).rejects.toThrow();
    expect(mockInvoke).not.toHaveBeenCalledWith(
      'db_update',
      expect.objectContaining({ table: 'notes', id: 'file:n.md' }),
    );
  });
});
