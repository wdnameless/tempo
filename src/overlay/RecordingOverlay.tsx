// src/overlay/RecordingOverlay.tsx
// Handy-style STT floating overlay window with 9-bar waveform and live transcription panel.

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { listen, type Event } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { cancelDictation, stopDictation } from '../services/stt';
import './overlay.css';

export type OverlayState = 'recording' | 'streaming' | 'transcribing' | 'error';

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
  /** Backend lifecycle generation; bumped on every show and hide. Stale
   * generations must never reveal the window (see stt_overlay_present). */
  generation?: number;
  /** Missing or unknown origins may not raise the overlay. */
  origin?: string;
  /** Optional short error message when `state === 'error'`. */
  message?: string;
}

export interface OverlayHidePayload {
  generation?: number;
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
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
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
  const cardRef = useRef<HTMLDivElement | null>(null);
  // Latest backend generation seen; hides record theirs so a late catch-up
  // or ready for an older generation is ignored instead of resurrecting.
  const generationRef = useRef(0);
  const lastHideGenRef = useRef(0);
  // Incremented by every show/hide event; the mount catch-up applies only
  // if no event arrived while its IPC round-trip was in flight.
  const eventSeqRef = useRef(0);
  const boundsRafRef = useRef<number>(0);
  // Mirror of isVisible for event handlers: general transcription events
  // (stream-text/stream-phase/level from the streaming worker) must never
  // mutate — let alone resurrect — a hidden overlay.
  const visibleRef = useRef(initialVisible);

  // The single present report: painted card rect (logical px,
  // viewport-relative) + current generation. The backend stores it in the
  // desired snapshot, clips the native window to it on the UI thread, and
  // only then reveals — a stale generation is dropped there. Zero rects
  // (unpainted) are never reported.
  const reportPresent = () => {
    const rect = cardRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    void invoke('stt_overlay_present', {
      generation: generationRef.current,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    }).catch(() => {});
  };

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
        // Provenance gate: only a dictation started by the user's own
        // recognition hotkey may raise this window. The backend tags every
        // legitimate show with origin "hotkey".
        if (payload?.origin !== 'hotkey') {
          return;
        }
        // Stale show (issued before a newer show/hide but delivered late):
        // never resurrect or regress state/transcript.
        if (
          typeof payload?.generation === 'number' &&
          payload.generation < generationRef.current
        ) {
          return;
        }
        eventSeqRef.current += 1;
        if (typeof payload?.generation === 'number') {
          generationRef.current = payload.generation;
        }
        visibleRef.current = true;
        setIsVisible(true);
        if (payload?.state) {
          setState(payload.state);
        }
        setErrorMessage(payload?.state === 'error' ? (payload.message ?? null) : null);
        if (payload?.style) setStyle(payload.style);
        if (payload?.position) setPosition(payload.position);
        setElapsed(0);
        setPhase('listening');
        setCaptureReady(false);
        resetBars();
        setStreamText({ committed: '', tentative: '' });
      };

      const readyHandler = () => {
        if (!isMounted || !visibleRef.current) return;
        setCaptureReady(true);
      };

      const hideHandler = (payload?: OverlayHidePayload) => {
        if (!isMounted) return;
        eventSeqRef.current += 1;
        if (typeof payload?.generation === 'number') {
          generationRef.current = payload.generation;
          lastHideGenRef.current = payload.generation;
        }
        visibleRef.current = false;
        setIsVisible(false);
        setErrorMessage(null);
        setElapsed(0);
        setCaptureReady(false);
        resetBars();
      };

      const textHandler = (payload: StreamTextPayload) => {
        if (!isMounted || !payload || !visibleRef.current) return;
        setStreamText({
          committed: payload.committed || '',
          tentative: payload.tentative || '',
        });
      };

      const phaseHandler = (payload: StreamPhasePayload) => {
        if (!isMounted || !payload || !visibleRef.current) return;
        setPhase(payload.phase || 'listening');
        if (payload.phase === 'done') {
          hideHandler();
        }
      };

      const levelHandler = (payload: { level?: number } | number | number[]) => {
        if (!isMounted || !visibleRef.current) return;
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
        ['stt://overlay-hide', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
        ['overlay-hide', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
        ['stt://recording-ready', () => readyHandler()],
        ['recording-ready', () => readyHandler()],
        ['stt://dictation-stopped', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
        ['dictation-stopped', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
        ['stt://dictation-cancelled', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
        ['dictation-cancelled', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
        ['cancelled', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
        ['stt://speech-error', (e: Event<unknown>) => hideHandler(e?.payload as OverlayHidePayload | undefined)],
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
      // while the IPC round-trip is in flight cannot be lost — and must WIN:
      // if any show/hide arrived meanwhile (`eventSeqRef` moved), or the
      // catch-up generation is not newer than the last hide, it is stale
      // (e.g. a hide/cancel landed while this round-trip was in flight) and
      // is dropped instead of resurrecting a finished dictation.
      try {
        const seqAtCatchup = eventSeqRef.current;
        const current = await invoke<{
          state: string;
          style?: string;
          position?: string;
          generation: number;
          origin?: string;
          message?: string;
        } | null>('stt_overlay_state');
        if (!isMounted || !current || eventSeqRef.current !== seqAtCatchup) return;
        if (current.generation > lastHideGenRef.current) {
          showHandler({
            state: current.state as OverlayState,
            style: current.style as OverlayShowPayload['style'],
            position: current.position as OverlayShowPayload['position'],
            generation: current.generation,
            origin: current.origin,
            message: current.message,
          });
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

  // Present reports: on every paint-affecting change (layout effect so the
  // rect is post-layout, pre-paint; the window stays hidden until the
  // backend clips+reveals for this generation, so the bare titled window
  // never flashes) and on every resize thereafter (transcript opens/grows,
  // top<->bottom) via ResizeObserver, coalesced to one report per frame.
  useLayoutEffect(() => {
    if (isVisible) reportPresent();
    // streamText/state/style/position all change the card geometry.
  }, [isVisible, state, style, position, streamText, phase]);

  useEffect(() => {
    if (!isVisible) return;
    const card = cardRef.current;
    if (!card || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(boundsRafRef.current);
      boundsRafRef.current = requestAnimationFrame(() => reportPresent());
    });
    observer.observe(card);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(boundsRafRef.current);
    };
  }, [isVisible]);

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
    visibleRef.current = false;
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

  const isError = state === 'error';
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
      <div ref={cardRef} className="overlay-card" data-open={panelOpen ? 'true' : 'false'}>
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
          {isError ? (
            <>
              <span
                className="overlay-status-text"
                data-testid="overlay-error-text"
                style={{ color: '#fca5a5', maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {errorMessage || 'Ошибка STT'}
              </span>
            </>
          ) : isWorking ? (
            <>
              <div className="overlay-spinner" data-testid="overlay-spinner" aria-hidden="true">
                <span className="overlay-work-bar" />
                <span className="overlay-work-bar" />
                <span className="overlay-work-bar" />
                <span className="overlay-work-bar" />
                <span className="overlay-work-bar" />
              </div>
              <span className="overlay-status-text overlay-status-shimmer" data-testid="overlay-status-text">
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

            {!isWorking && !isError && (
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
