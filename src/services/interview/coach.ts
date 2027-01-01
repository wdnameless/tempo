import { Channel, invoke } from '@tauri-apps/api/core';

export const gemma = 'google/gemma-4-26b-a4b-it:free';
export const freeRouter = 'openrouter/free';
export const coachPreference = 'tempo_interview_coach_model';

export interface WebSearchSource {
  title: string;
  url: string;
}

export interface WebSearchResult {
  answer: string;
  sources: WebSearchSource[];
  provider: string;
}

export function coachRoute(choice: string) {
  if (!choice.startsWith('profile:')) return { providerId: undefined, model: choice };
  const split = choice.indexOf(':', 8);
  const providerId = choice.slice(8, split);
  if (split <= 8) return { providerId: 'invalid', model: '' };
  return { providerId, model: choice.slice(split + 1) };
}

export async function coachHint(
  choice: string, language: string, topic: string, question: string, previous: string,
  update: (partial: string) => void,
) {
  const { providerId, model } = coachRoute(choice);
  if (!model.trim() || model.trim().toLowerCase() === 'auto') throw new Error('provider_invalid');
  const onDelta = new Channel<string>();
  let partial = '';
  onDelta.onmessage = (delta) => {
    partial += delta;
    update(partial);
  };
  try {
    return await invoke<string>('interview_coach_hint', {
      model, language, topic, question, previous, onDelta, ...(providerId ? { providerId } : {}),
    });
  } finally {
    onDelta.onmessage = () => {};
  }
}

export interface StreamCompletionOptions {
  choice?: string;
  baseUrl?: string;
  model?: string;
  maxTokens?: number;
}

/**
 * True token-by-token SSE streaming completion via Rust `interview_stream_completion`.
 * Supports OpenRouter Free models, custom provider profiles (`profile:<id>:<model>`),
 * and Tempo's default AI provider (`baseUrl` + `model`).
 */
export async function streamInterviewCompletion(
  system: string,
  user: string,
  options: StreamCompletionOptions,
  onToken: (delta: string) => void,
): Promise<string> {
  const choice = options.choice?.trim() ?? '';
  let providerId: string | undefined;
  let model = options.model?.trim() ?? '';
  let baseUrl = options.baseUrl?.trim() ?? '';

  if (choice) {
    const route = coachRoute(choice);
    if (route.providerId === 'invalid') throw new Error('provider_invalid');
    if (route.providerId) {
      providerId = route.providerId;
      model = route.model.trim();
      baseUrl = '';
    } else {
      model = route.model.trim();
      // Built-in OpenRouter Free models do not need a custom baseUrl
      if (model === freeRouter || model === gemma) {
        baseUrl = '';
      }
    }
  }

  if (!model || model.toLowerCase() === 'auto') {
    throw new Error('provider_invalid');
  }

  const onDelta = new Channel<string>();
  onDelta.onmessage = (delta) => {
    if (delta) onToken(delta);
  };

  try {
    return await invoke<string>('interview_stream_completion', {
      system,
      user,
      model,
      ...(providerId ? { providerId } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(options.maxTokens ? { maxTokens: options.maxTokens } : {}),
      onDelta,
    });
  } finally {
    onDelta.onmessage = () => {};
  }
}

/**
 * Runs real-time web fact-checking via Rust `interview_web_search`
 * (Gemini Google Search grounding + DuckDuckGo fallback + 60s cache).
 */
export async function factCheckWeb(query: string): Promise<WebSearchResult> {
  return invoke<WebSearchResult>('interview_web_search', { query });
}

export function formatWebFacts(result: WebSearchResult): string {
  const answer = result.answer?.trim();
  if (!answer) return '';
  const sources = (result.sources ?? [])
    .slice(0, 3)
    .map((s) => {
      const label = s.title?.trim() || s.url;
      return `- ${label} (${s.url})`;
    })
    .join('\n');
  return sources ? `${answer}\nSources:\n${sources}` : answer;
}

export function coachError(error: unknown, ru: boolean) {
  const reason = String(error);
  if (reason.includes('provider_')) return ru ? 'Проверьте профиль и модель в настройках интервью.' : 'Check the provider and model in Interview settings.';
  if (/coach_auth_error|coach_not_configured/.test(reason)) return ru ? 'Проверьте ключ провайдера подсказок.' : 'Check the hint provider key.';
  if (reason.includes('coach_rate_limited')) return ru ? 'Лимит запросов. Повторите позже или выберите другую модель.' : 'Rate limit reached. Retry later or switch models.';
  if (reason.includes('coach_timeout')) return ru ? 'Суфлёр не успел ответить. Повторите запрос.' : 'Coach timed out. Try again.';
  if (reason.includes('busy')) return ru ? 'Остановите другой сеанс Live или диктовки.' : 'Stop the other Live or dictation session.';
  if (reason.includes('interview_requires_gemini_live')) return ru ? 'Выберите Gemini Live в настройках голоса.' : 'Select Gemini Live in voice settings.';
  if (reason.includes('coach_')) return ru ? 'Нет ответа провайдера. Проверьте адрес, туннель и доступность модели.' : 'No provider response. Check the URL, tunnel and model availability.';
  return ru ? 'Не удалось подключить Live. Проверьте микрофон и ключ Gemini в настройках голоса.' : 'Live connection failed. Check your microphone and Gemini key in voice settings.';
}
