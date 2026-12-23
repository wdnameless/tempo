import { invoke } from '@tauri-apps/api/core';

export type PrefListener = (key: string, value: unknown) => void;

const listeners = new Set<PrefListener>();
const prefCache = new Map<string, unknown>();

/**
 * Initializes the in-memory preference cache from the DB.
 * Called once during dbReady().
 */
export async function initSettingsCache(): Promise<void> {
  try {
    const rows = await invoke<Array<{ key: string; value: string }>>('db_list', {
      table: 'preferences',
      includeDeleted: false,
    });
    prefCache.clear();
    for (const row of rows) {
      try {
        prefCache.set(row.key, JSON.parse(row.value));
      } catch {
        prefCache.set(row.key, row.value);
      }
    }
  } catch (err) {
    console.error('Failed to initialize settings cache:', err);
  }
}

/**
 * Returns a cached preference synchronously for render-time safety,
 * or fallback if not yet set or not found.
 */
export function getPref<T>(key: string, fallback: T): T {
  if (!prefCache.has(key)) {
    return fallback;
  }
  return prefCache.get(key) as T;
}

/**
 * Sets a preference in both the local cache and persists to SQLite via db_pref_set.
 */
export async function setPref<T>(key: string, value: T): Promise<void> {
  prefCache.set(key, value);
  const serialized = JSON.stringify(value);
  try {
    await invoke<void>('db_pref_set', { key, value: serialized });
  } catch {
    // In unit test environments where invoke is not mocked, prefCache still functions.
  }
  for (const listener of listeners) {
    try {
      listener(key, value);
    } catch (err) {
      console.error('Error in pref listener:', err);
    }
  }
}

/**
 * Subscribes to preference changes. Returns an unsubscribe function.
 */
export function subscribePrefs(cb: PrefListener): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * For test resets.
 */
export function resetSettingsCacheForTesting(): void {
  prefCache.clear();
  listeners.clear();
}

/**
 * Interfaces.md §3: Settings Allow-List & Red Zone Guard
 */
export const SETTINGS_ALLOW_LIST = [
  'tempo_accent',
  'tempo_theme_mode',
  'tempo_font_size',
  'tempo_sound_enabled',
  'tempo_sound_volume',
  'tempo_alarm_default_sound',
  'tempo_pomodoro_work',
  'tempo_pomodoro_short_break',
  'tempo_pomodoro_long_break',
  'tempo_stt_default_language',
  'tempo_stt_auto_punctuation',
  'tempo_default_calendar_view',
  'tempo_week_start_day',
  'tempo_shortcuts_enabled',
] as const;

export type AllowedSettingKey = (typeof SETTINGS_ALLOW_LIST)[number];

export const RED_ZONE_KEYS = [
  'tempo_vault_path',
  'tempo_backup_path',
  'tempo_gcal_token',
  'tempo_device_id',
] as const;

export const RED_ZONE_PREFIXES = [
  'billing.',
  'tempo_sync_',
  'translate_key_',
  'lemonSqueezy',
  'ai-api-key',
] as const;

export type RedZonePrefix = (typeof RED_ZONE_PREFIXES)[number];

export const RED_ZONE_REDIRECT_MESSAGE =
  'Доступ к конфиденциальным настройкам заблокирован политикой безопасности (Red Zone). Для изменения этих параметров перейдите в SettingsView.';

export function isRedZoneKey(key: string): boolean {
  if (typeof key !== 'string') return false;
  if ((RED_ZONE_KEYS as readonly string[]).includes(key)) return true;
  return RED_ZONE_PREFIXES.some((prefix) => key === prefix || key.startsWith(prefix));
}

const EXPORT_FORBIDDEN_SUBSTRINGS = [
  'secret',
  'token',
  'apikey',
  'api_key',
  'api-key',
  'password',
  'credential',
  'private_key',
  'history',
  'sessions',
  'backup',
  'snapshot',
  'legacy_import',
  'mcp_servers',
] as const;

