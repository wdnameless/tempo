// src/services/interview/translatePref.ts
// Language detection and auto-translate preference for interview utterances.

import { useEffect, useState } from 'react';

export const AUTO_TRANSLATE_STORAGE_KEY = 'tempo_interview_auto_translate';
const AUTO_TRANSLATE_EVENT = 'tempo:interview-auto-translate';

/**
 * Detects whether a speech segment is primarily Cyrillic (ru) or Latin (en).
 * Returns null if there are too few alphabetic characters to decide.
 */
export function detectUtteranceLang(text: string): 'ru' | 'en' | null {
  let cyrillic = 0;
  let latin = 0;
  for (const ch of text) {
    if (/[А-Яа-яЁё]/.test(ch)) cyrillic++;
    else if (/[A-Za-z]/.test(ch)) latin++;
  }
  if (cyrillic === 0 && latin === 0) return null;
  return cyrillic >= latin ? 'ru' : 'en';
}

/**
 * Auto-translation is OFF by default to avoid unnecessary LLM calls and empty
 * split cards when the interviewer speaks the user's own language.
 */
export function isAutoTranslateEnabled(): boolean {
  if (typeof localStorage === 'undefined') return false;
  return localStorage.getItem(AUTO_TRANSLATE_STORAGE_KEY) === 'true';
}

export function setAutoTranslateEnabled(enabled: boolean): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(AUTO_TRANSLATE_STORAGE_KEY, String(enabled));
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTO_TRANSLATE_EVENT, { detail: enabled }));
  }
}

export function useAutoTranslate(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(isAutoTranslateEnabled);

  useEffect(() => {
    const sync = () => setEnabled(isAutoTranslateEnabled());
    window.addEventListener(AUTO_TRANSLATE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(AUTO_TRANSLATE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return [enabled, setAutoTranslateEnabled];
}
