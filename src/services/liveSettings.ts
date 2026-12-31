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

export type ExecutorMode = 'same' | 'external';
export type ExecutorProvider = 'gemini' | 'openai_compatible';
export type VoiceTransport = 'gemini_live' | 'local_stt';
export type AmbientFilterMode = 'off' | 'smart' | 'wake_word';
export type MemoryProvider = 'none' | 'hindsight' | 'custom' | 'local_file';
export type HindsightMode = 'local_external' | 'self_hosted' | 'cloud';
export type HindsightRecallBudget = 'low' | 'mid' | 'high';

export interface ExecutorPreset {
  id: string;
  label: string;
  provider: ExecutorProvider;
  baseUrl: string;
  defaultModel: string;
  needsKey: boolean;
}

export const EXECUTOR_PRESETS: readonly ExecutorPreset[] = [
  {
    id: 'opencode-go',
    label: 'OpenCode Go (DeepSeek / GLM / Kimi)',
    provider: 'openai_compatible',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    defaultModel: 'deepseek-v4.1-flash',
    needsKey: true,
  },
  {
    id: 'gemini-flash',
    label: 'Google Gemini REST (дёшево)',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    needsKey: false, // reuses Google Live key if dedicated key empty
  },
  {
    id: 'ollama',
    label: 'Ollama (локально, бесплатно)',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3-vl:2b-instruct',
    needsKey: false,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter Vision',
    provider: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    needsKey: true,
  },
  {
    id: 'lmstudio',
    label: 'LM Studio / Local OpenAI',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:1234/v1',
    defaultModel: 'qwen3-vl-4b-instruct',
    needsKey: false,
  },
];

/** Tier 2 Vision / CUA escalation presets (used when Tier 1 hits unlabeled pixels/icons). */
export const ESCALATION_PRESETS: readonly ExecutorPreset[] = [
  {
    id: 'esc-gemini-flash',
    label: 'Gemini 2.5 Flash (Vision)',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    needsKey: false,
  },
  {
    id: 'esc-ollama-vl',
    label: 'Ollama Qwen3-VL / Holo 4B (локально)',
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3-vl:4b-instruct',
    needsKey: false,
  },
  {
    id: 'esc-openrouter-vision',
    label: 'OpenRouter Vision',
    provider: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    needsKey: true,
  },
];

/** Quick custom provider presets for Settings -> AI (reusable by Live Executor). */
export const AI_PROVIDER_PRESETS: readonly { id: string; label: string; baseUrl: string; defaultModel: string }[] = [
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/zen/go/v1',
    defaultModel: 'deepseek-v4.1-flash',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
  },
  {
    id: 'ollama',
    label: 'Ollama (локально)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen3-vl:4b-instruct',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  },
];

export interface LiveSettings {
  model: string; // Conversation model ('gemini-3.1-flash-live-preview')
  voice: string; // 'Puck'
  language: string; // 'ru-RU'
  /** Explicit user-configured MCP servers, sent to the backend as `mcpServers`. */
  mcpServers: McpServerConfig[];
  /** Agent playback gain, 0 = mute, 1 = unity, max 1.5. */
  agentVolume: number;
  /** Spoken-reply playback speed: 0.7..1.5, 1 = normal. */
  speechRate: number;
  /** What the agent may touch: ask (confirm Hermes), apps (allow-list only), full. */
  accessLevel: 'ask' | 'apps' | 'full';
  /** Turbo Mode (Auto-Approve): automatically approves confirmable actions without popups (hard-safety blocks still apply). */
  autoApprove: boolean;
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
  /** Role routing: 'same' uses Gemini Live directly; 'external' delegates screen/GUI to a cheaper/local model. */
  executorMode: ExecutorMode;
  /** Wire protocol for the external executor model. */
  executorProvider: ExecutorProvider;
  /** Base URL for the external executor endpoint. */
  executorBaseUrl: string;
  /** Model ID for the external executor (e.g. gemini-2.5-flash, qwen3-vl:2b-instruct). */
  executorModel: string;
  /** Gemini Live VAD silence duration in ms (150..2000). */
  vadSilenceMs: number;
  /** Skip unchanged continuous frames to cut token cost. */
  frameDedup: boolean;
  /** Attach fresh inline JPEG directly inside GUI toolResponse frames. */
  postActionScreenshot: boolean;
  /** Pause GUI execution immediately on mouse drift, key press, or Esc. */
  takeoverGuard: boolean;
  /** Smoothly interpolate mouse pointer movement across frames. */
  smoothMouse: boolean;
  /** Hide unfocused Tempo window briefly if a click targets underneath it. */
  parkWindowOnClick: boolean;
  /** Use offline Windows WinRT OCR for fast coordinate grounding. */
  ocrGrounding: boolean;
  /** Execute simple deterministic text commands locally in <15ms for $0. */
  fastLocalCommands: boolean;
  /** Voice transport: 'gemini_live' (realtime WS) or 'local_stt' ($0 idle offline STT + Executor). */
  voiceTransport: VoiceTransport;
  /** Preferred coding subagent provider for dev_start_task (auto | claude | codex | opencode | hermes). */
  coderProvider: string;
  /** Preferred coding subagent model hint (optional). */
  coderModel: string;
  /** Skip idle periodic screenshots in Continuous mode until speech onset (cuts cost 80-90%). */
  speechGatedVision: boolean;
  /** Register temporary global Escape kill-switch while GUI batches execute. */
  globalEscapeStop: boolean;
  /** Automatically open the detached floating Live HUD widget when Live starts. */
  autoOpenHud: boolean;
  /** Exclude floating overlays (HUD, captions, annotations, STT) from OS screenshots/capture. Default false. */
  overlayInvisibleToCapture: boolean;
  /** User-authored custom system instructions appended to Live Agent prompt. */
  customInstructions: string;
  /** Enable Hindsight persistent memory integration. */
  hindsightEnabled: boolean;
  /** External memory provider plugin: 'none' | 'hindsight' | 'custom'. */
  memoryProvider: MemoryProvider;
  /** Character budget for external memory injected into system context. */
  memoryBudget: number;
  /** Character budget for built-in user profile / instructions context. */
  profileBudget: number;
  /** Hindsight connection mode. */
  hindsightMode: HindsightMode;
  /** Hindsight HTTP server base URL (e.g. http://127.0.0.1:8888). */
  hindsightBaseUrl: string;
  /** Hindsight memory bank ID. */
  hindsightBankId: string;
  /** When scoped to a workspace/project bank, also mirror writes to own bank_id. */
  hindsightMirrorToOwnBank: boolean;
  /** Extra Hindsight banks to write to and recall from (comma-separated). */
  hindsightAdditionalBanks: string;
  /** Extra Hindsight banks to recall from only (comma-separated). */
  hindsightRecallOnlyBanks: string;
  /** Folders whose git repos may override bank via .hindsight/config.toml (comma-separated). */
  hindsightTrustedProjectFolders: string;
  /** Hindsight recall depth budget ('low' | 'mid' | 'high'). */
  hindsightRecallBudget: HindsightRecallBudget;
  /** Automatically recall Hindsight memories at session start / turns. */
  hindsightAutoRecall: boolean;
  /** Automatically retain key session context into Hindsight. */
  hindsightAutoRetain: boolean;
  /** Custom HTTP memory provider base URL. */
  customMemoryUrl: string;
  /** Custom HTTP memory recall endpoint path. */
  customMemoryRecallPath: string;
  /** Custom HTTP memory retain endpoint path. */
  customMemoryRetainPath: string;
  /** Custom HTTP memory health check path. */
  customMemoryHealthPath: string;
  /** Local markdown/text memory file path (e.g. ~/.hermes/memories/MEMORY.md). */
  localMemoryFilePath: string;
  /** Bypass speaker echo-gate attenuation when wearing headphones for instant barge-in. */
  headphonesMode: boolean;
  /** B1 Private mode: disables session transcript saving, previous-context injection, and automatic Hindsight recall/retain (explicit note creation still works). */
  privateMode: boolean;
  /** Two-Brain micro-judge toggle for fast/cheap screen checks. */
  microJudgeEnabled: boolean;
  /** Two-Brain micro-judge model ID. */
  microJudgeModel: string;
  /** Opt-in local-only (127.0.0.1) TEMPO desktop MCP server. */
  mcpServerEnabled: boolean;
  /** Port for opt-in local TEMPO MCP server (1024..65535). */
  mcpServerPort: number;
  /** Local Chrome/Edge DevTools Protocol port (1024..65535). */
  cdpPort: number;
  /** Continuous long-form narration mode without early 1-2 sentence truncation. */
  narrationMode: boolean;
  /** Skydive-style semantic addressing filter ('off' | 'smart' | 'wake_word'). */
  ambientFilterMode: AmbientFilterMode;
  /** Comma-separated wake words ("Темпо, Tempo"). */
  wakeWords: string;
  /** Thin Voice routing: when executorMode === 'external', hide raw PC/GUI/file tools from Gemini Live so it delegates cleanly to Tier 1 -> Tier 2. */
  thinVoiceRouting: boolean;
  /** Tier 2 Vision / CUA escalation provider. */
  escalationProvider: ExecutorProvider;
  /** Tier 2 Vision / CUA escalation base URL. */
  escalationBaseUrl: string;
  /** Tier 2 Vision / CUA escalation model ID. */
  escalationModel: string;
  /** Automatically black out visible password managers and Windows Credential Manager before JPEG/OCR (default true). */
  hidePasswordManagers: boolean;
  /** Prefer zero-focus-steal Windows background mode before escalating to foreground SendInput. */
  backgroundFirst: boolean;
}

