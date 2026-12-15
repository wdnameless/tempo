import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { GeminiLiveOrb } from '../components/GeminiLiveOrb';

interface HudStatus {
  state: 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'error';
  model?: string;
  osArmed?: boolean;
}

interface HudActionLog {
  source: string;
  detail: string;
  ok: boolean;
  ms?: number;
}

interface HudTelemetry {
  framesSent: number;
  framesSkippedDedup: number;
  framesSkippedSpeechGate: number;
  uiaHits: number;
  ocrHits: number;
  fastCommandsHit: number;
  executorCalls: number;
  memoryRecalls: number;
  estimatedSavedUsd: number;
  estimatedSessionUsd: number;
}

const SOURCE_BADGE: Record<string, { label: string; color: string }> = {
  fast: { label: 'FAST', color: '#34d399' },
  uia: { label: 'UIA', color: '#38bdf8' },
  ocr: { label: 'OCR', color: '#818cf8' },
  executor: { label: 'EXEC', color: '#a78bfa' },
  memory: { label: 'MEM', color: '#f472b6' },
  local_stt: { label: 'STT', color: '#2dd4bf' },
  gui: { label: 'GUI', color: '#fbbf24' },
  context: { label: 'CTX', color: '#60a5fa' },
};

async function startHudDrag(): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  } catch {
    // Ignore outside desktop runtime
  }
}