const EXPORT_ALLOWED_PREFIXES = [
  'tempo_accent',
  'tempo_theme',
  'tempo_font',
  'tempo_lang',
  'tempo_sound',
  'tempo_alarm_',
  'tempo_pomodoro_',
  'tempo_stt_',
  'tempo_default_',
  'tempo_week_',
  'tempo_shortcuts_',
  'tempo_ui_',
  'tempo_live_',
  'tempo_sidebar_',
  'tempo_notes_',
] as const;

/**
 * Returns true when a preference key is safe to include in user backups:
 * explicitly excludes Red Zone keys, secrets/tokens, history, sessions, and backups.
 */
export function isExportablePreferenceKey(key: string): boolean {
  if (!key || typeof key !== 'string') return false;
  if (isRedZoneKey(key)) return false;
  const lower = key.toLowerCase();
  if (EXPORT_FORBIDDEN_SUBSTRINGS.some((bad) => lower.includes(bad))) {
    return false;
  }
  if ((SETTINGS_ALLOW_LIST as readonly string[]).includes(key)) {
    return true;
  }
  return EXPORT_ALLOWED_PREFIXES.some((prefix) => key === prefix || key.startsWith(prefix));
}

/**
 * Returns a clean snapshot of all exportable user preferences from the live cache
 * (excluding secrets, Red Zone keys, histories, and oversized blobs > 32 KB).
 */
export function exportAllowedPreferences(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of prefCache.entries()) {
    if (!isExportablePreferenceKey(key)) continue;
    try {
      const serialized = JSON.stringify(value);
      if (serialized !== undefined && serialized.length <= 32_768) {
        out[key] = value;
      }
    } catch {
      // Skip non-serializable entries
    }
  }
  return out;
}

export function isAllowedSettingKey(key: string): key is AllowedSettingKey {
  return (SETTINGS_ALLOW_LIST as readonly string[]).includes(key);
}

export interface SettingValidationRule {
  expected: string;
  example: unknown;
  validate: (val: unknown) => boolean;
}

export const SETTING_RULES: Record<AllowedSettingKey, SettingValidationRule> = {
  tempo_accent: {
    expected: 'enum: white, amber, orange, red, pink, violet, blue, teal, green',
    example: 'amber',
    validate: (val) =>
      typeof val === 'string' &&
      ['white', 'amber', 'orange', 'red', 'pink', 'violet', 'blue', 'teal', 'green'].includes(val),
  },
  tempo_theme_mode: {
    expected: 'enum: dark, light, system',
    example: 'dark',
    validate: (val) => typeof val === 'string' && ['dark', 'light', 'system'].includes(val),
  },
  tempo_font_size: {
    expected: 'number > 0',
    example: 14,
    validate: (val) => typeof val === 'number' && Number.isFinite(val) && val > 0,
  },
  tempo_sound_enabled: {
    expected: 'boolean (true or false)',
    example: true,
    validate: (val) => typeof val === 'boolean',
  },
  tempo_sound_volume: {
    expected: 'number >= 0 and <= 1',
    example: 0.8,
    validate: (val) => typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 1,
  },
  tempo_alarm_default_sound: {
    expected: 'enum: gentle, chime, arpeggio, bell, radar, energetic, beep',
    example: 'chime',
    validate: (val) =>
      typeof val === 'string' &&
      ['gentle', 'chime', 'arpeggio', 'bell', 'radar', 'energetic', 'beep'].includes(val),
  },
  tempo_pomodoro_work: {
    expected: 'number > 0 (minutes)',
    example: 25,
    validate: (val) => typeof val === 'number' && Number.isFinite(val) && val > 0,
  },
  tempo_pomodoro_short_break: {
    expected: 'number > 0 (minutes)',
    example: 5,
    validate: (val) => typeof val === 'number' && Number.isFinite(val) && val > 0,
  },
  tempo_pomodoro_long_break: {
    expected: 'number > 0 (minutes)',
    example: 15,
    validate: (val) => typeof val === 'number' && Number.isFinite(val) && val > 0,
  },
  tempo_stt_default_language: {
    expected: 'enum: ru, en, auto',
    example: 'ru',
    validate: (val) => typeof val === 'string' && ['ru', 'en', 'auto'].includes(val),
  },
  tempo_stt_auto_punctuation: {
    expected: 'boolean (true or false)',
    example: true,
    validate: (val) => typeof val === 'boolean',
  },
  tempo_default_calendar_view: {
    expected: 'enum: day, week, month',
    example: 'week',
    validate: (val) => typeof val === 'string' && ['day', 'week', 'month'].includes(val),
  },
  tempo_week_start_day: {
    expected: '0, 1, "sunday", or "monday"',
    example: 1,
    validate: (val) =>
      (typeof val === 'number' && (val === 0 || val === 1)) ||
      (typeof val === 'string' && ['sunday', 'monday'].includes(val.toLowerCase())),
  },
  tempo_shortcuts_enabled: {
    expected: 'boolean (true or false)',
    example: true,
    validate: (val) => typeof val === 'boolean',
  },
};

