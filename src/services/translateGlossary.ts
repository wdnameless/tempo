import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { getPref, setPref } from './settings';

export const PREF_TRANSLATE_GLOSSARY = 'tempo_translate_glossary';

export interface GlossaryConfig {
  path: string;
  term_col: number;
  def_col: number;
}

export const DEFAULT_GLOSSARY_CONFIG: GlossaryConfig = {
  path: '',
  term_col: 0,
  def_col: 1,
};

export interface RefImage {
  thumb_url: string;
  page_url: string;
  license: string;
  title: string;
}

export interface DefineTermResponse {
  wiktionary?: string | null;
  wikipedia?: string | null;
  images: RefImage[];
}

export interface GlossaryLookupResponse {
  meaning: string | null;
}

export function getGlossaryConfig(): GlossaryConfig {
  return getPref<GlossaryConfig>(PREF_TRANSLATE_GLOSSARY, DEFAULT_GLOSSARY_CONFIG);
}

export async function setGlossaryConfig(config: GlossaryConfig): Promise<void> {
  await setPref<GlossaryConfig>(PREF_TRANSLATE_GLOSSARY, config);
}

export async function lookupGlossary(
  term: string,
  overrideConfig?: Partial<GlossaryConfig>,
): Promise<string | null> {
  const cleanTerm = term.trim();
  if (!cleanTerm) return null;

  if (isTauri()) {
    try {
      const res = await invoke<GlossaryLookupResponse>('glossary_lookup', {
        term: cleanTerm,
        path: overrideConfig?.path,
        termCol: overrideConfig?.term_col,
        defCol: overrideConfig?.def_col,
      });
      return res?.meaning ?? null;
    } catch (err) {
      console.warn('glossary_lookup IPC failed:', err);
      return null;
    }
  }

  return null;
}

export async function defineTerm(term: string, lang = 'en'): Promise<DefineTermResponse> {
  const cleanTerm = term.trim();
  if (!cleanTerm) {
    throw new Error('empty: term is empty');
  }

  if (isTauri()) {
    return await invoke<DefineTermResponse>('define_term', {
      term: cleanTerm,
      lang: lang || 'en',
    });
  }

  // Non-Tauri fallback for testing and web preview
  return {
    wiktionary: null,
    wikipedia: null,
    images: [],
  };
}
