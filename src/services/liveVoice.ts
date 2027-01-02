// src/services/liveVoice.ts
// IPC client for Gemini Live voice session in Rust backend.

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './platform';
import { applyBackendLiveSettingsSnapshot, pushLiveSettingsToBackend } from './liveSettings';
import { buildPreviousSessionContext } from './liveSessions';
import { appendUserRule, buildUserRulesPromptBlock, syncUserRulesToBackend } from './userRules';

export type LiveState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'reconnecting' | 'paused' | 'error';
export type LiveErrorCode = 'no_key' | 'no_mic' | 'auth' | 'quota' | 'network' | 'protocol' | 'busy' | 'unknown';

export interface LiveTurn {
  id: string;
  role: 'user' | 'model';
  text: string;
  final: boolean;
  at: number;
}

/** One entry of the fetched Live catalog (`live_list_models`). */
export interface LiveModelOption {
  id: string;
  displayName?: string;
  inputTokenLimit?: number;
  /** Documented candidate added when the fetched catalog omitted it. */
  unconfirmed?: boolean;
}

/** One prebuilt voice of the fetched voice catalog (`live_list_voices`). */
export interface LiveVoiceOption {
  id: string;
  displayName: string;
  description?: string;
  languageCode?: string;
  accent?: string;
  gender?: string;
}

/** One attached display returned by `live_list_monitors`. */
export interface LiveMonitorInfo {
  id: number;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  isPrimary: boolean;
}

export interface LiveStatus {
  state: LiveState;
  model: string;
  vision: 'off' | 'once' | 'continuous';
  osArmed: boolean;
  sinceMs: number | null;
  error: { code: LiveErrorCode; message: string } | null;
  /** true, пока модель ждёт ввода, а сессия не вооружена: панель показывает кнопку вооружения. */
  awaitingArm: boolean;
}

export interface LiveConfirmRequest {
  id: string;
  kind: string;
  command: string;
  category?: string;
  reason?: string;
  describe?: string;
  alternatives?: string[];
}

export interface LiveToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** True for backend-handled tools (`os_*`, `task_runner`, `web_*`, `mcp_*`, etc.) so the webview tool host ignores them. */
  backendHandled?: boolean;
}

export interface LiveToolDoneEvent {
  id: string;
  ok: boolean;
  verified?: boolean;
  refusedTurnsLimitReached?: boolean;
}

/** Backend `live://job` payload: Hermes/MCP/Paseo background work progress. */
export type LiveJobKind = 'hermes' | 'mcp' | 'paseo' | 'shell';
export type LiveJobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface LiveJob {
  id: string;
  kind: LiveJobKind;
  label: string;
  status: LiveJobStatus;
  message?: string;
}

export interface LiveCursor {
  x: number;
  y: number;
  action: 'click' | 'double_click' | 'right_click' | 'move';
}

export interface LiveTakeoverEvent {
  ok: boolean;
  error: string;
  reason?: string;
  completedSteps?: number;
}

export interface LiveTelemetrySnapshot {
  framesSent: number;
  framesSkippedDedup: number;
  framesSkippedSpeechGate: number;
  fastCommandsHit: number;
  uiaHits: number;
  ocrHits: number;
  executorCalls: number;
  memoryRecalls: number;
  memoryRetains: number;
  promptTokens?: number;
  responseTokens?: number;
  contextTokens?: number;
  peakContextTokens?: number;
  compressionCount?: number;
  contextWindowTokens?: number;
  ambientFiltered?: number;
  estimatedSessionUsd: number;
  estimatedSavedUsd: number;
}

export interface LiveActionLogEvent {
  id: string;
  atMs: number;
  kind: string;
  label: string;
  detail: string;
  source: string;
  durationMs: number;
  ok: boolean;
}

export interface HindsightMemoryItem {
  text: string;
  memoryType?: string;
  score?: number;
}

export interface AdaptiveItem {
  id: string;
  category: 'style' | 'workflow' | 'correction' | 'tool' | 'fact' | string;
  text: string;
  hits: number;
  source: string;
  createdAt: number;
  updatedAt: number;
}

export type LocalCuaCapabilityTier =
  | 'cpu_only'
  | 'entry_gpu'
  | 'mid_gpu'
  | 'high_gpu'
  | 'enthusiast_gpu';

export type LocalCuaVerdict =
  | 'recommended'
  | 'compatible'
  | 'cpu_fallback'
  | 'insufficient_disk'
  | 'insufficient_memory';

export interface LocalCuaGpuInfo {
  name: string;
  vendor: string;
  backend: string;
  vramTotalMb: number;
  vramFreeMb: number;
  isDiscrete: boolean;
}

