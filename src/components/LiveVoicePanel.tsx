import React, { useEffect, useState, useRef } from 'react';
import {
  Square,
  Eye,
  Monitor,
  Settings,
  ShieldCheck,
  ShieldAlert,
  AlertCircle,
  Mic,
  MicOff,
  MousePointerClick,
  X,
  Send,
  Volume2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  LiveVoice,
  type LiveStatus,
  type LiveTurn,
  type LiveErrorCode,
  type LiveJob,
  type LiveJobStatus,
  type LiveMonitorInfo,
} from '../services/liveVoice';
import { setCurrentScreen } from '../services/liveTools';
import { loadLiveSettings, saveLiveSettings, subscribeLiveSettings, LIVE_VOICES } from '../services/liveSettings';
import { LiveModelPicker } from './LiveModelPicker';
import { loadLiveHistory, appendLiveHistory, clearLiveHistory } from '../services/liveHistory';
import {
  appendTurnToLiveSession,
  loadLiveSessions,
  getActiveLiveSessionId,
  createLiveSession,
  deleteLiveSession,
} from '../services/liveSessions';
import { LiveAudioVisualizer } from './LiveAudioVisualizer';
import { AgentPresence } from './AgentPresence';
import { I18nService } from '../services/i18n';

export interface LiveVoicePanelProps {
  activeScreen?: string | null;
  onOpenSettings?: () => void;
  onClose?: () => void;
  /** Drawer-owned start failure (IPC rejection before any session state). */
  startError?: string | null;
  onRetryStart?: () => void;
  /** Active persistent session id (when hosted inside LiveHubView). */
  sessionId?: string | null;
  /** Optional callback to start Live when the user sends a text message while idle. */
  onEnsureLiveStarted?: () => Promise<boolean>;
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

function formatTurnTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export const LiveVoicePanel: React.FC<LiveVoicePanelProps> = ({
  activeScreen,
  onOpenSettings,
  onClose,
  startError,
  onRetryStart,
  sessionId: controlledSessionId,
  onEnsureLiveStarted,
}) => {
  const t = I18nService.t();
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? DEFAULT_STATUS);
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

  // Sync displayed transcript when user switches session in the sidebar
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
  const [jobError, setJobError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cursorFlash, setCursorFlash] = useState<{ x: number; y: number; action: string } | null>(null);
  const [chatInput, setChatInput] = useState('');
  const [isSendingText, setIsSendingText] = useState(false);

  const [agentVolume, setAgentVolume] = useState<number>(() => {
    try {
      return loadLiveSettings().agentVolume ?? 1;
    } catch {
      return 1;
    }
  });
  const [liveCfg, setLiveCfg] = useState(() => {
    const s = loadLiveSettings();
    return { model: s.model, voice: s.voice };
  });
  const [monitors, setMonitors] = useState<LiveMonitorInfo[]>([]);
  const [selectedMonitor, setSelectedMonitor] = useState<string>('auto');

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

  const pushedVolumeRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cursorTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCurrentScreen(activeScreen ?? 'dashboard');

    const unsubStatus = LiveVoice.subscribe((nextStatus) => {
      setStatus(nextStatus);
      if (nextStatus.state === 'idle' || nextStatus.state === 'error') {
        setJobs([]);
        setJobError(null);
      }
    });

