// src/services/interview/answers.ts
// Prompt construction and streaming AI answer generation for the TEMPO interview module.

import { AIGateway } from '../aiGateway';
import { StoreService } from '../store';
import { DEFAULT_AI_SETTINGS } from '../store';
import { SCENARIO_PROFILES, type Scenario, type TurnRole } from './session';

export interface Turn {
  role: TurnRole;
  text: string;
}

export interface BuildPromptInput {
  scenario?: Scenario;
  base?: string | null;
  history?: Turn[];
  question: string;
  lang?: 'ru' | 'en';
  context?: string[];
  rules?: string[];
}

export interface BuiltPrompt {
  system: string;
  user: string;
}

export const BUILTIN_PROMPTS: Record<Scenario, { ru: string; en: string }> = {
  interview: {
    ru: 'Ты опытный технический интервьюер. Отвечай кратко, профессионально и по существу вопроса, помогая кандидату раскрыть ключевые компетенции.',
    en: 'You are an experienced technical interviewer. Answer concisely, professionally, and to the point, helping the candidate demonstrate core competencies.',
  },
  chat: {
    ru: 'Ты эрудированный и лаконичный собеседник. Отвечай емко, ясно и структурированно, избегая лишних вводных слов.',
    en: 'You are a concise and helpful conversation partner. Respond clearly, constructively, and directly without unnecessary filler.',
  },
  code: {
    ru: 'Ты ведущий инженер-программист. Предоставляй чистый код, архитектурные рекомендации и краткие пояснения.',
    en: 'You are a lead software engineer. Provide clean, idiomatic code, architectural advice, and concise explanations.',
  },
};

/**
 * Builds system and user prompts with scenario-specific defaults, history cap, and length constraints.
 */
export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
  const scenario = input.scenario ?? 'interview';
  const profile = SCENARIO_PROFILES[scenario] ?? SCENARIO_PROFILES.interview;
  const lang = input.lang ?? 'ru';

  // Base prompt: custom base if provided, otherwise short built-in base
  const systemBase =
    input.base && input.base.trim()
      ? input.base.trim()
      : BUILTIN_PROMPTS[scenario][lang];

  // Append length cap constraint from scenario profile
  const lengthConstraint =
    lang === 'ru'
      ? `Ограничение: ответ должен быть компактным (до ~${profile.answerLen} символов).`
      : `Constraint: keep the answer concise (under ~${profile.answerLen} characters).`;

  // Filter, truncate and cap rules: max 5 rules x 500 chars, skip empties
  const ruleLines: string[] = [];
  for (const raw of input.rules ?? []) {
    if (!raw) continue;
    const text = raw.trim();
    if (!text) continue;
    const capped = text.length > 500 ? `${text.slice(0, 500)}…` : text;
    ruleLines.push(capped);
    if (ruleLines.length === 5) break;
  }

  const systemParts = [systemBase];
  if (ruleLines.length > 0) {
    systemParts.push(`Rules:\n${ruleLines.map((r) => `- ${r}`).join('\n')}`);
  }
  systemParts.push(lengthConstraint);
  const system = systemParts.join('\n').trim();
  // Reference context docs: cap each doc at 4000 chars, skip empties
  const refParts: string[] = [];
  for (const raw of input.context ?? []) {
    if (!raw) continue;
    const text = raw.trim();
    if (!text) continue;
    const capped = text.length > 4000 ? `${text.slice(0, 4000)}…[truncated]` : text;
    refParts.push(capped);
  }

  // History cap: take at most profile.maxHistory turns
  const historyList = input.history ?? [];
  const cappedHistory = historyList.slice(-profile.maxHistory);

  const historyParts: string[] = [];
  for (const turn of cappedHistory) {
    if (!turn.text.trim()) continue;
    const prefix = turn.role === 'question' ? 'Q' : turn.role === 'answer' ? 'A' : 'Note';
    historyParts.push(`${prefix}: ${turn.text.trim()}`);
  }

  const q = input.question.trim();
  const sections: string[] = [];
  if (refParts.length > 0) {
    sections.push(`Reference:\n${refParts.join('\n\n')}`);
  }
  if (historyParts.length > 0) {
    sections.push(`Context:\n${historyParts.join('\n')}`);
  }

  let user: string;
  if (sections.length > 0) {
    user = `${sections.join('\n\n')}\n\nCurrent Question:\n${q}`;
  } else {
    user = q;
  }
  return { system, user };
}

export interface StreamAnswerOptions {
  baseUrl?: string;
  model?: string;
  /** Injectable completion runner for testing or custom transports */
  completeFn?: (system: string, user: string) => Promise<string>;
}

/**
 * Streams answer from the existing TEMPO AI service, invoking onToken for chunks.
 */
export async function streamAnswer(
  prompt: BuiltPrompt | string,
  onToken: (token: string) => void,
  options: StreamAnswerOptions = {},
): Promise<string> {
  const system = typeof prompt === 'string' ? '' : prompt.system;
  const user = typeof prompt === 'string' ? prompt : prompt.user;

  let content: string;

  if (options.completeFn) {
    content = await options.completeFn(system, user);
  } else {
    const baseUrl =
      options.baseUrl ??
      StoreService.getPreference<string>('tempo_ai_base_url', DEFAULT_AI_SETTINGS.baseUrl);
    const model =
      options.model ??
      StoreService.getPreference<string>('tempo_ai_model', DEFAULT_AI_SETTINGS.model);

    content = await AIGateway.generateCompletion(system, user, { baseUrl, model });
  }

  if (content) onToken(content);

  return content;
}
