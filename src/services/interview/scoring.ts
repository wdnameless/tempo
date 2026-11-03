// src/services/interview/scoring.ts
// Prompt construction, parsing, and execution for interview evaluation and scoring.

import type { Turn } from './answers';

export interface ScorePrompt {
  system: string;
  user: string;
}

export interface ScoreResult {
  score: number | null;
  summary: string;
}

export type CompleteFn = (system: string, user: string) => Promise<string>;

/**
 * Clamps a score number to the integer range [0, 10].
 */
export function clampScore(score: number): number {
  if (typeof score !== 'number' || Number.isNaN(score)) return 0;
  return Math.max(0, Math.min(10, Math.round(score)));
}

/**
 * Builds system and user prompts to score an interview session transcript.
 */
export function buildScorePrompt(
  turns: Turn[],
  lang: 'ru' | 'en' | string = 'ru',
): ScorePrompt {
  const isRu = lang === 'ru';
  const system = isRu
    ? 'Оцените качество ответов кандидата по шкале от 0 до 10. Укажите итоговую оценку (целое число от 0 до 10), а также кратко опишите 3 сильные стороны и 3 зоны роста. Ответ должен быть компактным.'
    : 'Rate the candidate\'s answers on a scale from 0 to 10. Provide an overall score (integer from 0 to 10), along with 3 strengths and 3 weaknesses. Keep the response concise.';

  const transcriptLines: string[] = [];
  for (const turn of turns) {
    const text = (turn.text || '').trim();
    if (!text) continue;
    const prefix =
      turn.role === 'question' ? 'Q' : turn.role === 'answer' ? 'A' : 'Note';
    transcriptLines.push(`${prefix}: ${text}`);
  }

  let user = transcriptLines.join('\n\n');
  if (user.length > 6000) {
    user = user.slice(0, 6000);
  }

  return { system, user };
}

/**
 * Parses the raw AI response into a 0-10 integer score and trimmed summary (<=2000 chars).
 */
export function parseScoreReply(text: string): ScoreResult {
  if (!text || typeof text !== 'string') {
    return { score: null, summary: '' };
  }

  const trimmed = text.trim();
  const summary = trimmed.length > 2000 ? trimmed.slice(0, 2000).trim() : trimmed;

  // 1. Check explicit score labeled patterns first (e.g. "Score: 8/10", "Оценка: 9", "Балл: 7")
  const labeledMatch = trimmed.match(
    /(?:score|rating|оценка|балл[а-ов]*)\s*[:=-]?\s*([0-9]+)/i,
  );
  if (labeledMatch) {
    const val = parseInt(labeledMatch[1], 10);
    if (!Number.isNaN(val) && val >= 0 && val <= 10) {
      return { score: val, summary };
    }
  }

  // 2. Check "X/10" pattern anywhere in the text
  const ratioMatch = trimmed.match(/\b([0-9]+)\s*\/\s*10\b/);
  if (ratioMatch) {
    const val = parseInt(ratioMatch[1], 10);
    if (!Number.isNaN(val) && val >= 0 && val <= 10) {
      return { score: val, summary };
    }
  }

  // 3. Fallback: extract the first integer in 0..10 found in the text
  const intMatches = trimmed.matchAll(/\b([0-9]+)\b/g);
  for (const match of intMatches) {
    const val = parseInt(match[1], 10);
    if (!Number.isNaN(val) && val >= 0 && val <= 10) {
      return { score: val, summary };
    }
  }

  return { score: null, summary };
}

/**
 * Requests scoring via the provided completion function and returns parsed score and summary.
 */
export async function requestScore(
  completeFn: CompleteFn,
  turns: Turn[],
  lang: 'ru' | 'en' | string = 'ru',
): Promise<ScoreResult> {
  const { system, user } = buildScorePrompt(turns, lang);
  const raw = await completeFn(system, user);
  return parseScoreReply(raw);
}
