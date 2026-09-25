import { describe, expect, it } from 'vitest';
import type { SetupAlarm } from '../src/model';
import {
  describeRepeat,
  nextRing,
  occurrencesBetween,
  ringsOnDate,
} from '../src/scheduler';

describe('scheduler', () => {
  const baseAlarm: SetupAlarm = {
    id: 'test_1',
    label: 'Test',
    time: '11:15',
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
  };

  it('handles Sunday-based days (0=Sun..6=Sat) matching Tempo scheduler.rs', () => {
    // 2026-09-20 was Sunday (day 0), 2026-09-21 was Monday (day 1)
    const sunDate = new Date(2026, 8, 20, 10, 0, 0);
    const monDate = new Date(2026, 8, 21, 10, 0, 0);

    expect(sunDate.getDay()).toBe(0);
    expect(monDate.getDay()).toBe(1);

    const sundayAlarm: SetupAlarm = {
      ...baseAlarm,
      repeat: 'days',
      days: [0], // Sunday only
    };

    expect(ringsOnDate(sundayAlarm, sunDate)).toBe(true);
    expect(ringsOnDate(sundayAlarm, monDate)).toBe(false);

    const monWedFriAlarm: SetupAlarm = {
      ...baseAlarm,
      repeat: 'days',
      days: [1, 3, 5], // Mon, Wed, Fri
    };
    expect(ringsOnDate(monWedFriAlarm, sunDate)).toBe(false);
    expect(ringsOnDate(monWedFriAlarm, monDate)).toBe(true);
  });

  it('handles daily repeat', () => {
    const dailyAlarm: SetupAlarm = { ...baseAlarm, repeat: 'daily' };
    const date1 = new Date(2026, 8, 25, 11, 0, 0);
    const date2 = new Date(2026, 8, 26, 11, 0, 0);

    expect(ringsOnDate(dailyAlarm, date1)).toBe(true);
    expect(ringsOnDate(dailyAlarm, date2)).toBe(true);
  });

  it('handles date repeat', () => {
    const dateAlarm: SetupAlarm = {
      ...baseAlarm,
      repeat: 'date',
      date: '2026-09-25',
    };
    const targetDate = new Date(2026, 8, 25, 10, 0, 0);
    const otherDate = new Date(2026, 8, 26, 10, 0, 0);

    expect(ringsOnDate(dateAlarm, targetDate)).toBe(true);
    expect(ringsOnDate(dateAlarm, otherDate)).toBe(false);
  });

  it('handles interval repeat inside normal windowStart..windowEnd', () => {
    const intervalAlarm: SetupAlarm = {
      ...baseAlarm,
      repeat: 'interval',
      intervalMinutes: 30,
      windowStart: '10:00',
      windowEnd: '12:00',
    };

    const from = new Date(2026, 8, 25, 9, 0, 0);
    const to = new Date(2026, 8, 25, 13, 0, 0);

    const rings = occurrencesBetween(intervalAlarm, from, to);
    // Should ring at 10:00, 10:30, 11:00, 11:30, 12:00 -> 5 occurrences
    expect(rings).toHaveLength(5);

    const times = rings.map((t) => {
      const d = new Date(t);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    });
    expect(times).toEqual(['10:00', '10:30', '11:00', '11:30', '12:00']);
  });

  it('handles cross-midnight interval (e.g. 22:00 to 02:00) correctly', () => {
    const midnightInterval: SetupAlarm = {
      ...baseAlarm,
      repeat: 'interval',
      intervalMinutes: 60,
      windowStart: '22:00',
      windowEnd: '02:00',
    };

    // Range: from 2026-09-25 21:00 to 2026-09-26 03:00 (crosses midnight)
    const from = new Date(2026, 8, 25, 21, 0, 0);
    const to = new Date(2026, 8, 26, 3, 0, 0);

    const rings = occurrencesBetween(midnightInterval, from, to);
    // On Sept 25: 22:00, 23:00
    // On Sept 26: 00:00, 01:00, 02:00
    // Total: 5 rings across midnight!
    expect(rings).toHaveLength(5);

    const formatted = rings.map((t) => {
      const d = new Date(t);
      const day = d.getDate();
      const h = String(d.getHours()).padStart(2, '0');
      const m = String(d.getMinutes()).padStart(2, '0');
      return `${day}th ${h}:${m}`;
    });

    expect(formatted).toEqual([
      '25th 22:00',
      '25th 23:00',
      '26th 00:00',
      '26th 01:00',
      '26th 02:00',
    ]);
  });

  it('occurrencesBetween is inclusive from and exclusive to', () => {
    const alarm: SetupAlarm = {
      ...baseAlarm,
      time: '11:15',
      repeat: 'daily',
    };

    const exactRing = new Date(2026, 8, 25, 11, 15, 0);
    const beforeRing = new Date(2026, 8, 25, 11, 14, 0);
    const afterRing = new Date(2026, 8, 25, 11, 16, 0);

    // [exactRing, afterRing) -> includes exactRing
    expect(occurrencesBetween(alarm, exactRing, afterRing)).toHaveLength(1);

    // [beforeRing, exactRing) -> exclusive of 'to', so does NOT include exactRing
    expect(occurrencesBetween(alarm, beforeRing, exactRing)).toHaveLength(0);
  });

  it('nextRing finds the next upcoming occurrence', () => {
    const alarm: SetupAlarm = {
      ...baseAlarm,
      time: '15:00',
      repeat: 'daily',
    };

    // Before 15:00 today
    const early = new Date(2026, 8, 25, 14, 0, 0);
    const ring1 = nextRing(alarm, early);
    expect(ring1).not.toBeNull();
    const d1 = new Date(ring1!);
    expect(d1.getDate()).toBe(25);
    expect(d1.getHours()).toBe(15);
    expect(d1.getMinutes()).toBe(0);

    // After 15:00 today -> rings tomorrow at 15:00
    const late = new Date(2026, 8, 25, 15, 1, 0);
    const ring2 = nextRing(alarm, late);
    expect(ring2).not.toBeNull();
    const d2 = new Date(ring2!);
    expect(d2.getDate()).toBe(26);
    expect(d2.getHours()).toBe(15);
    expect(d2.getMinutes()).toBe(0);
  });

  it('once and date alarms only produce one occurrence', () => {
    const onceAlarm: SetupAlarm = {
      ...baseAlarm,
      time: '10:00',
      repeat: 'once',
    };

    // occurrencesBetween over a 3-day window
    const from = new Date(2026, 8, 25, 8, 0, 0);
    const to = new Date(2026, 8, 28, 12, 0, 0);

    const occurrences = occurrencesBetween(onceAlarm, from, to);
    expect(occurrences).toHaveLength(1);
  });

  it('disabled alarm never rings', () => {
    const disabledAlarm: SetupAlarm = {
      ...baseAlarm,
      enabled: false,
    };

    const from = new Date(2026, 8, 25, 0, 0, 0);
    const to = new Date(2026, 8, 26, 0, 0, 0);

    expect(occurrencesBetween(disabledAlarm, from, to)).toHaveLength(0);
    expect(nextRing(disabledAlarm, from)).toBeNull();
  });

  it('handles DST transition boundary without skipping or shifting local alarm slots', () => {
    // European DST switch typically occurs late October (e.g. 2026-10-25)
    const dailyAlarm: SetupAlarm = {
      ...baseAlarm,
      time: '10:00',
      repeat: 'daily',
    };

    const from = new Date(2026, 9, 24, 0, 0, 0); // Oct 24
    const to = new Date(2026, 9, 27, 0, 0, 0);   // Oct 27

    const occurrences = occurrencesBetween(dailyAlarm, from, to);
    expect(occurrences).toHaveLength(3);

    // Verify each occurrence is at exactly 10:00 local time
    for (const t of occurrences) {
      const d = new Date(t);
      expect(d.getHours()).toBe(10);
      expect(d.getMinutes()).toBe(0);
    }
  });

  it('nextRing correctly finds a date alarm scheduled 3 days ahead', () => {
    const from = new Date(2026, 8, 25, 12, 0, 0); // 2026-09-25 12:00
    const futureDateAlarm: SetupAlarm = {
      ...baseAlarm,
      time: '14:30',
      repeat: 'date',
      date: '2026-09-28',
      enabled: true,
    };

    const expectedTimestamp = new Date(2026, 8, 28, 14, 30, 0, 0).getTime();
    const ringTime = nextRing(futureDateAlarm, from);

    // Assert exact timestamp, not just truthy (the old code returned null!)
    expect(ringTime).toBe(expectedTimestamp);
  });

  it('nextRing for once alarm whose time has already passed today rings tomorrow', () => {
    const from = new Date(2026, 8, 25, 12, 0, 0); // 12:00 today
    const passedOnceAlarm: SetupAlarm = {
      ...baseAlarm,
      time: '08:00', // 08:00 has already passed today
      repeat: 'once',
      enabled: true,
    };

    const expectedTimestamp = new Date(2026, 8, 26, 8, 0, 0, 0).getTime();
    const ringTime = nextRing(passedOnceAlarm, from);

    // Old code bailed after day 0 and returned null; must return tomorrow at 08:00
    expect(ringTime).toBe(expectedTimestamp);
  });

  it('nextRing returns null for date alarms beyond the 366-day horizon', () => {
    const from = new Date(2026, 8, 25, 12, 0, 0);
    const distantDateAlarm: SetupAlarm = {
      ...baseAlarm,
      time: '10:00',
      repeat: 'date',
      date: '2028-01-01', // well beyond 366 days
      enabled: true,
    };

    expect(nextRing(distantDateAlarm, from)).toBeNull();
  });

  it('occurrencesBetween returns empty array when date alarm is outside the requested window', () => {
    const outsideDateAlarm: SetupAlarm = {
      ...baseAlarm,
      time: '10:00',
      repeat: 'date',
      date: '2026-10-15',
      enabled: true,
    };

    const from = new Date(2026, 8, 25, 0, 0, 0);
    const to = new Date(2026, 8, 30, 0, 0, 0);

    expect(occurrencesBetween(outsideDateAlarm, from, to)).toEqual([]);
  });
  it('describes repeats in Russian and English', () => {
    expect(describeRepeat({ ...baseAlarm, repeat: 'daily' }, 'ru')).toBe('Каждый день');
    expect(describeRepeat({ ...baseAlarm, repeat: 'daily' }, 'en')).toBe('Every day');
    expect(describeRepeat({ ...baseAlarm, repeat: 'days', days: [0, 2] }, 'ru')).toBe('Вс, Вт');
    expect(describeRepeat({ ...baseAlarm, repeat: 'days', days: [0, 2] }, 'en')).toBe('Sun, Tue');
  });
});