export const LiveHud: React.FC = () => {
  const [status, setStatus] = useState<HudStatus>({ state: 'idle' });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [lastReply, setLastReply] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<HudActionLog | null>(null);
  const [telemetry, setTelemetry] = useState<HudTelemetry | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [agentLevel, setAgentLevel] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isActive = status.state !== 'idle' && status.state !== 'error';

  useEffect(() => {
    let mounted = true;
    const unsubs: Array<() => void> = [];

    void invoke<HudStatus>('live_status')
      .then((s) => {
        if (mounted && s) setStatus(s);
      })
      .catch(() => {});

    void invoke<HudTelemetry>('live_telemetry_get')
      .then((t) => {
        if (mounted && t && typeof t.estimatedSavedUsd === 'number') setTelemetry(t);
      })
      .catch(() => {});

    void listen<HudStatus>('live://state', (ev) => {
      if (mounted && ev.payload) setStatus((prev) => ({ ...prev, ...ev.payload }));
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ role: string; text: string; final?: boolean }>('live://transcript', (ev) => {
      if (!mounted || !ev.payload) return;
      if (ev.payload.role === 'model' && ev.payload.text?.trim()) {
        setLastReply(ev.payload.text.trim());
      }
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudActionLog>('live://action-log', (ev) => {
      if (mounted && ev.payload) setLastAction(ev.payload);
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<HudTelemetry>('live://telemetry', (ev) => {
      if (mounted && ev.payload) setTelemetry(ev.payload);
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    void listen<{ visible?: boolean }>('live://hud-visibility', (ev) => {
      if (mounted && ev.payload?.visible) {
        window.setTimeout(() => inputRef.current?.focus(), 40);
      }
    }).then((u) => (mounted ? unsubs.push(u) : u()));

    return () => {
      mounted = false;
      for (const u of unsubs) u();
    };
  }, []);

  // Poll mic & agent audio levels while active to drive the Gemini orb
  useEffect(() => {
    if (!isActive) return;
    let alive = true;
    const id = window.setInterval(() => {
      void invoke<number>('live_mic_level')
        .then((lvl) => {
          if (alive && typeof lvl === 'number') setMicLevel(Math.min(1, Math.max(0, lvl)));
        })
        .catch(() => {});
      void invoke<number>('live_agent_level')
        .then((lvl) => {
          if (alive && typeof lvl === 'number') setAgentLevel(Math.min(1, Math.max(0, lvl)));
        })
        .catch(() => {});
    }, 90);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [isActive]);

  // Smoothly resize floating HUD window when reply drawer opens/closes
  useEffect(() => {
    const targetH = lastReply ? 236 : 124;
    void invoke('live_hud_resize', { height: targetH }).catch(() => {});
  }, [lastReply]);

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      if (isActive) {
        await invoke('live_stop').catch(() => {});
      } else {
        await invoke('live_start').catch(() => {});
      }
      return;
    }
    setSending(true);
    setText('');
    try {
      await invoke('live_send_text', { text: trimmed });
    } catch (err) {
      setLastReply(String(err));
    } finally {
      setSending(false);
    }
  };

  const handleToggleMute = async () => {
    const next = !micMuted;
    setMicMuted(next);
    await invoke('live_set_mic_muted', { muted: next }).catch(() => {});
  };

  const handleFocusMainLive = async () => {
    await invoke('focus_main_window', { tab: 'live' }).catch(() => {});
  };

  const handleEscape = async () => {
    if (status.state === 'thinking' || status.state === 'speaking' || sending) {
      await invoke('live_trigger_takeover').catch(() => {});
      return;
    }
    if (lastReply) {
      setLastReply(null);
      return;
    }
    await invoke('live_toggle_hud', { open: false }).catch(() => {});
  };

  const handleDragMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, [data-no-drag]')) return;
    void startHudDrag();
  };

  const dotColor =
    status.state === 'listening'
      ? '#38bdf8'
      : status.state === 'thinking'
        ? '#a855f7'
        : status.state === 'speaking'
          ? '#34d399'
          : status.state === 'paused'
            ? '#fbbf24'
            : status.state === 'error'
              ? '#f87171'
              : '#64748b';

  const statusLabel =
    status.state === 'listening'
      ? 'Слушаю'
      : status.state === 'thinking'
        ? 'Выполняю…'
        : status.state === 'speaking'
          ? 'Говорю'
          : status.state === 'paused'
            ? 'Пауза'
            : status.state === 'connecting'
              ? 'Подключение…'
              : 'Готов';

  const badge = lastAction
    ? SOURCE_BADGE[lastAction.source] ?? { label: lastAction.source.toUpperCase(), color: '#94a3b8' }
    : null;
  const hasText = text.trim().length > 0;
  const orbLevel = isActive
    ? status.state === 'speaking'
      ? agentLevel
      : Math.max(micLevel, agentLevel * 0.5)
    : 0;

  return (
    <div
      data-testid="live-hud-root"
      style={{
        width: '100vw',
        height: '100vh',
        padding: 8,
        boxSizing: 'border-box',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        color: '#f8fafc',
        userSelect: 'none',
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          void handleEscape();
        }
      }}
    >
      <div
        onMouseDown={handleDragMouseDown}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: 20,
          background:
            status.state === 'speaking'
              ? 'linear-gradient(135deg, rgba(14, 24, 38, 0.94) 0%, rgba(16, 18, 36, 0.96) 100%)'
              : status.state === 'thinking'
                ? 'linear-gradient(135deg, rgba(22, 16, 36, 0.94) 0%, rgba(11, 14, 26, 0.96) 100%)'
                : 'linear-gradient(180deg, rgba(14, 18, 29, 0.94) 0%, rgba(10, 13, 21, 0.96) 100%)',
          border: `1px solid ${isActive ? 'rgba(96, 165, 250, 0.32)' : 'rgba(148, 163, 184, 0.22)'}`,
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.58), inset 0 1px 0 rgba(255, 255, 255, 0.09)',
          backdropFilter: 'blur(26px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          cursor: 'grab',
        }}
      >
        {/* Top interactive command & Gemini orb row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '9px 12px 7px 12px',
          }}
        >
          {/* Interactive Gemini Orb / Send Trigger */}
          {hasText ? (
            <button
              type="button"
              data-no-drag
              aria-label="Отправить команду"
              onClick={() => void handleSubmit()}
              disabled={sending}
              style={{
                width: 40,
                height: 40,
                borderRadius: '9999px',
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'linear-gradient(135deg, #3b82f6 0%, #6366f1 100%)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                boxShadow: '0 0 0 4px rgba(99, 102, 241, 0.22)',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 19V5" />
                <path d="m5 12 7-7 7 7" />
              </svg>
            </button>
          ) : (
            <div data-no-drag style={{ flexShrink: 0 }}>
              <GeminiLiveOrb
                level={orbLevel}
                state={status.state}
                size={42}
                testId="live-hud-orb"
                ariaLabel={isActive ? 'Остановить Live' : 'Запустить Live'}
                onClick={() => void handleSubmit()}
              />
            </div>
          )}

          <input
            ref={inputRef}
            data-no-drag
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder="Скажите или введите команду ПК… (Enter — выполнить)"
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: '#f8fafc',
              fontSize: 13.5,
              fontWeight: 500,
              letterSpacing: '-0.01em',
              userSelect: 'text',
              cursor: 'text',
            }}
          />

          {(status.state === 'thinking' || status.state === 'speaking' || sending) && (
            <button
              type="button"
              data-no-drag
              onClick={() => void invoke('live_trigger_takeover').catch(() => {})}
              style={{
                padding: '5px 10px',
                borderRadius: 9999,
                border: '1px solid rgba(248, 113, 113, 0.45)',
                background: 'rgba(239, 68, 68, 0.2)',
                color: '#fecaca',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              Стоп (Esc)
            </button>
          )}

          {isActive && (
            <button
              type="button"
              data-no-drag
              data-testid="live-hud-mute-btn"
              aria-label={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
              title={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
              onClick={() => void handleToggleMute()}
              style={{
                width: 26,
                height: 26,
                borderRadius: 8,
                border: '1px solid rgba(148, 163, 184, 0.25)',
                background: micMuted ? 'rgba(239, 68, 68, 0.24)' : 'rgba(255,255,255,0.06)',
                color: micMuted ? '#fca5a5' : '#94a3b8',
                cursor: 'pointer',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {micMuted ? '🔇' : '🎙'}
            </button>
          )}

          {isActive && (
            <button
              type="button"
              data-no-drag
              data-testid="live-hud-pause-btn"
              aria-label={status.state === 'paused' ? 'Продолжить' : 'Пауза'}
              title={status.state === 'paused' ? 'Продолжить' : 'Пауза'}
              onClick={() =>
                void invoke(status.state === 'paused' ? 'live_resume' : 'live_pause').catch((err) =>
                  setLastReply(String(err)),
                )
              }
              style={{
                width: 26,
                height: 26,
                borderRadius: 8,
                border: '1px solid rgba(148, 163, 184, 0.25)',
                background: status.state === 'paused' ? 'rgba(59, 130, 246, 0.25)' : 'rgba(255,255,255,0.06)',
                color: status.state === 'paused' ? '#bfdbfe' : '#94a3b8',
                cursor: 'pointer',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {status.state === 'paused' ? '▶' : '⏸'}
            </button>
          )}

          <button
            type="button"
            data-no-drag
            data-testid="live-hud-open-main-btn"
            aria-label="Открыть Tempo Live"
            title="Открыть окно Tempo Live"
            onClick={() => void handleFocusMainLive()}
            style={{
              width: 26,
              height: 26,
              borderRadius: 8,
              border: '1px solid rgba(148, 163, 184, 0.2)',
              background: 'rgba(255,255,255,0.06)',
              color: '#cbd5e1',
              cursor: 'pointer',
              fontSize: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            ↗
          </button>

          <button
            type="button"
            data-no-drag
            aria-label="Скрыть HUD"
            title="Скрыть HUD"
            onClick={() => void invoke('live_toggle_hud', { open: false }).catch(() => {})}
            style={{
              width: 26,
              height: 26,
              borderRadius: 8,
              border: 'none',
              background: 'rgba(255,255,255,0.06)',
              color: '#94a3b8',
              cursor: 'pointer',
              fontSize: 13,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            ✕
          </button>
        </div>

        {/* Clickable Conversation Status + Live Telemetry Strip */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '5px 14px 9px 14px',
            borderTop: '1px solid rgba(148, 163, 184, 0.1)',
            fontSize: 11,
            color: '#94a3b8',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <button
              type="button"
              data-no-drag
              data-testid="live-hud-status-btn"
              onClick={() => void handleFocusMainLive()}
              title="Нажмите, чтобы открыть Tempo Live"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '2px 8px',
                borderRadius: 9999,
                border: '1px solid rgba(148, 163, 184, 0.18)',
                background: 'rgba(255, 255, 255, 0.05)',
                color: '#e2e8f0',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '9999px',
                  background: dotColor,
                  boxShadow: `0 0 8px ${dotColor}`,
                  flexShrink: 0,
                }}
              />
              <span>{statusLabel}</span>
            </button>
            {status.osArmed && (
              <span
                style={{
                  padding: '1px 6px',
                  borderRadius: 6,
                  background: 'rgba(245, 158, 11, 0.16)',
                  color: '#fcd34d',
                  fontSize: 10,
                  fontWeight: 600,
                }}
              >
                OS ARMED
              </span>
            )}
            {badge && lastAction && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                <span
                  style={{
                    color: badge.color,
                    fontWeight: 700,
                    fontSize: 10,
                    fontFamily: 'monospace',
                  }}
                >
                  {badge.label}
                </span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {lastAction.detail}
                </span>
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, fontFamily: 'monospace', fontSize: 10 }}>
            {telemetry && (telemetry.estimatedSavedUsd > 0 || telemetry.fastCommandsHit + telemetry.uiaHits + telemetry.ocrHits > 0) && (
              <span style={{ color: '#34d399' }}>
                UIA:{telemetry.uiaHits} OCR:{telemetry.ocrHits} · −${telemetry.estimatedSavedUsd.toFixed(3)}
              </span>
            )}
            <span style={{ opacity: 0.55 }}>Live HUD</span>
          </div>
        </div>

        {/* Inline response drawer */}
        {lastReply && (
          <div
            data-no-drag
            style={{
              flex: 1,
              padding: '8px 14px 12px 14px',
              borderTop: '1px solid rgba(148, 163, 184, 0.12)',
              fontSize: 12.5,
              lineHeight: 1.45,
              color: '#e2e8f0',
              overflowY: 'auto',
              userSelect: 'text',
              cursor: 'text',
            }}
          >
            {lastReply}
          </div>
        )}
      </div>
    </div>
  );
};

export default LiveHud;
