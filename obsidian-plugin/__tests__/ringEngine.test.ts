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
});
