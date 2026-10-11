import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPreset,
  DEFAULT_PRIMARY_PRESET,
  DEFAULT_SECONDARY_PRESET,
  DEFAULT_TRANSLATE_PRESETS,
  deletePreset,
  getActivePresetId,
  getPrimaryPreset,
  getSecondaryPresets,
  getTranslatePresetKey,
  getTranslatePresets,
  hasTranslatePresetKey,
  isValidPresetId,
  sanitizePresetId,
  setActivePresetId,
  setTranslatePresetKey,
  setTranslatePresets,
  translateWithPreset,
  updatePreset,
} from '../translatePresets';
import * as translateService from '../translate';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('../platform', () => ({
  isTauri: () => false,
}));

vi.mock('../settings', () => {
  const store = new Map<string, unknown>();
  return {
    getPref: (key: string, fallback: unknown) => {
      if (store.has(key)) return store.get(key);
      return fallback;
    },
    setPref: async (key: string, val: unknown) => {
      store.set(key, val);
    },
  };
});

describe('translatePresets service', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    await setTranslatePresets(DEFAULT_TRANSLATE_PRESETS);
    await setActivePresetId(DEFAULT_SECONDARY_PRESET.id);
  });

  describe('ID validation and sanitization', () => {
    it('validates preset ids according to [a-z0-9-]', () => {
      expect(isValidPresetId('default')).toBe(true);
      expect(isValidPresetId('openai-4o')).toBe(true);
      expect(isValidPresetId('model-1')).toBe(true);

      expect(isValidPresetId('')).toBe(false);
      expect(isValidPresetId('UPPERCASE')).toBe(false);
      expect(isValidPresetId('with space')).toBe(false);
      expect(isValidPresetId('with_underscore')).toBe(false);
      expect(isValidPresetId('bad/slash')).toBe(false);
    });

    it('sanitizes arbitrary names into valid preset ids', () => {
      expect(sanitizePresetId('OpenAI 4o Mini')).toBe('openai-4o-mini');
      expect(sanitizePresetId('DeepSeek_V3')).toBe('deepseek-v3');
      expect(sanitizePresetId('---Test---')).toBe('test');
    });
  });

  describe('CRUD operations', () => {
    it('returns default presets initially', () => {
      const presets = getTranslatePresets();
      expect(presets).toHaveLength(2);
      expect(presets[0].id).toBe(DEFAULT_PRIMARY_PRESET.id);
      expect(presets[0].is_primary).toBe(true);
      expect(presets[1].id).toBe(DEFAULT_SECONDARY_PRESET.id);
    });

    it('creates, updates, and deletes a preset', async () => {
      const created = await createPreset({
        name: 'Groq Llama',
        base_url: 'https://api.groq.com/openai/v1',
        model: 'llama-3.3-70b-versatile',
        is_primary: false,
      });

      expect(created.id).toBe('groq-llama');
      expect(getTranslatePresets()).toHaveLength(3);

      const updated = await updatePreset('groq-llama', {
        name: 'Groq Llama 3.3',
      });
      expect(updated.name).toBe('Groq Llama 3.3');

      await deletePreset('groq-llama');
      expect(getTranslatePresets()).toHaveLength(2);
      expect(getTranslatePresets().some((p) => p.id === 'groq-llama')).toBe(false);
    });

    it('tracks and switches the active preset id', async () => {
      expect(getActivePresetId()).toBe(DEFAULT_SECONDARY_PRESET.id);

      await createPreset({
        id: 'secondary-two',
        name: 'Secondary Two',
        base_url: 'https://example.com/v1',
        model: 'model-2',
      });

      await setActivePresetId('secondary-two');
      expect(getActivePresetId()).toBe('secondary-two');
    });

    it('returns the primary preset and secondary presets', () => {
      const primary = getPrimaryPreset();
      expect(primary.is_primary).toBe(true);

      const secondaries = getSecondaryPresets();
      expect(secondaries.length).toBeGreaterThanOrEqual(1);
      expect(secondaries.every((p) => !p.is_primary)).toBe(true);
    });
  });

  describe('Key storage (credential isolation)', () => {
    it('stores and retrieves keys without saving them to preferences', async () => {
      await setTranslatePresetKey('preset-sec', 'sk-test-secret-key');
      expect(await hasTranslatePresetKey('preset-sec')).toBe(true);
      expect(await getTranslatePresetKey('preset-sec')).toBe('sk-test-secret-key');

      // Check presets in preferences - NO keys leaked!
      const currentPresets = getTranslatePresets();
      for (const p of currentPresets) {
        expect((p as unknown as Record<string, unknown>).key).toBeUndefined();
        expect((p as unknown as Record<string, unknown>).api_key).toBeUndefined();
      }

      await setTranslatePresetKey('preset-sec', '');
      expect(await hasTranslatePresetKey('preset-sec')).toBe(false);
      expect(await getTranslatePresetKey('preset-sec')).toBeNull();
    });

    it('rejects storing keys for invalid preset ids', async () => {
      await expect(setTranslatePresetKey('INVALID_ID', 'key')).rejects.toThrow();
      expect(await hasTranslatePresetKey('INVALID_ID')).toBe(false);
      expect(await getTranslatePresetKey('INVALID_ID')).toBeNull();
    });
  });

  describe('translateWithPreset dispatch', () => {
    it('delegates to translateText for primary presets', async () => {
      const spy = vi.spyOn(translateService, 'translateText').mockResolvedValue({
        translated_text: 'Основной перевод',
      });

      const res = await translateWithPreset(DEFAULT_PRIMARY_PRESET, 'Hello', {
        source: 'en',
        target: 'ru',
      });

      expect(spy).toHaveBeenCalledWith('Hello', { source: 'en', target: 'ru' });
      expect(res.translated_text).toBe('Основной перевод');
    });

    it('rejects empty text and target=auto before sending requests', async () => {
      await expect(
        translateWithPreset(DEFAULT_SECONDARY_PRESET, '   ', { source: 'en', target: 'ru' }),
      ).rejects.toThrow(/empty/i);

      await expect(
        translateWithPreset(DEFAULT_SECONDARY_PRESET, 'Hello', { source: 'en', target: 'auto' }),
      ).rejects.toThrow(/auto/i);
    });
  });
});