export interface LocalCuaHardwareProfile {
  os: string;
  arch: string;
  cpuCores: number;
  ramTotalMb: number;
  ramAvailableMb: number;
  diskFreeMb: number;
  gpus: LocalCuaGpuInfo[];
  bestGpuName: string | null;
  bestBackend: string;
  effectiveVramMb: number;
  capabilityTier: LocalCuaCapabilityTier;
}

export interface LocalCuaRuntimeStatus {
  ollamaInstalled: boolean;
  ollamaRunning: boolean;
  ollamaBinaryPath: string | null;
  ollamaInstalledModels: string[];
  lmstudioRunning: boolean;
  llamaServerRunning: boolean;
  activeEndpoint: string | null;
  ollamaDownloadUrl: string;
}

export interface LocalCuaModelStatus {
  id: string;
  ollamaTag: string;
  name: string;
  parameters: string;
  descriptionRu: string;
  minVramMb: number;
  recommendedVramMb: number;
  minRamMb: number;
  diskMb: number;
  supportsVision: boolean;
  supportsNoThink: boolean;
  isVirtualOsNative: boolean;
  installed: boolean;
  verdict: LocalCuaVerdict;
  verdictReasonRu: string;
  estimatedLatencyMs: number;
}

export interface LocalCuaProbeReport {
  hardware: LocalCuaHardwareProfile;
  runtime: LocalCuaRuntimeStatus;
  models: LocalCuaModelStatus[];
  recommendedModelId: string;
  recommendedRole: 'tier1_fast' | 'tier2_vision' | 'os_native_only' | string;
  summaryRu: string;
}

export interface LocalCuaProgressEvent {
  modelId: string;
  phase: 'runtime' | 'downloading' | 'verifying' | 'ready' | 'cancelled' | 'error' | string;
  status: string;
  completedBytes: number;
  totalBytes: number;
  percent: number;
  error: string | null;
}

export interface HfGgufModelOption {
  repoId: string;
  ollamaPullRef: string;
  quant: string;
  availableQuants: string[];
  hasMmproj: boolean;
  downloads: number;
  likes: number;
  estimatedParamsB: number;
  estimatedVramMb: number;
  estimatedDiskMb: number;
  installed: boolean;
  verdict: LocalCuaVerdict;
  verdictReasonRu: string;
}

export interface AdaptiveProfile {
  enabled: boolean;
  items: AdaptiveItem[];
  sessionsAnalyzed: number;
  correctionsLearned: number;
  lastLearnedAt?: number | null;
}

export interface HindsightStats {
  ok: boolean;
  bankId: string;
  baseUrl: string;
  raw: Record<string, unknown>;
}

export interface MemoryImportResult {
  ok: boolean;
  verified: boolean;
  provider: 'hindsight' | 'local_file' | 'custom' | 'none';
  source: string;
  baseUrl?: string;
  bankId?: string;
  localFilePath?: string;
  charsLoaded?: number;
  keyImported?: boolean;
  hasKey?: boolean;
  error?: string;
  detail: string;
}

export interface McpServerProbeResult {
  ok: boolean;
  name: string;
  latencyMs?: number;
  toolCount?: number;
  tools?: string[];
  error?: string;
}

export interface McpConfigImportResult {
  ok: boolean;
  source: string;
  importedCount: number;
  readyCount: number;
  servers: McpServerProbeResult[];
}

export interface LiveDoctorCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface LiveDoctorReport {
  ok: boolean;
  problems: number;
  checks: LiveDoctorCheck[];
}

export interface AmbientContextSnapshot {
  foregroundTitle?: string | null;
  foregroundProcess?: string | null;
  foregroundClass?: string | null;
  isTerminal: boolean;
  openWindows: string[];
  clipboardPreview?: string | null;
}

const DEV_IDLE_STATUS: LiveStatus = {
  state: 'idle',
  model: 'gemini-3.1-flash-live-preview',
  vision: 'off',
  osArmed: false,
  sinceMs: null,
  error: null,
  awaitingArm: false,
};

let cachedStatus: LiveStatus | null = null;

/** True in the Tauri desktop app; false in the browser preview (no Live IPC). */
export function isLiveDesktop(): boolean {
  return isTauri();
}

/**
 * Shared Live catalog cache: every surface (Settings + Live panel) reads the
 * same fetched list. Errors are never cached, so retry always re-fetches;
 * `force` (refresh button / key change) bypasses a cached success.
 */
