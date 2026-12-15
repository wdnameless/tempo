import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { getPref, setPref } from './settings';

export interface TranslatePair {
  source: string; // 'auto' only allowed for source
  target: string; // target cannot be 'auto'
  provider?: TranslateProviderId;
}

export interface TranslateResponse {
  translated_text: string;
  detected_language?: string;
}

export const TRANSLATE_ERRORS: Record<string, string> = {
  empty: 'tempo_translate_err_empty',
  offline: 'tempo_translate_err_offline',
  auth: 'tempo_translate_err_auth',
  timeout: 'tempo_translate_err_timeout',
  model: 'tempo_translate_err_model',
  no_selection: 'tempo_translate_err_no_selection',
  elevated: 'tempo_translate_err_elevated',
  ocr_empty: 'tempo_translate_err_ocr_empty',
  cancelled: 'tempo_translate_err_cancelled',
};

export const PREF_TRANSLATE_SOURCE = 'tempo_translate_source';
export const PREF_TRANSLATE_TARGET = 'tempo_translate_target';
export const PREF_TRANSLATE_PROVIDER = 'tempo_translate_provider';
export const PREF_TRANSLATE_LIBRE_URL = 'tempo_translate_libre_url';

export const DEFAULT_TRANSLATE_SOURCE = 'auto';
export const DEFAULT_TRANSLATE_TARGET = 'ru';
export const DEFAULT_TRANSLATE_PROVIDER: TranslateProviderId = 'google';

export type TranslateProviderId =
  | 'auto'
  | 'google'
  | 'bing'
  | 'deepl'
  | 'yandex'
  | 'mymemory'
  | 'libre'
  | 'ai';

export interface TranslateProviderMeta {
  id: TranslateProviderId;
  label: string;
  shortLabel: string;
  badge: 'free' | 'key' | 'smart' | 'byok';
  keyId?: string;
  supportsUrl?: boolean;
  keyPlaceholder?: string;
  description: string;
}

export const TRANSLATE_PROVIDERS: readonly TranslateProviderMeta[] = [
  {
    id: 'google',
    label: 'Google Translate',
    shortLabel: 'Google',
    badge: 'free',
    description: 'Fast keyless web translation with auto language detection',
  },
  {
    id: 'bing',
    label: 'Microsoft Bing',
    shortLabel: 'Bing',
    badge: 'free',
    description: 'Microsoft Edge / Bing Neural Translator (free, keyless)',
  },
  {
    id: 'deepl',
    label: 'DeepL',
    shortLabel: 'DeepL',
    badge: 'key',
    keyId: 'provider-deepl',
    keyPlaceholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx:fx',
    description: 'DeepL API Free (:fx) or Pro — top European quality',
  },
  {
    id: 'yandex',
    label: 'Yandex Translate',
    shortLabel: 'Yandex',
    badge: 'free',
    keyId: 'provider-yandex',
    keyPlaceholder: 'AQVN… (optional Yandex Cloud API key)',
    description: 'Strong RU/EN/CIS quality — keyless or Yandex Cloud API key',
  },
  {
    id: 'mymemory',
    label: 'MyMemory',
    shortLabel: 'MyMemory',
    badge: 'free',
    description: 'Community translation memory (free, keyless)',
  },
  {
    id: 'libre',
    label: 'LibreTranslate',
    shortLabel: 'Libre',
    badge: 'byok',
    keyId: 'provider-libre',
    supportsUrl: true,
    keyPlaceholder: 'Optional API key',
    description: 'Open-source / self-hosted LibreTranslate server',
  },
  {
    id: 'ai',
    label: 'AI Model',
    shortLabel: 'AI',
    badge: 'byok',
    description: 'Context-aware translation via your configured AI LLM',
  },
  {
    id: 'auto',
    label: 'Auto (Smart)',
    shortLabel: 'Auto',
    badge: 'smart',
    description: 'Uses AI when configured, otherwise Google -> MyMemory',
  },
];

