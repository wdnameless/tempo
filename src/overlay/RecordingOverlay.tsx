// src/overlay/RecordingOverlay.tsx
// Handy-style STT floating overlay window with 9-bar waveform and live transcription panel.

import React, { useEffect, useRef, useState } from 'react';
import { listen, type Event } from '@tauri-apps/api/event';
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
}

export interface RecordingOverlayProps {
  initialVisible?: boolean;
  initialState?: OverlayState;
  initialStreamText?: StreamTextPayload;
}

const WAVE_BARS = 9;

export const RecordingOverlay: React.FC<RecordingOverlayProps> = ({
  initialVisible = false,
  initialState = 'recording',
  initialStreamText = { committed: '', tentative: '' },
}) => {
  const [isVisible, setIsVisible] = useState(initialVisible);
  const [state, setState] = useState<OverlayState>(initialState);
  const [phase, setPhase] = useState<string>('listening');
  const [streamText, setStreamText] = useState<StreamTextPayload>(initialStreamText);
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => Array(WAVE_BARS).fill(0));
  // Handy parity: capture starts arming; `recording-ready` (first hardware
  // chunk) flips it live. A stuck arming pill means no mic samples, not VAD.
  const [captureReady, setCaptureReady] = useState(true);
  const smoothedLevelsRef = useRef<number[]>(Array(WAVE_BARS).fill(0));
  const textEndRef = useRef<HTMLDivElement | null>(null);

  // Auto-scroll live panel to newest text
  useEffect(() => {
    if (state === 'streaming') {
      textEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [state, streamText]);

  // Elapsed timer while recording or streaming
  useEffect(() => {
    if (!isVisible || (state !== 'recording' && state !== 'streaming') || phase === 'finalizing') {
      return;
    }
    const interval = window.setInterval(() => setElapsed((prev) => prev + 1), 1000);
    return () => window.clearInterval(interval);
  }, [isVisible, state, phase]);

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
        setElapsed(0);
        setPhase('listening');
        setCaptureReady(false);
        smoothedLevelsRef.current = Array(WAVE_BARS).fill(0);
        setLevels(Array(WAVE_BARS).fill(0));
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
        smoothedLevelsRef.current = Array(WAVE_BARS).fill(0);
        setLevels(Array(WAVE_BARS).fill(0));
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

        const mid = (WAVE_BARS - 1) / 2;
        const nextSmoothed = smoothedLevelsRef.current.map((prev, i) => {
          const distFromCenter = Math.abs(i - mid) / mid;
          const envelope = Math.max(0.2, Math.cos(distFromCenter * (Math.PI / 2.2)));
          const harmonic = 1 + 0.15 * Math.sin(i * 1.8);
          const target = Math.max(0.06, normalized * envelope * harmonic);
          return prev * 0.65 + target * 0.35;
        });

        smoothedLevelsRef.current = nextSmoothed;
        setLevels(nextSmoothed);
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
    };

    void setup();

    return () => {
      isMounted = false;
      cleanups.forEach((u) => u());
    };
  }, []);

  if (!isVisible) {
    return null;
  }

  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;
  const formattedTimer = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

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

  return (
    <div
      className="overlay-stage"
      data-testid="recording-overlay"
      data-state={state}
      role="status"
    >
      <div className="overlay-card">
        {/* Live Panel: visible ONLY in streaming state */}
        {state === 'streaming' && (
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
                {levels.map((v, i) => (
                  <div
                    key={i}
                    data-testid="overlay-wave-bar"
                    data-index={i}
                    className="overlay-bar"
                    style={{
                      height: `${Math.max(3, Math.min(20, Math.round(3 + Math.pow(v, 0.75) * 17)))}px`,
                    }}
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
