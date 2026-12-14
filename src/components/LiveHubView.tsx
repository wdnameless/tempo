import React, { useCallback, useEffect, useState } from 'react';
import {
  Monitor,
  Code2,
  Keyboard,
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
  const [showSessionsRail, setShowSessionsRail] = useState<boolean>(true);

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

  const guides = [
    { icon: <Monitor size={15} />, title: t.liveHubGuidePcTitle, body: t.liveHubGuidePcBody },
    { icon: <Code2 size={15} />, title: t.liveHubGuideDevTitle, body: t.liveHubGuideDevBody },
    { icon: <Keyboard size={15} />, title: t.liveHubGuideDictationTitle, body: t.liveHubGuideDictationBody },
  ];

  return (
    <div
      data-testid="live-hub-view"
      className="flex h-full min-h-0 flex-col gap-3 p-4 overflow-hidden [@media(max-height:700px)]:gap-2 [@media(max-height:700px)]:p-2.5"
    >
      {/* Top Operator Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="live-sessions-toggle-btn"
            onClick={() => setShowSessionsRail((v) => !v)}
            title={t.liveSessionsTitle}
            aria-pressed={showSessionsRail}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
              showSessionsRail
                ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            <PanelLeft size={14} />
            <span className="hidden md:inline">{t.liveSessionsTitle}</span>
          </button>

          <span
            data-testid="live-hub-status-pill"
            className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text)]"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                state === 'error'
                  ? 'bg-[var(--danger)]'
                  : isActive
                    ? 'animate-pulse bg-[var(--accent)]'
                    : 'bg-[var(--text-muted)]'
              }`}
            />
            {stateLabel}
          </span>

          {hasMemoryContext && (
            <span
              data-testid="live-memory-badge"
              className="hidden sm:inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)]/70 px-2.5 py-1 text-[11px] text-[var(--text-muted)]"
            >
              <Brain size={12} className="text-[var(--accent)]" />
              {t.liveSessionMemoryActive}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="live-hub-toggle-btn"
            onClick={() => void (isActive ? handleStop() : handleStart())}
            className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-fg)] transition-opacity hover:opacity-90 cursor-pointer shadow-sm"
          >
            {isActive ? <Square size={14} /> : <Play size={14} />}
            {isActive ? t.liveStop : t.liveHubStart}
          </button>

          <button
            type="button"
            data-testid="live-hub-pc-control-btn"
            aria-pressed={pcControlEnabled}
            onClick={() => void handleTogglePcControl()}
            title={pcControlEnabled ? t.livePcControlEnabled : t.livePcControlDisabled}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
              pcControlEnabled
                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/20'
                : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] hover:bg-[var(--surface)]'
            }`}
          >
            {pcControlEnabled ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}
            {t.livePcControl}: {pcControlEnabled ? t.liveOsGrantGranted : t.liveOsGrantNotGranted}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-2 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface)] cursor-pointer"
          >
            <Settings size={14} />
            {t.liveHubSettings}
          </button>
        </div>
      </div>

      {/* Main Chat Workspace: Persistent Sessions Rail + Living Chat Panel */}
      <div className="min-h-0 flex-1 flex gap-3 overflow-hidden">
        {showSessionsRail && (
          <aside
            data-testid="live-sessions-sidebar"
            className="w-56 shrink-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/70 flex flex-col overflow-hidden"
          >
            <div className="p-2.5 border-b border-[var(--border)]/70 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-semibold text-[var(--text)] truncate">{t.liveSessionsTitle}</span>
              <button
                type="button"
                data-testid="live-session-new-btn"
                onClick={handleNewSession}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--elevated)] border border-[var(--border)] px-2 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]/50 transition-colors cursor-pointer shrink-0"
              >
                <MessageSquarePlus size={12} />
                <span>{t.liveSessionNew}</span>
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-1.5 space-y-1 scrollbar-thin">
              {sessions.length === 0 ? (
                <div className="px-2.5 py-6 text-[11px] text-[var(--text-muted)] text-center">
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
                      className={`group flex items-start justify-between gap-1.5 rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer border ${
                        selected
                          ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--text)]'
                          : 'bg-transparent border-transparent hover:bg-[var(--elevated)]/70 text-[var(--text-muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate text-[var(--text)]">{s.title}</div>
                        <div className="text-[10px] text-[var(--text-muted)] mt-0.5 flex items-center gap-1.5">
                          <span>{formatSessionDate(s.updatedAt)}</span>
                          <span>·</span>
                          <span>{s.turns.length}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`live-session-delete-${s.id}`}
                        onClick={(e) => handleDeleteSession(e, s.id)}
                        title={t.liveSessionDelete}
                        aria-label={t.liveSessionDelete}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--danger)] transition-opacity cursor-pointer shrink-0"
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

        <div className="min-h-0 flex-1 overflow-hidden">
          <LiveVoicePanel
            activeScreen="live"
            onOpenSettings={onOpenSettings}
            startError={startError}
            onRetryStart={() => void handleStart()}
            sessionId={activeSessionId}
            onEnsureLiveStarted={handleStart}
          />
        </div>
      </div>

      {/* Compact Capability Hints while Idle */}
      {state === 'idle' && (
        <div
          data-testid="live-hub-guides"
          className="grid shrink-0 gap-2.5 md:grid-cols-3 [@media(max-height:700px)]:hidden"
        >
          {guides.map((g) => (
            <div
              key={g.title}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/80 px-3.5 py-2.5"
            >
              <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
                <span className="text-[var(--accent)]">{g.icon}</span>
                {g.title}
              </div>
              <p className="text-[11px] leading-snug text-[var(--text-muted)]">{g.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
