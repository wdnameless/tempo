import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface Caption {
  seq: number;
  text: string;
  finished: boolean;
}

export function LiveCaptions() {
  const [line, setLine] = useState<Caption | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    let last = 0;
    let cleared = false;
    const accept = (next: Caption | null) => {
      if (!alive || !next || next.seq <= last) return;
      last = next.seq;
      setLine(next);
    };
    const subscriptions = [
      listen<Caption>('live://caption', (event) => accept(event.payload)),
      listen('live://caption-unavailable', () => {
        if (alive) setLine({ seq: 0, text: 'Модель не прислала текст ответа', finished: true });
      }),
      listen('live://captions-clear', () => {
        cleared = true;
        if (alive) setLine(null);
      }),
    ];
    void Promise.all(subscriptions).then(async () => {
      const snapshot = await invoke<Caption | null>('live_caption_snapshot');
      if (!cleared) accept(snapshot);
    });
    return () => {
      alive = false;
      for (const subscription of subscriptions) void subscription.then((off) => off());
    };
  }, []);

  useEffect(() => {
    if (!line) return;
    const area = viewport.current;
    if (area) area.scrollTop = area.scrollHeight;
    let frame = requestAnimationFrame(() => {
      if (line.seq) frame = requestAnimationFrame(() => void invoke('live_caption_rendered', { seq: line.seq }));
    });
    const timeout = line.finished
      ? window.setTimeout(() => setLine(null), Math.min(20000, Math.max(4500, line.text.length * 65)))
      : undefined;
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }, [line]);

  if (!line) return null;
  return (
    <div
      style={{
        position: 'fixed',
        inset: '0 12px 8px',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'end',
        pointerEvents: 'none',
      }}
    >
      <div
        role="status"
        style={{
          background: '#09090b',
          color: '#f4f4f5',
          borderRadius: 16,
          padding: '8px 15px',
          border: 'none',
          boxShadow: '0 4px 14px rgba(0, 0, 0, 0.42)',
          maxWidth: 460,
          minWidth: 0,
        }}
      >
        <div
          ref={viewport}
          style={{
            maxHeight: '3.2em',
            font: '500 14px/1.45 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            overflow: 'hidden',
            textAlign: 'center',
            overflowWrap: 'anywhere',
            whiteSpace: 'pre-line',
          }}
        >
          {line.text}
        </div>
      </div>
    </div>
  );
}
