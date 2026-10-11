import { describe, it, expect, beforeEach } from 'vitest';
import {
  SETTINGS_ALLOW_LIST,
  RED_ZONE_KEYS,
  RED_ZONE_PREFIXES,
  RED_ZONE_REDIRECT_MESSAGE,
  isRedZoneKey,
  isAllowedSettingKey,
  guardSettingKey,
  validateSetting,
  getSetting,
  setSetting,
  getPref,
  resetSettingsCacheForTesting,
} from '../settings';
import { StoreService } from '../store';
import { AICompilerService } from '../aiCompiler';

describe('Settings Allow-List & Red Zone Guard (R02, R05)', () => {
  beforeEach(() => {
    resetSettingsCacheForTesting();
    StoreService.resetCache();
  });

  describe('allow-list accept/reject', () => {
    it('accepts all 14 canonical allow-list keys', () => {
      expect(SETTINGS_ALLOW_LIST).toHaveLength(14);
      for (const key of SETTINGS_ALLOW_LIST) {
        expect(isAllowedSettingKey(key)).toBe(true);
        const guard = guardSettingKey(key);
        expect(guard.allowed).toBe(true);
      }
    });

    it('rejects unknown keys outside allow-list', () => {
      const unknownKeys = [
        'tempo_unknown_key',
        'random_setting',
        'custom_preference',
        'some_arbitrary_value',
      ];
      for (const key of unknownKeys) {
        expect(isAllowedSettingKey(key)).toBe(false);
        const guard = guardSettingKey(key);
        expect(guard.allowed).toBe(false);
        if (!guard.allowed) {
          expect(guard.error).toContain('не входит в список разрешённых настроек');
        }
      }
    });
  });

  describe('Red Zone protection: exact keys + prefixes (R05)', () => {
    it('contains exact keys and prefixes', () => {
      expect(RED_ZONE_KEYS).toEqual([
        'tempo_vault_path',
        'tempo_backup_path',
        'tempo_gcal_token',
        'tempo_device_id',
      ]);
      expect(RED_ZONE_PREFIXES).toEqual([
        'billing.',
        'tempo_sync_',
        'translate_key_',
        'lemonSqueezy',
        'ai-api-key',
      ]);
    });

    it('identifies exact keys (equality only) and prefixes (incl. sub-keys) as Red Zone', () => {
      for (const key of RED_ZONE_KEYS) {
        expect(isRedZoneKey(key)).toBe(true);
        expect(isRedZoneKey(`${key}_extra_segment`)).toBe(false);
      }
      for (const prefix of RED_ZONE_PREFIXES) {
        expect(isRedZoneKey(prefix)).toBe(true);
        expect(isRedZoneKey(`${prefix}_extra_segment`)).toBe(true);

        const guard = guardSettingKey(prefix);
        expect(guard.allowed).toBe(false);
        if (!guard.allowed) {
          expect(guard.error).toBe(RED_ZONE_REDIRECT_MESSAGE);
          expect(guard.error).toContain('SettingsView');
        }
      }
    });

    it('blocks reading Red Zone keys via getSetting without accessing DB/keyring', async () => {
      for (const prefix of RED_ZONE_PREFIXES) {
        const res = await getSetting(prefix);
        expect(res.success).toBe(false);
        expect(res.error).toBe(RED_ZONE_REDIRECT_MESSAGE);
        expect(res.error).toContain('SettingsView');
      }
    });

    it('blocks writing Red Zone keys via setSetting without accessing DB/keyring', async () => {
      for (const prefix of RED_ZONE_PREFIXES) {
        const res = await setSetting(prefix, 'malicious_value');
        expect(res.success).toBe(false);
        expect(res.error).toBe(RED_ZONE_REDIRECT_MESSAGE);
        expect(res.error).toContain('SettingsView');
      }
    });
  });

  describe('Value type and range validation (R02)', () => {
    it('validates tempo_accent against fixed AccentId enum', async () => {
      const valid = validateSetting('tempo_accent', 'amber');
      expect(valid.valid).toBe(true);

      const invalid = validateSetting('tempo_accent', 'neon-purple');
      expect(invalid.valid).toBe(false);
      if (!invalid.valid) {
        expect(invalid.expected).toContain('enum:');
        expect(invalid.example).toBe('amber');
        expect(invalid.error).toContain('Недопустимое значение');
      }
    });

    it('validates tempo_theme_mode against fixed theme enum', async () => {
      expect(validateSetting('tempo_theme_mode', 'dark').valid).toBe(true);
      expect(validateSetting('tempo_theme_mode', 'light').valid).toBe(true);
      expect(validateSetting('tempo_theme_mode', 'system').valid).toBe(true);

      const invalid = validateSetting('tempo_theme_mode', 'solarized');
      expect(invalid.valid).toBe(false);
      if (!invalid.valid) {
        expect(invalid.expected).toContain('enum: dark, light, system');
        expect(invalid.example).toBe('dark');
      }
    });

    it('validates tempo_font_size as number > 0', async () => {
      expect(validateSetting('tempo_font_size', 14).valid).toBe(true);

      expect(validateSetting('tempo_font_size', 0).valid).toBe(false);
      expect(validateSetting('tempo_font_size', -1).valid).toBe(false);
      expect(validateSetting('tempo_font_size', '14').valid).toBe(false);
    });

    it('validates tempo_sound_enabled and shortcuts as booleans', async () => {
      expect(validateSetting('tempo_sound_enabled', true).valid).toBe(true);
      expect(validateSetting('tempo_sound_enabled', false).valid).toBe(true);
      expect(validateSetting('tempo_sound_enabled', 'true').valid).toBe(false);

      expect(validateSetting('tempo_shortcuts_enabled', true).valid).toBe(true);
      expect(validateSetting('tempo_shortcuts_enabled', 1).valid).toBe(false);
    });

    it('validates tempo_sound_volume as number >= 0 and <= 1 (0 = mute)', async () => {
      expect(validateSetting('tempo_sound_volume', 0.8).valid).toBe(true);
      expect(validateSetting('tempo_sound_volume', 1).valid).toBe(true);
      expect(validateSetting('tempo_sound_volume', 0).valid).toBe(true);

      expect(validateSetting('tempo_sound_volume', -0.2).valid).toBe(false);
      expect(validateSetting('tempo_sound_volume', 2).valid).toBe(false);
    });

    it('validates tempo_alarm_default_sound against fixed sound enum', async () => {
      expect(validateSetting('tempo_alarm_default_sound', 'chime').valid).toBe(true);
      expect(validateSetting('tempo_alarm_default_sound', 'radar').valid).toBe(true);

      const invalid = validateSetting('tempo_alarm_default_sound', 'screaming');
      expect(invalid.valid).toBe(false);
      if (!invalid.valid) {
        expect(invalid.expected).toContain('enum: gentle, chime, arpeggio, bell, radar, energetic, beep');
      }
    });

    it('validates pomodoro interval numbers > 0', async () => {
      expect(validateSetting('tempo_pomodoro_work', 25).valid).toBe(true);
      expect(validateSetting('tempo_pomodoro_short_break', 5).valid).toBe(true);
      expect(validateSetting('tempo_pomodoro_long_break', 15).valid).toBe(true);

      expect(validateSetting('tempo_pomodoro_work', 0).valid).toBe(false);
      expect(validateSetting('tempo_pomodoro_short_break', -5).valid).toBe(false);
      expect(validateSetting('tempo_pomodoro_long_break', 0).valid).toBe(false);
    });

    it('validates stt language and punctuation', async () => {
      expect(validateSetting('tempo_stt_default_language', 'ru').valid).toBe(true);
      expect(validateSetting('tempo_stt_default_language', 'en').valid).toBe(true);
      expect(validateSetting('tempo_stt_default_language', 'klingon').valid).toBe(false);

      expect(validateSetting('tempo_stt_auto_punctuation', true).valid).toBe(true);
      expect(validateSetting('tempo_stt_auto_punctuation', 'yes').valid).toBe(false);
    });

    it('validates calendar view and week start day', async () => {
      expect(validateSetting('tempo_default_calendar_view', 'month').valid).toBe(true);
      expect(validateSetting('tempo_default_calendar_view', 'year').valid).toBe(false);

      expect(validateSetting('tempo_week_start_day', 1).valid).toBe(true);
      expect(validateSetting('tempo_week_start_day', 0).valid).toBe(true);
      expect(validateSetting('tempo_week_start_day', 'monday').valid).toBe(true);
      expect(validateSetting('tempo_week_start_day', 5).valid).toBe(false);
    });
  });

  describe('Integration with StoreService and getPref (R02)', () => {
    it('writing preference via StoreService is reflected in getPref and getSetting', async () => {
      await StoreService.setPreference('tempo_accent', 'pink');
      expect(getPref('tempo_accent', '')).toBe('pink');

      const setting = await getSetting('tempo_accent');
      expect(setting.success).toBe(true);
      expect(setting.value).toBe('pink');
    });

    it('writing preference via setSetting is reflected in StoreService and getPref', async () => {
      const result = await setSetting('tempo_accent', 'teal');
      expect(result.success).toBe(true);

      expect(getPref('tempo_accent', '')).toBe('teal');
      expect(StoreService.getPreference('tempo_accent', '')).toBe('teal');
    });
  });

  describe('aiCompiler settings tools actions (R02, R05)', () => {
    it('parseActionJson parses get_setting and set_setting actions', () => {
      const planGet = AICompilerService.parseActionJson(
        JSON.stringify({ action: 'get_setting', key: 'tempo_accent', explanation: 'Get accent' })
      );
      expect(planGet.action).toBe('get_setting');
      expect(planGet.key).toBe('tempo_accent');

      const planSet = AICompilerService.parseActionJson(
        JSON.stringify({
          action: 'set_setting',
          key: 'tempo_pomodoro_work',
          value: 30,
          explanation: 'Set pomodoro work',
        })
      );
      expect(planSet.action).toBe('set_setting');
      expect(planSet.key).toBe('tempo_pomodoro_work');
      expect(planSet.value).toBe(30);
    });

    it('executeAction get_setting returns cached preference', async () => {
      await StoreService.setPreference('tempo_accent', 'emerald');
      const outcome = await AICompilerService.executeAction({
        action: 'get_setting',
        key: 'tempo_accent',
        explanation: 'Check accent',
      });
      expect(outcome.action).toBe('get_setting');
      expect(outcome.value).toBe('emerald');
      expect(outcome.error).toBeUndefined();
    });

    it('executeAction get_setting blocks Red Zone keys', async () => {
      const outcome = await AICompilerService.executeAction({
        action: 'get_setting',
        key: 'tempo_vault_path',
        explanation: 'Check vault',
      });
      expect(outcome.action).toBe('get_setting');
      expect(outcome.error).toBe(RED_ZONE_REDIRECT_MESSAGE);
      expect(outcome.explanation).toContain('SettingsView');
    });

    it('executeAction set_setting updates preference on valid allow-list key and value', async () => {
      const outcome = await AICompilerService.executeAction({
        action: 'set_setting',
        key: 'tempo_pomodoro_work',
        value: 45,
        explanation: 'Change focus time',
      });
      expect(outcome.action).toBe('set_setting');
      expect(outcome.error).toBeUndefined();
      expect(getPref('tempo_pomodoro_work', 0)).toBe(45);
    });

    it('executeAction set_setting rejects out-of-range value with expected and example', async () => {
      const outcome = await AICompilerService.executeAction({
        action: 'set_setting',
        key: 'tempo_pomodoro_work',
        value: -10,
        explanation: 'Negative focus time',
      });
      expect(outcome.action).toBe('set_setting');
      expect(outcome.error).toBeDefined();
      expect(outcome.expected).toBe('number > 0 (minutes)');
      expect(outcome.example).toBe(25);
    });

    it('executeAction set_setting blocks Red Zone keys', async () => {
      const outcome = await AICompilerService.executeAction({
        action: 'set_setting',
        key: 'tempo_gcal_token',
        value: 'hacked_token',
        explanation: 'Modify token',
      });
      expect(outcome.action).toBe('set_setting');
      expect(outcome.error).toBe(RED_ZONE_REDIRECT_MESSAGE);
      expect(outcome.explanation).toContain('SettingsView');
      expect(getPref('tempo_gcal_token', null)).toBeNull();
    });
  });
});
