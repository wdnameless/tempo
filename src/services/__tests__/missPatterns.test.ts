import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  recordAlarmEvent,
  alarmStats,
  _clearRecentlyRecordedForTest,
  type AlarmEventRow,
} from '../alarmEvents';
import { AICompilerService, KNOWN_ACTIONS } from '../aiCompiler';
import type { EntityMeta } from '../db';

const mockStore = new Map<string, AlarmEventRow>();

vi.mock('../db', () => ({
  repo: () => ({
    all: vi.fn(async () => Array.from(mockStore.values()).filter((r) => !r.deleted_at)),
    byId: vi.fn(async (id: string) => mockStore.get(id)),
    insert: vi.fn(async (data: Omit<AlarmEventRow, keyof EntityMeta>) => {
      const id = `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const row: AlarmEventRow = {
        id,
        updated_at: new Date().toISOString(),
        deleted_at: null,
        ...data,
      };
      mockStore.set(id, row);
      return row;
    }),
    update: vi.fn(async (id: string, patch: Partial<Omit<AlarmEventRow, keyof EntityMeta>>) => {
      const existing = mockStore.get(id);
      if (!existing) return null;
      const updated = { ...existing, ...patch, updated_at: new Date().toISOString() };
      mockStore.set(id, updated);
      return updated;
    }),
    remove: vi.fn(async (id: string) => {
      const existing = mockStore.get(id);
      if (existing) {
        existing.deleted_at = new Date().toISOString();
        mockStore.set(id, existing);
      }
    }),
  }),
}));

describe('T1 MissPatterns (R01, R04i)', () => {
  beforeEach(() => {
    mockStore.clear();
    _clearRecentlyRecordedForTest();
  });

  describe('R01: Buckets correct (missedByWeekday, missedByHour, worstWeekday, worstHour)', () => {
    it('aggregates missed and snoozed events into correct weekday (0=Sun) and hour (0..23) buckets', async () => {
      const now = new Date(2026, 9, 25, 23, 59, 59); // 2026-10-25 is a Sunday (0)
      await recordAlarmEvent('alarm-1', 'Morning', 'missed', new Date(2026, 9, 25, 9, 0));
      // Sunday (0) at 14:00 - snoozed
      await recordAlarmEvent('alarm-2', 'Lunch', 'snoozed', new Date(2026, 9, 25, 14, 0));
      // Friday (5) at 09:00 - missed (2026-10-23 is Friday)
      await recordAlarmEvent('alarm-1', 'Morning', 'missed', new Date(2026, 9, 23, 9, 0));

      const stats = await alarmStats(7, now);

      expect(stats.missedByWeekday).toHaveLength(7);
      expect(stats.missedByHour).toHaveLength(24);

      // Sunday (0) has 2 (1 missed + 1 snoozed)
      expect(stats.missedByWeekday[0]).toBe(2);
      // Friday (5) has 1 (1 missed)
      expect(stats.missedByWeekday[5]).toBe(1);
      // Monday..Thursday, Saturday have 0
      expect(stats.missedByWeekday[1]).toBe(0);
      expect(stats.missedByWeekday[2]).toBe(0);
      expect(stats.missedByWeekday[3]).toBe(0);
      expect(stats.missedByWeekday[4]).toBe(0);
      expect(stats.missedByWeekday[6]).toBe(0);

      // Hour 9 has 2
      expect(stats.missedByHour[9]).toBe(2);
      // Hour 14 has 1
      expect(stats.missedByHour[14]).toBe(1);
      // Other hours have 0
      expect(stats.missedByHour[0]).toBe(0);
      expect(stats.missedByHour[12]).toBe(0);

      // Worst weekday and worst hour
      expect(stats.worstWeekday).toBe(0); // Sunday had 2
      expect(stats.worstHour).toBe(9); // 09:00 had 2
    });
  });
  describe('R04i: Trend boundaries (up / flat / down ±5pp)', () => {
    it('evaluates adherence trend across window halves with exact ±5pp boundary rules', async () => {
      // 14-day window: 2026-10-08 to 2026-10-21 (midpoint ~ 2026-10-15)
      const now = new Date(2026, 9, 21, 23, 59, 59);

      // Alarm-UP: Half 1 (50%) -> Half 2 (67%) => +17pp > 5pp => 'up'
      await recordAlarmEvent('alarm-up', 'Up', 'fired', new Date(2026, 9, 10, 10, 0));
      await recordAlarmEvent('alarm-up', 'Up', 'fired', new Date(2026, 9, 11, 10, 0));
      await recordAlarmEvent('alarm-up', 'Up', 'done', new Date(2026, 9, 10, 10, 5)); // 1/2 = 50%
      await recordAlarmEvent('alarm-up', 'Up', 'fired', new Date(2026, 9, 18, 10, 0));
      await recordAlarmEvent('alarm-up', 'Up', 'fired', new Date(2026, 9, 19, 10, 0));
      await recordAlarmEvent('alarm-up', 'Up', 'fired', new Date(2026, 9, 20, 10, 0));
      await recordAlarmEvent('alarm-up', 'Up', 'done', new Date(2026, 9, 18, 10, 5));
      await recordAlarmEvent('alarm-up', 'Up', 'done', new Date(2026, 9, 19, 10, 5)); // 2/3 = 66.7% > 50 + 5

      // Alarm-FLAT-POS: Half 1 (50%) -> Half 2 (55%) => +5pp exactly => 'flat'
      // 20 fired in H1 (distinct minutes), 10 done (50%)
      for (let i = 0; i < 20; i++) {
        await recordAlarmEvent('alarm-flat-pos', 'Flat Pos', 'fired', new Date(2026, 9, 9, Math.floor(i / 2), (i % 2) * 30, 0));
        if (i < 10) {
          await recordAlarmEvent('alarm-flat-pos', 'Flat Pos', 'done', new Date(2026, 9, 9, Math.floor(i / 2), (i % 2) * 30, 15));
        }
      }
      // 20 fired in H2 (distinct minutes), 11 done (55%) => diff = +5pp => flat
      for (let i = 0; i < 20; i++) {
        await recordAlarmEvent('alarm-flat-pos', 'Flat Pos', 'fired', new Date(2026, 9, 17, Math.floor(i / 2), (i % 2) * 30, 0));
        if (i < 11) {
          await recordAlarmEvent('alarm-flat-pos', 'Flat Pos', 'done', new Date(2026, 9, 17, Math.floor(i / 2), (i % 2) * 30, 15));
        }
      }

      // Alarm-FLAT-NEG: Half 1 (50%) -> Half 2 (45%) => -5pp exactly => 'flat'
      for (let i = 0; i < 20; i++) {
        await recordAlarmEvent('alarm-flat-neg', 'Flat Neg', 'fired', new Date(2026, 9, 10, Math.floor(i / 2), (i % 2) * 30, 0));
        if (i < 10) {
          await recordAlarmEvent('alarm-flat-neg', 'Flat Neg', 'done', new Date(2026, 9, 10, Math.floor(i / 2), (i % 2) * 30, 15));
        }
      }
      for (let i = 0; i < 20; i++) {
        await recordAlarmEvent('alarm-flat-neg', 'Flat Neg', 'fired', new Date(2026, 9, 18, Math.floor(i / 2), (i % 2) * 30, 0));
        if (i < 9) {
          await recordAlarmEvent('alarm-flat-neg', 'Flat Neg', 'done', new Date(2026, 9, 18, Math.floor(i / 2), (i % 2) * 30, 15));
        }
      }

      // Alarm-DOWN: Half 1 (100%) -> Half 2 (0%) => -100pp < -5pp => 'down'
      await recordAlarmEvent('alarm-down', 'Down', 'fired', new Date(2026, 9, 10, 8, 0));
      await recordAlarmEvent('alarm-down', 'Down', 'done', new Date(2026, 9, 10, 8, 5)); // 1/1 = 100%
      await recordAlarmEvent('alarm-down', 'Down', 'fired', new Date(2026, 9, 19, 8, 0));
      await recordAlarmEvent('alarm-down', 'Down', 'fired', new Date(2026, 9, 20, 8, 0)); // 0/2 = 0% => down

      const stats = await alarmStats(14, now);

      const upItem = stats.perAlarm.find((p) => p.alarmId === 'alarm-up');
      const flatPosItem = stats.perAlarm.find((p) => p.alarmId === 'alarm-flat-pos');
      const flatNegItem = stats.perAlarm.find((p) => p.alarmId === 'alarm-flat-neg');
      const downItem = stats.perAlarm.find((p) => p.alarmId === 'alarm-down');

      expect(upItem?.trend).toBe('up');
      expect(flatPosItem?.trend).toBe('flat');
      expect(flatNegItem?.trend).toBe('flat');
      expect(downItem?.trend).toBe('down');
    });
  });

  describe('R04i: missStreak (trailing consecutive, reset on done)', () => {
    it('counts trailing consecutive missed/snoozed events and resets streak to 0 on done', async () => {
      const now = new Date('2026-10-21T12:00:00Z');

      // Alarm-A: missed, snoozed, missed -> streak = 3
      await recordAlarmEvent('alarm-A', 'Alarm A', 'missed', '2026-10-19T08:00:00.000Z');
      await recordAlarmEvent('alarm-A', 'Alarm A', 'snoozed', '2026-10-20T08:00:00.000Z');
      await recordAlarmEvent('alarm-A', 'Alarm A', 'missed', '2026-10-21T08:00:00.000Z');

      // Alarm-B: missed, missed, then done -> streak = 0 (reset on done)
      await recordAlarmEvent('alarm-B', 'Alarm B', 'missed', '2026-10-19T09:00:00.000Z');
      await recordAlarmEvent('alarm-B', 'Alarm B', 'missed', '2026-10-20T09:00:00.000Z');
      await recordAlarmEvent('alarm-B', 'Alarm B', 'done', '2026-10-21T09:00:00.000Z');

      // Alarm-C: missed, done, then missed -> streak = 1 (reset on done, then 1 new miss)
      await recordAlarmEvent('alarm-C', 'Alarm C', 'missed', '2026-10-19T10:00:00.000Z');
      await recordAlarmEvent('alarm-C', 'Alarm C', 'done', '2026-10-20T10:00:00.000Z');
      await recordAlarmEvent('alarm-C', 'Alarm C', 'missed', '2026-10-21T10:00:00.000Z');

      const stats = await alarmStats(7, now);

      const itemA = stats.perAlarm.find((p) => p.alarmId === 'alarm-A');
      const itemB = stats.perAlarm.find((p) => p.alarmId === 'alarm-B');
      const itemC = stats.perAlarm.find((p) => p.alarmId === 'alarm-C');

      expect(itemA?.missStreak).toBe(3);
      expect(itemB?.missStreak).toBe(0);
      expect(itemC?.missStreak).toBe(1);
    });
  });

  describe('R01, R04i: AICompiler get_miss_patterns action execution', () => {
    it('KNOWN_ACTIONS includes get_miss_patterns and executeAction returns structured patterns', async () => {
      expect(KNOWN_ACTIONS.get_miss_patterns).toBe(true);

      const fixedNow = new Date(2026, 9, 25, 12, 0, 0);
      await recordAlarmEvent('alarm-x', 'Workout', 'fired', new Date(2026, 9, 25, 8, 0));
      await recordAlarmEvent('alarm-x', 'Workout', 'missed', new Date(2026, 9, 25, 8, 0));

      const outcome = await AICompilerService.executeAction({
        action: 'get_miss_patterns',
        explanation: 'Анализ пропусков',
        days: 7,
        now: fixedNow,
      } as unknown as Parameters<typeof AICompilerService.executeAction>[0]);
      expect(outcome.action).toBe('get_miss_patterns');
      expect(outcome.missPatterns).toBeDefined();
      expect(outcome.missPatterns!.missedByWeekday).toHaveLength(7);
      expect(outcome.missPatterns!.missedByHour).toHaveLength(24);
      expect(outcome.missPatterns!.worstWeekday).toBe(0); // Sunday
      expect(outcome.missPatterns!.worstHour).toBe(8);
      expect(outcome.missPatterns!.perAlarm).toHaveLength(1);
      expect(outcome.missPatterns!.perAlarm[0]).toEqual({
        alarmId: 'alarm-x',
        label: 'Workout',
        adherencePct: 0,
        trend: 'flat',
        missStreak: 1,
      });
    });
  });
});
