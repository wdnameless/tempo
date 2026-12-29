import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { getAIProvider } from './providers';
import { probeBaseModels, probeProviderModels, type ModelLatency } from './modelSpeed';

/**
 * The single door to the language model.
 *
 * There were three independent pipelines (alarm generation, UI compilation and
 * schedule parsing), each with its own `fetch`, its own prompt and its own
 * hand-rolled JSON scraping — three places to fix when the model or the
 * endpoint changed. They now share one transport, one error contract and one
 * place to point at a provider.
 *
 * Requests are issued from Rust: the webview's CSP pins `connect-src` to a
 * hard-coded allow-list, so a user's own Base URL was blocked by the browser and
 * the resulting failure was reported as a successful offline edit.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AIRequest {
  /** System instruction establishing the output contract. */
  system: string;
  /** The user's actual input. */
  user: string;
  baseUrl: string;
  model: string;
}

export interface AIResult {
  /** Parsed JSON object the model returned. */
  value: Record<string, unknown>;
  /** Set when the request failed; `value` is then empty. */
  error: string | null;
}

/**
 * Key-shape check against the provider implied by the Base URL (the prefix
 * tells you the provider: `AIza` is Google, `sk-or-` is OpenRouter).
 * Returns the provider display name on mismatch, else null. Never blocks —
 * unknown shapes pass silently. Shown as a hint where the key is entered.
 */
export function keyProviderHint(baseUrl: string, key: string): string | null {
  const url = baseUrl.trim().toLowerCase();
  const k = key.trim();
  if (!k) return null;
  const googleUrl = url.includes('generativelanguage');
  const routerUrl = url.includes('openrouter');
  const openaiUrl = url.includes('api.openai.com');
  if (k.startsWith('AIza') && !googleUrl) return 'Google AI Studio';
  if (k.startsWith('sk-or-') && !routerUrl) return 'OpenRouter';
  if (googleUrl && !k.startsWith('AIza')) return 'Google AI Studio';
  if (routerUrl && !k.startsWith('sk-or-')) return 'OpenRouter';
  if (openaiUrl && (!k.startsWith('sk-') || k.startsWith('sk-or-'))) return 'OpenAI';
  return null;
}

/** Strips a fenced code block, which models add despite a JSON-only request. */
function unwrapJson(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    // SAFETY: unwrapJson parses object payload
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    // Some providers wrap the payload in prose; take the outermost object.
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        // SAFETY: slice contains candidate JSON object
        return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export class AIGateway {
  /** True when a key is stored in the OS credential store. */
  static async hasKey(): Promise<boolean> {
    if (!isTauri()) return false;
    let providerId: string | undefined;
    try {
      providerId = getAIProvider()?.id;
    } catch {
      return false;
    }
    try {
      if (providerId) return await invoke<boolean>('has_api_key', { providerId });
      return await invoke<boolean>('has_api_key');
    } catch {
      return false;
    }
  }

  /** Saves the key to the OS credential store; an empty string clears it. */
  static async setKey(key: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('set_api_key', { key });
  }

  /**
   * Sends one instruction and returns the parsed object.
   *
   * Failures are returned, never thrown and never silently downgraded: the
   * caller decides whether to offer a deterministic fallback, and the user is
   * told which one they got.
   */
  static async requestJson(request: AIRequest): Promise<AIResult> {
    if (!isTauri()) {
      return { value: {}, error: 'Запросы к модели доступны только в приложении.' };
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: request.system },
      { role: 'user', content: request.user },
    ];

    try {
      const provider = getAIProvider();
      const payload = provider
        ? {
            baseUrl: provider.baseUrl,
            model: provider.model,
            providerId: provider.id,
            messages,
          }
        : {
            baseUrl: request.baseUrl,
            model: request.model,
            messages,
          };
      const outcome = await invoke<{ content: string; error: string | null }>('ai_complete', payload);

      if (outcome.error) {
        return { value: {}, error: outcome.error };
      }

      const parsed = unwrapJson(outcome.content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { value: {}, error: 'Модель вернула ответ в неожиданном формате.' };
      }

      return { value: parsed as Record<string, unknown>, error: null };
    } catch (e) {
      return { value: {}, error: e instanceof Error ? e.message : 'Неизвестная ошибка запроса' };
    }
  }

  /**
   * Sends system and user prompts and returns the raw string content completion.
   */
  static async generateCompletion(
    system: string,
    user: string,
    settings: { baseUrl?: string; model?: string },
    history: readonly ChatMessage[] = [],
  ): Promise<string> {
    if (!isTauri()) {
      throw new Error('Запросы к модели доступны только в приложении.');
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      ...history,
      { role: 'user', content: user },
    ];

    const provider = getAIProvider();
    const payload = provider
      ? {
          baseUrl: provider.baseUrl,
          model: provider.model,
          providerId: provider.id,
          plain: true,
          messages,
        }
      : {
          baseUrl: settings.baseUrl || 'https://api.openai.com/v1',
          model: settings.model || 'gpt-4o-mini',
          plain: true,
          messages,
        };
    const outcome = await invoke<{ content: string; error: string | null }>('ai_complete', payload);

    if (outcome.error) {
      throw new Error(outcome.error);
    }

    return outcome.content;
  }

  /**
   * Lists models available from the provider if supported.
   */
  static async listModels(baseUrl?: string): Promise<string[]> {
    if (!isTauri()) {
      return [];
    }
    try {
      const provider = getAIProvider();
      if (provider) {
        return await invoke<string[]>('ai_list_models', {
          baseUrl: provider.baseUrl,
          providerId: provider.id,
        });
      }
      return await invoke<string[]>('ai_list_models', {
        baseUrl: baseUrl || 'https://api.openai.com/v1',
      });
    } catch {
      return [];
    }
  }

  static async probeModels(
    baseUrl: string,
    models: string[],
    samples = 2,
  ): Promise<ModelLatency[]> {
    if (!isTauri()) return [];
    try {
      const provider = getAIProvider();
      if (provider) {
        return await probeProviderModels(provider.id, models, samples);
      }
      const url = baseUrl.trim() || 'https://api.openai.com/v1';
      return await probeBaseModels(url, models, samples);
    } catch {
      return [];
    }
  }
}
