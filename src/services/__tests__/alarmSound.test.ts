import { describe, expect, it, beforeEach, vi } from 'vitest';

const mockDb = new Map<string, Record<string, unknown>>();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn((cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'db_list') {
      return Promise.resolve(Array.from(mockDb.values()));
    }
    if (cmd === 'db_insert') {
      const row = (args?.row as Record<string, unknown>) || {};
      const id = (row.id as string) || `id-${Date.now()}`;
      const saved = { ...row, id, updated_at: new Date().toISOString(), deleted_at: null };
      mockDb.set(id, saved);
      return Promise.resolve(saved);
    }
    if (cmd === 'db_update') {
      const id = args?.id as string;
      const patch = (args?.patch as Record<string, unknown>) || {};
      const existing = mockDb.get(id) || { id };
      const updated = { ...existing, ...patch, updated_at: new Date().toISOString() };
      mockDb.set(id, updated);
      return Promise.resolve(updated);
    }
    return Promise.resolve(undefined);
  }),
}));
import { StoreService } from '../store';
import {
  DEFAULT_SOUND_PREF,
  SOUND_OVERRIDE_PREF,
  FALLBACK_ALARM_SOUND,
  resolveAlarmSound,
  formatCountdown,
  sortByNextRing,
  setDefaultAlarmSound,
  getDefaultAlarmSound,
  normalizeLegacyAlarmSounds,
  LEGACY_SOUND_NORMALIZED_PREF,
} from '../alarmSound';
import type { Alarm, AlarmPreview } from '../alarms';
import { I18nService } from '../i18n';

