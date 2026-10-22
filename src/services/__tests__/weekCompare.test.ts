import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computeWeekCompare, type WeekCompareResult } from '../stats';
import { StoredSession } from '../sessionStore';
import * as sessionStore from '../sessionStore';
import * as alarmEventsService from '../alarmEvents';
import { AICompilerService, KNOWN_ACTIONS } from '../aiCompiler';

describe('T2 WeekCompare (R02)', () => {
  const fixedNow = new Date('2026-10-21T12:00:00Z');

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('KNOWN_ACTIONS and parser', () => {
    it('registers get_week_compare as a known action', () => {
      expect(KNOWN_ACTIONS.get_week_compare).toBe(true);
    });

    it('parses get_week_compare from valid JSON plan', () => {
      const plan = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'get_week_compare',
          explanation: 'Сравнить текущую неделю с прошлой',
        }),
      );
      expect(plan.action).toBe('get_week_compare');
    });
  });

  describe('computeWeekCompare pure unit tests', () => {
    it('calculates deltas correctly when both windows have data (cur7d - prev7d)', () => {
      // 2026-10-21 is a Wednesday.
      // Current week Monday is 2026-10-19.
      // Previous week Monday is 2026-10-12.
      const sessions: StoredSession[] = [
        {
          id: 's_prev',
          kind: 'pomodoro',
          started_at: '2026-10-14T10:00:00Z',
          ended_at: '2026-10-14T10:30:00Z',
          duration_sec: 1800,
          completed: true,
          task_id: null,
        },
        {
          id: 's_cur',
          kind: 'pomodoro',
          started_at: '2026-10-20T10:00:00Z',
          ended_at: '2026-10-20T11:00:00Z',
          duration_sec: 3600,
          completed: true,
          task_id: null,
        },
      ];

      const curAlarmStats = {
        fired: 10,
        done: 8,
        missed: 2,
        snoozed: 1,
        completionRate: 0.8,
      };

      const prevAlarmStats = {
        fired: 10,
        done: 6,
        missed: 4,
        snoozed: 2,
        completionRate: 0.6,
      };

      const result: WeekCompareResult = computeWeekCompare({
        sessions,
        curAlarmStats,
        prevAlarmStats,
        now: fixedNow,
      });

      expect(result.insufficientData).toBe(false);
      // cur 80% - prev 60% = +20pp
      expect(result.completionPctDelta).toBe(20);
      // cur 3600 - prev 1800 = +1800s
      expect(result.focusSecDelta).toBe(1800);
      // cur 2 missed - prev 4 missed = -2
      expect(result.missedDelta).toBe(-2);
    });

    it('empty-prev honesty: flags insufficientData and fabricates no deltas when prior week has no data', () => {
      const sessions: StoredSession[] = [
        {
          id: 's_cur',
          kind: 'pomodoro',
          started_at: '2026-10-20T10:00:00Z',
          ended_at: '2026-10-20T11:00:00Z',
          duration_sec: 3600,
          completed: true,
          task_id: null,
        },
      ];

      const curAlarmStats = {
        fired: 5,
        done: 5,
        missed: 0,
        snoozed: 0,
        completionRate: 1,
      };

      // Prior week alarmStats empty (all 0s or null)
      const prevAlarmStats = {
        fired: 0,
        done: 0,
        missed: 0,
        snoozed: 0,
        completionRate: 0,
      };

      const result: WeekCompareResult = computeWeekCompare({
        sessions,
        curAlarmStats,
        prevAlarmStats,
        now: fixedNow,
      });

      expect(result.insufficientData).toBe(true);
      // No fabricated deltas
      expect(result.completionPctDelta).toBeUndefined();
      expect(result.focusSecDelta).toBeUndefined();
      expect(result.missedDelta).toBeUndefined();
    });

    it('empty-prev honesty: flags insufficientData when prevAlarmStats is null and sessions are empty', () => {
      const result = computeWeekCompare({
        sessions: [],
        curAlarmStats: { fired: 5, done: 4, missed: 1, snoozed: 0 },
        prevAlarmStats: null,
        now: fixedNow,
      });
      expect(result.insufficientData).toBe(true);
    });

    it('executes get_week_compare via AICompilerService with full deltas', async () => {
      const mockSessions: StoredSession[] = [
        {
          id: 's_prev',
          kind: 'pomodoro',
          started_at: '2026-10-14T10:00:00Z',
          ended_at: '2026-10-14T10:30:00Z',
          duration_sec: 1800,
          completed: true,
          task_id: null,
        },
        {
          id: 's_cur',
          kind: 'pomodoro',
          started_at: '2026-10-20T10:00:00Z',
          ended_at: '2026-10-20T11:00:00Z',
          duration_sec: 3600,
          completed: true,
          task_id: null,
        },
      ];
      vi.spyOn(sessionStore, 'listSessions').mockResolvedValue(mockSessions);
      vi.spyOn(alarmEventsService, 'alarmStats').mockImplementation(async (_days, targetDate) => {
        const d = targetDate || fixedNow;
        // If targetDate is prevWeek (older than 2026-10-15)
        if (d.getTime() < new Date('2026-10-15T00:00:00Z').getTime()) {
          return {
            fired: 10,
            done: 5,
            missed: 5,
            snoozed: 1,
            completionRate: 0.5,
            streakDays: 2,
            perAlarm: [],
            missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
            missedByHour: new Array(24).fill(0),
            worstWeekday: 0,
            worstHour: 0,
          };
        }
        // Current week
        return {
          fired: 10,
          done: 9,
          missed: 1,
          snoozed: 0,
          completionRate: 0.9,
          streakDays: 4,
          perAlarm: [],
          missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
          missedByHour: new Array(24).fill(0),
          worstWeekday: 0,
          worstHour: 0,
        };
      });

      const outcome = await AICompilerService.executeAction({
        action: 'get_week_compare',
        explanation: 'Сравнение с прошлой неделей',
        now: fixedNow,
      });

      // cur 3600 - prev 1800 = +1800s
      expect(outcome.weekCompare!.focusSecDelta).toBe(1800);
      // cur 1 missed - prev 5 missed = -4
      expect(outcome.weekCompare!.missedDelta).toBe(-4);
      expect(outcome.explanation).toContain('Сравнение с прошлой неделей');
      expect(outcome.explanation).toContain('+40 п.п.');
    });

    it('executes get_week_compare with empty prior week and reports insufficientData', async () => {
      vi.spyOn(sessionStore, 'listSessions').mockResolvedValue([]);
      vi.spyOn(alarmEventsService, 'alarmStats').mockResolvedValue({
        fired: 0,
        done: 0,
        missed: 0,
        snoozed: 0,
        completionRate: 0,
        streakDays: 0,
        perAlarm: [],
        missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
        missedByHour: new Array(24).fill(0),
        worstWeekday: 0,
        worstHour: 0,
      });

      const outcome = await AICompilerService.executeAction({
        action: 'get_week_compare',
        explanation: 'Сравнить недели',
        now: fixedNow,
      });

      expect(outcome.action).toBe('get_week_compare');
      expect(outcome.weekCompare).toBeDefined();
      expect(outcome.weekCompare!.insufficientData).toBe(true);
      expect(outcome.weekCompare!.completionPctDelta).toBeUndefined();
      expect(outcome.explanation).toContain('Недостаточно данных за прошлую неделю');
    });
  });
});
