// src/services/liveSettings.ts
// Settings management and persistence for Gemini Live voice session.

import { invoke } from '@tauri-apps/api/core';
import { getPref, setPref, subscribePrefs } from './settings';
import { isTauri } from './platform';

/** One user-configured MCP sidecar. No defaults: empty fleet = no servers. */
export interface McpServerConfig {
  name: string;
  program: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  readOnlyTools?: string[];
}

export interface LiveSettings {
  model: string; // 'gemini-3.1-flash-live-preview'
  voice: string; // 'Puck'
  language: string; // 'ru-RU'
  /** Explicit user-configured MCP servers, sent to the backend as `mcpServers`. */
  mcpServers: McpServerConfig[];
  /** Agent playback gain, 0 = mute, 1 = unity, max 1.5. */
  agentVolume: number;
  /** What the agent may touch: ask (confirm Hermes), apps (allow-list only), full. */
  accessLevel: 'ask' | 'apps' | 'full';
  /** Silence (ms) after TurnComplete before the model turn seals. */
  endpointingMs: number;
  /** Barge-in source: server signal only, or also local mic onset. */
  interruptionMode: 'server' | 'local';
  /** Persist Live conversation sessions between calls. */
  saveSessions: boolean;
  /** Auto-prune saved sessions older than N days (0 = never). */
  autoCleanupDays: number;
  /** Cap on stored Live sessions (oldest pruned first). */
  maxSavedSessions: number;
  /** Inject summary/recent turns from previous session into new Gemini Live calls. */
  injectPreviousContext: boolean;
}

export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  model: 'gemini-3.1-flash-live-preview',
  voice: 'Puck',
  language: 'ru-RU',
  mcpServers: [],
  agentVolume: 1,
  accessLevel: 'ask',
  endpointingMs: 800,
  interruptionMode: 'server',
  saveSessions: true,
  autoCleanupDays: 30,
  maxSavedSessions: 30,
  injectPreviousContext: true,
};

const FIELD_TO_PREF: Record<keyof LiveSettings, string> = {
  model: 'tempo_live_model',
  voice: 'tempo_live_voice',
  language: 'tempo_live_language',
  mcpServers: 'tempo_live_mcp_servers',
  agentVolume: 'tempo_live_agent_volume',
  accessLevel: 'tempo_live_access_level',
  endpointingMs: 'tempo_live_endpointing_ms',
  interruptionMode: 'tempo_live_interruption_mode',
  saveSessions: 'tempo_live_save_sessions',
  autoCleanupDays: 'tempo_live_auto_cleanup_days',
  maxSavedSessions: 'tempo_live_max_saved_sessions',
  injectPreviousContext: 'tempo_live_inject_previous_context',
};

/** Full prebuilt voice library for Gemini 2.5/3.x Live models (30 voices).
 * Gemini 4 Live has 2000+ voices — any name is accepted, the UI also takes
 * a custom value so new voices work without an app update. */
export const LIVE_VOICES: readonly string[] = [
  'Achernar', 'Achird', 'Algenib', 'Algieba', 'Alnilam', 'Aoede',
  'Autonoe', 'Callirrhoe', 'Charon', 'Despina', 'Enceladus', 'Erinome',
  'Fenrir', 'Gacrux', 'Iapetus', 'Kore', 'Laomedeia', 'Leda',
  'Orus', 'Puck', 'Pulcherrima', 'Rasalgethi', 'Sadachbia', 'Sadaltager',
  'Schedar', 'Sulafat', 'Umbriel', 'Vindemiatrix', 'Zephyr', 'Zubenelgenubi',
];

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

/** Drops incomplete entries and duplicate names; never invents a server. */
export function parseMcpServers(val: unknown, fallback: McpServerConfig[]): McpServerConfig[] {
  if (!Array.isArray(val)) return fallback;
  const seen = new Set<string>();
  const out: McpServerConfig[] = [];
  for (const entry of val) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name.trim() : '';
    const program = typeof e.program === 'string' ? e.program.trim() : '';
    if (!name || !program || seen.has(name)) continue;
    seen.add(name);
    const args = Array.isArray(e.args) ? e.args.filter((a): a is string => typeof a === 'string') : [];
    const item: McpServerConfig = { name, program, args };
    if (typeof e.cwd === 'string' && e.cwd.trim().length > 0) {
      item.cwd = e.cwd.trim();
    }
    if (e.env && typeof e.env === 'object' && !Array.isArray(e.env)) {
      const envEntries: Record<string, string> = {};
      for (const [k, v] of Object.entries(e.env as Record<string, unknown>)) {
        if (k.trim() && typeof v === 'string') {
          envEntries[k.trim()] = v;
        }
      }
      if (Object.keys(envEntries).length > 0) {
        item.env = envEntries;
      }
    }
    const rawRo = e.readOnlyTools ?? e.read_only_tools;
    if (Array.isArray(rawRo)) {
      const ro = rawRo
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      if (ro.length > 0) {
        item.readOnlyTools = ro;
      }
    }
    out.push(item);
  }
  return out;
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

