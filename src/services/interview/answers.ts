// src/services/interview/answers.ts
// Prompt construction and streaming AI answer generation for the TEMPO interview module.

import { AIGateway } from '../aiGateway';
import { isTauri } from '../platform';
import { StoreService } from '../store';
import { DEFAULT_AI_SETTINGS } from '../store';
import { SCENARIO_PROFILES, type Scenario, type TurnRole } from './session';
import type { AnswerMode } from './answerMode';
import { coachError, streamInterviewCompletion } from './coach';

export interface Turn {
  role: TurnRole;
  text: string;
}

export interface RuleInputItem {
  text: string;
  source?: string | null;
  enabled?: boolean;
}

export type PromptRule = string | RuleInputItem;
export type { AnswerMode };
export type LengthPreset = 'auto' | 'short' | 'medium' | 'long';

export const LENGTH_PRESET_MAP: Record<LengthPreset, number | null> = {
  auto: null,
  short: 200,
  medium: 600,
  long: 1200,
};

/**
 * Maps an optional lengthPreset to an answer length override:
 * short=200, medium=600, long=1200, auto=profile default.
 */
export function resolveAnswerLen(preset?: LengthPreset, defaultLen: number = 400): number {
  if (!preset || preset === 'auto') return defaultLen;
  return LENGTH_PRESET_MAP[preset] ?? defaultLen;
}

/**
 * Masks sensitive API-key material and Bearer tokens in error strings.
 */
