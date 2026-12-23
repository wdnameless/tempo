// src/components/LiveAudioVisualizer.tsx
// Bar audio visualizer that flows organically across connecting, thinking,
// listening, and speaking states — reacting sharply to live mic/agent audio
// while keeping a subtle liquid pulse between words so the bar never looks dead.

import React, { useEffect, useMemo, useState } from 'react';

export type VisualizerState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'reconnecting'
  | 'paused'
  | 'error';

export interface LiveAudioVisualizerProps {
  /** Microphone/agent level 0..1, sampled by the caller. `null` while unknown. */
  level: number | null;
  state: VisualizerState;
  /** Bars to draw. */
  barCount?: number;
  /** CSS height of the tallest bar, in pixels. */
  height?: number;
}

function barWeights(count: number): number[] {
  const weights: number[] = [];
  const mid = (count - 1) / 2;
  for (let i = 0; i < count; i += 1) {
    const distance = mid === 0 ? 0 : Math.abs(i - mid) / mid;
    weights.push(1 - 0.52 * distance);
  }
  return weights;
}

export const LiveAudioVisualizer: React.FC<LiveAudioVisualizerProps> = ({
  level,
  state,
  barCount = 7,
  height = 26,
}) => {
  const [phase, setPhase] = useState(0);
  const weights = useMemo(() => barWeights(barCount), [barCount]);

  const isSpeaking = state === 'speaking';
  const isListening = state === 'listening';
  const isThinkingLike = state === 'thinking' || state === 'connecting' || state === 'reconnecting';
  const isActive = isSpeaking || isListening || isThinkingLike;

  useEffect(() => {
    if (!isActive) return;
    const stepMs = isSpeaking ? 65 : isThinkingLike ? 80 : 105;
    const id = window.setInterval(() => setPhase((p) => (p + 1) % 36), stepMs);
    return () => window.clearInterval(id);
  }, [isActive, isSpeaking, isThinkingLike]);

  return (
    <div
      data-testid="live-audio-visualizer"
      data-state={state}
      className="flex items-end justify-center gap-[3px]"
      style={{ height }}
      aria-hidden="true"
    >
      {weights.map((weight, i) => {
        const wave = Math.sin((phase / 36) * Math.PI * 2 + i * 0.85);
        const normWave = (wave + 1) * 0.5;
        let scale: number;
        if (isThinkingLike) {
          scale = 0.3 + 0.42 * normWave * weight;
        } else if (isSpeaking || isListening) {
          const audio = Math.max(0, Math.min(1, level ?? 0));
          const ambient = (isSpeaking ? 0.22 : 0.14) + (isSpeaking ? 0.24 : 0.14) * normWave * weight;
          const driven = (isSpeaking ? audio * 1.45 : audio * 1.85) * weight;
          scale = ambient + driven;
        } else {
          scale = 0.1;
        }
        const clamped = Math.max(0.08, Math.min(1, scale));
        return (
          <span
            key={i}
            className="rounded-full transition-[height,background-color] duration-100 ease-out"
            style={{
              width: 3,
              height: `${clamped * 100}%`,
              backgroundColor: isSpeaking
                ? '#38bdf8'
                : isThinkingLike
                  ? '#a855f7'
                  : isListening
                    ? 'var(--accent)'
                    : 'var(--text-muted)',
              opacity: isActive ? 0.95 : 0.4,
            }}
          />
        );
      })}
    </div>
  );
};

export default LiveAudioVisualizer;