export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  model: 'gemini-3.1-flash-live-preview',
  voice: 'Puck',
  language: 'ru-RU',
  mcpServers: [],
  agentVolume: 1,
  speechRate: 1,
  accessLevel: 'ask',
  autoApprove: false,
  endpointingMs: 800,
  interruptionMode: 'server',
  saveSessions: true,
  autoCleanupDays: 30,
  maxSavedSessions: 30,
  injectPreviousContext: true,
  executorMode: 'same',
  executorProvider: 'gemini',
  executorBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  executorModel: 'gemini-2.5-flash',
  vadSilenceMs: 1100,
  frameDedup: true,
  postActionScreenshot: true,
  takeoverGuard: true,
  smoothMouse: false,
  parkWindowOnClick: true,
  ocrGrounding: true,
  fastLocalCommands: true,
  voiceTransport: 'gemini_live',
  coderProvider: 'auto',
  coderModel: '',
  speechGatedVision: false,
  globalEscapeStop: true,
  autoOpenHud: true,
  overlayInvisibleToCapture: false,
  customInstructions: '',
  hindsightEnabled: false,
  memoryProvider: 'none',
  memoryBudget: 2200,
  profileBudget: 1375,
  hindsightMode: 'local_external',
  hindsightBaseUrl: 'http://127.0.0.1:8888',
  hindsightBankId: 'main',
  hindsightMirrorToOwnBank: false,
  hindsightAdditionalBanks: '',
  hindsightRecallOnlyBanks: '',
  hindsightTrustedProjectFolders: '',
  hindsightRecallBudget: 'mid',
  hindsightAutoRecall: true,
  hindsightAutoRetain: true,
  customMemoryUrl: '',
  customMemoryRecallPath: '/recall',
  customMemoryRetainPath: '/retain',
  customMemoryHealthPath: '/health',
  localMemoryFilePath: '',
  headphonesMode: false,
  privateMode: false,
  microJudgeEnabled: false,
  microJudgeModel: 'gemini-2.5-flash-lite',
  mcpServerEnabled: false,
  mcpServerPort: 47832,
  cdpPort: 9222,
  narrationMode: false,
  ambientFilterMode: 'smart',
  wakeWords: 'Темпо, Tempo',
  thinVoiceRouting: true,
  escalationProvider: 'gemini',
  escalationBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  escalationModel: '',
  hidePasswordManagers: true,
  backgroundFirst: false,
};

const FIELD_TO_PREF: Record<keyof LiveSettings, string> = {
  model: 'tempo_live_model',
  voice: 'tempo_live_voice',
  language: 'tempo_live_language',
  mcpServers: 'tempo_live_mcp_servers',
  agentVolume: 'tempo_live_agent_volume',
  speechRate: 'tempo_live_speech_rate',
  accessLevel: 'tempo_live_access_level',
  autoApprove: 'tempo_live_auto_approve',
  endpointingMs: 'tempo_live_endpointing_ms',
  interruptionMode: 'tempo_live_interruption_mode',
  saveSessions: 'tempo_live_save_sessions',
  autoCleanupDays: 'tempo_live_auto_cleanup_days',
  maxSavedSessions: 'tempo_live_max_saved_sessions',
  injectPreviousContext: 'tempo_live_inject_previous_context',
  executorMode: 'tempo_live_executor_mode',
  executorProvider: 'tempo_live_executor_provider',
  executorBaseUrl: 'tempo_live_executor_base_url',
  executorModel: 'tempo_live_executor_model',
  vadSilenceMs: 'tempo_live_vad_silence_ms',
  frameDedup: 'tempo_live_frame_dedup',
  postActionScreenshot: 'tempo_live_post_action_screenshot',
  takeoverGuard: 'tempo_live_takeover_guard',
  smoothMouse: 'tempo_live_smooth_mouse',
  parkWindowOnClick: 'tempo_live_park_window_on_click',
  ocrGrounding: 'tempo_live_ocr_grounding',
  fastLocalCommands: 'tempo_live_fast_local_commands',
  voiceTransport: 'tempo_live_voice_transport',
  coderProvider: 'tempo_live_coder_provider',
  coderModel: 'tempo_live_coder_model',
  speechGatedVision: 'tempo_live_speech_gated_vision',
  globalEscapeStop: 'tempo_live_global_escape_stop',
  autoOpenHud: 'tempo_live_auto_open_hud',
  overlayInvisibleToCapture: 'tempo_live_overlay_invisible_to_capture',
  customInstructions: 'tempo_live_custom_instructions',
  hindsightEnabled: 'tempo_live_hindsight_enabled',
  memoryProvider: 'tempo_live_memory_provider',
  memoryBudget: 'tempo_live_memory_budget',
  profileBudget: 'tempo_live_profile_budget',
  hindsightMode: 'tempo_live_hindsight_mode',
  hindsightBaseUrl: 'tempo_live_hindsight_base_url',
  hindsightBankId: 'tempo_live_hindsight_bank_id',
  hindsightMirrorToOwnBank: 'tempo_live_hindsight_mirror_to_own_bank',
  hindsightAdditionalBanks: 'tempo_live_hindsight_additional_banks',
  hindsightRecallOnlyBanks: 'tempo_live_hindsight_recall_only_banks',
  hindsightTrustedProjectFolders: 'tempo_live_hindsight_trusted_project_folders',
  hindsightRecallBudget: 'tempo_live_hindsight_recall_budget',
  hindsightAutoRecall: 'tempo_live_hindsight_auto_recall',
  hindsightAutoRetain: 'tempo_live_hindsight_auto_retain',
  customMemoryUrl: 'tempo_live_custom_memory_url',
  customMemoryRecallPath: 'tempo_live_custom_memory_recall_path',
  customMemoryRetainPath: 'tempo_live_custom_memory_retain_path',
  customMemoryHealthPath: 'tempo_live_custom_memory_health_path',
  localMemoryFilePath: 'tempo_live_local_memory_file_path',
  headphonesMode: 'tempo_live_headphones_mode',
  privateMode: 'tempo_live_private_mode',
  microJudgeEnabled: 'tempo_live_micro_judge_enabled',
  microJudgeModel: 'tempo_live_micro_judge_model',
  mcpServerEnabled: 'tempo_live_mcp_server_enabled',
  mcpServerPort: 'tempo_live_mcp_server_port',
  cdpPort: 'tempo_live_cdp_port',
  narrationMode: 'tempo_live_narration_mode',
  ambientFilterMode: 'tempo_live_ambient_filter_mode',
  wakeWords: 'tempo_live_wake_words',
  thinVoiceRouting: 'tempo_live_thin_voice_routing',
  escalationProvider: 'tempo_live_escalation_provider',
  escalationBaseUrl: 'tempo_live_escalation_base_url',
  escalationModel: 'tempo_live_escalation_model',
  hidePasswordManagers: 'tempo_live_hide_password_managers',
  backgroundFirst: 'tempo_live_background_first',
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

function parseMemoryProvider(val: unknown, fallback: MemoryProvider): MemoryProvider {
  if (val === 'hindsight' || val === 'custom' || val === 'local_file' || val === 'none') return val;
  return fallback;
}

function parseHindsightMode(val: unknown, fallback: HindsightMode): HindsightMode {
  if (val === 'local_external' || val === 'self_hosted' || val === 'cloud') return val;
  return fallback;
}

function parseRecallBudget(val: unknown, fallback: HindsightRecallBudget): HindsightRecallBudget {
  if (val === 'low' || val === 'mid' || val === 'high') return val;
  return fallback;
}

function parseBoundedInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

function parseVolume(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.min(1.5, n)) : fallback;
}

