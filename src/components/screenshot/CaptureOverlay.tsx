import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Layers,
  X,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { isTauri } from '../../services/platform';
import {
  captureSource,
  listSources,
  type CaptureSource,
  type shotRect,
} from '../../services/screenshots';
import { SourcePicker } from './SourcePicker';
import { AnnotateEditor } from './AnnotateEditor';

export interface CaptureOverlayProps {
  onClose?: () => void;
}

export const CaptureOverlay: React.FC<CaptureOverlayProps> = ({ onClose }) => {
  const [startPos, setStartPos] = useState<{ x: number; y: number } | null>(null);
  const [currentPos, setCurrentPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [showPicker, setShowPicker] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasPermissionError, setHasPermissionError] = useState(false);

  const [capturedPng, setCapturedPng] = useState<Uint8Array | null>(null);

  const overlayRef = useRef<HTMLDivElement>(null);

  // Load available sources on mount
  useEffect(() => {
    let active = true;
    void listSources().then((res) => {
      if (active) setSources(res);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleClose = useCallback(async () => {
    if (isTauri()) {
      try {
        await getCurrentWindow().hide();
      } catch {
        // fallback
      }
    }
    setCapturedPng(null);
    onClose?.();
  }, [onClose]);

  // Esc key closes overlay or picker
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showPicker) {
          setShowPicker(false);
        } else if (!capturedPng) {
          void handleClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showPicker, capturedPng, handleClose]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (capturedPng || showPicker) return;
    if (e.button !== 0) return; // Left click only

    setStartPos({ x: e.clientX, y: e.clientY });
    setCurrentPos({ x: e.clientX, y: e.clientY });
    setIsDragging(true);
    setError(null);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging || !startPos) return;
    setCurrentPos({ x: e.clientX, y: e.clientY });
  };

  const handleMouseUp = async (e: React.MouseEvent) => {
    if (!isDragging || !startPos) return;
    setIsDragging(false);

    const x = Math.min(startPos.x, e.clientX);
    const y = Math.min(startPos.y, e.clientY);
    const w = Math.abs(e.clientX - startPos.x);
    const h = Math.abs(e.clientY - startPos.y);

    setStartPos(null);
    setCurrentPos(null);

    // Discard tiny accidental clicks
    if (w < 6 || h < 6) {
      return;
    }

    setLoading(true);
    setError(null);

    let winX = 0;
    let winY = 0;
    let scale = 1;

    if (isTauri()) {
      try {
        const win = getCurrentWindow();
        const pos = await win.outerPosition();
        scale = await win.scaleFactor().catch(() => 1);
        const logicalPos =
          typeof pos.toLogical === 'function'
            ? pos.toLogical(scale)
            : { x: pos.x / (scale || 1), y: pos.y / (scale || 1) };
        winX = logicalPos.x;
        winY = logicalPos.y;
      } catch {
        // outside tauri
      }
    }

    const adjustedRect: shotRect = {
      x: Math.round((x + winX) * scale),
      y: Math.round((y + winY) * scale),
      w: Math.round(w * scale),
      h: Math.round(h * scale),
    };

    try {
      if (isTauri()) {
        try {
          await getCurrentWindow().hide();
          await new Promise((r) => setTimeout(r, 80));
        } catch {
          // ignored outside Tauri
        }
      }
      // Source 0 corresponds to region / primary screen capture
      const png = await captureSource(0, adjustedRect);
      setCapturedPng(png);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/permission|access|denied|tcc/i.test(msg)) {
        setHasPermissionError(true);
      }
      setError(msg || 'Не удалось захватить выделенную область');
    } finally {
      if (isTauri()) {
        try {
          await getCurrentWindow().show();
          await getCurrentWindow().setFocus();
        } catch {
          // ignored outside Tauri
        }
      }
      setLoading(false);
    }
  };

  const handleSelectSource = async (source: CaptureSource) => {
    setShowPicker(false);
    setLoading(true);
    setError(null);

    try {
      if (isTauri()) {
        try {
          await getCurrentWindow().hide();
          await new Promise((r) => setTimeout(r, 80));
        } catch {
          // ignored outside Tauri
        }
      }
      const png = await captureSource(source.id);
      setCapturedPng(png);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/permission|access|denied|tcc/i.test(msg)) {
        setHasPermissionError(true);
      }
      setError(msg || 'Ошибка захвата источника');
    } finally {
      if (isTauri()) {
        try {
          await getCurrentWindow().show();
          await getCurrentWindow().setFocus();
        } catch {
          // ignored outside Tauri
        }
      }
      setLoading(false);
    }
  };

  // If screenshot captured, render AnnotateEditor
  if (capturedPng) {
    return (
      <AnnotateEditor
        png={capturedPng}
        onDone={handleClose}
        onCancel={handleClose}
      />
    );
  }

  // Active drag selection rect
  const selectionRect =
    startPos && currentPos
      ? {
          x: Math.min(startPos.x, currentPos.x),
          y: Math.min(startPos.y, currentPos.y),
          w: Math.abs(currentPos.x - startPos.x),
          h: Math.abs(currentPos.y - startPos.y),
        }
      : null;

  return (
    <div
      ref={overlayRef}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      className="fixed inset-0 z-50 select-none cursor-crosshair overflow-hidden bg-black/50"
    >
      {/* Top HUD instructions bar */}
      <div
        className="absolute top-5 left-1/2 -translate-x-1/2 flex items-center space-x-3 px-4 py-2 bg-neutral-900/90 border border-white/10 rounded-full shadow-2xl backdrop-blur-md pointer-events-auto"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <span className="text-xs text-neutral-300 font-medium">
          Выделите область мышью или выберите источник
        </span>

        <button
          type="button"
          onClick={() => setShowPicker(!showPicker)}
          className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 text-xs text-white transition-all font-medium"
        >
          <Layers size={13} />
          <span>Источники</span>
        </button>

        <button
          type="button"
          onClick={() => void handleClose()}
          title="Отмена (Esc)"
          aria-label="Отмена"
          className="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"
        >
          <X size={14} />
        </button>
      </div>

      {/* Source picker dialog */}
      {showPicker && (
        <div
          className="absolute top-20 left-1/2 -translate-x-1/2 z-50 pointer-events-auto"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <SourcePicker
            sources={sources}
            onSelect={(src) => void handleSelectSource(src)}
            onClose={() => setShowPicker(false)}
            hasPermissionError={hasPermissionError}
          />
        </div>
      )}

      {/* Loading indicator */}
      {loading && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/40 backdrop-blur-xs z-50">
          <Loader2 size={36} className="text-amber-400 animate-spin mb-3" />
          <span className="text-sm font-semibold text-white">Захват экрана...</span>
        </div>
      )}

      {/* Error / macOS guidance notification */}
      {error && !loading && (
        <div
          className="absolute bottom-10 left-1/2 -translate-x-1/2 px-4 py-3 bg-red-950/90 border border-red-500/40 rounded-xl shadow-2xl text-white text-xs flex items-center space-x-3 pointer-events-auto"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <AlertCircle size={18} className="text-red-400 shrink-0" />
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Dragged Selection Box */}
      {selectionRect && (
        <div
          style={{
            left: selectionRect.x,
            top: selectionRect.y,
            width: selectionRect.w,
            height: selectionRect.h,
          }}
          className="absolute border-2 border-amber-400 bg-amber-400/5 shadow-[0_0_0_9999px_rgba(0,0,0,0.5)] pointer-events-none"
        >
          {/* Dimension badge */}
          <div className="absolute -top-6 left-0 px-2 py-0.5 bg-neutral-900 border border-amber-400/50 rounded text-[10px] font-mono font-bold text-amber-300">
            {selectionRect.w} × {selectionRect.h}
          </div>
        </div>
      )}
    </div>
  );
};
