import React, { useEffect, useState, useRef } from 'react';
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
  Keyboard,
  Trash2,
  X,
  Loader2,
  Send,
  SlidersHorizontal,
  Play,
  Pause,
  BookMarked,
  Brain,
  Zap,
  Sparkles,
} from 'lucide-react';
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
} from '../services/liveVoice';
import { I18nService } from '../services/i18n';
import { setCurrentScreen } from '../services/liveTools';
import {
  loadLiveSettings,
  saveLiveSettings,
  subscribeLiveSettings,
  LIVE_VOICES,
} from '../services/liveSettings';
import { loadLiveHistory, appendLiveHistory, clearLiveHistory } from '../services/liveHistory';
import {
  loadLiveSessions,
  createLiveSession,
  appendTurnToLiveSession,
  deleteLiveSession,
  getActiveLiveSessionId,
  type LiveSessionRecord,
} from '../services/liveSessions';
import { AgentPresence } from './AgentPresence';
import { LiveAudioVisualizer } from './LiveAudioVisualizer';
import { LiveModelPicker } from './LiveModelPicker';
import { ReasoningModelPicker } from './ReasoningModelPicker';
import { UserRulesPanel } from './UserRulesPanel';
import { LiveTasksDrawer } from './LiveTasksDrawer';
import { useLiveTasks } from '../services/liveTasks';
import { useLiveModes } from '../services/liveModes';

import { getPref, setPref } from '../services/settings';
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
  conversation?: LiveSessionRecord;
  onSendLiveText?: (text: string) => Promise<LiveTurn>;
  onClearConversation?: () => void;
  sessionLocked?: boolean;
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