function parseSpeechRate(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(0.7, Math.min(1.5, n)) : fallback;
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

function parseExecutorMode(val: unknown, fallback: ExecutorMode): ExecutorMode {
  return val === 'same' || val === 'external' ? val : fallback;
}

function parseExecutorProvider(val: unknown, fallback: ExecutorProvider): ExecutorProvider {
  return val === 'gemini' || val === 'openai_compatible' ? val : fallback;
}

function parseVadSilenceMs(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(300, Math.min(3000, Math.round(n))) : fallback;
}

function parseVoiceTransport(val: unknown, fallback: VoiceTransport): VoiceTransport {
  return val === 'gemini_live' || val === 'local_stt' ? val : fallback;
}

function parseAmbientFilterMode(val: unknown, fallback: AmbientFilterMode): AmbientFilterMode {
  return val === 'off' || val === 'smart' || val === 'wake_word' ? val : fallback;
}

function parseOptionalString(val: unknown, fallback: string): string {
  return typeof val === 'string' ? val.trim() : fallback;
}

function parseLocalPort(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN;
  return Number.isFinite(n) ? Math.max(1024, Math.min(65535, Math.round(n))) : fallback;
}

export function loadLiveSettings(): LiveSettings {
  const accessLevel = parseAccessLevel(getPref(FIELD_TO_PREF.accessLevel, DEFAULT_LIVE_SETTINGS.accessLevel), DEFAULT_LIVE_SETTINGS.accessLevel);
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
    speechRate: parseSpeechRate(
      getPref(FIELD_TO_PREF.speechRate, DEFAULT_LIVE_SETTINGS.speechRate),
      DEFAULT_LIVE_SETTINGS.speechRate,
    ),
    accessLevel,
    autoApprove: accessLevel === 'full',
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
    executorMode: parseExecutorMode(
      getPref(FIELD_TO_PREF.executorMode, DEFAULT_LIVE_SETTINGS.executorMode),
      DEFAULT_LIVE_SETTINGS.executorMode,
    ),
    executorProvider: parseExecutorProvider(
      getPref(FIELD_TO_PREF.executorProvider, DEFAULT_LIVE_SETTINGS.executorProvider),
      DEFAULT_LIVE_SETTINGS.executorProvider,
    ),
    executorBaseUrl: parseString(
      getPref(FIELD_TO_PREF.executorBaseUrl, DEFAULT_LIVE_SETTINGS.executorBaseUrl),
      DEFAULT_LIVE_SETTINGS.executorBaseUrl,
    ),
    executorModel: parseString(
      getPref(FIELD_TO_PREF.executorModel, DEFAULT_LIVE_SETTINGS.executorModel),
      DEFAULT_LIVE_SETTINGS.executorModel,
    ),
    vadSilenceMs: parseVadSilenceMs(
      getPref(FIELD_TO_PREF.vadSilenceMs, DEFAULT_LIVE_SETTINGS.vadSilenceMs),
      DEFAULT_LIVE_SETTINGS.vadSilenceMs,
    ),
    frameDedup: parseBoolean(
      getPref(FIELD_TO_PREF.frameDedup, DEFAULT_LIVE_SETTINGS.frameDedup),
      DEFAULT_LIVE_SETTINGS.frameDedup,
    ),
    postActionScreenshot: parseBoolean(
      getPref(FIELD_TO_PREF.postActionScreenshot, DEFAULT_LIVE_SETTINGS.postActionScreenshot),
      DEFAULT_LIVE_SETTINGS.postActionScreenshot,
    ),
    takeoverGuard: parseBoolean(
      getPref(FIELD_TO_PREF.takeoverGuard, DEFAULT_LIVE_SETTINGS.takeoverGuard),
      DEFAULT_LIVE_SETTINGS.takeoverGuard,
    ),
    smoothMouse: parseBoolean(
      getPref(FIELD_TO_PREF.smoothMouse, DEFAULT_LIVE_SETTINGS.smoothMouse),
      DEFAULT_LIVE_SETTINGS.smoothMouse,
    ),
    parkWindowOnClick: parseBoolean(
      getPref(FIELD_TO_PREF.parkWindowOnClick, DEFAULT_LIVE_SETTINGS.parkWindowOnClick),
      DEFAULT_LIVE_SETTINGS.parkWindowOnClick,
    ),
    ocrGrounding: parseBoolean(
      getPref(FIELD_TO_PREF.ocrGrounding, DEFAULT_LIVE_SETTINGS.ocrGrounding),
      DEFAULT_LIVE_SETTINGS.ocrGrounding,
    ),
    fastLocalCommands: parseBoolean(
      getPref(FIELD_TO_PREF.fastLocalCommands, DEFAULT_LIVE_SETTINGS.fastLocalCommands),
      DEFAULT_LIVE_SETTINGS.fastLocalCommands,
    ),
    voiceTransport: parseVoiceTransport(
      getPref(FIELD_TO_PREF.voiceTransport, DEFAULT_LIVE_SETTINGS.voiceTransport),
      DEFAULT_LIVE_SETTINGS.voiceTransport,
    ),
    coderProvider: parseString(
      getPref(FIELD_TO_PREF.coderProvider, DEFAULT_LIVE_SETTINGS.coderProvider),
      DEFAULT_LIVE_SETTINGS.coderProvider,
    ),
    coderModel: parseOptionalString(
      getPref(FIELD_TO_PREF.coderModel, DEFAULT_LIVE_SETTINGS.coderModel),
      DEFAULT_LIVE_SETTINGS.coderModel,
    ),
    speechGatedVision: parseBoolean(
      getPref(FIELD_TO_PREF.speechGatedVision, DEFAULT_LIVE_SETTINGS.speechGatedVision),
      DEFAULT_LIVE_SETTINGS.speechGatedVision,
    ),
    globalEscapeStop: parseBoolean(
      getPref(FIELD_TO_PREF.globalEscapeStop, DEFAULT_LIVE_SETTINGS.globalEscapeStop),
      DEFAULT_LIVE_SETTINGS.globalEscapeStop,
    ),
    autoOpenHud: parseBoolean(
      getPref(FIELD_TO_PREF.autoOpenHud, DEFAULT_LIVE_SETTINGS.autoOpenHud),
      DEFAULT_LIVE_SETTINGS.autoOpenHud,
    ),
    overlayInvisibleToCapture: parseBoolean(
      getPref(
        FIELD_TO_PREF.overlayInvisibleToCapture,
        DEFAULT_LIVE_SETTINGS.overlayInvisibleToCapture,
      ),
      DEFAULT_LIVE_SETTINGS.overlayInvisibleToCapture,
    ),
    customInstructions: parseOptionalString(
      getPref(FIELD_TO_PREF.customInstructions, DEFAULT_LIVE_SETTINGS.customInstructions),
      DEFAULT_LIVE_SETTINGS.customInstructions,
    ),
    hindsightEnabled: parseBoolean(
      getPref(FIELD_TO_PREF.hindsightEnabled, DEFAULT_LIVE_SETTINGS.hindsightEnabled),
      DEFAULT_LIVE_SETTINGS.hindsightEnabled,
    ),
    memoryProvider: (() => {
      const saved = parseMemoryProvider(
        getPref(FIELD_TO_PREF.memoryProvider, DEFAULT_LIVE_SETTINGS.memoryProvider),
        DEFAULT_LIVE_SETTINGS.memoryProvider,
      );
      if (
        saved === 'none' &&
        parseBoolean(getPref(FIELD_TO_PREF.hindsightEnabled, false), false)
      ) {
        return 'hindsight' as const;
      }
      return saved;
    })(),
    memoryBudget: parseBoundedInt(
      getPref(FIELD_TO_PREF.memoryBudget, DEFAULT_LIVE_SETTINGS.memoryBudget),
      DEFAULT_LIVE_SETTINGS.memoryBudget,
      400,
      12000,
    ),
    profileBudget: parseBoundedInt(
      getPref(FIELD_TO_PREF.profileBudget, DEFAULT_LIVE_SETTINGS.profileBudget),
      DEFAULT_LIVE_SETTINGS.profileBudget,
      300,
      8000,
    ),
    hindsightMode: parseHindsightMode(
      getPref(FIELD_TO_PREF.hindsightMode, DEFAULT_LIVE_SETTINGS.hindsightMode),
      DEFAULT_LIVE_SETTINGS.hindsightMode,
    ),
    hindsightBaseUrl: parseString(
      getPref(FIELD_TO_PREF.hindsightBaseUrl, DEFAULT_LIVE_SETTINGS.hindsightBaseUrl),
      DEFAULT_LIVE_SETTINGS.hindsightBaseUrl,
    ),
    hindsightBankId: parseString(
      getPref(FIELD_TO_PREF.hindsightBankId, DEFAULT_LIVE_SETTINGS.hindsightBankId),
      DEFAULT_LIVE_SETTINGS.hindsightBankId,
    ),
    hindsightMirrorToOwnBank: parseBoolean(
      getPref(FIELD_TO_PREF.hindsightMirrorToOwnBank, DEFAULT_LIVE_SETTINGS.hindsightMirrorToOwnBank),
      DEFAULT_LIVE_SETTINGS.hindsightMirrorToOwnBank,
    ),
    hindsightAdditionalBanks: parseOptionalString(
      getPref(FIELD_TO_PREF.hindsightAdditionalBanks, DEFAULT_LIVE_SETTINGS.hindsightAdditionalBanks),
      DEFAULT_LIVE_SETTINGS.hindsightAdditionalBanks,
    ),
    hindsightRecallOnlyBanks: parseOptionalString(
      getPref(FIELD_TO_PREF.hindsightRecallOnlyBanks, DEFAULT_LIVE_SETTINGS.hindsightRecallOnlyBanks),
      DEFAULT_LIVE_SETTINGS.hindsightRecallOnlyBanks,
    ),
    hindsightTrustedProjectFolders: parseOptionalString(
      getPref(FIELD_TO_PREF.hindsightTrustedProjectFolders, DEFAULT_LIVE_SETTINGS.hindsightTrustedProjectFolders),
      DEFAULT_LIVE_SETTINGS.hindsightTrustedProjectFolders,
    ),
    hindsightRecallBudget: parseRecallBudget(
      getPref(FIELD_TO_PREF.hindsightRecallBudget, DEFAULT_LIVE_SETTINGS.hindsightRecallBudget),
      DEFAULT_LIVE_SETTINGS.hindsightRecallBudget,
    ),
    hindsightAutoRecall: parseBoolean(
      getPref(FIELD_TO_PREF.hindsightAutoRecall, DEFAULT_LIVE_SETTINGS.hindsightAutoRecall),
      DEFAULT_LIVE_SETTINGS.hindsightAutoRecall,
    ),
    hindsightAutoRetain: parseBoolean(
      getPref(FIELD_TO_PREF.hindsightAutoRetain, DEFAULT_LIVE_SETTINGS.hindsightAutoRetain),
      DEFAULT_LIVE_SETTINGS.hindsightAutoRetain,
    ),
    customMemoryUrl: parseOptionalString(
      getPref(FIELD_TO_PREF.customMemoryUrl, DEFAULT_LIVE_SETTINGS.customMemoryUrl),
      DEFAULT_LIVE_SETTINGS.customMemoryUrl,
    ),
    customMemoryRecallPath: parseString(
      getPref(FIELD_TO_PREF.customMemoryRecallPath, DEFAULT_LIVE_SETTINGS.customMemoryRecallPath),
      DEFAULT_LIVE_SETTINGS.customMemoryRecallPath,
    ),
    customMemoryRetainPath: parseString(
      getPref(FIELD_TO_PREF.customMemoryRetainPath, DEFAULT_LIVE_SETTINGS.customMemoryRetainPath),
      DEFAULT_LIVE_SETTINGS.customMemoryRetainPath,
    ),
    customMemoryHealthPath: parseString(
      getPref(FIELD_TO_PREF.customMemoryHealthPath, DEFAULT_LIVE_SETTINGS.customMemoryHealthPath),
      DEFAULT_LIVE_SETTINGS.customMemoryHealthPath,
    ),
    localMemoryFilePath: parseOptionalString(
      getPref(FIELD_TO_PREF.localMemoryFilePath, DEFAULT_LIVE_SETTINGS.localMemoryFilePath),
      DEFAULT_LIVE_SETTINGS.localMemoryFilePath,
    ),
    headphonesMode: parseBoolean(
      getPref(FIELD_TO_PREF.headphonesMode, DEFAULT_LIVE_SETTINGS.headphonesMode),
      DEFAULT_LIVE_SETTINGS.headphonesMode,
    ),
    privateMode: parseBoolean(
      getPref(FIELD_TO_PREF.privateMode, DEFAULT_LIVE_SETTINGS.privateMode),
      DEFAULT_LIVE_SETTINGS.privateMode,
    ),
    microJudgeEnabled: parseBoolean(
      getPref(FIELD_TO_PREF.microJudgeEnabled, DEFAULT_LIVE_SETTINGS.microJudgeEnabled),
      DEFAULT_LIVE_SETTINGS.microJudgeEnabled,
    ),
    microJudgeModel: parseString(
      getPref(FIELD_TO_PREF.microJudgeModel, DEFAULT_LIVE_SETTINGS.microJudgeModel),
      DEFAULT_LIVE_SETTINGS.microJudgeModel,
    ),
    mcpServerEnabled: parseBoolean(
      getPref(FIELD_TO_PREF.mcpServerEnabled, DEFAULT_LIVE_SETTINGS.mcpServerEnabled),
      DEFAULT_LIVE_SETTINGS.mcpServerEnabled,
    ),
    mcpServerPort: parseLocalPort(
      getPref(FIELD_TO_PREF.mcpServerPort, DEFAULT_LIVE_SETTINGS.mcpServerPort),
      DEFAULT_LIVE_SETTINGS.mcpServerPort,
    ),
    cdpPort: parseLocalPort(
      getPref(FIELD_TO_PREF.cdpPort, DEFAULT_LIVE_SETTINGS.cdpPort),
      DEFAULT_LIVE_SETTINGS.cdpPort,
    ),
    narrationMode: parseBoolean(
      getPref(FIELD_TO_PREF.narrationMode, DEFAULT_LIVE_SETTINGS.narrationMode),
      DEFAULT_LIVE_SETTINGS.narrationMode,
    ),
    ambientFilterMode: parseAmbientFilterMode(
      getPref(FIELD_TO_PREF.ambientFilterMode, DEFAULT_LIVE_SETTINGS.ambientFilterMode),
      DEFAULT_LIVE_SETTINGS.ambientFilterMode,
    ),
    wakeWords: parseOptionalString(
      getPref(FIELD_TO_PREF.wakeWords, DEFAULT_LIVE_SETTINGS.wakeWords),
      DEFAULT_LIVE_SETTINGS.wakeWords,
    ),
    thinVoiceRouting: parseBoolean(
      getPref(FIELD_TO_PREF.thinVoiceRouting, DEFAULT_LIVE_SETTINGS.thinVoiceRouting),
      DEFAULT_LIVE_SETTINGS.thinVoiceRouting,
    ),
    escalationProvider: parseExecutorProvider(
      getPref(FIELD_TO_PREF.escalationProvider, DEFAULT_LIVE_SETTINGS.escalationProvider),
      DEFAULT_LIVE_SETTINGS.escalationProvider,
    ),
    escalationBaseUrl: parseString(
      getPref(FIELD_TO_PREF.escalationBaseUrl, DEFAULT_LIVE_SETTINGS.escalationBaseUrl),
      DEFAULT_LIVE_SETTINGS.escalationBaseUrl,
    ),
    escalationModel: parseString(
      getPref(FIELD_TO_PREF.escalationModel, DEFAULT_LIVE_SETTINGS.escalationModel),
      DEFAULT_LIVE_SETTINGS.escalationModel,
    ),
    hidePasswordManagers: parseBoolean(
      getPref(FIELD_TO_PREF.hidePasswordManagers, DEFAULT_LIVE_SETTINGS.hidePasswordManagers),
      DEFAULT_LIVE_SETTINGS.hidePasswordManagers,
    ),
    backgroundFirst: parseBoolean(
      getPref(FIELD_TO_PREF.backgroundFirst, DEFAULT_LIVE_SETTINGS.backgroundFirst),
      DEFAULT_LIVE_SETTINGS.backgroundFirst,
    ),
  };
}

