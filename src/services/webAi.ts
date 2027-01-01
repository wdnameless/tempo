// src/services/webAi.ts
// Hybrid embedded Web AI subscriptions (Tauri v2 child WebView inside Chat)
// + local OpenAI-compatible gateway auto-discovery (CLIProxyAPI, 9Router, OmniRoute, Ollama, LM Studio).

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';

export interface WebAiService {
  id: string;
  name: string;
  url: string;
  subtitleRu: string;
  subtitleEn: string;
  custom?: boolean;
}

export interface DiscoveredLocalGateway {
  name: string;
  baseUrl: string;
  models: string[];
}

export const DEFAULT_WEB_AI_SERVICES: WebAiService[] = [
  {
    id: 'gemini',
    name: 'Gemini',
    url: 'https://gemini.google.com/app',
    subtitleRu: 'Gemini Pro · Deep Research · Gems',
    subtitleEn: 'Gemini Pro · Deep Research · Gems',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    url: 'https://chatgpt.com',
    subtitleRu: 'ChatGPT Plus · Search · Canvas',
    subtitleEn: 'ChatGPT Plus · Search · Canvas',
  },
  {
    id: 'claude',
    name: 'Claude',
    url: 'https://claude.ai/new',
    subtitleRu: 'Claude Pro · Artifacts · Projects',
    subtitleEn: 'Claude Pro · Artifacts · Projects',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    url: 'https://www.perplexity.ai',
    subtitleRu: 'Pro Search · Исследования',
    subtitleEn: 'Pro Search · Research',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    url: 'https://chat.deepseek.com',
    subtitleRu: 'DeepSeek V3 / R1',
    subtitleEn: 'DeepSeek V3 / R1',
  },
  {
    id: 'notebooklm',
    name: 'NotebookLM',
    url: 'https://notebooklm.google.com',
    subtitleRu: 'Источники и разбор видео',
    subtitleEn: 'Sources & Audio Overviews',
  },
];

const CUSTOM_KEY = 'tempo_web_ai_custom_v1';

export function loadWebAiServices(): WebAiService[] {
  if (typeof localStorage === 'undefined') return DEFAULT_WEB_AI_SERVICES;
  try {
    const raw = localStorage.getItem(CUSTOM_KEY);
    if (!raw) return DEFAULT_WEB_AI_SERVICES;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? [...DEFAULT_WEB_AI_SERVICES, ...parsed] : DEFAULT_WEB_AI_SERVICES;
  } catch {
    return DEFAULT_WEB_AI_SERVICES;
  }
}

export async function embedShowWebAi(
  id: string,
  url: string,
  bounds: { x: number; y: number; width: number; height: number },
): Promise<void> {
  if (!isTauri()) return;
  await invoke('web_ai_embed_show', {
    id,
    url,
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  });
}

export async function embedUpdateWebAiBounds(
  id: string,
  bounds: { x: number; y: number; width: number; height: number },
): Promise<void> {
  if (!isTauri()) return;
  await invoke('web_ai_embed_bounds', {
    id,
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  });
}

export async function embedHideAllWebAi(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke('web_ai_embed_hide_all');
  } catch {
    // ignore outside Tauri or during shutdown
  }
}

export async function embedReloadWebAi(id: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('web_ai_embed_reload', { id });
}

export async function openWebAiPopout(service: WebAiService, alwaysOnTop = false): Promise<void> {
  if (!isTauri()) {
    window.open(service.url, '_blank', 'noopener,noreferrer');
    return;
  }
  await invoke('web_ai_open', {
    id: service.id,
    title: `${service.name} — Tempo`,
    url: service.url,
    alwaysOnTop,
  });
}

export async function discoverLocalGateways(): Promise<DiscoveredLocalGateway[]> {
  if (!isTauri()) return [];
  try {
    const res = await invoke<DiscoveredLocalGateway[]>('providers_discover_local');
    return Array.isArray(res) ? res : [];
  } catch {
    return [];
  }
}