export function sanitizeErrorMessage(msg: string): string {
  if (!msg) return '';
  const str = typeof msg === 'string' ? msg : String(msg);
  return str
    .replace(/sk-[A-Za-z0-9_\-*]{5,}/g, 'sk-***')
    .replace(/Bearer [A-Za-z0-9-_.~+/=]{8,}/gi, 'Bearer ***')
    .replace(/api[_-]?key["'\s:=]+[A-Za-z0-9-_.~+/=]{8,}/gi, 'api_key ***');
}

export interface BuildPromptInput {
  scenario?: Scenario;
  mode?: AnswerMode;
  base?: string | null;
  history?: Turn[];
  question: string;
  lang?: 'ru' | 'en';
  context?: string[];
  rules?: PromptRule[];
  styleRules?: PromptRule[];
  lengthPreset?: LengthPreset;
  memory?: string[];
  webFacts?: string;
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
export const ALLOWED_RULE_SOURCES: Record<string, true> = {
  manual: true,
  answer: true,
  feedback: true,
  candidate: true,
};

export const RULE_CANDIDATE_REGEX =
  /(?:^|[^\p{L}\p{N}_])(надо|нужно|лучше|следует|нельзя|should|must)(?:$|[^\p{L}\p{N}_])/iu;

/**
 * Pure heuristic: extracts rule candidates from interviewer utterances.
 * Matches imperative sentences or directives containing 'надо|нужно|лучше|should|must'.
 */
export function extractRuleCandidate(interviewerText: string): string | null {
  if (!interviewerText || typeof interviewerText !== 'string') {
    return null;
  }
  const trimmed = interviewerText.trim();
  if (!trimmed) {
    return null;
  }

  const sentences = trimmed
    .split(/(?<=[.!?\n])\s+/)
    .map((s) => s.trim().replace(/^[•\-*\d.]+\s*/, ''))
    .filter((s) => s.length > 0);

  for (const sentence of sentences) {
    if (RULE_CANDIDATE_REGEX.test(sentence)) {
      const cleaned = sentence.replace(/[.!?]+$/, '').trim();
      if (cleaned.length >= 4) {
        return cleaned.length > 500 ? `${cleaned.slice(0, 500)}…` : cleaned;
      }
    }
  }

  if (sentences.length === 0 && RULE_CANDIDATE_REGEX.test(trimmed)) {
    const cleaned = trimmed.replace(/[.!?]+$/, '').trim();
    return cleaned.length > 500 ? `${cleaned.slice(0, 500)}…` : cleaned;
  }

  return null;
}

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

  // Append length cap constraint from scenario profile or lengthPreset override
  const answerLen = resolveAnswerLen(input.lengthPreset, profile.answerLen);
  const lengthConstraint =
    lang === 'ru'
      ? `Ограничение: ответ должен быть компактным (до ~${answerLen} символов).`
      : `Constraint: keep the answer concise (under ~${answerLen} characters).`;

  // Filter, truncate and cap rules: max 5 rules x 500 chars, skip empties
  // Supports string rules and rule objects with sources (manual, answer, feedback, candidate)
  const combinedRules = [
    ...(input.rules ?? []),
    ...(input.styleRules ?? []),
  ];

  const ruleLines: string[] = [];
  for (const raw of combinedRules) {
    if (!raw) continue;
    let text = '';
    if (typeof raw === 'string') {
      text = raw.trim();
    } else if (typeof raw === 'object' && raw !== null) {
      if (raw.enabled === false) continue;
      if (raw.source && !ALLOWED_RULE_SOURCES[raw.source]) continue;
      text = (raw.text ?? '').trim();
    }
    if (!text) continue;
    const capped = text.length > 500 ? `${text.slice(0, 500)}…` : text;
    if (!ruleLines.includes(capped)) {
      ruleLines.push(capped);
    }
    if (ruleLines.length === 5) break;
  }
  // Filter, truncate and cap memory snippets: max 3 x 500 chars, skip empties
  const memoryLines: string[] = [];
  for (const raw of input.memory ?? []) {
    if (!raw) continue;
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) continue;
    const capped = text.length > 500 ? text.slice(0, 500) : text;
    memoryLines.push(capped);
    if (memoryLines.length === 3) break;
  }
  // Mode-specific format instruction
  const mode = input.mode ?? 'interview';
  let modeInstruction: string | null = null;
  if (mode === 'thought') {
    modeInstruction =
      lang === 'ru'
        ? 'Формат ответа: Сначала укажи ход рассуждений внутри тега <think>...</think>, затем краткий голосовой ответ для собеседника.'
        : 'Answer format: First provide your reasoning inside a <think>...</think> tag, followed by your spoken answer for the interviewer.';
  } else if (mode === 'livecode') {
    modeInstruction =
      lang === 'ru'
        ? 'Формат ответа: Сначала одно предложение с планом решения, затем блок кода в markdown-ограждении (```...```), затем краткое устное пояснение.'
        : 'Answer format: First one sentence outlining the solution plan, then a fenced code block (```...```), followed by a concise spoken explanation.';
  }

  const systemParts = [systemBase];
  if (modeInstruction) {
    systemParts.push(modeInstruction);
  }
  if (ruleLines.length > 0) {
    systemParts.push(`Rules:\n${ruleLines.map((r) => `- ${r}`).join('\n')}`);
  }
  if (memoryLines.length > 0) {
    systemParts.push(`Memory:\n${memoryLines.map((m) => `- ${m}`).join('\n')}`);
  }
  const webFacts = input.webFacts?.trim() ?? '';
  if (webFacts) {
    systemParts.push(
      lang === 'ru'
        ? 'У тебя есть свежие результаты веб-поиска (Web Fact-Check). Опирайся на них для проверки фактов, не выдумывай и при необходимости коротко укажи источник.'
        : 'You have fresh Web Fact-Check results. Ground factual claims in them, do not invent facts, and cite concisely when useful.',
    );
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
  if (webFacts) {
    const cappedFacts = webFacts.length > 2500 ? `${webFacts.slice(0, 2500)}…` : webFacts;
    sections.push(`Web Fact-Check:\n${cappedFacts}`);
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
  /** Optional coach route (e.g. 'openrouter/free', gemma, or 'profile:<id>:<model>') */
  coachChoice?: string;
  /** Optional language hint for user-friendly streaming error messages */
  lang?: 'ru' | 'en';
  /** Optional completion token limit */
  maxTokens?: number;
  /** Injectable completion runner for testing or custom transports */
  completeFn?: (system: string, user: string) => Promise<string>;
}

/**
 * Streams answer token-by-token via Tauri SSE (`interview_stream_completion`)
 * or falls back to `completeFn` / `AIGateway.generateCompletion` outside Tauri.
 */
export async function streamAnswer(
  prompt: BuiltPrompt | string,
  onToken: (token: string) => void,
  options: StreamAnswerOptions = {},
): Promise<string> {
  const system = typeof prompt === 'string' ? '' : prompt.system;
  const user = typeof prompt === 'string' ? prompt : prompt.user;

  let content: string;
  let streamed = false;

  try {
    if (options.completeFn) {
      content = await options.completeFn(system, user);
    } else if (isTauri()) {
      const baseUrl =
        options.baseUrl ??
        StoreService.getPreference<string>('tempo_ai_base_url', DEFAULT_AI_SETTINGS.baseUrl);
      const model =
        options.model ??
        StoreService.getPreference<string>('tempo_ai_model', DEFAULT_AI_SETTINGS.model);

      streamed = true;
      content = await streamInterviewCompletion(
        system,
        user,
        {
          choice: options.coachChoice,
          baseUrl,
          model,
          maxTokens: options.maxTokens,
        },
        onToken,
      ).catch((err: unknown) => {
        const raw = String(err);
        if (/coach_|provider_/.test(raw)) {
          throw new Error(coachError(err, options.lang !== 'en'), { cause: err });
        }
        throw err;
      });
    } else {
      const baseUrl =
        options.baseUrl ??
        StoreService.getPreference<string>('tempo_ai_base_url', DEFAULT_AI_SETTINGS.baseUrl);
      const model =
        options.model ??
        StoreService.getPreference<string>('tempo_ai_model', DEFAULT_AI_SETTINGS.model);

      content = await AIGateway.generateCompletion(system, user, { baseUrl, model });
    }
  } catch (err: unknown) {
    if (err instanceof Error) {
      err.message = sanitizeErrorMessage(err.message);
      throw err;
    }
    throw new Error(sanitizeErrorMessage(String(err)), { cause: err });
  }

  if (content && !streamed) onToken(content);

  return content;
}