export const LiveVoicePanel: React.FC<LiveVoicePanelProps> = ({
  onClose,
  onOpenSettings,
  activeScreen,
  startError,
  onRetryStart,
  sessionId: controlledSessionId,
  conversation,
  onSendLiveText,
  onClearConversation,
  sessionLocked,
  onEnsureLiveStarted,
  onToggleLive,
  pcControlEnabled,
  onTogglePcControl,
}) => {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? DEFAULT_STATUS);
  const {
    replyMode,
    inputMode,
    setReplyMode,
    setInputMode,
    busy: modesBusy,
    error: modesError,
  } = useLiveModes();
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
    ? 'Ответы показываются на экране (субтитры).'
    : 'Replies appear on screen (captions).';

  const [internalSessionId] = useState<string>(() => {
    if (controlledSessionId) return controlledSessionId;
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
  const managed = Boolean(conversation);
  const [localTurns, setTranscripts] = useState<LiveTurn[]>(() => {
    if (managed) return [];
    const sessions = loadLiveSessions();
    const match = sessions.find((s) => s.id === activeSessionId);
    if (match && match.turns.length > 0) {
      return match.turns.map((e) => ({ id: e.id, role: e.role, text: e.text, final: true, at: e.at }));
    }
    return loadLiveHistory().map((e) => ({ id: e.id, role: e.role, text: e.text, final: true, at: e.at }));
  });

  const transcripts = React.useMemo(() => {
    if (!conversation) return localTurns;
    const saved = conversation.turns.map((turn) => ({ ...turn, final: true }));
    return saved.concat(localTurns);
  }, [conversation, localTurns]);

  const prevControlledSessionRef = useRef(controlledSessionId);
  useEffect(() => {
    if (controlledSessionId === undefined || controlledSessionId === prevControlledSessionRef.current) return;
    prevControlledSessionRef.current = controlledSessionId;
    const sessions = loadLiveSessions();
    const match = sessions.find((s) => s.id === controlledSessionId);
    setTranscripts(
      match ? match.turns.map((e) => ({ id: e.id, role: e.role, text: e.text, final: true, at: e.at })) : [],
    );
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
  const [liveCfg, setLiveCfg] = useState(() => {
    const s = loadLiveSettings();
    return {
      model: s.model,
      voice: s.voice,
      voiceTransport: s.voiceTransport,
      executorMode: s.executorMode,
      executorModel: s.executorModel,
      hindsightEnabled: s.hindsightEnabled,
    };
  });
  const [telemetry, setTelemetry] = useState<LiveTelemetrySnapshot | null>(null);
  const [actionLog, setActionLog] = useState<LiveActionLogEvent[]>([]);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [memoryQuery, setMemoryQuery] = useState('');
  const [memoryNote, setMemoryNote] = useState('');
  const [memoryResults, setMemoryResults] = useState<HindsightMemoryItem[]>([]);
  const [memoryReflectText, setMemoryReflectText] = useState<string | null>(null);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryFeedback, setMemoryFeedback] = useState<string | null>(null);
  const [monitors, setMonitors] = useState<LiveMonitorInfo[]>([]);
  const [selectedMonitor, setSelectedMonitor] = useState<string>('auto');

  const controlsContainerRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cursorTimerRef = useRef<number | null>(null);
  const pushedVolumeRef = useRef<number | null>(null);

  useEffect(() => {
    if (!controlsMenuOpen) return undefined;
    const handleOutside = (e: MouseEvent) => {
      if (controlsContainerRef.current && !controlsContainerRef.current.contains(e.target as Node)) {
        setControlsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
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
      }
    });

    const unsubTranscript = LiveVoice.subscribeTranscript((turn) => {
      if (!managed && turn.final && turn.text.trim()) {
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
        if (managed && turn.final && loadLiveSettings().saveSessions) {
          return existingIdx < 0 ? prev : prev.filter((_, i) => i !== existingIdx);
        }
        if (existingIdx >= 0) {
          const next = [...prev];
          next[existingIdx] = turn;
          return next;
        }
        if (prev.length > 0) {
          const last = prev[prev.length - 1];
          if (!last.final && last.role === turn.role && !pfx && !turnPrefix(last.id)) {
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

    const unsubActionLog =
      typeof LiveVoice.subscribeActionLog === 'function'
        ? LiveVoice.subscribeActionLog((ev) => {
            setActionLog((prev) => [...prev.slice(-5), ev]);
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
      unsubTranscript();
      unsubCursor();
      unsubJobs();
      unsubTakeover();
      unsubTelemetry();
      unsubActionLog();
      if (cursorTimerRef.current !== null) {
        window.clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
    };
  }, [activeScreen, legacySessionStamp, managed]);

  useEffect(() => {
    return subscribeLiveSettings((next) => {
      setLiveCfg({
        model: next.model,
        voice: next.voice,
        voiceTransport: next.voiceTransport,
        executorMode: next.executorMode,
        executorModel: next.executorModel,
        hindsightEnabled: next.hindsightEnabled,
      });
      setAgentVolume(next.agentVolume);
    });
  }, []);

  const live = status.state !== 'idle' && status.state !== 'error';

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
      if (!active) return;
      try {
        const [mic, agent] = await Promise.all([
        keyboardOnly ? Promise.resolve(0) : LiveVoice.micLevel(),
        LiveVoice.agentLevel(),
      ]);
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
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [transcripts]);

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

  const handleTogglePause = async () => {
    try {
      setActionError(null);
      if (status.state === 'paused') {
        await LiveVoice.resume();
      } else {
        await LiveVoice.pause();
      }
    } catch (e) {
      reportAction(e);
    }
  };

  const liveRef = useRef(live);
  const stopRef = useRef(handleStop);
  useEffect(() => {
    liveRef.current = live;
    stopRef.current = handleStop;
  });
  useEffect(() => {
    // Esc with an open menu closes the menu; with an active session and no
    // menu it stops the session (the panel's kill-switch; the global Esc
    // hook covers GUI execution while the main window is not focused).
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (controlsMenuOpen) {
        setControlsMenuOpen(false);
      } else if (liveRef.current) {
        void stopRef.current();
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [controlsMenuOpen]);

  const handleToggleContinuous = async () => {
    try {
      setActionError(null);
      await LiveVoice.setVision(status.vision === 'continuous' ? 'off' : 'continuous');
    } catch (e) {
      reportAction(e);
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
      if (onSendLiveText) {
        const turn = await onSendLiveText(text);
        if (!loadLiveSettings().saveSessions) setTranscripts((prev) => [...prev, turn]);
        setChatInput('');
        return;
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
    const next = await saveLiveSettings(patch);
    setLiveCfg({
      model: next.model,
      voice: next.voice,
      voiceTransport: next.voiceTransport,
      executorMode: next.executorMode,
      executorModel: next.executorModel,
      hindsightEnabled: next.hindsightEnabled,
    });
    if (!isLive) return;
    try {
      setActionError(null);
      await LiveVoice.stop();
      if (onEnsureLiveStarted) {
        await onEnsureLiveStarted();
        return;
      }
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
    if (onClearConversation) onClearConversation();
    else {
      clearLiveHistory();
      deleteLiveSession(activeSessionIdRef.current);
    }
    setTranscripts([]);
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

  return (
    <div
      data-testid="live-voice-panel"
      className="flex h-full min-h-0 max-h-full flex-col overflow-hidden bg-[var(--bg)]"
    >
      {/* Minimalist Living Agent Status Ribbon (Controls live cleanly in the bottom dock) */}
      <div hidden={Boolean(onToggleLive) && !live && !cursorFlash} className="px-4 py-2 border-b border-[var(--border)]/40 bg-[var(--bg)] shrink-0">
        <div className="max-w-3xl mx-auto w-full flex items-center justify-between gap-2">
          <div data-testid="live-orb-block" className="flex items-center gap-2.5 min-w-0">
            <div className="relative shrink-0">
              <AgentPresence level={live ? (keyboardOnly ? 0 : agentLevel) : 0} state={keyboardOnly ? 'idle' : status.state} size={28} />
              <span
                data-testid="live-state-dot"
                className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-[var(--bg)] ${
                  isError
                    ? 'bg-[var(--danger)] animate-pulse'
                    : status.state === 'listening'
                      ? keyboardOnly
                        ? 'bg-[var(--text-muted)]/60'
                        : 'bg-[var(--accent)] animate-pulse'
                      : status.state === 'speaking'
                        ? 'bg-emerald-500 animate-pulse'
                        : status.state === 'thinking' || status.state === 'connecting'
                          ? 'bg-amber-400 animate-pulse'
                          : status.state === 'reconnecting'
                            ? 'bg-amber-500 animate-spin'
                            : 'bg-[var(--text-muted)]/50'
                }`}
              />
            </div>

            <div data-testid="live-hearing-row" className="flex items-center gap-2 min-w-0">
              <span
                data-testid="live-state-label"
                className="text-xs font-medium text-[var(--text)] truncate"
              >
                {getStateLabel()}
              </span>
              <div className={live ? 'opacity-100 transition-opacity' : 'opacity-35 transition-opacity'}>
                <LiveAudioVisualizer level={live && !keyboardOnly ? micLevel : 0} state={keyboardOnly ? 'idle' : status.state} barCount={7} height={13} />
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

      {/* Skydive Telemetry, Multi-Role Pills & Live Action Timeline */}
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
            {liveCfg.executorMode === 'external' && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-indigo-500/35 bg-indigo-500/10 text-indigo-500 dark:text-indigo-300 font-mono">
                Exec: {liveCfg.executorModel}
              </span>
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

          <div className="flex items-center gap-1.5 shrink-0">
            {liveCfg.hindsightEnabled && (
              <button
                type="button"
                data-testid="live-memory-drawer-toggle"
                onClick={() => setMemoryOpen((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium transition-colors cursor-pointer ${
                  memoryOpen
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--elevated)]/70 text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <Brain className="w-3 h-3" />
                <span>{t.liveMemoryTitle}</span>
              </button>
            )}
          </div>
        </div>

        {actionLog.length > 0 && (
          <div
            data-testid="live-action-timeline"
            className="max-w-3xl mx-auto w-full mt-1.5 flex items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            {actionLog.map((ev) => (
              <span
                key={ev.id}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono shrink-0 ${
                  ev.ok
                    ? 'border-[var(--border)]/70 bg-[var(--bg)]/80 text-[var(--text-muted)]'
                    : 'border-[var(--danger)]/40 bg-[var(--danger)]/10 text-[var(--danger)]'
                }`}
                title={`${ev.label}: ${ev.detail}`}
              >
                <span className="uppercase font-semibold text-[var(--accent)]">{ev.source}</span>
                <span className="max-w-[140px] truncate">{ev.detail}</span>
                <span className="opacity-65">{ev.durationMs}ms</span>
              </span>
            ))}
          </div>
        )}

        {memoryOpen && liveCfg.hindsightEnabled && (
          <div
            data-testid="live-memory-drawer"
            className="max-w-3xl mx-auto w-full mt-2 p-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] shadow-sm space-y-2"
          >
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

      {(startError || actionError || modeErrorText || takeoverNotice || (status.awaitingArm && !status.osArmed) || isError) && (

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

            {modeErrorText && (
              <div
                data-testid="live-modes-error"
                role="alert"
                className="p-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] text-xs text-[var(--danger)] flex items-center justify-between gap-2"
              >
                <p className="font-medium break-words">{modeErrorText}</p>
                <button
                  type="button"
                  onClick={() => setModeError(null)}
                  className="p-0.5 rounded hover:bg-[var(--danger)]/15 cursor-pointer shrink-0"
                  aria-label="Close"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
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
        className="flex-1 min-h-0 overflow-y-auto px-5 py-6 scrollbar-thin"
      >
        <div className="max-w-3xl mx-auto w-full h-full flex flex-col">
          {transcripts.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 px-4 gap-3">
              <AgentPresence level={live ? (keyboardOnly ? 0 : agentLevel) : 0} state={keyboardOnly ? 'idle' : status.state} size={56} />
              <div className="space-y-1 max-w-sm">
                <h2 className="text-lg font-semibold tracking-tight text-[var(--text)]">
                  {t.liveEmptyGreeting}
                </h2>
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  {keyboardOnly
                    ? (live ? keyboardStateLabel : isRu ? 'Введите команду или запустите Live без микрофона' : 'Type a request or start Live without a microphone')
                    : live ? t.liveStateListening : t.liveEmptyHint}
                </p>
                {replyMode === 'captions' && (
                  <p data-testid="live-captions-hint" className="text-[11px] text-[var(--text-muted)]">
                    {captionsHint}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-5 pb-4">
              {transcripts.map((turn) => {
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
                const kind = job.kind === 'hermes' ? 'Hermes' : job.kind === 'paseo' ? 'OMP / Paseo' : 'MCP';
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
              {jobError && <p data-testid="live-job-error" className="text-[var(--danger)]">{jobError}</p>}
            </div>
          )}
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
              placeholder={keyboardOnly ? (isRu ? 'Напишите агенту…' : 'Type a request…') : t.liveChatPlaceholder}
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
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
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
                } ${live ? '' : 'cursor-pointer'}`}
              >
                <Keyboard className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="live-mute-btn"
                disabled={keyboardOnly}
                onClick={handleToggleMute}
                title={keyboardOnly ? keyboardStateLabel : micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
                aria-label={keyboardOnly ? keyboardStateLabel : micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1 text-xs ${
                  micMuted
                    ? 'text-[var(--danger)] bg-[var(--danger-soft)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
                }`}
              >
                {keyboardOnly || micMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              </button>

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
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
                    live
                      ? 'bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)] hover:bg-[var(--danger)] hover:text-white'
                      : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
                  }`}
                >
                  {live ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  <span>{live ? t.liveStop : t.liveHubStart}</span>
                </button>
              )}

              {live && (
                <button
                  type="button"
                  data-testid="live-pause-btn"
                  onClick={handleTogglePause}
                  aria-label={status.state === 'paused' ? t.liveResume : t.livePause}
                  title={status.state === 'paused' ? t.liveResume : t.livePause}
                  className="p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]"
                >
                  {status.state === 'paused' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                </button>
              )}

              <button
                type="button"
                data-testid="live-stop-btn"
                onClick={handleStop}
                aria-label={t.liveStop}
                title={t.liveStop}
                hidden={Boolean(onToggleLive)}
                className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
                  live
                    ? 'text-[var(--danger)] bg-[var(--danger-soft)] hover:bg-[var(--danger)] hover:text-white'
                    : 'text-[var(--text-muted)]/60 hover:text-[var(--danger)] hover:bg-[var(--danger-soft)]'
                }`}
              >
                <Square className="w-3.5 h-3.5" />
              </button>

              {/* Upward Floating Context Popover (hidden until opened) */}
              <div
                data-testid="live-controls-popover"
                aria-hidden={!controlsMenuOpen}
                className={
                  controlsMenuOpen
                    ? 'absolute right-0 bottom-full mb-2 w-72 rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-md p-3.5 space-y-3.5 z-40'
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
                      value={liveCfg.voice}
                      onChange={(e) => void switchConfig({ voice: e.target.value })}
                      // Preserve a saved custom voice (Gemini 4 names) even
                      // though it is not in the prebuilt list.
                      style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
                      className="w-32 text-xs border border-[var(--border)] rounded-lg px-2 py-1 cursor-pointer truncate"
                    >
                      {LIVE_VOICES.map((v) => (
                        <option key={v} value={v} style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                          {v}
                        </option>
                      ))}
                      {!LIVE_VOICES.includes(liveCfg.voice) && (
                        <option key="custom" value={liveCfg.voice} style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                          {liveCfg.voice}
                        </option>
                      )}
                    </select>
                  </div>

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
                      disabled={sessionLocked}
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