    const unsubTranscript = LiveVoice.subscribeTranscript((turn) => {
      if (turn.final) {
        appendLiveHistory(turn, legacySessionStamp);
        appendTurnToLiveSession(activeSessionIdRef.current, turn);
      }
      setTranscripts((prev) => {
        const idIdx = prev.findIndex((item) => item.id === turn.id);
        if (idIdx >= 0) {
          const next = [...prev];
          next[idIdx] = turn;
          return next;
        }

        if (turn.role === 'model' && !turn.final && turn.id.includes(':')) {
          const prefix = turn.id.split(':')[0];
          const liveIdx = prev.findIndex((item) => !item.final && item.id.startsWith(prefix + ':'));
          if (liveIdx >= 0) {
            const next = [...prev];
            next[liveIdx] = turn;
            return next;
          }
          return [...prev, turn];
        }

        const interimIdx = prev.findIndex((item) => item.role === turn.role && !item.final);
        if (interimIdx >= 0) {
          const next = [...prev];
          next[interimIdx] = turn;
          return next;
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

    return () => {
      if (activeScreen) {
        setCurrentScreen(null);
      }
      unsubStatus();
      unsubTranscript();
      unsubCursor();
      unsubJobs();
      if (cursorTimerRef.current !== null) {
        window.clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
    };
  }, [activeScreen, legacySessionStamp]);

  useEffect(() => {
    return subscribeLiveSettings((next) => {
      setLiveCfg({ model: next.model, voice: next.voice });
      setAgentVolume(next.agentVolume);
    });
  }, []);

  const live = status.state !== 'idle' && status.state !== 'error';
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
  }, [status.state]);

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

  const handleVisionOnce = async () => {
    try {
      setActionError(null);
      await LiveVoice.setVision('once');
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

  const handleTogglePcControl = async () => {
    try {
      setActionError(null);
      await LiveVoice.armOs(!status.osArmed);
    } catch (e) {
      reportAction(e);
    }
  };

  const handleArmOs = async () => {
    try {
      setActionError(null);
      await LiveVoice.armOs(true);
      if (status.vision === 'off') {
        await LiveVoice.setVision('continuous');
      }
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
    setLiveCfg({ model: next.model, voice: next.voice });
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
  };

  const getStateLabel = (): string => {
    switch (status.state) {
      case 'idle':
        return t.liveStateIdle;
      case 'connecting':
        return t.liveStateConnecting;
      case 'listening':
        return t.liveStateListening;
      case 'thinking':
        return t.liveStateThinking;
      case 'speaking':
        return t.liveStateSpeaking;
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
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-xl shadow-xl flex h-full min-h-0 max-h-full flex-col overflow-hidden"
    >
      {/* Top Living Agent Header & Toolbar */}
      <div className="px-4 py-3 border-b border-[var(--border)]/70 bg-[var(--surface)]/50 space-y-2.5 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Living Agent Presence Orb + Hearing State */}
          <div data-testid="live-orb-block" className="flex items-center gap-3 min-w-0 flex-1 basis-52">
            <div className="relative shrink-0">
              <AgentPresence level={live ? agentLevel : 0} state={status.state} size={44} />
              <span
                data-testid="live-state-dot"
                className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--surface)] ${
                  isError
                    ? 'bg-[var(--danger)] animate-pulse'
                    : status.state === 'listening'
                      ? 'bg-[var(--accent)] animate-pulse'
                      : status.state === 'speaking'
                        ? 'bg-emerald-500 animate-pulse'
                        : status.state === 'thinking' || status.state === 'connecting'
                          ? 'bg-amber-400 animate-pulse'
                          : status.state === 'reconnecting'
                            ? 'bg-amber-500 animate-spin'
                            : 'bg-[var(--text-muted)]'
                }`}
              />
            </div>

            <div className="min-w-0 flex-1 space-y-1">
              <div data-testid="live-hearing-row" className="flex items-center gap-2 min-w-0">
                <span
                  data-testid="live-state-label"
                  className="text-xs font-semibold tracking-tight text-[var(--text)] truncate"
                >
                  {getStateLabel()}
                </span>
                <LiveAudioVisualizer level={live ? micLevel : 0} state={status.state} barCount={7} height={14} />
              </div>

              <div
                data-testid="live-permissions"
                className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-x-2.5 gap-y-0.5 [@media(max-height:700px)]:hidden"
              >
                <span data-testid="live-permission-screen">
                  {t.liveScreenPermission}: {getVisionLabel()}
                </span>
                <span className="opacity-40">·</span>
                <span data-testid="live-permission-os">
                  {t.liveOsGrant}: {status.osArmed ? t.liveOsGrantGranted : t.liveOsGrantNotGranted}
                </span>
              </div>
            </div>
          </div>

          {/* Action Toolbar */}
          <div data-testid="live-toolbar" className="flex flex-wrap items-center justify-end gap-1.5 shrink-0 max-w-full">
            <button
              type="button"
              data-testid="live-vision-once-btn"
              onClick={() => void handleVisionOnce()}
              title={`${t.liveScreenPermission}: ${t.liveVisionOnceAction}`}
              className="px-2 py-1.5 rounded-lg border text-xs transition-all cursor-pointer flex items-center gap-1 border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]"
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span className="text-[11px] font-medium">{t.liveVisionOnceAction}</span>
            </button>
            <button
              type="button"
              data-testid="live-vision-continuous-btn"
              onClick={() => void handleToggleContinuous()}
              aria-pressed={status.vision === 'continuous'}
              title={`${t.liveScreenPermission}: ${t.liveVisionContinuousAction}`}
              className={`px-2 py-1.5 rounded-lg border text-xs transition-all cursor-pointer flex items-center gap-1 ${
                status.vision === 'continuous'
                  ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
              }`}
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span className="text-[11px] font-medium">{t.liveVisionContinuousAction}</span>
            </button>

            <button
              type="button"
              data-testid="live-arm-toggle-btn"
              onClick={() => void handleTogglePcControl()}
              aria-pressed={status.osArmed}
              title={status.osArmed ? t.livePcControlEnabled : t.livePcControlDisabled}
              className={`px-2 py-1.5 rounded-lg border text-xs transition-all cursor-pointer flex items-center gap-1 ${
                status.osArmed
                  ? 'border-emerald-500/70 text-emerald-500 bg-emerald-500/10'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
              }`}
            >
              {status.osArmed ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
              <span className="text-[11px] font-medium">
                {status.osArmed ? t.livePcControlOn : t.livePcControlOff}
              </span>
            </button>

            <button
              type="button"
              data-testid="live-mute-btn"
              onClick={handleToggleMute}
              title={micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
              className={`px-2 py-1.5 rounded-lg border text-xs transition-all cursor-pointer flex items-center gap-1 ${
                micMuted
                  ? 'border-[var(--danger-border)] text-[var(--danger)] bg-[var(--danger-soft)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
              }`}
            >
              {micMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
              <span className="text-[11px] font-medium">
                {micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
              </span>
            </button>

            {cursorFlash && (
              <span
                data-testid="live-cursor-flash"
                className="px-2 py-1.5 rounded-lg border border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)] text-xs flex items-center gap-1 animate-pulse"
                title={`${cursorFlash.action} @ ${cursorFlash.x}, ${cursorFlash.y}`}
              >
                <MousePointerClick className="w-3.5 h-3.5" />
                <span className="text-[10px] font-mono">
                  {cursorFlash.x},{cursorFlash.y}
                </span>
              </span>
            )}

            <button
              type="button"
              data-testid="live-stop-btn"
              onClick={handleStop}
              aria-label={t.liveStop}
              title={t.liveStop}
              className="p-1.5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white transition-all cursor-pointer shrink-0"
            >
              <Square className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Compact Config Strip: Model, Voice, Monitor & Agent Volume */}
        <div className="flex flex-wrap items-center gap-2">
          <LiveModelPicker
            testId="live-model-select"
            value={liveCfg.model}
            onChange={(model) => void switchConfig({ model })}
            selectClassName="flex-1 basis-40 min-w-0 text-[11px] font-mono bg-[var(--bg)] text-[var(--text)] border border-[var(--border)] rounded-lg px-2 py-1.5 cursor-pointer truncate"
          />
          <select
            data-testid="live-voice-select"
            aria-label={t.settingsVoiceVoice}
            value={liveCfg.voice}
            onChange={(e) => void switchConfig({ voice: e.target.value })}
            className="w-24 shrink-0 text-[11px] bg-[var(--bg)] text-[var(--text)] border border-[var(--border)] rounded-lg px-2 py-1.5 cursor-pointer truncate"
          >
            {LIVE_VOICES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          {monitors.length > 0 && (
            <select
              data-testid="live-monitor-select"
              aria-label={t.liveMonitorSelectLabel}
              title={t.liveMonitorSelectLabel}
              value={selectedMonitor}
              onChange={(e) => void handleSelectMonitor(e.target.value)}
              className="max-w-44 shrink-0 text-[11px] bg-[var(--bg)] text-[var(--text)] border border-[var(--border)] rounded-lg px-2 py-1.5 cursor-pointer truncate"
            >
              <option value="auto">{t.liveMonitorAuto}</option>
              {monitors.map((m, idx) => (
                <option key={m.id} value={String(m.id)}>
                  {`${idx + 1}. ${m.name} (${m.width}×${m.height}${m.isPrimary ? `, ${t.liveMonitorPrimary}` : ''})`}
                </option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-1.5 shrink-0 px-2 py-1 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60">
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
              className="w-16 accent-[var(--accent)] cursor-pointer"
            />
            <span data-testid="live-agent-volume-value" className="text-[10px] font-mono text-[var(--text-muted)] w-8 text-right">
              {Math.round(agentVolume * 100)}%
            </span>
          </div>
        </div>
      </div>

      {/* Contextual Alerts, Permissions Prompt & Background Jobs */}
      {(startError || actionError || (status.awaitingArm && !status.osArmed) || isError || jobs.length > 0) && (
        <div className="px-4 pt-2.5 space-y-2 shrink-0">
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
              className="p-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] text-xs text-[var(--danger)] font-medium"
            >
              {actionError}
            </div>
          )}

          {status.awaitingArm && !status.osArmed && (
            <div
              data-testid="live-awaiting-arm-prompt"
              className="p-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] flex flex-wrap items-center justify-between gap-2 text-xs animate-fadeIn"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Monitor className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="text-[var(--text)] font-medium leading-snug">{t.liveAwaitingArmPrompt}</span>
              </div>
              <button
                type="button"
                data-testid="live-arm-btn"
                onClick={handleArmOs}
                className="py-1.5 px-3 rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-all cursor-pointer shadow-sm shrink-0"
              >
                {t.liveAllowPcControl}
              </button>
            </div>
          )}

          {isError && (
            <div
              data-testid="live-error-box"
              className="p-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] text-xs text-[var(--danger)] space-y-1.5 animate-fadeIn"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div data-testid="live-error-message" className="leading-relaxed font-medium">
                  {getErrorMessage(status.error?.code)}
                </div>
              </div>
              {status.error?.code === 'no_key' && onOpenSettings && (
                <button
                  type="button"
                  data-testid="live-settings-shortcut-btn"
                  onClick={onOpenSettings}
                  className="text-xs text-[var(--accent)] hover:underline flex items-center gap-1 font-medium cursor-pointer pt-1"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>{t.liveOpenSettings}</span>
                </button>
              )}
            </div>
          )}

          {jobs.length > 0 && (
            <div data-testid="live-jobs" className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-medium">
                {t.liveJobsTitle}
              </div>
              <ul className="space-y-1">
                {jobs.map((job) => (
                  <li
                    key={job.id}
                    data-testid={`live-job-${job.id}`}
                    data-status={job.status}
                    className="flex items-center gap-2 text-xs px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]/70"
                  >
                    <span className="text-[9px] uppercase font-mono px-1.5 py-0.5 rounded bg-[var(--elevated)] text-[var(--text-muted)] shrink-0">
                      {job.kind === 'paseo' ? t.liveJobKindPaseo : job.kind}
                    </span>
                    <span className="flex-1 min-w-0 truncate text-[var(--text)]">{job.label}</span>
                    <span className="text-[10px] text-[var(--text-muted)] shrink-0">{getJobStatusLabel(job.status)}</span>
                    {job.status === 'running' && (
                      <button
                        type="button"
                        data-testid={`live-job-cancel-${job.id}`}
                        onClick={() => void handleCancelJob(job.id)}
                        title={t.liveJobCancel}
                        className="p-1 rounded-md border border-[var(--danger-border)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white transition-all cursor-pointer shrink-0"
                      >
                        <X className="w-3 h-3" />
                        <span className="sr-only">{t.liveJobCancel}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {jobs
                .filter(
                  (j) =>
                    j.message &&
                    (j.status === 'failed' || (j.status === 'completed' && j.kind === 'hermes')),
                )
                .map((j) => {
                  const msg = j.message ?? '';
                  const bounded = msg.length > 280 ? `${msg.slice(0, 280)}…` : msg;
                  return (
                    <p
                      key={`msg-${j.id}`}
                      data-testid={`live-job-message-${j.id}`}
                      className={`text-[11px] break-words ${j.status === 'failed' ? 'text-[var(--danger)]' : 'text-[var(--text-muted)]'}`}
                    >
                      {j.label}: {bounded}
                    </p>
                  );
                })}
              {jobError && (
                <p data-testid="live-job-error" role="alert" className="text-[11px] text-[var(--danger)] font-medium">
                  {jobError}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Full-Height Conversational Chat Stream */}
      <div className="flex items-center justify-between px-4 pt-2.5 pb-1 shrink-0">
        <span className="text-[10px] uppercase tracking-wider font-medium text-[var(--text-muted)]">
          {t.liveHistoryTitle}
        </span>
        {transcripts.length > 0 && (
          <button
            type="button"
            data-testid="live-history-clear"
            onClick={handleClearHistory}
            className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--danger)] transition-colors cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>{t.liveHistoryClear}</span>
          </button>
        )}
      </div>

      <div
        ref={scrollRef}
        data-testid="live-transcript-list"
        className="flex-1 min-h-0 overflow-y-auto px-4 py-2 space-y-3 scrollbar-thin select-text"
      >
        {transcripts.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-center px-6 py-8">
            <div className="w-10 h-10 rounded-2xl bg-[var(--accent-soft)] border border-[var(--accent)]/20 flex items-center justify-center text-[var(--accent)]">
              <Sparkles className="w-5 h-5" />
            </div>
            <p className="text-xs text-[var(--text-muted)] max-w-sm leading-relaxed">{t.liveEmptyHint}</p>
          </div>
        ) : (
          transcripts.map((turn) => {
            const isUser = turn.role === 'user';
            return (
              <div
                key={turn.id}
                data-testid={`live-turn-${turn.id}`}
                className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 border transition-all ${
                    isUser
                      ? 'rounded-br-sm bg-[var(--accent-soft)] border-[var(--accent)]/30 text-[var(--text)]'
                      : 'rounded-bl-sm bg-[var(--surface)] border-[var(--border)] text-[var(--text)]'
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
                      {turn.at > 0 && <span className="font-mono opacity-75">{formatTurnTime(turn.at)}</span>}
                    </span>
                  </div>
                  <div
                    data-testid="live-turn-text"
                    className="text-[13px] text-[var(--text)] leading-relaxed whitespace-pre-wrap break-words"
                  >
                    {turn.text}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Chat Composer: seamless voice + text hybrid operator */}
      <div
        data-testid="live-chat-composer"
        className="px-4 py-2.5 border-t border-[var(--border)]/70 bg-[var(--surface)]/50 flex items-center gap-2 shrink-0"
      >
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
          className="flex-1 min-w-0 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
        />
        <button
          type="button"
          data-testid="live-chat-send-btn"
          onClick={() => void handleSendTextMessage()}
          disabled={!chatInput.trim() || isSendingText}
          aria-label={t.liveChatSend}
          title={t.liveChatSend}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-fg)] transition-opacity hover:opacity-90 disabled:opacity-40 cursor-pointer shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{t.liveChatSend}</span>
        </button>
      </div>
    </div>
  );
};
