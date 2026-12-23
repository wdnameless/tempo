import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPref, setPref } from '../services/settings';
import { conversationHistory } from '../services/agentConversation';
import { serveHudSession, type HudRequest } from '../services/hudSession';
import type { ChatMessage } from '../types';
import type { LiveTurn } from '../services/liveVoice';
import {
  Settings,
  MessageSquarePlus,
  MessageSquare,
  AudioWaveform,
  PanelLeft,
  Trash2,
  Brain,
  Sparkles,
} from 'lucide-react';
import { LiveVoice, type LiveStatus } from '../services/liveVoice';
import { loadLiveSettings, saveLiveSettings, subscribeLiveSettings } from '../services/liveSettings';
import {
  loadLiveSessions,
  createLiveSession,
  deleteLiveSession,
  getActiveLiveSessionId,
  setActiveLiveSessionId,
  subscribeLiveSessions,
  appendTurnToLiveSession,
  buildPreviousSessionContext,
  type LiveSessionRecord,
} from '../services/liveSessions';
import { I18nService } from '../services/i18n';
import { LiveVoicePanel } from './LiveVoicePanel';

export interface LiveHubViewProps {
  onOpenSettings: () => void;
  messages?: ChatMessage[];
  visible?: boolean;
  onClearChat?: (id: string) => void;
  children: React.ReactNode | ((props: {
    messages: ChatMessage[];
    conversation: LiveSessionRecord;
    onSelectConversation: (id: string) => void;
    onResetChat: (id?: string) => void;
    sessionLocked: boolean;
    includeHistory: boolean;
  }) => React.ReactNode);
}

const IDLE_STATUS: LiveStatus = {
  state: 'idle',
  model: 'gemini-3.1-flash-live-preview',
  vision: 'off',
  osArmed: false,
  awaitingArm: false,
  sinceMs: null,
  error: null,
};

function formatSessionDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

const noMessages: ChatMessage[] = [];

