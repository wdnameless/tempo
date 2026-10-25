// src/components/LiveAudioVisualizer.tsx
// Bar audio visualizer in the shape LiveKit's Agents UI uses (AgentAudioVisualizerBar):
// bars scale with the live microphone level and settle while the agent thinks or is silent.
//
// Deliberately not the LiveKit package. Its visualizer requires `@livekit/components-react`
// plus a real Room/AgentSession from WebRTC — a transport we do not run — and would pull a
// second design system into an app that already has one. The animation itself is the part
// worth copying, and it is ~60 lines.

import React, { useEffect, useRef, useState } from 'react';

export type VisualizerState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'reconnecting' | 'error';

export interface LiveAudioVisualizerProps {
  /** Microphone level 0..1, sampled by the caller. `null` while unknown. */
  level: number | null;
  state: VisualizerState;
  /** Bars to draw. LiveKit's default is 5; 7 reads better at this panel width. */
  barCount?: number;
  /** CSS height of the tallest bar, in pixels. */
  height?: number;
}

/**
 * Per-bar weights so the shape has a centre peak instead of a flat wall.
 * Symmetric on purpose: an asymmetric profile looks like a bug at rest.
 */
function barWeights(count: number): number[] {
  const weights: number[] = [];
  const mid = (count - 1) / 2;
  for (let i = 0; i < count; i += 1) {
    const distance = mid === 0 ? 0 : Math.abs(i - mid) / mid;
    weights.push(1 - 0.55 * distance);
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
  const weights = useRef(barWeights(barCount));

  useEffect(() => {
    weights.current = barWeights(barCount);
  }, [barCount]);

  // `thinking` and `connecting` have no audio to follow, but a still panel looks
  // dead. A slow travelling wave says "working" without faking a voice signal.
  useEffect(() => {
    const animated = state === 'thinking' || state === 'connecting' || state === 'reconnecting';
    if (!animated) return;
    const id = window.setInterval(() => setPhase((p) => (p + 1) % 24), 90);
    return () => window.clearInterval(id);
  }, [state]);

  const isSpeaking = state === 'speaking';
  const isListening = state === 'listening';
  const animated = state === 'thinking' || state === 'connecting' || state === 'reconnecting';
  const silenceFloor = isListening ? 0.14 : 0.08;

  return (
    <div
      data-testid="live-audio-visualizer"
      data-state={state}
      className="flex items-end justify-center gap-[3px]"
      style={{ height }}
      aria-hidden="true"
    >
      {weights.current.map((weight, i) => {
        let scale: number;
        if (animated) {
          // Travelling wave; the 0.35 floor keeps every bar visible at the trough.
          const wave = Math.sin((phase / 24) * Math.PI * 2 + i * 0.9);
          scale = 0.35 + 0.3 * (wave + 1) * 0.5;
        } else {
          const audio = level ?? 0;
          const driven = isSpeaking ? audio * 1.25 : audio;
          scale = silenceFloor + driven * 1.9 * weight;
        }
        const clamped = Math.max(0.08, Math.min(1, scale));
        return (
          <span
            key={i}
            className="rounded-full transition-[height,background-color] duration-100 ease-out"
            style={{
              width: 3,
              height: `${clamped * 100}%`,
              backgroundColor:
                isSpeaking ? 'var(--accent)' : isListening ? 'var(--accent)' : 'var(--text-muted)',
              opacity: animated ? 0.85 : isSpeaking || isListening ? 1 : 0.45,
            }}
          />
        );
      })}
    </div>
  );
};

export default LiveAudioVisualizer;
