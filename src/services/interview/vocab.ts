// src/services/interview/vocab.ts
// Vocabulary corrections client and text replacement helpers for the interview module.

import {
  listVocab,
  saveVocab,
  deleteVocab,
  type VocabRecord,
} from './history';

export { listVocab, saveVocab, deleteVocab, type VocabRecord };

export interface VocabCorrection {
  wrong: string;
  right: string;
}

/**
 * Replaces occurrences of wrong terms with right terms (case-insensitive).
 */
export function applyCorrections(
  text: string,
  corrections: VocabCorrection[],
): string {
  if (!text || !corrections || corrections.length === 0) {
    return text;
  }
  let result = text;
  for (const { wrong, right } of corrections) {
    if (!wrong || !wrong.trim()) continue;
    const escaped = wrong.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(escaped, 'gi'), right);
  }
  return result;
}