export const LiveHubView: React.FC<LiveHubViewProps> = ({
  onOpenSettings, children, messages = noMessages, visible = true, onClearChat,
}) => {
  const t = I18nService.t();
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? IDLE_STATUS);
  const isActive = status.state !== 'idle' && status.state !== 'error';
  const [showLive, setShowLive] = useState(isActive);
  const [stopping, setStopping] = useState(false);
  const starting = useRef<Promise<boolean> | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [liveSettings, setLiveSettings] = useState(() => loadLiveSettings());
  const [voiceSessions, setVoiceSessions] = useState(loadLiveSessions);
  const [activeSessionId, setActiveSessionIdState] = useState(() =>
    getPref<string>('tempo_current_chat_session', '') || getActiveLiveSessionId() || 'default',
  );
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const locked = isActive || busy || stopping || sending;
  const { sessions, active, messages: history } = useMemo(
    () => conversationHistory(messages, voiceSessions, activeSessionId),
    [messages, voiceSessions, activeSessionId],
  );
  const selected = useRef(activeSessionId);
  React.useLayoutEffect(() => {
    selected.current = activeSessionId;
  }, [activeSessionId]);
  // Minimalist Claude Desktop layout: keep sessions drawer collapsed until requested
  const [showSessionsRail, setShowSessionsRail] = useState<boolean>(false);

  useEffect(() => {
    return subscribeLiveSettings((next) => {
      setLiveSettings(next);
    });
  }, []);

  useEffect(() => {
    const unsubSessions = subscribeLiveSessions(setVoiceSessions);
    const unsubTranscript = LiveVoice.subscribeTranscript((turn) => {
      if (turn.final && turn.text.trim()) appendTurnToLiveSession(selected.current, turn);
    });
    return () => {
      unsubSessions();
      unsubTranscript();
    };
  }, []);

  useEffect(() => {
    if (typeof LiveVoice.subscribe !== 'function') return undefined;
    return LiveVoice.subscribe((next) => {
      setStatus((prev) => ({ ...prev, ...next }));
      if (next?.state && next.state !== 'idle' && next.state !== 'error') setStartError(null);
    });
  }, []);

  const handleStart = (): Promise<boolean> => {
    if (starting.current) return starting.current;
    if (stopping) return Promise.resolve(false);
    setStartError(null);
    setBusy(true);
    starting.current = LiveVoice.start(buildPreviousSessionContext(activeSessionId, Date.now(), active) ?? '')
      .then((next) => {
        setStatus(next);
        return true;
      })
      .catch((e: unknown) => {
        setStartError(e instanceof Error ? e.message : String(e));
        return false;
      })
      .finally(() => {
        starting.current = null;
        setBusy(false);
      });
    return starting.current;
  };

  const handleStop = async (returnToChat = false) => {
    if (stopping) return false;
    setStopping(true);
    try {
      setStartError(null);
      const started = await starting.current;
      if (started || isActive) setStatus(await LiveVoice.stop());
      if (returnToChat) setShowLive(false);
      return true;
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setStopping(false);
    }
  };

  const handleSelectSession = (id: string) => {
    if (locked) return;
    setActiveLiveSessionId(id);
    setActiveSessionIdState(id);
    void setPref('tempo_current_chat_session', id);
  };

  const handleNewSession = () => {
    if (!locked && !starting.current) handleSelectSession(createLiveSession().id);
  };

  const clearConversation = (id = activeSessionId) => {
    if (locked) return;
    setVoiceSessions(deleteLiveSession(id));
    onClearChat?.(id);
    setActiveLiveSessionId(activeSessionId);
  };

  const handleDeleteSession = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (locked) return;
    clearConversation(id);
    if (activeSessionId === id) handleSelectSession(sessions.find((s) => s.id !== id)?.id ?? 'default');
  };

  const sendLiveText = async (text: string): Promise<LiveTurn> => {
    const id = selected.current;
    const turn: LiveTurn = { id: crypto.randomUUID(), role: 'user', text, final: true, at: Date.now() };
    setSending(true);
    try {
      await LiveVoice.sendText(text);
      appendTurnToLiveSession(id, turn);
      return turn;
    } finally {
      setSending(false);
    }
  };

  const hudHandler = useRef<(request: HudRequest) => Promise<void>>(async () => { throw new Error('Session unavailable'); });
  useEffect(() => {
    hudHandler.current = async (request) => {
      if (request.action === 'start') {
        if (!isActive && !await handleStart()) throw new Error('Live: не удалось начать сессию');
        setShowLive(true);
      } else if (request.action === 'stop') {
        if (!await handleStop()) throw new Error('Live: не удалось остановить сессию');
      } else if (request.action === 'send') {
        if (sending || stopping) throw new Error('Live: сессия занята');
        await sendLiveText(request.text);
      }
    };
  });

  useEffect(() => {
    if (typeof BroadcastChannel !== 'undefined') return serveHudSession((request) => hudHandler.current(request));
  }, []);

  const state = status.state ?? 'idle';
  // Screen sharing can be paused independently. An armed session must still
  // show as armed so the next click actually revokes control.
  const pcControlEnabled = isActive ? status.osArmed : liveSettings.accessLevel === 'full';
  const hasMemoryContext =
    liveSettings.injectPreviousContext && active.turns.length > 0;

  const handleTogglePcControl = useCallback(async () => {
    const enable = !pcControlEnabled;
    try {
      setStartError(null);
      if (isActive && !enable) {
        const next = await LiveVoice.armOs(false);
        setStatus((prev) => ({ ...prev, ...next }));
      }
      const updated = await saveLiveSettings({ accessLevel: enable ? 'full' : 'ask' });
      setLiveSettings(updated);
      if (isActive) {
        if (enable) {
          const next = await LiveVoice.armOs(true);
          setStatus((prev) => ({ ...prev, ...next }));
        }
        const visionStatus = await LiveVoice.setVision(enable ? 'continuous' : 'off');
        setStatus((prev) => ({ ...prev, ...visionStatus }));
      }
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
    }
  }, [isActive, pcControlEnabled]);


  const stateLabel =
    state === 'connecting'
      ? t.liveStateConnecting
      : state === 'listening'
        ? t.liveStateListening
        : state === 'thinking'
          ? t.liveStateThinking
          : state === 'speaking'
            ? t.liveStateSpeaking
            : state === 'reconnecting'
              ? t.liveStateReconnecting
              : state === 'paused'
                ? t.liveStatePaused
                : state === 'error'
                  ? t.liveStateError
                  : t.liveStateIdle;

  return (
    <div
      data-testid="live-hub-view"
      hidden={!visible}
      className="flex h-full min-h-0 flex-col bg-[var(--bg)] overflow-hidden"
    >
      <header className="h-12 px-4 border-b border-[var(--border)]/60 flex items-center gap-3 shrink-0 bg-[var(--bg)]">
        <div role="tablist" aria-label="AI" className="flex shrink-0 gap-0.5 p-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]">
          {[false, true].map((live) => {
            const Icon = live ? AudioWaveform : MessageSquare;
            const mode = live ? 'live' : 'chat';
            return (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={showLive === live}
                aria-controls={`ai-${mode}`}
                data-testid={`assistant-tab-${mode}`}
                disabled={stopping}
                onClick={() => {
                  if (live === showLive) return;
                  if (live) setShowLive(true);
                  else if (isActive || starting.current) void handleStop(true);
                  else setShowLive(false);
                }}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  showLive === live ? 'bg-[var(--elevated)] text-[var(--text)] shadow-sm' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <Icon size={14} />
                {live ? t.assistantTabLive : t.assistantTabChat}
              </button>
            );
          })}
        </div>
        {showLive && <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            data-testid="live-sessions-toggle-btn"
            onClick={() => setShowSessionsRail((v) => !v)}
            title={t.liveSessionsTitle}
            aria-label={t.liveSessionsTitle}
            aria-pressed={showSessionsRail}
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              showSessionsRail
                ? 'bg-[var(--elevated)] text-[var(--text)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60'
            }`}
          >
            <PanelLeft size={16} />
          </button>

          {!showSessionsRail && (
            <button
              type="button"
              data-testid="live-header-new-session-btn"
              disabled={locked}
              onClick={handleNewSession}
              title={t.liveSessionNew}
              aria-label={t.liveSessionNew}
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60 transition-colors cursor-pointer"
            >
              <MessageSquarePlus size={16} />
            </button>
          )}

          <span className="h-4 w-px bg-[var(--border)]/70 mx-0.5" aria-hidden="true" />

          <span
            data-testid="live-hub-status-pill"
            className="inline-flex items-center gap-2 px-2 py-1 text-xs font-medium text-[var(--text-muted)]"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                state === 'error'
                  ? 'bg-[var(--danger)]'
                  : isActive
                    ? 'animate-pulse bg-emerald-500'
                    : 'bg-[var(--text-muted)]/50'
              }`}
            />
            <span className="text-[var(--text)]">{stateLabel}</span>
          </span>

          {hasMemoryContext && (
            <span
              data-testid="live-memory-badge"
              title={t.liveSessionMemoryActive}
              className="hidden md:inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--text-muted)] bg-[var(--surface)] border border-[var(--border)]/60"
            >
              <Brain size={11} className="text-[var(--accent)]" />
              <span>{t.liveSessionMemoryActive}</span>
            </span>
          )}
        </div>}

        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          {showLive && (
            <button
              type="button"
              data-testid="live-hud-toggle-btn"
              onClick={() => {
                if (typeof LiveVoice.toggleHud === 'function') {
                  void LiveVoice.toggleHud().catch(() => {});
                }
              }}
              aria-label={t.liveHudToggle}
              title={t.liveHudToggle}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-[var(--border)]/70 bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--accent)]/60 transition-colors cursor-pointer"
            >
              <Sparkles size={13} className="text-[var(--accent)]" />
              <span className="hidden sm:inline">{t.liveHudToggle}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={showLive ? t.liveHubSettings : t.liveOpenSettings}
            title={showLive ? t.liveHubSettings : t.liveOpenSettings}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60 transition-colors cursor-pointer"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <div role="tabpanel" id="ai-chat" aria-label={t.assistantTabChat} hidden={showLive} className="min-h-0 flex-1">
        {typeof children === 'function' ? children({
          messages: history,
          conversation: active,
          onSelectConversation: handleSelectSession,
          onResetChat: clearConversation,
          sessionLocked: locked,
          includeHistory: liveSettings.injectPreviousContext,
        }) : children}
      </div>
      {visible && showLive && (
      <div role="tabpanel" id="ai-live" aria-label={t.assistantTabLive} className="min-h-0 flex-1 flex overflow-hidden">
        {showSessionsRail && (
          <aside
            data-testid="live-sessions-sidebar"
            className="w-60 shrink-0 border-r border-[var(--border)]/60 bg-[var(--surface)]/50 flex flex-col overflow-hidden"
          >
            <div className="px-3 py-2.5 border-b border-[var(--border)]/60 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)] truncate">
                {t.liveSessionsTitle}
              </span>
              <button
                type="button"
                data-testid="live-session-new-btn"
                disabled={locked}
                onClick={handleNewSession}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--elevated)] transition-colors cursor-pointer shrink-0"
              >
                <MessageSquarePlus size={12} />
                <span>{t.liveSessionNew}</span>
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5 scrollbar-thin">
              {sessions.length === 0 ? (
                <div className="px-2.5 py-8 text-[11px] text-[var(--text-muted)] text-center">
                  {t.liveSessionEmpty}
                </div>
              ) : (
                sessions.map((s) => {
                  const selected = s.id === activeSessionId;
                  return (
                    <div
                      key={s.id}
                      role="button"
                      tabIndex={0}
                      data-testid={`live-session-item-${s.id}`}
                      aria-disabled={locked}
                      onClick={() => handleSelectSession(s.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectSession(s.id);
                        }
                      }}
                      className={`group flex items-start justify-between gap-1.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                        selected
                          ? 'bg-[var(--elevated)] text-[var(--text)]'
                          : 'text-[var(--text-muted)] hover:bg-[var(--elevated)]/50 hover:text-[var(--text)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate">{s.title || t.chatUntitled}</div>
                        <div className="text-[10px] text-[var(--text-muted)]/80 mt-0.5 flex items-center gap-1.5">
                          {s.updatedAt > 0 && <span>{formatSessionDate(s.updatedAt)}</span>}
                          {s.turns.length > 0 && <span>· {s.turns.length}</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`live-session-delete-${s.id}`}
                        disabled={locked}
                        aria-label={t.liveSessionDelete}
                        title={t.liveSessionDelete}
                        onClick={(e) => handleDeleteSession(e, s.id)}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-[var(--text-muted)] hover:text-[var(--danger)] transition-opacity cursor-pointer shrink-0"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* Living Chat Canvas */}
        <div className="min-h-0 flex-1 min-w-0 flex flex-col">
          <LiveVoicePanel
            activeScreen="live"
            sessionId={activeSessionId}
            key={activeSessionId}
            conversation={active}
            onSendLiveText={sendLiveText}
            onClearConversation={clearConversation}
            sessionLocked={locked}
            onEnsureLiveStarted={handleStart}
            onToggleLive={() => void (isActive ? handleStop() : handleStart())}
            pcControlEnabled={pcControlEnabled}
            onTogglePcControl={() => void handleTogglePcControl()}
            onOpenSettings={onOpenSettings}
            startError={startError}
            onRetryStart={() => void handleStart()}
          />
        </div>
      </div>
      )}

    </div>
  );
};
