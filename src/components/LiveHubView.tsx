import React, { useCallback, useEffect, useState } from 'react';
import { Monitor, Code2, Keyboard, Play, Square, Settings, ShieldCheck, ShieldAlert } from 'lucide-react';
import { LiveVoice, type LiveStatus } from '../services/liveVoice';
import { loadLiveSettings, saveLiveSettings, subscribeLiveSettings } from '../services/liveSettings';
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

export const LiveHubView: React.FC<LiveHubViewProps> = ({ onOpenSettings }) => {
  const t = I18nService.t();
  const [status, setStatus] = useState<LiveStatus>(() => LiveVoice.status() ?? IDLE_STATUS);
  const [startError, setStartError] = useState<string | null>(null);
  const [fullAccess, setFullAccess] = useState<boolean>(() => loadLiveSettings().accessLevel === 'full');

  useEffect(() => {
    return subscribeLiveSettings((next) => {
      setFullAccess(next.accessLevel === 'full');
    });
  }, []);

  useEffect(() => {
    if (typeof LiveVoice.subscribe !== 'function') return undefined;
    return LiveVoice.subscribe((next) => {
      // Merge so partial test/backend payloads never clobber fields to undefined.
      setStatus((prev) => ({ ...prev, ...next }));
      if (next?.state && next.state !== 'idle' && next.state !== 'error') setStartError(null);
    });
  }, []);

  const handleStart = useCallback(async () => {
    try {
      setStartError(null);
      const next = await LiveVoice.start();
      if (next) setStatus((prev) => ({ ...prev, ...next }));
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const handleStop = useCallback(async () => {
    try {
      setStartError(null);
      const next = await LiveVoice.stop();
      if (next) setStatus((prev) => ({ ...prev, ...next }));
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const state = status.state ?? 'idle';
  const isActive = state !== 'idle' && state !== 'error';
  // Active session reflects live grants; idle reflects persisted Full Access so
  // one click arms both the current call and future sessions.
  const pcControlEnabled = isActive
    ? Boolean(status.osArmed) && status.vision === 'continuous'
    : fullAccess;

  const handleTogglePcControl = useCallback(async () => {
    const enable = !pcControlEnabled;
    try {
      setStartError(null);
      await saveLiveSettings({ accessLevel: enable ? 'full' : 'ask' });
      setFullAccess(enable);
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
    { icon: <Monitor size={16} />, title: t.liveHubGuidePcTitle, body: t.liveHubGuidePcBody },
    { icon: <Code2 size={16} />, title: t.liveHubGuideDevTitle, body: t.liveHubGuideDevBody },
    { icon: <Keyboard size={16} />, title: t.liveHubGuideDictationTitle, body: t.liveHubGuideDictationBody },
  ];

  return (
    <div
      data-testid="live-hub-view"
      className="flex h-full min-h-0 flex-col gap-4 p-5 overflow-hidden [@media(max-height:700px)]:gap-2 [@media(max-height:700px)]:p-3"
    >
      <div className="flex flex-wrap items-center gap-3 shrink-0">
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
        <button
          type="button"
          data-testid="live-hub-toggle-btn"
          onClick={() => void (isActive ? handleStop() : handleStart())}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-fg)] transition-opacity hover:opacity-90"
        >
          {isActive ? <Square size={15} /> : <Play size={15} />}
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
          className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-2 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface)]"
        >
          <Settings size={14} />
          {t.liveHubSettings}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <LiveVoicePanel
          activeScreen="live"
          onOpenSettings={onOpenSettings}
          startError={startError}
          onRetryStart={() => void handleStart()}
        />
      </div>

      {state === 'idle' && (
        <div
          data-testid="live-hub-guides"
          className="grid shrink-0 gap-3 md:grid-cols-3 [@media(max-height:700px)]:hidden"
        >
          {guides.map((g) => (
            <div
              key={g.title}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
            >
              <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
                <span className="text-[var(--accent)]">{g.icon}</span>
                {g.title}
              </div>
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">{g.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
