import { describe, expect, it } from 'vitest';
import {
  calculateStreak,
  EMPTY_STATS,
  formatMinutes,
  normalizeStats,
  pluralSessions,
  pruneStats,
  recordDone,
  recordSession,
  type StatsData,
  summarise,
  unrecordDone,
} from '../src/stats';

describe('stats', () => {
  it('recordSession creates a new state and increments day aggregate', () => {
    const at = new Date(2026, 8, 25, 14, 30, 0); // 2026-09-25
    const updated = recordSession(EMPTY_STATS, at, 25);

    expect(updated).not.toBe(EMPTY_STATS);
    expect(EMPTY_STATS.sessions.length).toBe(0);
    expect(updated.sessions.length).toBe(1);
    expect(updated.sessions[0]).toEqual({
      at: '2026-09-25T14:30:00',
      minutes: 25,
      phase: 'focus',
    });

    expect(updated.days['2026-09-25']).toEqual({
      sessions: 1,
      minutes: 25,
      done: 0,
    });

    const secondSession = recordSession(updated, new Date(2026, 8, 25, 16, 0, 0), 50);
    expect(secondSession.sessions.length).toBe(2);
    expect(secondSession.days['2026-09-25']).toEqual({
      sessions: 2,
      minutes: 75,
      done: 0,
    });
  });

  it('recordDone deduplicates double-checks within 60s for the same alarm', () => {
    const at = new Date(2026, 8, 25, 10, 0, 0);
    const once = recordDone(EMPTY_STATS, at, 'alarm-1', 'Morning Stretch');

    expect(once.done.length).toBe(1);
    expect(once.days['2026-09-25']).toEqual({
      sessions: 0,
      minutes: 0,
      done: 1,
    });

    // Second click 10 seconds later for the same alarm
    const duplicateClickTime = new Date(2026, 8, 25, 10, 0, 10);
    const twice = recordDone(once, duplicateClickTime, 'alarm-1', 'Morning Stretch');

    expect(twice.done.length).toBe(1);
    expect(twice.days['2026-09-25'].done).toBe(1);

    // Different alarm at same time is recorded
    const differentAlarm = recordDone(once, duplicateClickTime, 'alarm-2', 'Eye Break');
    expect(differentAlarm.done.length).toBe(2);
    expect(differentAlarm.days['2026-09-25'].done).toBe(2);
  });

  it('unrecordDone removes only that alarm record for that day and leaves another day aggregate intact', () => {
    const day1 = new Date(2026, 8, 24, 10, 0, 0); // 2026-09-24
    const day2 = new Date(2026, 8, 25, 10, 0, 0); // 2026-09-25

    let s = recordDone(EMPTY_STATS, day1, 'alarm-1', 'Stretch');
    s = recordDone(s, day1, 'alarm-2', 'Walk');
    s = recordDone(s, day2, 'alarm-1', 'Stretch');
    s = recordDone(s, day2, 'alarm-3', 'Nutrition');

    expect(s.days['2026-09-24'].done).toBe(2);
    expect(s.days['2026-09-25'].done).toBe(2);
    expect(s.done.length).toBe(4);

    // Remove alarm-1 for day2 (2026-09-25)
    const unrecorded = unrecordDone(s, 'alarm-1', '2026-09-25');

    // Day 2 aggregate decremented to 1
    expect(unrecorded.days['2026-09-25'].done).toBe(1);
    // Day 1 aggregate untouched (still 2)
    expect(unrecorded.days['2026-09-24'].done).toBe(2);
    // Total done records is now 3
    expect(unrecorded.done.length).toBe(3);
    // alarm-1 for 2026-09-24 is still present
    expect(unrecorded.done.some((r) => r.id === 'alarm-1' && r.at.startsWith('2026-09-24'))).toBe(true);
    // alarm-1 for 2026-09-25 is gone
    expect(unrecorded.done.some((r) => r.id === 'alarm-1' && r.at.startsWith('2026-09-25'))).toBe(false);
    // alarm-3 for 2026-09-25 is still present
    expect(unrecorded.done.some((r) => r.id === 'alarm-3' && r.at.startsWith('2026-09-25'))).toBe(true);
  });

  it('summarise counts a session 8 days old in the 30-day figure but not in the 7-day', () => {
    const now = new Date(2026, 8, 25, 12, 0, 0); // Day 0: 2026-09-25

    // Session 8 days ago: 2026-09-17
    const eightDaysAgo = new Date(2026, 8, 17, 10, 0, 0);
    // Session today: 2026-09-25
    const today = new Date(2026, 8, 25, 9, 0, 0);

    let stats = recordSession(EMPTY_STATS, eightDaysAgo, 40);
    stats = recordSession(stats, today, 25);

    const summaryToday = summarise(stats, now, 1);
    expect(summaryToday.sessions).toBe(1);
    expect(summaryToday.minutes).toBe(25);

    const summary7 = summarise(stats, now, 7);
    expect(summary7.sessions).toBe(1);
    expect(summary7.minutes).toBe(25);
    expect(summary7.perDay.length).toBe(7);

    const summary30 = summarise(stats, now, 30);
    expect(summary30.sessions).toBe(2);
    expect(summary30.minutes).toBe(65);
    expect(summary30.perDay.length).toBe(30);

    // Verify session 8 days ago is counted in 30-day perDay strip
    const day8Entry = summary30.perDay.find((d) => d.date === '2026-09-17');
    expect(day8Entry).toBeDefined();
    expect(day8Entry?.minutes).toBe(40);

    // Verify it is not in the 7-day perDay strip
    const in7Entry = summary7.perDay.find((d) => d.date === '2026-09-17');
    expect(in7Entry).toBeUndefined();
  });

  it('the streak counts consecutive days and breaks on a gap', () => {
    const now = new Date(2026, 8, 25, 12, 0, 0); // 2026-09-25

    // 1. 3 consecutive days ending today: 2026-09-23, 2026-09-24, 2026-09-25
    let stats = recordSession(EMPTY_STATS, new Date(2026, 8, 23, 10, 0), 25);
    stats = recordSession(stats, new Date(2026, 8, 24, 10, 0), 25);
    stats = recordSession(stats, new Date(2026, 8, 25, 10, 0), 25);

    expect(calculateStreak(stats.days, now)).toBe(3);
    expect(summarise(stats, now, 7).streak).toBe(3);

    // 2. Break on a gap: suppose 2026-09-24 was missing, but 2026-09-23 and 2026-09-25 exist
    let gappedStats = recordSession(EMPTY_STATS, new Date(2026, 8, 23, 10, 0), 25);
    gappedStats = recordSession(gappedStats, new Date(2026, 8, 25, 10, 0), 25);

    // Gap at Sep 24 breaks streak, only today counts
    expect(calculateStreak(gappedStats.days, now)).toBe(1);

    // 3. Grace period for today: today has no session yet, but yesterday and day before had sessions
    let yesterdayStats = recordSession(EMPTY_STATS, new Date(2026, 8, 23, 10, 0), 25);
    yesterdayStats = recordSession(yesterdayStats, new Date(2026, 8, 24, 10, 0), 25);
    // (no session on 2026-09-25 yet)
    expect(calculateStreak(yesterdayStats.days, now)).toBe(2);

    // 4. Gap of 2 days (neither today nor yesterday) resets streak to 0
    let oldStats = recordSession(EMPTY_STATS, new Date(2026, 8, 22, 10, 0), 25);
    expect(calculateStreak(oldStats.days, now)).toBe(0);
  });

  it('pruneStats removes old raw events while leaving today/7/30 totals identical', () => {
    const now = new Date(2026, 8, 25, 12, 0, 0);

    // Old events beyond retention ceiling (e.g. 500 days ago, retention is 400)
    const oldDate = new Date(now.getTime() - 500 * 24 * 60 * 60 * 1000);
    // Recent events within 30 days
    const recentDate = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);
    const todayDate = new Date(now.getTime());

    let stats: StatsData = {
      ...EMPTY_STATS,
      retentionDays: 400,
    };

    stats = recordSession(stats, oldDate, 60);
    stats = recordDone(stats, oldDate, 'old-alarm', 'Old Task');
    stats = recordSession(stats, recentDate, 30);
    stats = recordDone(stats, recentDate, 'recent-alarm', 'Recent Task');
    stats = recordSession(stats, todayDate, 25);
    stats = recordDone(stats, todayDate, 'today-alarm', 'Today Task');

    expect(stats.sessions.length).toBe(3);
    expect(stats.done.length).toBe(3);

    const beforeToday = summarise(stats, now, 1);
    const before7 = summarise(stats, now, 7);
    const before30 = summarise(stats, now, 30);

    // Prune events older than 400 days
    const pruned = pruneStats(stats, now);

    // Raw events older than 400 days were pruned
    expect(pruned.sessions.length).toBe(2);
    expect(pruned.done.length).toBe(2);
    expect(pruned.sessions.some((s) => s.minutes === 60)).toBe(false);
    expect(pruned.done.some((d) => d.id === 'old-alarm')).toBe(false);

    // Day aggregates are untouched
    expect(pruned.days).toEqual(stats.days);

    // Summaries for today, 7 days and 30 days are 100% identical before and after pruning
    const afterToday = summarise(pruned, now, 1);
    const after7 = summarise(pruned, now, 7);
    const after30 = summarise(pruned, now, 30);

    expect(afterToday).toEqual(beforeToday);
    expect(after7).toEqual(before7);
    expect(after30).toEqual(before30);
  });

  it('a legacy data.json without stats loads as zeros', () => {
    const rawLegacyData = {};
    const normalized = normalizeStats(rawLegacyData as Partial<StatsData>);

    expect(normalized).toEqual(EMPTY_STATS);
    expect(normalized.sessions).toEqual([]);
    expect(normalized.done).toEqual([]);
    expect(normalized.days).toEqual({});
    expect(normalized.retentionDays).toBe(400);

    const summary = summarise(normalized, new Date(), 7);
    expect(summary.sessions).toBe(0);
    expect(summary.minutes).toBe(0);
    expect(summary.done).toBe(0);
    expect(summary.streak).toBe(0);
    expect(summary.perDay.every((d) => d.minutes === 0 && d.done === 0)).toBe(true);

    // Tolerant against partial stats object
    const partialStats = {
      sessions: [{ at: '2026-09-25T10:00:00', minutes: 25, phase: 'focus' as const }],
    };
    const normalizedPartial = normalizeStats(partialStats);
    expect(normalizedPartial.sessions.length).toBe(1);
    expect(normalizedPartial.done).toEqual([]);
    expect(normalizedPartial.days).toEqual({});
    expect(normalizedPartial.retentionDays).toBe(400);
  });

  describe('formatMinutes', () => {
    it('formats minutes and hours correctly in Russian and English', () => {
      // Under 60 mins
      expect(formatMinutes(25, 'ru')).toBe('25 мин');
      expect(formatMinutes(25, 'en')).toBe('25m');

      // Exact hours
      expect(formatMinutes(120, 'ru')).toBe('2 ч');
      expect(formatMinutes(120, 'en')).toBe('2h');

      // Hours and minutes (8h 20m)
      expect(formatMinutes(500, 'ru')).toBe('8 ч 20 мин');
      expect(formatMinutes(500, 'en')).toBe('8h 20m');

      // Zero
      expect(formatMinutes(0, 'ru')).toBe('0 мин');
      expect(formatMinutes(0, 'en')).toBe('0m');
    });
  });

  describe('pluralSessions', () => {
    it('formats Russian plurals for 1, 2, 5, 21, 24, 25', () => {
      expect(pluralSessions(1, 'ru')).toBe('1 сессия');
      expect(pluralSessions(2, 'ru')).toBe('2 сессии');
      expect(pluralSessions(3, 'ru')).toBe('3 сессии');
      expect(pluralSessions(4, 'ru')).toBe('4 сессии');
      expect(pluralSessions(5, 'ru')).toBe('5 сессий');
      expect(pluralSessions(11, 'ru')).toBe('11 сессий');
      expect(pluralSessions(12, 'ru')).toBe('12 сессий');
      expect(pluralSessions(20, 'ru')).toBe('20 сессий');
      expect(pluralSessions(21, 'ru')).toBe('21 сессия');
      expect(pluralSessions(22, 'ru')).toBe('22 сессии');
      expect(pluralSessions(25, 'ru')).toBe('25 сессий');
      expect(pluralSessions(0, 'ru')).toBe('0 сессий');
    });

    it('formats English plurals for 1 and >1', () => {
      expect(pluralSessions(1, 'en')).toBe('1 session');
      expect(pluralSessions(2, 'en')).toBe('2 sessions');
      expect(pluralSessions(5, 'en')).toBe('5 sessions');
    });
  });
});
