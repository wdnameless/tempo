// src/services/interview/fillers.ts
// Pure conversational filler pools and deterministic selection for the interview module.

export type FillerLang = 'ru' | 'en';

export const FILLERS: Record<FillerLang, string[]> = {
  ru: [
    'Да, секундочку…',
    'Так, сейчас посмотрим…',
    'Хороший вопрос, минуту…',
    'Давайте подумаем…',
    'Интересный момент, сейчас…',
    'Секунду, обдумаю ответ…',
    'Да, сейчас сформулирую…',
    'Понял вас, одну секунду…',
  ],
  en: [
    'Right, give me a second…',
    'Let me think about that for a moment…',
    'Good question, let me consider that…',
    'Sure, one second…',
    'Let me organize my thoughts…',
    'That is an interesting point, let me see…',
    'Right, let me break this down…',
    'Yeah, just a moment…',
  ],
};

/**
 * Selects a conversational filler phrase for the given language.
 * Accepts an optional random generator function for deterministic testing.
 */
export function pickFiller(
  lang: FillerLang,
  rand: () => number = Math.random,
): string {
  const pool = FILLERS[lang] ?? FILLERS.en;
  if (!pool || pool.length === 0) {
    return '';
  }

  const r = typeof rand === 'function' ? rand() : Math.random();
  const index = Math.min(Math.max(0, Math.floor(r * pool.length)), pool.length - 1);
  return pool[index];
}
