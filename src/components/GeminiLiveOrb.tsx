// src/components/GeminiLiveOrb.tsx
// Dynamic Gemini-Live / Her-style fluid voice orb inspired by open-source
// references (gemini-live-avatar, her-voice-ui, orb-ui).
//
// Renders a multi-layer liquid plasma sphere on a single DPR-aware HTML5 canvas
// with an ambient blurred halo behind it. Reacts organically to real-time mic
// and agent audio levels, smoothly interpolating colors and motion across
// idle / connecting / listening / thinking / speaking / paused / error states.
// Zero external WebGL dependencies; respects `prefers-reduced-motion`.

import React, { useEffect, useRef } from 'react';

export type GeminiOrbState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'reconnecting'
  | 'paused'
  | 'error';

export interface GeminiLiveOrbProps {
  /** Smoothed audio amplitude 0..1 (agent level when speaking, mic level when listening). */
  level: number | null;
  state: GeminiOrbState;
  /** Orb canvas size in CSS pixels. */
  size?: number;
  /** Optional click handler to make the orb interactive. */
  onClick?: () => void;
  /** Optional ARIA label. */
  ariaLabel?: string;
  /** Optional test id. */
  testId?: string;
}

interface Palette {
  c1: [number, number, number];
  c2: [number, number, number];
  c3: [number, number, number];
  halo: string;
}

function getPalette(state: GeminiOrbState): Palette {
  switch (state) {
    case 'speaking':
      // Vibrant Gemini iridescent cyan -> azure -> violet glow
      return {
        c1: [56, 189, 248],   // sky-400
        c2: [99, 102, 241],   // indigo-500
        c3: [52, 211, 153],   // emerald-400
        halo: 'radial-gradient(circle, rgba(56,189,248,0.42) 0%, rgba(99,102,241,0.24) 48%, rgba(0,0,0,0) 74%)',
      };
    case 'listening':
      // Crisp Gemini blue-cyan aura responding to user voice
      return {
        c1: [59, 130, 246],   // blue-500
        c2: [34, 211, 238],   // cyan-400
        c3: [129, 140, 248],  // indigo-400
        halo: 'radial-gradient(circle, rgba(59,130,246,0.38) 0%, rgba(34,211,238,0.22) 50%, rgba(0,0,0,0) 74%)',
      };
    case 'thinking':
    case 'connecting':
    case 'reconnecting':
      // Orbiting violet-magenta-blue nebula while reasoning/executing
      return {
        c1: [168, 85, 247],   // purple-500
        c2: [96, 165, 250],   // blue-400
        c3: [236, 72, 153],   // pink-500
        halo: 'radial-gradient(circle, rgba(168,85,247,0.36) 0%, rgba(96,165,250,0.2) 50%, rgba(0,0,0,0) 74%)',
      };
    case 'paused':
      return {
        c1: [251, 191, 36],   // amber-400
        c2: [148, 163, 184],  // slate-400
        c3: [99, 102, 241],   // indigo-500
        halo: 'radial-gradient(circle, rgba(251,191,36,0.24) 0%, rgba(148,163,184,0.12) 50%, rgba(0,0,0,0) 74%)',
      };
    case 'error':
      return {
        c1: [248, 113, 113],
        c2: [239, 68, 68],
        c3: [251, 146, 60],
        halo: 'radial-gradient(circle, rgba(239,68,68,0.34) 0%, rgba(248,113,113,0.14) 50%, rgba(0,0,0,0) 74%)',
      };
    default:
      // Calm dark-glass breathing core
      return {
        c1: [100, 116, 139],
        c2: [71, 85, 105],
        c3: [99, 102, 241],
        halo: 'radial-gradient(circle, rgba(99,102,241,0.16) 0%, rgba(15,23,42,0.06) 55%, rgba(0,0,0,0) 75%)',
      };
  }
}

