import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractTranslateErrorCode,
  getTranslateSourcePref,
  getTranslateTargetPref,
  setTranslateSourcePref,
  setTranslateTargetPref,
  TRANSLATE_ERRORS,
  translateText,
} from '../translate';
import { resetSettingsCacheForTesting } from '../settings';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let mockTauri = true;
vi.mock('../platform', () => ({
  isTauri: () => mockTauri,
}));

describe('translate service', () => {
  beforeEach(() => {
    mockTauri = true;
    invokeMock.mockReset();
    resetSettingsCacheForTesting();
  });

  describe('translateText validation and execution', () => {
    it('rejects empty text without invoking backend', async () => {
      await expect(translateText('', { source: 'auto', target: 'ru' })).rejects.toThrow(
        'empty: text is empty',
      );
      await expect(translateText('   \n  ', { source: 'auto', target: 'ru' })).rejects.toThrow(
        'empty: text is empty',
      );
      expect(invokeMock).not.toHaveBeenCalled();
    });

    it('rejects target language equal to auto before backend call', async () => {
      await expect(translateText('Hello world', { source: 'en', target: 'auto' })).rejects.toThrow(
        'model: target language cannot be auto',
      );
      await expect(translateText('Hello world', { source: 'auto', target: '' })).rejects.toThrow(
        'model: target language cannot be auto',
      );
      expect(invokeMock).not.toHaveBeenCalled();
    });

    it('rejects when outside Tauri environment', async () => {
      mockTauri = false;
      await expect(translateText('Hello', { source: 'en', target: 'ru' })).rejects.toThrow(
        'offline: tauri environment not available',
      );
      expect(invokeMock).not.toHaveBeenCalled();
    });

    it('invokes translate_text when input is valid', async () => {
      invokeMock.mockResolvedValueOnce({
        translated_text: 'Привет, мир',
        detected_language: 'en',
      });

      const result = await translateText('Hello world', { source: 'auto', target: 'ru' });
      expect(invokeMock).toHaveBeenCalledWith('translate_text', {
        text: 'Hello world',
        source: 'auto',
        target: 'ru',
      });
      expect(result.translated_text).toBe('Привет, мир');
      expect(result.detected_language).toBe('en');
    });
  });
  describe('error mapping and extraction', () => {
    it('extracts error codes and maps to i18n keys', () => {
      const cases: Array<[unknown, string, string]> = [
        ['empty: text is empty', 'empty', 'tempo_translate_err_empty'],
        ['offline: connection timed out', 'offline', 'tempo_translate_err_offline'],
        ['auth: invalid api key', 'auth', 'tempo_translate_err_auth'],
        ['timeout: 60s exceeded', 'timeout', 'tempo_translate_err_timeout'],
        ['model: model not found', 'model', 'tempo_translate_err_model'],
        ['no_selection: clipboard unchanged', 'no_selection', 'tempo_translate_err_no_selection'],
        ['elevated: cannot inject', 'elevated', 'tempo_translate_err_elevated'],
        ['ocr_empty: no text', 'ocr_empty', 'tempo_translate_err_ocr_empty'],
        ['cancelled: aborted', 'cancelled', 'tempo_translate_err_cancelled'],
      ];

      for (const [err, expectedCode, expectedI18nKey] of cases) {
        const code = extractTranslateErrorCode(err);
        expect(code).toBe(expectedCode);
        expect(TRANSLATE_ERRORS[code]).toBe(expectedI18nKey);
      }
    });

    it('handles Error instances and fallback gracefully', () => {
      expect(extractTranslateErrorCode(new Error('timeout: request took too long'))).toBe('timeout');
      expect(extractTranslateErrorCode(new Error('unknown error format'))).toBe('unknown error format');
      expect(extractTranslateErrorCode(null)).toBe('offline');
    });
  });

  describe('preferences', () => {
    it('reads and writes source and target language prefs', async () => {
      expect(getTranslateSourcePref()).toBe('auto');
      expect(getTranslateTargetPref()).toBe('ru');

      await setTranslateSourcePref('en');
      expect(getTranslateSourcePref()).toBe('en');

      await setTranslateTargetPref('de');
      expect(getTranslateTargetPref()).toBe('de');
    });

    it('passes explicit QTranslate provider to backend invoke', async () => {
      invokeMock.mockResolvedValueOnce({
        translated_text: 'Привет',
        detected_language: 'en',
      });

      await translateText('Hello', { source: 'en', target: 'ru', provider: 'bing' });
      expect(invokeMock).toHaveBeenCalledWith('translate_text', {
        text: 'Hello',
        source: 'en',
        target: 'ru',
        provider: 'bing',
      });
    });
  });
});