export interface LanguageOption {
  code: string;
  name: string;
}

export const COMMON_TRANSLATE_LANGUAGES: LanguageOption[] = [
  { code: 'ru', name: 'Русский' },
  { code: 'en', name: 'English' },
  { code: 'de', name: 'Deutsch' },
  { code: 'fr', name: 'Français' },
  { code: 'es', name: 'Español' },
  { code: 'it', name: 'Italiano' },
  { code: 'zh', name: '中文' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'pt', name: 'Português' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'uk', name: 'Українська' },
  { code: 'pl', name: 'Polski' },
  { code: 'ar', name: 'العربية' },
];

/**
 * Extracts error code (e.g. 'empty', 'offline', 'auth') from an error message or object.
 */
export function extractTranslateErrorCode(err: unknown): string {
  if (!err) return 'offline';
  let raw: string;
  if (typeof err === 'string') {
    raw = err;
  } else if (err instanceof Error) {
    raw = err.message;
  } else if (typeof err === 'object' && err !== null && 'message' in err) {
    const candidate = err.message;
    raw = typeof candidate === 'string' ? candidate : String(candidate);
  } else {
    raw = String(err);
  }
  const colonIdx = raw.indexOf(':');
  const code = (colonIdx !== -1 ? raw.slice(0, colonIdx) : raw).trim().toLowerCase();
  return code in TRANSLATE_ERRORS ? code : code || 'offline';
}

/**
 * Translates text with the given source and target language pair.
 * Rejects empty text before invoking, and rejects target='auto'.
 * When outside Tauri, throws an honest offline/unavailable error.
 */
export async function translateText(
  text: string,
  pair: TranslatePair,
  provider?: TranslateProviderId,
): Promise<TranslateResponse> {
  const trimmed = text ? text.trim() : '';
  if (!trimmed) {
    throw new Error('empty: text is empty');
  }

  if (!pair || !pair.target || pair.target.trim().toLowerCase() === 'auto') {
    throw new Error('model: target language cannot be auto');
  }

  if (!isTauri()) {
    throw new Error('offline: tauri environment not available');
  }

  const source = pair.source?.trim() || 'auto';
  const target = pair.target.trim();
  const effectiveProvider = provider ?? pair.provider;
  const payload: Record<string, string> = {
    text: trimmed,
    source,
    target,
  };
  if (effectiveProvider) {
    payload.provider = effectiveProvider;
  }

  return await invoke<TranslateResponse>('translate_text', payload);
}

export function getTranslateSourcePref(): string {
  return getPref<string>(PREF_TRANSLATE_SOURCE, DEFAULT_TRANSLATE_SOURCE);
}

export async function setTranslateSourcePref(source: string): Promise<void> {
  await setPref(PREF_TRANSLATE_SOURCE, source);
}

export function getTranslateTargetPref(): string {
  return getPref<string>(PREF_TRANSLATE_TARGET, DEFAULT_TRANSLATE_TARGET);
}

export async function setTranslateTargetPref(target: string): Promise<void> {
  await setPref(PREF_TRANSLATE_TARGET, target);
}

export function getTranslateProviderPref(): TranslateProviderId {
  const raw = getPref<string>(PREF_TRANSLATE_PROVIDER, DEFAULT_TRANSLATE_PROVIDER);
  const match = TRANSLATE_PROVIDERS.find((p) => p.id === raw);
  return match ? match.id : DEFAULT_TRANSLATE_PROVIDER;
}

export async function setTranslateProviderPref(provider: TranslateProviderId): Promise<void> {
  await setPref(PREF_TRANSLATE_PROVIDER, provider);
}

export function getLibreTranslateUrlPref(): string {
  return getPref<string>(PREF_TRANSLATE_LIBRE_URL, 'https://libretranslate.com');
}

export async function setLibreTranslateUrlPref(url: string): Promise<void> {
  await setPref(PREF_TRANSLATE_LIBRE_URL, url.trim() || 'https://libretranslate.com');
}
