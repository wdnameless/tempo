import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AICompilerService } from '../aiCompiler';
import * as alarmsService from '../alarms';
import * as sessionStore from '../sessionStore';
import * as alarmEventsService from '../alarmEvents';
import * as eventsService from '../events';
import type { Alarm } from '../alarms';
import type { StoredSession } from '../sessionStore';
import type { AlarmEvent } from '../alarmEvents';
import type { CalendarEvent } from '../events';

/**
 * Counts scalar fields in a structure.
 * Arrays count as 1 container field (individual elements inside arrays are omitted from the budget count).
 */
function countScalarFields(obj: unknown, prefix = ''): { count: number; fields: string[] } {
  const fields: string[] = [];

  function recurse(val: unknown, path: string) {
    if (val === null || val === undefined) {
      fields.push(`${path} (null/undefined)`);
      return;
    }
    if (Array.isArray(val)) {
      // Arrays count as 1 container, inner elements do not add individual scalar budget
      fields.push(`${path} [Array container, length=${val.length}]`);
      return;
    }
    if (typeof val === 'object') {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        const nextPath = path ? `${path}.${k}` : k;
        recurse(v, nextPath);
      }
      return;
    }
    fields.push(`${path} (${typeof val}: ${val})`);
  }

  recurse(obj, prefix);
  return { count: fields.length, fields };
}