function parseBoolean(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function parseCleanupDays(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.min(365, Math.round(n))) : fallback;
}

function parseMaxSessions(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(5, Math.min(100, Math.round(n))) : fallback;
}

export function loadLiveSettings(): LiveSettings {
  return {
    model: parseString(getPref(FIELD_TO_PREF.model, DEFAULT_LIVE_SETTINGS.model), DEFAULT_LIVE_SETTINGS.model),
    voice: parseString(getPref(FIELD_TO_PREF.voice, DEFAULT_LIVE_SETTINGS.voice), DEFAULT_LIVE_SETTINGS.voice),
    language: parseString(
      getPref(FIELD_TO_PREF.language, DEFAULT_LIVE_SETTINGS.language),
      DEFAULT_LIVE_SETTINGS.language,
    ),
    mcpServers: parseMcpServers(
      getPref(FIELD_TO_PREF.mcpServers, DEFAULT_LIVE_SETTINGS.mcpServers),
      DEFAULT_LIVE_SETTINGS.mcpServers,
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
    saveSessions: parseBoolean(
      getPref(FIELD_TO_PREF.saveSessions, DEFAULT_LIVE_SETTINGS.saveSessions),
      DEFAULT_LIVE_SETTINGS.saveSessions,
    ),
    autoCleanupDays: parseCleanupDays(
      getPref(FIELD_TO_PREF.autoCleanupDays, DEFAULT_LIVE_SETTINGS.autoCleanupDays),
      DEFAULT_LIVE_SETTINGS.autoCleanupDays,
    ),
    maxSavedSessions: parseMaxSessions(
      getPref(FIELD_TO_PREF.maxSavedSessions, DEFAULT_LIVE_SETTINGS.maxSavedSessions),
      DEFAULT_LIVE_SETTINGS.maxSavedSessions,
    ),
    injectPreviousContext: parseBoolean(
      getPref(FIELD_TO_PREF.injectPreviousContext, DEFAULT_LIVE_SETTINGS.injectPreviousContext),
      DEFAULT_LIVE_SETTINGS.injectPreviousContext,
    ),
  };
}

export async function saveLiveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings> {
  const current = loadLiveSettings();
  const merged: LiveSettings = {
    model: patch.model !== undefined ? parseString(patch.model, current.model) : current.model,
    voice: patch.voice !== undefined ? parseString(patch.voice, current.voice) : current.voice,
    language: patch.language !== undefined ? parseString(patch.language, current.language) : current.language,
    mcpServers:
      patch.mcpServers !== undefined
        ? parseMcpServers(patch.mcpServers, current.mcpServers)
        : current.mcpServers,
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
    saveSessions:
      patch.saveSessions !== undefined ? parseBoolean(patch.saveSessions, current.saveSessions) : current.saveSessions,
    autoCleanupDays:
      patch.autoCleanupDays !== undefined
        ? parseCleanupDays(patch.autoCleanupDays, current.autoCleanupDays)
        : current.autoCleanupDays,
    maxSavedSessions:
      patch.maxSavedSessions !== undefined
        ? parseMaxSessions(patch.maxSavedSessions, current.maxSavedSessions)
        : current.maxSavedSessions,
    injectPreviousContext:
      patch.injectPreviousContext !== undefined
        ? parseBoolean(patch.injectPreviousContext, current.injectPreviousContext)
        : current.injectPreviousContext,
  };

  // Backend owns `volume` (not `agentVolume`) and rejects `mcpServers` while
  // a session is active. Forward only normalized backend patch fields, and persist
  // only after a successful save — never local prefs the backend refused.
  const backendPatch: Partial<LiveSettings> = {};
  if (patch.model !== undefined) backendPatch.model = merged.model;
  if (patch.voice !== undefined) backendPatch.voice = merged.voice;
  if (patch.language !== undefined) backendPatch.language = merged.language;
  if (patch.mcpServers !== undefined) backendPatch.mcpServers = merged.mcpServers;
  if (patch.agentVolume !== undefined) backendPatch.agentVolume = merged.agentVolume;
  if (patch.accessLevel !== undefined) backendPatch.accessLevel = merged.accessLevel;
  if (patch.endpointingMs !== undefined) backendPatch.endpointingMs = merged.endpointingMs;
  if (patch.interruptionMode !== undefined) backendPatch.interruptionMode = merged.interruptionMode;

  let result = merged;
  let invokeFailed = false;
  if (isTauri() && Object.keys(backendPatch).length > 0) {
    try {
      const back = await invoke<Record<string, unknown>>('live_settings_set', { patch: backendPatch });
      if (back && typeof back === 'object') {
        result = {
          ...merged,
          model: parseString(back.model, merged.model),
          voice: parseString(back.voice, merged.voice),
          language: parseString(back.language, merged.language),
          mcpServers: parseMcpServers(back.mcpServers, merged.mcpServers),
          // Backend ignores agentVolume patches; gain goes via live_set_volume.
          agentVolume:
            patch.agentVolume !== undefined
              ? merged.agentVolume
              : parseVolume(back.volume ?? back.agentVolume, merged.agentVolume),
          accessLevel: parseAccessLevel(back.accessLevel, merged.accessLevel),
          endpointingMs: parseEndpointingMs(back.endpointingMs, merged.endpointingMs),
          interruptionMode: parseInterruptionMode(back.interruptionMode, merged.interruptionMode),
        };
      }
    } catch (err) {
      invokeFailed = true;
      if (patch.mcpServers !== undefined) throw err;
    }
  }

  if (!invokeFailed) {
    await Promise.all([
      setPref(FIELD_TO_PREF.model, result.model),
      setPref(FIELD_TO_PREF.voice, result.voice),
      setPref(FIELD_TO_PREF.language, result.language),
      setPref(FIELD_TO_PREF.mcpServers, result.mcpServers),
      setPref(FIELD_TO_PREF.agentVolume, result.agentVolume),
      setPref(FIELD_TO_PREF.accessLevel, result.accessLevel),
      setPref(FIELD_TO_PREF.endpointingMs, result.endpointingMs),
      setPref(FIELD_TO_PREF.interruptionMode, result.interruptionMode),
      setPref(FIELD_TO_PREF.saveSessions, result.saveSessions),
      setPref(FIELD_TO_PREF.autoCleanupDays, result.autoCleanupDays),
      setPref(FIELD_TO_PREF.maxSavedSessions, result.maxSavedSessions),
      setPref(FIELD_TO_PREF.injectPreviousContext, result.injectPreviousContext),
    ]);
  }

  return result;
}

/** Pushes persisted settings (incl. the MCP fleet) to the backend. Called on Live start. */
export async function pushLiveSettingsToBackend(): Promise<LiveSettings> {
  return saveLiveSettings(loadLiveSettings());
}

/**
 * Persists a backend-authored LiveSettings snapshot (e.g. emitted via
 * `live://config-updated` after autonomous `tempo_config_update` /
 * `tempo_mcp_register` / `tempo_mcp_remove`) into frontend prefs without
 * bouncing another `live_settings_set` IPC call back to Rust.
 */
export async function applyBackendLiveSettingsSnapshot(back: Record<string, unknown>): Promise<LiveSettings> {
  const current = loadLiveSettings();
  const next: LiveSettings = {
    ...current,
    model: parseString(back.model, current.model),
    voice: parseString(back.voice, current.voice),
    language: parseString(back.language, current.language),
    mcpServers: parseMcpServers(back.mcpServers ?? back.mcp_servers, current.mcpServers),
    agentVolume: parseVolume(back.volume ?? back.agentVolume, current.agentVolume),
    accessLevel: parseAccessLevel(back.accessLevel ?? back.access_level, current.accessLevel),
    endpointingMs: parseEndpointingMs(back.endpointingMs ?? back.endpointing_ms, current.endpointingMs),
    interruptionMode: parseInterruptionMode(
      back.interruptionMode ?? back.interruption_mode,
      current.interruptionMode,
    ),
  };

  await Promise.all([
    setPref(FIELD_TO_PREF.model, next.model),
    setPref(FIELD_TO_PREF.voice, next.voice),
    setPref(FIELD_TO_PREF.language, next.language),
    setPref(FIELD_TO_PREF.mcpServers, next.mcpServers),
    setPref(FIELD_TO_PREF.agentVolume, next.agentVolume),
    setPref(FIELD_TO_PREF.accessLevel, next.accessLevel),
    setPref(FIELD_TO_PREF.endpointingMs, next.endpointingMs),
    setPref(FIELD_TO_PREF.interruptionMode, next.interruptionMode),
  ]);

  return next;
}

export function subscribeLiveSettings(cb: (s: LiveSettings) => void): () => void {
  return subscribePrefs((key) => {
    if (key.startsWith('tempo_live_')) {
      cb(loadLiveSettings());
    }
  });
}
