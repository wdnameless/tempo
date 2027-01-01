import React, { useEffect, useState, useRef, useMemo } from 'react';
import {
  Mic,
  MicOff,
  Square,
  Eye,
  ShieldAlert,
  ShieldCheck,
  Settings,
  AlertCircle,
  MousePointerClick,
  Volume2,
  VolumeX,
  Pause,
  Keyboard,
  Trash2,
  X,
  Loader2,
  Send,
  SlidersHorizontal,
  Play,
  BookMarked,
  Brain,
  Zap,
  Sparkles,
  CheckCircle2,
  XCircle,
  Terminal,
  FileCode,
  Search,
  Wrench,
  ChevronDown,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import { isScrollNearBottom } from './scroll';
import {
  LiveVoice,
  type LiveStatus,
  type LiveTurn,
  type LiveErrorCode,
  type LiveJob,
  type LiveJobStatus,
  type LiveMonitorInfo,
  type LiveTelemetrySnapshot,
  type LiveActionLogEvent,
  type HindsightMemoryItem,
  type AdaptiveProfile,
} from '../services/liveVoice';
import { I18nService } from '../services/i18n';
import { setCurrentScreen } from '../services/liveTools';
import {
  loadLiveSettings,
  saveLiveSettings,
  subscribeLiveSettings,
} from '../services/liveSettings';
import { findVoiceInCatalog, useLiveModels, useLiveVoices, isSavedVoiceValid } from '../services/liveCatalog';
import { loadLiveHistory, appendLiveHistory, clearLiveHistory } from '../services/liveHistory';
import {
  loadLiveSessions,
  createLiveSession,
  appendTurnToLiveSession,
  deleteLiveSession,
  getActiveLiveSessionId,
} from '../services/liveSessions';
import { AgentPresence } from './AgentPresence';
import { LiveAudioVisualizer } from './LiveAudioVisualizer';
import { useLiveModes } from '../services/liveModes';
import { LiveModelPicker } from './LiveModelPicker';
import { ReasoningModelPicker } from './ReasoningModelPicker';
import { UserRulesPanel } from './UserRulesPanel';
import { LiveTasksDrawer } from './LiveTasksDrawer';
import { useLiveTasks } from '../services/liveTasks';
import { estimateLiveContextUsage } from '../services/contextMeter';
import { ContextMeter } from './ContextMeter';

import { getPref, setPref } from '../services/settings';
import { isTauri } from '../services/platform';
import {
  loadUserRules,
  saveUserRules,
  subscribeUserRules,
} from '../services/userRules';

export interface LiveVoicePanelProps {
  onClose?: () => void;
  onOpenSettings?: () => void;
  activeScreen?: string;
  startError?: string | null;
  onRetryStart?: () => void;
  sessionId?: string;
  onEnsureLiveStarted?: () => Promise<boolean>;
  onToggleLive?: () => void;
  pcControlEnabled?: boolean;
  onTogglePcControl?: () => void;
}

const DEFAULT_STATUS: LiveStatus = {
  state: 'idle',
  model: 'gemini-3.1-flash-live-preview',
  vision: 'off',
  osArmed: false,
  awaitingArm: false,
  sinceMs: null,
  error: null,
};

function formatTurnTime(at: number): string {
  try {
    return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

interface InlineLiveTool {
  id: string;
  toolName?: string;
  source: string;
  label: string;
  detail: string;
  argsPreview?: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  verified?: boolean;
  at: number;
  durationMs?: number;
  endedAt?: number;
  progress?: string;
  steps?: string[];
  output?: string;
  jobKind?: string;
}

function summarizeToolCall(name: string, args: Record<string, unknown> | undefined): {
  source: string;
  label: string;
  detail: string;
  argsPreview?: string;
} {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const str = (key: string): string => {
    const v = safeArgs[key];
    return typeof v === 'string' ? v.trim() : '';
  };

  if (name === 'os_server') {
    const action = str('action');
    const label = action === 'status' ? 'Проверка сервера' : action === 'stop_server' ? 'Остановка сервера' : 'Запуск сервера';
    const detail = [str('project') || str('cwd'), safeArgs.port && `localhost:${safeArgs.port}`].filter(Boolean).join(' · ');
    return { source: 'SHELL', label, detail: detail || label, argsPreview: JSON.stringify(safeArgs, null, 2).slice(0, 600) };
  }
  let source = 'TOOL';
  if (name === 'os_ui_tree' || name === 'os_find_element' || name === 'os_fill_field' || name === 'os_click_element') {
    source = 'UIA';
  } else if (name.startsWith('os_')) {
    source = name === 'os_shell' ? 'SHELL' : 'OS';
  } else if (name.startsWith('fs_')) {
    source = 'FS';
  } else if (name.startsWith('git_')) {
    source = 'GIT';
  } else if (name.startsWith('web_')) {
    source = 'WEB';
  } else if (name.startsWith('memory_')) {
    source = 'MEMORY';
  } else if (name.startsWith('mcp__')) {
    source = 'MCP';
  } else if (name.startsWith('dev_') || name === 'paseo_cli') {
    source = 'PASEO';
  } else if (name.startsWith('hermes_')) {
    source = 'HERMES';
  } else if (name.startsWith('tempo_')) {
    source = 'TEMPO';
  }

  const target =
    str('target') ||
    str('title') ||
    str('query') ||
    str('command') ||
    str('path') ||
    str('repo_path') ||
    str('url') ||
    str('name') ||
    str('task') ||
    str('goal') ||
    str('input') ||
    str('prompt') ||
    str('text');

  const compactDetail = target
    ? target.length > 96
      ? `${target.slice(0, 96)}…`
      : target
    : name;

  let argsPreview: string | undefined;
  const keys = Object.keys(safeArgs);
  if (keys.length > 0) {
    try {
      const raw = JSON.stringify(safeArgs, null, 2);
      argsPreview = raw.length > 600 ? `${raw.slice(0, 600)}…` : raw;
    } catch {
      argsPreview = undefined;
    }
  }

  return {
    source,
    label: name === 'smart_agent_run' ? 'Исполнитель' : name,
    detail: compactDetail,
    argsPreview,
  };
}

function renderInlineToolIcon(source: string) {
  const s = source.toLowerCase();
  if (s === 'uia' || s === 'gui' || s === 'os' || s === 'executor' || s === 'fast') {
    return <MousePointerClick className="w-3 h-3 shrink-0" />;
  }
  if (s === 'shell' || s === 'paseo' || s === 'hermes') {
    return <Terminal className="w-3 h-3 shrink-0" />;
  }
  if (s === 'fs' || s === 'git') {
    return <FileCode className="w-3 h-3 shrink-0" />;
  }
  if (s === 'web' || s === 'ocr') {
    return <Search className="w-3 h-3 shrink-0" />;
  }
  if (s === 'memory') {
    return <Brain className="w-3 h-3 shrink-0" />;
  }
  return <Wrench className="w-3 h-3 shrink-0" />;
}

function formatElapsedClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatInlineDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function appendActivityStep(steps: string[] | undefined, raw?: string): string[] {
  const text = (raw ?? '').trim();
  const base = steps ?? [];
  if (!text || base[base.length - 1] === text) return base;
  const next = [...base, text];
  return next.length > 12 ? next.slice(-12) : next;
}

function tailSnippet(raw?: string, maxLines = 4, maxChars = 320): string | undefined {
  const text = (raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return undefined;
  const lines = text.split('\n');
  let tail = lines.slice(-maxLines).join('\n').trim();
  if (tail.length > maxChars) tail = `…${tail.slice(-maxChars)}`;
  return tail;
}

function jobKindInfo(kind: string): { source: string; badge: string } {
  switch (kind) {
    case 'hermes':
      return { source: 'HERMES', badge: 'Hermes' };
    case 'paseo':
      return { source: 'PASEO', badge: 'OMP / Paseo' };
    case 'shell':
      return { source: 'SHELL', badge: 'Shell' };
    default:
      return { source: 'MCP', badge: 'MCP' };
  }
}

function mapJobStatus(status: LiveJobStatus): InlineLiveTool['status'] {
  switch (status) {
    case 'completed':
      return 'done';
    case 'failed':
      return 'error';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'running';
  }
}

function mergeActivityStatus(prev: InlineLiveTool['status'], next: InlineLiveTool['status']): InlineLiveTool['status'] {
  if (next === 'running') return prev;
  if (next === 'error') return prev === 'cancelled' ? prev : 'error';
  if (next === 'cancelled') return prev === 'error' ? prev : 'cancelled';
  return prev === 'error' || prev === 'cancelled' ? prev : next;
}

function applyJobToInlineTools(prev: InlineLiveTool[], job: LiveJob): InlineLiveTool[] {
  const now = Date.now();
  const kindKey = String(job.kind ?? 'mcp');
  const kind = jobKindInfo(kindKey);
  const mapped = mapJobStatus(job.status);
  const terminal = mapped !== 'running';
  const message = typeof job.message === 'string' ? job.message.trim() : '';
  const idx = prev.findIndex((item) => item.id === job.id);
  if (idx >= 0) {
    const existing = prev[idx];
    const endedAt = terminal ? (existing.endedAt ?? now) : existing.endedAt;
    const next = prev.slice();
    next[idx] = {
      ...existing,
      status: terminal ? mergeActivityStatus(existing.status, mapped) : existing.status,
      jobKind: existing.jobKind ?? kindKey,
      progress: message || existing.progress,
      steps: terminal ? existing.steps : appendActivityStep(existing.steps, message),
      output: terminal ? tailSnippet(message) ?? existing.output ?? existing.progress : existing.output,
      endedAt,
      durationMs: terminal
        ? existing.durationMs ?? Math.max(0, (endedAt ?? now) - existing.at)
        : existing.durationMs,
    };
    return next;
  }
  const entry: InlineLiveTool = {
    id: job.id,
    source: kind.source,
    label: job.label || kind.badge,
    detail: job.label || kind.badge,
    status: mapped,
    verified: false,
    at: now,
    endedAt: terminal ? now : undefined,
    progress: message || undefined,
    steps: terminal ? [] : appendActivityStep([], message),
    output: terminal ? tailSnippet(message) : undefined,
    jobKind: kindKey,
  };
  return [...prev.slice(-79), entry];
}

export const LiveVoicePanel: React.FC<LiveVoicePanelProps> = ({
  onClose,
  onOpenSettings,
  activeScreen,
  startError,
  onRetryStart,
  sessionId: controlledSessionId,
  onEnsureLiveStarted,
  onToggleLive,
  pcControlEnabled,
  onTogglePcControl,
}) => {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? DEFAULT_STATUS);
  const { replyMode, inputMode, setReplyMode, setInputMode, busy: modesBusy, error: modesError } = useLiveModes();
  const keyboardOnly = inputMode === 'keyboard';
  const [modeError, setModeError] = useState<string | null>(null);
  const modeErrorText = modeError ?? modesError;
  const replyOnLabel = isRu ? 'Озвучка включена' : 'Voice replies on';
  const replyOffLabel = isRu ? 'Озвучка выключена · ответы на экране' : 'Voice off · replies on screen';
  const inputMicLabel = isRu ? 'Ввод: микрофон и клавиатура' : 'Input: mic & keyboard';
  const inputKeyboardLabel = isRu ? 'Ввод: только клавиатура' : 'Input: keyboard only';
  const inputLockedLabel = isRu ? 'Остановите сессию, чтобы изменить ввод' : 'Stop the session to change input';
  const keyboardStateLabel = isRu ? 'Только клавиатура' : 'Keyboard only';
  const captionsSpeakingLabel = isRu ? 'Отвечаю текстом' : 'Replying in text';
  const captionsHint = isRu
    ? 'Озвучка выключена: ответы показываются субтитрами на экране.'
    : 'Voice is off: replies are shown as on-screen captions.';
  const [pinnedRules, setPinnedRules] = useState<Array<{ id: string; text: string }>>([]);
  const [narrationBanner, setNarrationBanner] = useState<{ active: boolean; topic: string; segment: number } | null>(null);

  const [internalSessionId] = useState<string>(() => {
    const existing = getActiveLiveSessionId();
    if (existing) return existing;
    const saved = loadLiveSessions();
    if (saved.length > 0) return saved[0].id;
    return createLiveSession().id;
  });
  const activeSessionId = controlledSessionId ?? internalSessionId;
  const activeSessionIdRef = useRef(activeSessionId);
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  const [legacySessionStamp] = useState(() => Date.now());
  const [transcripts, setTranscripts] = useState<LiveTurn[]>(() => {
    const sessions = loadLiveSessions();
    const match = sessions.find((s) => s.id === activeSessionId);
    if (match && match.turns.length > 0) {
      return match.turns.map((e) => ({ id: e.id, role: e.role, text: e.text, final: true, at: e.at }));
    }
    return loadLiveHistory().map((e) => ({ id: e.id, role: e.role, text: e.text, final: true, at: e.at }));
  });

  const [inlineTools, setInlineTools] = useState<InlineLiveTool[]>([]);
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});
  const [inlineClockNow, setInlineClockNow] = useState(() => Date.now());
  const hasRunningInline = inlineTools.some((item) => item.status === 'running');
  useEffect(() => {
    if (!hasRunningInline) return;
    const id = window.setInterval(() => setInlineClockNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasRunningInline]);

  const prevControlledSessionRef = useRef(controlledSessionId);
  useEffect(() => {
    if (controlledSessionId === undefined || controlledSessionId === prevControlledSessionRef.current) return;
    prevControlledSessionRef.current = controlledSessionId;
    const sessions = loadLiveSessions();
    const match = sessions.find((s) => s.id === controlledSessionId);
    setTranscripts(
      match ? match.turns.map((e) => ({ id: e.id, role: e.role, text: e.text, final: true, at: e.at })) : [],
    );
    setInlineTools([]);
    setExpandedToolIds({});
  }, [controlledSessionId]);

  const [micLevel, setMicLevel] = useState(0);
  const [agentLevel, setAgentLevel] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [jobs, setJobs] = useState<LiveJob[]>([]);
  const liveTasks = useLiveTasks();

  const [jobError, setJobError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [takeoverNotice, setTakeoverNotice] = useState<string | null>(null);
  const [cursorFlash, setCursorFlash] = useState<{ x: number; y: number; action: string } | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [isSendingText, setIsSendingText] = useState(false);
  const [controlsMenuOpen, setControlsMenuOpen] = useState(false);
  const [rulesPopoverOpen, setRulesPopoverOpen] = useState(false);
  const [reasoningModel, setReasoningModel] = useState<string>(
    () => getPref<string>('tempo_ai_model', '') || loadUserRules().reasoningModel,
  );

  useEffect(() => {
    return subscribeUserRules((next) => setReasoningModel(getPref<string>('tempo_ai_model', '') || next.reasoningModel));
  }, []);

  const [agentVolume, setAgentVolume] = useState<number>(() => {
    try {
      return loadLiveSettings().agentVolume ?? 1;
    } catch {
      return 1;
    }
  });
  const [liveCfg, setLiveCfg] = useState(loadLiveSettings);
  const liveModelsState = useLiveModels();
  const liveVoicesState = useLiveVoices(liveCfg.model);
  const voiceOptions = liveVoicesState.voices;
  const voiceCatalogSettled = !liveVoicesState.loading && !liveVoicesState.refreshing;
  const savedVoiceMissing =
    voiceCatalogSettled && !isSavedVoiceValid(liveCfg.model, liveCfg.voice, voiceOptions);
  const matchedVoice = useMemo(
    () => findVoiceInCatalog(voiceOptions, liveCfg.voice),
    [voiceOptions, liveCfg.voice],
  );
  const voiceChoices = useMemo(() => {
    const ids = voiceOptions.map((v) => v.id);
    if (liveCfg.voice && !matchedVoice) ids.unshift(liveCfg.voice);
    return ids;
  }, [voiceOptions, liveCfg.voice, matchedVoice]);
  const voiceOptionLabel = (id: string) => {
    const found = voiceOptions.find((v) => v.id === id);
    return found && found.displayName && found.displayName !== found.id ? `${found.displayName} (${found.id})` : id;
  };
  const [telemetry, setTelemetry] = useState<LiveTelemetrySnapshot | null>(null);
  const modelLimits = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of liveModelsState.models) {
      if (m.id && typeof m.inputTokenLimit === 'number' && m.inputTokenLimit > 0) {
        map[m.id] = m.inputTokenLimit;
        map[m.id.replace(/^models\//, '')] = m.inputTokenLimit;
      }
    }
    return map;
  }, [liveModelsState.models]);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryQuery, setMemoryQuery] = useState('');
  const [memoryNote, setMemoryNote] = useState('');
  const [memoryResults, setMemoryResults] = useState<HindsightMemoryItem[]>([]);
  const [memoryReflectText, setMemoryReflectText] = useState<string | null>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryFeedback, setMemoryFeedback] = useState<string | null>(null);
  const [adaptiveProfile, setAdaptiveProfile] = useState<AdaptiveProfile>({
    enabled: true,
    items: [],
    sessionsAnalyzed: 0,
    correctionsLearned: 0,
    lastLearnedAt: null,
  });
  const [adaptiveDraft, setAdaptiveDraft] = useState('');

  useEffect(() => {
    let active = true;
    if (typeof LiveVoice.adaptiveProfileGet === 'function') {
      void LiveVoice.adaptiveProfileGet()
        .then((p) => {
          if (active && p) setAdaptiveProfile(p);
        })
        .catch(() => {});
    }
    const unsub =
      typeof LiveVoice.subscribeAdaptiveProfile === 'function'
        ? LiveVoice.subscribeAdaptiveProfile((p) => {
            if (active && p) setAdaptiveProfile(p);
          })
        : () => {};
    return () => {
      active = false;
      unsub();
    };
  }, []);
  const [monitors, setMonitors] = useState<LiveMonitorInfo[]>([]);
  const [selectedMonitor, setSelectedMonitor] = useState<string>('auto');
  const [invokeHotkey, setInvokeHotkey] = useState<string>('');

  useEffect(() => {
    let active = true;
    if (typeof LiveVoice.getInvokeHotkey === 'function') {
      void LiveVoice.getInvokeHotkey()
        .then((hk) => {
          if (active && typeof hk === 'string') setInvokeHotkey(hk);
        })
        .catch(() => {});
    }
    let unlisten: (() => void) | undefined;
    if (isTauri()) {
      void import('@tauri-apps/api/event').then(({ listen }) =>
        listen<string>('tempo://live-invoke-hotkey-changed', (ev) => {
          if (active && typeof ev.payload === 'string') setInvokeHotkey(ev.payload);
        }).then((fn) => {
          unlisten = fn;
        }),
      );
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const controlsContainerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followScrollRef = useRef(true);
  const cursorTimerRef = useRef<number | null>(null);
  const pushedVolumeRef = useRef<number | null>(null);

  useEffect(() => {
    if (!controlsMenuOpen) return undefined;
    const handleOutside = (e: MouseEvent) => {
      if (controlsContainerRef.current && !controlsContainerRef.current.contains(e.target as Node)) {
        setControlsMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setControlsMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [controlsMenuOpen]);

  useEffect(() => {
    let active = true;
    if (typeof LiveVoice.listMonitors !== 'function') return undefined;
    void LiveVoice.listMonitors()
      .then((list) => {
        if (active && Array.isArray(list)) setMonitors(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleSelectMonitor = async (raw: string) => {
    setSelectedMonitor(raw);
    const monitorId = raw === 'auto' ? null : Number(raw);
    try {
      setActionError(null);
      if (typeof LiveVoice.setVisionTarget === 'function') {
        await LiveVoice.setVisionTarget(Number.isFinite(monitorId) ? monitorId : null);
      }
    } catch (e) {
      reportAction(e);
    }
  };

  useEffect(() => {
    if (activeScreen) {
      setCurrentScreen(activeScreen);
    }

    const unsubStatus = LiveVoice.subscribe((nextStatus) => {
      setStatus((prev) => ({ ...prev, ...nextStatus }));
      if (nextStatus.state === 'idle' || nextStatus.state === 'error') {
        setJobs([]);
        setJobError(null);
        setMicMuted(false);
        setNarrationBanner(null);
        const now = Date.now();
        setInlineTools((prev) => {
          let changed = false;
          const next = prev.map((item) => {
            if (item.status !== 'running') return item;
            changed = true;
            const endedAt = item.endedAt ?? now;
            return {
              ...item,
              status: 'cancelled' as const,
              endedAt,
              durationMs: item.durationMs ?? Math.max(0, endedAt - item.at),
            };
          });
          return changed ? next : prev;
        });
      }
    });

    let rulesUnlisten: (() => void) | null = null;
    let narrationUnlisten: (() => void) | null = null;
    if (isTauri()) {
      void (async () => {
        try {
          const [{ invoke }, { listen }] = await Promise.all([
            import('@tauri-apps/api/core'),
            import('@tauri-apps/api/event'),
          ]);
          const existing = await invoke<Array<{ id: string; text: string }>>('live_rules_list').catch(() => []);
          if (Array.isArray(existing)) setPinnedRules(existing);
          rulesUnlisten = await listen<Array<{ id: string; text: string }>>('live://rules-updated', (ev) => {
            if (Array.isArray(ev.payload)) setPinnedRules(ev.payload);
          });
          narrationUnlisten = await listen<{ active?: boolean; topic?: string; segment?: number }>('live://narration', (ev) => {
            if (ev.payload?.active) {
              setNarrationBanner({
                active: true,
                topic: ev.payload.topic || 'Повествование',
                segment: ev.payload.segment || 1,
              });
            } else {
              setNarrationBanner(null);
            }
          });
        } catch {
          // Ignore outside desktop runtime
        }
      })();
    }

    const unsubTranscript = LiveVoice.subscribeTranscript((turn) => {
      if (turn.final && turn.text.trim()) {
        appendLiveHistory(turn, legacySessionStamp);
        appendTurnToLiveSession(activeSessionIdRef.current, turn);
      }
      setTranscripts((prev) => {
        const turnPrefix = (id: string) => {
          const i = id.indexOf(':');
          return i > 0 ? id.slice(0, i) : null;
        };
        const pfx = turnPrefix(turn.id);
        let existingIdx = prev.findIndex((item) => item.id === turn.id);
        if (existingIdx < 0 && pfx) {
          existingIdx = prev.findIndex((item) => item.role === turn.role && turnPrefix(item.id) === pfx);
        }
        if (existingIdx >= 0) {
          const next = [...prev];
          next[existingIdx] = turn;
          return next;
        }
        if (prev.length > 0) {
          const last = prev[prev.length - 1];
          // Merge consecutive non-final chunks of the same role OR deduplicate
          // identical/extended text emitted back-to-back within 4 seconds.
          const sameRole = last.role === turn.role;
          const prevTrim = last.text.trim();
          const nextTrim = turn.text.trim();
          const nearInTime = Math.abs((turn.at ?? 0) - (last.at ?? 0)) < 4000;
          if (
            sameRole &&
            ((!last.final && (!pfx || !turnPrefix(last.id))) ||
              (nearInTime && prevTrim.length > 0 && (prevTrim === nextTrim || nextTrim.startsWith(prevTrim))))
          ) {
            const next = [...prev];
            next[next.length - 1] = turn;
            return next;
          }
        }
        return [...prev, turn];
      });
    });

    const unsubCursor =
      typeof LiveVoice.subscribeCursor === 'function'
        ? LiveVoice.subscribeCursor((c) => {
            setCursorFlash(c);
            if (cursorTimerRef.current !== null) {
              window.clearTimeout(cursorTimerRef.current);
            }
            cursorTimerRef.current = window.setTimeout(() => {
              cursorTimerRef.current = null;
              setCursorFlash(null);
            }, 1500);
          })
        : () => {};

    const unsubJobs =
      typeof LiveVoice.subscribeJobs === 'function'
        ? LiveVoice.subscribeJobs((job) => {
            setJobs((prev) => {
              const i = prev.findIndex((j) => j.id === job.id);
              if (i >= 0) {
                const next = [...prev];
                next[i] = job;
                return next;
              }
              return [...prev, job];
            });
            setInlineTools((prev) => applyJobToInlineTools(prev, job));
          })
        : () => {};

    const unsubTakeover =
      typeof LiveVoice.subscribeTakeover === 'function'
        ? LiveVoice.subscribeTakeover(() => {
            setTakeoverNotice(I18nService.t().liveTakeoverNotice);
          })
        : () => {};

    const unsubTelemetry =
      typeof LiveVoice.subscribeTelemetry === 'function'
        ? LiveVoice.subscribeTelemetry((snap) => setTelemetry(snap))
        : () => {};

    const unsubTools =
      typeof LiveVoice.subscribeTools === 'function'
        ? LiveVoice.subscribeTools((call) => {
            const summary = summarizeToolCall(call.name, call.args);
            const now = Date.now();
            setInlineTools((prev) => {
              const entry: InlineLiveTool = {
                id: call.id || `tool-${now}-${Math.random().toString(36).slice(2, 6)}`,
                toolName: call.name,
                source: summary.source,
                label: summary.label,
                detail: summary.detail,
                argsPreview: summary.argsPreview,
                status: 'running',
                at: now,
              };
              const idx = prev.findIndex((item) => item.id === entry.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = { ...next[idx], ...entry };
                return next;
              }
              return [...prev.slice(-79), entry];
            });
          })
        : () => {};

    const unsubToolDone =
      typeof LiveVoice.subscribeToolDone === 'function'
        ? LiveVoice.subscribeToolDone((done) => {
            setInlineTools((prev) => {
              const idx = prev.findIndex((item) => item.id === done.id);
              if (idx < 0) return prev;
              const next = [...prev];
              const existing = next[idx];
              const endedAt = existing.endedAt ?? Date.now();
              next[idx] = {
                ...existing,
                status: mergeActivityStatus(existing.status, done.ok ? 'done' : 'error'),
                verified: done.ok && done.verified === true,
                endedAt,
                durationMs: existing.durationMs ?? Math.max(1, endedAt - existing.at),
              };
              return next;
            });
          })
        : () => {};

    const unsubActionLog =
      typeof LiveVoice.subscribeActionLog === 'function'
        ? LiveVoice.subscribeActionLog((ev: LiveActionLogEvent) => {
            const at = ev.atMs > 0 ? ev.atMs : Date.now();
            const source = (ev.source || 'tool').toUpperCase();
            const detail = ev.detail || ev.label || '';
            const stepText = ev.label && detail && ev.label !== detail ? `${ev.label}: ${detail}` : ev.label || detail;
            setInlineTools((prev) => {
              const idMatch = ev.id ? prev.findIndex((item) => item.id === ev.id) : -1;
              if (idMatch >= 0) {
                const next = [...prev];
                const existing = next[idMatch];
                next[idMatch] = {
                  ...existing,
                  source,
                  label: ev.label || existing.label,
                  detail: detail || existing.detail,
                  status: mergeActivityStatus(existing.status, ev.ok ? 'done' : 'error'),
                  verified: ev.ok && existing.verified === true,
                  durationMs: ev.durationMs ?? existing.durationMs,
                  endedAt: existing.endedAt ?? at,
                  progress: ev.label || existing.progress,
                  steps: appendActivityStep(existing.steps, stepText),
                  output: tailSnippet(detail) ?? existing.output,
                };
                return next;
              }
              const entry: InlineLiveTool = {
                id: ev.id || `act-${at}`,
                source,
                label: ev.label,
                detail,
                status: ev.ok ? 'done' : 'error',
                verified: false,
                at,
                durationMs: ev.durationMs,
                endedAt: at,
                progress: ev.label || undefined,
                steps: [],
                output: tailSnippet(detail),
              };
              return [...prev.slice(-79), entry];
            });
          })
        : () => {};

    if (typeof LiveVoice.telemetryGet === 'function') {
      void LiveVoice.telemetryGet()
        .then((snap) => setTelemetry(snap))
        .catch(() => {});
    }

    return () => {
      if (activeScreen) {
        setCurrentScreen(null);
      }
      unsubStatus();
      rulesUnlisten?.();
      narrationUnlisten?.();
      unsubTranscript();
      unsubCursor();
      unsubJobs();
      unsubTakeover();
      unsubTelemetry();
      unsubTools();
      unsubToolDone();
      unsubActionLog();
      if (cursorTimerRef.current !== null) {
        window.clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
    };
  }, [activeScreen, legacySessionStamp]);

  useEffect(() => {
    return subscribeLiveSettings((next) => {
      setLiveCfg(next);
      setAgentVolume(next.agentVolume);
    });
  }, []);

  const live = status.state !== 'idle' && status.state !== 'error';
  const activeLiveModel = status.model || liveCfg.model;
  const activeModelLimit =
    modelLimits[activeLiveModel] ?? modelLimits[activeLiveModel.replace(/^models\//, '')];
  const liveContextUsage = useMemo(
    () =>
      estimateLiveContextUsage({
        model: activeLiveModel,
        executorModel: liveCfg.executorModel,
        voiceTransport: liveCfg.voiceTransport,
        explicitLimit: activeModelLimit,
        telemetry,
        transcripts,
        draftText: chatInput,
        isLive: live,
      }),
    [
      activeLiveModel,
      activeModelLimit,
      liveCfg.executorModel,
      liveCfg.voiceTransport,
      telemetry,
      transcripts,
      chatInput,
      live,
    ],
  );

  const timelineItems = useMemo(() => {
    type TimelineItem =
      | { kind: 'turn'; at: number; order: number; turn: LiveTurn }
      | { kind: 'tool'; at: number; order: number; tool: InlineLiveTool };
    const merged: TimelineItem[] = [];
    transcripts.forEach((turn, idx) => {
      merged.push({ kind: 'turn', at: turn.at || idx, order: idx, turn });
    });
    inlineTools.forEach((tool, idx) => {
      merged.push({ kind: 'tool', at: tool.at || idx, order: transcripts.length + idx, tool });
    });
    merged.sort((a, b) => (a.at !== b.at ? a.at - b.at : a.order - b.order));
    return merged;
  }, [transcripts, inlineTools]);
  useEffect(() => {
    if (!live) {
      pushedVolumeRef.current = null;
      return;
    }
    if (pushedVolumeRef.current === agentVolume) return;
    pushedVolumeRef.current = agentVolume;
    void LiveVoice.setVolume(agentVolume);
  }, [live, agentVolume]);

  useEffect(() => {
    let active = true;
    const isLive = status.state !== 'idle' && status.state !== 'error';
    if (!isLive) return;

    const timer = window.setInterval(async () => {
      if (!active || keyboardOnly) return;
      try {
        const [mic, agent] = await Promise.all([LiveVoice.micLevel(), LiveVoice.agentLevel()]);
        if (active) {
          setMicLevel(mic);
          setAgentLevel(agent);
        }
      } catch {
        if (active) {
          setMicLevel(0);
          setAgentLevel(0);
        }
      }
    }, 60);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [status.state, keyboardOnly]);

  useEffect(() => {
    followScrollRef.current = true;
  }, [activeSessionId]);

  const handleTranscriptScroll = () => {
    const el = scrollRef.current;
    if (el) followScrollRef.current = isScrollNearBottom(el);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !followScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [transcripts, inlineTools, activeSessionId]);

  const reportAction = (err: unknown) => {
    setActionError(err instanceof Error ? err.message : String(err));
  };

  const handleStop = async () => {
    try {
      setActionError(null);
      await LiveVoice.stop();
      onClose?.();
    } catch (e) {
      reportAction(e);
    }
  };

  const handleToggleContinuous = async () => {
    try {
      setActionError(null);
      await LiveVoice.setVision(status.vision === 'continuous' ? 'off' : 'continuous');
    } catch (e) {
      reportAction(e);
    }
  };

  const handleTogglePause = async () => {
    try {
      setActionError(null);
      if (status.state === 'paused') {
        if (typeof LiveVoice.resume !== 'function') return;
        const next = await LiveVoice.resume();
        if (next) setStatus(next);
      } else {
        if (typeof LiveVoice.pause !== 'function') return;
        const next = await LiveVoice.pause();
        if (next) setStatus(next);
      }
    } catch (e) {
      reportAction(e);
    }
  };

  const handleResume = async () => {
    try {
      setActionError(null);
      if (typeof LiveVoice.resume !== 'function') return;
      const next = await LiveVoice.resume();
      if (next) setStatus(next);
    } catch (e) {
      reportAction(e);
    }
  };

  const handleToggleReplyMode = async () => {
    setModeError(null);
    try {
      await setReplyMode(replyMode === 'voice' ? 'captions' : 'voice');
    } catch (e) {
      setModeError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggleInputMode = async () => {
    if (live) return;
    setModeError(null);
    try {
      await setInputMode(keyboardOnly ? 'micAndText' : 'keyboard');
    } catch (e) {
      setModeError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggleMute = async () => {
    try {
      setActionError(null);
      const next = await LiveVoice.setMicMuted(!micMuted);
      setMicMuted(next);
    } catch (e) {
      reportAction(e);
    }
  };

  const handleCancelJob = async (id: string) => {
    setJobError(null);
    if (typeof LiveVoice.cancelJob !== 'function') return;
    try {
      await LiveVoice.cancelJob(id);
    } catch (e) {
      setJobError(
        t.liveJobCancelError.replace('{error}', e instanceof Error ? e.message : String(e)),
      );
    }
  };

  const handleSendTextMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = chatInput.trim();
    if (!text || isSendingText) return;
    setIsSendingText(true);
    setActionError(null);
    try {
      let sessionLive = live;
      if (!sessionLive && onEnsureLiveStarted) {
        sessionLive = await onEnsureLiveStarted();
      }
      if (!sessionLive) {
        throw new Error('session_not_active');
      }
      if (typeof LiveVoice.sendText === 'function') {
        await LiveVoice.sendText(text);
      }
      const userTurn: LiveTurn = {
        id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'user',
        text,
        final: true,
        at: Date.now(),
      };
      appendLiveHistory(userTurn, legacySessionStamp);
      appendTurnToLiveSession(activeSessionIdRef.current, userTurn);
      setTranscripts((prev) => [...prev, userTurn]);
      setChatInput('');
    } catch (err) {
      reportAction(err);
    } finally {
      setIsSendingText(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (controlsMenuOpen || rulesPopoverOpen) {
        setControlsMenuOpen(false);
        setRulesPopoverOpen(false);
        return;
      }
      if (status.state !== 'idle' && status.state !== 'error') {
        void handleStop();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controlsMenuOpen, rulesPopoverOpen, status.state]);

  const getJobStatusLabel = (s: LiveJobStatus): string => {
    switch (s) {
      case 'running':
        return t.liveJobRunning;
      case 'completed':
        return t.liveJobCompleted;
      case 'failed':
        return t.liveJobFailed;
      case 'cancelled':
        return t.liveJobCancelled;
      default:
        return s;
    }
  };

  const switchConfig = async (patch: { model?: string; voice?: string }) => {
    const isLive = status.state !== 'idle' && status.state !== 'error';
    if (
      isLive &&
      patch.voice &&
      !patch.model &&
      liveCfg.voiceTransport !== 'local_stt' &&
      typeof LiveVoice.switchVoice === 'function'
    ) {
      try {
        setActionError(null);
        await LiveVoice.switchVoice(patch.voice);
        const next = await saveLiveSettings(patch);
        setLiveCfg(next);
      } catch (e) {
        reportAction(e);
      }
      return;
    }
    const next = await saveLiveSettings(patch);
    setLiveCfg(next);
    if (!isLive) return;
    try {
      setActionError(null);
      await LiveVoice.stop();
      try {
        await LiveVoice.start();
      } catch (e) {
        if (e instanceof Error && e.message.includes('already_starting')) {
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 600);
          await promise;
          await LiveVoice.start();
        } else {
          throw e;
        }
      }
    } catch (e) {
      reportAction(e);
    }
  };

  const handleClearHistory = () => {
    clearLiveHistory();
    deleteLiveSession(activeSessionIdRef.current);
    setTranscripts([]);
    setInlineTools([]);
    setExpandedToolIds({});
    setControlsMenuOpen(false);
  };

  const getStateLabel = (): string => {
    switch (status.state) {
      case 'idle':
        return t.liveStateIdle;
      case 'connecting':
        return t.liveStateConnecting;
      case 'listening':
        return keyboardOnly ? keyboardStateLabel : t.liveStateListening;
      case 'thinking':
        return t.liveStateThinking;
      case 'speaking':
        return replyMode === 'captions' ? captionsSpeakingLabel : t.liveStateSpeaking;
      case 'reconnecting':
        return t.liveStateReconnecting;
      case 'paused':
        return t.liveStatePaused;
      case 'error':
        return t.liveStateError;
      default:
        return status.state;
    }
  };

  const getErrorMessage = (code?: LiveErrorCode): string => {
    switch (code) {
      case 'no_key':
        return t.liveErrorNoKey;
      case 'no_mic':
        return t.liveErrorNoMic;
      case 'auth':
        return t.liveErrorAuth;
      case 'quota':
        return t.liveErrorQuota;
      case 'busy':
        return t.liveErrorBusy;
      case 'network':
        return t.liveErrorNetwork;
      case 'protocol':
        return t.liveErrorProtocol;
      default:
        return t.liveErrorUnknown;
    }
  };

  const getVisionLabel = (): string => {
    switch (status.vision) {
      case 'once':
        return t.settingsVoiceVisionOnce;
      case 'continuous':
        return t.settingsVoiceVisionContinuous;
      default:
        return t.settingsVoiceVisionOff;
    }
  };

  const isError = Boolean(status.error) || status.state === 'error';
  const hasTimeline = timelineItems.length > 0;
  const activeOrbLevel =
    live && !keyboardOnly
      ? status.state === 'speaking'
        ? agentLevel
        : Math.max(micLevel, agentLevel * 0.6)
      : 0;
  const activeVizLevel = live ? (status.state === 'speaking' ? agentLevel : keyboardOnly ? 0 : micLevel) : 0;
  const activeOrbState = keyboardOnly ? 'idle' : status.state;
  const pcScopeAllowed = typeof pcControlEnabled === 'boolean' ? pcControlEnabled : status.osArmed;
  const micScopeLabel = keyboardOnly
    ? keyboardStateLabel
    : micMuted
      ? t.liveMicMutedLabel
      : t.liveMicLiveLabel;

  const stateDotClass = isError
    ? 'bg-[var(--danger)] animate-pulse'
    : status.state === 'listening'
      ? 'bg-sky-400 animate-pulse'
      : status.state === 'speaking'
        ? 'bg-emerald-400 animate-pulse'
        : status.state === 'thinking' || status.state === 'connecting'
          ? 'bg-violet-400 animate-pulse'
          : status.state === 'reconnecting'
            ? 'bg-amber-500 animate-spin'
            : 'bg-[var(--text-muted)]/50';

  return (
    <div
      data-testid="live-voice-panel"
      className="flex h-full min-h-0 max-h-full flex-col overflow-hidden bg-[var(--bg)]"
    >
      {/* Dynamic Gemini-style Live Presence Header (rendered ONLY when dialogue has messages so the orb never duplicates the centered empty-state hero) */}
      {hasTimeline && (
        <div
          hidden={Boolean(onToggleLive) && !live && !cursorFlash}
          className="relative px-4 py-3 border-b border-[var(--border)]/40 bg-[var(--bg)] shrink-0 overflow-hidden"
        >
          {/* Soft Gemini ambient blur aura behind the active voice stage */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 transition-opacity duration-500"
            style={{
              opacity: live ? 1 : 0,
              background:
                status.state === 'speaking'
                  ? 'radial-gradient(ellipse 55% 110% at 22% 50%, rgba(56,189,248,0.16), rgba(99,102,241,0.10) 48%, transparent 78%)'
                  : status.state === 'thinking' || status.state === 'connecting'
                    ? 'radial-gradient(ellipse 55% 110% at 22% 50%, rgba(168,85,247,0.16), rgba(96,165,250,0.09) 48%, transparent 78%)'
                    : 'radial-gradient(ellipse 55% 110% at 22% 50%, rgba(59,130,246,0.14), rgba(34,211,238,0.08) 48%, transparent 78%)',
            }}
          />
          <div className="relative z-10 max-w-3xl mx-auto w-full flex items-center justify-between gap-3">
            <div data-testid="live-orb-block" className="flex items-center gap-3.5 min-w-0">
              <div className="relative shrink-0">
                <AgentPresence
                  level={activeOrbLevel}
                  state={activeOrbState}
                  size={52}
                  onClick={live ? () => void handleToggleMute() : onToggleLive}
                />
                <span
                  data-testid="live-state-dot"
                  className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg)] pointer-events-none ${stateDotClass}`}
                />
              </div>

              <div data-testid="live-hearing-row" className="flex items-center gap-3 min-w-0">
                <span
                  data-testid="live-state-label"
                  className="text-sm font-semibold text-[var(--text)] truncate tracking-tight"
                >
                  {getStateLabel()}
                </span>
                <div className={live ? 'opacity-100 transition-opacity' : 'opacity-35 transition-opacity'}>
                  <LiveAudioVisualizer
                    level={activeVizLevel}
                    state={activeOrbState}
                    barCount={11}
                    height={20}
                  />
                </div>
              </div>
            </div>

            {cursorFlash && (
              <span
                data-testid="live-cursor-flash"
                className="px-2 py-1 rounded-md border border-[var(--accent)]/40 text-[var(--accent)] bg-[var(--accent-soft)] text-[10px] font-mono flex items-center gap-1 animate-pulse"
                title={`${cursorFlash.action} @ ${cursorFlash.x}, ${cursorFlash.y}`}
              >
                <MousePointerClick className="w-3 h-3" />
                <span>
                  {cursorFlash.x},{cursorFlash.y}
                </span>
              </span>
            )}
          </div>
        </div>
      )}

      {status.state === 'paused' && (
        <div
          data-testid="live-paused-banner"
          role="status"
          className="px-4 py-2 border-b border-[var(--border)]/40 bg-[var(--elevated)]/60 shrink-0"
        >
          <div className="max-w-3xl mx-auto w-full flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-[var(--text)]">{t.liveStatePaused}</span>
            <button
              type="button"
              data-testid="live-resume-btn"
              onClick={() => void handleResume()}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>{t.liveResume}</span>
            </button>
          </div>
        </div>
      )}

      {/* Live Telemetry, Multi-Role Pills & Live Action Timeline */}
      <div
        data-testid="live-telemetry-strip"
        className="px-4 py-1.5 border-b border-[var(--border)]/35 bg-[var(--surface)]/45 shrink-0"
      >
        <div className="max-w-3xl mx-auto w-full flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--border)]/70 bg-[var(--elevated)]/70 text-[var(--text)] font-medium">
              <Sparkles className="w-3 h-3 text-[var(--accent)]" />
              {liveCfg.voiceTransport === 'local_stt' ? 'Local STT ($0 idle)' : liveCfg.model.split('/').pop()}
            </span>
            <button
              type="button"
              data-testid="live-ambient-filter-pill"
              title={t.settingsVoiceAmbientFilterHint}
              onClick={() => {
                const order = ['smart', 'wake_word', 'off'] as const;
                const next = order[(order.indexOf(liveCfg.ambientFilterMode) + 1) % order.length];
                void saveLiveSettings({ ambientFilterMode: next }).then((saved) => setLiveCfg(saved));
              }}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium transition-colors cursor-pointer ${
                liveCfg.ambientFilterMode === 'off'
                  ? 'border-[var(--border)]/70 bg-[var(--elevated)]/50 text-[var(--text-muted)]'
                  : liveCfg.ambientFilterMode === 'wake_word'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-500 dark:text-amber-300'
                    : 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-300'
              }`}
            >
              <span>
                {liveCfg.ambientFilterMode === 'smart'
                  ? t.liveAmbientFilterSmart
                  : liveCfg.ambientFilterMode === 'wake_word'
                    ? t.liveAmbientFilterWake
                    : t.liveAmbientFilterOff}
              </span>
              {(telemetry?.ambientFiltered ?? 0) > 0 && (
                <span className="font-mono opacity-80">· {telemetry?.ambientFiltered}</span>
              )}
            </button>
            {liveCfg.executorMode === 'external' ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-indigo-500/35 bg-indigo-500/10 text-indigo-500 dark:text-indigo-300 font-mono">
                Exec: {liveCfg.executorModel}
                {liveCfg.thinVoiceRouting ? ' · Thin' : ''}
              </span>
            ) : (
              (() => {
                const aiBase = getPref<string>('tempo_ai_base_url', '').trim();
                const aiModel = getPref<string>('tempo_ai_model', '').trim();
                if (!aiBase) return null;
                return (
                  <button
                    type="button"
                    data-testid="live-enable-ai-executor-btn"
                    onClick={() => {
                      void saveLiveSettings({
                        executorMode: 'external',
                        executorProvider: aiBase.toLowerCase().includes('generativelanguage')
                          ? 'gemini'
                          : 'openai_compatible',
                        executorBaseUrl: aiBase,
                        executorModel: aiModel || 'deepseek-v4.1-flash',
                        thinVoiceRouting: true,
                      });
                    }}
                    title={`Включить внешний исполнитель (${aiModel || aiBase}) + Тонкий голос`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-violet-500/40 bg-violet-500/10 text-violet-400 hover:bg-violet-500/20 transition-colors cursor-pointer"
                  >
                    Включить Exec ({aiModel || 'AI'})
                  </button>
                );
              })()
            )}
            {telemetry &&
              (telemetry.fastCommandsHit + telemetry.uiaHits + telemetry.ocrHits > 0 ||
                telemetry.estimatedSavedUsd > 0) && (
                <span
                  data-testid="live-telemetry-savings"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 font-mono"
                >
                  <Zap className="w-3 h-3" />
                  <span>
                    UIA:{telemetry.uiaHits ?? 0} OCR:{telemetry.ocrHits ?? 0} Fast:{telemetry.fastCommandsHit ?? 0} · −$
                    {(telemetry.estimatedSavedUsd ?? 0).toFixed(3)} {t.liveTelemetrySaved}
                  </span>
                </span>
              )}
          </div>

          {live && (
            <div
              data-testid="live-scope-strip"
              className="max-w-3xl mx-auto w-full mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]"
            >
              <span
                data-testid="live-scope-mic"
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-medium ${
                  keyboardOnly || micMuted
                    ? 'border-[var(--border)]/70 bg-[var(--elevated)]/50 text-[var(--text-muted)]'
                    : 'border-[var(--border)]/70 bg-[var(--elevated)]/70 text-[var(--text)]'
                }`}
              >
                {keyboardOnly || micMuted ? <MicOff className="w-3 h-3 shrink-0" /> : <Mic className="w-3 h-3 shrink-0" />}
                <span>{micScopeLabel}</span>
              </span>
              <span
                data-testid="live-scope-screen"
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-medium ${
                  status.vision === 'off'
                    ? 'border-[var(--border)]/70 bg-[var(--elevated)]/50 text-[var(--text-muted)]'
                    : 'border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-300'
                }`}
              >
                <Eye className="w-3 h-3 shrink-0" />
                <span>
                  {t.liveScreenPermission}: {getVisionLabel()}
                </span>
              </span>
              {typeof pcControlEnabled === 'boolean' && (
                <span
                  data-testid="live-scope-pc"
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-medium ${
                    pcScopeAllowed
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-300'
                      : 'border-[var(--border)]/70 bg-[var(--elevated)]/50 text-[var(--text-muted)]'
                  }`}
                >
                  {pcScopeAllowed ? <ShieldAlert className="w-3 h-3 shrink-0" /> : <ShieldCheck className="w-3 h-3 shrink-0" />}
                  <span>{pcScopeAllowed ? t.livePcControlEnabled : t.livePcControlDisabled}</span>
                  {status.awaitingArm && !pcScopeAllowed && (
                    <span className="opacity-80">{isRu ? '· запрошено' : '· requested'}</span>
                  )}
                </span>
              )}
            </div>
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            {narrationBanner?.active && (
              <span
                data-testid="live-narration-badge"
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-500/12 text-emerald-300 text-[11px] font-medium"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span className="max-w-[140px] truncate">Читаю: {narrationBanner.topic}</span>
                <button
                  type="button"
                  title="Остановить чтение"
                  onClick={() => {
                    if (isTauri()) {
                      void import('@tauri-apps/api/core').then(({ invoke }) =>
                        invoke('live_stop_narration').catch(() => {}),
                      );
                    }
                    setNarrationBanner(null);
                  }}
                  className="hover:text-white cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            <ContextMeter usage={liveContextUsage} testId="live-context-meter" />
            {(() => {
              const sessionMemOn = liveCfg.saveSessions || liveCfg.injectPreviousContext;
              const activeLayers = (sessionMemOn ? 1 : 0) + (liveCfg.hindsightEnabled ? 1 : 0);
              return (
                <button
                  type="button"
                  data-testid="live-memory-drawer-toggle"
                  aria-expanded={memoryOpen}
                  onClick={() => setMemoryOpen((v) => !v)}
                  title="Память: сессии, долгосрочная память (Hindsight) и постоянные правила"
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-medium transition-colors cursor-pointer ${
                    memoryOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : activeLayers > 0
                        ? 'border-[var(--border)] bg-[var(--elevated)]/80 text-[var(--text)] hover:border-[var(--accent)]/60'
                        : 'border-[var(--border)]/70 bg-[var(--elevated)]/50 text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <Brain className={`w-3 h-3 ${activeLayers > 0 ? 'text-[var(--accent)]' : ''}`} />
                  <span>{isRu ? 'Память' : 'Memory'}</span>
                  {activeLayers > 0 && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-emerald-400"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })()}
          </div>
        </div>

        {pinnedRules.length > 0 && (
          <div
            data-testid="live-pinned-rules-strip"
            className="max-w-3xl mx-auto w-full mt-1.5 flex flex-wrap items-center gap-1.5"
          >
            <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold mr-0.5">
              Правила сессии:
            </span>
            {pinnedRules.map((rule) => (
              <span
                key={rule.id}
                data-testid="live-pinned-rule-chip"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-amber-500/35 bg-amber-500/10 text-amber-200 text-[11px] max-w-[260px]"
                title={rule.text}
              >
                <ShieldCheck className="w-3 h-3 text-amber-400 shrink-0" />
                <span className="truncate">{rule.text}</span>
                <button
                  type="button"
                  aria-label={`Удалить правило ${rule.text}`}
                  onClick={() => {
                    if (isTauri()) {
                      void import('@tauri-apps/api/core').then(({ invoke }) =>
                        invoke<Array<{ id: string; text: string }>>('live_rules_remove', { id: rule.id })
                          .then((next) => setPinnedRules(next))
                          .catch(() => {}),
                      );
                    } else {
                      setPinnedRules((prev) => prev.filter((r) => r.id !== rule.id));
                    }
                  }}
                  className="hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        {memoryOpen && (
          <div
            data-testid="live-memory-drawer"
            className="max-w-3xl mx-auto w-full mt-2 p-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] shadow-sm space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border)]/60">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                <Brain className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t.liveMemoryTitle}</span>
              </div>
              <button
                type="button"
                aria-label="Закрыть панель памяти"
                onClick={() => setMemoryOpen(false)}
                className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Unified Memory Layer Toggles */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={liveCfg.saveSessions && liveCfg.injectPreviousContext}
                data-testid="live-memory-toggle-sessions"
                onClick={() => {
                  const next = !(liveCfg.saveSessions && liveCfg.injectPreviousContext);
                  void saveLiveSettings({
                    saveSessions: next,
                    injectPreviousContext: next,
                  }).then((saved) => setLiveCfg(saved));
                }}
                className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                  liveCfg.saveSessions && liveCfg.injectPreviousContext
                    ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)]/50'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border)]'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[var(--text)] truncate">Память сессий</div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">Контекст прошлых бесед</div>
                </div>
                <span
                  className={`w-7 h-4 rounded-full p-0.5 transition-colors shrink-0 flex items-center ${
                    liveCfg.saveSessions && liveCfg.injectPreviousContext
                      ? 'bg-[var(--accent)] justify-end'
                      : 'bg-[var(--border)] justify-start'
                  }`}
                >
                  <span className="w-3 h-3 rounded-full bg-white shadow-xs" />
                </span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={liveCfg.hindsightEnabled}
                data-testid="live-memory-toggle-hindsight"
                onClick={() => {
                  const next = !liveCfg.hindsightEnabled;
                  void saveLiveSettings({ hindsightEnabled: next }).then((saved) => setLiveCfg(saved));
                }}
                className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                  liveCfg.hindsightEnabled
                    ? 'border-emerald-500/50 bg-emerald-500/10'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border)]'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[var(--text)] truncate">Hindsight</div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">Долгосрочная память</div>
                </div>
                <span
                  className={`w-7 h-4 rounded-full p-0.5 transition-colors shrink-0 flex items-center ${
                    liveCfg.hindsightEnabled
                      ? 'bg-emerald-500 justify-end'
                      : 'bg-[var(--border)] justify-start'
                  }`}
                >
                  <span className="w-3 h-3 rounded-full bg-white shadow-xs" />
                </span>
              </button>

              <button
                type="button"
                data-testid="live-memory-open-rules-btn"
                onClick={() => {
                  setMemoryOpen(false);
                  setControlsMenuOpen(false);
                  setRulesPopoverOpen(true);
                }}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]/60 text-left transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[var(--text)] truncate">User Rules</div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                    {pinnedRules.length > 0
                      ? `Правил в сессии: ${pinnedRules.length}`
                      : 'Постоянные правила («Запомни»)'}
                  </div>
                </div>
                <BookMarked className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              </button>
            </div>

            <div className="pt-2 border-t border-[var(--border)]/60 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[var(--text)] flex items-center gap-1.5">
                    <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                    <span>Самообучение и адаптация</span>
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Сессий: {adaptiveProfile.sessionsAnalyzed} · Выучено: {adaptiveProfile.items.length}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {adaptiveProfile.items.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        void LiveVoice.adaptiveProfileClear().then(setAdaptiveProfile).catch(() => {});
                      }}
                      title="Очистить выученный профиль"
                      className="px-1.5 py-0.5 rounded text-[10px] text-[var(--text-muted)] hover:text-rose-400 transition-colors cursor-pointer"
                    >
                      Сбросить
                    </button>
                  )}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={adaptiveProfile.enabled}
                    data-testid="live-adaptive-learning-toggle"
                    onClick={() => {
                      const next = !adaptiveProfile.enabled;
                      void LiveVoice.adaptiveProfileSetEnabled(next).then(setAdaptiveProfile).catch(() => {});
                    }}
                    className={`w-7 h-4 rounded-full p-0.5 transition-colors flex items-center cursor-pointer ${
                      adaptiveProfile.enabled
                        ? 'bg-[var(--accent)] justify-end'
                        : 'bg-[var(--border)] justify-start'
                    }`}
                  >
                    <span className="w-3 h-3 rounded-full bg-white shadow-xs" />
                  </button>
                </div>
              </div>

              {adaptiveProfile.enabled && (
                <>
                  {adaptiveProfile.items.length > 0 ? (
                    <ul className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                      {adaptiveProfile.items.map((item) => {
                        const catLabel =
                          item.category === 'style'
                            ? 'Стиль'
                            : item.category === 'correction'
                              ? 'Поправка'
                              : item.category === 'workflow'
                                ? 'Процесс'
                                : item.category === 'tool'
                                  ? 'Инструмент'
                                  : 'Факт';
                        return (
                          <li
                            key={item.id}
                            className="flex items-start justify-between gap-1.5 px-2 py-1.5 rounded-md bg-[var(--surface)] border border-[var(--border)]/50 text-[11px] text-[var(--text)]"
                          >
                            <div className="min-w-0 leading-snug">
                              <span className="mr-1.5 text-[9px] font-medium uppercase tracking-wide px-1 py-0.5 rounded bg-[var(--elevated)] text-[var(--text-muted)]">
                                {catLabel}
                              </span>
                              <span>{item.text}</span>
                              {item.hits > 1 && (
                                <span className="ml-1 text-[10px] text-[var(--text-muted)]">×{item.hits}</span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                void LiveVoice.adaptiveProfileDeleteItem(item.id)
                                  .then(setAdaptiveProfile)
                                  .catch(() => {});
                              }}
                              title="Удалить"
                              className="p-0.5 rounded text-[var(--text-muted)] hover:text-rose-400 shrink-0 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="text-[11px] text-[var(--text-muted)] px-2 py-1.5 rounded-md bg-[var(--surface)]/60 border border-[var(--border)]/40">
                      Агент автоматически запоминает твой стиль, привычки и поправки после диалогов.
                    </div>
                  )}

                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={adaptiveDraft}
                      onChange={(e) => setAdaptiveDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && adaptiveDraft.trim().length >= 8) {
                          e.preventDefault();
                          const val = adaptiveDraft.trim();
                          setAdaptiveDraft('');
                          void LiveVoice.adaptiveProfileAddItem('workflow', val)
                            .then(setAdaptiveProfile)
                            .catch(() => {});
                        }
                      }}
                      placeholder="Добавить привычку или стиль (напр. «Отвечай коротко»)"
                      className="flex-1 px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs text-[var(--text)]"
                    />
                    <button
                      type="button"
                      disabled={adaptiveDraft.trim().length < 8}
                      onClick={() => {
                        const val = adaptiveDraft.trim();
                        setAdaptiveDraft('');
                        void LiveVoice.adaptiveProfileAddItem('workflow', val)
                          .then(setAdaptiveProfile)
                          .catch(() => {});
                      }}
                      className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </>
              )}
            </div>

            {liveCfg.hindsightEnabled && (
              <div className="pt-2 border-t border-[var(--border)]/60 space-y-2">
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={memoryQuery}
                    onChange={(e) => setMemoryQuery(e.target.value)}
                    placeholder={t.liveMemoryPlaceholder}
                    className="flex-1 px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs text-[var(--text)]"
                  />
                  <button
                    type="button"
                    disabled={memoryBusy || !memoryQuery.trim()}
                    onClick={async () => {
                      setMemoryBusy(true);
                      setMemoryFeedback(null);
                      setMemoryReflectText(null);
                      try {
                        const items = await LiveVoice.hindsightRecall(memoryQuery.trim(), 'mid');
                        setMemoryResults(items);
                        if (items.length === 0) setMemoryFeedback('Ничего не найдено');
                      } catch (err) {
                        setMemoryFeedback(String(err));
                      } finally {
                        setMemoryBusy(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
                  >
                    {t.liveMemoryRecall}
                  </button>
                  <button
                    type="button"
                    disabled={memoryBusy || !memoryQuery.trim()}
                    onClick={async () => {
                      setMemoryBusy(true);
                      setMemoryFeedback(null);
                      setMemoryResults([]);
                      try {
                        const ans = await LiveVoice.hindsightReflect(memoryQuery.trim(), 'mid');
                        setMemoryReflectText(ans);
                      } catch (err) {
                        setMemoryFeedback(String(err));
                      } finally {
                        setMemoryBusy(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded-md border border-[var(--accent)]/50 bg-[var(--accent-soft)] text-xs font-medium text-[var(--accent)] disabled:opacity-50 cursor-pointer"
                  >
                    {t.liveMemoryReflect}
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={memoryNote}
                    onChange={(e) => setMemoryNote(e.target.value)}
                    placeholder={t.liveMemorySavePlaceholder}
                    className="flex-1 px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs text-[var(--text)]"
                  />
                  <button
                    type="button"
                    disabled={memoryBusy || !memoryNote.trim()}
                    onClick={async () => {
                      setMemoryBusy(true);
                      setMemoryFeedback(null);
                      try {
                        await LiveVoice.hindsightRetain(memoryNote.trim(), ['tempo-live'], 'user-note');
                        setMemoryNote('');
                        setMemoryFeedback('Сохранено в Hindsight ✓');
                      } catch (err) {
                        setMemoryFeedback(String(err));
                      } finally {
                        setMemoryBusy(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium text-[var(--text)] hover:border-emerald-500 disabled:opacity-50 cursor-pointer"
                  >
                    {t.liveMemorySave}
                  </button>
                </div>
                {memoryFeedback && <div className="text-[11px] text-[var(--text-muted)]">{memoryFeedback}</div>}
                {memoryReflectText && (
                  <div className="text-xs leading-relaxed p-2 rounded-lg bg-[var(--surface)] border border-[var(--border)]/60 text-[var(--text)]">
                    {memoryReflectText}
                  </div>
                )}
                {memoryResults.length > 0 && (
                  <ul className="space-y-1 max-h-32 overflow-y-auto text-xs text-[var(--text)]">
                    {memoryResults.map((item, idx) => (
                      <li key={idx} className="p-1.5 rounded bg-[var(--surface)] border border-[var(--border)]/50">
                        {item.memoryType && (
                          <span className="mr-1.5 text-[10px] font-mono uppercase text-[var(--accent)]">
                            [{item.memoryType}]
                          </span>
                        )}
                        {item.text}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {(startError || actionError || takeoverNotice || (status.awaitingArm && !status.osArmed) || isError) && (

        <div className="px-5 pt-3 shrink-0">
          <div className="max-w-3xl mx-auto w-full space-y-2">
            {takeoverNotice && (
              <div
                data-testid="live-takeover-banner"
                role="status"
                className="p-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 text-xs text-amber-600 dark:text-amber-300 flex items-center justify-between gap-2"
              >
                <span className="font-medium">{takeoverNotice}</span>
                <button
                  type="button"
                  onClick={() => setTakeoverNotice(null)}
                  className="p-0.5 rounded hover:bg-amber-500/15 cursor-pointer shrink-0"
                  aria-label="Close"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {startError && (
              <div
                data-testid="live-start-error"
                role="alert"
                className="p-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] text-xs text-[var(--danger)] flex items-center justify-between gap-2"
              >
                <p className="font-medium">{t.liveStartFailed.replace('{error}', startError)}</p>
                {onRetryStart && (
                  <button
                    type="button"
                    data-testid="live-start-retry-btn"
                    onClick={onRetryStart}
                    className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-[var(--danger-border)] hover:bg-[var(--danger)] hover:text-white transition-all cursor-pointer shrink-0"
                  >
                    {t.liveRetry}
                  </button>
                )}
              </div>
            )}

            {actionError && (
              <div
                data-testid="live-action-error"
                role="alert"
                className="p-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] text-xs text-[var(--danger)] flex items-center justify-between gap-2"
              >
                <p className="truncate">{actionError}</p>
                <button
                  type="button"
                  onClick={() => setActionError(null)}
                  className="p-0.5 rounded hover:bg-[var(--danger)]/15 cursor-pointer shrink-0"
                  aria-label="Close"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {status.awaitingArm && !status.osArmed && (
              <div
                data-testid="live-awaiting-arm-prompt"
                className="p-3 rounded-xl border border-amber-500/35 bg-amber-500/10 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2 text-xs text-amber-600 dark:text-amber-300 font-medium">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>{t.liveAwaitingArmPrompt}</span>
                </div>
              </div>
            )}

            {isError && (
              <div
                data-testid="live-error-banner"
                className="p-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] space-y-2"
              >
                <div className="flex items-start gap-2 text-xs text-[var(--danger)]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-0.5 flex-1">
                    <p data-testid="live-error-message" className="font-medium">
                      {getErrorMessage(status.error?.code)}
                    </p>
                    {status.error?.message && (
                      <p className="text-[11px] opacity-80">{status.error.message}</p>
                    )}
                  </div>
                </div>
                {status.error?.code === 'no_key' && onOpenSettings && (
                  <button
                    type="button"
                    data-testid="live-settings-shortcut-btn"
                    onClick={onOpenSettings}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-[var(--danger-border)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white transition-all cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>{t.liveOpenSettings}</span>
                  </button>
                )}
              </div>
            )}

          </div>
        </div>
      )}

      {/* Centered Editorial Chat Stream (Claude Desktop style) */}
      <div
        ref={scrollRef}
        data-testid="live-transcript-stream"
        onScroll={handleTranscriptScroll}
        className="flex-1 min-h-0 overflow-y-auto px-5 py-6 scrollbar-thin"
      >
        <div className="max-w-3xl mx-auto w-full h-full flex flex-col">
          {!hasTimeline ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-4 gap-5">
              {/* Single unified Hero Presence Stage when chat stream is empty (zero duplicate top header) */}
              <div data-testid="live-orb-block" className="flex flex-col items-center gap-5">
                <div className="relative flex items-center justify-center group">
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute -inset-5 rounded-full border transition-all duration-500 ${
                      live
                        ? 'border-sky-400/35 scale-105 animate-pulse'
                        : 'border-[var(--accent)]/20 group-hover:scale-110 group-hover:border-[var(--accent)]/40'
                    }`}
                  />
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute -inset-10 rounded-full border transition-all duration-700 ${
                      live
                        ? 'border-indigo-400/20 scale-105 animate-ping [animation-duration:2.8s]'
                        : 'border-[var(--border)]/35 group-hover:scale-105'
                    }`}
                  />
                  <AgentPresence
                    level={activeOrbLevel}
                    state={activeOrbState}
                    size={104}
                    onClick={live ? () => void handleToggleMute() : onToggleLive}
                  />
                  <span
                    data-testid="live-state-dot"
                    className={`absolute bottom-1 right-1 w-3 h-3 rounded-full ring-2 ring-[var(--bg)] pointer-events-none ${stateDotClass}`}
                  />
                </div>

                <div className="space-y-2 max-w-md flex flex-col items-center">
                  <h2 className="text-xl font-bold tracking-tight text-[var(--text)]">
                    {t.liveEmptyGreeting}
                  </h2>
                  <div data-testid="live-hearing-row" className="flex items-center justify-center gap-2.5 min-w-0">
                    <span
                      data-testid="live-state-label"
                      className="text-sm font-medium text-[var(--text)] tracking-tight"
                    >
                      {getStateLabel()}
                    </span>
                    <div className={live ? 'opacity-100 transition-opacity' : 'opacity-35 transition-opacity'}>
                      <LiveAudioVisualizer
                        level={activeVizLevel}
                        state={activeOrbState}
                        barCount={11}
                        height={18}
                      />
                    </div>
                  </div>
                  {!live && (
                    <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                      {keyboardOnly
                        ? isRu
                          ? 'Введите команду или запустите Live без микрофона'
                          : 'Type a request or start Live without a microphone'
                        : t.liveEmptyHint}
                    </p>
                  )}
                  {replyMode === 'captions' && (
                    <p data-testid="live-captions-hint" className="text-[11px] text-[var(--text-muted)]">
                      {captionsHint}
                    </p>
                  )}
                  {cursorFlash && (
                    <span
                      data-testid="live-cursor-flash"
                      className="px-2 py-1 rounded-md border border-[var(--accent)]/40 text-[var(--accent)] bg-[var(--accent-soft)] text-[10px] font-mono inline-flex items-center gap-1 animate-pulse"
                      title={`${cursorFlash.action} @ ${cursorFlash.x}, ${cursorFlash.y}`}
                    >
                      <MousePointerClick className="w-3 h-3" />
                      <span>
                        {cursorFlash.x},{cursorFlash.y}
                      </span>
                    </span>
                  )}
                </div>
              </div>

              {!live && (
                <button
                  type="button"
                  data-testid="live-hero-call-btn"
                  onClick={onToggleLive}
                  disabled={status.state === 'connecting'}
                  className="inline-flex min-h-10 items-center gap-2 rounded-control bg-[var(--accent)] px-5 py-2 text-copy font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-55"
                >
                  <span className="flex items-center justify-center">
                    {status.state === 'connecting' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Mic className="w-4 h-4" />
                    )}
                  </span>
                  <span className="relative">
                    {status.state === 'connecting'
                      ? isRu
                        ? 'Подключаю агента…'
                        : 'Summoning agent…'
                      : isRu
                        ? 'Вызвать Live-агента'
                        : 'Summon Live Agent'}
                  </span>
                  {invokeHotkey && (
                    <kbd
                      data-testid="live-hero-hotkey-badge"
                      className="ml-1 rounded-md border border-current/20 px-2 py-0.5 font-mono text-micro"
                    >
                      {invokeHotkey.replace(/CommandOrControl/g, 'Ctrl')}
                    </kbd>
                  )}
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3.5 pb-4">
              {timelineItems.map((entry) => {
                if (entry.kind === 'tool') {
                  const item = entry.tool;
                  const steps = item.steps ?? [];
                  const isRunning = item.status === 'running';
                  const isVerified = item.status === 'done' && item.verified === true;
                  const isRead = item.status === 'done' && !isVerified &&
                    ['web_search', 'web_fetch', 'os_ui_tree', 'os_list_windows', 'tempo_notes_search'].includes(item.toolName ?? '');
                  const isUnverified = item.status === 'done' && !isVerified && !isRead;
                  const outcome = isRunning
                    ? 'running'
                    : item.status === 'error'
                      ? 'error'
                      : item.status === 'cancelled'
                        ? 'cancelled'
                        : isVerified
                          ? 'verified'
                          : isRead ? 'done' : 'unverified';
                  const expandable = Boolean(
                    item.argsPreview || item.detail.length > 56 || item.progress || item.output || steps.length > 0,
                  );
                  const expanded = Boolean(expandedToolIds[item.id]);
                  const compactArg = item.argsPreview
                    ? item.argsPreview.replace(/\s+/g, ' ').slice(0, 110)
                    : null;
                  const timestampLabel = isRunning
                    ? formatElapsedClock(Math.max(0, inlineClockNow - item.at))
                    : formatInlineDuration(item.durationMs);
                  const statusLabel = isRunning
                    ? isRu
                      ? 'Выполняется'
                      : 'Running'
                    : item.status === 'cancelled'
                      ? isRu
                        ? 'Остановлено'
                        : 'Stopped'
                      : item.status === 'error'
                        ? isRu
                          ? 'Ошибка'
                          : 'Error'
                        : isVerified
                          ? isRu
                            ? 'Подтверждено'
                            : 'Verified'
                          : isRead
                            ? (isRu ? 'Получено' : 'Retrieved')
                            : (isRu ? 'Без проверки' : 'Unverified');
                  return (
                    <div
                      key={`tool-${item.id}`}
                      data-testid="live-inline-tool"
                      data-tool-status={item.status}
                      data-tool-outcome={outcome}
                      data-tool-source={item.source}
                      data-job-kind={item.jobKind}
                      className="flex justify-start"
                    >
                      <div
                        className={`relative overflow-hidden max-w-[94%] rounded-xl border px-3.5 py-2 text-[11.5px] transition-all duration-200 ${
                          item.status === 'error'
                            ? 'border-[var(--danger-border)] bg-[var(--danger-soft)]/70 text-[var(--danger)]'
                            : item.status === 'running'
                              ? 'border-[var(--accent)]/50 bg-[var(--surface)] text-[var(--text)] shadow-sm'
                              : item.status === 'cancelled'
                                ? 'border-[var(--border)]/65 bg-[var(--surface)]/70 text-[var(--text-muted)]'
                                : isUnverified
                                  ? 'border-amber-500/35 bg-amber-500/[0.06] text-[var(--text)]'
                                  : 'border-[var(--border)]/65 bg-[var(--surface)]/80 text-[var(--text-muted)]'
                        }`}
                      >
                        {isRunning && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-gradient-to-r from-transparent via-[var(--accent)] to-transparent animate-pulse"
                          />
                        )}
                        <button
                          type="button"
                          disabled={!expandable}
                          aria-expanded={expandable ? expanded : undefined}
                          onClick={() => {
                            if (!expandable) return;
                            setExpandedToolIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }));
                          }}
                          className={`flex items-center gap-2 text-left w-full ${
                            expandable ? 'cursor-pointer' : 'cursor-default'
                          }`}
                        >
                          {isRunning ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)] shrink-0" />
                          ) : isVerified ? (
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                          ) : isRead ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          ) : isUnverified ? (
                            <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          ) : item.status === 'cancelled' ? (
                            <Square className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-[var(--danger)] shrink-0" />
                          )}
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--elevated)] border border-[var(--border)]/60 font-mono text-[10px] font-semibold uppercase text-[var(--accent)] shrink-0">
                            {renderInlineToolIcon(item.source)}
                            <span>{item.source}</span>
                          </span>
                          <span className="font-mono text-[11px] font-medium text-[var(--text)] truncate min-w-0 flex-1">
                            {item.label !== item.detail ? `${item.label} · ${item.detail}` : item.detail}
                          </span>
                          <span className="ml-auto flex items-center gap-1.5 text-[10px] font-mono shrink-0 pl-2">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold ${
                                item.status === 'running'
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : item.status === 'cancelled'
                                    ? 'bg-[var(--elevated)] text-[var(--text-muted)]'
                                    : item.status === 'error'
                                      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                      : isVerified
                                        ? 'bg-emerald-500/12 text-emerald-500'
                                        : 'bg-amber-500/12 text-amber-500'
                              }`}
                            >
                              {statusLabel}
                            </span>
                            {timestampLabel && (
                              <span data-testid="live-inline-tool-elapsed" className="opacity-70 tabular-nums">
                                {timestampLabel}
                              </span>
                            )}
                            {item.at > 0 && <span className="opacity-60">{formatTurnTime(item.at)}</span>}
                            {expandable &&
                              (expanded ? (
                                <ChevronDown className="w-3 h-3 opacity-70" />
                              ) : (
                                <ChevronRight className="w-3 h-3 opacity-70" />
                              ))}
                          </span>
                        </button>
                        {item.jobKind && item.status === 'running' && liveTasks.hasLedger && (
                          <button type="button" className="float-right ml-2 text-xs text-[var(--danger)]"
                            onClick={() => void handleCancelJob(item.id)}>{t.liveJobCancel}</button>
                        )}
                        {(isUnverified || isVerified) && (
                          <p
                            data-testid="live-inline-tool-verification"
                            className={`mt-1 pl-5 text-[10.5px] ${
                              isVerified ? 'text-emerald-500' : 'text-amber-600 dark:text-amber-300'
                            }`}
                          >
                            {isVerified
                              ? isRu
                                ? 'Результат подтверждён'
                                : 'Outcome verified'
                              : isRu
                                ? 'Инструмент сообщил об успехе, результат не проверен'
                                : 'Tool reported success, outcome not verified'}
                          </p>
                        )}
                        {!expanded && item.progress && (
                          <div
                            data-testid="live-inline-tool-progress"
                            className="mt-1 pl-5 text-[10.5px] font-mono text-[var(--text)]/85 truncate"
                          >
                            {item.progress}
                          </div>
                        )}
                        {!expanded && compactArg && !item.progress && (
                          <div className="mt-1 pl-5 text-[10.5px] font-mono text-[var(--text-muted)]/85 truncate">
                            {compactArg}
                          </div>
                        )}
                        {expanded && (
                          <div className="mt-2 pt-2 border-t border-[var(--border)]/50 space-y-1.5">
                            <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                              {isRu ? 'Детали вызова' : 'Call details'}
                            </div>
                            <pre className="p-2 rounded-lg bg-[var(--bg)]/70 border border-[var(--border)]/45 text-[10.5px] font-mono text-[var(--text)] whitespace-pre-wrap break-words max-h-44 overflow-y-auto">
                              {item.argsPreview ?? item.detail}
                            </pre>
                            {steps.length > 0 && (
                              <div data-testid="live-inline-tool-steps" className="space-y-1">
                                <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                                  {isRu ? 'Этапы' : 'Steps'}
                                </div>
                                <ol className="p-2 rounded-lg bg-[var(--bg)]/70 border border-[var(--border)]/45 text-[10.5px] font-mono text-[var(--text-muted)] space-y-0.5 max-h-32 overflow-y-auto">
                                  {steps.map((step, idx) => (
                                    <li key={`${idx}-${step}`} className="break-words">
                                      {step}
                                    </li>
                                  ))}
                                </ol>
                              </div>
                            )}
                            {item.output && (
                              <div data-testid="live-inline-tool-output" className="space-y-1">
                                <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)]">
                                  {isRu ? 'Вывод' : 'Output'}
                                </div>
                                <pre className="p-2 rounded-lg bg-[var(--bg)]/70 border border-[var(--border)]/45 text-[10.5px] font-mono text-[var(--text)] whitespace-pre-wrap break-words max-h-44 overflow-y-auto">
                                  {item.output}
                                </pre>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                const turn = entry.turn;
                const isUser = turn.role === 'user';
                return (
                  <div
                    key={turn.id}
                    data-testid={`live-turn-${turn.id}`}
                    className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`${
                        isUser
                          ? 'max-w-[80%] rounded-2xl rounded-br-sm px-4 py-2.5 bg-[var(--elevated)] border border-[var(--border)]/60 text-[var(--text)]'
                          : 'max-w-[92%] py-1 text-[var(--text)]'
                      } ${!turn.final ? 'opacity-70 italic' : ''}`}
                    >
                      <div className="flex items-center justify-between gap-3 text-[10px] text-[var(--text-muted)] font-medium mb-1">
                        <span data-testid="live-turn-role">{isUser ? 'Вы' : 'Gemini'}</span>
                        <span className="flex items-center gap-1.5">
                          {!turn.final && (
                            <span className="text-[9px] uppercase font-mono tracking-wider text-[var(--accent)] animate-pulse">
                              interim
                            </span>
                          )}
                          {turn.at > 0 && <span className="font-mono opacity-70">{formatTurnTime(turn.at)}</span>}
                        </span>
                      </div>
                      <div
                        data-testid="live-turn-text"
                        className="text-[13.5px] text-[var(--text)] leading-[1.6] whitespace-pre-wrap break-words"
                      >
                        {turn.text}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="px-5 pb-4 pt-1 shrink-0">
        <div className="max-w-3xl mx-auto w-full empty:hidden mb-2">
          <LiveTasksDrawer />
          {!liveTasks.hasLedger && !liveTasks.tasks.length && jobs.length > 0 && (
            <div data-testid="live-jobs" className="max-h-[24vh] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 text-xs">
              {jobs.map((job) => {
                const kind = jobKindInfo(String(job.kind ?? 'mcp')).badge;
                const completed = job.status === 'completed';
                return (
                  <div key={job.id} className="px-1 py-1">
                    <div data-testid={`live-job-${job.id}`} data-status={job.status} className="flex items-center gap-2">
                      {job.status === 'running' && <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />}
                      <span className="text-[var(--text-muted)]">{kind}</span>
                      <span className={`truncate flex-1 ${completed ? 'line-through text-[var(--text-muted)]' : ''}`}>{job.label}</span>
                      <span className="text-[var(--text-muted)]">{getJobStatusLabel(job.status)}</span>
                      {job.status === 'running' && (
                        <button type="button" aria-label={t.liveJobCancel} data-testid={`live-job-cancel-${job.id}`}
                          onClick={() => void handleCancelJob(job.id)} className="p-1 hover:text-[var(--danger)]">
                          <X size={14} />
                        </button>
                      )}
                    </div>
                    {job.message && (job.status === 'failed' || (completed && job.kind !== 'mcp')) && (
                      <p data-testid={`live-job-message-${job.id}`} className={`break-words ${completed ? 'text-[var(--text-muted)]' : 'text-[var(--danger)]'}`}>
                        {completed ? `${kind}: ${job.message.length > 260 ? `${job.message.slice(0, 260)}…` : job.message}` : job.message}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {jobError && <p role="alert" data-testid="live-job-error" className="text-xs text-[var(--danger)]">{jobError}</p>}
        </div>
        <div
          data-testid="live-chat-composer"
          className="max-w-3xl mx-auto w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] focus-within:border-[var(--accent)]/60 transition-colors px-3.5 pt-2.5 pb-2 space-y-2 relative"
        >
          {/* Optional inline User Rules Popover above bottom bar */}
          {rulesPopoverOpen && (
            <div className="absolute left-0 right-0 bottom-full mb-2 z-40 shadow-lg rounded-xl">
              <UserRulesPanel compact onSaved={() => setRulesPopoverOpen(false)} />
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              type="text"
              data-testid="live-chat-input"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendTextMessage();
                }
              }}
              placeholder={t.liveChatPlaceholder}
              disabled={isSendingText}
              className="flex-1 min-w-0 bg-transparent text-[13.5px] text-[var(--text)] placeholder:text-[var(--text-muted)]/75 focus:outline-none py-0.5"
            />
            <button
              type="button"
              data-testid="live-chat-send-btn"
              onClick={() => void handleSendTextMessage()}
              disabled={!chatInput.trim() || isSendingText}
              aria-label={t.liveChatSend}
              title={t.liveChatSend}
              className="inline-flex items-center justify-center rounded-lg bg-[var(--accent)] p-1.5 text-[var(--accent-fg)] transition-opacity hover:opacity-90 disabled:opacity-30 cursor-pointer shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Unified Bottom Control Bar: Models on left, PC Control + Audio/Screen/Rules/Options + Start/Stop on right */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[var(--border)]/50">
            {/* Left: Live Model + Reasoning Model Selectors (fixed theme-safe contrast) */}
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <LiveModelPicker
                compact
                testId="live-model-select"
                value={liveCfg.model}
                onChange={(model) => void switchConfig({ model })}
                selectClassName="max-w-44 min-w-0 text-[11px] font-mono rounded-lg border border-[var(--border)] px-2 py-1 cursor-pointer truncate focus:outline-none focus:border-[var(--accent)]"
              />

              <ReasoningModelPicker
                value={reasoningModel}
                onChange={(model) => {
                  void setPref('tempo_ai_model', model);
                  saveUserRules({ reasoningModel: model });
                  if (liveCfg.executorMode === 'external') {
                    void saveLiveSettings({ executorModel: model }).then((saved) => setLiveCfg(saved));
                  }
                }}
              />
            </div>

            {/* Right: All Action Controls + Upward Context Popover */}
            <div
              ref={controlsContainerRef}
              data-testid="live-toolbar"
              className="relative flex flex-wrap items-center justify-end gap-1 shrink-0 max-w-full"
            >
              {onTogglePcControl && (
                <button
                  type="button"
                  data-testid="live-hub-pc-control-btn"
                  aria-pressed={Boolean(pcControlEnabled)}
                  onClick={onTogglePcControl}
                  title={`${t.livePcControl}: ${pcControlEnabled ? t.livePcControlEnabled : t.livePcControlDisabled}`}
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer border ${
                    pcControlEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/15'
                      : 'border-[var(--border)] bg-[var(--elevated)]/60 text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {pcControlEnabled ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline">{t.livePcControl}</span>
                </button>
              )}

              <button
                type="button"
                data-testid="live-reply-mode-btn"
                onClick={() => void handleToggleReplyMode()}
                disabled={modesBusy}
                aria-pressed={replyMode === 'voice'}
                aria-label={replyMode === 'voice' ? replyOnLabel : replyOffLabel}
                title={replyMode === 'voice' ? replyOnLabel : replyOffLabel}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1 text-xs disabled:opacity-50 disabled:cursor-default ${
                  replyMode === 'voice'
                    ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'text-[var(--danger)] bg-[var(--danger-soft)]'
                }`}
              >
                {replyMode === 'voice' ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              </button>

              <button
                type="button"
                data-testid="live-input-mode-btn"
                onClick={() => void handleToggleInputMode()}
                disabled={live || modesBusy}
                aria-pressed={keyboardOnly}
                aria-label={keyboardOnly ? inputKeyboardLabel : inputMicLabel}
                title={live ? inputLockedLabel : keyboardOnly ? inputKeyboardLabel : inputMicLabel}
                className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 text-xs disabled:opacity-40 disabled:cursor-not-allowed ${
                  keyboardOnly
                    ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] cursor-pointer'
                }`}
              >
                <Keyboard className="w-3.5 h-3.5" />
              </button>

              {live && (
                <button
                  type="button"
                  data-testid="live-pause-btn"
                  onClick={() => void handleTogglePause()}
                  aria-pressed={status.state === 'paused'}
                  aria-label={status.state === 'paused' ? t.liveResume : t.livePause}
                  title={status.state === 'paused' ? t.liveResume : t.livePause}
                  className={`inline-flex items-center justify-center gap-1.5 min-h-9 px-3 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                    status.state === 'paused'
                      ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]'
                  }`}
                >
                  {status.state === 'paused' ? <Play className="w-3.5 h-3.5 shrink-0" /> : <Pause className="w-3.5 h-3.5 shrink-0" />}
                  <span>{status.state === 'paused' ? t.liveResume : t.livePause}</span>
                </button>
              )}

              <button
                type="button"
                data-testid="live-mute-btn"
                disabled={keyboardOnly}
                onClick={handleToggleMute}
                title={keyboardOnly ? keyboardStateLabel : micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
                aria-label={keyboardOnly ? keyboardStateLabel : micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1 text-xs disabled:opacity-40 disabled:cursor-not-allowed ${
                  keyboardOnly || micMuted
                    ? 'text-[var(--danger)] bg-[var(--danger-soft)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
                }`}
              >
                {keyboardOnly || micMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              </button>

              {modeErrorText && (
                <span
                  data-testid="live-modes-error"
                  role="alert"
                  className="text-[10px] text-[var(--danger)] max-w-[180px] truncate"
                  title={modeErrorText}
                >
                  {modeErrorText}
                </span>
              )}

              <button
                type="button"
                data-testid="live-vision-continuous-btn"
                onClick={() => void handleToggleContinuous()}
                aria-pressed={status.vision === 'continuous'}
                title={`${t.liveScreenPermission}: ${t.liveVisionContinuousAction}`}
                aria-label={`${t.liveScreenPermission}: ${t.liveVisionContinuousAction}`}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1 text-xs ${
                  status.vision === 'continuous'
                    ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
                }`}
              >
                <Eye className="w-3.5 h-3.5 shrink-0" />
              </button>

              <button
                type="button"
                data-testid="live-rules-btn"
                onClick={() => {
                  setControlsMenuOpen(false);
                  setRulesPopoverOpen((v) => !v);
                }}
                aria-expanded={rulesPopoverOpen}
                title="User Rules"
                aria-label="User Rules"
                className={`p-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1 text-xs ${
                  rulesPopoverOpen
                    ? 'bg-[var(--elevated)] text-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
                }`}
              >
                <BookMarked className="w-3.5 h-3.5 shrink-0" />
              </button>

              <button
                type="button"
                data-testid="live-controls-menu-btn"
                onClick={() => {
                  setRulesPopoverOpen(false);
                  setControlsMenuOpen((v) => !v);
                }}
                aria-expanded={controlsMenuOpen}
                aria-haspopup="menu"
                aria-label={t.liveControlsToggle}
                title={t.liveControlsToggle}
                className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer flex items-center gap-1 ${
                  controlsMenuOpen
                    ? 'bg-[var(--elevated)] text-[var(--text)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
              </button>

              {onToggleLive && (
                <button
                  type="button"
                  data-testid="live-hub-toggle-btn"
                  onClick={onToggleLive}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg min-h-9 px-3.5 text-xs font-semibold transition-all cursor-pointer ${
                    live
                      ? 'bg-[var(--danger)] text-white border border-transparent hover:opacity-90'
                      : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
                  }`}
                >
                  {live ? <Square className="w-3 h-3 shrink-0" /> : <Play className="w-3 h-3 shrink-0" />}
                  <span>{live ? t.liveStop : t.liveHubStart}</span>
                </button>
              )}

              <button
                type="button"
                data-testid="live-stop-btn"
                onClick={handleStop}
                aria-label={t.liveStop}
                title={t.liveStop}
                hidden={Boolean(onToggleLive)}
                className={`inline-flex items-center justify-center gap-1.5 min-h-9 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 ${
                  live
                    ? 'bg-[var(--danger)] text-white hover:opacity-90'
                    : 'text-[var(--text-muted)]/60 hover:text-[var(--danger)] hover:bg-[var(--danger-soft)]'
                }`}
              >
                <Square className="w-3.5 h-3.5 shrink-0" />
                <span>{t.liveStop}</span>
              </button>

              {/* Upward Floating Context Popover (hidden until opened) */}
              <div
                data-testid="live-controls-popover"
                aria-hidden={!controlsMenuOpen}
                className={
                  controlsMenuOpen
                    ? 'absolute right-0 bottom-full mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-md p-3.5 space-y-3.5 z-40'
                    : 'hidden'
                }
              >
                <div className="space-y-2">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                    {t.liveControlsSectionVoice}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[var(--text-muted)]">{t.settingsVoiceVoice}</span>
                    <select
                      data-testid="live-voice-select"
                      aria-label={t.settingsVoiceVoice}
                      data-voice-source={liveVoicesState.source ?? 'pending'}
                      data-voice-fallback={liveVoicesState.fallback ? 'true' : undefined}
                      value={matchedVoice ? matchedVoice.id : liveCfg.voice}
                      onChange={(e) => void switchConfig({ voice: e.target.value })}
                      // Preserve the saved voice even when the model's current
                      // catalog (or fallback) does not list it.
                      style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
                      className="w-32 text-xs border border-[var(--border)] rounded-lg px-2 py-1 cursor-pointer truncate"
                    >
                      {voiceChoices.map((v) => (
                        <option key={v} value={v} style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                          {voiceOptionLabel(v)}
                        </option>
                      ))}
                    </select>
                    {(liveVoicesState.loading || liveVoicesState.refreshing) && (
                      <Loader2 className="w-3 h-3 animate-spin text-[var(--text-muted)] shrink-0" />
                    )}
                    {(liveVoicesState.source === 'live' || liveVoicesState.fallback || liveVoicesState.error) && (
                      <button
                        type="button"
                        data-testid="live-voice-refresh"
                        aria-label={t.liveModelsRefresh}
                        title={liveVoicesState.error ?? t.liveModelsRefresh}
                        disabled={liveVoicesState.loading || liveVoicesState.refreshing}
                        onClick={() => liveVoicesState.refresh(true)}
                        className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer disabled:opacity-40 shrink-0"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  {liveVoicesState.fallback && (
                    <p
                      data-testid="live-voice-fallback"
                      title={liveVoicesState.error ?? undefined}
                      className="text-[10px] text-[var(--text-muted)]"
                    >
                      {I18nService.getLang() === 'ru'
                        ? 'Резервный статический список голосов (официальный каталог Google).'
                        : 'Static fallback voice list (official Google catalog).'}
                    </p>
                  )}
                  {liveVoicesState.error && !liveVoicesState.fallback && (
                    <p
                      data-testid="live-voice-error"
                      title={liveVoicesState.error}
                      className="text-[10px] text-[var(--danger)]"
                    >
                      {I18nService.getLang() === 'ru'
                        ? 'Не удалось обновить голоса; используется кэш.'
                        : 'Could not refresh voices; using cached list.'}
                    </p>
                  )}
                  {savedVoiceMissing && liveCfg.voice && (
                    <p data-testid="live-voice-saved-note" className="text-[10px] text-[var(--text-muted)]">
                      {t.liveModelsSaved}: {liveCfg.voice}
                    </p>
                  )}

                  <div className="flex items-center gap-2 pt-0.5">
                    <Volume2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <label htmlFor="live-agent-volume" className="sr-only">
                      {t.liveAgentVolume}
                    </label>
                    <input
                      id="live-agent-volume"
                      data-testid="live-agent-volume"
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={agentVolume}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setAgentVolume(v);
                        void LiveVoice.setVolume(v);
                        void saveLiveSettings({ agentVolume: v });
                      }}
                      className="flex-1 accent-[var(--accent)] cursor-pointer"
                    />
                    <span data-testid="live-agent-volume-value" className="text-[10px] font-mono text-[var(--text-muted)] w-8 text-right">
                      {Math.round(agentVolume * 100)}%
                    </span>
                  </div>
                </div>

                <div className="space-y-2 pt-2.5 border-t border-[var(--border)]/70">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                    {t.liveControlsSectionScreen}
                  </div>

                  {monitors.length > 0 && (
                    <select
                      data-testid="live-monitor-select"
                      aria-label={t.liveMonitorSelectLabel}
                      title={t.liveMonitorSelectLabel}
                      value={selectedMonitor}
                      onChange={(e) => void handleSelectMonitor(e.target.value)}
                      style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
                      className="w-full text-xs border border-[var(--border)] rounded-lg px-2 py-1.5 cursor-pointer truncate"
                    >
                      <option value="auto" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                        {t.liveMonitorAuto}
                      </option>
                      {monitors.map((m, idx) => (
                        <option
                          key={m.id}
                          value={String(m.id)}
                          style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}
                        >
                          {`${idx + 1}. ${m.name} (${m.width}×${m.height}${m.isPrimary ? `, ${t.liveMonitorPrimary}` : ''})`}
                        </option>
                      ))}
                    </select>
                  )}

                  <div
                    data-testid="live-permissions"
                    className="text-[11px] text-[var(--text-muted)] space-y-0.5 pt-1"
                  >
                    <div data-testid="live-permission-screen">
                      {t.liveScreenPermission}: {getVisionLabel()}
                    </div>
                  </div>
                </div>

                {transcripts.length > 0 && (
                  <div className="pt-2 border-t border-[var(--border)]/70">
                    <button
                      type="button"
                      data-testid="live-clear-history-btn"
                      onClick={handleClearHistory}
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>{t.liveHistoryClear}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
