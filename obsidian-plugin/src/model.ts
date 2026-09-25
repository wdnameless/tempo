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

export const MELODY_PREFIX = 'melody:';
export const MELODY_ID = (id: string) => `${MELODY_PREFIX}${id}`;

export function isMelodyRef(sound: string): boolean {
  return typeof sound === 'string' && sound.startsWith(MELODY_PREFIX);
}

export function melodyRefId(sound: string): string | null {
  if (!isMelodyRef(sound)) return null;
  return sound.slice(MELODY_PREFIX.length);
}

export function isFileRef(sound: string): boolean {
  if (typeof sound !== 'string' || !sound.trim()) return false;
  if (isMelodyRef(sound)) return false;
  const trimmed = sound.trim();
  return trimmed.includes('/') || trimmed.includes('\\') || /\.[a-zA-Z0-9]+$/.test(trimmed);
}

/**
 * Turns whatever the user pasted into a vault-relative path.
 *
 * Obsidian's `vault.getAbstractFileByPath` resolves against the vault root, so a path
 * copied from Explorer (`D:\Vault\0. Files\tick.mp3`) never matches and the file looks
 * missing even though it is right there. People copy the path the way they see it in the
 * OS, so the plugin accepts that form instead of asking them to translate it: separators
 * are normalised, a leading slash or drive letter is dropped, and a path that starts with
 * the vault's own root is made relative to it.
 *
 * A path that is already vault-relative is returned unchanged.
 */
