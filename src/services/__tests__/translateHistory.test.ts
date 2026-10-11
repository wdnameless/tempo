import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addHistoryEntry,
  clearAllHistory,
  deleteHistoryEntry,
  getHistory,
  restoreHistoryEntry,
  TRANSLATE_HISTORY_CAP,
  type TranslateHistoryEntry,
} from '../translateHistory';
import { getPref, resetSettingsCacheForTesting } from '../settings';
import { PREF_TRANSLATE_HISTORY_BACKUP } from '../db';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let mockDbRows: Record<string, unknown>[] = [];

describe('translateHistory service', () => {
  beforeEach(async () => {
    mockDbRows = [];
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string, args: Record<string, unknown>) => {
      if (args?.table !== 'translate_history') {
        return Promise.resolve(undefined);
      }
      if (cmd === 'db_insert') {
        const row = (args?.row as Record<string, unknown>) || {};
        const id = (row.id as string) || `th-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const saved = {
          ...row,
          id,
          updated_at: (row.updated_at as string) || new Date().toISOString(),
          deleted_at: null,
        };
        mockDbRows = mockDbRows.filter((r) => r.id !== id);
        mockDbRows.push(saved);
        return Promise.resolve(saved);
      }
      if (cmd === 'db_list') {
        const includeDeleted = Boolean(args?.includeDeleted);
        const rows = includeDeleted ? mockDbRows : mockDbRows.filter((r) => !r.deleted_at);
        return Promise.resolve([...rows]);
      }
      if (cmd === 'db_get') {
        const id = args?.id as string;
        const row = mockDbRows.find((r) => r.id === id && !r.deleted_at);
        return Promise.resolve(row ?? null);
      }
      if (cmd === 'db_delete') {
        const id = args?.id as string;
        const target = mockDbRows.find((r) => r.id === id);
        if (target) {
          target.deleted_at = new Date().toISOString();
        }
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });
    resetSettingsCacheForTesting();
    await clearAllHistory();
  });

  it('records translation entry and retrieves it', async () => {
    const entry = await addHistoryEntry('en', 'ru', 'Hello world', 'Привет мир');
    expect(entry.id).toBeTruthy();
    expect(entry.source).toBe('en');
    expect(entry.target).toBe('ru');
    expect(entry.src_text).toBe('Hello world');
    expect(entry.trans).toBe('Привет мир');

    const history = await getHistory();
    expect(history).toHaveLength(1);
    expect(history[0].id).toBe(entry.id);
  });

  it('rejects empty source or target translation text', async () => {
    await expect(addHistoryEntry('en', 'ru', '', 'Translated')).rejects.toThrow();
    await expect(addHistoryEntry('en', 'ru', 'Source', '   ')).rejects.toThrow();
  });

  it('restores translation entry pair and texts correctly', () => {
    const mockEntry: TranslateHistoryEntry = {
      id: 'test-1',
      source: 'en',
      target: 'de',
      src_text: 'Good morning',
      trans: 'Guten Morgen',
      translated_at: new Date().toISOString(),
    };

    const restored = restoreHistoryEntry(mockEntry);
    expect(restored.pair).toEqual({ source: 'en', target: 'de' });
    expect(restored.srcText).toBe('Good morning');
    expect(restored.trans).toBe('Guten Morgen');
  });

  it('enforces strict FIFO cap 200 when entries exceed limit', async () => {
    expect(TRANSLATE_HISTORY_CAP).toBe(200);

    // Insert 205 items
    for (let i = 1; i <= 205; i++) {
      await addHistoryEntry('en', 'ru', `Source text ${i}`, `Translation ${i}`);
    }

    const history = await getHistory();
    expect(history).toHaveLength(200);
    // The latest item should be at the top
    expect(history[0].src_text).toBe('Source text 205');
    // Items 1..5 should have been pruned by FIFO cap
    const hasOldest = history.some((item) => item.src_text === 'Source text 1');
    expect(hasOldest).toBe(false);
  });

  it('deletes an entry and clears all history', async () => {
    const entry1 = await addHistoryEntry('en', 'ru', 'First', 'Первый');
    const entry2 = await addHistoryEntry('en', 'ru', 'Second', 'Второй');

    expect(await getHistory()).toHaveLength(2);

    await deleteHistoryEntry(entry1.id);
    const afterDelete = await getHistory();
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0].id).toBe(entry2.id);

    await clearAllHistory();
    expect(await getHistory()).toHaveLength(0);
  });

  it('routes through invoke (SQLite) when isTauri is true and does not fall back to prefs blob on missing table', async () => {
    // Enable isTauri
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

    try {
      // Mock invoke rejecting with Unknown table (simulating missing migration/table)
      invokeMock.mockRejectedValue(new Error('Unknown table: translate_history'));

      // Must reject, NOT silently fall back to prefs
      await expect(addHistoryEntry('en', 'ru', 'Hello', 'Привет')).rejects.toThrow('Unknown table: translate_history');
      const prefBackup = getPref<unknown[]>(PREF_TRANSLATE_HISTORY_BACKUP, []);
      expect(prefBackup).toEqual([]);

      // Now mock successful invoke
      const mockRow = {
        id: 'th-1',
        source: 'en',
        target: 'ru',
        src_text: 'Hello',
        trans: 'Привет',
        translated_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        deleted_at: null,
      };
      invokeMock.mockImplementation((cmd: string, args: { table?: string }) => {
        if (cmd === 'db_insert' && args?.table === 'translate_history') {
          return Promise.resolve(mockRow);
        }
        if (cmd === 'db_list' && args?.table === 'translate_history') {
          return Promise.resolve([mockRow]);
        }
        return Promise.resolve(undefined);
      });

      const created = await addHistoryEntry('en', 'ru', 'Hello', 'Привет');
      expect(created.id).toBe('th-1');
      expect(invokeMock).toHaveBeenCalledWith('db_insert', expect.objectContaining({ table: 'translate_history' }));

      const history = await getHistory();
      expect(history).toHaveLength(1);
      expect(history[0].id).toBe('th-1');
      expect(invokeMock).toHaveBeenCalledWith('db_list', { table: 'translate_history', includeDeleted: false });
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    }
  });
});
