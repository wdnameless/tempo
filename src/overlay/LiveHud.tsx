import React, { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { requestHudSession } from '../services/hudSession';
import { useLiveModes } from '../services/liveModes';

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
  frameLatency?: { p50Ms: number; p95Ms: number };
  captionLatency?: { p50Ms: number; p95Ms: number };
  executorLatency?: { p50Ms: number; p95Ms: number };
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

export const LiveHud: React.FC = () => {
  const [status, setStatus] = useState<HudStatus>({ state: 'idle' });
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [lastReply, setLastReply] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<HudActionLog | null>(null);
  const [telemetry, setTelemetry] = useState<HudTelemetry | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [modeError, setModeError] = useState<string | null>(null);
  const [coderProvider, setCoderProvider] = useState<string>('auto');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const {
    replyMode,
    inputMode,
    controlMode,
    setReplyMode,
    setInputMode,
    setControlMode,
    busy: modesBusy,
    error: modesError,
  } = useLiveModes();

  const isActive = status.state !== 'idle' && status.state !== 'error';
  const keyboardOnly = inputMode === 'keyboard';
  const isGuide = controlMode === 'guide';
  const modeErrorText = modeError ?? modesError;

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

    void invoke<{ coderProvider?: string }>('live_settings_get')
      .then((s) => {
        if (mounted && s?.coderProvider) setCoderProvider(s.coderProvider);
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

  // Poll mic level while active to drive the 5-bar morphing waveform
  useEffect(() => {
    if (!isActive || keyboardOnly) return;
    let alive = true;
    const id = window.setInterval(() => {
      void invoke<number>('live_mic_level')
        .then((lvl) => {
          if (alive && typeof lvl === 'number') setMicLevel(Math.min(1, Math.max(0, lvl)));
        })
        .catch(() => {});
    }, 90);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [isActive, keyboardOnly]);

  // Smoothly resize floating HUD window when reply drawer opens/closes
  useEffect(() => {
    const targetH = lastReply ? 228 : 118;
    void invoke('live_hud_resize', { height: targetH }).catch(() => {});
  }, [lastReply]);

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if (sending && trimmed) return;
    setSending(true);
    try {
      if (trimmed) {
        if (keyboardOnly && !isActive) await requestHudSession({ action: 'start' });
        await requestHudSession({ action: 'send', text: trimmed });
        setText((current) => current.trim() === trimmed ? '' : current);
      } else {
        await requestHudSession({ action: isActive ? 'stop' : 'start' });
      }
    } catch (err) {
      setLastReply(String(err));
    } finally {
      setSending(false);
    }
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

  const dotColor =
    status.state === 'listening'
      ? '#34d399'
      : status.state === 'thinking'
        ? '#fbbf24'
        : status.state === 'speaking'
          ? '#60a5fa'
          : status.state === 'paused'
            ? '#fbbf24'
            : status.state === 'error'
              ? '#f87171'
              : '#64748b';

  const statusLabel =
    status.state === 'listening'
      ? keyboardOnly
        ? 'Только клавиатура'
        : 'Слушаю'
      : status.state === 'thinking'
        ? 'Выполняю…'
        : status.state === 'speaking'
          ? replyMode === 'captions'
            ? 'Отвечаю текстом'
            : 'Отвечаю'
          : status.state === 'paused'
            ? 'Пауза'
            : status.state === 'connecting'
              ? 'Подключение…'
              : keyboardOnly ? 'Только клавиатура' : 'Готов';

  const badge = lastAction ? SOURCE_BADGE[lastAction.source] ?? { label: lastAction.source.toUpperCase(), color: '#94a3b8' } : null;
  const hasText = text.trim().length > 0;
  const effectiveMicLevel = isActive && !keyboardOnly ? micLevel : 0;

  const handleToggleReplyMode = async () => {
    setModeError(null);
    try {
      await setReplyMode(replyMode === 'voice' ? 'captions' : 'voice');
    } catch (err) {
      setModeError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleInputMode = async () => {
    if (isActive) return;
    setModeError(null);
    try {
      await setInputMode(keyboardOnly ? 'micAndText' : 'keyboard');
    } catch (err) {
      setModeError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleControlMode = async () => {
    setModeError(null);
    try {
      await setControlMode(isGuide ? 'drive' : 'guide');
    } catch (err) {
      setModeError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSwitchCoder = async (next: string) => {
    setCoderProvider(next);
    await invoke('live_settings_set', { patch: { coderProvider: next } }).catch(() => {});
  };
  const waveBars = [0.45, 0.85, 1.0, 0.78, 0.42].map((weight, i) => {
    const h = Math.max(4, Math.min(18, Math.round(4 + (effectiveMicLevel * 18 + (i % 2) * 2) * weight)));
    return h;
  });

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
        style={{
          width: '100%',
          height: '100%',
          borderRadius: 20,
          background: 'linear-gradient(180deg, rgba(16, 20, 31, 0.93) 0%, rgba(10, 13, 21, 0.95) 100%)',
          border: '1px solid rgba(148, 163, 184, 0.22)',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
          backdropFilter: 'blur(24px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {/* Top Skydive command row */}
        <div
          data-tauri-drag-region
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '10px 12px 8px 14px',
          }}
        >
          {/* Single morphing orb: Mic -> Waveform -> Send Arrow */}
          <button
            type="button"
            aria-label={hasText ? 'Отправить команду' : isActive ? 'Остановить Live' : 'Запустить Live'}
            onClick={() => void handleSubmit()}
            disabled={sending}
            style={{
              width: 38,
              height: 38,
              borderRadius: '9999px',
              border: '1px solid rgba(255,255,255,0.16)',
              background: hasText
                ? 'linear-gradient(135deg, #3b82f6 0%, #6366f1 100%)'
                : isActive
                  ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)'
                  : 'rgba(30, 41, 59, 0.9)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
              boxShadow: isActive
                ? '0 0 0 4px rgba(16, 185, 129, 0.22)'
                : hasText
                  ? '0 0 0 4px rgba(99, 102, 241, 0.22)'
                  : 'none',
              transition: 'all 160ms ease',
            }}
          >
            {hasText ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 19V5" />
                <path d="m5 12 7-7 7 7" />
              </svg>
            ) : isActive ? (
              keyboardOnly ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 2.5, height: 18 }}>
                  {waveBars.map((h, idx) => (
                    <span
                      key={idx}
                      style={{
                        width: 2.5,
                        height: h,
                        borderRadius: 99,
                        background: '#ffffff',
                        transition: 'height 80ms linear',
                      }}
                    />
                  ))}
                </div>
              )
            ) : keyboardOnly ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M6 4v16l14-8z" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="2" width="6" height="11" rx="3" />
                <path d="M5 10a7 7 0 0 0 14 0" />
                <line x1="12" y1="19" x2="12" y2="22" />
              </svg>
            )}
          </button>

          <input
            ref={inputRef}
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={keyboardOnly ? 'Введите команду…' : 'Скажите или введите команду…'}
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: '#f8fafc',
              fontSize: 14,
              fontWeight: 500,
              letterSpacing: '-0.01em',
            }}
          />

          {(status.state === 'thinking' || status.state === 'speaking' || sending) && (
            <button
              type="button"
              onClick={() => void invoke('live_trigger_takeover').catch(() => {})}
              style={{
                padding: '5px 10px',
                borderRadius: 9999,
                border: '1px solid rgba(248, 113, 113, 0.45)',
                background: 'rgba(239, 68, 68, 0.18)',
                color: '#fecaca',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Стоп (Esc)
            </button>
          )}

          <button
            type="button"
            data-testid="live-hud-control-mode-btn"
            aria-pressed={isGuide}
            aria-label={isGuide ? 'Режим Guide (только подсказки и подсветка)' : 'Режим Drive (полное управление ПК)'}
            title={isGuide ? 'Guide: только подсветка, без кликов' : 'Drive: полное управление ПК'}
            disabled={modesBusy}
            onClick={() => void handleToggleControlMode()}
            style={{
              height: 26,
              padding: '0 8px',
              borderRadius: 8,
              border: `1px solid ${isGuide ? 'rgba(56, 189, 248, 0.45)' : 'rgba(52, 211, 153, 0.35)'}`,
              background: isGuide ? 'rgba(56, 189, 248, 0.18)' : 'rgba(16, 185, 129, 0.14)',
              color: isGuide ? '#bae6fd' : '#a7f3d0',
              cursor: modesBusy ? 'default' : 'pointer',
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.02em',
              flexShrink: 0,
              opacity: modesBusy ? 0.6 : 1,
            }}
          >
            {isGuide ? 'Guide' : 'Drive'}
          </button>

          <button
            type="button"
            data-testid="live-hud-reply-mode-btn"
            aria-pressed={replyMode === 'voice'}
            aria-label={replyMode === 'voice' ? 'Озвучка включена' : 'Озвучка выключена · ответы на экране'}
            title={replyMode === 'voice' ? 'Озвучка включена' : 'Озвучка выключена · ответы на экране'}
            disabled={modesBusy}
            onClick={() => void handleToggleReplyMode()}
            style={{
              width: 26,
              height: 26,
              borderRadius: 8,
              border: '1px solid rgba(148, 163, 184, 0.25)',
              background: replyMode === 'voice' ? 'rgba(59, 130, 246, 0.22)' : 'rgba(255,255,255,0.06)',
              color: replyMode === 'voice' ? '#bfdbfe' : '#94a3b8',
              cursor: modesBusy ? 'default' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              opacity: modesBusy ? 0.6 : 1,
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M11 5 6 9H2v6h4l5 4V5z" />
              {replyMode === 'voice' ? (
                <>
                  <path d="M15.5 8.5a5 5 0 0 1 0 7" />
                  <path d="M19 5a9 9 0 0 1 0 14" />
                </>
              ) : (
                <>
                  <line x1="22" y1="9" x2="16" y2="15" />
                  <line x1="16" y1="9" x2="22" y2="15" />
                </>
              )}
            </svg>
          </button>

          <button
            type="button"
            data-testid="live-hud-input-mode-btn"
            aria-pressed={keyboardOnly}
            aria-label={keyboardOnly ? 'Ввод: только клавиатура' : 'Ввод: микрофон и клавиатура'}
            title={
              isActive
                ? 'Остановите сессию, чтобы изменить ввод'
                : keyboardOnly
                  ? 'Ввод: только клавиатура'
                  : 'Ввод: микрофон и клавиатура'
            }
            disabled={isActive || modesBusy}
            onClick={() => void handleToggleInputMode()}
            style={{
              width: 26,
              height: 26,
              borderRadius: 8,
              border: '1px solid rgba(148, 163, 184, 0.25)',
              background: keyboardOnly ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.06)',
              color: keyboardOnly ? '#a7f3d0' : '#94a3b8',
              cursor: isActive || modesBusy ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              opacity: isActive || modesBusy ? 0.45 : 1,
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="6" width="20" height="12" rx="2" />
              <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
            </svg>
          </button>

          {isActive && (
            <button
              type="button"
              data-testid="live-hud-pause-btn"
              aria-label={status.state === 'paused' ? 'Продолжить' : 'Пауза'}
              title={status.state === 'paused' ? 'Продолжить' : 'Пауза'}
              onClick={() => void invoke(status.state === 'paused' ? 'live_resume' : 'live_pause').catch((err) => setLastReply(String(err)))}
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
              }}
            >
              {status.state === 'paused' ? '▶' : '⏸'}
            </button>
          )}

          <button
            type="button"
            aria-label="Скрыть HUD"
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
            }}
          >
            ✕
          </button>
        </div>

        {/* Skydive identity + live telemetry strip */}
        <div
          data-tauri-drag-region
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
            <span style={{ color: '#e2e8f0', fontWeight: 600 }}>{statusLabel}</span>
            <select
              aria-label="Активный агент для делегирования"
              data-testid="live-hud-agent-select"
              value={coderProvider}
              onChange={(e) => void handleSwitchCoder(e.target.value)}
              style={{
                background: 'rgba(30, 41, 59, 0.7)',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                borderRadius: 6,
                color: '#cbd5e1',
                fontSize: 10,
                padding: '1px 5px',
                outline: 'none',
                cursor: 'pointer',
                maxWidth: 96,
              }}
            >
              <option value="auto">Auto</option>
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
              <option value="opencode">OpenCode</option>
              <option value="hermes">Hermes</option>
            </select>
            {modeErrorText && (
              <span
                role="alert"
                data-testid="live-hud-mode-error"
                title={modeErrorText}
                style={{
                  color: '#fca5a5',
                  fontSize: 10,
                  fontWeight: 600,
                  maxWidth: 180,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {modeErrorText}
              </span>
            )}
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
            {lastAction && badge && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  maxWidth: 210,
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

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {telemetry && (
              <span title={[
                'Сэкономлено за счёт UIA/OCR/Fast/Speech-Gate',
                ...([['Кадр', telemetry.frameLatency], ['Субтитры', telemetry.captionLatency], ['Executor', telemetry.executorLatency]] as const)
                  .flatMap(([label, sample]) => sample ? [`${label}: p50 ${sample.p50Ms} мс · p95 ${sample.p95Ms} мс`] : []),
              ].join('\n')}>
                ⚡{(telemetry.fastCommandsHit ?? 0) + (telemetry.uiaHits ?? 0) + (telemetry.ocrHits ?? 0)} ·{' '}
                <span style={{ color: '#34d399' }}>
                  −${(telemetry.estimatedSavedUsd ?? 0).toFixed(3)}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Inline response drawer */}
        {lastReply && (
          <div
            style={{
              flex: 1,
              padding: '8px 14px 10px 14px',
              borderTop: '1px solid rgba(148, 163, 184, 0.12)',
              background: 'rgba(15, 23, 42, 0.55)',
              fontSize: 12.5,
              lineHeight: 1.45,
              color: '#e2e8f0',
              overflowY: 'auto',
              userSelect: 'text',
            }}
          >
            {lastReply}
          </div>
        )}
      </div>
    </div>
  );
};
