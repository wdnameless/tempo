import { describe, expect, it } from 'vitest';
import { processSetupJson } from '../src/importExport';

describe('import / export logic', () => {
  const realisticDoc = {
    format: 'tempo-setup',
    version: 1,
    exportedAt: '2026-09-25T12:00:00.000Z',
    app: { name: 'Tempo', version: '0.23.12' },
    pomodoro: {
      focusMin: 50,
      shortRestMin: 10,
      longRestMin: 20,
      longBreakEvery: 4,
      autoStart: false,
      endSound: null,
      ticks: { enabled: true, volume: 0.5 },
      alarmVolume: 0.15,
      defaultAlarmSound: 'beep',
    },
    alarms: [
      {
        id: 'sched_chair_1115',
        label: 'Сет на стуле (Пресс и кор)',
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
        note: 'Сет на стуле (3 мин): подъемы коленей 20 раз, планка на локтях 45 сек, боковые скручивания по 15 раз на сторону.',
      },
      {
        id: 'sched_walk_1500',
        label: 'Прогулка 20 мин',
        time: '15:00',
        repeat: 'days',
        days: [1, 2, 3, 4, 5],
        date: null,
        intervalMinutes: null,
        windowStart: null,
        windowEnd: null,
        enabled: true,
        sound: 'gentle',
        voicePrompt: null,
        note: 'Быстрый шаг на свежем воздухе',
      },
    ],
  };

  it('imports valid setup document with accurate report', () => {
    const jsonStr = JSON.stringify(realisticDoc);
    const res = processSetupJson(jsonStr);

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.report.imported).toBe(2);
    expect(res.report.skipped).toHaveLength(0);
    expect(res.report.pomodoroApplied).toBe(true);
    expect(res.doc.alarms).toHaveLength(2);
    expect(res.doc.pomodoro.focusMin).toBe(50);
    expect(res.doc.pomodoro.shortRestMin).toBe(10);
  });

  it('import is idempotent: re-importing the same document yields the exact same alarms without duplicates', () => {
    const jsonStr = JSON.stringify(realisticDoc);
    const res1 = processSetupJson(jsonStr);
    const res2 = processSetupJson(jsonStr);

    expect(res1.ok).toBe(true);
    expect(res2.ok).toBe(true);
    if (!res1.ok || !res2.ok) return;

    expect(res1.doc.alarms).toEqual(res2.doc.alarms);
    expect(res1.report.imported).toBe(res2.report.imported);
  });

  it('rejects corrupt JSON syntax', () => {
    const res = processSetupJson('{ format: "tempo-setup", broken json');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('Invalid JSON syntax');
  });

  it('partially unusable file imports good items and reports skipped items', () => {
    const partiallyUnusable = {
      ...realisticDoc,
      alarms: [
        ...realisticDoc.alarms,
        {
          id: 'bad_alarm',
          label: 'Broken Alarm',
          time: 'invalid:time',
          repeat: 'daily',
        },
      ],
    };

    const res = processSetupJson(JSON.stringify(partiallyUnusable));
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.report.imported).toBe(2);
    expect(res.report.skipped).toHaveLength(1);
    expect(res.report.skipped[0].label).toBe('Broken Alarm');
    expect(res.report.skipped[0].reason).toContain('Invalid time format');
  });
});