export const GeminiLiveOrb: React.FC<GeminiLiveOrbProps> = ({
  level,
  state,
  size = 44,
  onClick,
  ariaLabel,
  testId = 'agent-presence',
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef({ level, state });
  const smoothLevelRef = useRef(0);
  const smoothPaletteRef = useRef<{
    c1: [number, number, number];
    c2: [number, number, number];
    c3: [number, number, number];
  }>(getPalette(state));

  useEffect(() => {
    liveRef.current = { level, state };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    } else if (typeof ctx.scale === 'function') {
      ctx.scale(dpr, dpr);
    }

    const reduced =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    const lerpRgb = (
      cur: [number, number, number],
      target: [number, number, number],
      t: number,
    ): [number, number, number] => [
      cur[0] + (target[0] - cur[0]) * t,
      cur[1] + (target[1] - cur[1]) * t,
      cur[2] + (target[2] - cur[2]) * t,
    ];

    let raf = 0;
    let phase = 0;

    const drawFrame = () => {
      const { level: rawLevel, state: st } = liveRef.current;
      const targetLvl =
        rawLevel == null || Number.isNaN(rawLevel)
          ? 0
          : Math.max(0, Math.min(1, rawLevel));

      // Exponential smoothing so voice spikes feel liquid, never jittery
      smoothLevelRef.current += (targetLvl - smoothLevelRef.current) * 0.22;
      const lvl = smoothLevelRef.current;
      const active = st !== 'idle' && st !== 'error' && st !== 'paused';
      const speed =
        st === 'speaking'
          ? 0.068 + lvl * 0.085
          : st === 'thinking' || st === 'connecting' || st === 'reconnecting'
            ? 0.058
            : st === 'listening'
              ? 0.036 + lvl * 0.05
              : 0.016;
      phase += speed;

      const targetPal = getPalette(st);
      smoothPaletteRef.current = {
        c1: lerpRgb(smoothPaletteRef.current.c1, targetPal.c1, 0.1),
        c2: lerpRgb(smoothPaletteRef.current.c2, targetPal.c2, 0.1),
        c3: lerpRgb(smoothPaletteRef.current.c3, targetPal.c3, 0.1),
      };
      const pal = {
        c1: smoothPaletteRef.current.c1.map(Math.round) as [number, number, number],
        c2: smoothPaletteRef.current.c2.map(Math.round) as [number, number, number],
        c3: smoothPaletteRef.current.c3.map(Math.round) as [number, number, number],
      };
      const cx = size / 2;
      const cy = size / 2;
      const baseRadius = size * 0.34;
      const breath = !reduced ? Math.sin(phase * 1.4) * (size * (active ? 0.02 : 0.011)) : 0;
      const reactiveBoost = active ? lvl * size * (st === 'speaking' ? 0.1 : 0.07) : 0;
      const orbR = baseRadius + breath + reactiveBoost;

      ctx.clearRect(0, 0, size, size);

      // 0. Expanding voice-reactive sonar ripples
      if (active && !reduced && (st === 'speaking' || st === 'listening')) {
        const rippleProgress = (phase * 0.22) % 1;
        const secondProgress = (rippleProgress + 0.5) % 1;
        for (const p of [rippleProgress, secondProgress]) {
          const r = orbR + p * size * (0.14 + lvl * 0.08);
          const alpha = (1 - p) * (0.28 + lvl * 0.32);
          ctx.save?.();
          ctx.strokeStyle = `rgba(${pal.c1[0]},${pal.c1[1]},${pal.c1[2]},${alpha.toFixed(3)})`;
          ctx.lineWidth = Math.max(1, size * 0.018 * (1 - p * 0.5));
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore?.();
        }
      }

      // 1. Soft outer Gemini aura
      const auraR = orbR * (1.42 + (active ? lvl * 0.22 : 0));
      const auraGrad = ctx.createRadialGradient(cx, cy, orbR * 0.35, cx, cy, auraR);
      auraGrad.addColorStop(0, `rgba(${pal.c1[0]},${pal.c1[1]},${pal.c1[2]},${active ? 0.42 : 0.16})`);
      auraGrad.addColorStop(0.55, `rgba(${pal.c2[0]},${pal.c2[1]},${pal.c2[2]},${active ? 0.18 : 0.06})`);
      auraGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Clipped fluid plasma sphere (3 orbiting luminous lobes)
      ctx.save?.();
      ctx.beginPath();
      if (active && !reduced) {
        // Organic morphing boundary (Her / orb-ui harmonic contour)
        const steps = 48;
        const deformAmp =
          st === 'speaking'
            ? size * (0.014 + lvl * 0.042)
            : st === 'listening'
              ? size * (0.008 + lvl * 0.026)
              : size * 0.012;
        for (let i = 0; i <= steps; i += 1) {
          const theta = (i / steps) * Math.PI * 2;
          const wave =
            Math.sin(theta * 3 + phase * 1.8) * 0.55 +
            Math.cos(theta * 5 - phase * 1.3) * 0.3 +
            Math.sin(theta * 2 + phase * 0.9) * 0.15;
          const r = orbR + wave * deformAmp;
          const px = cx + Math.cos(theta) * r;
          const py = cy + Math.sin(theta) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath?.();
      } else {
        ctx.arc(cx, cy, orbR, 0, Math.PI * 2);
      }

      // Base translucent core fill
      const coreGrad = ctx.createRadialGradient(
        cx - orbR * 0.28,
        cy - orbR * 0.28,
        orbR * 0.08,
        cx,
        cy,
        orbR * 1.15,
      );
      coreGrad.addColorStop(0, `rgba(${pal.c2[0]},${pal.c2[1]},${pal.c2[2]},0.95)`);
      coreGrad.addColorStop(0.55, `rgba(${pal.c1[0]},${pal.c1[1]},${pal.c1[2]},0.88)`);
      coreGrad.addColorStop(1, `rgba(${pal.c3[0]},${pal.c3[1]},${pal.c3[2]},0.85)`);
      ctx.fillStyle = coreGrad;
      ctx.fill();
      ctx.clip?.();

      // Orbiting fluid plasma blobs blended with screen/lighter
      try {
        ctx.globalCompositeOperation = 'lighter';
      } catch {
        // Minimal test canvas mock without setter
      }
      const lobes: Array<{ color: [number, number, number]; ox: number; oy: number; r: number; a: number }> = [
        {
          color: pal.c1,
          ox: Math.cos(phase * 1.1) * orbR * 0.34,
          oy: Math.sin(phase * 1.3) * orbR * 0.34,
          r: orbR * (0.78 + lvl * 0.2),
          a: active ? 0.65 : 0.3,
        },
        {
          color: pal.c2,
          ox: Math.cos(-phase * 0.9 + 2.1) * orbR * 0.38,
          oy: Math.sin(-phase * 1.1 + 1.4) * orbR * 0.32,
          r: orbR * (0.72 + lvl * 0.18),
          a: active ? 0.62 : 0.28,
        },
        {
          color: pal.c3,
          ox: Math.cos(phase * 0.7 + 4.2) * orbR * 0.3,
          oy: Math.sin(phase * 1.5 + 3.1) * orbR * 0.36,
          r: orbR * (0.68 + lvl * 0.22),
          a: active ? 0.55 : 0.22,
        },
      ];
      for (const lobe of lobes) {
        const lg = ctx.createRadialGradient(
          cx + lobe.ox,
          cy + lobe.oy,
          0,
          cx + lobe.ox,
          cy + lobe.oy,
          lobe.r,
        );
        lg.addColorStop(0, `rgba(${lobe.color[0]},${lobe.color[1]},${lobe.color[2]},${lobe.a})`);
        lg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(cx + lobe.ox, cy + lobe.oy, lobe.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Specular glass highlight on upper-left quadrant
      try {
        ctx.globalCompositeOperation = 'source-over';
      } catch {
        // Minimal test canvas mock without setter
      }
      const specGrad = ctx.createRadialGradient(
        cx - orbR * 0.34,
        cy - orbR * 0.34,
        0,
        cx - orbR * 0.22,
        cy - orbR * 0.22,
        orbR * 0.68,
      );
      specGrad.addColorStop(0, 'rgba(255,255,255,0.58)');
      specGrad.addColorStop(0.45, 'rgba(255,255,255,0.12)');
      specGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = specGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, orbR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore?.();

      // 3. Harmonic luminous rim rings + orbiting thinking particles
      if (active) {
        ctx.save?.();
        ctx.strokeStyle = `rgba(255,255,255,${0.26 + lvl * 0.48})`;
        ctx.lineWidth = Math.max(1, size * 0.028);
        ctx.beginPath();
        const ringR = orbR + size * 0.045 + lvl * size * 0.032;
        ctx.arc(cx, cy, ringR, phase * 0.85, phase * 0.85 + Math.PI * (1.25 + lvl * 0.75));
        ctx.stroke();

        // Counter-rotating secondary arc
        ctx.strokeStyle = `rgba(${pal.c2[0]},${pal.c2[1]},${pal.c2[2]},${0.32 + lvl * 0.35})`;
        ctx.lineWidth = Math.max(1, size * 0.018);
        ctx.beginPath();
        ctx.arc(cx, cy, ringR + size * 0.028, -phase * 1.1, -phase * 1.1 + Math.PI * 0.85);
        ctx.stroke();

        // Orbiting luminous sparks while thinking / connecting
        if ((st === 'thinking' || st === 'connecting' || st === 'reconnecting') && !reduced) {
          for (let i = 0; i < 3; i += 1) {
            const a = phase * 1.65 + (i * Math.PI * 2) / 3;
            const sr = orbR + size * 0.085;
            const sx = cx + Math.cos(a) * sr;
            const sy = cy + Math.sin(a) * sr;
            ctx.fillStyle = i === 0 ? 'rgba(255,255,255,0.92)' : `rgba(${pal.c3[0]},${pal.c3[1]},${pal.c3[2]},0.85)`;
            ctx.beginPath();
            ctx.arc(sx, sy, Math.max(1.4, size * 0.026), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore?.();
      }
    };

    drawFrame();

    if (!reduced) {
      const loop = () => {
        const st = liveRef.current.state;
        if (st === 'idle' || st === 'error' || st === 'paused') return;
        drawFrame();
        raf = requestAnimationFrame(loop);
      };
      const st = liveRef.current.state;
      if (st !== 'idle' && st !== 'error' && st !== 'paused') {
        raf = requestAnimationFrame(loop);
      }
    }

    return () => cancelAnimationFrame(raf);
  }, [size, state]);

  const palette = getPalette(state);
  const active = state !== 'idle' && state !== 'error' && state !== 'paused';

  const canvasEl = (
    <canvas
      ref={canvasRef}
      data-testid={testId}
      data-state={state}
      width={size}
      height={size}
      style={{ width: size, height: size, position: 'relative', zIndex: 1 }}
      role="img"
      aria-label={ariaLabel ?? `agent ${state}`}
    />
  );

  const inner = (
    <span
      className="relative inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: -Math.round(size * 0.25),
          borderRadius: '9999px',
          background: palette.halo,
          filter: `blur(${Math.max(8, Math.round(size * 0.28))}px)`,
          opacity: active ? 0.95 : 0.45,
          transition: 'opacity 320ms ease, background 320ms ease',
          pointerEvents: 'none',
        }}
      />
      {canvasEl}
    </span>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel ?? `agent ${state}`}
        className="inline-flex items-center justify-center rounded-full cursor-pointer focus:outline-none hover:scale-105 active:scale-95 transition-transform"
      >
        {inner}
      </button>
    );
  }

  return inner;
};

export default GeminiLiveOrb;
