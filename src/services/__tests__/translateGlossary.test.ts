import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GLOSSARY_CONFIG,
  defineTerm,
  getGlossaryConfig,
  lookupGlossary,
  setGlossaryConfig,
} from '../translateGlossary';
import * as platform from '../platform';
import * as settings from '../settings';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

describe('translateGlossary service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
  });

  describe('configuration', () => {
    it('returns default config when none stored', () => {
      vi.spyOn(settings, 'getPref').mockReturnValue(DEFAULT_GLOSSARY_CONFIG);
      const cfg = getGlossaryConfig();
      expect(cfg).toEqual(DEFAULT_GLOSSARY_CONFIG);
      expect(cfg.term_col).toBe(0);
      expect(cfg.def_col).toBe(1);
    });

    it('sets glossary configuration via settings.setPref', async () => {
      const setPrefSpy = vi.spyOn(settings, 'setPref').mockResolvedValue(undefined);
      await setGlossaryConfig({ path: 'test.csv', term_col: 1, def_col: 2 });
      expect(setPrefSpy).toHaveBeenCalledWith(
        'tempo_translate_glossary',
        { path: 'test.csv', term_col: 1, def_col: 2 },
      );
    });
  });

  describe('lookupGlossary', () => {
    it('returns null for empty term', async () => {
      const res = await lookupGlossary('   ');
      expect(res).toBeNull();
      expect(invokeMock).not.toHaveBeenCalled();
    });

    it('invokes glossary_lookup command in Tauri environment', async () => {
      vi.spyOn(platform, 'isTauri').mockReturnValue(true);
      invokeMock.mockResolvedValueOnce({ meaning: 'Definition result' });

      const res = await lookupGlossary('cat', { path: 'terms.csv', term_col: 0, def_col: 1 });
      expect(invokeMock).toHaveBeenCalledWith('glossary_lookup', {
        term: 'cat',
        path: 'terms.csv',
        termCol: 0,
        defCol: 1,
      });
      expect(res).toBe('Definition result');
    });

    it('handles IPC errors gracefully returning null', async () => {
      vi.spyOn(platform, 'isTauri').mockReturnValue(true);
      invokeMock.mockRejectedValueOnce(new Error('File not found'));

      const res = await lookupGlossary('cat');
      expect(res).toBeNull();
    });
  });

  describe('defineTerm', () => {
    it('throws when term is empty', async () => {
      await expect(defineTerm('   ')).rejects.toThrow('empty: term is empty');
    });

    it('invokes define_term command in Tauri', async () => {
      vi.spyOn(platform, 'isTauri').mockReturnValue(true);
      const mockResult = {
        wiktionary: 'A feline mammal.',
        wikipedia: 'Cat is a domestic species.',
        images: [],
      };
      invokeMock.mockResolvedValueOnce(mockResult);

      const res = await defineTerm('cat', 'en');
      expect(invokeMock).toHaveBeenCalledWith('define_term', {
        term: 'cat',
        lang: 'en',
      });
      expect(res).toEqual(mockResult);
    });
  });
});
