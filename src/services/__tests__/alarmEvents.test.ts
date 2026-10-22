import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  recordAlarmEvent,
  listAlarmEvents,
  alarmStats,
  _clearRecentlyRecordedForTest,
  type AlarmEventRow,
} from '../alarmEvents';
import type { EntityMeta } from '../db';

const mockStore = new Map<string, AlarmEventRow>();

vi.mock('../db', () => ({
  repo: () => ({
    all: vi.fn(async () => Array.from(mockStore.values()).filter((r) => !r.deleted_at)),
    byId: vi.fn(async (id: string) => {
      const item = mockStore.get(id);
      if (!item || item.deleted_at) return null;
      return item;
    }),
    insert: vi.fn(async (data: Omit<AlarmEventRow, keyof EntityMeta>) => {
      const id = 'ev-' + Math.random().toString(36).slice(2, 9);
      const now = new Date().toISOString();
      const row: AlarmEventRow = {
        id,
        alarm_id: data.alarm_id,
        label: data.label,
        kind: data.kind,
        fired_at: data.fired_at,
        updated_at: now,
        deleted_at: null,
      };
      mockStore.set(id, row);
      return row;
    }),
    update: vi.fn(async (id: string, patch: Partial<Omit<AlarmEventRow, keyof EntityMeta>>) => {
      const existing = mockStore.get(id);
      if (!existing || existing.deleted_at) throw new Error(`Not found: ${id}`);
      const updated: AlarmEventRow = {
        ...existing,
        ...patch,
        updated_at: new Date().toISOString(),
      };
      mockStore.set(id, updated);
      return updated;
    }),
    remove: vi.fn(async (id: string) => {
      const existing = mockStore.get(id);
      if (existing) {
        existing.deleted_at = new Date().toISOString();
      }
    }),
  }),
}));

