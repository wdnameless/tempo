import React, { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export interface AnnotateMarker {
  id: number;
  tagId?: string;
  kind: 'label' | 'box' | 'line' | 'circle' | 'arrow' | 'step' | 'card';
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  ttlMs: number;
  color?: string;
  stepNum?: number;
}

export interface CursorPulse {
  id: number;
  x: number;
  y: number;
  action: string;
  label?: string;
}

/** Computes clamped label pill position so markers never clip off screen edges. */
export function computeLabelPosition(
  x01k: number,
  y01k: number,
  viewportW: number,
  viewportH: number,
  pillW = 160,
  pillH = 34,
): { left: number; top: number; below: boolean } {
  const cx = (x01k * viewportW) / 1000;
  const cy = (y01k * viewportH) / 1000;
  const offset = 22;
  const below = cy < pillH + offset + 12 && cy < viewportH / 2;
  const left = Math.max(8, Math.min(cx - pillW / 2, viewportW - pillW - 8));
  const rawTop = below ? cy + offset : cy - offset - pillH;
  const top = Math.max(8, Math.min(rawTop, viewportH - pillH - 8));
  return { left, top, below };
}

export const AnnotateOverlay: React.FC = () => {
  const [markers, setMarkers] = useState<AnnotateMarker[]>([]);
  const [pulses, setPulses] = useState<CursorPulse[]>([]);
  const seqRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const unsubs: Array<() => void> = [];

    const clearAll = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setMarkers([]);
      setPulses([]);
      void getCurrentWindow().hide().catch(() => {});
    };

    void listen<Omit<AnnotateMarker, 'id'>>('live://annotate', (ev) => {
      if (!active || !ev.payload) return;
      const ttl = Math.max(1000, Math.min(30000, Number(ev.payload.ttlMs) || 7000));
      const next: AnnotateMarker = {
        id: ++seqRef.current,
        tagId: ev.payload.tagId,
        kind: ev.payload.kind,
        x: ev.payload.x,
        y: ev.payload.y,
        w: ev.payload.w || 0,
        h: ev.payload.h || 0,
        text: ev.payload.text || '',
        ttlMs: ttl,
        color: ev.payload.color,
        stepNum: ev.payload.stepNum,
      };
      setMarkers((prev) => {
        const filtered = next.tagId ? prev.filter((m) => m.tagId !== next.tagId) : prev;
        return [...filtered.slice(-7), next];
      });
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(clearAll, ttl);
    }).then((u) => {
      if (active) unsubs.push(u);
      else u();
    });

    void listen('live://annotate-clear', () => {
      if (active) clearAll();
    }).then((u) => {
      if (active) unsubs.push(u);
      else u();
    });

    void listen<{ x: number; y: number; action?: string; label?: string }>('live://cursor', (ev) => {
      if (!active || !ev.payload) return;
      const pulseId = ++seqRef.current;
      const pulse: CursorPulse = {
        id: pulseId,
        x: ev.payload.x,
        y: ev.payload.y,
        action: ev.payload.action || 'click',
        label: ev.payload.label?.trim() || undefined,
      };
      setPulses((prev) => [...prev.slice(-3), pulse]);
      window.setTimeout(() => {
        if (active) {
          setPulses((prev) => prev.filter((p) => p.id !== pulseId));
        }
      }, 850);
    }).then((u) => {
      if (active) unsubs.push(u);
      else u();
    });

    return () => {
      active = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      for (const u of unsubs) u();
    };
  }, []);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1920;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 1080;

  return (
    <div
      data-testid="live-annotate-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        userSelect: 'none',
        overflow: 'hidden',
      }}
    >
      <style>{`
        @keyframes tempoRipple {
          0% { transform: translate(-50%, -50%) scale(0.45); opacity: 0.95; }
          100% { transform: translate(-50%, -50%) scale(2.4); opacity: 0; }
        }
      `}</style>
      {pulses.map((p) => {
        const cx = (p.x * vw) / 1000;
        const cy = (p.y * vh) / 1000;
        const ringColor =
          p.action === 'move'
            ? '#38bdf8'
            : p.action === 'right_click'
              ? '#a78bfa'
              : '#34d399';
        const pillText =
          p.label ||
          (p.action === 'double_click'
            ? 'Двойной клик'
            : p.action === 'right_click'
              ? 'ПКМ'
              : p.action === 'click'
                ? 'Клик'
                : '');
        return (
          <React.Fragment key={`pulse-${p.id}`}>
            {p.action === 'target' && (
              <div aria-hidden style={{
                position: 'fixed', left: cx - 22, top: cy - 18, width: 44, height: 36,
                border: `2px solid ${ringColor}`, borderRadius: 9, boxShadow: '0 0 0 1px #10131880',
              }}>
                <svg width="20" height="24" viewBox="0 0 20 24" style={{ position: 'absolute', top: 16, left: 20 }}>
                  <path d="M1 1L18 14L10 15L6 22Z" fill={ringColor} stroke="#11252a" strokeWidth="1.5" />
                </svg>
              </div>
            )}
            <div
              style={{
                position: 'fixed',
                left: cx,
                top: cy,
                width: 24,
                height: 24,
                borderRadius: '9999px',
                border: `2.5px solid ${ringColor}`,
                background: p.action === 'move' ? 'rgba(56, 189, 248, 0.14)' : 'rgba(52, 211, 153, 0.22)',
                boxShadow: `0 0 14px ${ringColor}`,
                animation: 'tempoRipple 700ms cubic-bezier(0.22, 1, 0.36, 1) forwards',
              }}
            />
            {pillText && (
              <div
                style={{
                  position: 'fixed',
                  left: Math.min(vw - 140, Math.max(8, cx + 14)),
                  top: Math.max(8, cy - 26),
                  padding: '3px 8px',
                  borderRadius: 999,
                  background: 'rgba(12, 16, 24, 0.9)',
                  border: `1px solid ${ringColor}`,
                  color: '#f8fafc',
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: '0.01em',
                  whiteSpace: 'nowrap',
                  boxShadow: '0 4px 12px rgba(0, 0, 0, 0.45)',
                }}
              >
                {pillText}
              </div>
            )}
          </React.Fragment>
        );
      })}
      {markers.map((m) => {
        if (m.kind === 'label') {
          const cx = (m.x * vw) / 1000;
          const cy = (m.y * vh) / 1000;
          const pill = computeLabelPosition(m.x, m.y, vw, vh);
          return (
            <React.Fragment key={m.id}>
              <div
                style={{
                  position: 'fixed',
                  left: cx - 7,
                  top: cy - 7,
                  width: 14,
                  height: 14,
                  borderRadius: '9999px',
                  background: '#2563eb',
                  border: '2px solid #ffffff',
                  boxShadow: '0 0 0 4px rgba(37, 99, 235, 0.35), 0 4px 12px rgba(0,0,0,0.4)',
                }}
              />
              <div
                style={{
                  position: 'fixed',
                  left: pill.left,
                  top: pill.top,
                  maxWidth: 280,
                  padding: '6px 12px',
                  borderRadius: 10,
                  background: 'rgba(15, 23, 42, 0.92)',
                  color: '#f8fafc',
                  border: '1px solid rgba(59, 130, 246, 0.85)',
                  fontFamily: 'Inter, system-ui, sans-serif',
                  fontSize: 13,
                  fontWeight: 600,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {m.text}
              </div>
            </React.Fragment>
          );
        }

        if (m.kind === 'box') {
          return (
            <div
              key={m.id}
              style={{
                position: 'fixed',
                left: `${m.x / 10}vw`,
                top: `${m.y / 10}vh`,
                width: `${m.w / 10}vw`,
                height: `${m.h / 10}vh`,
                border: '3px solid #3b82f6',
                borderRadius: 10,
                background: 'rgba(59, 130, 246, 0.12)',
                boxShadow: '0 0 0 1px rgba(255,255,255,0.4), 0 8px 24px rgba(37,99,235,0.35)',
              }}
            >
              {m.text && (
                <span
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: -30,
                    padding: '3px 9px',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.92)',
                    color: '#f8fafc',
                    fontFamily: 'Inter, system-ui, sans-serif',
                    fontSize: 12,
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {m.text}
                </span>
              )}
            </div>
          );
        }

        if (m.kind === 'circle') {
          const accent = m.color || '#3b82f6';
          return (
            <div
              key={m.id}
              style={{
                position: 'fixed',
                left: `${m.x / 10}vw`,
                top: `${m.y / 10}vh`,
                width: `${m.w / 10}vw`,
                height: `${m.h / 10}vh`,
                border: `3px solid ${accent}`,
                borderRadius: '9999px',
                background: 'rgba(59, 130, 246, 0.10)',
                boxShadow: '0 0 0 1px rgba(255,255,255,0.4), 0 8px 24px rgba(37,99,235,0.35)',
              }}
            >
              {m.text && (
                <span
                  style={{
                    position: 'absolute',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    top: -30,
                    padding: '3px 9px',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.92)',
                    color: '#f8fafc',
                    fontFamily: 'Inter, system-ui, sans-serif',
                    fontSize: 12,
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {m.text}
                </span>
              )}
            </div>
          );
        }

        if (m.kind === 'step') {
          const cx = (m.x * vw) / 1000;
          const cy = (m.y * vh) / 1000;
          const accent = m.color || '#2563eb';
          const num = m.stepNum ?? (parseInt(m.text, 10) || 1);
          return (
            <React.Fragment key={m.id}>
              <div
                style={{
                  position: 'fixed',
                  left: cx - 15,
                  top: cy - 15,
                  width: 30,
                  height: 30,
                  borderRadius: '9999px',
                  background: accent,
                  border: '2.5px solid #ffffff',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: 'Inter, system-ui, sans-serif',
                  fontSize: 14,
                  fontWeight: 700,
                  boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
                }}
              >
                {num}
              </div>
              {m.text && Number.isNaN(Number(m.text.trim())) && (
                <div
                  style={{
                    position: 'fixed',
                    left: Math.min(vw - 240, Math.max(8, cx + 20)),
                    top: Math.max(8, cy - 15),
                    maxWidth: 230,
                    padding: '5px 10px',
                    borderRadius: 9,
                    background: 'rgba(15, 23, 42, 0.92)',
                    border: `1px solid ${accent}`,
                    color: '#f8fafc',
                    fontFamily: 'Inter, system-ui, sans-serif',
                    fontSize: 12,
                    fontWeight: 600,
                    boxShadow: '0 8px 20px rgba(0,0,0,0.45)',
                  }}
                >
                  {m.text}
                </div>
              )}
            </React.Fragment>
          );
        }

        if (m.kind === 'card') {
          const cx = (m.x * vw) / 1000;
          const cy = (m.y * vh) / 1000;
          const accent = m.color || 'rgba(59, 130, 246, 0.85)';
          return (
            <div
              key={m.id}
              style={{
                position: 'fixed',
                left: Math.min(vw - 340, Math.max(12, cx)),
                top: Math.min(vh - 140, Math.max(12, cy)),
                maxWidth: 320,
                padding: '10px 14px',
                borderRadius: 14,
                background: 'rgba(15, 23, 42, 0.94)',
                border: `1px solid ${accent}`,
                color: '#f8fafc',
                fontFamily: 'Inter, system-ui, sans-serif',
                fontSize: 13,
                lineHeight: 1.45,
                whiteSpace: 'pre-wrap',
                boxShadow: '0 12px 32px rgba(0,0,0,0.55)',
              }}
            >
              {m.text}
            </div>
          );
        }

        const isArrow = m.kind === 'arrow';
        const strokeColor = m.color || '#3b82f6';
        const markerId = `tempo-arrowhead-${m.id}`;
        return (
          <div
            key={m.id}
            style={{
              position: 'fixed',
              left: `${m.x / 10}vw`,
              top: `${m.y / 10}vh`,
              width: `${Math.max(m.w, 1) / 10}vw`,
              height: `${Math.max(m.h, 1) / 10}vh`,
            }}
          >
            <svg width="100%" height="100%" style={{ overflow: 'visible' }}>
              {isArrow && (
                <defs>
                  <marker
                    id={markerId}
                    markerWidth="10"
                    markerHeight="7"
                    refX="9"
                    refY="3.5"
                    orient="auto"
                  >
                    <polygon points="0 0, 10 3.5, 0 7" fill={strokeColor} />
                  </marker>
                </defs>
              )}
              <line
                x1="0"
                y1="0"
                x2="100%"
                y2="100%"
                stroke={strokeColor}
                strokeWidth="4"
                strokeLinecap="round"
                markerEnd={isArrow ? `url(#${markerId})` : undefined}
              />
            </svg>
            {m.text && (
              <span
                style={{
                  position: 'absolute',
                  left: 4,
                  top: -28,
                  padding: '3px 9px',
                  borderRadius: 8,
                  background: 'rgba(15, 23, 42, 0.92)',
                  color: '#f8fafc',
                  fontFamily: 'Inter, system-ui, sans-serif',
                  fontSize: 12,
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                }}
              >
                {m.text}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default AnnotateOverlay;
