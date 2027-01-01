// src/services/chatAgent.ts
// Client bridge for Tempo's universal Any-Model Chat Agent with dynamic tool discovery.

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './platform';

export type ChatAccessMode = 'read' | 'ask' | 'full';

export interface ChatAgentStep {
  tool: string;
  argsPreview: string;
  ok: boolean;
  summary: string;
}

export interface ChatAgentLiveStepEvent {
  runId: string;
  tool: string;
  status: 'running' | 'done' | 'error';
  summary: string;
}

export interface PendingChatToolCall {
  tool: string;
  arguments: Record<string, unknown>;
  reason: string;
}

export interface ChatAgentResponse {
  reply: string;
  steps: ChatAgentStep[];
  pendingAction: PendingChatToolCall | null;
  discoveredTools: string[];
  error: string | null;
}

const ACCESS_STORAGE_KEY = 'tempo_chat_access_mode_v1';

export function loadChatAccessMode(): ChatAccessMode {
  if (typeof localStorage === 'undefined') return 'ask';
  const raw = localStorage.getItem(ACCESS_STORAGE_KEY);
  if (raw === 'read' || raw === 'ask' || raw === 'full') return raw;
  return 'ask';
}

export function saveChatAccessMode(mode: ChatAccessMode): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(ACCESS_STORAGE_KEY, mode);
  }
}

/**
 * Decides whether a message should run through the Rust Any-Model Tool Agent
 * (YouTube analysis, web search, PC apps/shell, files, dynamic tool discovery)
 * instead of the local Tempo-only alarm/task/note compiler.
 */
export function shouldUseChatAgent(prompt: string, mode: ChatAccessMode): boolean {
  if (!isTauri()) return false;
  const lower = prompt.toLowerCase();

  // Keep local Tempo alarm/timer/note creation in AICompiler unless user asks for PC/web/YouTube tools
  const tempoLocalOnly =
    /(будильник|alarm|таймер|помодоро|pomodoro|заметк|note|список дел|задач|статистик)/i.test(lower) &&
    !/(https?:\/\/|youtube|youtu\.be|файл|папк|терминал|powershell|скрипт|браузер|окно|открой приложение|запусти|найди в интернете|поищи)/i.test(lower);
  if (tempoLocalOnly) return false;

  // Always use Agent for URLs, YouTube, web search, PC, files, or when Full access is active
  if (
    /https?:\/\/|youtube\.com|youtu\.be/i.test(lower) ||
    /(видео|ролик|ютуб|найди в интернете|поищи|github|репозитор|файл|папк|прочитай|запиши файл|открой|запусти|powershell|терминал|команд|громкост|окн|инструмент|tool|комп|пк)/i.test(
      lower,
    ) ||
    mode === 'full'
  ) {
    return true;
  }

  return false;
}

export async function runChatAgent(params: {
  runId: string;
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  accessLevel: ChatAccessMode;
  providerId?: string;
  baseUrl?: string;
  model?: string;
  approvedTool?: PendingChatToolCall | null;
}): Promise<ChatAgentResponse> {
  return invoke<ChatAgentResponse>('chat_agent_run', {
    runId: params.runId,
    prompt: params.prompt,
    history: params.history,
    accessLevel: params.accessLevel,
    providerId: params.providerId || null,
    baseUrl: params.baseUrl || null,
    model: params.model || null,
    approvedTool: params.approvedTool || null,
  });
}

export function listenChatAgentSteps(
  onStep: (ev: ChatAgentLiveStepEvent) => void,
): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listen<ChatAgentLiveStepEvent>('chat://agent-step', (e) => {
    if (!disposed && e.payload) onStep(e.payload);
  }).then((off) => {
    if (disposed) off();
    else unlisten = off;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}
