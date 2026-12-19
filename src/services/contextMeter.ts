// src/services/contextMeter.ts
// Model context-window catalog and token fill estimators for both Regular Chat and Live Voice.

import type { LiveTelemetrySnapshot, LiveTurn } from './liveVoice';

export type ContextLevel = 'normal' | 'warning' | 'critical';
export type ContextSource = 'exact' | 'estimated';

export interface ContextUsageSnapshot {
  usedTokens: number;
  maxTokens: number;
  /** Clamped 0..100 fill percentage (rounded to 1 decimal place). */
  percent: number;
  level: ContextLevel;
  source: ContextSource;
  overflow?: boolean;
  promptTokens?: number;
  responseTokens?: number;
  peakTokens?: number;
  compressionCount?: number;
  messageCount?: number;
}

const DEFAULT_LIVE_WINDOW = 128_000;
const DEFAULT_CHAT_WINDOW = 128_000;
const TOKENS_PER_LIVE_FRAME = 512;
const LIVE_SYSTEM_AND_TOOLS_OVERHEAD = 3_200;
const LOCAL_STT_SYSTEM_OVERHEAD = 900;
const CHAT_SYSTEM_OVERHEAD = 1_200;

/**
 * Resolves the context window limit (in tokens) for a model identifier.
 * Live sessions use Gemini Live's 128k sliding context window by default.
 */
