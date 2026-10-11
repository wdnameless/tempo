import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { getPref, setPref } from './settings';
import { translateText, type TranslatePair, type TranslateResponse } from './translate';

export interface EndpointPreset {
  id: string;
  name: string;
  base_url: string;
  model: string;
  is_primary?: boolean;
}

export const PREF_TRANSLATE_PRESETS = 'tempo_translate_presets';
export const PREF_TRANSLATE_ACTIVE_PRESET = 'tempo_translate_active_preset';

export const DEFAULT_PRIMARY_PRESET: EndpointPreset = {
  id: 'primary-default',
  name: 'Default (Main)',
  base_url: '',
  model: '',
  is_primary: true,
};

export const DEFAULT_SECONDARY_PRESET: EndpointPreset = {
  id: 'secondary-alt',
  name: 'Secondary (Alt)',
  base_url: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  is_primary: false,
};

export const DEFAULT_TRANSLATE_PRESETS: EndpointPreset[] = [
  DEFAULT_PRIMARY_PRESET,
  DEFAULT_SECONDARY_PRESET,
];

// In-memory key store fallback when outside Tauri (e.g. web/vitest)
const memoryKeyStore = new Map<string, string>();

/**
 * Validates that an endpoint preset id contains only [a-z0-9-]
 * to prevent credential account name injection.
 */
export function isValidPresetId(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && /^[a-z0-9-]+$/.test(id);
}

/**
 * Sanitizes an arbitrary string into a valid preset id [a-z0-9-].
 */
export function sanitizePresetId(input: string): string {
  const sanitized = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return sanitized || `preset-${Date.now()}`;
}

/**
 * Stores an API key for a preset in the OS credential store.
 * Clears it if key is empty. Never writes the key to preferences.
 */
export async function setTranslatePresetKey(id: string, key: string): Promise<void> {
  if (!isValidPresetId(id)) {
    throw new Error(`Invalid preset id: '${id}'. Only [a-z0-9-] allowed.`);
  }

  if (isTauri()) {
    await invoke('translate_key_set', { id, key });
  } else {
    if (!key.trim()) {
      memoryKeyStore.delete(id);
    } else {
      memoryKeyStore.set(id, key);
    }
  }
}

/**
 * Checks whether an API key exists in the OS credential store for this preset.
 */
export async function hasTranslatePresetKey(id: string): Promise<boolean> {
  if (!isValidPresetId(id)) return false;

  if (isTauri()) {
    try {
      return await invoke<boolean>('translate_key_has', { id });
    } catch {
      return false;
    }
  }
  return memoryKeyStore.has(id);
}

/**
 * Reads the API key for a preset from the OS credential store.
 */
export async function getTranslatePresetKey(id: string): Promise<string | null> {
  if (!isValidPresetId(id)) return null;

  if (isTauri()) {
    try {
      const key = await invoke<string | null>('translate_key_get', { id });
      return key || null;
    } catch {
      return null;
    }
  }
  return memoryKeyStore.get(id) ?? null;
}

/**
 * Returns all configured presets from preferences.
 */
export function getTranslatePresets(): EndpointPreset[] {
  const presets = getPref<EndpointPreset[]>(PREF_TRANSLATE_PRESETS, DEFAULT_TRANSLATE_PRESETS);
  if (!Array.isArray(presets) || presets.length === 0) {
    return DEFAULT_TRANSLATE_PRESETS;
  }
  return presets;
}

/**
 * Saves presets array to preferences. Strip sensitive keys if accidentally attached.
 */
export async function setTranslatePresets(presets: EndpointPreset[]): Promise<void> {
  const sanitized = presets.map((p) => ({
    id: p.id,
    name: p.name,
    base_url: p.base_url,
    model: p.model,
    is_primary: Boolean(p.is_primary),
  }));
  await setPref(PREF_TRANSLATE_PRESETS, sanitized);
}

/**
 * Returns the currently active comparison preset id.
 */
export function getActivePresetId(): string {
  return getPref<string>(PREF_TRANSLATE_ACTIVE_PRESET, DEFAULT_SECONDARY_PRESET.id);
}

/**
 * Sets the active comparison preset id.
 */
export async function setActivePresetId(id: string): Promise<void> {
  await setPref(PREF_TRANSLATE_ACTIVE_PRESET, id);
}

/**
 * Returns the primary preset (engine).
 */
export function getPrimaryPreset(): EndpointPreset {
  const presets = getTranslatePresets();
  const primary = presets.find((p) => p.is_primary);
  return primary ?? DEFAULT_PRIMARY_PRESET;
}

/**
 * Returns secondary presets (non-primary), up to 3.
 */