let cachedLiveModels: LiveModelOption[] | null = null;
let liveModelsInflight: Promise<LiveModelOption[]> | null = null;
let cachedLiveVoices: LiveVoiceOption[] | null = null;
let liveVoicesInflight: Promise<LiveVoiceOption[]> | null = null;
/**
 * Bumped by `invalidateLiveModels()`. A request started under an older
 * generation must never write the cache on resolve — after a key change a
 * newer request may already have populated it, and the stale response
 * belongs to the old key.
 */
let liveModelsGeneration = 0;
/** Monotonic per-request sequence: only the newest request may cache. */
let liveModelsRequestSeq = 0;
let liveVoicesRequestSeq = 0;

if (isTauri()) {
  invoke<LiveStatus>('live_status')
    .then((s) => {
      cachedStatus = s;
    })
    .catch(() => {
      // Ignore background hydration failures
    });
  // Persist self-configuration edits (`tempo_config_update`, `tempo_mcp_register`,
  // `tempo_mcp_remove`) emitted by the Rust Live backend into frontend prefs.
  void Promise.resolve(
    listen<Record<string, unknown>>('live://config-updated', (event) => {
      if (event.payload && typeof event.payload === 'object') {
        void applyBackendLiveSettingsSnapshot(event.payload).catch(() => {});
      }
    }),
  ).catch(() => {});
  // Sync voice-saved permanent rules («запомни ...» -> session_pin_rule) into
  // persistent frontend User Rules (`localStorage` + `UserRulesPanel`).
  void Promise.resolve(
    listen<{ rule?: string }>('live://user-rule-saved', (event) => {
      const rule = event.payload?.rule;
      if (typeof rule === 'string' && rule.trim()) {
        appendUserRule(rule, false);
      }
    }),
  ).catch(() => {});
}

function bindListener<T>(eventName: string, cb: (payload: T) => void): () => void {
  if (!isTauri()) return () => {};

  let active = true;
  let unlistenFn: (() => void) | null = null;

  void listen<T>(eventName, (event) => {
    if (active) {
      cb(event.payload);
    }
  }).then((unlisten) => {
    if (!active) {
      unlisten();
    } else {
      unlistenFn = unlisten;
    }
  });

  return () => {
    active = false;
    if (unlistenFn) {
      unlistenFn();
      unlistenFn = null;
    }
  };
}

const LIVE_START_TIMEOUT_MS = 25_000;

export class LiveVoice {
  static async start(resumeContext?: string): Promise<LiveStatus> {
    // SAFETY: In browser dev mode without Tauri IPC, return default idle status
    if (!isTauri()) return DEV_IDLE_STATUS;
    // Initialize the backend fleet/settings from persisted prefs before the
    // session snapshots them. Any rejection (incl. mcp_fleet_locked_while_active)
    // aborts the start: never swallow it and call live_start again on top of
    // a session/fleet state the backend just refused to reconcile.
    await pushLiveSettingsToBackend();
    await syncUserRulesToBackend();
    const sessionCtx = resumeContext !== undefined ? resumeContext : buildPreviousSessionContext();
    const rulesBlock = buildUserRulesPromptBlock();
    const ctx = [rulesBlock, sessionCtx].filter(Boolean).join('\n\n') || undefined;
    return LiveVoice.connect(ctx ? { resumeContext: ctx } : {});
  }

  static async startInterview(interviewPrompt: string, signal: AbortSignal): Promise<LiveStatus> {
    if (!isTauri()) throw new Error('desktop_required');
    const current = await invoke<LiveStatus>('live_status');
    if (current.state !== 'idle' && current.state !== 'error') throw new Error('live_busy');
    signal.throwIfAborted();
    await pushLiveSettingsToBackend();
    signal.throwIfAborted();
    return LiveVoice.connect({ interviewPrompt }, signal);
  }

