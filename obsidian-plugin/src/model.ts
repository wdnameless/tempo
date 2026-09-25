export const SETUP_FORMAT = 'tempo-setup';
export const SETUP_VERSION = 1;

export const BUILTIN_SOUND_PROFILES = [
  'gentle',
  'chime',
  'arpeggio',
  'bell',
  'radar',
  'energetic',
  'beep',
] as const;

export type BuiltinSoundProfile = (typeof BUILTIN_SOUND_PROFILES)[number];

export function isBuiltinSound(sound: string): sound is BuiltinSoundProfile {
  return BUILTIN_SOUND_PROFILES.includes(sound as BuiltinSoundProfile);
}

export type AlarmRepeat = 'once' | 'daily' | 'days' | 'date' | 'interval';

export interface SetupAlarm {
  id: string;
  label: string;
  time: string; // HH:MM (24h)
  repeat: AlarmRepeat;
  days: number[]; // 0=Sun..6=Sat (Sunday-based, matches scheduler.rs)
  date: string | null; // YYYY-MM-DD
  intervalMinutes: number | null;
  windowStart: string | null; // HH:MM
  windowEnd: string | null; // HH:MM
  enabled: boolean;
  sound: string;
  voicePrompt: string | null;
  note: string | null;
}

export interface PomodoroSetup {
  focusMin: number;
  shortRestMin: number;
  longRestMin: number;
  longBreakEvery: number;
  autoStart: boolean;
  endSound: string | null;
  ticks: { enabled: boolean; volume: number };
  alarmVolume: number;
  defaultAlarmSound: string;
}

export interface SetupDocument {
  format: 'tempo-setup';
  version: number;
  exportedAt: string;
  app: { name: string; version: string };
  pomodoro: PomodoroSetup;
  alarms: SetupAlarm[];
}

export interface ParseWarning {
  label: string;
  reason: string;
}

export type ParseResult =
  | { ok: true; value: SetupDocument; warnings: ParseWarning[] }
  | { ok: false; error: string };

const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_REGEX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function isValidHHMM(time: string): boolean {
  return TIME_REGEX.test(time.trim());
}

export function isValidDate(dateStr: string): boolean {
  if (!DATE_REGEX.test(dateStr.trim())) return false;
  const d = new Date(dateStr);
  return !Number.isNaN(d.getTime());
}