describe('alarmEvents service (Slice A / R04)', () => {
  beforeEach(() => {
    mockStore.clear();
    _clearRecentlyRecordedForTest();
  });

  describe('recordAlarmEvent & listAlarmEvents round-trip', () => {
    it('records and lists alarm events with mapped camelCase fields and newest-first sort', async () => {
      await recordAlarmEvent('alarm-1', 'Morning Stretch', 'fired', '2026-09-25T08:00:00.000Z');
      await recordAlarmEvent('alarm-1', 'Morning Stretch', 'done', '2026-09-25T08:02:00.000Z');
      await recordAlarmEvent('alarm-2', 'Hydration', 'snoozed', '2026-09-25T09:00:00.000Z');

      const events = await listAlarmEvents();
      expect(events).toHaveLength(3);

      // Newest first
      expect(events[0]).toMatchObject({
        alarmId: 'alarm-2',
        label: 'Hydration',
        kind: 'snoozed',
        firedAt: '2026-09-25T09:00:00.000Z',
      });
      expect(events[1]).toMatchObject({
        alarmId: 'alarm-1',
        label: 'Morning Stretch',
        kind: 'done',
        firedAt: '2026-09-25T08:02:00.000Z',
      });
      expect(events[2]).toMatchObject({
        alarmId: 'alarm-1',
        label: 'Morning Stretch',
        kind: 'fired',
        firedAt: '2026-09-25T08:00:00.000Z',
      });
    });
  });

  describe('deduplication rules', () => {
    it('dedupes missed events to once per alarm per calendar day', async () => {
      // First missed on 2026-09-25 -> recorded
      await recordAlarmEvent('alarm-1', 'Morning Alarm', 'missed', '2026-09-25T08:00:00.000Z');
      expect(mockStore.size).toBe(1);

      // Duplicate missed on same day (e.g. app reopened later that afternoon) -> ignored
      await recordAlarmEvent('alarm-1', 'Morning Alarm', 'missed', '2026-09-25T14:30:00.000Z');
      expect(mockStore.size).toBe(1);

      // Different alarm on the same day -> recorded
      await recordAlarmEvent('alarm-2', 'Lunch Walk', 'missed', '2026-09-25T12:00:00.000Z');
      expect(mockStore.size).toBe(2);

      // Same alarm-1 on the NEXT day -> recorded
      await recordAlarmEvent('alarm-1', 'Morning Alarm', 'missed', '2026-09-26T08:00:00.000Z');
      expect(mockStore.size).toBe(3);
    });

    it('dedupes fired events to one per alarm per minute', async () => {
      // First firing at 08:00:10 -> recorded
      await recordAlarmEvent('alarm-1', 'Interval Bell', 'fired', '2026-09-25T08:00:10.000Z');
      expect(mockStore.size).toBe(1);

      // Second firing within same minute at 08:00:45 (e.g. window reopened) -> ignored
      await recordAlarmEvent('alarm-1', 'Interval Bell', 'fired', '2026-09-25T08:00:45.000Z');
      expect(mockStore.size).toBe(1);

      // Different alarm in the same minute -> recorded
      await recordAlarmEvent('alarm-2', 'Posture Check', 'fired', '2026-09-25T08:00:20.000Z');
      expect(mockStore.size).toBe(2);

      // Same alarm in the next minute (08:01:05) -> recorded
      await recordAlarmEvent('alarm-1', 'Interval Bell', 'fired', '2026-09-25T08:01:05.000Z');
      expect(mockStore.size).toBe(3);
    });
  });

  describe('alarmStats aggregates', () => {
    it('handles empty database gracefully', async () => {
      const stats = await alarmStats(undefined, new Date(2026, 8, 25));
      expect(stats).toEqual({
        fired: 0,
        done: 0,
        missed: 0,
        snoozed: 0,
        completionRate: 0,
        streakDays: 0,
        perAlarm: [],
        missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
        missedByHour: Array(24).fill(0),
        worstWeekday: 0,
        worstHour: 0,
      });
    });

    it('calculates completionRate correctly and clamps to 0..1', async () => {
      // 4 fired, 3 done -> 3 / 4 = 0.75
      await recordAlarmEvent('alarm-1', 'Task 1', 'fired', '2026-09-25T08:00:00.000Z');
      await recordAlarmEvent('alarm-1', 'Task 1', 'fired', '2026-09-25T09:00:00.000Z');
      await recordAlarmEvent('alarm-2', 'Task 2', 'fired', '2026-09-25T10:00:00.000Z');
      await recordAlarmEvent('alarm-2', 'Task 2', 'fired', '2026-09-25T11:00:00.000Z');

      await recordAlarmEvent('alarm-1', 'Task 1', 'done', '2026-09-25T08:05:00.000Z');
      await recordAlarmEvent('alarm-1', 'Task 1', 'done', '2026-09-25T09:05:00.000Z');
      await recordAlarmEvent('alarm-2', 'Task 2', 'done', '2026-09-25T10:05:00.000Z');

      const stats = await alarmStats(undefined, new Date(2026, 8, 25));
      expect(stats.fired).toBe(4);
      expect(stats.done).toBe(3);
      expect(stats.completionRate).toBe(0.75);
    });

    it('calculates streakDays for consecutive days with at least one done', async () => {
      const now = new Date(2026, 8, 25, 12, 0, 0); // 2026-09-25 local

      // 3 consecutive days ending today: 2026-09-23, 2026-09-24, 2026-09-25
      await recordAlarmEvent('alarm-1', 'Workout', 'done', new Date(2026, 8, 23, 10, 0).toISOString());
      await recordAlarmEvent('alarm-1', 'Workout', 'done', new Date(2026, 8, 24, 10, 0).toISOString());
      await recordAlarmEvent('alarm-1', 'Workout', 'done', new Date(2026, 8, 25, 10, 0).toISOString());

      const stats = await alarmStats(undefined, now);
      expect(stats.streakDays).toBe(3);
    });

    it('preserves streak if today has not completed yet but yesterday was completed', async () => {
      const now = new Date(2026, 8, 25, 8, 0, 0);

      // Yesterday and day before yesterday
      await recordAlarmEvent('alarm-1', 'Workout', 'done', new Date(2026, 8, 23, 10, 0).toISOString());
      await recordAlarmEvent('alarm-1', 'Workout', 'done', new Date(2026, 8, 24, 10, 0).toISOString());

      const stats = await alarmStats(undefined, now);
      expect(stats.streakDays).toBe(2);
    });

    it('resets streak to 0 if yesterday was missed and today has no done yet', async () => {
      const now = new Date(2026, 8, 25, 8, 0, 0);

      // Active 3 days ago, but 2026-09-24 had no done
      await recordAlarmEvent('alarm-1', 'Workout', 'done', new Date(2026, 8, 22, 10, 0).toISOString());

      const stats = await alarmStats(undefined, now);
      expect(stats.streakDays).toBe(0);
    });

    it('sorts perAlarm breakdown by fired desc, then done desc', async () => {
      // alarm-A: 5 fired, 2 done
      for (let i = 0; i < 5; i++) {
        await recordAlarmEvent('alarm-A', 'Alarm A', 'fired', `2026-09-25T0${i}:00:00.000Z`);
      }
      await recordAlarmEvent('alarm-A', 'Alarm A', 'done', '2026-09-25T00:01:00.000Z');
      await recordAlarmEvent('alarm-A', 'Alarm A', 'done', '2026-09-25T01:01:00.000Z');

      // alarm-B: 10 fired, 7 done
      for (let i = 0; i < 10; i++) {
        const hour = String(i).padStart(2, '0');
        await recordAlarmEvent('alarm-B', 'Alarm B', 'fired', `2026-09-25T${hour}:10:00.000Z`);
      }
      for (let i = 0; i < 7; i++) {
        const hour = String(i).padStart(2, '0');
        await recordAlarmEvent('alarm-B', 'Alarm B', 'done', `2026-09-25T${hour}:15:00.000Z`);
      }

      // alarm-C: 5 fired, 4 done (tied fired with A, but higher done)
      for (let i = 0; i < 5; i++) {
        await recordAlarmEvent('alarm-C', 'Alarm C', 'fired', `2026-09-25T0${i}:20:00.000Z`);
      }
      for (let i = 0; i < 4; i++) {
        await recordAlarmEvent('alarm-C', 'Alarm C', 'done', `2026-09-25T0${i}:25:00.000Z`);
      }

      const stats = await alarmStats(undefined, new Date(2026, 8, 25));

      expect(stats.perAlarm).toHaveLength(3);
      expect(stats.perAlarm[0]).toMatchObject({
        alarmId: 'alarm-B',
        label: 'Alarm B',
        fired: 10,
        done: 7,
      });
      expect(stats.perAlarm[1]).toMatchObject({
        alarmId: 'alarm-C',
        label: 'Alarm C',
        fired: 5,
        done: 4,
      });
      expect(stats.perAlarm[2]).toMatchObject({
        alarmId: 'alarm-A',
        label: 'Alarm A',
        fired: 5,
        done: 2,
      });
    });

    it('filters aggregates when rangeDays is specified', async () => {
      const now = new Date(2026, 8, 25, 12, 0, 0);

      // Event today (in 7d range)
      await recordAlarmEvent('alarm-1', 'Active', 'fired', new Date(2026, 8, 25, 9, 0).toISOString());
      await recordAlarmEvent('alarm-1', 'Active', 'done', new Date(2026, 8, 25, 9, 1).toISOString());

      // Event 2 days ago (in 7d range)
      await recordAlarmEvent('alarm-1', 'Active', 'fired', new Date(2026, 8, 23, 9, 0).toISOString());
      await recordAlarmEvent('alarm-1', 'Active', 'done', new Date(2026, 8, 23, 9, 1).toISOString());

      // Event 15 days ago (outside 7d range)
      await recordAlarmEvent('alarm-2', 'Old', 'fired', new Date(2026, 8, 10, 9, 0).toISOString());
      await recordAlarmEvent('alarm-2', 'Old', 'done', new Date(2026, 8, 10, 9, 1).toISOString());

      const stats7d = await alarmStats(7, now);
      expect(stats7d.fired).toBe(2);
      expect(stats7d.done).toBe(2);
      expect(stats7d.perAlarm).toHaveLength(1);
      expect(stats7d.perAlarm[0].alarmId).toBe('alarm-1');

      const statsAll = await alarmStats(undefined, now);
      expect(statsAll.fired).toBe(3);
      expect(statsAll.done).toBe(3);
      expect(statsAll.perAlarm).toHaveLength(2);
    });
  });
});