export function guardSettingKey(
  key: string,
): { allowed: true; key: AllowedSettingKey } | { allowed: false; error: string } {
  if (isRedZoneKey(key)) {
    return { allowed: false, error: RED_ZONE_REDIRECT_MESSAGE };
  }
  if (!isAllowedSettingKey(key)) {
    return { allowed: false, error: `Настройка «${key}» не входит в список разрешённых настроек.` };
  }
  return { allowed: true, key };
}

export function validateSetting(
  key: string,
  value: unknown,
): { valid: true } | { valid: false; error: string; expected?: string; example?: unknown } {
  const guard = guardSettingKey(key);
  if (!guard.allowed) {
    return { valid: false, error: guard.error };
  }
  const rule = SETTING_RULES[guard.key];
  if (!rule.validate(value)) {
    return {
      valid: false,
      error: `Недопустимое значение для настройки «${key}». Ожидается: ${rule.expected}. Пример: ${JSON.stringify(rule.example)}.`,
      expected: rule.expected,
      example: rule.example,
    };
  }
  return { valid: true };
}

export async function getSetting(
  key: string,
): Promise<{ success: boolean; key: string; value?: unknown; error?: string }> {
  const guard = guardSettingKey(key);
  if (!guard.allowed) {
    return { success: false, key, error: guard.error };
  }
  return { success: true, key, value: getPref(guard.key, undefined) };
}

export async function setSetting(
  key: string,
  value: unknown,
): Promise<{
  success: boolean;
  key: string;
  value?: unknown;
  error?: string;
  expected?: string;
  example?: unknown;
}> {
  const guard = guardSettingKey(key);
  if (!guard.allowed) {
    return { success: false, key, error: guard.error };
  }
  const validation = validateSetting(guard.key, value);
  if (!validation.valid) {
    return {
      success: false,
      key,
      error: validation.error,
      expected: validation.expected,
      example: validation.example,
    };
  }
  await setPref(guard.key, value);
  return { success: true, key, value };
}

export const PREF_SCREENSHOT_HOTKEY = 'screenshot.hotkey';
export const PREF_SCREENSHOTS_DIR = 'screenshots.dir';
export const DEFAULT_SCREENSHOT_HOTKEY = 'PrintScreen';
export const DEFAULT_SCREENSHOTS_DIR = '';

export function getScreenshotHotkeyPref(): string {
  return getPref<string>(PREF_SCREENSHOT_HOTKEY, DEFAULT_SCREENSHOT_HOTKEY);
}

export async function setScreenshotHotkeyPref(hotkey: string): Promise<void> {
  await setPref(PREF_SCREENSHOT_HOTKEY, hotkey);
}

export function getScreenshotsDirPref(): string {
  return getPref<string>(PREF_SCREENSHOTS_DIR, DEFAULT_SCREENSHOTS_DIR);
}

export async function setScreenshotsDirPref(dir: string): Promise<void> {
  await setPref(PREF_SCREENSHOTS_DIR, dir);
}
