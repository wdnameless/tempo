// src/services/interview/feedback.ts
// Pure compose helpers and persistence for answer dislike reasons and style preferences.

import { saveRule, type Invoker } from './history';

export interface DislikeReason {
  id: string;
  labelKey: string;
}

export const DISLIKE_REASONS: DislikeReason[] = [
  { id: 'verbosity', labelKey: 'feedback_reason_verbosity' },
  { id: 'academic-tone', labelKey: 'feedback_reason_academic_tone' },
  { id: 'cliches', labelKey: 'feedback_reason_cliches' },
  { id: 'too-long', labelKey: 'feedback_reason_too_long' },
  { id: 'too-short', labelKey: 'feedback_reason_too_short' },
  { id: 'off-topic', labelKey: 'feedback_reason_off_topic' },
  { id: 'wrong-lang', labelKey: 'feedback_reason_wrong_lang' },
  { id: 'no-example', labelKey: 'feedback_reason_no_example' },
  { id: 'too-formal', labelKey: 'feedback_reason_too_formal' },
  { id: 'repeats-question', labelKey: 'feedback_reason_repeats_question' },
  { id: 'misses-context', labelKey: 'feedback_reason_misses_context' },
  { id: 'other', labelKey: 'feedback_reason_other' },
];

export const REASON_DIRECTIVES: Record<string, string> = {
  verbosity: 'Avoid verbose explanations and filler; be concise',
  'academic-tone': 'Avoid overly academic textbook tone; speak naturally',
  cliches: 'Avoid generic clichés and corporate buzzwords',
  'too-long': 'Keep answers shorter and more direct',
  'too-short': 'Provide more detailed answers with explanations',
  'off-topic': 'Stay strictly on topic without drifting',
  'wrong-lang': 'Answer in the requested language only',
  'no-example': 'Include concrete examples and code snippets',
  'too-formal': 'Use a conversational professional tone instead of stiff formality',
  'repeats-question': 'Do not repeat the question; start immediately with the answer',
  'misses-context': 'Preserve and address context from prior turns',
  other: 'Follow user style preference',
};

/**
 * Pure function: composes a single cohesive rule text from an optional user
 * note and selected reason IDs.
 */
export function composeFeedbackRule(
  ruleTextInput?: string | null,
  reasonIds: string[] = [],
): string {
  const ruleText = ruleTextInput?.trim() ?? '';

  const directives: string[] = [];
  for (const id of reasonIds) {
    const text = REASON_DIRECTIVES[id];
    if (text && !directives.includes(text)) {
      directives.push(text);
    }
  }

  if (directives.length === 0 && !ruleText) {
    return '';
  }

  if (directives.length > 0 && ruleText) {
    return `${directives.join('; ')}. Note: ${ruleText}`;
  }

  if (directives.length > 0) {
    return directives.join('; ');
  }

  return ruleText;
}

/**
 * Persists a feedback rule via saveRule with source='feedback'.
 * Returns null without saving when the composed rule is empty.
 */
export async function recordFeedback(
  invoker: Invoker,
  ruleText: string,
  reasonIds: string[],
): Promise<string | null> {
  const composed = composeFeedbackRule(ruleText, reasonIds);
  if (!composed) {
    return null;
  }
  return saveRule(invoker, composed, 'feedback');
}

export interface LikeReason {
  id: string;
  ru: string;
  en: string;
}

export const LIKE_REASONS: LikeReason[] = [
  { id: 'concise', ru: 'Чётко и кратко', en: 'Concise & direct' },
  { id: 'natural-tone', ru: 'Живой язык', en: 'Natural tone' },
  { id: 'good-structure', ru: 'Хорошая структура', en: 'Clear structure' },
  { id: 'great-example', ru: 'Удачный пример', en: 'Great example' },
  { id: 'grounded-resume', ru: 'В точку по опыту', en: 'Matched my background' },
];

export const POSITIVE_DIRECTIVES: Record<string, string> = {
  concise: 'Keep this concise, direct style with zero filler',
  'natural-tone': 'Keep this natural conversational spoken tone',
  'good-structure': 'Keep this clear structured answer format',
  'great-example': 'Continue illustrating answers with concrete examples',
  'grounded-resume': 'Continue tying answers tightly to the candidate resume and vacancy',
};

export function composePositiveFeedbackRule(
  noteInput?: string | null,
  reasonIds: string[] = [],
): string {
  const note = noteInput?.trim() ?? '';
  const directives: string[] = [];
  for (const id of reasonIds) {
    const text = POSITIVE_DIRECTIVES[id];
    if (text && !directives.includes(text)) {
      directives.push(text);
    }
  }
  if (directives.length === 0 && !note) return '';
  if (directives.length > 0 && note) {
    return `${directives.join('; ')}. Keep doing: ${note}`;
  }
  if (directives.length > 0) return directives.join('; ');
  return `Keep doing: ${note}`;
}

export async function recordPositiveFeedback(
  invoker: Invoker,
  noteText: string,
  reasonIds: string[],
): Promise<string | null> {
  const composed = composePositiveFeedbackRule(noteText, reasonIds);
  if (!composed) return null;
  return saveRule(invoker, composed, 'feedback');
}
