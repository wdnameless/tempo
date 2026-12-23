// src/components/GeminiLiveOrb.tsx
// Dynamic Gemini-Live / Her-style fluid voice orb with unmistakable 60fps
// internal plasma currents, harmonic organic morphing, sonar ripples, and
// counter-rotating luminous orbital arcs. Zero external WebGL dependencies;
// respects `prefers-reduced-motion` and paints once at rest when idle.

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
  core: [number, number, number];
  c1: [number, number, number];
  c2: [number, number, number];
  c3: [number, number, number];
  halo: string;
}

function getPalette(state: GeminiOrbState): Palette {
  switch (state) {
    case 'speaking':
      return {
        core: [10, 22, 56],
        c1: [56, 189, 248],   // vivid sky-400
        c2: [129, 140, 248],  // electric indigo-400
        c3: [52, 211, 153],   // bright emerald-400
        halo: 'radial-gradient(circle, rgba(56,189,248,0.48) 0%, rgba(99,102,241,0.26) 48%, rgba(0,0,0,0) 74%)',
      };
    case 'listening':
      return {
        core: [12, 24, 54],
        c1: [59, 130, 246],   // blue-500
        c2: [34, 211, 238],   // crisp cyan-400
        c3: [167, 139, 250],  // violet-400
        halo: 'radial-gradient(circle, rgba(34,211,238,0.42) 0%, rgba(59,130,246,0.24) 50%, rgba(0,0,0,0) 74%)',
      };
    case 'thinking':
    case 'connecting':
    case 'reconnecting':
      return {
        core: [24, 14, 52],
        c1: [192, 132, 252],  // purple-400
        c2: [96, 165, 250],   // blue-400
        c3: [244, 114, 182],  // pink-400
        halo: 'radial-gradient(circle, rgba(168,85,247,0.44) 0%, rgba(236,72,153,0.22) 50%, rgba(0,0,0,0) 74%)',
      };
    case 'paused':
      return {
        core: [34, 28, 16],
        c1: [251, 191, 36],
        c2: [148, 163, 184],
        c3: [99, 102, 241],
        halo: 'radial-gradient(circle, rgba(251,191,36,0.24) 0%, rgba(148,163,184,0.12) 50%, rgba(0,0,0,0) 74%)',
      };
    case 'error':
      return {
        core: [46, 14, 18],
        c1: [248, 113, 113],
        c2: [239, 68, 68],
        c3: [251, 146, 60],
        halo: 'radial-gradient(circle, rgba(239,68,68,0.36) 0%, rgba(248,113,113,0.16) 50%, rgba(0,0,0,0) 74%)',
      };
    default:
      return {
        core: [18, 24, 42],
        c1: [100, 116, 139],
        c2: [71, 85, 105],
        c3: [99, 102, 241],
        halo: 'radial-gradient(circle, rgba(99,102,241,0.18) 0%, rgba(15,23,42,0.06) 55%, rgba(0,0,0,0) 75%)',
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
  const phaseRef = useRef(0);
  const smoothLevelRef = useRef(0);
  const smoothPaletteRef = useRef<{
    core: [number, number, number];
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

    const drawFrame = () => {
      const { level: rawLevel, state: st } = liveRef.current;
      const targetLvl =
        rawLevel == null || Number.isNaN(rawLevel)
          ? 0
          : Math.max(0, Math.min(1, rawLevel));

      smoothLevelRef.current += (targetLvl - smoothLevelRef.current) * 0.24;
      const lvl = smoothLevelRef.current;
      const active = st !== 'idle' && st !== 'error' && st !== 'paused';

      // Continuous noticeable motion even during quiet pauses while active
      const speed =
        st === 'speaking'
          ? 0.085 + lvl * 0.11
          : st === 'thinking' || st === 'connecting' || st === 'reconnecting'
            ? 0.078
            : st === 'listening'
              ? 0.055 + lvl * 0.075
              : 0.016;
      phaseRef.current += speed;
      const phase = phaseRef.current;

      const targetPal = getPalette(st);
      smoothPaletteRef.current = {
        core: lerpRgb(smoothPaletteRef.current.core, targetPal.core, 0.12),
        c1: lerpRgb(smoothPaletteRef.current.c1, targetPal.c1, 0.12),
        c2: lerpRgb(smoothPaletteRef.current.c2, targetPal.c2, 0.12),
        c3: lerpRgb(smoothPaletteRef.current.c3, targetPal.c3, 0.12),
      };
      const pal = {
        core: smoothPaletteRef.current.core.map(Math.round) as [number, number, number],
        c1: smoothPaletteRef.current.c1.map(Math.round) as [number, number, number],
        c2: smoothPaletteRef.current.c2.map(Math.round) as [number, number, number],
        c3: smoothPaletteRef.current.c3.map(Math.round) as [number, number, number],
      };

      const cx = size / 2;
      const cy = size / 2;
      const baseRadius = size * 0.33;
      const breath = !reduced && active
        ? Math.sin(phase * 1.45) * (size * 0.026) + Math.cos(phase * 0.8) * (size * 0.012)
        : 0;
      const reactiveBoost = active ? lvl * size * (st === 'speaking' ? 0.115 : 0.085) : 0;
      const orbR = Math.max(4, baseRadius + breath + reactiveBoost);

      ctx.clearRect(0, 0, size, size);

      // 0. Expanding voice-reactive sonar ripples
      if (active && !reduced) {
        const rippleSpeed = st === 'speaking' ? 0.28 : st === 'listening' ? 0.2 : 0.24;
        const p1 = (phase * rippleSpeed) % 1;
        const p2 = (p1 + 0.5) % 1;
        for (const p of [p1, p2]) {
          const r = orbR + p * size * (0.17 + lvl * 0.08);
          const alpha = (1 - p) * (0.34 + lvl * 0.36);
          ctx.save?.();
          ctx.strokeStyle = `rgba(${pal.c2[0]},${pal.c2[1]},${pal.c2[2]},${alpha.toFixed(3)})`;
          ctx.lineWidth = Math.max(1, size * 0.022 * (1 - p * 0.45));
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore?.();
        }
      }

      // 1. Soft outer Gemini aura
      const auraR = orbR * (1.46 + (active ? 0.08 + lvl * 0.22 : 0));
      const auraGrad = ctx.createRadialGradient(cx, cy, orbR * 0.35, cx, cy, auraR);
      auraGrad.addColorStop(0, `rgba(${pal.c1[0]},${pal.c1[1]},${pal.c1[2]},${active ? 0.48 : 0.16})`);
      auraGrad.addColorStop(0.55, `rgba(${pal.c2[0]},${pal.c2[1]},${pal.c2[2]},${active ? 0.22 : 0.06})`);
      auraGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Clipped fluid plasma sphere with high-contrast dark obsidian core + luminous currents
      ctx.save?.();
      ctx.beginPath();
      if (active && !reduced) {
        const steps = 56;
        const deformAmp =
          st === 'speaking'
            ? size * (0.024 + lvl * 0.055)
            : st === 'listening'
              ? size * (0.016 + lvl * 0.038)
              : size * 0.02;
        for (let i = 0; i <= steps; i += 1) {
          const theta = (i / steps) * Math.PI * 2;
          const wave =
            Math.sin(theta * 3 + phase * 2.1) * 0.52 +
            Math.cos(theta * 5 - phase * 1.55) * 0.3 +
            Math.sin(theta * 2 + phase * 1.1) * 0.18;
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

      // Deep dark-sapphire glass base so internal orbiting plasma ribbons pop with crisp contrast
      const coreGrad = ctx.createRadialGradient(
        cx - orbR * 0.22,
        cy - orbR * 0.22,
        orbR * 0.06,
        cx,
        cy,
        orbR * 1.12,
      );
      coreGrad.addColorStop(0, `rgba(${pal.c1[0]},${pal.c1[1]},${pal.c1[2]},0.78)`);
      coreGrad.addColorStop(0.45, `rgba(${pal.core[0]},${pal.core[1]},${pal.core[2]},0.95)`);
      coreGrad.addColorStop(1, `rgba(${pal.c3[0]},${pal.c3[1]},${pal.c3[2]},0.82)`);
      ctx.fillStyle = coreGrad;
      ctx.fill();
      ctx.clip?.();

      try {
        ctx.globalCompositeOperation = 'lighter';
      } catch {
        // Minimal test canvas mock without setter
      }

      // 3 distinct orbiting luminous plasma blobs with wider orbital radius for clear motion
      const lobes: Array<{ color: [number, number, number]; ox: number; oy: number; r: number; a: number }> = [
        {
          color: pal.c1,
          ox: Math.cos(phase * 1.35) * orbR * 0.46,
          oy: Math.sin(phase * 1.6) * orbR * 0.44,
          r: orbR * (0.64 + lvl * 0.22),
          a: active ? 0.85 : 0.35,
        },
        {
          color: pal.c2,
          ox: Math.cos(-phase * 1.15 + 2.1) * orbR * 0.48,
          oy: Math.sin(-phase * 1.35 + 1.3) * orbR * 0.42,
          r: orbR * (0.58 + lvl * 0.2),
          a: active ? 0.82 : 0.3,
        },
        {
          color: pal.c3,
          ox: Math.cos(phase * 0.95 + 4.2) * orbR * 0.42,
          oy: Math.sin(phase * 1.75 + 3.0) * orbR * 0.46,
          r: orbR * (0.54 + lvl * 0.24),
          a: active ? 0.78 : 0.26,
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
        lg.addColorStop(0.6, `rgba(${lobe.color[0]},${lobe.color[1]},${lobe.color[2]},${(lobe.a * 0.35).toFixed(2)})`);
        lg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.arc(cx + lobe.ox, cy + lobe.oy, lobe.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Sweeping internal luminous plasma ribbons (makes rotation unmistakable even on small orbs)
      if (active && !reduced) {
        for (let rIdx = 0; rIdx < 2; rIdx += 1) {
          const dir = rIdx === 0 ? 1 : -1;
          const a0 = phase * (1.45 + rIdx * 0.45) * dir + rIdx * 2.2;
          const col = rIdx === 0 ? pal.c2 : pal.c3;
          ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${(0.55 + lvl * 0.35).toFixed(2)})`;
          ctx.lineWidth = Math.max(1.5, orbR * (0.14 + lvl * 0.08));
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.arc(cx, cy, orbR * (0.58 - rIdx * 0.16), a0, a0 + Math.PI * (0.75 + lvl * 0.35));
          ctx.stroke();
        }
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
        orbR * 0.65,
      );
      specGrad.addColorStop(0, 'rgba(255,255,255,0.68)');
      specGrad.addColorStop(0.42, 'rgba(255,255,255,0.14)');
      specGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = specGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, orbR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore?.();

      // 3. Harmonic luminous rim rings + orbiting particles
      if (active) {
        ctx.save?.();
        ctx.strokeStyle = `rgba(255,255,255,${0.38 + lvl * 0.5})`;
        ctx.lineWidth = Math.max(1.2, size * 0.028);
        ctx.lineCap = 'round';
        ctx.beginPath();
        const ringR = orbR + size * 0.048 + lvl * size * 0.032;
        ctx.arc(cx, cy, ringR, phase * 1.15, phase * 1.15 + Math.PI * (1.15 + lvl * 0.65));
        ctx.stroke();

        // Counter-rotating secondary arc
        ctx.strokeStyle = `rgba(${pal.c2[0]},${pal.c2[1]},${pal.c2[2]},${0.45 + lvl * 0.4})`;
        ctx.lineWidth = Math.max(1, size * 0.02);
        ctx.beginPath();
        ctx.arc(cx, cy, ringR + size * 0.032, -phase * 1.4, -phase * 1.4 + Math.PI * 0.9);
        ctx.stroke();

        // Orbiting luminous sparks during active states (3 sparks for thinking/connecting, 2 for speaking)
        if (!reduced && (st === 'thinking' || st === 'connecting' || st === 'reconnecting' || st === 'speaking')) {
          const count = st === 'speaking' ? 2 : 3;
          for (let i = 0; i < count; i += 1) {
            const a = phase * 1.9 + (i * Math.PI * 2) / count;
            const sr = orbR + size * 0.088;
            const sx = cx + Math.cos(a) * sr;
            const sy = cy + Math.sin(a) * sr;
            ctx.fillStyle =
              i === 0 ? 'rgba(255,255,255,0.95)' : `rgba(${pal.c3[0]},${pal.c3[1]},${pal.c3[2]},0.9)`;
            ctx.beginPath();
            ctx.arc(sx, sy, Math.max(1.6, size * 0.028), 0, Math.PI * 2);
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