  private static async connect(args: { resumeContext?: string; interviewPrompt?: string }, signal?: AbortSignal): Promise<LiveStatus> {
    let timeoutHandle: number | undefined;
    const cancel = () => { void LiveVoice.stop().catch(() => {}); };
    try {
      const startPromise = invoke<LiveStatus>('live_start', args);
      signal?.addEventListener('abort', cancel, { once: true });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = window.setTimeout(() => {
          if (!signal?.aborted) cancel();
          reject(new Error('Live connection timed out'));
        }, LIVE_START_TIMEOUT_MS);
      });
      const s = await Promise.race([startPromise, timeoutPromise]);
      signal?.throwIfAborted();
      cachedStatus = s;
      return s;
    } catch (err) {
      if (signal?.aborted || err === 'busy' || err === 'cancelled_by_stop') throw err;
      cachedStatus = {
        ...(cachedStatus ?? DEV_IDLE_STATUS),
        state: 'error',
        error: { code: 'network', message: err instanceof Error ? err.message : String(err) },
      };
      throw err;
    } finally {
      signal?.removeEventListener('abort', cancel);
      window.clearTimeout(timeoutHandle);
    }
  }

  static async stop(): Promise<LiveStatus> {
    // SAFETY: In browser dev mode without Tauri IPC, return default idle status
    if (!isTauri()) return DEV_IDLE_STATUS;
    const s = await invoke<LiveStatus>('live_stop');
    cachedStatus = s;
    return s;
  }

  static async pause(): Promise<LiveStatus> {
    if (!isTauri()) return DEV_IDLE_STATUS;
    const s = await invoke<LiveStatus>('live_pause');
    cachedStatus = s;
    return s;
  }

  static async resume(): Promise<LiveStatus> {
    if (!isTauri()) return DEV_IDLE_STATUS;
    const s = await invoke<LiveStatus>('live_resume');
    cachedStatus = s;
    return s;
  }

  static status(): LiveStatus | null {
    return cachedStatus;
  }

  /**
   * Never-throw level reader: 0 outside a session, in the browser build, or on
   * a dead IPC — a missing reading is silence, never an error.
   */
  private static async readLevel(cmd: 'live_mic_level' | 'live_agent_level'): Promise<number> {
    if (!isTauri()) return 0;
    try {
      const level = await invoke<number>(cmd);
      return typeof level === 'number' && Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    } catch {
      return 0;
    }
  }

  /** Microphone level 0..1 for the visualizer. */
  static async micLevel(): Promise<number> {
    return LiveVoice.readLevel('live_mic_level');
  }

  /** Agent output level 0..1 for the presence mark. */
  static async agentLevel(): Promise<number> {
    return LiveVoice.readLevel('live_agent_level');
  }

  static async sendText(text: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_send_text', { text });
  }

  static async setVision(mode: 'off' | 'once' | 'continuous'): Promise<LiveStatus> {
    // SAFETY: In browser dev mode without Tauri IPC, return default idle status
    if (!isTauri()) return DEV_IDLE_STATUS;
    const s = await invoke<LiveStatus>('live_set_vision', { mode });
    cachedStatus = s;
    return s;
  }

  static async armOs(armed: boolean): Promise<LiveStatus> {
    // SAFETY: In browser dev mode without Tauri IPC, return default idle status
    if (!isTauri()) return DEV_IDLE_STATUS;
    const s = await invoke<LiveStatus>('live_arm_os', { armed });
    cachedStatus = s;
    return s;
  }

  /** Agent playback gain, clamped 0..1.5. No-op in the browser build. */
  static async setVolume(volume: number): Promise<void> {
    if (!isTauri()) return;
    const v = typeof volume === 'number' && Number.isFinite(volume) ? Math.max(0, Math.min(1.5, volume)) : 1;
    await invoke('live_set_volume', { volume: v });
  }

  /**
   * Seamlessly switches the active Live voice without stopping the microphone
   * or losing conversation context (hot-swaps the WebSocket inside session_loop).
   */
  static async switchVoice(voice: string): Promise<void> {
    if (!isTauri()) return;
    const v = (voice ?? '').trim();
    if (!v) return;
    await invoke('live_switch_voice', { voice: v });
  }

  /** Ключ Google пишется в OS-хранилище, не в prefs и не в стор. */
  static async setKey(key: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_set_key', { key });
  }

  static async checkKey(): Promise<{ ok: boolean; code: string | null }> {
    if (!isTauri()) return { ok: false, code: null };
    return invoke<{ ok: boolean; code: string | null }>('live_check_key');
  }

  /**
   * Drops the shared cached catalog and detaches any in-flight request, so
   * its late response cannot repopulate the cache. Works whether or not a
   * picker is mounted — call after the API key changes.
   */
  static invalidateLiveModels(): void {
    cachedLiveModels = null;
    liveModelsInflight = null;
    cachedLiveVoices = null;
    liveVoicesInflight = null;
    liveModelsGeneration += 1;
  }

  /**
   * Full fetched Live catalog (`live_list_models`), shared across surfaces.
   * Rust already filters/dedupes/normalizes; the IPC type is the contract.
   * `force=true` bypasses the cache — call after the API key changes.
   */
  static async listModels(force = false): Promise<LiveModelOption[]> {
    if (!isTauri()) return cachedLiveModels ?? [];
    if (!force) {
      if (cachedLiveModels) return cachedLiveModels;
      if (liveModelsInflight) return liveModelsInflight;
    }
    const generation = liveModelsGeneration;
    const seq = ++liveModelsRequestSeq;
    const pending = (async () => {
      const models = await invoke<LiveModelOption[]>('live_list_models');
      if (liveModelsGeneration === generation && liveModelsRequestSeq === seq) {
        cachedLiveModels = models;
      }
      return models;
    })();
    liveModelsInflight = pending;
    try {
      return await pending;
    } finally {
      if (liveModelsInflight === pending) liveModelsInflight = null;
    }
  }

  /**
   * Full fetched prebuilt voice catalog (`live_list_voices`), shared across
   * surfaces. Errors are never cached; `force=true` bypasses a cached success.
   */
  static async listVoices(force = false): Promise<LiveVoiceOption[]> {
    if (!isTauri()) return cachedLiveVoices ?? [];
    if (!force) {
      if (cachedLiveVoices) return cachedLiveVoices;
      if (liveVoicesInflight) return liveVoicesInflight;
    }
    const generation = liveModelsGeneration;
    const seq = ++liveVoicesRequestSeq;
    const pending = (async () => {
      const voices = await invoke<LiveVoiceOption[]>('live_list_voices');
      if (liveModelsGeneration === generation && liveVoicesRequestSeq === seq) {
        cachedLiveVoices = voices;
      }
      return voices;
    })();
    liveVoicesInflight = pending;
    try {
      return await pending;
    } finally {
      if (liveVoicesInflight === pending) liveVoicesInflight = null;
    }
  }

  /** Ответ на live://confirm для действий, которые исполняет Rust (shell, закрытие окна, корзина). */
  static async confirm(id: string, approved: boolean): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_confirm', { id, approved });
  }

  /** Cancels a tracked backend job (`live_cancel_job`); unknown ids reject. */
  static async cancelJob(id: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_cancel_job', { id });
  }

  /** Slice D: register webview-hosted tool declarations mid-call. Returns accepted names. */
  static async toolsRegister(declarations: Array<Record<string, unknown>>): Promise<string[]> {
    if (!isTauri()) return [];
    return invoke<string[]>('live_tools_register', { declarations });
  }

  /** Slice D: unregister webview-hosted tools by name (idempotent). */
  static async toolsUnregister(names: string[]): Promise<string[]> {
    if (!isTauri()) return [];
    return invoke<string[]>('live_tools_unregister', { names });
  }

  /** Slice D: inject background context as a completed turn the model must not answer. */
  static async injectContext(text: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_inject_context', { text });
  }

  /** Slice D: mute/unmute the mic gate. Muted chunks drop before the queue. */
  static async setMicMuted(muted: boolean): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>('live_set_mic_muted', { muted });
  }

  /** Lists attached displays for the Live screen-share monitor picker. */
  static async listMonitors(): Promise<LiveMonitorInfo[]> {
    if (!isTauri()) return [];
    return invoke<LiveMonitorInfo[]>('live_list_monitors');
  }

  /** Stores the optional dedicated Executor model API key in OS credential store. */
  static async setExecutorKey(key: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_set_executor_key', { key });
  }

  /** Returns whether a dedicated Executor API key is currently stored. */
  static async hasExecutorKey(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>('live_has_executor_key');
  }

  /** Fetches available models from the configured Executor endpoint. */
  static async listExecutorModels(provider: 'gemini' | 'openai_compatible', baseUrl: string): Promise<string[]> {
    if (!isTauri()) return [];
    return invoke<string[]>('live_list_executor_models', { provider, baseUrl });
  }

  /** Clears all visible screen annotations on the click-through overlay. */
  static async clearAnnotations(): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_clear_annotations');
  }

  /** Immediately interrupts any in-flight GUI batch and clears screen markers. */
  static async triggerTakeover(): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_trigger_takeover');
  }

  /** Stores the optional Hindsight API key in OS keyring. */
  static async setHindsightKey(key: string): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_set_hindsight_key', { key });
  }

  /** Returns whether a Hindsight API key is currently saved. */
  static async hasHindsightKey(): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>('live_has_hindsight_key');
  }

  /** Tests connectivity to Hindsight and returns bank stats. */
  static async hindsightTest(baseUrl?: string, bankId?: string): Promise<HindsightStats> {
    if (!isTauri()) {
      return { ok: false, bankId: bankId ?? 'main', baseUrl: baseUrl ?? '', raw: {} };
    }
    return invoke<HindsightStats>('live_hindsight_test', { baseUrl, bankId });
  }

  /** Tests connectivity to a Custom HTTP memory provider. */
  static async customMemoryTest(baseUrl?: string, healthPath?: string): Promise<HindsightStats> {
    if (!isTauri()) {
      return { ok: false, bankId: 'custom', baseUrl: baseUrl ?? '', raw: {} };
    }
    return invoke<HindsightStats>('live_custom_memory_test', { baseUrl, healthPath });
  }

  /** Opens a native file dialog to pick a memory file (MEMORY.md) or config file (.yaml/.toml/.env/.json). */
  static async pickMemoryFile(): Promise<string | null> {
    if (!isTauri()) return null;
    const picked = await invoke<string | null>('live_pick_memory_file');
    return typeof picked === 'string' && picked.trim().length > 0 ? picked : null;
  }

  /**
   * Imports external memory config from a user-selected file path (`.toml`, `.json`,
   * `.yaml`, `.env`, or local `.md`/`.txt` memory file) or standard `~/.hindsight/config.toml`,
   * saves any extracted Bearer token securely to OS Keyring, updates LiveSettings,
   * and runs an automatic verification test.
   */
  static async memoryImportAndTest(path?: string): Promise<MemoryImportResult> {
    if (!isTauri()) {
      return {
        ok: false,
        verified: false,
        provider: 'none',
        source: path ?? 'config',
        detail: 'Desktop runtime required',
      };
    }
    return invoke<MemoryImportResult>('live_memory_import_and_test', {
      path: path && path.trim().length > 0 ? path.trim() : null,
    });
  }

  /** Opens a native file dialog to pick a standard MCP config file (`.json`, `.yaml`, `.yml`). */
  static async pickMcpConfigFile(): Promise<string | null> {
    if (!isTauri()) return null;
    const picked = await invoke<string | null>('live_pick_mcp_config_file');
    return typeof picked === 'string' && picked.trim().length > 0 ? picked : null;
  }

  /** Imports enabled MCP servers from a user-selected JSON (`mcpServers`) or YAML config file and probes them. */
  static async importMcpConfigFile(path: string, names?: string[]): Promise<McpConfigImportResult> {
    if (!isTauri()) {
      return { ok: false, source: path, importedCount: 0, readyCount: 0, servers: [] };
    }
    return invoke<McpConfigImportResult>('live_import_mcp_file', {
      path: path.trim(),
      names: names && names.length > 0 ? names : null,
    });
  }

  /** Probes a single configured MCP server by name and returns its live tool list or exact error. */
  static async testMcpServer(name: string): Promise<McpServerProbeResult> {
    if (!isTauri()) {
      return { ok: false, name, error: 'Desktop runtime required' };
    }
    return invoke<McpServerProbeResult>('live_test_mcp_server', { name });
  }

  /** Runs a comprehensive Live Agent readiness diagnostic (API key, mic, Obsidian, Planner, Memory, MCP, VAD). */
  static async doctor(): Promise<LiveDoctorReport> {
    if (!isTauri()) {
      return { ok: false, problems: 1, checks: [] };
    }
    return invoke<LiveDoctorReport>('live_doctor');
  }

  static async diagInfo(): Promise<{
    ok: boolean;
    logDir: string;
    currentLogFile: string;
    exists: boolean;
    sizeBytes: number;
  }> {
    if (!isTauri()) {
      return { ok: false, logDir: '', currentLogFile: '', exists: false, sizeBytes: 0 };
    }
    return invoke('live_diag_info');
  }

  static async diagRecent(limit = 100): Promise<{
    ok: boolean;
    file: string;
    count: number;
    entries: Array<Record<string, unknown>>;
  }> {
    if (!isTauri()) {
      return { ok: false, file: '', count: 0, entries: [] };
    }
    return invoke('live_diag_recent', { limit });
  }

  static async diagOpenFolder(): Promise<{ ok: boolean; logDir: string }> {
    if (!isTauri()) return { ok: false, logDir: '' };
    return invoke('live_diag_open_folder');
  }

  static async diagClear(): Promise<{ ok: boolean; removed: number }> {
    if (!isTauri()) return { ok: false, removed: 0 };
    return invoke('live_diag_clear');
  }

  /** Reads the saved global Live Agent invoke hotkey from the OS backend. */
  static async getInvokeHotkey(): Promise<string> {
    if (!isTauri()) return '';
    return invoke<string>('live_get_invoke_hotkey');
  }

  /** Registers & persists a global hotkey that summons the Live HUD + Agent from any app. */
  static async setInvokeHotkey(hotkey: string): Promise<string> {
    const trimmed = (hotkey ?? '').trim();
    if (!isTauri()) return trimmed;
    const saved = await invoke<string>('live_set_invoke_hotkey', { hotkey: trimmed });
    return typeof saved === 'string' ? saved : trimmed;
  }

  /** Recalls persistent memories from Hindsight. */
  static async hindsightRecall(query: string, budget?: 'low' | 'mid' | 'high'): Promise<HindsightMemoryItem[]> {
    if (!isTauri()) return [];
    return invoke<HindsightMemoryItem[]>('live_hindsight_recall', { query, budget });
  }

  /** Retains a memory fact into Hindsight. */
  static async hindsightRetain(content: string, tags?: string[], context?: string): Promise<Record<string, unknown>> {
    if (!isTauri()) return { ok: false };
    return invoke<Record<string, unknown>>('live_hindsight_retain', { content, tags, context });
  }

  /** Runs a reflective synthesis over Hindsight memory. */
  static async hindsightReflect(prompt: string, budget?: 'low' | 'mid' | 'high'): Promise<string> {
    if (!isTauri()) return '';
    return invoke<string>('live_hindsight_reflect', { prompt, budget });
  }

  /** Reads current Live session cost/savings telemetry snapshot. */
  static async telemetryGet(): Promise<LiveTelemetrySnapshot> {
    if (!isTauri()) {
      return {
        framesSent: 0,
        framesSkippedDedup: 0,
        framesSkippedSpeechGate: 0,
        fastCommandsHit: 0,
        uiaHits: 0,
        ocrHits: 0,
        executorCalls: 0,
        memoryRecalls: 0,
        memoryRetains: 0,
        ambientFiltered: 0,
        estimatedSessionUsd: 0,
        estimatedSavedUsd: 0,
      };
    }
    return invoke<LiveTelemetrySnapshot>('live_telemetry_get');
  }

  /** Collects ambient desktop context (foreground app, windows, scrubbed clipboard). */
  static async getAmbientContext(): Promise<AmbientContextSnapshot | null> {
    if (!isTauri()) return null;
    return invoke<AmbientContextSnapshot>('live_get_ambient_context');
  }

  /** Toggles or opens/closes the floating Skydive Live HUD window. */
  static async toggleHud(open?: boolean): Promise<boolean> {
    if (!isTauri()) return false;
    return invoke<boolean>('live_toggle_hud', { open });
  }

  /** Resizes the floating Skydive Live HUD height smoothly. */
  static async hudResize(height: number): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_hud_resize', { height });
  }

  /** Slice D: switch the vision target monitor; null restores cursor-following. */
  static async getEgressDisclosure(): Promise<{
    recipients: Array<{ vendor: string; host?: string | null; jobs: string[]; local: boolean }>;
    hidePasswordManagers: boolean;
    summary: string;
  }> {
    if (!isTauri()) {
      return {
        recipients: [],
        hidePasswordManagers: true,
        summary: 'All active voice, screen, and memory pipelines run locally.',
      };
    }
    return invoke('live_get_egress_disclosure');
  }

  static async setVisionTarget(monitorId: number | null): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_set_vision_target', { monitorId });
  }
  static subscribe(cb: (s: LiveStatus) => void): () => void {
    return bindListener<Partial<LiveStatus>>('live://state', (status) => {
      const prev = cachedStatus ?? DEV_IDLE_STATUS;
      const patch = status ?? {};
      // Explicit per-field merge, not spread: {...prev, ...patch} would let an
      // explicit undefined clobber the previous value back to crashable.
      const next: LiveStatus = {
        state: patch.state ?? prev.state,
        model: patch.model ?? prev.model,
        vision: patch.vision ?? prev.vision,
        osArmed: patch.osArmed ?? prev.osArmed,
        sinceMs: patch.sinceMs !== undefined ? patch.sinceMs : prev.sinceMs,
        error: patch.error !== undefined ? patch.error : prev.error,
        awaitingArm: patch.awaitingArm ?? prev.awaitingArm,
      };
      cachedStatus = next;
      cb(next);
    });
  }

  static subscribeTranscript(cb: (t: LiveTurn) => void): () => void {
    return bindListener<LiveTurn>('live://transcript', (turn) => {
      if (!turn.id || !turn.at) {
        cb({ ...turn, id: turn.id || crypto.randomUUID(), at: turn.at || Date.now() });
      } else {
        cb(turn);
      }
    });
  }

  static subscribeTools(cb: (c: LiveToolCall) => void): () => void {
    return bindListener<LiveToolCall>('live://tool', cb);
  }

  static subscribeToolDone(cb: (ev: LiveToolDoneEvent) => void): () => void {
    return bindListener<LiveToolDoneEvent>('live://tool-done', cb);
  }

  static subscribeConfirm(cb: (c: LiveConfirmRequest) => void): () => void {
    return bindListener<LiveConfirmRequest>('live://confirm', cb);
  }

  static subscribeJobs(cb: (j: LiveJob) => void): () => void {
    return bindListener<LiveJob>('live://job', cb);
  }

  static subscribeCursor(cb: (c: LiveCursor) => void): () => void {
    return bindListener<LiveCursor>('live://cursor', cb);
  }

  static subscribeTakeover(cb: (ev: LiveTakeoverEvent) => void): () => void {
    return bindListener<LiveTakeoverEvent>('live://takeover', cb);
  }

  static subscribeTelemetry(cb: (snap: LiveTelemetrySnapshot) => void): () => void {
    return bindListener<LiveTelemetrySnapshot>('live://telemetry', cb);
  }

  static subscribeActionLog(cb: (ev: LiveActionLogEvent) => void): () => void {
    return bindListener<LiveActionLogEvent>('live://action-log', cb);
  }

  static subscribeHudVisibility(cb: (visible: boolean) => void): () => void {
    return bindListener<{ visible?: boolean }>('live://hud-visibility', (ev) => {
      cb(ev?.visible === true);
    });
  }

  static async adaptiveProfileGet(): Promise<AdaptiveProfile> {
    if (!isTauri()) {
      return { enabled: true, items: [], sessionsAnalyzed: 0, correctionsLearned: 0, lastLearnedAt: null };
    }
    return invoke<AdaptiveProfile>('live_adaptive_profile_get');
  }

  static async adaptiveProfileSetEnabled(enabled: boolean): Promise<AdaptiveProfile> {
    if (!isTauri()) {
      return { enabled, items: [], sessionsAnalyzed: 0, correctionsLearned: 0, lastLearnedAt: null };
    }
    return invoke<AdaptiveProfile>('live_adaptive_profile_set_enabled', { enabled });
  }

  static async adaptiveProfileAddItem(category: string, text: string): Promise<AdaptiveProfile> {
    if (!isTauri()) {
      return { enabled: true, items: [], sessionsAnalyzed: 0, correctionsLearned: 0, lastLearnedAt: null };
    }
    return invoke<AdaptiveProfile>('live_adaptive_profile_add_item', { category, text });
  }

  static async adaptiveProfileDeleteItem(id: string): Promise<AdaptiveProfile> {
    if (!isTauri()) {
      return { enabled: true, items: [], sessionsAnalyzed: 0, correctionsLearned: 0, lastLearnedAt: null };
    }
    return invoke<AdaptiveProfile>('live_adaptive_profile_delete_item', { id });
  }

  static async adaptiveProfileClear(): Promise<AdaptiveProfile> {
    if (!isTauri()) {
      return { enabled: true, items: [], sessionsAnalyzed: 0, correctionsLearned: 0, lastLearnedAt: null };
    }
    return invoke<AdaptiveProfile>('live_adaptive_profile_clear');
  }

  static subscribeAdaptiveProfile(cb: (profile: AdaptiveProfile) => void): () => void {
    return bindListener<AdaptiveProfile>('live://adaptive-profile-updated', cb);
  }

  static async localCuaProbe(): Promise<LocalCuaProbeReport | null> {
    if (!isTauri()) return null;
    return invoke<LocalCuaProbeReport>('live_local_cua_probe');
  }

  static async localCuaInstallRuntime(): Promise<LocalCuaRuntimeStatus> {
    if (!isTauri()) throw new Error('desktop_required');
    return invoke<LocalCuaRuntimeStatus>('live_local_cua_install_runtime');
  }

  static async localCuaPullModel(modelId: string): Promise<void> {
    if (!isTauri()) throw new Error('desktop_required');
    await invoke('live_local_cua_pull_model', { modelId });
  }

  static async localCuaCancelPull(): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_local_cua_cancel_pull');
  }

  static async localCuaDeleteModel(modelId: string): Promise<void> {
    if (!isTauri()) throw new Error('desktop_required');
    await invoke('live_local_cua_delete_model', { modelId });
  }

  static async localCuaSearchHf(query: string): Promise<HfGgufModelOption[]> {
    if (!isTauri()) return [];
    return invoke<HfGgufModelOption[]>('live_local_cua_search_hf', { query });
  }

  static async localCuaApplyProfile(
    modelId: string,
    role: 'tier1_fast' | 'tier2_vision' | 'os_native_only',
  ): Promise<void> {
    if (!isTauri()) return;
    await invoke('live_local_cua_apply_profile', { modelId, role });
  }

  static subscribeLocalCuaProgress(cb: (ev: LocalCuaProgressEvent) => void): () => void {
    return bindListener<LocalCuaProgressEvent>('live://local-cua-progress', cb);
  }
}