describe('alarmSound service', () => {
  beforeEach(() => {
    mockDb.clear();
    StoreService.resetCache();
    StoreService.setPreference(DEFAULT_SOUND_PREF, '');
    StoreService.setPreference('tempo_alarm_sound_profile', '');
    StoreService.setPreference(LEGACY_SOUND_NORMALIZED_PREF, false);
  });
  describe('resolveAlarmSound', () => {
    it('applies default sound when alarm has no override or sound is "default"', () => {
      setDefaultAlarmSound('chime');
      expect(getDefaultAlarmSound()).toBe('chime');

      // Alarm with 'default' sound uses configured default
      const sound1 = resolveAlarmSound({ id: 'a1', sound: 'default' });
      expect(sound1).toBe('chime');

      // Alarm with empty sound uses configured default
      const sound2 = resolveAlarmSound({ id: 'a2', sound: '' });
      expect(sound2).toBe('chime');
    });

    it('with default="radar" and an alarm of sound="default" rings "radar", and with sound="bell" rings "bell"', () => {
      setDefaultAlarmSound('radar');
      expect(getDefaultAlarmSound()).toBe('radar');

      const resolvedDefault = resolveAlarmSound({ id: 'a1', sound: 'default' });
      expect(resolvedDefault).toBe('radar');

      const resolvedBell = resolveAlarmSound({ id: 'a2', sound: 'bell' });
      expect(resolvedBell).toBe('bell');
    });

    it('override wins when alarm carries an explicit valid sound', () => {
      setDefaultAlarmSound('bell');

      // Direct override on alarm object
      const sound1 = resolveAlarmSound({ id: 'a1', sound: 'radar' });
      expect(sound1).toBe('radar');

      // Custom file path override
      const sound2 = resolveAlarmSound({ id: 'a2', sound: 'C:/audio/morning.mp3' });
      expect(sound2).toBe('C:/audio/morning.mp3');

      // Override via preference
      StoreService.setPreference(SOUND_OVERRIDE_PREF('a3'), 'arpeggio');
      const sound3 = resolveAlarmSound({ id: 'a3', sound: 'default' });
      expect(sound3).toBe('arpeggio');
    });

    it('unknown id or unknown sound safely falls back', () => {
      // With default set to bell
      setDefaultAlarmSound('bell');

      // Unknown id with default sound falls back to default
      const sound1 = resolveAlarmSound({ id: 'unknown_alarm_id', sound: 'default' });
      expect(sound1).toBe('bell');

      // Unknown sound name falls back to default
      const sound2 = resolveAlarmSound({ id: 'a1', sound: 'non_existent_sound_xyz' });
      expect(sound2).toBe('bell');

      // If default is not set or empty, falls back to gentle
      StoreService.setPreference(DEFAULT_SOUND_PREF, '');
      StoreService.setPreference('tempo_alarm_sound_profile', '');
      const sound3 = resolveAlarmSound({ id: 'unknown_alarm_id', sound: 'default' });
      expect(sound3).toBe(FALLBACK_ALARM_SOUND);
    });
  });

  describe('formatCountdown', () => {
    const t = I18nService.t();
    const baseNow = new Date('2026-09-25T12:00:00.000Z');

    it('returns empty string on empty or invalid ISO input', () => {
      expect(formatCountdown(undefined, baseNow, t)).toBe('');
      expect(formatCountdown('', baseNow, t)).toBe('');
      expect(formatCountdown('not-a-date', baseNow, t)).toBe('');
    });

    it('formats past boundary (missed/passed alarm)', () => {
      const pastIso = new Date('2026-09-25T11:50:00.000Z').toISOString();
      const res = formatCountdown(pastIso, baseNow, t);
      expect(res).toBe(t.alarmsSkipped); // 'Пропущен'
    });

    it('formats soon boundary (within 60 seconds)', () => {
      const soonIso = new Date('2026-09-25T12:00:30.000Z').toISOString();
      const res = formatCountdown(soonIso, baseNow, t);
      expect(res).toBe('сейчас');

      const edgeSoonIso = new Date('2026-09-25T12:00:00.000Z').toISOString();
      expect(formatCountdown(edgeSoonIso, baseNow, t)).toBe('сейчас');
    });

    it('formats hours and minutes countdown correctly', () => {
      // 15 minutes away
      const in15m = new Date('2026-09-25T12:15:00.000Z').toISOString();
      expect(formatCountdown(in15m, baseNow, t)).toBe('через 15 мин');

      // 2 hours 15 minutes away
      const in2h15m = new Date('2026-09-25T14:15:00.000Z').toISOString();
      expect(formatCountdown(in2h15m, baseNow, t)).toBe('через 2 ч 15 мин');

      // Exactly 2 hours away
      const in2h = new Date('2026-09-25T14:00:00.000Z').toISOString();
      expect(formatCountdown(in2h, baseNow, t)).toBe('через 2 ч');

      // 1 day and 3 hours away
      const in1d3h = new Date('2026-09-26T15:00:00.000Z').toISOString();
      expect(formatCountdown(in1d3h, baseNow, t)).toBe('через 1 д 3 ч');
    });

    it('supports English translation', () => {
      const enT = {
        ...t,
        alarmsToday: 'Today',
        alarmsSkipped: 'Missed',
      };
      const pastIso = new Date('2026-09-25T11:00:00.000Z').toISOString();
      expect(formatCountdown(pastIso, baseNow, enT)).toBe('Missed');

      const soonIso = new Date('2026-09-25T12:00:10.000Z').toISOString();
      expect(formatCountdown(soonIso, baseNow, enT)).toBe('now');

      const in2h15m = new Date('2026-09-25T14:15:00.000Z').toISOString();
      expect(formatCountdown(in2h15m, baseNow, enT)).toBe('in 2 h 15 min');
    });
  });

  describe('sortByNextRing', () => {
    const fixedNow = new Date('2026-09-25T08:00:00.000Z');

    const regularAlarmA: Alarm = {
      id: 'alarm_a',
      label: 'Wake up',
      time: '10:00',
      repeat: 'daily',
      days: [],
      enabled: true,
      sound: 'default',
    };

    const derivedAlarmB: Alarm = {
      id: 'derived_b',
      label: 'Chair workout set 1',
      time: '09:00',
      repeat: 'interval',
      days: [],
      enabled: true,
      sound: 'chime',
      scheduleId: 'program_123',
    };

    const lateAlarmC: Alarm = {
      id: 'alarm_c',
      label: 'Evening walk',
      time: '19:00',
      repeat: 'daily',
      days: [],
      enabled: true,
      sound: 'default',
    };

    const disabledAlarmD: Alarm = {
      id: 'alarm_d',
      label: 'Inactive',
      time: '08:30',
      repeat: 'once',
      days: [],
      enabled: false,
      sound: 'default',
    };

    const previews: Record<string, AlarmPreview> = {
      alarm_a: {
        id: 'alarm_a',
        next: ['2026-09-25T10:00:00.000Z'],
        disabled: false,
      },
      derived_b: {
        id: 'derived_b',
        next: ['2026-09-25T09:00:00.000Z'],
        disabled: false,
      },
      alarm_c: {
        id: 'alarm_c',
        next: ['2026-09-25T19:00:00.000Z'],
        disabled: false,
      },
      alarm_d: {
        id: 'alarm_d',
        next: ['2026-09-25T08:30:00.000Z'],
        disabled: true,
      },
    };

    it('orders nearest upcoming alarms first, keeping derived rows present and ordered', () => {
      const sorted = sortByNextRing(
        [lateAlarmC, regularAlarmA, disabledAlarmD, derivedAlarmB],
        previews,
        fixedNow,
      );

      // Order should be: derived_b (09:00), alarm_a (10:00), alarm_c (19:00), disabledAlarmD (disabled at end)
      expect(sorted.map((a) => a.id)).toEqual([
        'derived_b',
        'alarm_a',
        'alarm_c',
        'alarm_d',
      ]);

      // Derived row is preserved with its scheduleId
      const derivedFound = sorted.find((a) => a.id === 'derived_b');
      expect(derivedFound?.scheduleId).toBe('program_123');
    });
  });

  describe('normalizeLegacyAlarmSounds', () => {
    it('normalises legacy "gentle" alarm to "default" unless it has an override, and runs once', async () => {
      StoreService.resetCache();
      StoreService.setPreference(DEFAULT_SOUND_PREF, 'radar');
      StoreService.setPreference(SOUND_OVERRIDE_PREF('gentle-with-override'), 'gentle');
      StoreService.setPreference(LEGACY_SOUND_NORMALIZED_PREF, false);

      await StoreService.persist({
        alarms: [
          {
            id: 'legacy-gentle',
            title: 'Morning',
            label: 'Morning',
            time: '07:00',
            repeat: 'daily',
            days: [1, 2, 3, 4, 5],
            enabled: true,
            sound: 'gentle',
          },
          {
            id: 'gentle-with-override',
            title: 'Workout',
            label: 'Workout',
            time: '08:00',
            repeat: 'daily',
            days: [1, 2, 3, 4, 5],
            enabled: true,
            sound: 'gentle',
          },
          {
            id: 'explicit-bell',
            title: 'Standup',
            label: 'Standup',
            time: '10:00',
            repeat: 'daily',
            days: [1, 2, 3, 4, 5],
            enabled: true,
            sound: 'bell',
          },
        ],
      });

      const touched = await normalizeLegacyAlarmSounds();
      expect(touched).toBe(1);

      const snapshot = StoreService.getSnapshot();
      const a1 = snapshot.alarms.find((a) => a.id === 'legacy-gentle');
      const a2 = snapshot.alarms.find((a) => a.id === 'gentle-with-override');
      const a3 = snapshot.alarms.find((a) => a.id === 'explicit-bell');

      expect(a1?.sound).toBe('default');
      expect(a2?.sound).toBe('gentle');
      expect(a3?.sound).toBe('bell');

      // Idempotency: second call changes nothing and returns 0
      const secondCallTouched = await normalizeLegacyAlarmSounds();
      expect(secondCallTouched).toBe(0);

      const snapshot2 = StoreService.getSnapshot();
      expect(snapshot2.alarms.find((a) => a.id === 'legacy-gentle')?.sound).toBe('default');
      expect(snapshot2.alarms.find((a) => a.id === 'gentle-with-override')?.sound).toBe('gentle');
    });
  });
});
