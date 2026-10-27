// src/services/liveSettings.ts
// Settings management and persistence for Gemini Live voice session.

import { invoke } from '@tauri-apps/api/core';
import { getPref, setPref, subscribePrefs } from './settings';
import { isTauri } from './platform';

export interface LiveSettings {
  model: string; // 'gemini-3.1-flash-live-preview'
  voice: string; // 'Puck'
  language: string; // 'ru-RU'
  hotkey: string; // accelerator, default 'Ctrl+Alt+Space'
  visionDefault: 'off' | 'once' | 'continuous';
  /** Agent playback gain, 0 = mute, 1 = unity, max 1.5. */
  agentVolume: number;
  /** What the agent may touch: ask (confirm Hermes), apps (allow-list only), full. */
  accessLevel: 'ask' | 'apps' | 'full';
  /** Silence (ms) after TurnComplete before the model turn seals. */
  endpointingMs: number;
  /** Barge-in source: server signal only, or also local mic onset. */
  interruptionMode: 'server' | 'local';
}

export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  model: 'gemini-3.1-flash-live-preview',
  voice: 'Puck',
  language: 'ru-RU',
  hotkey: 'Ctrl+Alt+Space',
  visionDefault: 'off',
  agentVolume: 1,
  accessLevel: 'ask',
  endpointingMs: 800,
  interruptionMode: 'server',
};

const FIELD_TO_PREF: Record<keyof LiveSettings, string> = {
  model: 'tempo_live_model',
  voice: 'tempo_live_voice',
  language: 'tempo_live_language',
  hotkey: 'tempo_live_hotkey',
  visionDefault: 'tempo_live_vision_default',
  agentVolume: 'tempo_live_agent_volume',
  accessLevel: 'tempo_live_access_level',
  endpointingMs: 'tempo_live_endpointing_ms',
  interruptionMode: 'tempo_live_interruption_mode',
};

/** Live models offered in Settings and in the Live panel. Single source. */
export const LIVE_MODELS: readonly string[] = ['gemini-3.1-flash-live-preview', 'gemini-3.8-live'];

/** Live voices offered in Settings and in the Live panel. Single source. */
export const LIVE_VOICES: readonly string[] = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede'];

function parseVolume(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.min(1.5, n)) : fallback;
}

function parseString(val: unknown, fallback: string): string {
  if (typeof val === 'string' && val.trim().length > 0) {
    return val.trim();
  }
  return fallback;
}

function parseVisionDefault(val: unknown, fallback: LiveSettings['visionDefault']): LiveSettings['visionDefault'] {
  if (val === 'off' || val === 'once' || val === 'continuous') {
    return val;
  }
  return fallback;
}

function parseAccessLevel(val: unknown, fallback: LiveSettings['accessLevel']): LiveSettings['accessLevel'] {
  if (val === 'ask' || val === 'apps' || val === 'full') {
    return val;
  }
  return fallback;
}

function parseEndpointingMs(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.min(5000, Math.round(n))) : fallback;
}

function parseInterruptionMode(
  val: unknown,
  fallback: LiveSettings['interruptionMode'],
): LiveSettings['interruptionMode'] {
  if (val === 'server' || val === 'local') {
    return val;
  }
  return fallback;
}

export function loadLiveSettings(): LiveSettings {
  return {
    model: parseString(getPref(FIELD_TO_PREF.model, DEFAULT_LIVE_SETTINGS.model), DEFAULT_LIVE_SETTINGS.model),
    voice: parseString(getPref(FIELD_TO_PREF.voice, DEFAULT_LIVE_SETTINGS.voice), DEFAULT_LIVE_SETTINGS.voice),
    language: parseString(
      getPref(FIELD_TO_PREF.language, DEFAULT_LIVE_SETTINGS.language),
      DEFAULT_LIVE_SETTINGS.language,
    ),
    hotkey: parseString(getPref(FIELD_TO_PREF.hotkey, DEFAULT_LIVE_SETTINGS.hotkey), DEFAULT_LIVE_SETTINGS.hotkey),
    visionDefault: parseVisionDefault(
      getPref(FIELD_TO_PREF.visionDefault, DEFAULT_LIVE_SETTINGS.visionDefault),
      DEFAULT_LIVE_SETTINGS.visionDefault,
    ),
    agentVolume: parseVolume(
      getPref(FIELD_TO_PREF.agentVolume, DEFAULT_LIVE_SETTINGS.agentVolume),
      DEFAULT_LIVE_SETTINGS.agentVolume,
    ),
    accessLevel: parseAccessLevel(
      getPref(FIELD_TO_PREF.accessLevel, DEFAULT_LIVE_SETTINGS.accessLevel),
      DEFAULT_LIVE_SETTINGS.accessLevel,
    ),
    endpointingMs: parseEndpointingMs(
      getPref(FIELD_TO_PREF.endpointingMs, DEFAULT_LIVE_SETTINGS.endpointingMs),
      DEFAULT_LIVE_SETTINGS.endpointingMs,
    ),
    interruptionMode: parseInterruptionMode(
      getPref(FIELD_TO_PREF.interruptionMode, DEFAULT_LIVE_SETTINGS.interruptionMode),
      DEFAULT_LIVE_SETTINGS.interruptionMode,
    ),
  };
}

export async function saveLiveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings> {
  const current = loadLiveSettings();
  const merged: LiveSettings = {
    model: patch.model !== undefined ? parseString(patch.model, current.model) : current.model,
    voice: patch.voice !== undefined ? parseString(patch.voice, current.voice) : current.voice,
    language: patch.language !== undefined ? parseString(patch.language, current.language) : current.language,
    hotkey: patch.hotkey !== undefined ? parseString(patch.hotkey, current.hotkey) : current.hotkey,
    visionDefault:
      patch.visionDefault !== undefined
        ? parseVisionDefault(patch.visionDefault, current.visionDefault)
        : current.visionDefault,
    agentVolume:
      patch.agentVolume !== undefined ? parseVolume(patch.agentVolume, current.agentVolume) : current.agentVolume,
    accessLevel:
      patch.accessLevel !== undefined ? parseAccessLevel(patch.accessLevel, current.accessLevel) : current.accessLevel,
    endpointingMs:
      patch.endpointingMs !== undefined
        ? parseEndpointingMs(patch.endpointingMs, current.endpointingMs)
        : current.endpointingMs,
    interruptionMode:
      patch.interruptionMode !== undefined
        ? parseInterruptionMode(patch.interruptionMode, current.interruptionMode)
        : current.interruptionMode,
  };

  let result = merged;
  if (isTauri()) {
    try {
      result = await invoke<LiveSettings>('live_settings_set', { patch });
    } catch {
      // In tests or offline dev, fallback to local merged settings
    }
  }

  await Promise.all([
    setPref(FIELD_TO_PREF.model, result.model),
    setPref(FIELD_TO_PREF.voice, result.voice),
    setPref(FIELD_TO_PREF.language, result.language),
    setPref(FIELD_TO_PREF.hotkey, result.hotkey),
    setPref(FIELD_TO_PREF.visionDefault, result.visionDefault),
    setPref(FIELD_TO_PREF.agentVolume, result.agentVolume),
    setPref(FIELD_TO_PREF.accessLevel, result.accessLevel),
  ]);


  return result;
}

export function subscribeLiveSettings(cb: (s: LiveSettings) => void): () => void {
  return subscribePrefs((key) => {
    if (key.startsWith('tempo_live_')) {
      cb(loadLiveSettings());
    }
  });
}
