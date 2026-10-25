import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { I18nService, TRANSLATIONS } from '../i18n';

/**
 * Interface language coverage.
 *
 * The dictation/TTS suites that used to live here were removed with the TTS
 * feature; the translation table guarantees stay, because a missing key renders
 * as `undefined` in the chrome rather than failing a test.
 */

describe('interface language', () => {
  beforeEach(() => {
    I18nService.setLang('ru');
  });

  afterEach(() => {
    I18nService.setLang('ru');
  });

  it('covers every navigation label the user clicks', () => {
    // A missing key renders as `undefined` in the tab bar, so both languages
    // must always agree on their shape.
    expect(Object.keys(TRANSLATIONS.en).sort()).toEqual(Object.keys(TRANSLATIONS.ru).sort());
  });

  it('has no empty translation', () => {
    for (const lang of ['ru', 'en'] as const) {
      for (const [key, value] of Object.entries(TRANSLATIONS[lang])) {
        expect(value.trim(), `${lang}.${key} is empty`).not.toBe('');
      }
    }
  });

  it('notifies subscribers so the chrome repaints', () => {
    const seen: string[] = [];
    const unsubscribe = I18nService.subscribe(() => seen.push(I18nService.getLang()));

    I18nService.setLang('en');

    expect(seen).toEqual(['en']);
    unsubscribe();
  });

  it('stops notifying once unsubscribed', () => {
    const listener = vi.fn();
    I18nService.subscribe(listener)();

    I18nService.setLang('en');

    expect(listener).not.toHaveBeenCalled();
  });
});
