import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { getPref, setPref } from './settings';
import { getTranslateSourcePref, getTranslateTargetPref } from './translate';

export const PREF_SELECTION_CONFIG = 'tempo_selection_config';
export const PREF_GLOBAL_HOTKEYS_ENABLED = 'tempo_global_hotkeys_enabled';

export const ACTION_TRANSLATE = 'translate';
export const ACTION_UPPERCASE = 'uppercase';
export const ACTION_LOWERCASE = 'lowercase';
export const PROMPT_ACTION_PREFIX = 'prompt:';

export const MAX_SELECTION_PROMPTS = 20;
export const MAX_PROMPT_CHARS = 2000;
export const MAX_LABEL_CHARS = 80;

export interface SelectionPrompt {
  id: string;
  label: string;
  prompt: string;
  hotkey: string;
}

export interface SelectionConfig {
  enabled: boolean;
  prompts: SelectionPrompt[];
  translateHotkey: string;
  translateSource: string;
  translateTarget: string;
  upperHotkey: string;
  lowerHotkey: string;
}

export const DEFAULT_SELECTION_CONFIG: SelectionConfig = {
  enabled: false,
  prompts: [],
  translateHotkey: '',
  translateSource: 'auto',
  translateTarget: 'ru',
  upperHotkey: '',
  lowerHotkey: '',
};

const MODIFIER_TOKENS: Record<string, true> = {
  ctrl: true,
  control: true,
  alt: true,
  option: true,
  shift: true,
  super: true,
  cmd: true,
  command: true,
  win: true,
  windows: true,
  meta: true,
};

export function acceleratorHasModifier(accelerator: string): boolean {
  return accelerator.split('+').some((token) => MODIFIER_TOKENS[token.trim().toLowerCase()] === true);
}

export function normalizeAccelerator(accelerator: string): string {
  return accelerator
    .split('+')
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean)
    .map((token) => (token === 'control' ? 'ctrl' : token))
    .join('+');
}

export function normalizeSelectionConfig(config: SelectionConfig): SelectionConfig {
  return {
    enabled: Boolean(config.enabled),
    prompts: (config.prompts ?? []).map((prompt) => ({
      id: (prompt.id ?? '').trim(),
      label: (prompt.label ?? '').trim(),
      prompt: (prompt.prompt ?? '').trim(),
      hotkey: (prompt.hotkey ?? '').trim(),
    })),
    translateHotkey: (config.translateHotkey ?? '').trim(),
    translateSource: (config.translateSource ?? '').trim() || 'auto',
    translateTarget: (config.translateTarget ?? '').trim() || 'ru',
    upperHotkey: (config.upperHotkey ?? '').trim(),
    lowerHotkey: (config.lowerHotkey ?? '').trim(),
  };
}

export function selectionBindings(config: SelectionConfig): Array<{ actionId: string; hotkey: string }> {
  const normalized = normalizeSelectionConfig(config);
  const bindings: Array<{ actionId: string; hotkey: string }> = [];
  for (const prompt of normalized.prompts) {
    if (prompt.hotkey) {
      bindings.push({ actionId: `${PROMPT_ACTION_PREFIX}${prompt.id}`, hotkey: prompt.hotkey });
    }
  }
  if (normalized.translateHotkey) {
    bindings.push({ actionId: ACTION_TRANSLATE, hotkey: normalized.translateHotkey });
  }
  if (normalized.upperHotkey) {
    bindings.push({ actionId: ACTION_UPPERCASE, hotkey: normalized.upperHotkey });
  }
  if (normalized.lowerHotkey) {
    bindings.push({ actionId: ACTION_LOWERCASE, hotkey: normalized.lowerHotkey });
  }
  return bindings;
}

export function validateSelectionConfig(config: SelectionConfig): string | null {
  const normalized = normalizeSelectionConfig(config);
  if (normalized.prompts.length > MAX_SELECTION_PROMPTS) {
    return `Too many prompts (max ${MAX_SELECTION_PROMPTS})`;
  }
  if (normalized.translateTarget.toLowerCase() === 'auto') {
    return 'Translate target language cannot be auto';
  }
  const ids = new Set<string>();
  for (const prompt of normalized.prompts) {
    if (!prompt.id) return 'Prompt id must not be empty';
    if (prompt.id.includes(':')) return `Prompt id "${prompt.id}" must not contain ":"`;
    if (ids.has(prompt.id)) return `Duplicate prompt id "${prompt.id}"`;
    ids.add(prompt.id);
    if (!prompt.prompt) return `Prompt "${prompt.id}" text must not be empty`;
    if (prompt.prompt.length > MAX_PROMPT_CHARS) {
      return `Prompt "${prompt.id}" exceeds ${MAX_PROMPT_CHARS} characters`;
    }
    if (prompt.label.length > MAX_LABEL_CHARS) {
      return `Prompt "${prompt.id}" label exceeds ${MAX_LABEL_CHARS} characters`;
    }
  }
  const seen = new Map<string, string>();
  for (const binding of selectionBindings(normalized)) {
    if (!acceleratorHasModifier(binding.hotkey)) {
      return `Hotkey "${binding.hotkey}" for ${binding.actionId} needs a modifier (Ctrl/Alt/Shift/Super)`;
    }
    const key = normalizeAccelerator(binding.hotkey);
    const owner = seen.get(key);
    if (owner) {
      return `Hotkey "${binding.hotkey}" is assigned to both ${owner} and ${binding.actionId}`;
    }
    seen.set(key, binding.actionId);
  }
  return null;
}

export function loadSelectionConfig(): SelectionConfig {
  const stored = getPref<Partial<SelectionConfig> | null>(PREF_SELECTION_CONFIG, null);
  if (!stored || typeof stored !== 'object') {
    return {
      ...DEFAULT_SELECTION_CONFIG,
      translateSource: getTranslateSourcePref() || DEFAULT_SELECTION_CONFIG.translateSource,
      translateTarget: getTranslateTargetPref() || DEFAULT_SELECTION_CONFIG.translateTarget,
    };
  }
  return normalizeSelectionConfig({ ...DEFAULT_SELECTION_CONFIG, ...stored });
}

export async function saveSelectionConfig(config: SelectionConfig): Promise<SelectionConfig> {
  const normalized = normalizeSelectionConfig(config);
  await setPref(PREF_SELECTION_CONFIG, normalized);
  return normalized;
}

export function isGlobalHotkeysEnabled(): boolean {
  const raw = getPref<unknown>(PREF_GLOBAL_HOTKEYS_ENABLED, true);
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    return !['false', '0', 'off', 'no'].includes(raw.trim().toLowerCase());
  }
  return true;
}

export function shouldRegisterSelectionHotkeys(
  config: SelectionConfig,
  globalHotkeysEnabled: boolean = isGlobalHotkeysEnabled()
): boolean {
  return Boolean(config.enabled) && globalHotkeysEnabled && selectionBindings(config).length > 0;
}

export async function syncSelectionConfig(config: SelectionConfig): Promise<SelectionConfig> {
  const normalized = normalizeSelectionConfig(config);
  if (!isTauri()) return normalized;
  return invoke<SelectionConfig>('selection_set_config', { config: normalized });
}
