// src/components/AgentPresence.tsx
// Strict agent mark for the Gemini Live panel: a centre core plus three
// concentric rings on SVG, breathing with the agent's real output level.
//
// Dynamics are adapted from the two researched implementations:
// - tinyhumansai/openhuman (`amplitudeLipsync.ts`): asymmetric attack/release
//   smoothing lives in Rust (`Playback::fold_level`, 0.55/0.18); this component
//   only presents the already-smoothed 8 fps tick via CSS transitions.
// - livekit/components-js (`useBarAnimator.ts`): per-state cadence — listening
//   centre-pulse 500 ms, thinking fast pulse 150 ms, connecting symmetric
//   sweep — translated from bars to ring radius/opacity.
//
// Deliberately rAF-free and dependency-free: no Rive, no LiveKit package, no
// canvas. `prefers-reduced-motion` freezes the rings at rest.

import React, { useEffect, useState } from 'react';

export type AgentPresenceState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'reconnecting'
  | 'error';

export interface AgentPresenceProps {
  /** Smoothed agent output level 0..1. `null` while unknown. */
  level: number | null;
  state: AgentPresenceState;
  /** SVG box size in pixels. */
  size?: number;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

export const AgentPresence: React.FC<AgentPresenceProps> = ({ level, state, size = 72 }) => {
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState(0);
  const lvl = level == null || Number.isNaN(level) ? 0 : Math.max(0, Math.min(1, level));

  // State sequencer, LiveKit-style: states without audio still move, each on
  // its own cadence, so "thinking" never looks like "frozen".
  useEffect(() => {
    if (reduced || state === 'idle' || state === 'error' || state === 'speaking') return;
    const cadence = state === 'thinking' ? 150 : state === 'listening' ? 500 : 400;
    const id = window.setInterval(() => setPhase((p) => p + 1), cadence);
    return () => window.clearInterval(id);
  }, [state, reduced]);

  const c = size / 2;
  const speaking = state === 'speaking' && !reduced;
  // Ring radii: rest geometry plus the live level on top. The outer ring moves
  // most, the inner least — expansion reads as volume, not as vibration.
  const spread = speaking ? lvl : 0;
  const pulse = !speaking && !reduced && state !== 'idle' && state !== 'error' ? 0.5 + 0.5 * Math.sin(phase) : 0;
  const radii = [0.32, 0.44, 0.56].map((base, i) => {
    const k = (i + 1) / 3;
    if (reduced || state === 'idle' || state === 'error') return base * size;
    if (speaking) return (base + spread * 0.1 * k) * size;
    if (state === 'connecting' || state === 'reconnecting') {
      // Symmetric sweep: rings take turns, inwards then outwards.
      const on = (phase + i) % 6 < 3 ? 1 : 0.4;
      return (base + 0.02 * on * k) * size;
    }
    return (base + 0.03 * pulse * k) * size;
  });
  const color =
    state === 'error'
      ? 'var(--danger)'
      : state === 'speaking'
        ? '#34d399'
        : state === 'listening'
          ? 'var(--accent)'
          : state === 'thinking' || state === 'connecting' || state === 'reconnecting'
            ? '#fbbf24'
            : 'var(--text-muted)';

  return (
    <svg
      data-testid="agent-presence"
      data-state={state}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={`agent ${state}`}
    >
      {radii.map((r, i) => (
        <circle
          key={i}
          cx={c}
          cy={c}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={i === 2 ? 1 : 1.5}
          opacity={state === 'idle' || state === 'error' ? 0.25 : 0.85 - i * 0.2}
          style={{ transition: speaking ? 'r 120ms linear, opacity 200ms' : 'r 300ms ease, opacity 300ms' }}
        />
      ))}
      <circle cx={c} cy={c} r={size * (speaking ? 0.09 + lvl * 0.04 : 0.09)} fill={color} opacity={0.95} />
    </svg>
  );
};

export default AgentPresence;