export async function saveLiveSettings(patch: Partial<LiveSettings>): Promise<LiveSettings> {
  const current = loadLiveSettings();
  if (patch.accessLevel !== undefined || patch.autoApprove !== undefined) {
    const accessLevel = patch.accessLevel ?? (patch.autoApprove ? 'full' : 'ask');
    patch = { ...patch, accessLevel, autoApprove: accessLevel === 'full' };
  }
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
    speechRate:
      patch.speechRate !== undefined ? parseSpeechRate(patch.speechRate, current.speechRate) : current.speechRate,
    accessLevel:
      patch.accessLevel !== undefined ? parseAccessLevel(patch.accessLevel, current.accessLevel) : current.accessLevel,
    autoApprove:
      patch.autoApprove !== undefined ? parseBoolean(patch.autoApprove, current.autoApprove) : current.autoApprove,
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
    executorMode:
      patch.executorMode !== undefined
        ? parseExecutorMode(patch.executorMode, current.executorMode)
        : current.executorMode,
    executorProvider:
      patch.executorProvider !== undefined
        ? parseExecutorProvider(patch.executorProvider, current.executorProvider)
        : current.executorProvider,
    executorBaseUrl:
      patch.executorBaseUrl !== undefined
        ? parseString(patch.executorBaseUrl, current.executorBaseUrl)
        : current.executorBaseUrl,
    executorModel:
      patch.executorModel !== undefined
        ? parseString(patch.executorModel, current.executorModel)
        : current.executorModel,
    vadSilenceMs:
      patch.vadSilenceMs !== undefined
        ? parseVadSilenceMs(patch.vadSilenceMs, current.vadSilenceMs)
        : current.vadSilenceMs,
    frameDedup:
      patch.frameDedup !== undefined ? parseBoolean(patch.frameDedup, current.frameDedup) : current.frameDedup,
    postActionScreenshot:
      patch.postActionScreenshot !== undefined
        ? parseBoolean(patch.postActionScreenshot, current.postActionScreenshot)
        : current.postActionScreenshot,
    takeoverGuard:
      patch.takeoverGuard !== undefined
        ? parseBoolean(patch.takeoverGuard, current.takeoverGuard)
        : current.takeoverGuard,
    smoothMouse:
      patch.smoothMouse !== undefined ? parseBoolean(patch.smoothMouse, current.smoothMouse) : current.smoothMouse,
    parkWindowOnClick:
      patch.parkWindowOnClick !== undefined
        ? parseBoolean(patch.parkWindowOnClick, current.parkWindowOnClick)
        : current.parkWindowOnClick,
    ocrGrounding:
      patch.ocrGrounding !== undefined ? parseBoolean(patch.ocrGrounding, current.ocrGrounding) : current.ocrGrounding,
    fastLocalCommands:
      patch.fastLocalCommands !== undefined
        ? parseBoolean(patch.fastLocalCommands, current.fastLocalCommands)
        : current.fastLocalCommands,
    voiceTransport:
      patch.voiceTransport !== undefined
        ? parseVoiceTransport(patch.voiceTransport, current.voiceTransport)
        : current.voiceTransport,
    coderProvider:
      patch.coderProvider !== undefined
        ? parseString(patch.coderProvider, current.coderProvider)
        : current.coderProvider,
    coderModel:
      patch.coderModel !== undefined
        ? parseOptionalString(patch.coderModel, current.coderModel)
        : current.coderModel,
    speechGatedVision:
      patch.speechGatedVision !== undefined
        ? parseBoolean(patch.speechGatedVision, current.speechGatedVision)
        : current.speechGatedVision,
    globalEscapeStop:
      patch.globalEscapeStop !== undefined
        ? parseBoolean(patch.globalEscapeStop, current.globalEscapeStop)
        : current.globalEscapeStop,
    autoOpenHud:
      patch.autoOpenHud !== undefined
        ? parseBoolean(patch.autoOpenHud, current.autoOpenHud)
        : current.autoOpenHud,
    overlayInvisibleToCapture:
      patch.overlayInvisibleToCapture !== undefined
        ? parseBoolean(patch.overlayInvisibleToCapture, current.overlayInvisibleToCapture)
        : current.overlayInvisibleToCapture,
    customInstructions:
      patch.customInstructions !== undefined
        ? parseOptionalString(patch.customInstructions, current.customInstructions)
        : current.customInstructions,
    hindsightEnabled:
      patch.memoryProvider !== undefined
        ? patch.memoryProvider === 'hindsight'
        : patch.hindsightEnabled !== undefined
          ? parseBoolean(patch.hindsightEnabled, current.hindsightEnabled)
          : current.hindsightEnabled,
    memoryProvider:
      patch.memoryProvider !== undefined
        ? parseMemoryProvider(patch.memoryProvider, current.memoryProvider)
        : patch.hindsightEnabled !== undefined
          ? parseBoolean(patch.hindsightEnabled, current.hindsightEnabled)
            ? 'hindsight'
            : current.memoryProvider === 'hindsight'
              ? 'none'
              : current.memoryProvider
          : current.memoryProvider,
    memoryBudget:
      patch.memoryBudget !== undefined
        ? parseBoundedInt(patch.memoryBudget, current.memoryBudget, 400, 12000)
        : current.memoryBudget,
    profileBudget:
      patch.profileBudget !== undefined
        ? parseBoundedInt(patch.profileBudget, current.profileBudget, 300, 8000)
        : current.profileBudget,
    hindsightMode:
      patch.hindsightMode !== undefined
        ? parseHindsightMode(patch.hindsightMode, current.hindsightMode)
        : current.hindsightMode,
    hindsightBaseUrl:
      patch.hindsightBaseUrl !== undefined
        ? parseString(patch.hindsightBaseUrl, current.hindsightBaseUrl)
        : current.hindsightBaseUrl,
    hindsightBankId:
      patch.hindsightBankId !== undefined
        ? parseString(patch.hindsightBankId, current.hindsightBankId)
        : current.hindsightBankId,
    hindsightMirrorToOwnBank:
      patch.hindsightMirrorToOwnBank !== undefined
        ? parseBoolean(patch.hindsightMirrorToOwnBank, current.hindsightMirrorToOwnBank)
        : current.hindsightMirrorToOwnBank,
    hindsightAdditionalBanks:
      patch.hindsightAdditionalBanks !== undefined
        ? parseOptionalString(patch.hindsightAdditionalBanks, current.hindsightAdditionalBanks)
        : current.hindsightAdditionalBanks,
    hindsightRecallOnlyBanks:
      patch.hindsightRecallOnlyBanks !== undefined
        ? parseOptionalString(patch.hindsightRecallOnlyBanks, current.hindsightRecallOnlyBanks)
        : current.hindsightRecallOnlyBanks,
    hindsightTrustedProjectFolders:
      patch.hindsightTrustedProjectFolders !== undefined
        ? parseOptionalString(patch.hindsightTrustedProjectFolders, current.hindsightTrustedProjectFolders)
        : current.hindsightTrustedProjectFolders,
    hindsightRecallBudget:
      patch.hindsightRecallBudget !== undefined
        ? parseRecallBudget(patch.hindsightRecallBudget, current.hindsightRecallBudget)
        : current.hindsightRecallBudget,
    hindsightAutoRecall:
      patch.hindsightAutoRecall !== undefined
        ? parseBoolean(patch.hindsightAutoRecall, current.hindsightAutoRecall)
        : current.hindsightAutoRecall,
    hindsightAutoRetain:
      patch.hindsightAutoRetain !== undefined
        ? parseBoolean(patch.hindsightAutoRetain, current.hindsightAutoRetain)
        : current.hindsightAutoRetain,
    customMemoryUrl:
      patch.customMemoryUrl !== undefined
        ? parseOptionalString(patch.customMemoryUrl, current.customMemoryUrl)
        : current.customMemoryUrl,
    customMemoryRecallPath:
      patch.customMemoryRecallPath !== undefined
        ? parseString(patch.customMemoryRecallPath, current.customMemoryRecallPath)
        : current.customMemoryRecallPath,
    customMemoryRetainPath:
      patch.customMemoryRetainPath !== undefined
        ? parseString(patch.customMemoryRetainPath, current.customMemoryRetainPath)
        : current.customMemoryRetainPath,
    customMemoryHealthPath:
      patch.customMemoryHealthPath !== undefined
        ? parseString(patch.customMemoryHealthPath, current.customMemoryHealthPath)
        : current.customMemoryHealthPath,
    localMemoryFilePath:
      patch.localMemoryFilePath !== undefined
        ? parseOptionalString(patch.localMemoryFilePath, current.localMemoryFilePath)
        : current.localMemoryFilePath,
    headphonesMode:
      patch.headphonesMode !== undefined
        ? parseBoolean(patch.headphonesMode, current.headphonesMode)
        : current.headphonesMode,
    privateMode:
      patch.privateMode !== undefined
        ? parseBoolean(patch.privateMode, current.privateMode)
        : current.privateMode,
    microJudgeEnabled:
      patch.microJudgeEnabled !== undefined
        ? parseBoolean(patch.microJudgeEnabled, current.microJudgeEnabled)
        : current.microJudgeEnabled,
    microJudgeModel:
      patch.microJudgeModel !== undefined
        ? parseString(patch.microJudgeModel, current.microJudgeModel)
        : current.microJudgeModel,
    mcpServerEnabled:
      patch.mcpServerEnabled !== undefined
        ? parseBoolean(patch.mcpServerEnabled, current.mcpServerEnabled)
        : current.mcpServerEnabled,
    mcpServerPort:
      patch.mcpServerPort !== undefined
        ? parseLocalPort(patch.mcpServerPort, current.mcpServerPort)
        : current.mcpServerPort,
    cdpPort:
      patch.cdpPort !== undefined
        ? parseLocalPort(patch.cdpPort, current.cdpPort)
        : current.cdpPort,
    narrationMode:
      patch.narrationMode !== undefined
        ? parseBoolean(patch.narrationMode, current.narrationMode)
        : current.narrationMode,
    ambientFilterMode:
      patch.ambientFilterMode !== undefined
        ? parseAmbientFilterMode(patch.ambientFilterMode, current.ambientFilterMode)
        : current.ambientFilterMode,
    wakeWords:
      patch.wakeWords !== undefined
        ? parseOptionalString(patch.wakeWords, current.wakeWords)
        : current.wakeWords,
    thinVoiceRouting:
      patch.thinVoiceRouting !== undefined
        ? parseBoolean(patch.thinVoiceRouting, current.thinVoiceRouting)
        : current.thinVoiceRouting,
    escalationProvider:
      patch.escalationProvider !== undefined
        ? parseExecutorProvider(patch.escalationProvider, current.escalationProvider)
        : current.escalationProvider,
    escalationBaseUrl:
      patch.escalationBaseUrl !== undefined
        ? parseString(patch.escalationBaseUrl, current.escalationBaseUrl)
        : current.escalationBaseUrl,
    escalationModel:
      patch.escalationModel !== undefined
        ? parseString(patch.escalationModel, current.escalationModel)
        : current.escalationModel,
    hidePasswordManagers:
      patch.hidePasswordManagers !== undefined
        ? parseBoolean(patch.hidePasswordManagers, current.hidePasswordManagers)
        : current.hidePasswordManagers,
    backgroundFirst:
      patch.backgroundFirst !== undefined
        ? parseBoolean(patch.backgroundFirst, current.backgroundFirst)
        : current.backgroundFirst,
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
  if (patch.speechRate !== undefined) backendPatch.speechRate = merged.speechRate;
  if (patch.accessLevel !== undefined) backendPatch.accessLevel = merged.accessLevel;
  if (patch.autoApprove !== undefined) backendPatch.autoApprove = merged.autoApprove;
  if (patch.endpointingMs !== undefined) backendPatch.endpointingMs = merged.endpointingMs;
  if (patch.interruptionMode !== undefined) backendPatch.interruptionMode = merged.interruptionMode;
  if (patch.executorMode !== undefined) backendPatch.executorMode = merged.executorMode;
  if (patch.executorProvider !== undefined) backendPatch.executorProvider = merged.executorProvider;
  if (patch.executorBaseUrl !== undefined) backendPatch.executorBaseUrl = merged.executorBaseUrl;
  if (patch.executorModel !== undefined) backendPatch.executorModel = merged.executorModel;
  if (patch.vadSilenceMs !== undefined) backendPatch.vadSilenceMs = merged.vadSilenceMs;
  if (patch.frameDedup !== undefined) backendPatch.frameDedup = merged.frameDedup;
  if (patch.postActionScreenshot !== undefined) backendPatch.postActionScreenshot = merged.postActionScreenshot;
  if (patch.takeoverGuard !== undefined) backendPatch.takeoverGuard = merged.takeoverGuard;
  if (patch.smoothMouse !== undefined) backendPatch.smoothMouse = merged.smoothMouse;
  if (patch.parkWindowOnClick !== undefined) backendPatch.parkWindowOnClick = merged.parkWindowOnClick;
  if (patch.ocrGrounding !== undefined) backendPatch.ocrGrounding = merged.ocrGrounding;
  if (patch.fastLocalCommands !== undefined) backendPatch.fastLocalCommands = merged.fastLocalCommands;
  if (patch.voiceTransport !== undefined) backendPatch.voiceTransport = merged.voiceTransport;
  if (patch.coderProvider !== undefined) backendPatch.coderProvider = merged.coderProvider;
  if (patch.coderModel !== undefined) backendPatch.coderModel = merged.coderModel;
  if (patch.speechGatedVision !== undefined) backendPatch.speechGatedVision = merged.speechGatedVision;
  if (patch.globalEscapeStop !== undefined) backendPatch.globalEscapeStop = merged.globalEscapeStop;
  if (patch.autoOpenHud !== undefined) backendPatch.autoOpenHud = merged.autoOpenHud;
  if (patch.overlayInvisibleToCapture !== undefined)
    backendPatch.overlayInvisibleToCapture = merged.overlayInvisibleToCapture;
  if (patch.customInstructions !== undefined) backendPatch.customInstructions = merged.customInstructions;
  if (patch.hindsightEnabled !== undefined) backendPatch.hindsightEnabled = merged.hindsightEnabled;
  if (patch.memoryProvider !== undefined) backendPatch.memoryProvider = merged.memoryProvider;
  if (patch.memoryBudget !== undefined) backendPatch.memoryBudget = merged.memoryBudget;
  if (patch.profileBudget !== undefined) backendPatch.profileBudget = merged.profileBudget;
  if (patch.hindsightMode !== undefined) backendPatch.hindsightMode = merged.hindsightMode;
  if (patch.hindsightBaseUrl !== undefined) backendPatch.hindsightBaseUrl = merged.hindsightBaseUrl;
  if (patch.hindsightBankId !== undefined) backendPatch.hindsightBankId = merged.hindsightBankId;
  if (patch.hindsightMirrorToOwnBank !== undefined) backendPatch.hindsightMirrorToOwnBank = merged.hindsightMirrorToOwnBank;
  if (patch.hindsightAdditionalBanks !== undefined) backendPatch.hindsightAdditionalBanks = merged.hindsightAdditionalBanks;
  if (patch.hindsightRecallOnlyBanks !== undefined) backendPatch.hindsightRecallOnlyBanks = merged.hindsightRecallOnlyBanks;
  if (patch.hindsightTrustedProjectFolders !== undefined) backendPatch.hindsightTrustedProjectFolders = merged.hindsightTrustedProjectFolders;
  if (patch.hindsightRecallBudget !== undefined) backendPatch.hindsightRecallBudget = merged.hindsightRecallBudget;
  if (patch.hindsightAutoRecall !== undefined) backendPatch.hindsightAutoRecall = merged.hindsightAutoRecall;
  if (patch.hindsightAutoRetain !== undefined) backendPatch.hindsightAutoRetain = merged.hindsightAutoRetain;
  if (patch.customMemoryUrl !== undefined) backendPatch.customMemoryUrl = merged.customMemoryUrl;
  if (patch.customMemoryRecallPath !== undefined) backendPatch.customMemoryRecallPath = merged.customMemoryRecallPath;
  if (patch.customMemoryRetainPath !== undefined) backendPatch.customMemoryRetainPath = merged.customMemoryRetainPath;
  if (patch.customMemoryHealthPath !== undefined) backendPatch.customMemoryHealthPath = merged.customMemoryHealthPath;
  if (patch.localMemoryFilePath !== undefined) backendPatch.localMemoryFilePath = merged.localMemoryFilePath;
  if (patch.headphonesMode !== undefined) backendPatch.headphonesMode = merged.headphonesMode;
  if (patch.privateMode !== undefined) backendPatch.privateMode = merged.privateMode;
  if (patch.microJudgeEnabled !== undefined) backendPatch.microJudgeEnabled = merged.microJudgeEnabled;
  if (patch.microJudgeModel !== undefined) backendPatch.microJudgeModel = merged.microJudgeModel;
  if (patch.mcpServerEnabled !== undefined) backendPatch.mcpServerEnabled = merged.mcpServerEnabled;
  if (patch.mcpServerPort !== undefined) backendPatch.mcpServerPort = merged.mcpServerPort;
  if (patch.cdpPort !== undefined) backendPatch.cdpPort = merged.cdpPort;
  if (patch.narrationMode !== undefined) backendPatch.narrationMode = merged.narrationMode;
  if (patch.ambientFilterMode !== undefined) backendPatch.ambientFilterMode = merged.ambientFilterMode;
  if (patch.wakeWords !== undefined) backendPatch.wakeWords = merged.wakeWords;
  if (patch.thinVoiceRouting !== undefined) backendPatch.thinVoiceRouting = merged.thinVoiceRouting;
  if (patch.escalationProvider !== undefined) backendPatch.escalationProvider = merged.escalationProvider;
  if (patch.escalationBaseUrl !== undefined) backendPatch.escalationBaseUrl = merged.escalationBaseUrl;
  if (patch.escalationModel !== undefined) backendPatch.escalationModel = merged.escalationModel;
  if (patch.hidePasswordManagers !== undefined) backendPatch.hidePasswordManagers = merged.hidePasswordManagers;
  if (patch.backgroundFirst !== undefined) backendPatch.backgroundFirst = merged.backgroundFirst;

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
          speechRate: parseSpeechRate(back.speechRate ?? back.speech_rate, merged.speechRate),
          accessLevel: parseAccessLevel(back.accessLevel, merged.accessLevel),
          autoApprove: parseBoolean(back.autoApprove ?? back.auto_approve, merged.autoApprove),
          endpointingMs: parseEndpointingMs(back.endpointingMs, merged.endpointingMs),
          interruptionMode: parseInterruptionMode(back.interruptionMode, merged.interruptionMode),
          executorMode: parseExecutorMode(back.executorMode, merged.executorMode),
          executorProvider: parseExecutorProvider(back.executorProvider, merged.executorProvider),
          executorBaseUrl: parseString(back.executorBaseUrl, merged.executorBaseUrl),
          executorModel: parseString(back.executorModel, merged.executorModel),
          vadSilenceMs: parseVadSilenceMs(back.vadSilenceMs, merged.vadSilenceMs),
          frameDedup: parseBoolean(back.frameDedup, merged.frameDedup),
          postActionScreenshot: parseBoolean(back.postActionScreenshot, merged.postActionScreenshot),
          takeoverGuard: parseBoolean(back.takeoverGuard, merged.takeoverGuard),
          smoothMouse: parseBoolean(back.smoothMouse, merged.smoothMouse),
          parkWindowOnClick: parseBoolean(back.parkWindowOnClick, merged.parkWindowOnClick),
          ocrGrounding: parseBoolean(back.ocrGrounding, merged.ocrGrounding),
          fastLocalCommands: parseBoolean(back.fastLocalCommands, merged.fastLocalCommands),
          voiceTransport: parseVoiceTransport(back.voiceTransport, merged.voiceTransport),
          coderProvider: parseString(back.coderProvider, merged.coderProvider),
          coderModel: parseOptionalString(back.coderModel, merged.coderModel),
          speechGatedVision: parseBoolean(back.speechGatedVision, merged.speechGatedVision),
          globalEscapeStop: parseBoolean(back.globalEscapeStop, merged.globalEscapeStop),
          autoOpenHud: parseBoolean(back.autoOpenHud, merged.autoOpenHud),
          overlayInvisibleToCapture: parseBoolean(
            back.overlayInvisibleToCapture,
            merged.overlayInvisibleToCapture,
          ),
          customInstructions: parseOptionalString(back.customInstructions, merged.customInstructions),
          hindsightEnabled: parseBoolean(back.hindsightEnabled, merged.hindsightEnabled),
          memoryProvider: parseMemoryProvider(back.memoryProvider, merged.memoryProvider),
          memoryBudget: parseBoundedInt(back.memoryBudget, merged.memoryBudget, 400, 12000),
          profileBudget: parseBoundedInt(back.profileBudget, merged.profileBudget, 300, 8000),
          hindsightMode: parseHindsightMode(back.hindsightMode, merged.hindsightMode),
          hindsightBaseUrl: parseString(back.hindsightBaseUrl, merged.hindsightBaseUrl),
          hindsightBankId: parseString(back.hindsightBankId, merged.hindsightBankId),
          hindsightMirrorToOwnBank: parseBoolean(back.hindsightMirrorToOwnBank, merged.hindsightMirrorToOwnBank),
          hindsightAdditionalBanks: parseOptionalString(back.hindsightAdditionalBanks, merged.hindsightAdditionalBanks),
          hindsightRecallOnlyBanks: parseOptionalString(back.hindsightRecallOnlyBanks, merged.hindsightRecallOnlyBanks),
          hindsightTrustedProjectFolders: parseOptionalString(
            back.hindsightTrustedProjectFolders,
            merged.hindsightTrustedProjectFolders,
          ),
          hindsightRecallBudget: parseRecallBudget(back.hindsightRecallBudget, merged.hindsightRecallBudget),
          hindsightAutoRecall: parseBoolean(back.hindsightAutoRecall, merged.hindsightAutoRecall),
          hindsightAutoRetain: parseBoolean(back.hindsightAutoRetain, merged.hindsightAutoRetain),
          customMemoryUrl: parseOptionalString(back.customMemoryUrl, merged.customMemoryUrl),
          customMemoryRecallPath: parseString(back.customMemoryRecallPath, merged.customMemoryRecallPath),
          customMemoryRetainPath: parseString(back.customMemoryRetainPath, merged.customMemoryRetainPath),
          customMemoryHealthPath: parseString(back.customMemoryHealthPath, merged.customMemoryHealthPath),
          localMemoryFilePath: parseOptionalString(back.localMemoryFilePath, merged.localMemoryFilePath),
          headphonesMode: parseBoolean(back.headphonesMode, merged.headphonesMode),
          privateMode: parseBoolean(back.privateMode, merged.privateMode),
          microJudgeEnabled: parseBoolean(back.microJudgeEnabled, merged.microJudgeEnabled),
          microJudgeModel: parseString(back.microJudgeModel, merged.microJudgeModel),
          mcpServerEnabled: parseBoolean(back.mcpServerEnabled, merged.mcpServerEnabled),
          mcpServerPort: parseLocalPort(back.mcpServerPort, merged.mcpServerPort),
          cdpPort: parseLocalPort(back.cdpPort, merged.cdpPort),
          narrationMode: parseBoolean(back.narrationMode, merged.narrationMode),
          ambientFilterMode: parseAmbientFilterMode(back.ambientFilterMode, merged.ambientFilterMode),
          wakeWords: parseOptionalString(back.wakeWords, merged.wakeWords),
          thinVoiceRouting: parseBoolean(back.thinVoiceRouting, merged.thinVoiceRouting),
          escalationProvider: parseExecutorProvider(back.escalationProvider, merged.escalationProvider),
          escalationBaseUrl: parseString(back.escalationBaseUrl, merged.escalationBaseUrl),
          escalationModel: parseString(back.escalationModel, merged.escalationModel),
          hidePasswordManagers: parseBoolean(back.hidePasswordManagers, merged.hidePasswordManagers),
          backgroundFirst: parseBoolean(back.backgroundFirst, merged.backgroundFirst),
        };
      }
    } catch (err) {
      invokeFailed = true;
      if (patch.mcpServers !== undefined || patch.accessLevel !== undefined) throw err;
    }
  }

  if (!invokeFailed) {
    await Promise.all([
      setPref(FIELD_TO_PREF.model, result.model),
      setPref(FIELD_TO_PREF.voice, result.voice),
      setPref(FIELD_TO_PREF.language, result.language),
      setPref(FIELD_TO_PREF.mcpServers, result.mcpServers),
      setPref(FIELD_TO_PREF.agentVolume, result.agentVolume),
      setPref(FIELD_TO_PREF.speechRate, result.speechRate),
      setPref(FIELD_TO_PREF.accessLevel, result.accessLevel),
      setPref(FIELD_TO_PREF.autoApprove, result.autoApprove),
      setPref(FIELD_TO_PREF.endpointingMs, result.endpointingMs),
      setPref(FIELD_TO_PREF.interruptionMode, result.interruptionMode),
      setPref(FIELD_TO_PREF.saveSessions, result.saveSessions),
      setPref(FIELD_TO_PREF.autoCleanupDays, result.autoCleanupDays),
      setPref(FIELD_TO_PREF.maxSavedSessions, result.maxSavedSessions),
      setPref(FIELD_TO_PREF.injectPreviousContext, result.injectPreviousContext),
      setPref(FIELD_TO_PREF.executorMode, result.executorMode),
      setPref(FIELD_TO_PREF.executorProvider, result.executorProvider),
      setPref(FIELD_TO_PREF.executorBaseUrl, result.executorBaseUrl),
      setPref(FIELD_TO_PREF.executorModel, result.executorModel),
      setPref(FIELD_TO_PREF.vadSilenceMs, result.vadSilenceMs),
      setPref(FIELD_TO_PREF.frameDedup, result.frameDedup),
      setPref(FIELD_TO_PREF.postActionScreenshot, result.postActionScreenshot),
      setPref(FIELD_TO_PREF.takeoverGuard, result.takeoverGuard),
      setPref(FIELD_TO_PREF.smoothMouse, result.smoothMouse),
      setPref(FIELD_TO_PREF.parkWindowOnClick, result.parkWindowOnClick),
      setPref(FIELD_TO_PREF.ocrGrounding, result.ocrGrounding),
      setPref(FIELD_TO_PREF.fastLocalCommands, result.fastLocalCommands),
      setPref(FIELD_TO_PREF.voiceTransport, result.voiceTransport),
      setPref(FIELD_TO_PREF.coderProvider, result.coderProvider),
      setPref(FIELD_TO_PREF.coderModel, result.coderModel),
      setPref(FIELD_TO_PREF.speechGatedVision, result.speechGatedVision),
      setPref(FIELD_TO_PREF.globalEscapeStop, result.globalEscapeStop),
      setPref(FIELD_TO_PREF.autoOpenHud, result.autoOpenHud),
      setPref(FIELD_TO_PREF.overlayInvisibleToCapture, result.overlayInvisibleToCapture),
      setPref(FIELD_TO_PREF.customInstructions, result.customInstructions),
      setPref(FIELD_TO_PREF.hindsightEnabled, result.hindsightEnabled),
      setPref(FIELD_TO_PREF.memoryProvider, result.memoryProvider),
      setPref(FIELD_TO_PREF.memoryBudget, result.memoryBudget),
      setPref(FIELD_TO_PREF.profileBudget, result.profileBudget),
      setPref(FIELD_TO_PREF.hindsightMode, result.hindsightMode),
      setPref(FIELD_TO_PREF.hindsightBaseUrl, result.hindsightBaseUrl),
      setPref(FIELD_TO_PREF.hindsightBankId, result.hindsightBankId),
      setPref(FIELD_TO_PREF.hindsightMirrorToOwnBank, result.hindsightMirrorToOwnBank),
      setPref(FIELD_TO_PREF.hindsightAdditionalBanks, result.hindsightAdditionalBanks),
      setPref(FIELD_TO_PREF.hindsightRecallOnlyBanks, result.hindsightRecallOnlyBanks),
      setPref(FIELD_TO_PREF.hindsightTrustedProjectFolders, result.hindsightTrustedProjectFolders),
      setPref(FIELD_TO_PREF.hindsightRecallBudget, result.hindsightRecallBudget),
      setPref(FIELD_TO_PREF.hindsightAutoRecall, result.hindsightAutoRecall),
      setPref(FIELD_TO_PREF.hindsightAutoRetain, result.hindsightAutoRetain),
      setPref(FIELD_TO_PREF.customMemoryUrl, result.customMemoryUrl),
      setPref(FIELD_TO_PREF.customMemoryRecallPath, result.customMemoryRecallPath),
      setPref(FIELD_TO_PREF.customMemoryRetainPath, result.customMemoryRetainPath),
      setPref(FIELD_TO_PREF.customMemoryHealthPath, result.customMemoryHealthPath),
      setPref(FIELD_TO_PREF.localMemoryFilePath, result.localMemoryFilePath),
      setPref(FIELD_TO_PREF.headphonesMode, result.headphonesMode),
      setPref(FIELD_TO_PREF.privateMode, result.privateMode),
      setPref(FIELD_TO_PREF.microJudgeEnabled, result.microJudgeEnabled),
      setPref(FIELD_TO_PREF.microJudgeModel, result.microJudgeModel),
      setPref(FIELD_TO_PREF.mcpServerEnabled, result.mcpServerEnabled),
      setPref(FIELD_TO_PREF.mcpServerPort, result.mcpServerPort),
      setPref(FIELD_TO_PREF.cdpPort, result.cdpPort),
      setPref(FIELD_TO_PREF.narrationMode, result.narrationMode),
      setPref(FIELD_TO_PREF.ambientFilterMode, result.ambientFilterMode),
      setPref(FIELD_TO_PREF.wakeWords, result.wakeWords),
      setPref(FIELD_TO_PREF.thinVoiceRouting, result.thinVoiceRouting),
      setPref(FIELD_TO_PREF.escalationProvider, result.escalationProvider),
      setPref(FIELD_TO_PREF.escalationBaseUrl, result.escalationBaseUrl),
      setPref(FIELD_TO_PREF.escalationModel, result.escalationModel),
      setPref(FIELD_TO_PREF.hidePasswordManagers, result.hidePasswordManagers),
      setPref(FIELD_TO_PREF.backgroundFirst, result.backgroundFirst),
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
  const auto = back.autoApprove ?? back.auto_approve;
  const accessLevel = parseAccessLevel(back.accessLevel ?? back.access_level,
    typeof auto === 'boolean' ? (auto ? 'full' : 'ask') : current.accessLevel);
  const next: LiveSettings = {
    ...current,
    model: parseString(back.model, current.model),
    voice: parseString(back.voice, current.voice),
    language: parseString(back.language, current.language),
    mcpServers: parseMcpServers(back.mcpServers ?? back.mcp_servers, current.mcpServers),
    agentVolume: parseVolume(back.volume ?? back.agentVolume, current.agentVolume),
    speechRate: parseSpeechRate(back.speechRate ?? back.speech_rate, current.speechRate),
    accessLevel,
    autoApprove: accessLevel === 'full',
    endpointingMs: parseEndpointingMs(back.endpointingMs ?? back.endpointing_ms, current.endpointingMs),
    interruptionMode: parseInterruptionMode(
      back.interruptionMode ?? back.interruption_mode,
      current.interruptionMode,
    ),
    executorMode: parseExecutorMode(back.executorMode ?? back.executor_mode, current.executorMode),
    executorProvider: parseExecutorProvider(
      back.executorProvider ?? back.executor_provider,
      current.executorProvider,
    ),
    executorBaseUrl: parseString(back.executorBaseUrl ?? back.executor_base_url, current.executorBaseUrl),
    executorModel: parseString(back.executorModel ?? back.executor_model, current.executorModel),
    vadSilenceMs: parseVadSilenceMs(back.vadSilenceMs ?? back.vad_silence_ms, current.vadSilenceMs),
    frameDedup: parseBoolean(back.frameDedup ?? back.frame_dedup, current.frameDedup),
    postActionScreenshot: parseBoolean(
      back.postActionScreenshot ?? back.post_action_screenshot,
      current.postActionScreenshot,
    ),
    takeoverGuard: parseBoolean(back.takeoverGuard ?? back.takeover_guard, current.takeoverGuard),
    smoothMouse: parseBoolean(back.smoothMouse ?? back.smooth_mouse, current.smoothMouse),
    parkWindowOnClick: parseBoolean(
      back.parkWindowOnClick ?? back.park_window_on_click,
      current.parkWindowOnClick,
    ),
    ocrGrounding: parseBoolean(back.ocrGrounding ?? back.ocr_grounding, current.ocrGrounding),
    fastLocalCommands: parseBoolean(
      back.fastLocalCommands ?? back.fast_local_commands,
      current.fastLocalCommands,
    ),
    voiceTransport: parseVoiceTransport(back.voiceTransport ?? back.voice_transport, current.voiceTransport),
    coderProvider: parseString(back.coderProvider ?? back.coder_provider, current.coderProvider),
    coderModel: parseOptionalString(back.coderModel ?? back.coder_model, current.coderModel),
    speechGatedVision: parseBoolean(
      back.speechGatedVision ?? back.speech_gated_vision,
      current.speechGatedVision,
    ),
    globalEscapeStop: parseBoolean(back.globalEscapeStop ?? back.global_escape_stop, current.globalEscapeStop),
    autoOpenHud: parseBoolean(back.autoOpenHud ?? back.auto_open_hud, current.autoOpenHud),
    overlayInvisibleToCapture: parseBoolean(
      back.overlayInvisibleToCapture ?? back.overlay_invisible_to_capture,
      current.overlayInvisibleToCapture,
    ),
    customInstructions: parseOptionalString(
      back.customInstructions ?? back.custom_instructions,
      current.customInstructions,
    ),
    hindsightEnabled: parseBoolean(back.hindsightEnabled ?? back.hindsight_enabled, current.hindsightEnabled),
    memoryProvider: parseMemoryProvider(back.memoryProvider ?? back.memory_provider, current.memoryProvider),
    memoryBudget: parseBoundedInt(back.memoryBudget ?? back.memory_budget, current.memoryBudget, 400, 12000),
    profileBudget: parseBoundedInt(back.profileBudget ?? back.profile_budget, current.profileBudget, 300, 8000),
    hindsightMode: parseHindsightMode(back.hindsightMode ?? back.hindsight_mode, current.hindsightMode),
    hindsightBaseUrl: parseString(back.hindsightBaseUrl ?? back.hindsight_base_url, current.hindsightBaseUrl),
    hindsightBankId: parseString(back.hindsightBankId ?? back.hindsight_bank_id, current.hindsightBankId),
    hindsightMirrorToOwnBank: parseBoolean(
      back.hindsightMirrorToOwnBank ?? back.hindsight_mirror_to_own_bank,
      current.hindsightMirrorToOwnBank,
    ),
    hindsightAdditionalBanks: parseOptionalString(
      back.hindsightAdditionalBanks ?? back.hindsight_additional_banks,
      current.hindsightAdditionalBanks,
    ),
    hindsightRecallOnlyBanks: parseOptionalString(
      back.hindsightRecallOnlyBanks ?? back.hindsight_recall_only_banks,
      current.hindsightRecallOnlyBanks,
    ),
    hindsightTrustedProjectFolders: parseOptionalString(
      back.hindsightTrustedProjectFolders ?? back.hindsight_trusted_project_folders,
      current.hindsightTrustedProjectFolders,
    ),
    hindsightRecallBudget: parseRecallBudget(
      back.hindsightRecallBudget ?? back.hindsight_recall_budget,
      current.hindsightRecallBudget,
    ),
    hindsightAutoRecall: parseBoolean(
      back.hindsightAutoRecall ?? back.hindsight_auto_recall,
      current.hindsightAutoRecall,
    ),
    hindsightAutoRetain: parseBoolean(
      back.hindsightAutoRetain ?? back.hindsight_auto_retain,
      current.hindsightAutoRetain,
    ),
    customMemoryUrl: parseOptionalString(
      back.customMemoryUrl ?? back.custom_memory_url,
      current.customMemoryUrl,
    ),
    customMemoryRecallPath: parseString(
      back.customMemoryRecallPath ?? back.custom_memory_recall_path,
      current.customMemoryRecallPath,
    ),
    customMemoryRetainPath: parseString(
      back.customMemoryRetainPath ?? back.custom_memory_retain_path,
      current.customMemoryRetainPath,
    ),
    customMemoryHealthPath: parseString(
      back.customMemoryHealthPath ?? back.custom_memory_health_path,
      current.customMemoryHealthPath,
    ),
    localMemoryFilePath: parseOptionalString(
      back.localMemoryFilePath ?? back.local_memory_file_path,
      current.localMemoryFilePath,
    ),
    headphonesMode: parseBoolean(
      back.headphonesMode ?? back.headphones_mode,
      current.headphonesMode,
    ),
    privateMode: parseBoolean(back.privateMode ?? back.private_mode, current.privateMode),
    microJudgeEnabled: parseBoolean(back.microJudgeEnabled ?? back.micro_judge_enabled, current.microJudgeEnabled),
    microJudgeModel: parseString(back.microJudgeModel ?? back.micro_judge_model, current.microJudgeModel),
    mcpServerEnabled: parseBoolean(back.mcpServerEnabled ?? back.mcp_server_enabled, current.mcpServerEnabled),
    mcpServerPort: parseLocalPort(back.mcpServerPort ?? back.mcp_server_port, current.mcpServerPort),
    cdpPort: parseLocalPort(back.cdpPort ?? back.cdp_port, current.cdpPort),
    narrationMode: parseBoolean(back.narrationMode ?? back.narration_mode, current.narrationMode),
    ambientFilterMode: parseAmbientFilterMode(
      back.ambientFilterMode ?? back.ambient_filter_mode,
      current.ambientFilterMode,
    ),
    wakeWords: parseOptionalString(back.wakeWords ?? back.wake_words, current.wakeWords),
    thinVoiceRouting: parseBoolean(
      back.thinVoiceRouting ?? back.thin_voice_routing,
      current.thinVoiceRouting,
    ),
    escalationProvider: parseExecutorProvider(
      back.escalationProvider ?? back.escalation_provider,
      current.escalationProvider,
    ),
    escalationBaseUrl: parseString(
      back.escalationBaseUrl ?? back.escalation_base_url,
      current.escalationBaseUrl,
    ),
    escalationModel: parseString(
      back.escalationModel ?? back.escalation_model,
      current.escalationModel,
    ),
    hidePasswordManagers: parseBoolean(
      back.hidePasswordManagers ?? back.hide_password_managers,
      current.hidePasswordManagers,
    ),
    backgroundFirst: parseBoolean(
      back.backgroundFirst ?? back.background_first,
      current.backgroundFirst,
    ),
  };

  await Promise.all([
    setPref(FIELD_TO_PREF.model, next.model),
    setPref(FIELD_TO_PREF.voice, next.voice),
    setPref(FIELD_TO_PREF.language, next.language),
    setPref(FIELD_TO_PREF.mcpServers, next.mcpServers),
    setPref(FIELD_TO_PREF.agentVolume, next.agentVolume),
    setPref(FIELD_TO_PREF.speechRate, next.speechRate),
    setPref(FIELD_TO_PREF.accessLevel, next.accessLevel),
    setPref(FIELD_TO_PREF.autoApprove, next.autoApprove),
    setPref(FIELD_TO_PREF.endpointingMs, next.endpointingMs),
    setPref(FIELD_TO_PREF.interruptionMode, next.interruptionMode),
    setPref(FIELD_TO_PREF.executorMode, next.executorMode),
    setPref(FIELD_TO_PREF.executorProvider, next.executorProvider),
    setPref(FIELD_TO_PREF.executorBaseUrl, next.executorBaseUrl),
    setPref(FIELD_TO_PREF.executorModel, next.executorModel),
    setPref(FIELD_TO_PREF.vadSilenceMs, next.vadSilenceMs),
    setPref(FIELD_TO_PREF.frameDedup, next.frameDedup),
    setPref(FIELD_TO_PREF.postActionScreenshot, next.postActionScreenshot),
    setPref(FIELD_TO_PREF.takeoverGuard, next.takeoverGuard),
    setPref(FIELD_TO_PREF.smoothMouse, next.smoothMouse),
    setPref(FIELD_TO_PREF.parkWindowOnClick, next.parkWindowOnClick),
    setPref(FIELD_TO_PREF.ocrGrounding, next.ocrGrounding),
    setPref(FIELD_TO_PREF.fastLocalCommands, next.fastLocalCommands),
    setPref(FIELD_TO_PREF.voiceTransport, next.voiceTransport),
    setPref(FIELD_TO_PREF.coderProvider, next.coderProvider),
    setPref(FIELD_TO_PREF.coderModel, next.coderModel),
    setPref(FIELD_TO_PREF.speechGatedVision, next.speechGatedVision),
    setPref(FIELD_TO_PREF.globalEscapeStop, next.globalEscapeStop),
    setPref(FIELD_TO_PREF.autoOpenHud, next.autoOpenHud),
    setPref(FIELD_TO_PREF.customInstructions, next.customInstructions),
    setPref(FIELD_TO_PREF.hindsightEnabled, next.hindsightEnabled),
    setPref(FIELD_TO_PREF.memoryProvider, next.memoryProvider),
    setPref(FIELD_TO_PREF.memoryBudget, next.memoryBudget),
    setPref(FIELD_TO_PREF.profileBudget, next.profileBudget),
    setPref(FIELD_TO_PREF.hindsightMode, next.hindsightMode),
    setPref(FIELD_TO_PREF.hindsightBaseUrl, next.hindsightBaseUrl),
    setPref(FIELD_TO_PREF.hindsightBankId, next.hindsightBankId),
    setPref(FIELD_TO_PREF.hindsightMirrorToOwnBank, next.hindsightMirrorToOwnBank),
    setPref(FIELD_TO_PREF.hindsightAdditionalBanks, next.hindsightAdditionalBanks),
    setPref(FIELD_TO_PREF.hindsightRecallOnlyBanks, next.hindsightRecallOnlyBanks),
    setPref(FIELD_TO_PREF.hindsightTrustedProjectFolders, next.hindsightTrustedProjectFolders),
    setPref(FIELD_TO_PREF.hindsightRecallBudget, next.hindsightRecallBudget),
    setPref(FIELD_TO_PREF.hindsightAutoRecall, next.hindsightAutoRecall),
    setPref(FIELD_TO_PREF.hindsightAutoRetain, next.hindsightAutoRetain),
    setPref(FIELD_TO_PREF.customMemoryUrl, next.customMemoryUrl),
    setPref(FIELD_TO_PREF.customMemoryRecallPath, next.customMemoryRecallPath),
    setPref(FIELD_TO_PREF.customMemoryRetainPath, next.customMemoryRetainPath),
    setPref(FIELD_TO_PREF.customMemoryHealthPath, next.customMemoryHealthPath),
    setPref(FIELD_TO_PREF.localMemoryFilePath, next.localMemoryFilePath),
    setPref(FIELD_TO_PREF.headphonesMode, next.headphonesMode),
    setPref(FIELD_TO_PREF.privateMode, next.privateMode),
    setPref(FIELD_TO_PREF.microJudgeEnabled, next.microJudgeEnabled),
    setPref(FIELD_TO_PREF.microJudgeModel, next.microJudgeModel),
    setPref(FIELD_TO_PREF.mcpServerEnabled, next.mcpServerEnabled),
    setPref(FIELD_TO_PREF.mcpServerPort, next.mcpServerPort),
    setPref(FIELD_TO_PREF.cdpPort, next.cdpPort),
    setPref(FIELD_TO_PREF.narrationMode, next.narrationMode),
    setPref(FIELD_TO_PREF.ambientFilterMode, next.ambientFilterMode),
    setPref(FIELD_TO_PREF.wakeWords, next.wakeWords),
    setPref(FIELD_TO_PREF.thinVoiceRouting, next.thinVoiceRouting),
    setPref(FIELD_TO_PREF.escalationProvider, next.escalationProvider),
    setPref(FIELD_TO_PREF.escalationBaseUrl, next.escalationBaseUrl),
    setPref(FIELD_TO_PREF.escalationModel, next.escalationModel),
    setPref(FIELD_TO_PREF.hidePasswordManagers, next.hidePasswordManagers),
    setPref(FIELD_TO_PREF.backgroundFirst, next.backgroundFirst),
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
