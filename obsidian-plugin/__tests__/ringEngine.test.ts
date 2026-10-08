import { describe, expect, it } from 'vitest';
import type { SetupAlarm } from '../src/model';
import { type MissedAlarmInfo, RingEngine } from '../src/ringEngine';
import { normalizeSettings } from '../src/settings';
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

describe('global schedule switch (R07, R08, R09, R10, R11, R13)', () => {
  const at = (h: number, m: number, s = 0) => new Date(2026, 8, 25, h, m, s);

  const makeAlarm = (over: Partial<SetupAlarm> = {}): SetupAlarm => ({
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
    note: null,
    ...over,
  });

  it('defaults to schedule enabled when setScheduleEnabled was never called', () => {
    const engine = new RingEngine(() => [makeAlarm()]);
    expect(engine.isScheduleEnabled()).toBe(true);
    const exactMinute = new Date(2026, 8, 25, 11, 15, 0);
    expect(engine.due(exactMinute).map((a) => a.id)).toEqual(['a1']);
  });

  it('due() is empty for an alarm exact minute while off and non-empty while on', () => {
    const exactMinute = new Date(2026, 8, 25, 11, 15, 0);
    const engine = new RingEngine(() => [makeAlarm()]);

    engine.setScheduleEnabled(false);
    expect(engine.isScheduleEnabled()).toBe(false);
    // Critical acceptance assertion: must be red if gate is removed
    expect(engine.due(exactMinute)).toEqual([]);

    engine.setScheduleEnabled(true);
    expect(engine.isScheduleEnabled()).toBe(true);
    expect(engine.due(exactMinute).map((a) => a.id)).toEqual(['a1']);
  });

  it('a deferred target does not ring while off and does ring while on if switched on before target', () => {
    const engine = new RingEngine(() => [makeAlarm({ id: 'a1', time: '10:00' })]);
    engine.snooze('a1', 5, at(9, 59, 0)); // target = 10:04:00
    const targetTime = at(10, 4, 0);

    // Turn schedule off before target
    engine.setScheduleEnabled(false);

    // At target time while schedule is off: nothing rings
    expect(engine.due(targetTime)).toEqual([]);
    // Deferral map in engine is preserved (not cleared or lost)
    expect(engine.snoozeTarget('a1')).toBe(targetTime.getTime());

    // Switch back on before target: simulate deferral ringing on schedule
    const engine2 = new RingEngine(() => [makeAlarm({ id: 'a1', time: '10:00' })]);
    engine2.snooze('a1', 5, at(9, 59, 0)); // target = 10:04:00
    engine2.setScheduleEnabled(false);
    // Switch on at 10:02 (before target 10:04)
    engine2.setScheduleEnabled(true);
    // At target time, it rings!
    expect(engine2.due(targetTime).map((x) => x.id)).toEqual(['a1']);
  });

  it('a blackout gap while off reports nothing and fires no missed alarms', () => {
    const engine = new RingEngine(() => [makeAlarm({ time: '11:15' })]);
    const missed: MissedAlarmInfo[] = [];
    const rings: SetupAlarm[] = [];
    engine.onMissed((m) => missed.push(...m));
    engine.onRing((a) => rings.push(a));

    engine.setScheduleEnabled(false);

    // Tick at 11:00, then tick at 11:20 (gap of 20 minutes > 90s, during which 11:15 occurred)
    engine.tick(at(11, 0, 0));
    engine.tick(at(11, 20, 0));

    expect(missed).toHaveLength(0);
    expect(rings).toHaveLength(0);
  });

  it('preserves the full set of (id, enabled) pairs across an off and on cycle', () => {
    const alarms: SetupAlarm[] = [
      makeAlarm({ id: 'a1', enabled: true }),
      makeAlarm({ id: 'a2', enabled: false }),
      makeAlarm({ id: 'a3', enabled: true }),
      makeAlarm({ id: 'a4', enabled: false }),
    ];
    const initialPairs = alarms.map((a) => ({ id: a.id, enabled: a.enabled }));
    const engine = new RingEngine(() => alarms);

    engine.setScheduleEnabled(false);
    engine.tick(at(11, 15, 0));
    expect(alarms.map((a) => ({ id: a.id, enabled: a.enabled }))).toEqual(initialPairs);

    engine.setScheduleEnabled(true);
    expect(alarms.map((a) => ({ id: a.id, enabled: a.enabled }))).toEqual(initialPairs);
  });

  it('data.json written before scheduleEnabled exists loads as schedule on (normalizeSettings)', () => {
    const fromLegacyData = normalizeSettings({});
    expect(fromLegacyData.scheduleEnabled).toBe(true);

    const fromExplicitFalse = normalizeSettings({ scheduleEnabled: false });
    expect(fromExplicitFalse.scheduleEnabled).toBe(false);

    const fromExplicitTrue = normalizeSettings({ scheduleEnabled: true });
    expect(fromExplicitTrue.scheduleEnabled).toBe(true);
  });
});

