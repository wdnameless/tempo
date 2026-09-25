import { describe, expect, it } from 'vitest';
import type { SetupAlarm } from '../src/model';
import { type MissedAlarmInfo, RingEngine } from '../src/ringEngine';

describe('ringEngine', () => {
  const dummyAlarm: SetupAlarm = {
    id: 'a1',
    label: 'Сет на стуле',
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
    note: 'Пресс и кор',
  };

  it('triggers exactly one ring per minute when local time reaches scheduled slot', () => {
    let alarms = [{ ...dummyAlarm }];
    const engine = new RingEngine(() => alarms);

    const rings: SetupAlarm[] = [];
    engine.onRing((a) => rings.push(a));

    // At 11:15:00 -> rings
    const t0 = new Date(2026, 8, 25, 11, 15, 0);
    engine.tick(t0);
    expect(rings).toHaveLength(1);

    // At 11:15:30 (same minute) -> does NOT ring again
    const t1 = new Date(2026, 8, 25, 11, 15, 30);
    engine.tick(t1);
    expect(rings).toHaveLength(1);

    // At 11:16:00 (next minute) -> does NOT ring (scheduled only for 11:15)
    const t2 = new Date(2026, 8, 25, 11, 16, 0);
    engine.tick(t2);
    expect(rings).toHaveLength(1);
  });

  it('disabled alarm never rings', () => {
    const disabled = { ...dummyAlarm, enabled: false };
    const engine = new RingEngine(() => [disabled]);

    const rings: SetupAlarm[] = [];
    engine.onRing((a) => rings.push(a));

    const t = new Date(2026, 8, 25, 11, 15, 0);
    engine.tick(t);
    expect(rings).toHaveLength(0);
  });

  it('consumes once and date alarms after firing', () => {
    const onceAlarm: SetupAlarm = {
      ...dummyAlarm,
      id: 'once_1',
      repeat: 'once',
    };
    const alarms = [onceAlarm];
    const engine = new RingEngine(() => alarms);

    const consumed: string[] = [];
    engine.onConsumed((id) => consumed.push(id));

    const t = new Date(2026, 8, 25, 11, 15, 0);
    engine.tick(t);

    expect(onceAlarm.enabled).toBe(false);
    expect(consumed).toContain('once_1');
  });

  it('surfaces missed alarms passed while Obsidian was closed without ringing late', () => {
    const alarms = [{ ...dummyAlarm }];
    const engine = new RingEngine(() => alarms);

    const rings: SetupAlarm[] = [];
    const missedList: MissedAlarmInfo[] = [];

    engine.onRing((a) => rings.push(a));
    engine.onMissed((m) => missedList.push(...m));

    // Obsidian closed at 11:00, alarm was at 11:15, Obsidian starts at 11:20
    const lastClosedAt = new Date(2026, 8, 25, 11, 0, 0).getTime();
    const now = new Date(2026, 8, 25, 11, 20, 0);

    engine.start(lastClosedAt, now);

    // Missed alarm surfaced on start!
    expect(missedList).toHaveLength(1);
    expect(missedList[0].alarm.id).toBe('a1');

    // Did NOT ring late!
    expect(rings).toHaveLength(0);

    engine.stop();
  });

  it('recovers missed alarms during timer blackout while running', () => {
    const alarm: SetupAlarm = {
      ...dummyAlarm,
      id: 'blackout_daily',
      time: '17:10',
      repeat: 'daily',
    };
    const engine = new RingEngine(() => [alarm]);
    const rings: SetupAlarm[] = [];
    const missedList: MissedAlarmInfo[] = [];

    engine.onRing((a) => rings.push(a));
    engine.onMissed((m) => missedList.push(...m));

    // Tick at 17:09:59
    engine.tick(new Date(2026, 8, 25, 17, 9, 59));
    expect(rings).toHaveLength(0);
    expect(missedList).toHaveLength(0);

    // 2-minute blackout: next tick is at 17:12:00
    engine.tick(new Date(2026, 8, 25, 17, 12, 0));

    expect(missedList).toHaveLength(1);
    expect(missedList[0].alarm.id).toBe('blackout_daily');
    expect(rings).toHaveLength(0);
  });

  it('does not report false positives when ticking normally across several minutes', () => {
    const alarm: SetupAlarm = {
      ...dummyAlarm,
      id: 'normal_tick_alarm',
      time: '18:00',
      repeat: 'daily',
    };
    const engine = new RingEngine(() => [alarm]);
    const missedList: MissedAlarmInfo[] = [];
    engine.onMissed((m) => missedList.push(...m));

    // Ticking every 30 seconds from 17:00:00 to 17:03:00 (no gaps > 90s)
    for (let sec = 0; sec <= 180; sec += 30) {
      engine.tick(new Date(2026, 8, 25, 17, 0, sec));
    }
    expect(missedList).toHaveLength(0);
  });

  it('disables once alarm caught by a blackout', () => {
    const alarm: SetupAlarm = {
      ...dummyAlarm,
      id: 'blackout_once',
      time: '17:10',
      repeat: 'once',
      enabled: true,
    };
    const engine = new RingEngine(() => [alarm]);
    const missedList: MissedAlarmInfo[] = [];
    engine.onMissed((m) => missedList.push(...m));

    engine.tick(new Date(2026, 8, 25, 17, 9, 0));
    // 5-minute blackout across 17:10
    engine.tick(new Date(2026, 8, 25, 17, 14, 0));

    expect(missedList).toHaveLength(1);
    expect(alarm.enabled).toBe(false);
  });
});

