import { describe, expect, it } from 'vitest';
import type { SetupAlarm } from '../src/model';
import { dayPartOf, localDayKey, summariseDay } from '../src/progress';

describe('progress logic', () => {
  const createAlarm = (overrides: Partial<SetupAlarm>): SetupAlarm => ({
    id: 'a1',
    label: 'Test Alarm',
    time: '10:00',
    repeat: 'daily',
    days: [],
    date: null,
    intervalMinutes: null,
    windowStart: null,
    windowEnd: null,
    enabled: true,
    sound: 'beep',
    voicePrompt: null,
    note: null,
    ...overrides,
  });

  it('determines day parts correctly across all ranges', () => {
    // Night: 22:00 - 04:59
    expect(dayPartOf('00:00')).toBe('night');
    expect(dayPartOf('00:05')).toBe('night');
    expect(dayPartOf('04:59')).toBe('night');
    expect(dayPartOf('22:00')).toBe('night');
    expect(dayPartOf('23:55')).toBe('night');

    // Morning: 05:00 - 11:59
    expect(dayPartOf('05:00')).toBe('morning');
    expect(dayPartOf('08:30')).toBe('morning');
    expect(dayPartOf('11:59')).toBe('morning');

    // Day: 12:00 - 16:59
    expect(dayPartOf('12:00')).toBe('day');
    expect(dayPartOf('14:15')).toBe('day');
    expect(dayPartOf('16:59')).toBe('day');

    // Evening: 17:00 - 21:59
    expect(dayPartOf('17:00')).toBe('evening');
    expect(dayPartOf('19:45')).toBe('evening');
    expect(dayPartOf('21:59')).toBe('evening');
  });

  it('formats localDayKey correctly', () => {
    const d = new Date(2026, 8, 25, 14, 0, 0); // 2026-09-25
    expect(localDayKey(d)).toBe('2026-09-25');
  });

  it('assigns statuses: done, passed, waiting, disabled and handles day boundaries', () => {
    // Current time: 2026-09-25 12:00
    const now = new Date(2026, 8, 25, 12, 0, 0);

    const earlyAlarm = createAlarm({ id: 'early', time: '00:05', label: 'Early Night' });
    const morningPassed = createAlarm({ id: 'morning', time: '09:00', label: 'Morning Passed' });
    const morningDone = createAlarm({ id: 'done1', time: '10:00', label: 'Morning Done' });
    const futureWaiting = createAlarm({ id: 'waiting1', time: '15:00', label: 'Afternoon Waiting' });
    const lateAlarm = createAlarm({ id: 'late', time: '23:55', label: 'Late Night' });
    const disabledAlarm = createAlarm({ id: 'disabled1', time: '16:00', enabled: false, label: 'Off' });

    const doneRecords = [
      { at: '2026-09-25T10:05:00', id: 'done1' },
      // Record from yesterday for early alarm should not count as done today
      { at: '2026-09-24T00:05:00', id: 'early' },
    ];

    const result = summariseDay(
      [earlyAlarm, morningPassed, morningDone, futureWaiting, lateAlarm, disabledAlarm],
      doneRecords,
      now,
    );

    const statusMap = Object.fromEntries(result.byAlarm.map((item) => [item.alarm.id, item.status]));

    // 00:05 passed without today's mark -> passed
    expect(statusMap['early']).toBe('passed');
    // 09:00 passed without mark -> passed
    expect(statusMap['morning']).toBe('passed');
    // 10:00 has done record today -> done
    expect(statusMap['done1']).toBe('done');
    // 15:00 is ahead of 12:00 -> waiting
    expect(statusMap['waiting1']).toBe('waiting');
    // 23:55 is ahead of 12:00 -> waiting
    expect(statusMap['late']).toBe('waiting');
    // disabled -> disabled
    expect(statusMap['disabled1']).toBe('disabled');

    // Total excludes disabled alarm (5 alarms enabled today)
    expect(result.total).toBe(5);
    // 1 done today
    expect(result.done).toBe(1);
    // 4 remaining (early, morning, waiting1, late)
    expect(result.remaining).toBe(4);
  });

  it('marks ahead of time counts as done and updates total and remaining', () => {
    // Current time: 2026-09-25 10:00
    const now = new Date(2026, 8, 25, 10, 0, 0);

    const futureAlarm = createAlarm({ id: 'fut', time: '18:00', label: 'Evening Workout' });
    const doneRecords = [{ at: '2026-09-25T09:30:00', id: 'fut' }];

    const result = summariseDay([futureAlarm], doneRecords, now);

    expect(result.byAlarm[0].status).toBe('done');
    expect(result.total).toBe(1);
    expect(result.done).toBe(1);
    expect(result.remaining).toBe(0);
  });

  it('supports snoozeTarget callback and reports snoozedUntil', () => {
    const now = new Date(2026, 8, 25, 12, 0, 0);
    const snoozeTime = now.getTime() + 10 * 60 * 1000;

    const alarm = createAlarm({ id: 'snoozed-1', time: '11:55' });
    const result = summariseDay([alarm], [], now, (id) => (id === 'snoozed-1' ? snoozeTime : null));

    expect(result.byAlarm[0].snoozedUntil).toBe(snoozeTime);
  });
});