export function resolveModelContextLimit(
  model: string,
  mode: 'chat' | 'live' = 'chat',
  explicitLimit?: number,
): number {
  if (typeof explicitLimit === 'number' && Number.isFinite(explicitLimit) && explicitLimit > 0) {
    return Math.round(explicitLimit);
  }
  const raw = (model || '').trim().toLowerCase();
  const normalized = raw.replace(/^models\//, '').replace(/^[a-z0-9_-]+\//, '');

  if (mode === 'live') {
    if (normalized.includes('gemini-4')) {
      return 1_048_576;
    }
    if (normalized.includes('gemini-live') || normalized.includes('flash-live') || normalized.includes('native-audio')) {
      return DEFAULT_LIVE_WINDOW;
    }
    return DEFAULT_LIVE_WINDOW;
  }

  if (!normalized) return DEFAULT_CHAT_WINDOW;

  // Google Gemini chat/reasoning families (1M context)
  if (
    normalized.includes('gemini-1.5') ||
    normalized.includes('gemini-2.') ||
    normalized.includes('gemini-3.') ||
    normalized.includes('gemini-4.') ||
    normalized.includes('gemini-pro') ||
    normalized.includes('gemini-flash')
  ) {
    return 1_048_576;
  }

  // Anthropic Claude 3 / 3.5 / 3.7 / 4 families
  if (normalized.includes('claude')) {
    return 200_000;
  }

  // OpenAI families
  if (normalized.includes('gpt-4.1')) {
    return 1_000_000;
  }
  if (normalized.includes('gpt-5')) {
    return 400_000;
  }
  if (
    normalized.startsWith('o1') ||
    normalized.startsWith('o3') ||
    normalized.startsWith('o4') ||
    normalized.includes('-o1') ||
    normalized.includes('-o3') ||
    normalized.includes('-o4')
  ) {
    return 200_000;
  }
  if (normalized.includes('gpt-4o') || normalized.includes('gpt-4-turbo')) {
    return 128_000;
  }
  if (normalized.includes('gpt-4')) {
    return 8_192;
  }
  if (normalized.includes('gpt-3.5')) {
    return 16_385;
  }

  // Open-weight & local models
  if (
    normalized.includes('deepseek') ||
    normalized.includes('qwen2.5') ||
    normalized.includes('qwen3') ||
    normalized.includes('llama-3.1') ||
    normalized.includes('llama-3.2') ||
    normalized.includes('llama-3.3') ||
    normalized.includes('llama3.1') ||
    normalized.includes('llama3.2') ||
    normalized.includes('llama3.3') ||
    normalized.includes('llama-4') ||
    normalized.includes('mistral-large')
  ) {
    return 128_000;
  }
  if (normalized.includes('qwen') || normalized.includes('mistral') || normalized.includes('gemma') || normalized.includes('phi')) {
    return 32_768;
  }

  return DEFAULT_CHAT_WINDOW;
}

/**
 * Estimates BPE token count for mixed Latin / Cyrillic / CJK text.
 * Cyrillic typically tokenizes denser (~2.6 chars/token) than English (~4 chars/token).
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let latinChars = 0;
  let cyrillicChars = 0;
  let cjkChars = 0;
  let otherChars = 0;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39)) {
      latinChars += 1;
    } else if (code >= 0x0400 && code <= 0x04ff) {
      cyrillicChars += 1;
    } else if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkChars += 1;
    } else {
      otherChars += 1;
    }
  }

  const estimate =
    latinChars / 4.0 +
    cyrillicChars / 2.6 +
    cjkChars / 1.5 +
    otherChars / 3.5;

  return Math.max(1, Math.ceil(estimate));
}

export function resolveContextLevel(percent: number): ContextLevel {
  if (percent >= 90) return 'critical';
  if (percent >= 70) return 'warning';
  return 'normal';
}

export function buildContextSnapshot(
  usedTokens: number,
  maxTokens: number,
  source: ContextSource,
  extra?: Partial<
    Pick<
      ContextUsageSnapshot,
      'promptTokens' | 'responseTokens' | 'peakTokens' | 'compressionCount' | 'messageCount'
    >
  >,
): ContextUsageSnapshot {
  const safeMax = Math.max(1, Math.round(maxTokens));
  const safeUsed = Math.max(0, Math.round(usedTokens));
  const rawPct = (safeUsed / safeMax) * 100;
  const percent = Math.min(100, Math.round(rawPct * 10) / 10);
  return {
    usedTokens: safeUsed,
    maxTokens: safeMax,
    percent,
    level: resolveContextLevel(percent),
    source,
    overflow: safeUsed > safeMax,
    ...extra,
  };
}

export function estimateChatContextUsage(params: {
  messages: Array<{ text: string }>;
  draftText?: string;
  model: string;
  systemOverheadTokens?: number;
}): ContextUsageSnapshot {
  const maxTokens = resolveModelContextLimit(params.model, 'chat');
  const draft = (params.draftText ?? '').trim();
  const hasContent = params.messages.length > 0 || draft.length > 0;
  const baseOverhead = hasContent ? (params.systemOverheadTokens ?? CHAT_SYSTEM_OVERHEAD) : 0;

  let msgTokens = 0;
  for (const m of params.messages) {
    msgTokens += estimateTextTokens(m.text) + 4;
  }
  const draftTokens = draft ? estimateTextTokens(draft) + 4 : 0;

  return buildContextSnapshot(baseOverhead + msgTokens + draftTokens, maxTokens, 'estimated', {
    messageCount: params.messages.length,
  });
}

export function estimateLiveContextUsage(params: {
  model: string;
  executorModel?: string;
  voiceTransport?: 'gemini_live' | 'local_stt';
  explicitLimit?: number;
  telemetry: LiveTelemetrySnapshot | null;
  transcripts: LiveTurn[];
  draftText?: string;
  isLive: boolean;
}): ContextUsageSnapshot {
  const isLocalStt = params.voiceTransport === 'local_stt';
  const effectiveModel = isLocalStt ? (params.executorModel || params.model) : params.model;
  const catalogLimit =
    params.explicitLimit && params.explicitLimit > 0
      ? params.explicitLimit
      : !isLocalStt && params.telemetry?.contextWindowTokens && params.telemetry.contextWindowTokens > 0
        ? params.telemetry.contextWindowTokens
        : undefined;
  const maxTokens = resolveModelContextLimit(
    effectiveModel,
    isLocalStt ? 'chat' : 'live',
    catalogLimit,
  );

  // Prefer real server-reported prompt occupancy from Gemini Live `usageMetadata`.
  const exactContext = params.telemetry?.contextTokens ?? 0;
  if (!isLocalStt && exactContext > 0) {
    const draftTokens = params.draftText?.trim() ? estimateTextTokens(params.draftText.trim()) : 0;
    return buildContextSnapshot(exactContext + draftTokens, maxTokens, 'exact', {
      promptTokens: params.telemetry?.promptTokens,
      responseTokens: params.telemetry?.responseTokens,
      peakTokens: params.telemetry?.peakContextTokens,
      compressionCount: params.telemetry?.compressionCount,
      messageCount: params.transcripts.length,
    });
  }

  const draft = (params.draftText ?? '').trim();
  const framesSent = params.telemetry?.framesSent ?? 0;
  const hasAny = params.isLive || params.transcripts.length > 0 || draft.length > 0 || framesSent > 0;
  const overhead = hasAny ? (isLocalStt ? LOCAL_STT_SYSTEM_OVERHEAD : LIVE_SYSTEM_AND_TOOLS_OVERHEAD) : 0;

  let turnTokens = 0;
  for (const turn of params.transcripts) {
    turnTokens += estimateTextTokens(turn.text) + 6;
  }
  const frameTokens = framesSent * TOKENS_PER_LIVE_FRAME;
  const draftTokens = draft ? estimateTextTokens(draft) + 4 : 0;

  return buildContextSnapshot(overhead + turnTokens + frameTokens + draftTokens, maxTokens, 'estimated', {
    messageCount: params.transcripts.length,
  });
}

export function formatTokenCount(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? Math.round(m) : m.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return String(n);
}