export function getSecondaryPresets(limit = 3): EndpointPreset[] {
  const presets = getTranslatePresets();
  return presets.filter((p) => !p.is_primary).slice(0, limit);
}

/**
 * Creates a new preset, stores in preferences, and optionally sets its key in credentials.
 */
export async function createPreset(
  preset: Omit<EndpointPreset, 'id'> & { id?: string },
  apiKey?: string,
): Promise<EndpointPreset> {
  const id = sanitizePresetId(preset.id || preset.name || 'custom');
  if (!isValidPresetId(id)) {
    throw new Error(`Invalid preset id generated: '${id}'`);
  }

  const existing = getTranslatePresets();
  if (existing.some((p) => p.id === id)) {
    throw new Error(`Preset with id '${id}' already exists.`);
  }

  const newPreset: EndpointPreset = {
    id,
    name: preset.name.trim() || id,
    base_url: preset.base_url.trim(),
    model: preset.model.trim(),
    is_primary: Boolean(preset.is_primary),
  };

  const nextPresets = [...existing, newPreset];
  await setTranslatePresets(nextPresets);

  if (apiKey !== undefined) {
    await setTranslatePresetKey(id, apiKey);
  }

  return newPreset;
}

/**
 * Updates an existing preset and optionally updates its key in OS credentials.
 */
export async function updatePreset(
  id: string,
  patch: Partial<Omit<EndpointPreset, 'id'>>,
  apiKey?: string,
): Promise<EndpointPreset> {
  const existing = getTranslatePresets();
  const index = existing.findIndex((p) => p.id === id);
  if (index === -1) {
    throw new Error(`Preset with id '${id}' not found.`);
  }

  const current = existing[index];
  const updated: EndpointPreset = {
    ...current,
    ...patch,
    id: current.id,
  };

  const nextPresets = [...existing];
  nextPresets[index] = updated;
  await setTranslatePresets(nextPresets);

  if (apiKey !== undefined) {
    await setTranslatePresetKey(id, apiKey);
  }

  return updated;
}

/**
 * Deletes a preset by id and removes its key from OS credentials.
 */
export async function deletePreset(id: string): Promise<void> {
  const existing = getTranslatePresets();
  const nextPresets = existing.filter((p) => p.id !== id);
  await setTranslatePresets(nextPresets);

  try {
    await setTranslatePresetKey(id, '');
  } catch {
    // Ignore clear failure on delete
  }

  // If deleted preset was active, switch active preset to next available secondary
  if (getActivePresetId() === id) {
    const nextActive = nextPresets.find((p) => !p.is_primary);
    if (nextActive) {
      await setActivePresetId(nextActive.id);
    }
  }
}

/**
 * Translates text with a specific preset endpoint.
 * - If preset is primary: uses standard translateText() (Tauri translate_text).
 * - If secondary: uses plain-text completion via ai_complete with the preset's endpoint & key,
 *   or direct fetch outside Tauri.
 */
export async function translateWithPreset(
  preset: EndpointPreset,
  text: string,
  pair: TranslatePair,
): Promise<TranslateResponse> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('empty: text cannot be empty');
  }
  if (!pair.target || pair.target.toLowerCase() === 'auto') {
    throw new Error('model: target language cannot be auto');
  }

  // Primary preset routes through default backend translateText
  if (preset.is_primary || !preset.base_url) {
    return translateText(trimmed, pair);
  }

  const sourceDesc = !pair.source || pair.source.toLowerCase() === 'auto' ? 'its original language' : pair.source;
  const systemPrompt = `You are a professional translator. Translate the text from ${sourceDesc} to ${pair.target}. Output ONLY the translated text without explanations, greetings, quotes, or notes.`;

  const apiKey = await getTranslatePresetKey(preset.id);

  if (isTauri()) {
    const outcome = await invoke<{ content: string; error: string | null }>('ai_complete', {
      baseUrl: preset.base_url,
      model: preset.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: trimmed },
      ],
      apiKey: apiKey || '',
      plain: true,
    });

    if (outcome.error) {
      throw new Error(outcome.error);
    }

    const translatedText = outcome.content.trim();
    if (!translatedText) {
      throw new Error('model: model returned empty translation');
    }

    return {
      translated_text: translatedText,
    };
  }

  // Fallback for tests or non-Tauri environment: direct fetch
  const url = `${preset.base_url.replace(/\/+$/, '')}/chat/completions`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: preset.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: trimmed },
      ],
      temperature: 0.3,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403) {
      throw new Error('auth: invalid api key');
    }
    throw new Error(`model: status ${res.status}: ${errText}`);
  }

  const json = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = json.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('model: empty response from model');
  }

  return {
    translated_text: content,
  };
}