export function toVaultRelativePath(raw: string, vaultBasePath?: string | null): string {
  let path = (raw || '').trim().replace(/\\/g, '/');
  if (!path) return '';

  const base = (vaultBasePath || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (base && path.toLowerCase().startsWith(`${base.toLowerCase()}/`)) {
    path = path.slice(base.length + 1);
  }

  // A drive letter can survive the check above when the vault path was not known, so the
  // remainder still has to lose it: `D:/0. Files/tick.mp3` is vault-relative by then.
  path = path.replace(/^[a-zA-Z]:\//, '').replace(/^\/+/, '');

  return path;
}

/**
 * The vault folder on disk, or null when the adapter does not expose one.
 *
 * Duck-typed rather than `instanceof FileSystemAdapter`: the class is a runtime value that
 * a test double does not have, and an adapter without a base path simply means "cannot
 * translate an absolute path" — never a crash.
 */
export function vaultBasePathOf(adapter: unknown): string | null {
  const candidate = adapter as { getBasePath?: () => unknown } | null | undefined;
  if (!candidate || typeof candidate.getBasePath !== 'function') return null;
  try {
    const base = candidate.getBasePath();
    return typeof base === 'string' && base.trim() ? base : null;
  } catch {
    return null;
  }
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

export interface AlarmDraft {
  label: string;
  time: string;
  repeat: AlarmRepeat;
  days: number[];
  date: string | null;
  intervalMinutes: number | null;
  windowStart: string | null;
  windowEnd: string | null;
  note: string | null;
  sound: string;
  enabled: boolean;
}

export type DraftValidation =
  | { ok: true; alarm: SetupAlarm }
  | { ok: false; field: keyof AlarmDraft; error: string };

/** Единственная валидация для ручного ввода и импорта. Пустой id → новый будильник. */
export function validateAlarmDraft(draft: AlarmDraft, existingId?: string): DraftValidation {
  const time = typeof draft.time === 'string' ? draft.time.trim() : '';
  if (!isValidHHMM(time)) {
    return { ok: false, field: 'time', error: `Invalid time format "${time}" (expected HH:MM)` };
  }

  const repeat = draft.repeat;
  if (!['once', 'daily', 'days', 'date', 'interval'].includes(repeat)) {
    return { ok: false, field: 'repeat', error: `Invalid repeat kind "${String(repeat)}"` };
  }

  let days: number[] = [];
  if (repeat === 'days') {
    if (!Array.isArray(draft.days) || draft.days.length === 0) {
      return { ok: false, field: 'days', error: 'Repeat is "days" but days array is empty' };
    }
    days = draft.days
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    if (days.length === 0) {
      return { ok: false, field: 'days', error: 'No valid day numbers (0..6) provided' };
    }
    days = Array.from(new Set(days)).sort((x, y) => x - y);
  }

  let date: string | null = null;
  if (repeat === 'date') {
    const dateStr = typeof draft.date === 'string' ? draft.date.trim() : '';
    if (!isValidDate(dateStr)) {
      return { ok: false, field: 'date', error: `Invalid date "${dateStr}" (expected YYYY-MM-DD)` };
    }
    date = dateStr;
  }

  let intervalMinutes: number | null = null;
  let windowStart: string | null = null;
  let windowEnd: string | null = null;
  if (repeat === 'interval') {
    const interval = typeof draft.intervalMinutes === 'number' ? draft.intervalMinutes : null;
    if (!interval || interval <= 0 || !Number.isInteger(interval)) {
      return { ok: false, field: 'intervalMinutes', error: `Invalid intervalMinutes "${String(interval)}"` };
    }
    intervalMinutes = interval;
    if (typeof draft.windowStart === 'string' && draft.windowStart.trim()) {
      if (!isValidHHMM(draft.windowStart.trim())) {
        return { ok: false, field: 'windowStart', error: `Invalid windowStart "${draft.windowStart}" (expected HH:MM)` };
      }
      windowStart = draft.windowStart.trim();
    }
    if (typeof draft.windowEnd === 'string' && draft.windowEnd.trim()) {
      if (!isValidHHMM(draft.windowEnd.trim())) {
        return { ok: false, field: 'windowEnd', error: `Invalid windowEnd "${draft.windowEnd}" (expected HH:MM)` };
      }
      windowEnd = draft.windowEnd.trim();
    }
  }

  const id =
    typeof existingId === 'string' && existingId.trim()
      ? existingId.trim()
      : `alarm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const label = typeof draft.label === 'string' && draft.label.trim() ? draft.label.trim() : 'Alarm';
  const sound = typeof draft.sound === 'string' && draft.sound.trim() ? draft.sound.trim() : 'default';

  const alarm: SetupAlarm = {
    id,
    label,
    time,
    repeat,
    days,
    date,
    intervalMinutes,
    windowStart,
    windowEnd,
    enabled: draft.enabled !== false,
    sound,
    voicePrompt: null,
    note: typeof draft.note === 'string' && draft.note.trim() ? draft.note.trim() : null,
  };

  return { ok: true, alarm };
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
  const parts = dateStr.trim().split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  const dateObj = new Date(y, m - 1, d);
  return (
    dateObj.getFullYear() === y &&
    dateObj.getMonth() === m - 1 &&
    dateObj.getDate() === d
  );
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

    const soundRaw = typeof a.sound === 'string' && a.sound.trim() ? a.sound.trim() : defaultAlarmSound;
    let sound = soundRaw;
    if (!isBuiltinSound(sound)) {
      warnings.push({
        label,
        reason: `Unknown sound profile "${sound}", fell back to "${defaultAlarmSound}"`,
      });
      sound = defaultAlarmSound;
    }

    const draft: AlarmDraft = {
      label,
      time: typeof a.time === 'string' ? a.time : '',
      repeat: a.repeat as AlarmRepeat,
      days: Array.isArray(a.days) ? a.days.map(Number) : [],
      date: typeof a.date === 'string' ? a.date : null,
      intervalMinutes: typeof a.intervalMinutes === 'number' ? a.intervalMinutes : null,
      windowStart: typeof a.windowStart === 'string' ? a.windowStart : null,
      windowEnd: typeof a.windowEnd === 'string' ? a.windowEnd : null,
      note: typeof a.note === 'string' ? a.note : null,
      sound,
      enabled: a.enabled !== false,
    };

    const id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `alarm_${Date.now()}_${idx}`;
    const result = validateAlarmDraft(draft, id);
    if (!result.ok) {
      warnings.push({ label, reason: result.error });
      continue;
    }

    if (typeof a.voicePrompt === 'string') {
      result.alarm.voicePrompt = a.voicePrompt;
    }

    alarms.push(result.alarm);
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
