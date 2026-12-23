import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  StoreService,
  taskFromRow,
  taskToRow,
  alarmFromRow,
  alarmToRow,
  noteFromRow,
  noteToRow,
  chatMessageFromRow,
  chatMessageToRow,
} from '../store';
import type { TaskItem, AlarmItem } from '../../types';
import { deleteAlarm } from '../alarms';
import { getAlarmMedia, setAlarmMedia } from '../alarmMedia';

const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));


/**
 * The row the fake backend answers a write with.
 *
 * The layer reads the id and `updated_at` back from this row — that is how it
 * learns what it stamped — so a mock that resolves `undefined` makes every
 * write fail. The IPC argument arrives as `unknown`, so it is narrowed here
 * instead of cast: the test then fails loudly if the argument shape changes.
 */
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

describe('StoreService and Row Mappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    StoreService.resetCache();
  });

  describe('Pure entity ↔ row mapping', () => {
    it('maps taskFromRow and taskToRow bidirectional', () => {
      const dbRow = {
        id: 't-123',
        title: 'Complete task',
        note: 'Some notes',
        status: 'done',
        priority: 2,
        due_date: '2026-09-20',
        start_at: '2026-09-19',
        planned_minutes: 45,
        updated_at: '2026-09-19T12:00:00Z',
        deleted_at: null,
      };

      const entity = taskFromRow(dbRow);
      expect(entity.id).toBe('t-123');
      expect(entity.title).toBe('Complete task');
      expect(entity.note).toBe('Some notes');
      expect(entity.done).toBe(true);
      expect(entity.createdAt).toBe('2026-09-19T12:00:00Z');
      expect(entity.priority).toBe(2);
      expect(entity.dueDate).toBe('2026-09-20');
      expect(entity.startAt).toBe('2026-09-19');
      expect(entity.plannedMinutes).toBe(45);

      // The round trip must be lossless: a task stored with a date comes back
      // with it, or every field the user typed silently disappears on reload.
      const convertedRow = taskToRow(entity);
      expect(convertedRow.title).toBe('Complete task');
      expect(convertedRow.note).toBe('Some notes');
      expect(convertedRow.status).toBe('done');
      expect(convertedRow.priority).toBe(2);
      expect(convertedRow.due_date).toBe('2026-09-20');
      expect(convertedRow.start_at).toBe('2026-09-19');
      expect(convertedRow.planned_minutes).toBe(45);
    });

    it('maps alarmFromRow and alarmToRow bidirectional', () => {
      const dbRow = {
        id: 'a-123',
        label: 'Wake up',
        time: '07:30',
        days: '[1,2,3,4,5]',
        repeat: 'days',
        enabled: 1,
        sound: 'gentle',
        voice_prompt: 'Time to get up',
        duration_minutes: 15,
        updated_at: '2026-09-19T00:00:00Z',
        deleted_at: null,
      };

      const entity = alarmFromRow(dbRow);
      expect(entity.id).toBe('a-123');
      expect(entity.title).toBe('Wake up');
      expect(entity.label).toBe('Wake up');
      expect(entity.time).toBe('07:30');
      expect(entity.days).toEqual([1, 2, 3, 4, 5]);
      expect(entity.repeat).toBe('days');
      expect(entity.enabled).toBe(true);
      expect(entity.sound).toBe('gentle');
      expect(entity.voicePrompt).toBe('Time to get up');
      expect(entity).not.toHaveProperty('durationMinutes');

      const convertedRow = alarmToRow(entity);
      expect(convertedRow.label).toBe('Wake up');
      expect(convertedRow.time).toBe('07:30');
      expect(convertedRow.days).toBe('[1,2,3,4,5]');
      expect(convertedRow.repeat).toBe('days');
      expect(convertedRow.enabled).toBe(1);
      expect(convertedRow.sound).toBe('gentle');
      expect(convertedRow.voice_prompt).toBe('Time to get up');
    });

    it('maps noteFromRow and noteToRow bidirectional', () => {
      const dbRow = {
        id: 'n-123',
        title: 'Meeting Notes',
        body_md: '# Notes\nContent here',
        pinned: 1,
        updated_at: '2026-09-19T10:00:00Z',
        created_at: '2026-09-19T09:00:00Z',
        deleted_at: null,
      };

      const entity = noteFromRow(dbRow);
      expect(entity.id).toBe('n-123');
      expect(entity.title).toBe('Meeting Notes');
      expect(entity.body).toBe('# Notes\nContent here');
      expect(entity.pinned).toBe(true);
      expect(entity.createdAt).toBe('2026-09-19T09:00:00Z');
      expect(entity.updatedAt).toBe('2026-09-19T10:00:00Z');

      const convertedRow = noteToRow(entity);
      expect(convertedRow.title).toBe('Meeting Notes');
      expect(convertedRow.body_md).toBe('# Notes\nContent here');
      expect(convertedRow.pinned).toBe(1);
    });

    it('maps chatMessageFromRow and chatMessageToRow', () => {
      const dbRow = {
        id: 'msg-1',
        role: 'user',
        content: 'Hello assistant',
        created_at: '2026-09-19T10:00:00Z',
        updated_at: '2026-09-19T10:00:00Z',
        deleted_at: null,
      };

      const entity = chatMessageFromRow(dbRow);
      expect(entity.id).toBe('msg-1');
      expect(entity.sender).toBe('user');
      expect(entity.text).toBe('Hello assistant');
      expect(entity.timestamp).toBe('2026-09-19T10:00:00Z');

      const convertedRow = chatMessageToRow(entity);
      expect(convertedRow.role).toBe('user');
      expect(convertedRow.content).toBe('Hello assistant');
    });
  });

  describe('Hydrate and Persist', () => {
    it('hydrate loads DB rows and maps them to canonical entities', async () => {
      mockInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'db_insert' || cmd === 'db_update') return Promise.resolve(writtenRow(args));
        if (cmd === 'db_list') {
          const table = tableOf(args);
          if (table === 'alarms') {
            return Promise.resolve([
              {
                id: 'a1',
                label: 'Test Alarm',
                time: '08:00',
                days: '[]',
                repeat: 'once',
                enabled: 1,
                sound: 'gentle',
                updated_at: '2026-09-19T00:00:00Z',
                deleted_at: null,
              },
            ]);
          }
          if (table === 'tasks') {
            return Promise.resolve([
              {
                id: 't1',
                title: 'Test Task',
                status: 'open',
                updated_at: '2026-09-19T00:00:00Z',
                deleted_at: null,
              },
            ]);
          }
          if (table === 'notes') {
            return Promise.resolve([
              {
                id: 'n1',
                title: 'Note',
                body_md: 'Body',
                pinned: 0,
                updated_at: '2026-09-19T00:00:00Z',
                deleted_at: null,
              },
            ]);
          }
          if (table === 'chat_messages') {
            return Promise.resolve([
              {
                id: 'c1',
                role: 'assistant',
                content: 'Hello!',
                created_at: '2026-09-19T00:00:00Z',
                updated_at: '2026-09-19T00:00:00Z',
                deleted_at: null,
              },
            ]);
          }
          return Promise.resolve([]);
        }
        return Promise.resolve(undefined);
      });

      const state = await StoreService.hydrate();
      expect(state.alarms).toHaveLength(1);
      expect(state.alarms[0]?.id).toBe('a1');
      expect(state.alarms[0]?.title).toBe('Test Alarm');

      expect(state.tasks).toHaveLength(1);
      expect(state.tasks[0]?.id).toBe('t1');
      expect(state.tasks[0]?.done).toBe(false);

      expect(state.notes).toHaveLength(1);
      expect(state.notes[0]?.body).toBe('Body');

      expect(state.chatMessages).toHaveLength(1);
      expect(state.chatMessages[0]?.sender).toBe('assistant');
      expect(state.chatMessages[0]?.text).toBe('Hello!');
      expect(state.aiSettings.apiKey).toBe('');
    });

    it('persist writes canonical entities back to DB rows', async () => {
      mockInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'db_list') return Promise.resolve([]);
        if (cmd === 'db_insert' || cmd === 'db_update') return Promise.resolve(writtenRow(args));
        return Promise.resolve(undefined);
      });

      const sampleTask: TaskItem = {
        id: 't2',
        title: 'New Task',
        done: true,
        priority: 0,
        position: 0,
        createdAt: '2026-09-19T01:00:00Z',
      };

      const sampleAlarm: AlarmItem = {
        id: 'a2',
        title: 'Alarm 2',
        label: 'Alarm 2',
        time: '09:00',
        days: [0, 6],
        repeat: 'days',
        enabled: true,
        sound: 'soft',
      };

      await StoreService.persist({
        tasks: [sampleTask],
        alarms: [sampleAlarm],
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'db_insert',
        expect.objectContaining({
          table: 'tasks',
          row: expect.objectContaining({
            title: 'New Task',
            status: 'done',
          }),
        })
      );

      expect(mockInvoke).toHaveBeenCalledWith(
        'db_insert',
        expect.objectContaining({
          table: 'alarms',
          row: expect.objectContaining({
            label: 'Alarm 2',
            time: '09:00',
            days: '[0,6]',
            repeat: 'days',
            enabled: 1,
          }),
        })
      );
    });

    it('persist with default flags upserts without deleting unseen rows', async () => {
      const existingRow1 = {
        id: 'a1',
        label: 'Alarm 1',
        time: '08:00',
        repeat: 'daily',
        days: '[0,1,2,3,4,5,6]',
        enabled: 1,
        sound: 'gentle',
        deleted_at: null,
      };
      const existingRow2 = {
        id: 'a2',
        label: 'Alarm 2',
        time: '09:00',
        repeat: 'once',
        days: '[]',
        enabled: 1,
        sound: 'gentle',
        deleted_at: null,
      };

      mockInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'db_list') {
          return Promise.resolve([existingRow1, existingRow2]);
        }
        if (cmd === 'db_insert' || cmd === 'db_update') {
          return Promise.resolve(writtenRow(args));
        }
        return Promise.resolve(undefined);
      });

      const updatedAlarm1: AlarmItem = {
        id: 'a1',
        title: 'Alarm 1 Renamed',
        label: 'Alarm 1 Renamed',
        time: '08:15',
        repeat: 'daily',
        days: [0, 1, 2, 3, 4, 5, 6],
        enabled: true,
        sound: 'gentle',
      };

      const newAlarm3: AlarmItem = {
        id: 'a3',
        title: 'Alarm 3',
        label: 'Alarm 3',
        time: '10:00',
        repeat: 'once',
        days: [],
        enabled: true,
        sound: 'gentle',
      };

      await StoreService.persist({
        alarms: [updatedAlarm1, newAlarm3],
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'db_update',
        expect.objectContaining({
          table: 'alarms',
          id: 'a1',
          patch: expect.objectContaining({
            label: 'Alarm 1 Renamed',
            time: '08:15',
          }),
        }),
      );

      expect(mockInvoke).toHaveBeenCalledWith(
        'db_insert',
        expect.objectContaining({
          table: 'alarms',
          row: expect.objectContaining({
            id: 'a3',
            label: 'Alarm 3',
          }),
        }),
      );

      expect(mockInvoke).not.toHaveBeenCalledWith(
        'db_delete',
        expect.objectContaining({
          table: 'alarms',
          id: 'a2',
        }),
      );

      const snapshotAlarms = StoreService.snapshot().alarms;
      expect(snapshotAlarms).toHaveLength(3);
      expect(snapshotAlarms.map((a) => a.id).sort()).toEqual(['a1', 'a2', 'a3']);
    });

    it('persist with replaceAlarms=true still deletes', async () => {
      const existingRow1 = {
        id: 'a1',
        label: 'Alarm 1',
        time: '08:00',
        repeat: 'daily',
        days: '[0,1,2,3,4,5,6]',
        enabled: 1,
        sound: 'gentle',
        deleted_at: null,
      };
      const existingRow2 = {
        id: 'a2',
        label: 'Alarm 2',
        time: '09:00',
        repeat: 'once',
        days: '[]',
        enabled: 1,
        sound: 'gentle',
        deleted_at: null,
      };

      mockInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'db_list') {
          return Promise.resolve([existingRow1, existingRow2]);
        }
        if (cmd === 'db_insert' || cmd === 'db_update' || cmd === 'db_delete') {
          return Promise.resolve(writtenRow(args));
        }
        return Promise.resolve(undefined);
      });

      const updatedAlarm1: AlarmItem = {
        id: 'a1',
        title: 'Alarm 1',
        label: 'Alarm 1',
        time: '08:00',
        repeat: 'daily',
        days: [0, 1, 2, 3, 4, 5, 6],
        enabled: true,
        sound: 'gentle',
      };

      const kept = { src: '/data/assets/alarms/keep.png', kind: 'image' as const };
      await setAlarmMedia('a1', kept);
      await setAlarmMedia('a2', { src: '/data/assets/alarms/old.gif', kind: 'gif' });
      await StoreService.persist({
        alarms: [updatedAlarm1],
        replaceAlarms: true,
      });
      expect(getAlarmMedia('a1')).toEqual(kept);
      expect(getAlarmMedia('a2')).toBeNull();
      expect(mockInvoke).toHaveBeenCalledWith('delete_alarm_media_file', { path: '/data/assets/alarms/old.gif' });
      expect(mockInvoke).not.toHaveBeenCalledWith('delete_alarm_media_file', { path: kept.src });
      await setAlarmMedia('a1', null);

      expect(mockInvoke).toHaveBeenCalledWith('db_delete', {
        table: 'alarms',
        id: 'a2',
      });

      const snapshotAlarms = StoreService.snapshot().alarms;
      expect(snapshotAlarms).toHaveLength(1);
      expect(snapshotAlarms[0]?.id).toBe('a1');
    });

    it('keeps the attachment until the database confirms deletion', async () => {
      const media = { src: '/data/assets/alarms/wake.gif', kind: 'gif' as const };
      await setAlarmMedia('retry', media);
      mockInvoke.mockRejectedValueOnce(new Error('database busy')).mockResolvedValue([]);
      await deleteAlarm('retry');
      expect(getAlarmMedia('retry')).toEqual(media);
      expect(mockInvoke).not.toHaveBeenCalledWith('delete_alarm_media_file', { path: media.src });

      await deleteAlarm('retry');
      expect(getAlarmMedia('retry')).toBeNull();
      expect(mockInvoke).toHaveBeenCalledWith('delete_alarm_media_file', { path: media.src });
    });

    it('delete flow removes exactly one', async () => {
      let dbRows = [
        {
          id: 'a1',
          label: 'Alarm 1',
          time: '08:00',
          repeat: 'daily',
          days: '[0,1,2,3,4,5,6]',
          enabled: 1,
          sound: 'gentle',
          deleted_at: null,
        },
        {
          id: 'a2',
          label: 'Alarm 2',
          time: '09:00',
          repeat: 'once',
          days: '[]',
          enabled: 1,
          sound: 'gentle',
          deleted_at: null,
        },
      ];

      mockInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'db_list') {
          return Promise.resolve(dbRows);
        }
        if (cmd === 'db_delete' && args && typeof args === 'object' && 'table' in args && args.table === 'alarms') {
          const deleteId = 'id' in args ? String(args.id) : '';
          dbRows = dbRows.filter((r) => r.id !== deleteId);
          return Promise.resolve(undefined);
        }
        if (cmd === 'db_insert' || cmd === 'db_update') {
          return Promise.resolve(writtenRow(args));
        }
        return Promise.resolve(undefined);
      });

      await deleteAlarm('a1');

      expect(mockInvoke).toHaveBeenCalledWith('db_delete', {
        table: 'alarms',
        id: 'a1',
      });

      const remainingAlarm2: AlarmItem = {
        id: 'a2',
        title: 'Alarm 2',
        label: 'Alarm 2',
        time: '09:00',
        repeat: 'once',
        days: [],
        enabled: true,
        sound: 'gentle',
      };
      await StoreService.persist({ alarms: [remainingAlarm2] });

      expect(mockInvoke).not.toHaveBeenCalledWith('db_delete', {
        table: 'alarms',
        id: 'a2',
      });

      expect(dbRows).toHaveLength(1);
      expect(dbRows[0]?.id).toBe('a2');
      expect(StoreService.snapshot().alarms).toHaveLength(1);
      expect(StoreService.snapshot().alarms[0]?.id).toBe('a2');
    });

    it('preference alarmer_* to tempo_* rename happens correctly', async () => {
      StoreService.setPreference('alarmer_theme', 'dark');
      expect(mockInvoke).toHaveBeenCalledWith('db_pref_set', {
        key: 'tempo_theme',
        value: '"dark"',
      });

      expect(StoreService.getPreference('alarmer_theme', 'system')).toBe('dark');
      expect(StoreService.getPreference('tempo_theme', 'system')).toBe('dark');
    });

    it('exportJson strips apiKey', async () => {
      mockInvoke.mockResolvedValue(undefined);
      const json = await StoreService.exportJson();
      const parsed = JSON.parse(json) as { aiSettings?: { apiKey?: string } };
      expect(parsed.aiSettings?.apiKey).toBe('');
    });

    it('importJson accepts valid backup and rejects invalid JSON', async () => {
      await expect(StoreService.importJson('{ invalid')).rejects.toThrow(/не является корректным JSON/);
      await expect(StoreService.importJson('{"random": 123}')).rejects.toThrow(/не похож на резервную копию/);

      mockInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'db_list') return Promise.resolve([]);
        if (cmd === 'db_insert') return Promise.resolve(writtenRow(args));
        return Promise.resolve(undefined);
      });

      const validBackup = JSON.stringify({
        alarms: [{ id: 'a3', label: 'Imported', time: '10:00', days: [], repeat: 'once', enabled: 1 }],
        tasks: [{ id: 't3', title: 'Imported task', status: 'open' }],
      });

      const imported = await StoreService.importJson(validBackup);
      expect(imported.alarms.some((a) => a.id === 'a3')).toBe(true);
      expect(imported.tasks.some((t) => t.id === 't3')).toBe(true);
    });

    it('exportJson -> clean profile -> importJson round-trips safe preferences and strips secrets/history (C0)', async () => {
      mockInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'db_list') return Promise.resolve([]);
        if (cmd === 'db_insert' || cmd === 'db_update') return Promise.resolve(writtenRow(args));
        return Promise.resolve(undefined);
      });

      await StoreService.setPreference('tempo_accent', 'teal');
      await StoreService.setPreference('tempo_font_size', 16);
      await StoreService.setPreference('tempo_gcal_token', 'synthetic-gcal-secret');
      await StoreService.setPreference('tempo_live_sessions_history', [{ id: 's1' }]);
      await StoreService.setPreference('translate_key_deepl', 'synthetic-deepl-secret');

      const exported = await StoreService.exportJson();
      const parsed = JSON.parse(exported) as { preferences: Record<string, unknown> };
      expect(parsed.preferences.tempo_accent).toBe('teal');
      expect(parsed.preferences.tempo_font_size).toBe(16);
      expect(parsed.preferences.tempo_gcal_token).toBeUndefined();
      expect(parsed.preferences.tempo_live_sessions_history).toBeUndefined();
      expect(parsed.preferences.translate_key_deepl).toBeUndefined();

      // Simulate clean profile restart + import (plus a legacy payload with secret injection attempt)
      StoreService.resetCache();
      expect(StoreService.getPreference('tempo_accent', 'white')).toBe('white');

      const withInjectedSecret = JSON.stringify({
        state: {
          preferences: {
            ...parsed.preferences,
            alarmer_theme_mode: 'dark',
            tempo_gcal_token: 'evil-injected-token',
          },
        },
      });
      await StoreService.importJson(withInjectedSecret);
      expect(StoreService.getPreference('tempo_accent', 'white')).toBe('teal');
      expect(StoreService.getPreference('tempo_font_size', 14)).toBe(16);
      expect(StoreService.getPreference('tempo_theme_mode', 'light')).toBe('dark');
      expect(StoreService.getPreference('tempo_gcal_token', '')).toBe('');
    });
  });
});
