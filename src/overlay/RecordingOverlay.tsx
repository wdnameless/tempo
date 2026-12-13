// src/overlay/RecordingOverlay.tsx
// Handy-style STT floating overlay window with 9-bar waveform and live transcription panel.

import React, { useEffect, useRef, useState } from 'react';
import { listen, type Event } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { cancelDictation, stopDictation } from '../services/stt';
import './overlay.css';

export type OverlayState = 'recording' | 'streaming' | 'transcribing';

export interface StreamTextPayload {
  committed: string;
  tentative: string;
}

export interface StreamPhasePayload {
  phase: 'listening' | 'finalizing' | 'done' | string;
  kind?: string;
}

export interface OverlayShowPayload {
  state?: OverlayState;
  /** `live` shows the transcript, `minimal` the pill only. */
  style?: 'none' | 'minimal' | 'live';
  position?: 'bottom' | 'top';
}

export interface RecordingOverlayProps {
  initialVisible?: boolean;
  initialState?: OverlayState;
  initialStreamText?: StreamTextPayload;
}

const WAVE_BARS = 12;

export const RecordingOverlay: React.FC<RecordingOverlayProps> = ({
  initialVisible = false,
  initialState = 'recording',
  initialStreamText = { committed: '', tentative: '' },
}) => {
  const [isVisible, setIsVisible] = useState(initialVisible);
  const [state, setState] = useState<OverlayState>(initialState);
  // Style decides whether the transcript panel is allowed to open at all;
  // position moves the card to the top or bottom edge.
  const [style, setStyle] = useState<'none' | 'minimal' | 'live'>('live');
  const [position, setPosition] = useState<'bottom' | 'top'>('bottom');
  const [phase, setPhase] = useState<string>('listening');
  const [streamText, setStreamText] = useState<StreamTextPayload>(initialStreamText);
  const [elapsed, setElapsed] = useState(0);
  // Handy parity: capture starts arming; `recording-ready` (first hardware
  // chunk) flips it live. A stuck arming pill means no mic samples, not VAD.
  const [captureReady, setCaptureReady] = useState(true);
  // Waveform bars are driven imperatively (transform/opacity) from rAF so a
  // 60fps animation never re-renders React. R03.
  const barRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** Latest microphone amplitude, 0..1. Drives the travelling wave. */
  const amplitudeRef = useRef(0);
  const resetBars = () => {
    amplitudeRef.current = 0;
    for (const el of barRefs.current) {
      if (!el) continue;
      el.style.transform = 'scaleY(0.18)';
      el.style.opacity = '0.45';
      el.dataset.idle = 'true';
    }
  };
  const textEndRef = useRef<HTMLDivElement | null>(null);

  // Auto-scroll live panel to newest text
  useEffect(() => {
    if (state === 'streaming') {
      textEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [state, streamText]);

  // Elapsed timer while recording or streaming. Counted from a start stamp and
  // repainted at 10 Hz, so it neither drifts nor freezes between whole seconds:
  // a per-second counter looks broken during a short dictation.
  useEffect(() => {
    if (!isVisible || (state !== 'recording' && state !== 'streaming') || phase === 'finalizing') {
      return;
    }
    const startedAt = Date.now() - elapsed * 100;
    const interval = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt) / 100));
    }, 100);
    return () => window.clearInterval(interval);
    // `elapsed` is read once as the starting offset; depending on it would
    // restart the interval ten times a second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible, state, phase]);

  // Travelling wave. A single RMS value can only make all bars identical, which
  // is exactly the "clunky" look this replaces: the amplitude sets how tall the
  // wave is, the phase makes it move, and the envelope keeps the ends short so it
  // reads as a voice wave rather than a bar chart.
  useEffect(() => {
    if (!isVisible) return;
    let frame = 0;
    let phase = 0;
    let smoothed = 0;

    const tick = () => {
      // Ease toward the meter so a jumpy RMS does not teleport the wave.
      smoothed += (amplitudeRef.current - smoothed) * 0.25;
      phase += 0.28;

      const mid = (WAVE_BARS - 1) / 2;
      for (let i = 0; i < WAVE_BARS; i++) {
        // The *shape* is the wave and is always visible; the microphone only
        // scales it. Deriving the shape from the level alone produced a row of
        // identical sticks at low input, which is exactly the "clunky" look this
        // replaces. Quiet speech keeps a readable wave, loud speech makes it tall.
        const edge = 1 - Math.pow(Math.abs(i - mid) / mid, 1.8) * 0.65;
        const shape =
          0.55 +
          0.3 * Math.sin(phase + i * 0.9) +
          0.15 * Math.sin(phase * 0.47 + i * 2.1);
        const energy = 0.22 + Math.min(1, smoothed * 6) * 0.78;
        const value = Math.max(0.06, Math.min(1, Math.abs(shape) * edge * energy));
        const el = barRefs.current[i];
        if (el) {
          el.style.transform = `scaleY(${value})`;
          el.style.opacity = String(0.45 + 0.55 * value);
          el.dataset.idle = value < 0.02 ? 'true' : 'false';
        }
      }

      frame = requestAnimationFrame(tick);
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isVisible]);

  // Event subscriptions
  useEffect(() => {
    let isMounted = true;
    const cleanups: (() => void)[] = [];

    const setup = async () => {
      const showHandler = (payload?: OverlayShowPayload) => {
        if (!isMounted) return;
        setIsVisible(true);
        if (payload?.state) {
          setState(payload.state);
        }
        if (payload?.style) setStyle(payload.style);
        if (payload?.position) setPosition(payload.position);
        setElapsed(0);
        setPhase('listening');
        setCaptureReady(false);
        resetBars();
        setStreamText({ committed: '', tentative: '' });
      };

      const readyHandler = () => {
        if (!isMounted) return;
        setCaptureReady(true);
      };

      const hideHandler = () => {
        if (!isMounted) return;
        setIsVisible(false);
        setElapsed(0);
        setCaptureReady(false);
        resetBars();
      };

      const textHandler = (payload: StreamTextPayload) => {
        if (!isMounted || !payload) return;
        setStreamText({
          committed: payload.committed || '',
          tentative: payload.tentative || '',
        });
      };

      const phaseHandler = (payload: StreamPhasePayload) => {
        if (!isMounted || !payload) return;
        setPhase(payload.phase || 'listening');
        if (payload.phase === 'done') {
          hideHandler();
        }
      };

      const levelHandler = (payload: { level?: number } | number | number[]) => {
        if (!isMounted) return;
        let normalized = 0;
        if (typeof payload === 'number') {
          normalized = payload;
        } else if (Array.isArray(payload)) {
          normalized = payload[0] ?? 0;
        } else if (payload && typeof payload.level === 'number') {
          normalized = payload.level;
        }
        normalized = Math.max(0, Math.min(1, normalized));

        // The backend sends one RMS number per tick. Holding it here and shaping
        // the bars per animation frame is what turns a row of identical sticks
        // into a moving waveform.
        amplitudeRef.current = normalized;
      };

      const bindings: [string, (e: Event<unknown>) => void][] = [
        ['stt://overlay-show', (e: Event<unknown>) => showHandler(e?.payload as OverlayShowPayload | undefined)],
        ['overlay-show', (e: Event<unknown>) => showHandler(e?.payload as OverlayShowPayload | undefined)],
        ['stt://overlay-hide', () => hideHandler()],
        ['overlay-hide', () => hideHandler()],
        ['stt://recording-ready', () => readyHandler()],
        ['recording-ready', () => readyHandler()],
        ['stt://dictation-stopped', () => hideHandler()],
        ['dictation-stopped', () => hideHandler()],
        ['stt://dictation-cancelled', () => hideHandler()],
        ['dictation-cancelled', () => hideHandler()],
        ['cancelled', () => hideHandler()],
        ['stt://speech-error', () => hideHandler()],
        ['speech-error', () => hideHandler()],
        ['stt://stream-text', (e: Event<unknown>) => textHandler(e.payload as StreamTextPayload)],
        ['stream-text', (e: Event<unknown>) => textHandler(e.payload as StreamTextPayload)],
        ['stt://stream-phase', (e: Event<unknown>) => phaseHandler(e.payload as StreamPhasePayload)],
        ['stream-phase', (e: Event<unknown>) => phaseHandler(e.payload as StreamPhasePayload)],
        ['stt://dictation-level', (e: Event<unknown>) => levelHandler(e.payload as { level?: number } | number)],
        ['dictation-level', (e: Event<unknown>) => levelHandler(e.payload as { level?: number } | number)],
      ];

      for (const [eventName, fn] of bindings) {
        try {
          const unlisten = await listen(eventName, fn);
          if (isMounted) {
            cleanups.push(unlisten);
          } else {
            unlisten();
          }
        } catch {
          // Outside Tauri or listen mock
        }
      }

      // Catch-up runs AFTER the listeners are attached, so an event that fires
      // while the IPC round-trip is in flight cannot be lost.
      try {
        const current = await invoke<string | null>('stt_overlay_state');
        if (isMounted && current) {
          showHandler({ state: current as OverlayState });
        }
      } catch {
        // Outside Tauri, or the command is unavailable in an older build.
      }
    };

    void setup();

    return () => {
      isMounted = false;
      cleanups.forEach((u) => u());
    };
  }, []);

  // Signals first paint to the backend: the window stays hidden until this
  // fires, so the bare titled window ("Tempo STT" white strip) never flashes.
  // Fires on commit, not in rAF: effects run after DOM paint, which is the
  // guarantee the backend waits for, and rAF never fires in a hidden window.
  useEffect(() => {
    if (!isVisible) return;
    void invoke('stt_overlay_ready').catch(() => {});
  }, [isVisible, state]);

  if (!isVisible) {
    return null;
  }

  const mins = Math.floor(elapsed / 600);
  const secs = Math.floor((elapsed % 600) / 10);
  const tenths = elapsed % 10;
  // "01:16.2" — the reference format, and the one that visibly proves liveness.
  const formattedTimer = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;

  const handleCancel = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await cancelDictation();
    } catch {
      // Ignored outside Tauri
    }
    setIsVisible(false);
  };

  const handleStop = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await stopDictation();
    } catch {
      // Ignored outside Tauri
    }
  };

  const isWorking = state === 'transcribing' || phase === 'finalizing';
  // The card widens while the transcript is open. Keeping this next to the other
  // derived values keeps the JSX free of the condition.
  const hasLiveText =
    streamText.committed.trim().length > 0 || streamText.tentative.trim().length > 0;
  const panelOpen = state === 'streaming' && (hasLiveText || phase === 'finalizing');

  return (
    <div
      className={`overlay-stage ${position === 'top' ? 'overlay-stage-top' : ''}`}
      data-testid="recording-overlay"
      data-state={state}
      data-style={style}
      data-position={position}
      role="status"
    >
      <div className="overlay-card" data-open={panelOpen ? 'true' : 'false'}>
        {/* Live Panel: the transcript sits ABOVE the pill, exactly like Handy's
            `.stext` region — it is what proves the model is hearing you before
            the final text arrives. */}
        {state === 'streaming' && style === 'live' && (
          <div className="overlay-live-panel" data-testid="overlay-live-panel">
            <div className="overlay-live-text" data-testid="overlay-live-text">
              {streamText.committed || streamText.tentative ? (
                <>
                  <span
                    className="committed"
                    data-testid="overlay-committed-text"
                  >
                    {streamText.committed ? `${streamText.committed} ` : ''}
                  </span>
                  <span
                    className="tentative"
                    data-testid="overlay-tentative-text"
                  >
                    {streamText.tentative}
                  </span>
                </>
              ) : (
                <span className="placeholder" data-testid="overlay-placeholder-text">
                  {phase === 'finalizing' ? 'Распознаём…' : 'Слушаю…'}
                </span>
              )}
              {phase !== 'finalizing' && <span className="overlay-caret" />}
              <div ref={textEndRef} />
            </div>
          </div>
        )}

        {/* Pill row */}
        <div className="overlay-pill" data-testid="overlay-pill">
          {isWorking ? (
            <>
              <div className="overlay-spinner" data-testid="overlay-spinner" />
              <span className="overlay-status-text" data-testid="overlay-status-text">
                Распознаём…
              </span>
            </>
          ) : (
            <>
              <div className="overlay-dot-wrap">
                <div className="overlay-dot-ping" />
                <div className="overlay-dot" />
              </div>

              {/* 9-bar waveform; dimmed until hardware delivers samples */}
              <div
                className="overlay-wave"
                data-testid="overlay-wave"
                data-ready={captureReady ? 'true' : 'false'}
                style={captureReady ? undefined : { opacity: 0.35 }}
                title={captureReady ? undefined : 'Подключаем микрофон…'}
              >
                {Array.from({ length: WAVE_BARS }, (_, i) => (
                  <div
                    key={i}
                    ref={(el) => {
                      barRefs.current[i] = el;
                    }}
                    data-testid="overlay-wave-bar"
                    data-index={i}
                    data-idle="true"
                    className="overlay-bar"
                    style={{ transform: 'scaleY(0.18)', opacity: 0.45 }}
                  />
                ))}
              </div>

              <span className="overlay-timer" data-testid="overlay-timer">
                {formattedTimer}
              </span>
            </>
          )}

          {/* Action buttons */}
          <div className="overlay-btn-group">
            <button
              type="button"
              className="overlay-btn overlay-btn-cancel"
              data-testid="overlay-cancel-button"
              aria-label="Cancel"
              title="Cancel"
              onClick={handleCancel}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="4" y1="4" x2="12" y2="12" />
                <line x1="12" y1="4" x2="4" y2="12" />
              </svg>
            </button>

            {!isWorking && (
              <button
                type="button"
                className="overlay-btn"
                data-testid="overlay-stop-button"
                aria-label="Stop"
                title="Stop"
                onClick={handleStop}
              >
                <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor">
                  <rect x="2" y="2" width="12" height="12" rx="2" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default RecordingOverlay;