describe('ring deferral (R04, R05)', () => {
  const daily = (over: Partial<SetupAlarm> = {}): SetupAlarm => ({
    id: 'a1',
    label: 'Set',
    time: '10:00',
    repeat: 'daily',
    days: [],
    date: null,
    intervalMinutes: null,
    windowStart: null,
    windowEnd: null,
    enabled: true,
    sound: 'default',
    voicePrompt: null,
    note: null,
    ...over,
  });
  const at = (h: number, m: number, s = 30) => new Date(2026, 8, 25, h, m, s);

  it('suppresses the scheduled minute and rings exactly once at the deferral target', () => {
    const engine = new RingEngine(() => [daily({ time: '10:00' })]);
    engine.snooze('a1', 5, at(9, 59, 0)); // target = 10:04:00

    expect(engine.due(at(10, 0)).map((x) => x.id)).toEqual([]);
    expect(engine.due(at(10, 3, 59)).map((x) => x.id)).toEqual([]);

    expect(engine.due(at(10, 4, 0)).map((x) => x.id)).toEqual(['a1']);
    expect(engine.snoozeTarget('a1')).toBeNull();
    expect(engine.due(at(10, 4, 30)).map((x) => x.id)).toEqual([]);
  });

  it('offers each of the four offered delays', () => {
    for (const minutes of [5, 10, 15, 30]) {
      const engine = new RingEngine(() => [daily()]);
      engine.snooze('a1', minutes, at(9, 59, 0));
      const target = engine.snoozeTarget('a1');
      expect(target).not.toBeNull();
      const gapMin = Math.round((target! - at(9, 59, 0).getTime()) / 60000);
      expect(gapMin).toBe(minutes);
    }
  });

  it('deferring is state, not schedule: the alarm itself is untouched', () => {
    const alarm = daily({ time: '10:00', days: [1, 3] });
    const engine = new RingEngine(() => [alarm]);
    engine.snooze('a1', 10, at(9, 59, 0));

    expect(alarm.time).toBe('10:00');
    expect(alarm.repeat).toBe('daily');
    expect(alarm.days).toEqual([1, 3]);

    // a cleared deferral puts the alarm straight back on its own schedule
    engine.clearSnooze('a1');
    expect(engine.snoozeTarget('a1')).toBeNull();
  });
});
