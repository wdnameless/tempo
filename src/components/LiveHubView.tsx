import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Settings,
  MessageSquarePlus,
  MessageSquare,
  AudioWaveform,
  Globe,
  PanelLeft,
  Trash2,
  PictureInPicture2,
  Loader2,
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
  buildPreviousSessionContext,
  type LiveSessionRecord,
} from '../services/liveSessions';
import { I18nService } from '../services/i18n';
import { WindowService } from '../services/window';
import { LiveVoicePanel } from './LiveVoicePanel';
import { WebChatsPane } from './WebChatsPane';
import { embedHideAllWebAi } from '../services/webAi';

export interface LiveHubViewProps {
  onOpenSettings: (section?: 'voice' | 'ai') => void;
  onPractice?: () => void;
  children: React.ReactNode;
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

export const LiveHubView: React.FC<LiveHubViewProps> = ({ onOpenSettings, onPractice, children }) => {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? IDLE_STATUS);
  const isActive = status.state !== 'idle' && status.state !== 'error';
  const [activeTab, setActiveTab] = useState<'chat' | 'live' | 'web'>(() => (isActive ? 'live' : 'chat'));
  const showLive = activeTab === 'live';
  const showWeb = activeTab === 'web';
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    if (activeTab !== 'web') {
      void embedHideAllWebAi();
    }
    return () => {
      void embedHideAllWebAi();
    };
  }, [activeTab]);
  const starting = useRef<Promise<boolean> | null>(null);
  const changingControl = useRef(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [liveSettings, setLiveSettings] = useState(() => loadLiveSettings());
  const [sessions, setSessions] = useState<LiveSessionRecord[]>(() => loadLiveSessions());
  const [activeSessionId, setActiveSessionIdState] = useState<string>(() => {
    const savedId = getActiveLiveSessionId();
    const list = loadLiveSessions();
    if (savedId && list.some((s) => s.id === savedId)) return savedId;
    if (list.length > 0) return list[0].id;
    return createLiveSession().id;
  });
  // Minimalist Claude Desktop layout: keep sessions drawer collapsed until requested
  const [showSessionsRail, setShowSessionsRail] = useState<boolean>(false);
  const [hudOpen, setHudOpen] = useState<boolean>(false);

  useEffect(() => {
    return subscribeLiveSettings((next) => {
      setLiveSettings(next);
    });
  }, []);

  useEffect(() => {
    return subscribeLiveSessions((list) => {
      setSessions(list);
    });
  }, []);

  useEffect(() => {
    if (typeof LiveVoice.subscribe !== 'function') return undefined;
    return LiveVoice.subscribe((next) => {
      setStatus((prev) => ({ ...prev, ...next }));
      if (next?.state && next.state !== 'idle' && next.state !== 'error') setStartError(null);
    });
  }, []);

  useEffect(() => {
    if (typeof LiveVoice.subscribeHudVisibility !== 'function') return undefined;
    return LiveVoice.subscribeHudVisibility((visible) => {
      setHudOpen(visible);
    });
  }, []);

  const handleStart = (): Promise<boolean> => {
    if (starting.current) return starting.current;
    if (stopping) return Promise.resolve(false);
    setStartError(null);
    starting.current = LiveVoice.start(buildPreviousSessionContext(activeSessionId))
      .then((next) => {
        setStatus(next);
        return true;
      })
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        if (message !== 'cancelled_by_stop') setStartError(message);
        return false;
      })
      .finally(() => { starting.current = null; });
    return starting.current;
  };

  const handleStop = async (nextTab?: 'chat' | 'web') => {
    if (stopping) return;
    setStopping(true);
    try {
      setStartError(null);
      const started = await starting.current;
      if (started || isActive) setStatus(await LiveVoice.stop());
      if (nextTab) setActiveTab(nextTab);
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
    } finally {
      setStopping(false);
    }
  };

  const handleNewSession = () => {
    const created = createLiveSession();
    setActiveSessionIdState(created.id);
    setSessions(loadLiveSessions());
  };

  const handleSelectSession = (id: string) => {
    setActiveLiveSessionId(id);
    setActiveSessionIdState(id);
  };

  const handleDeleteSession = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    const remaining = deleteLiveSession(id);
    setSessions(remaining);
    if (activeSessionId === id) {
      const nextId = remaining[0]?.id ?? createLiveSession().id;
      setActiveSessionIdState(nextId);
      setSessions(loadLiveSessions());
    }
  };

  // Screen sharing can be paused independently. An armed session must still
  // show as armed so the next click actually revokes control.
  const pcControlEnabled = isActive
    ? status.osArmed
    : liveSettings.accessLevel === 'full';

  const handleTogglePcControl = useCallback(async () => {
    if (changingControl.current) return;
    changingControl.current = true;
    try {
      setStartError(null);
      const updated = await saveLiveSettings({ accessLevel: pcControlEnabled ? 'ask' : 'full' });
      setLiveSettings(updated);
      if (isActive) {
        setStatus((prev) => ({ ...prev, osArmed: updated.accessLevel === 'full' }));
      }
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
    } finally {
      changingControl.current = false;
    }
  }, [isActive, pcControlEnabled]);

  return (
    <div
      data-testid="live-hub-view"
      className="flex h-full min-h-0 flex-col bg-[var(--bg)] overflow-hidden"
    >
      <header
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, a, input, select, textarea, [role="tab"], [role="button"], [data-no-drag]')) {
            return;
          }
          if (e.detail === 2) {
            void WindowService.toggleMaximize();
            return;
          }
          void WindowService.startDragging();
        }}
        className="relative z-20 h-10 px-4 border-b border-[var(--border-subtle)] flex items-center gap-3 shrink-0 bg-[var(--bg)]"
      >
        <div role="tablist" aria-label="AI" aria-busy={stopping} className="flex shrink-0 gap-0.5 p-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]/70">
          {(['chat', 'live', 'web'] as const).map((mode) => {
            const Icon = mode === 'live' ? AudioWaveform : mode === 'web' ? Globe : MessageSquare;
            const selected = activeTab === mode;
            const busyTab = stopping && mode !== 'live';
            const label =
              mode === 'live' ? t.assistantTabLive : mode === 'web' ? 'Web' : t.assistantTabChat;
            return (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`ai-${mode}`}
                data-testid={`assistant-tab-${mode}`}
                disabled={stopping}
                title={
                  mode !== 'live' && showLive && isActive
                    ? isRu
                      ? 'Перейти и остановить Live'
                      : 'Switch tab and stop Live'
                    : undefined
                }
                onClick={() => {
                  if (mode === activeTab) return;
                  if (mode === 'live') setActiveTab('live');
                  else if (isActive || starting.current) void handleStop(mode);
                  else setActiveTab(mode);
                }}
                className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]/60 ${
                  selected
                    ? 'bg-[var(--text)] text-[var(--bg)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/50'
                }`}
              >
                {busyTab ? <Loader2 size={13} className="animate-spin" /> : <Icon size={13} />}
                {label}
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
              onClick={handleNewSession}
              title={t.liveSessionNew}
              aria-label={t.liveSessionNew}
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60 transition-colors cursor-pointer"
            >
              <MessageSquarePlus size={16} />
            </button>
          )}
        </div>}

        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          {showLive && (
            <button
              type="button"
              data-testid="live-hud-toggle-btn"
              aria-pressed={hudOpen}
              onClick={() => {
                if (typeof LiveVoice.toggleHud === 'function') {
                  void LiveVoice.toggleHud()
                    .then((open) => setHudOpen(Boolean(open)))
                    .catch(() => {});
                }
              }}
              aria-label={hudOpen ? t.liveHudToggleActive : t.liveHudToggle}
              title={hudOpen ? t.liveHudToggleActive : t.liveHudToggle}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                hudOpen
                  ? 'border-[var(--accent)]/60 bg-[var(--accent)]/12 text-[var(--text)]'
                  : 'border-[var(--border)]/70 bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--accent)]/60'
              }`}
            >
              <PictureInPicture2 size={13} className="text-[var(--accent)]" />
              <span className="hidden sm:inline">{hudOpen ? t.liveHudToggleActive : t.liveHudToggle}</span>
            </button>
          )}
          {showLive && onPractice && (
            <button
              type="button"
              disabled={isActive || stopping}
              title={isActive ? (isRu ? 'Сначала остановите текущий Live' : 'Stop the current Live session first') : undefined}
              onClick={onPractice}
              className="h-8 rounded-control border border-[var(--border)] px-3 text-meta hover:bg-[var(--surface-hover)] disabled:opacity-50"
            >
              {isRu ? 'Пробное интервью' : 'Mock interview'}
            </button>
          )}
          <button
            type="button"
            data-testid="live-header-settings-btn"
            onClick={() => onOpenSettings(showLive ? 'voice' : 'ai')}
            aria-label={showLive ? t.liveHubSettings : t.liveOpenSettings}
            title={showLive ? t.liveHubSettings : t.liveOpenSettings}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60 transition-colors cursor-pointer"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <div role="tabpanel" id="ai-chat" aria-label={t.assistantTabChat} hidden={activeTab !== 'chat'} className="min-h-0 flex-1">
        {children}
      </div>
      {showWeb && (
      <div role="tabpanel" id="ai-web" aria-label="Web" className="min-h-0 flex-1 flex overflow-hidden">
        <WebChatsPane active={showWeb} ru={isRu} />
      </div>
      )}
      {showLive && (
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
                        <div className="text-xs font-medium truncate">{s.title}</div>
                        <div className="text-[10px] text-[var(--text-muted)]/80 mt-0.5 flex items-center gap-1.5">
                          <span>{formatSessionDate(s.updatedAt)}</span>
                          {s.turns.length > 0 && <span>· {s.turns.length}</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`live-session-delete-${s.id}`}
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
            onEnsureLiveStarted={handleStart}
            onToggleLive={() => void (isActive ? handleStop() : handleStart())}
            pcControlEnabled={pcControlEnabled}
            onTogglePcControl={() => void handleTogglePcControl()}
            onOpenSettings={() => onOpenSettings('voice')}
            startError={startError}
            onRetryStart={() => void handleStart()}
          />
        </div>
      </div>
      )}

    </div>
  );
};
