import { describe, expect, it } from 'vitest';
import {
  parseSetupDocument,
  SETUP_FORMAT,
  SETUP_VERSION,
  toVaultRelativePath,
  vaultBasePathOf,
} from '../src/model';

describe('model / parseSetupDocument', () => {
  it('parses a valid tempo-setup document', () => {
    const valid = {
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
        endSound: 'chime',
        ticks: { enabled: true, volume: 0.5 },
        alarmVolume: 0.15,
        defaultAlarmSound: 'beep',
      },
      alarms: [
        {
          id: 'alarm_1',
          label: 'Test Alarm',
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
          note: 'Do 20 squats',
        },
      ],
    };

    const res = parseSetupDocument(valid);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.format).toBe(SETUP_FORMAT);
    expect(res.value.version).toBe(SETUP_VERSION);
    expect(res.value.pomodoro.focusMin).toBe(50);
    expect(res.value.alarms).toHaveLength(1);
    expect(res.value.alarms[0].label).toBe('Test Alarm');
    expect(res.warnings).toHaveLength(0);
  });

  it('rejects corrupt format or invalid version', () => {
    expect(parseSetupDocument(null).ok).toBe(false);
    expect(parseSetupDocument('invalid string').ok).toBe(false);
    expect(parseSetupDocument({ format: 'wrong-format', version: 1 }).ok).toBe(false);
    expect(parseSetupDocument({ format: 'tempo-setup', version: 2 }).ok).toBe(false);
  });

  it('partially unusable file skips invalid entries with reasons', () => {
    const partialDoc = {
      format: 'tempo-setup',
      version: 1,
      pomodoro: {
        focusMin: 45,
        shortRestMin: 5,
        longRestMin: 15,
        longBreakEvery: 4,
        autoStart: true,
        endSound: null,
        ticks: { enabled: false, volume: 0 },
        alarmVolume: 0.2,
        defaultAlarmSound: 'beep',
      },
      alarms: [
        {
          id: 'good_1',
          label: 'Good Alarm',
          time: '14:30',
          repeat: 'daily',
          days: [],
          date: null,
          intervalMinutes: null,
          windowStart: null,
          windowEnd: null,
          enabled: true,
          sound: 'gentle',
        },
        {
          id: 'bad_time',
          label: 'Bad Time',
          time: '25:99',
          repeat: 'daily',
          days: [],
        },
        {
          id: 'bad_repeat',
          label: 'Bad Repeat',
          time: '10:00',
          repeat: 'hourly', // invalid repeat enum
        },
        {
          id: 'empty_days',
          label: 'Empty Days',
          time: '12:00',
          repeat: 'days',
          days: [],
        },
      ],
    };

    const res = parseSetupDocument(partialDoc);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.alarms).toHaveLength(1);
    expect(res.value.alarms[0].id).toBe('good_1');
    expect(res.warnings).toHaveLength(3);
    expect(res.warnings.map((w) => w.label)).toContain('Bad Time');
    expect(res.warnings.map((w) => w.label)).toContain('Bad Repeat');
    expect(res.warnings.map((w) => w.label)).toContain('Empty Days');
  });

  it('falls back to default sound when sound is unknown (e.g. filesystem path)', () => {
    const docWithCustomPath = {
      format: 'tempo-setup',
      version: 1,
      pomodoro: {
        focusMin: 50,
        shortRestMin: 10,
        longRestMin: 20,
        longBreakEvery: 4,
        autoStart: false,
        endSound: null,
        ticks: { enabled: false, volume: 0.5 },
        alarmVolume: 0.5,
        defaultAlarmSound: 'beep',
      },
      alarms: [
        {
          id: 'a1',
          label: 'Custom Audio Alarm',
          time: '09:00',
          repeat: 'daily',
          sound: 'C:/Audio/fanfare.wav',
          enabled: true,
        },
      ],
    };

    const res = parseSetupDocument(docWithCustomPath);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.value.alarms[0].sound).toBe('beep');
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0].reason).toContain('Unknown sound profile "C:/Audio/fanfare.wav"');
  });

  it('does not leak sensitive material from extra fields', () => {
    const docWithSecrets = {
      format: 'tempo-setup',
      version: 1,
      apiKey: 'sk-ant-secret12345',
      aiSettings: { model: 'gpt-4' },
      preferences: { fullDb: true },
      alarms: [
        {
          id: 'a1',
          label: 'Legs',
          time: '10:00',
          repeat: 'daily',
          sound: 'beep',
          enabled: true,
          secretToken: 'secret_token_abc',
        },
      ],
    };

    const res = parseSetupDocument(docWithSecrets);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Check that doc does not contain apiKey or preferences
    expect('apiKey' in res.value).toBe(false);
    expect('aiSettings' in res.value).toBe(false);
    expect('preferences' in res.value).toBe(false);
    expect('secretToken' in res.value.alarms[0]).toBe(false);
  });
});

describe('vault-relative paths (the "file not found" trap)', () => {
  it('turns a path copied from the OS into a vault-relative one', () => {
    expect(toVaultRelativePath('D:\\OBSIDIAN SPACE\\0. Files\\tick.mp3', 'D:\\OBSIDIAN SPACE')).toBe(
      '0. Files/tick.mp3',
    );
    expect(toVaultRelativePath('D:/OBSIDIAN SPACE/0. Files/tick.mp3', 'D:/OBSIDIAN SPACE')).toBe(
      '0. Files/tick.mp3',
    );
  });

  it('drops a drive letter even when the vault root is unknown', () => {
    expect(toVaultRelativePath('D:\\0. Files\\tick.mp3', null)).toBe('0. Files/tick.mp3');
    expect(toVaultRelativePath('C:/audio/alarm.mp3')).toBe('audio/alarm.mp3');
  });

  it('leaves an already-relative path untouched', () => {
    expect(toVaultRelativePath('0. Files/tick.mp3', 'D:/OBSIDIAN SPACE')).toBe('0. Files/tick.mp3');
    expect(toVaultRelativePath('audio/alarm.mp3')).toBe('audio/alarm.mp3');
  });

  it('is case-insensitive about the vault root, as Windows is', () => {
    expect(toVaultRelativePath('d:/obsidian space/0. Files/tick.mp3', 'D:/OBSIDIAN SPACE')).toBe(
      '0. Files/tick.mp3',
    );
  });

  it('does not mistake a sibling folder for the vault', () => {
    // "D:/OBSIDIAN SPACE-OLD/x.mp3" must not be sliced by the "D:/OBSIDIAN SPACE" prefix.
    expect(toVaultRelativePath('D:/OBSIDIAN SPACE-OLD/x.mp3', 'D:/OBSIDIAN SPACE')).toBe(
      'OBSIDIAN SPACE-OLD/x.mp3',
    );
  });

  it('returns an empty string for empty input rather than throwing', () => {
    expect(toVaultRelativePath('', 'D:/OBSIDIAN SPACE')).toBe('');
    expect(toVaultRelativePath('   ')).toBe('');
  });

  it('reads a base path from an adapter that has one and never throws when it does not', () => {
    expect(vaultBasePathOf({ getBasePath: () => 'D:/Vault' })).toBe('D:/Vault');
    expect(vaultBasePathOf({})).toBeNull();
    expect(vaultBasePathOf(null)).toBeNull();
    expect(
      vaultBasePathOf({
        getBasePath: () => {
          throw new Error('no base path on this adapter');
        },
      }),
    ).toBeNull();
  });
});
