import React, { useEffect, useState, useRef } from 'react';
import { Square, Eye, Monitor, Settings, ShieldCheck, ShieldAlert, AlertCircle, Mic, MicOff, MousePointerClick } from 'lucide-react';
import { LiveVoice, type LiveStatus, type LiveTurn, type LiveErrorCode } from '../services/liveVoice';
import { setCurrentScreen } from '../services/liveTools';
import { loadLiveSettings, saveLiveSettings, subscribeLiveSettings, LIVE_MODELS, LIVE_VOICES } from '../services/liveSettings';
import { loadLiveHistory, appendLiveHistory, clearLiveHistory } from '../services/liveHistory';
import { LiveAudioVisualizer } from './LiveAudioVisualizer';
import { AgentPresence } from './AgentPresence';
import { I18nService } from '../services/i18n';

export interface LiveVoicePanelProps {
  activeScreen?: string | null;
  onOpenSettings?: () => void;
  onClose?: () => void;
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

export const LiveVoicePanel: React.FC<LiveVoicePanelProps> = ({
  activeScreen,
  onOpenSettings,
  onClose,
}) => {
  const t = I18nService.t();
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? DEFAULT_STATUS);
  // Past sessions seed the list; the live subscription appends below. Interim
  // turns stay ephemeral — only final turns reach the store.
  const [transcripts, setTranscripts] = useState<LiveTurn[]>(() =>
    loadLiveHistory().map((e) => ({ id: e.id, role: e.role, text: e.text, final: true, at: e.at })),
  );
  const sessionRef = useRef<number>(Date.now());
  const [micLevel, setMicLevel] = useState(0);
  const [agentLevel, setAgentLevel] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [cursorFlash, setCursorFlash] = useState<{ x: number; y: number; action: string } | null>(null);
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
  // The backend defaults to unity gain on a cold start while the panel shows
  // the persisted value — pushing it once per live entry closes the desync the
  // oracle caught (gap 1), without spamming IPC on every render.
  const pushedVolumeRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cursorTimerRef = useRef<number | null>(null);
  useEffect(() => {
    setCurrentScreen(activeScreen ?? 'dashboard');

    const unsubStatus = LiveVoice.subscribe((nextStatus) => {
      setStatus(nextStatus);
    });

    const unsubTranscript = LiveVoice.subscribeTranscript((turn) => {
      if (turn.final) appendLiveHistory(turn, sessionRef.current);
      setTranscripts((prev) => {
        const idIdx = prev.findIndex((item) => item.id === turn.id);
        if (idIdx >= 0) {
          const next = [...prev];
          next[idIdx] = turn;
          return next;
        }

        // Model chunks share a `<turn-uuid>:<seq>` id; the backend already sends
        // cumulative text, so the in-progress turn is replaced by prefix — but a
        // new turn prefix appends instead of overwriting the previous answer.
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

    // Slice D: flash the last GUI fallback target so the user sees what the
    // model clicked. Auto-clears after 1.5 s; no overlay redesign.
    const unsubCursor = LiveVoice.subscribeCursor((pos) => {
      setCursorFlash(pos);
      if (cursorTimerRef.current !== null) {
        window.clearTimeout(cursorTimerRef.current);
      }
      cursorTimerRef.current = window.setTimeout(() => setCursorFlash(null), 1500);
    });

    return () => {
      unsubStatus();
      unsubTranscript();
      unsubCursor();
      if (cursorTimerRef.current !== null) {
        window.clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
      setCurrentScreen(null);
    };
  }, [activeScreen]);

  // Settings screen and panel share one source: a change in either place is
  // reflected here without a remount.
  useEffect(() => {
    try {
      return subscribeLiveSettings((s) => setLiveCfg({ model: s.model, voice: s.voice }));
    } catch {
      return undefined;
    }
  }, []);

  // Sample the microphone and the agent output while the session owns them. 8 fps
  // is enough for bars at 100 ms transitions and costs two cheap IPC reads per
  // tick; polling stops the moment the session leaves a live state, so the
  // panel is quiet at rest.
  useEffect(() => {
    const live = status.state === 'listening' || status.state === 'speaking';
    if (!live) {
      setMicLevel(0);
      setAgentLevel(0);
      pushedVolumeRef.current = null;
      return;
    }
    if (pushedVolumeRef.current !== agentVolume) {
      pushedVolumeRef.current = agentVolume;
      void LiveVoice.setVolume(agentVolume);
    }
    let cancelled = false;
    const id = window.setInterval(() => {
      void LiveVoice.micLevel().then((level) => {
        if (!cancelled) setMicLevel(level);
      });
      void LiveVoice.agentLevel().then((level) => {
        if (!cancelled) setAgentLevel(level);
      });
    }, 125);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [status.state, agentVolume]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [transcripts]);

  const handleStop = async () => {
    await LiveVoice.stop();
    if (onClose) {
      onClose();
    }
  };

  const handleCycleVision = async () => {
    const nextMode =
      status.vision === 'off' ? 'once' : status.vision === 'once' ? 'continuous' : 'off';
    await LiveVoice.setVision(nextMode);
  };

  const handleTogglePcControl = async () => {
    if (status.osArmed) {
      await LiveVoice.armOs(false);
    }
  };

  const handleArmOs = async () => {
    await LiveVoice.armOs(true);
  };

  const handleToggleMute = async () => {
    const next = await LiveVoice.setMicMuted(!micMuted);
    setMicMuted(next);
  };
  // Model/voice apply at connect: the backend snapshots settings in `start`,
  // so switching mid-call restarts the session to pick up the new config.
  const switchConfig = async (patch: { model?: string; voice?: string }) => {
    const live = status.state !== 'idle' && status.state !== 'error';
    const next = await saveLiveSettings(patch);
    setLiveCfg({ model: next.model, voice: next.voice });
    if (!live) return;
    await LiveVoice.stop();
    await LiveVoice.start();
  };

  const handleClearHistory = () => {
    clearLiveHistory();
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
      className="rounded-2xl border border-[var(--border)] bg-[var(--surface-glass)] backdrop-blur-xl p-3.5 space-y-3 shadow-xl flex flex-col"
    >
      {/* State line & actions toolbar: dot + single config line ({model-short} · {voice}) */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)]/60 pb-2.5">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span
            data-testid="live-state-dot"
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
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
          <div className="flex items-center min-w-0 flex-1">
            <span
              data-testid="live-config-line"
              className="text-xs font-mono text-[var(--text)] truncate"
            >
              <span data-testid="live-model-label">{(status.model ?? '').replace('models/', '')}</span>
              {' · '}
              <span data-testid="live-voice-label">{liveCfg.voice}</span>
            </span>
          </div>
        </div>

        {/* Toolbar buttons */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Vision mode button */}
          <button
            type="button"
            data-testid="live-vision-btn"
            onClick={handleCycleVision}
            title={`${t.liveVisionMode}: ${getVisionLabel()}`}
            className={`p-1.5 rounded-lg border text-xs transition-all cursor-pointer flex items-center gap-1 ${
              status.vision !== 'off'
                ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium hidden sm:inline">{getVisionLabel()}</span>
          </button>

          {/* Computer-control toggle */}
          <button
            type="button"
            data-testid="live-arm-toggle-btn"
            onClick={handleTogglePcControl}
            disabled={!status.osArmed}
            title={status.osArmed ? t.livePcControlEnabled : t.livePcControlDisabled}
            className={`p-1.5 rounded-lg border text-xs transition-all cursor-pointer flex items-center gap-1 ${
              status.osArmed
                ? 'border-emerald-500 text-emerald-500 bg-emerald-500/10 cursor-pointer'
                : 'border-[var(--border)] text-[var(--text-muted)] opacity-60 cursor-default'
            }`}
          >
            {status.osArmed ? (
              <ShieldCheck className="w-3.5 h-3.5" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5" />
            )}
            <span className="text-[10px] font-medium hidden sm:inline">
              {status.osArmed ? t.livePcControlOn : t.livePcControlOff}
            </span>
          </button>

          {/* Mic mute toggle (Slice D) */}
          <button
            type="button"
            data-testid="live-mute-btn"
            onClick={handleToggleMute}
            title={micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
            className={`p-1.5 rounded-lg border text-xs transition-all cursor-pointer flex items-center gap-1 ${
              micMuted
                ? 'border-[var(--danger-border)] text-[var(--danger)] bg-[var(--danger-soft)]'
                : 'border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
            }`}
          >
            {micMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
            <span className="text-[10px] font-medium hidden sm:inline">
              {micMuted ? t.liveMicMutedLabel : t.liveMicLiveLabel}
            </span>
          </button>

          {/* GUI fallback cursor flash (Slice D): shows last click/move target */}
          {cursorFlash && (
            <span
              data-testid="live-cursor-flash"
              className="p-1.5 rounded-lg border border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)] text-xs flex items-center gap-1 animate-pulse"
              title={`${cursorFlash.action} @ ${cursorFlash.x}, ${cursorFlash.y}`}
            >
              <MousePointerClick className="w-3.5 h-3.5" />
              <span className="text-[10px] font-mono hidden sm:inline">
                {cursorFlash.x},{cursorFlash.y}
              </span>
            </span>
          )}

          {/* Stop button */}
          <button
            type="button"
            data-testid="live-stop-btn"
            onClick={handleStop}
            title={t.liveStop}
            className="p-1.5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white transition-all cursor-pointer"
          >
            <Square className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* In-panel switcher: same source as Settings; switching mid-call restarts
          the session so the backend snapshot picks up the new config. */}
      <div className="flex items-center gap-2">
        <select
          data-testid="live-model-select"
          aria-label={t.settingsVoiceModel}
          value={liveCfg.model}
          onChange={(e) => void switchConfig({ model: e.target.value })}
          className="flex-1 min-w-0 text-[11px] font-mono bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] rounded-lg px-2 py-1.5 cursor-pointer truncate"
        >
          {LIVE_MODELS.map((m) => (
            <option key={m} value={m}>
              {m.replace('models/', '')}
            </option>
          ))}
        </select>
        <select
          data-testid="live-voice-select"
          aria-label={t.settingsVoiceVoice}
          value={liveCfg.voice}
          onChange={(e) => void switchConfig({ voice: e.target.value })}
          className="w-28 shrink-0 text-[11px] bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] rounded-lg px-2 py-1.5 cursor-pointer truncate"
        >
          {LIVE_VOICES.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {status.awaitingArm && !status.osArmed && (
        <div
          data-testid="live-awaiting-arm-prompt"
          className="p-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] space-y-2 text-xs animate-fadeIn"
        >
          <div className="flex items-start gap-2">
            <Monitor className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
            <div className="text-[var(--text)] font-medium leading-relaxed">
              {t.liveAwaitingArmPrompt}
            </div>
          </div>
          <button
            type="button"
            data-testid="live-arm-btn"
            onClick={handleArmOs}
            className="w-full py-1.5 px-3 rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-all cursor-pointer shadow-sm"
          >
            {t.liveAllowPcControl}
          </button>
        </div>
      )}

      {/* Error display */}
      {isError && (
        <div
          data-testid="live-error-box"
          className="p-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-soft)] text-xs text-[var(--danger)] space-y-2 animate-fadeIn"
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

      {/* Agent presence orb with volume slider and hearing row (state label + mic visualizer). */}
      <div
        data-testid="live-orb-block"
        className="flex items-center justify-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 py-2.5 px-3"
      >
        <AgentPresence level={agentLevel} state={status.state} size={56} />
        <div className="flex flex-col gap-2 min-w-0 flex-1">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="live-agent-volume"
              className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] flex items-center justify-between"
            >
              <span>{t.liveAgentVolume}</span>
              <span data-testid="live-agent-volume-value">{Math.round(agentVolume * 100)}%</span>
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
              className="w-full accent-[var(--accent)] cursor-pointer"
            />
          </div>

          {/* Hearing row: state label + mic level visualizer */}
          <div
            data-testid="live-hearing-row"
            className="flex items-center justify-between gap-2 pt-0.5 border-t border-[var(--border)]/40"
          >
            <span
              data-testid="live-state-label"
              className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-medium truncate"
            >
              {getStateLabel()}
            </span>
            <LiveAudioVisualizer level={micLevel} state={status.state} barCount={7} height={16} />
          </div>
        </div>
      </div>

      {/* Spoken history: past sessions seed the list, final turns append live. */}
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
          {t.liveHistoryTitle}
        </span>
        {transcripts.length > 0 && (
          <button
            type="button"
            data-testid="live-history-clear"
            onClick={handleClearHistory}
            className="text-[10px] text-[var(--text-muted)] hover:text-[var(--danger)] transition-colors cursor-pointer"
          >
            {t.liveHistoryClear}
          </button>
        )}
      </div>
      <div
        ref={scrollRef}
        data-testid="live-transcript-list"
        className="flex-1 overflow-y-auto space-y-2 pr-1 max-h-52 min-h-24 scrollbar-thin select-text"
      >
        {transcripts.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-[var(--text-muted)] italic py-6 text-center">
            {t.liveEmptyHint}
          </div>
        ) : (
          transcripts.map((turn) => {
            const isUser = turn.role === 'user';
            return (
              <div
                key={turn.id}
                data-testid={`live-turn-${turn.id}`}
                className={`text-xs p-2.5 rounded-xl border transition-all ${
                  isUser
                    ? 'bg-[var(--surface)] border-[var(--border)] ml-3'
                    : 'bg-[var(--elevated)]/40 border-[var(--border)] mr-3'
                } ${!turn.final ? 'opacity-60 italic' : ''}`}
              >
                <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] font-medium mb-1">
                  <span data-testid="live-turn-role">{isUser ? 'Вы' : 'Gemini'}</span>
                  {!turn.final && (
                    <span className="text-[9px] uppercase font-mono tracking-wider text-[var(--accent)]">
                      interim
                    </span>
                  )}
                </div>
                <div
                  data-testid="live-turn-text"
                  className="text-[var(--text)] leading-relaxed break-words"
                >
                  {turn.text}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
