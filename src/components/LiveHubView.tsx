import React, { useCallback, useEffect, useState } from 'react';
import {
  Play,
  Square,
  Settings,
  ShieldCheck,
  ShieldAlert,
  MessageSquarePlus,
  PanelLeft,
  Trash2,
  Brain,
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
import { LiveVoicePanel } from './LiveVoicePanel';

export interface LiveHubViewProps {
  onOpenSettings: () => void;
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

export const LiveHubView: React.FC<LiveHubViewProps> = ({ onOpenSettings }) => {
  const t = I18nService.t();
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? IDLE_STATUS);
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

  const handleStart = useCallback(async (): Promise<boolean> => {
    try {
      setStartError(null);
      const ctx = buildPreviousSessionContext(activeSessionId);
      const next = await LiveVoice.start(ctx);
      if (next) setStatus((prev) => ({ ...prev, ...next }));
      return true;
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, [activeSessionId]);

  const handleStop = useCallback(async () => {
    try {
      setStartError(null);
      const next = await LiveVoice.stop();
      if (next) setStatus((prev) => ({ ...prev, ...next }));
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
    }
  }, []);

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

  const state = status.state ?? 'idle';
  const isActive = state !== 'idle' && state !== 'error';
  const fullAccess = liveSettings.accessLevel === 'full';
  const pcControlEnabled = isActive
    ? Boolean(status.osArmed) && status.vision === 'continuous'
    : fullAccess;
  const hasMemoryContext =
    liveSettings.injectPreviousContext && sessions.some((s) => s.turns.length > 0);

  const handleTogglePcControl = useCallback(async () => {
    const enable = !pcControlEnabled;
    try {
      setStartError(null);
      const updated = await saveLiveSettings({ accessLevel: enable ? 'full' : 'ask' });
      setLiveSettings(updated);
      if (isActive) {
        const armedStatus = await LiveVoice.armOs(enable);
        if (armedStatus) setStatus((prev) => ({ ...prev, ...armedStatus }));
        const visionStatus = await LiveVoice.setVision(enable ? 'continuous' : 'off');
        if (visionStatus) setStatus((prev) => ({ ...prev, ...visionStatus }));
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
              : state === 'error'
                ? t.liveStateError
                : t.liveStateIdle;

  return (
    <div
      data-testid="live-hub-view"
      className="flex h-full min-h-0 flex-col bg-[var(--bg)] overflow-hidden"
    >
      {/* Minimalist Top Bar (Claude Desktop style) */}
      <header className="h-12 px-4 border-b border-[var(--border)]/60 flex items-center justify-between gap-3 shrink-0 bg-[var(--bg)]">
        <div className="flex items-center gap-2 min-w-0">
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
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="live-hub-pc-control-btn"
            aria-pressed={pcControlEnabled}
            onClick={() => void handleTogglePcControl()}
            title={`${t.livePcControl}: ${pcControlEnabled ? t.livePcControlEnabled : t.livePcControlDisabled}`}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer border ${
              pcControlEnabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/15'
                : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60'
            }`}
          >
            {pcControlEnabled ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}
            <span className="hidden sm:inline">{t.livePcControl}</span>
          </button>

          <button
            type="button"
            data-testid="live-hub-toggle-btn"
            onClick={() => void (isActive ? handleStop() : handleStart())}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
              isActive
                ? 'bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)] hover:bg-[var(--danger)] hover:text-white'
                : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
            }`}
          >
            {isActive ? <Square size={12} /> : <Play size={12} />}
            <span>{isActive ? t.liveStop : t.liveHubStart}</span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={t.liveHubSettings}
            title={t.liveHubSettings}
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/60 transition-colors cursor-pointer"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      {/* Main Chat Workspace: Optional Sessions Drawer + Pure Centered Chat Canvas */}
      <div className="min-h-0 flex-1 flex overflow-hidden">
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
            onOpenSettings={onOpenSettings}
            startError={startError}
            onRetryStart={() => void handleStart()}
          />
        </div>
      </div>

      {/* Whisper-quiet idle hint footer (zero card clutter) */}
      {state === 'idle' && (
        <div
          data-testid="live-hub-guides"
          className="px-4 py-2 border-t border-[var(--border)]/40 text-[11px] text-[var(--text-muted)]/80 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 shrink-0 [@media(max-height:700px)]:hidden"
        >
          <span>
            <strong className="font-medium text-[var(--text-muted)]">{t.liveHubGuidePcTitle}:</strong>{' '}
            {t.liveHubGuidePcBody}
          </span>
          <span className="opacity-30">·</span>
          <span>
            <strong className="font-medium text-[var(--text-muted)]">{t.liveHubGuideDevTitle}:</strong>{' '}
            {t.liveHubGuideDevBody}
          </span>
          <span className="opacity-30">·</span>
          <span>
            <strong className="font-medium text-[var(--text-muted)]">{t.liveHubGuideDictationTitle}:</strong>{' '}
            {t.liveHubGuideDictationBody}
          </span>
        </div>
      )}
    </div>
  );
};
