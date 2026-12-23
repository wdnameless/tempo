// src/components/AgentPresence.tsx
// Stylish agent mark for the Gemini Live panel: a canvas waveform orb —
// radial bars around a glowing core, breathing with the agent's real output
// level. Same data contract as before (8 fps smoothed tick from
// `live_agent_level`), new presentation: the SVG rings read as a loading
// spinner, this reads as a voice.
//
// Render: single canvas, devicePixelRatio-aware, rAF loop that only redraws
// while live (idle/error paint one static frame). Bars use transform-free
// canvas fills — no layout, no DOM churn. `prefers-reduced-motion` paints the
// static frame and never starts the loop.

import React, { useEffect, useRef } from 'react';

export type AgentPresenceState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'reconnecting'
  | 'paused'
  | 'error';

export interface AgentPresenceProps {
  /** Smoothed agent output level 0..1. `null` while unknown. */
  level: number | null;
  state: AgentPresenceState;
  /** Canvas box size in CSS pixels. */
  size?: number;
}

const BAR_COUNT = 48;

function stateColor(state: AgentPresenceState): [number, number, number] {
  switch (state) {
    case 'speaking':
      return [52, 211, 153];
    case 'listening':
      return [96, 165, 250];
    case 'thinking':
    case 'connecting':
    case 'reconnecting':
      return [251, 191, 36];
    case 'paused':
      return [148, 163, 184];
    case 'error':
      return [248, 113, 113];
    default:
      return [113, 113, 122];
  }
}

export const AgentPresence: React.FC<AgentPresenceProps> = ({ level, state, size = 72 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef({ level, state });
  useEffect(() => {
    liveRef.current = { level, state };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.scale(dpr, dpr);

    const reduced =
      typeof window !== 'undefined' &&
      !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const c = size / 2;
    const baseR = size * 0.3;
    let raf = 0;
    let t = 0;

    const paint = () => {
      const { level: lv, state: st } = liveRef.current;
      const lvl = lv == null || Number.isNaN(lv) ? 0 : Math.max(0, Math.min(1, lv));
      const [r, g, b] = stateColor(st);
      const active = st !== 'idle' && st !== 'error' && st !== 'paused';
      t += 1;

      ctx.clearRect(0, 0, size, size);
      // Core glow.
      const coreR = size * (0.07 + (active ? lvl * 0.035 : 0));
      const glow = ctx.createRadialGradient(c, c, 0, c, c, coreR * 3);
      glow.addColorStop(0, `rgba(${r},${g},${b},0.9)`);
      glow.addColorStop(0.35, `rgba(${r},${g},${b},0.35)`);
      glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(c, c, coreR * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.beginPath();
      ctx.arc(c, c, coreR, 0, Math.PI * 2);
      ctx.fill();

      // Radial waveform bars. Speaking follows the live level; other live
      // states drift on a slow sine so "thinking" never looks frozen.
      for (let i = 0; i < BAR_COUNT; i += 1) {
        const angle = (i / BAR_COUNT) * Math.PI * 2;
        const wave =
          st === 'speaking'
            ? lvl * (0.55 + 0.45 * Math.sin(i * 0.7 + t * 0.35))
            : active
              ? 0.12 + 0.1 * Math.sin(i * 0.5 + t * (st === 'thinking' ? 0.25 : 0.12))
              : 0.06;
        const len = size * 0.02 + wave * size * 0.16;
        const x0 = c + Math.cos(angle) * baseR;
        const y0 = c + Math.sin(angle) * baseR;
        const x1 = c + Math.cos(angle) * (baseR + len);
        const y1 = c + Math.sin(angle) * (baseR + len);
        ctx.strokeStyle = `rgba(${r},${g},${b},${st === 'idle' || st === 'error' || st === 'paused' ? 0.25 : 0.85})`;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    };

    paint();
    if (!reduced) {
      const loop = () => {
        const st = liveRef.current.state;
        if (st === 'idle' || st === 'error' || st === 'paused') return;
        paint();
        raf = requestAnimationFrame(loop);
      };
      const st = liveRef.current.state;
      if (st !== 'idle' && st !== 'error' && st !== 'paused') raf = requestAnimationFrame(loop);
    }
    return () => cancelAnimationFrame(raf);
  }, [size, state]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="agent-presence"
      data-state={state}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      role="img"
      aria-label={`agent ${state}`}
    />
  );
};

export default AgentPresence;