describe('T4 BudgetGuard (R06)', () => {
  const fixedNow = new Date('2026-10-21T12:00:00Z');

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Budget test for heavy synthetic user (200 alarms, 30d sessions, 50 events)', () => {
    it('enforces scalar-field count <= ~40 in digest and preserves legacy limits on raw events', async () => {
      // 1. Heavy user: 200 alarms
      const heavyAlarms: Alarm[] = Array.from({ length: 200 }, (_, i) => ({
        id: `alarm-${i}`,
        label: `Alarm ${i}`,
        time: '08:00',
        repeat: 'daily' as const,
        enabled: true,
        sound: 'gentle',
        days: [1, 2, 3, 4, 5],
        note: `Note for alarm ${i}`,
      }));

      // 2. Heavy user: 30 days of sessions (4 sessions/day = 120 sessions)
      const heavySessions: StoredSession[] = Array.from({ length: 120 }, (_, i) => ({
        id: `sess-${i}`,
        kind: 'pomodoro' as const,
        started_at: new Date(2026, 9, (i % 30) + 1, 10, 0).toISOString(),
        ended_at: new Date(2026, 9, (i % 30) + 1, 10, 25).toISOString(),
        duration_sec: 1500,
        completed: true,
        task_id: null,
      }));

      // 3. Heavy user: 50 raw alarm lifecycle events
      const heavyEvents: AlarmEvent[] = Array.from({ length: 50 }, (_, i) => ({
        id: `ev-${i}`,
        alarmId: `alarm-${i % 5}`,
        label: `Alarm ${i % 5}`,
        kind: i % 2 === 0 ? 'done' : 'missed',
        firedAt: new Date(2026, 9, (i % 30) + 1, 8, 5).toISOString(),
      }));

      // 4. Heavy user: 50 calendar events
      const calendarEvents: CalendarEvent[] = Array.from({ length: 50 }, (_, i) => ({
        id: `cal-${i}`,
        source: 'local',
        title: `Calendar event ${i}`,
        startAt: new Date(2026, 9, (i % 30) + 1, 9, 0).toISOString(),
        endAt: new Date(2026, 9, (i % 30) + 1, 10, 0).toISOString(),
        allDay: false,
        updated_at: new Date(2026, 9, (i % 30) + 1, 9, 0).toISOString(),
        deleted_at: null,
      }));

      vi.spyOn(alarmsService, 'listAlarms').mockResolvedValue(heavyAlarms);
      vi.spyOn(sessionStore, 'listSessions').mockResolvedValue(heavySessions);
      vi.spyOn(alarmEventsService, 'getAlarmHistory').mockResolvedValue(heavyEvents);
      vi.spyOn(eventsService, 'listEvents').mockResolvedValue(calendarEvents);
      vi.spyOn(alarmEventsService, 'alarmStats').mockResolvedValue({
        fired: 50,
        done: 30,
        missed: 15,
        snoozed: 5,
        completionRate: 0.6,
        streakDays: 4,
        perAlarm: [],
        missedByWeekday: [0, 5, 2, 3, 1, 4, 0],
        missedByHour: Array(24).fill(0),
        worstWeekday: 1,
        worstHour: 8,
      });

      // Build domain context for heavy synthetic user
      const ctx = await AICompilerService.buildDomainContext({ now: fixedNow });

      // R06 Requirement: Digest scalar-field count <= ~40 (arrays count as 1 container)
      const digest = ctx.statsDigest as Record<string, unknown>;
      expect(digest).toBeDefined();

      const { count: digestScalarCount } = countScalarFields(digest, 'statsDigest');

      // Assert digest scalar-field count <= 40 (actual: 10 fields)
      expect(digestScalarCount).toBeLessThanOrEqual(40);
      expect(digestScalarCount).toBe(10);

      // Verify exact counted scalar fields in statsDigest (1 container array + 9 scalars)
      expect(digest).toHaveProperty('alarmCompletionPct', 60);
      expect(digest).toHaveProperty('alarmDone', 30);
      expect(digest).toHaveProperty('alarmMissed', 15);
      expect(digest).toHaveProperty('alarmSnoozed', 5);
      expect(digest).toHaveProperty('alarmFired', 50);
      expect(digest).toHaveProperty('currentStreak', 21);
      expect(digest).toHaveProperty('longestStreak', 30);
      expect(digest).toHaveProperty('focusSecByDay');
      expect(Array.isArray(digest.focusSecByDay)).toBe(true);
      expect(digest).toHaveProperty('peakHour', 10);
      expect(digest).toHaveProperty('pomodoroCount', 120);

      // Digest MUST NOT contain raw event logs (anti-hallucination + token budget)
      expect(digest).not.toHaveProperty('items');
      expect(digest).not.toHaveProperty('events');
      expect(digest).not.toHaveProperty('history');
      expect(JSON.stringify(digest)).not.toMatch(/ev-\d+/);

      // Raw events in domain context must remain within legacy limits:
      // 1. Alarm history items capped at legacy limit (<= 50)
      const alarmHistory = ctx.alarmHistory as {
        total: number;
        returned: number;
        truncated: boolean;
        items: unknown[];
        events: unknown[];
      };
      expect(alarmHistory.total).toBe(50);
      expect(alarmHistory.returned).toBeLessThanOrEqual(50);
      expect(alarmHistory.items.length).toBeLessThanOrEqual(50);
      expect(alarmHistory.events.length).toBeLessThanOrEqual(50);

      // 2. Alarms capped at legacy limit (<= 200)
      const alarms = ctx.alarms as { total: number; returned: number; items: unknown[] };
      expect(alarms.total).toBe(200);
      expect(alarms.returned).toBeLessThanOrEqual(200);
      expect(alarms.items.length).toBeLessThanOrEqual(200);

      // 3. Timer sessions recent capped at legacy limit (<= 20)
      const timerSessions = ctx.timerSessions as {
        total: number;
        recent: unknown[];
        items: unknown[];
        aggregates: Record<string, number>;
      };
      expect(timerSessions.total).toBe(120);
      expect(timerSessions.recent.length).toBeLessThanOrEqual(20);
      expect(timerSessions.items.length).toBeLessThanOrEqual(20);
      // Aggregates in timerSessions remain compact scalars (5 fields)
      expect(Object.keys(timerSessions.aggregates)).toHaveLength(5);

      // 4. Calendar events capped at legacy limit (<= 100)
      const events = ctx.events as { total: number; items: unknown[] };
      expect(events.total).toBe(50);
      expect(events.items.length).toBeLessThanOrEqual(100);
    });

    it('handles overrun edge case: 300 alarms and 150 events strictly stay within legacy caps', async () => {
      const overAlarms: Alarm[] = Array.from({ length: 300 }, (_, i) => ({
        id: `alarm-${i}`,
        label: `Alarm ${i}`,
        time: '08:00',
        repeat: 'once' as const,
        enabled: true,
        sound: 'gentle',
        days: [],
      }));

      const overEvents: AlarmEvent[] = Array.from({ length: 150 }, (_, i) => ({
        id: `ev-${i}`,
        alarmId: `alarm-${i % 10}`,
        label: `Alarm ${i % 10}`,
        kind: 'done',
        firedAt: new Date(2026, 9, 20, 8, 0).toISOString(),
      }));

      vi.spyOn(alarmsService, 'listAlarms').mockResolvedValue(overAlarms);
      vi.spyOn(alarmEventsService, 'getAlarmHistory').mockResolvedValue(overEvents);

      const ctx = await AICompilerService.buildDomainContext({ now: fixedNow });

      const alarms = ctx.alarms as { total: number; returned: number; truncated: boolean; items: unknown[] };
      expect(alarms.total).toBe(300);
      expect(alarms.returned).toBe(200);
      expect(alarms.truncated).toBe(true);
      expect(alarms.items.length).toBe(200);

      const alarmHistory = ctx.alarmHistory as {
        total: number;
        returned: number;
        truncated: boolean;
        items: unknown[];
      };
      expect(alarmHistory.total).toBe(150);
      expect(alarmHistory.returned).toBe(50);
      expect(alarmHistory.truncated).toBe(true);
      expect(alarmHistory.items.length).toBe(50);
    });
  });
});