export function parseSetupDocument(raw: unknown): ParseResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Document must be a JSON object' };
  }

  const obj = raw as Record<string, unknown>;

  if (obj.format !== SETUP_FORMAT) {
    return {
      ok: false,
      error: `Invalid format: expected "${SETUP_FORMAT}", got "${String(obj.format)}"`,
    };
  }

  if (obj.version !== SETUP_VERSION) {
    return {
      ok: false,
      error: `Unsupported version: expected ${SETUP_VERSION}, got ${String(obj.version)}`,
    };
  }

  const exportedAt =
    typeof obj.exportedAt === 'string' && obj.exportedAt
      ? obj.exportedAt
      : new Date().toISOString();

  const appRaw = (obj.app as Record<string, unknown>) || {};
  const app = {
    name: typeof appRaw.name === 'string' ? appRaw.name : 'Tempo',
    version: typeof appRaw.version === 'string' ? appRaw.version : '0.0.0',
  };

  const pomoRaw = (obj.pomodoro as Record<string, unknown>) || {};
  const defaultAlarmSound =
    typeof pomoRaw.defaultAlarmSound === 'string' && isBuiltinSound(pomoRaw.defaultAlarmSound)
      ? pomoRaw.defaultAlarmSound
      : 'beep';

  const pomodoro: PomodoroSetup = {
    focusMin: clamp(typeof pomoRaw.focusMin === 'number' ? pomoRaw.focusMin : 50, 10, 120),
    shortRestMin: clamp(typeof pomoRaw.shortRestMin === 'number' ? pomoRaw.shortRestMin : 10, 1, 30),
    longRestMin: clamp(typeof pomoRaw.longRestMin === 'number' ? pomoRaw.longRestMin : 20, 5, 60),
    longBreakEvery: clamp(
      typeof pomoRaw.longBreakEvery === 'number' ? pomoRaw.longBreakEvery : 4,
      1,
      12,
    ),
    autoStart: Boolean(pomoRaw.autoStart),
    endSound:
      typeof pomoRaw.endSound === 'string' && isBuiltinSound(pomoRaw.endSound)
        ? pomoRaw.endSound
        : null,
    ticks: {
      enabled:
        typeof pomoRaw.ticks === 'object' &&
        pomoRaw.ticks !== null &&
        'enabled' in pomoRaw.ticks
          ? Boolean(pomoRaw.ticks.enabled)
          : false,
      volume:
        typeof pomoRaw.ticks === 'object' &&
        pomoRaw.ticks !== null &&
        'volume' in pomoRaw.ticks &&
        typeof pomoRaw.ticks.volume === 'number'
          ? clamp(pomoRaw.ticks.volume, 0, 1)
          : 0.5,
    },
    alarmVolume: clamp(
      typeof pomoRaw.alarmVolume === 'number' ? pomoRaw.alarmVolume : 0.15,
      0,
      1,
    ),
    defaultAlarmSound,
  };

  const warnings: ParseWarning[] = [];
  const alarms: SetupAlarm[] = [];

  const alarmsRaw = Array.isArray(obj.alarms) ? obj.alarms : [];

  for (let idx = 0; idx < alarmsRaw.length; idx++) {
    const item = alarmsRaw[idx];
    if (!item || typeof item !== 'object') {
      warnings.push({ label: `Item #${idx + 1}`, reason: 'Not an object' });
      continue;
    }

    const a = item as Record<string, unknown>;
    const label = typeof a.label === 'string' && a.label.trim() ? a.label.trim() : `Alarm #${idx + 1}`;

    const time = typeof a.time === 'string' ? a.time.trim() : '';
    if (!isValidHHMM(time)) {
      warnings.push({ label, reason: `Invalid time format "${time}" (expected HH:MM)` });
      continue;
    }

    const repeat = a.repeat as AlarmRepeat;
    if (!['once', 'daily', 'days', 'date', 'interval'].includes(repeat)) {
      warnings.push({ label, reason: `Invalid repeat kind "${String(repeat)}"` });
      continue;
    }

    let days: number[] = [];
    if (repeat === 'days') {
      if (!Array.isArray(a.days) || a.days.length === 0) {
        warnings.push({ label, reason: 'Repeat is "days" but days array is empty' });
        continue;
      }
      days = a.days
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      if (days.length === 0) {
        warnings.push({ label, reason: 'No valid day numbers (0..6) provided' });
        continue;
      }
      days = Array.from(new Set(days)).sort((x, y) => x - y);
    }

    let date: string | null = null;
    if (repeat === 'date') {
      const dateStr = typeof a.date === 'string' ? a.date.trim() : '';
      if (!isValidDate(dateStr)) {
        warnings.push({ label, reason: `Invalid date "${dateStr}" (expected YYYY-MM-DD)` });
        continue;
      }
      date = dateStr;
    }

    let intervalMinutes: number | null = null;
    let windowStart: string | null = null;
    let windowEnd: string | null = null;
    if (repeat === 'interval') {
      const interval = typeof a.intervalMinutes === 'number' ? a.intervalMinutes : null;
      if (!interval || interval <= 0) {
        warnings.push({ label, reason: `Invalid intervalMinutes "${String(interval)}"` });
        continue;
      }
      intervalMinutes = interval;
      if (typeof a.windowStart === 'string' && isValidHHMM(a.windowStart)) {
        windowStart = a.windowStart.trim();
      }
      if (typeof a.windowEnd === 'string' && isValidHHMM(a.windowEnd)) {
        windowEnd = a.windowEnd.trim();
      }
    }

    let sound = typeof a.sound === 'string' && a.sound.trim() ? a.sound.trim() : defaultAlarmSound;
    if (!isBuiltinSound(sound)) {
      warnings.push({
        label,
        reason: `Unknown sound profile "${sound}", fell back to "${defaultAlarmSound}"`,
      });
      sound = defaultAlarmSound;
    }

    const alarm: SetupAlarm = {
      id: typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `alarm_${Date.now()}_${idx}`,
      label,
      time,
      repeat,
      days,
      date,
      intervalMinutes,
      windowStart,
      windowEnd,
      enabled: a.enabled !== false,
      sound,
      voicePrompt: typeof a.voicePrompt === 'string' ? a.voicePrompt : null,
      note: typeof a.note === 'string' ? a.note : null,
    };

    alarms.push(alarm);
  }

  return {
    ok: true,
    value: {
      format: SETUP_FORMAT,
      version: SETUP_VERSION,
      exportedAt,
      app,
      pomodoro,
      alarms,
    },
    warnings,
  };
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(Math.max(value, min), max);
}
