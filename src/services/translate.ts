import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { getPref, setPref } from './settings';

export interface TranslatePair {
  source: string; // 'auto' only allowed for source
  target: string; // target cannot be 'auto'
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
export const PREF_TRANSLATE_HOTKEYS = 'tempo_translate_hotkeys';

export const DEFAULT_TRANSLATE_SOURCE = 'auto';
export const DEFAULT_TRANSLATE_TARGET = 'ru';
export const DEFAULT_TRANSLATE_HOTKEYS = {
  translate: 'Ctrl+Q',
  replace: 'Ctrl+Shift+T',
};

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
export async function translateText(text: string, pair: TranslatePair): Promise<TranslateResponse> {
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

  return await invoke<TranslateResponse>('translate_text', {
    text: trimmed,
    source,
    target,
  });
}

/**
 * Captures selected text from the active OS window.
 */
export async function captureSelection(): Promise<string> {
  if (!isTauri()) {
    throw new Error('offline: tauri environment not available');
  }

  const res = await invoke<{ text?: string } | string>('capture_selection');
  if (typeof res === 'string') {
    return res;
  }
  if (res && typeof res.text === 'string') {
    return res.text;
  }
  return '';
}

/**
 * Injects translated text into the active OS window or falls back to clipboard.
 */
export async function injectTranslation(text: string): Promise<'inserted' | 'copied'> {
  if (!isTauri()) {
    throw new Error('offline: tauri environment not available');
  }

  const res = await invoke<{ outcome?: 'inserted' | 'copied' } | 'inserted' | 'copied'>('inject_translation', {
    text,
  });
  if (typeof res === 'string') {
    return res === 'inserted' ? 'inserted' : 'copied';
  }
  if (res && res.outcome) {
    return res.outcome === 'inserted' ? 'inserted' : 'copied';
  }
  return 'copied';
}
export interface OcrTranslateResponse {
  text: string;
  translated_text?: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Normalizes two arbitrary points into a top-left origin Rect with positive width and height.
 */
export function normalizeRect(
  start: { x: number; y: number },
  end: { x: number; y: number }
): Rect {
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const w = Math.abs(end.x - start.x);
  const h = Math.abs(end.y - start.y);
  return { x, y, w, h };
}

/**
 * Captures and OCR-translates a screen region.
 */
export async function ocrTranslateRegion(region: Rect): Promise<OcrTranslateResponse> {
  if (!isTauri()) {
    throw new Error('offline: tauri environment not available');
  }
  if (region.w <= 0 || region.h <= 0) {
    throw new Error('ocr_empty: region dimensions must be positive');
  }

  return await invoke<OcrTranslateResponse>('ocr_translate_region', {
    x: region.x,
    y: region.y,
    w: region.w,
    h: region.h,
  });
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

export function getTranslateHotkeysPref(): { translate: string; replace: string } {
  return getPref(PREF_TRANSLATE_HOTKEYS, DEFAULT_TRANSLATE_HOTKEYS);
}

export async function setTranslateHotkeysPref(hotkeys: { translate: string; replace: string }): Promise<void> {
  await setPref(PREF_TRANSLATE_HOTKEYS, hotkeys);
}