describe('lastRung deduplication and persistence', () => {
  const at = (h: number, m: number, s = 0) => new Date(2026, 9, 8, h, m, s);
  const makeAlarm = (over: Partial<SetupAlarm> = {}): SetupAlarm => ({
    id: 'test-alarm-1',
    label: 'Test Alarm',
    time: '10:30',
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
    ...over,
  });

  it('hydrate-then-tick does NOT re-ring same minute (reload simulation)', () => {
    const alarm = makeAlarm({ id: 'a1', time: '10:30' });
    const alarms = [alarm];
    const engine1 = new RingEngine(() => alarms);

    let rings1 = 0;
    engine1.onRing(() => { rings1++; });
    engine1.tick(at(10, 30, 5));
    expect(rings1).toBe(1);

    const serialized = engine1.serializeLastRung();

    // engine2 reload simulation
    const engine2 = new RingEngine(() => alarms);
    engine2.hydrateLastRung(serialized);

    let rings2 = 0;
    engine2.onRing(() => { rings2++; });
    engine2.tick(at(10, 30, 45)); // same minute
    expect(rings2).toBe(0);
  });

  it('hook fires on ring with the minute entry', () => {
    const alarm = makeAlarm({ id: 'hook-alarm', time: '10:30' });
    const engine = new RingEngine(() => [alarm]);

    let capturedState: Record<string, string> | null = null;
    engine.onLastRungChanged = (state) => {
      capturedState = state;
    };

    const tickTime = at(10, 30, 0);
    engine.tick(tickTime);

    const expectedKey = `${tickTime.getFullYear()}-${tickTime.getMonth() + 1}-${tickTime.getDate()} 10:30`;
    expect(capturedState).toEqual({ 'hook-alarm': expectedKey });
  });

  it('hook throwing does not crash ringEngine', () => {
    const alarm = makeAlarm({ id: 'throw-alarm', time: '10:30' });
    const engine = new RingEngine(() => [alarm]);
    engine.onLastRungChanged = () => {
      throw new Error('Listener crash');
    };
    expect(() => engine.tick(at(10, 30, 0))).not.toThrow();
    expect(engine.serializeLastRung()).toHaveProperty('throw-alarm');
  });

  it('checkMissedAlarms records lastRung and fires hook', () => {
    const alarm = makeAlarm({ id: 'missed-1', time: '10:00', repeat: 'daily' });
    const engine = new RingEngine(() => [alarm]);

    let hookCalls = 0;
    let lastState: Record<string, string> | null = null;
    engine.onLastRungChanged = (state) => {
      hookCalls++;
      lastState = state;
    };

    // simulate Obsidian startup with lastClosedAt before the 10:00 alarm
    const lastClosedAt = at(9, 50, 0).getTime();
    engine.start(lastClosedAt, at(10, 5, 0));

    expect(hookCalls).toBe(1);
    expect(lastState).toHaveProperty('missed-1');
    expect(engine.serializeLastRung()).toHaveProperty('missed-1');
  });

  it('prune drops a 3-day-old entry but keeps today\'s', () => {
    const now = new Date(2026, 9, 8, 12, 0);
    const oldKey = '2026-10-5 12:00'; // 3 days ago
    const todayKey = '2026-10-8 9:00'; // today
    const engine = new RingEngine(() => []);

    engine.hydrateLastRung({
      oldAlarm: oldKey,
      todayAlarm: todayKey,
      garbageAlarm: 'not-a-valid-date',
    });

    engine.prune(now);
    const state = engine.serializeLastRung();
    expect(state).toHaveProperty('todayAlarm', todayKey);
    expect(state).not.toHaveProperty('oldAlarm');
    expect(state).not.toHaveProperty('garbageAlarm');
  });

  it('garbage hydrate (null/array/numbers) ignored', () => {
    const engine = new RingEngine(() => []);
    engine.hydrateLastRung(null as unknown as Record<string, string>);
    engine.hydrateLastRung(undefined);
    engine.hydrateLastRung([1, 2, 3] as unknown as Record<string, string>);
    engine.hydrateLastRung(12345 as unknown as Record<string, string>);
    engine.hydrateLastRung({ a: 123, b: null } as unknown as Record<string, string>);
    expect(engine.serializeLastRung()).toEqual({});
  });

  it('settings normalization keeps lastRung plain object, drops garbage, caps 500 entries', () => {
    // Absent stays absent
    const empty = normalizeSettings({});
    expect(empty.lastRung).toBeUndefined();

    // Garbage types dropped
    expect(normalizeSettings({ lastRung: null as unknown as Record<string, string> }).lastRung).toBeUndefined();
    expect(normalizeSettings({ lastRung: [1, 2] as unknown as Record<string, string> }).lastRung).toBeUndefined();
    expect(normalizeSettings({ lastRung: 'str' as unknown as Record<string, string> }).lastRung).toBeUndefined();

    // Partial garbage inside object cleaned
    const withGarbage = normalizeSettings({
      lastRung: { valid: '2026-10-8 10:00', num: 123, nil: null } as unknown as Record<string, string>,
    });
    expect(withGarbage.lastRung).toEqual({ valid: '2026-10-8 10:00' });
    const large: Record<string, string> = {};
    for (let i = 0; i < 600; i++) {
      large[`alarm-${i}`] = '2026-10-8 10:00';
    }
    const normalizedLarge = normalizeSettings({ lastRung: large });
    expect(Object.keys(normalizedLarge.lastRung!).length).toBe(500);
  });
});
