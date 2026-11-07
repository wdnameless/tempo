// src/services/interview/turnGate.ts
// Pure trailing unfinished-marker detection for speech recognition turn gating.

export const HOLD_MARKERS_RU = [
  'и',
  'а',
  'но',
  'что',
  'как',
  'если',
  'когда',
  'пока',
  'потому что',
  'чтобы',
  'который',
  'которая',
  'которые',
  'так что',
  'значит',
  'ну',
] as const;

export const HOLD_MARKERS_EN = [
  'and',
  'but',
  'because',
  'if',
  'when',
  'while',
  'which',
  'that',
  'so',
  'then',
  'well',
] as const;

export const HOLD_MARKERS = [...HOLD_MARKERS_RU, ...HOLD_MARKERS_EN] as const;

const SINGLE_WORD_SET = new Set<string>();
const MULTI_WORD_SET = new Set<string>();

for (const marker of HOLD_MARKERS) {
  const normalized = marker.trim().toLowerCase();
  if (normalized.includes(' ')) {
    MULTI_WORD_SET.add(normalized);
  } else {
    SINGLE_WORD_SET.add(normalized);
  }
}

/**
 * Determines whether speech recognition text should hold flushing
 * because the speaker left off on a trailing unfinished marker.
 *
 * Checks trailing markers in Russian and English (case- and punctuation-insensitive).
 */
export function shouldHold(text: string): boolean {
  if (typeof text !== 'string') return false;

  const tokens = text.match(/[\p{L}\p{N}]+/gu);
  if (!tokens || tokens.length === 0) return false;

  const lastToken = tokens[tokens.length - 1].toLowerCase();
  if (SINGLE_WORD_SET.has(lastToken)) {
    return true;
  }

  if (tokens.length >= 2) {
    const lastTwo = `${tokens[tokens.length - 2].toLowerCase()} ${lastToken}`;
    if (MULTI_WORD_SET.has(lastTwo)) {
      return true;
    }
  }

  return false;
}
