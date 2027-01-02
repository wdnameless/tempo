// src/services/subscriptionBridge.ts
// Typed IPC client for Tempo's Native Subscription Bridge (Paseo-style OAuth CLI + CLIProxyAPI / Web2API).

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';

export interface CliRunnerStatus {
  id: string;
  modelId: string;
  name: string;
  providerLabel: string;
  binary: string;
  installed: boolean;
  version?: string | null;
  loginCommand: string;
}

export interface BridgeGatewayInput {
  id: string;
  name: string;
  kind: 'cliproxyapi' | 'gemini_web2api' | 'chatgpt_web2api' | 'omniroute' | 'custom' | string;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
}

export interface GatewayStatus {
  id: string;
  name: string;
  kind: string;
  baseUrl: string;
  enabled: boolean;
  hasKey: boolean;
  online: boolean;
  modelCount: number;
  models: string[];
}

export interface SubscriptionBridgeStatus {
  running: boolean;
  port?: number | null;
  baseUrl?: string | null;
  clis: CliRunnerStatus[];
  gateways: GatewayStatus[];
  syncedProviderId?: string | null;
}

export interface BridgeTestResult {
  ok: boolean;
  model: string;
  reply: string;
  latencyMs: number;
  error?: string | null;
}

export interface BridgeGatewayPreset {
  id: string;
  name: string;
  kind: BridgeGatewayInput['kind'];
  baseUrl: string;
  hintRu: string;
  hintEn: string;
}

export const BRIDGE_GATEWAY_PRESETS: BridgeGatewayPreset[] = [
  {
    id: 'cliproxyapi',
    name: 'CLIProxyAPI',
    kind: 'cliproxyapi',
    baseUrl: 'http://127.0.0.1:8317/v1',
    hintRu: 'OAuth-прокси для Claude Pro, ChatGPT Plus, Gemini, Antigravity',
    hintEn: 'OAuth proxy for Claude Pro, ChatGPT Plus, Gemini, Antigravity',
  },
  {
    id: 'gemini_web2api',
    name: 'Gemini Web2API',
    kind: 'gemini_web2api',
    baseUrl: 'http://127.0.0.1:8000/v1',
    hintRu: 'gemini-web2api-go / gemini-web-to-api (веб-подписка Gemini Pro)',
    hintEn: 'gemini-web2api-go / gemini-web-to-api (Gemini Pro web session)',
  },
  {
    id: 'chatgpt_web2api',
    name: 'ChatGPT Web2API',
    kind: 'chatgpt_web2api',
    baseUrl: 'http://127.0.0.1:8001/v1',
    hintRu: 'ChatGPT-Web2API / gpt-web-gateway (веб-сессия ChatGPT Plus)',
    hintEn: 'ChatGPT-Web2API / gpt-web-gateway (ChatGPT Plus web session)',
  },
  {
    id: 'omniroute',
    name: 'OmniRoute / 9Router',
    kind: 'omniroute',
    baseUrl: 'http://127.0.0.1:20128/v1',
    hintRu: 'Локальный роутер подписок и бесплатных провайдеров',
    hintEn: 'Local multi-provider subscription & free-tier router',
  },
];

export async function getSubscriptionBridgeStatus(): Promise<SubscriptionBridgeStatus> {
  if (!isTauri()) {
    return {
      running: false,
      port: null,
      baseUrl: null,
      clis: [],
      gateways: [],
      syncedProviderId: null,
    };
  }
  return invoke<SubscriptionBridgeStatus>('subscription_bridge_status');
}

export async function saveBridgeGateway(
  gateway: BridgeGatewayInput,
): Promise<SubscriptionBridgeStatus> {
  return invoke<SubscriptionBridgeStatus>('subscription_bridge_save_gateway', { gateway });
}

export async function removeBridgeGateway(id: string): Promise<SubscriptionBridgeStatus> {
  return invoke<SubscriptionBridgeStatus>('subscription_bridge_remove_gateway', { id });
}

export async function syncBridgeProviderToTempo(): Promise<{
  id: string;
  name: string;
  baseUrl: string;
  model: string;
}> {
  return invoke('subscription_bridge_sync_provider');
}

export async function launchCliOAuthLogin(cliId: string): Promise<string> {
  return invoke<string>('subscription_bridge_login_cli', { cliId });
}

export async function testBridgeModel(model: string): Promise<BridgeTestResult> {
  return invoke<BridgeTestResult>('subscription_bridge_test_model', { model });
}
