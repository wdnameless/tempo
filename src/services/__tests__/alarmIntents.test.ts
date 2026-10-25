// src/services/__tests__/alarmIntents.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { applyAlarmDrafts } from '../alarmIntents';
import { applyAlarms, type Alarm } from '../alarms';
import type { AlarmDraft } from '../aiCompiler';

vi.mock('../alarms', () => ({
  applyAlarms: vi.fn(async (alarms: Alarm[]) => alarms),
}));

describe('alarmIntents service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('maps 2 drafts to 2 Alarm rows written via applyAlarms', async () => {
    const drafts: AlarmDraft[] = [
      {
        label: 'Утренняя зарядка',
        time: '07:00',
        repeat: 'daily',
        days: [1, 2, 3, 4, 5],
      },
      {
        label: 'Отбой',
        time: '23:00',
        repeat: 'once',
      },
    ];

    const result = await applyAlarmDrafts(drafts);

    expect(applyAlarms).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(2);

    expect(result[0]).toMatchObject({
      label: 'Утренняя зарядка',
      time: '07:00',
      repeat: 'daily',
      days: [1, 2, 3, 4, 5],
      enabled: true,
      sound: 'gentle',
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      voicePrompt: null,
      note: null,
    });
    expect(typeof result[0].id).toBe('string');
    expect(result[0].id.length).toBeGreaterThan(0);

    expect(result[1]).toMatchObject({
      label: 'Отбой',
      time: '23:00',
      repeat: 'once',
      days: [],
      enabled: true,
      sound: 'gentle',
      voicePrompt: null,
      note: null,
    });
  });

  it('truncates labels to 60 characters and falls back to "Будильник"', async () => {
    const longLabel = 'Очень длинное название будильника, которое превышает максимальный лимит в шестьдесят символов';
    const drafts: AlarmDraft[] = [
      {
        label: longLabel,
        time: '08:00',
        repeat: 'once',
      },
      {
        label: '',
        time: '08:30',
        repeat: 'once',
      },
    ];

    const result = await applyAlarmDrafts(drafts);

    expect(result[0].label).toBe(longLabel.slice(0, 60));
    expect(result[0].label.length).toBe(60);
    expect(result[1].label).toBe('Будильник');
  });

  it('resolves voicePrompt fallback chain correctly', async () => {
    const drafts: AlarmDraft[] = [
      // Case 1: Explicit voicePrompt overrides note
      {
        label: 'Alarm 1',
        time: '10:00',
        repeat: 'once',
        voicePrompt: 'Wake up immediately',
        note: 'Some background note',
      },
      // Case 2: Missing voicePrompt falls back to note
      {
        label: 'Alarm 2',
        time: '11:00',
        repeat: 'once',
        note: 'Fallback from note',
      },
      // Case 3: Neither provided falls back to null
      {
        label: 'Alarm 3',
        time: '12:00',
        repeat: 'once',
      },
    ];

    const result = await applyAlarmDrafts(drafts);

    expect(result[0].voicePrompt).toBe('Wake up immediately');
    expect(result[0].note).toBe('Some background note');

    expect(result[1].voicePrompt).toBe('Fallback from note');
    expect(result[1].note).toBe('Fallback from note');

    expect(result[2].voicePrompt).toBeNull();
    expect(result[2].note).toBeNull();
  });

  it('passes through custom sound, days, date, intervalMinutes, windowStart, windowEnd', async () => {
    const drafts: AlarmDraft[] = [
      {
        label: 'Interval water',
        time: '09:00',
        repeat: 'interval',
        days: [0, 6],
        date: '2026-10-30',
        intervalMinutes: 45,
        windowStart: '09:00',
        windowEnd: '18:00',
        sound: 'radar',
      },
    ];

    const result = await applyAlarmDrafts(drafts);

    expect(result[0]).toMatchObject({
      sound: 'radar',
      days: [0, 6],
      date: '2026-10-30',
      intervalMinutes: 45,
      windowStart: '09:00',
      windowEnd: '18:00',
    });
  });

  it('returns empty array when drafts is empty without calling applyAlarms', async () => {
    const result = await applyAlarmDrafts([]);
    expect(result).toEqual([]);
    expect(applyAlarms).not.toHaveBeenCalled();
  });
});
