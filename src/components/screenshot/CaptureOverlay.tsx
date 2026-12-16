import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Layers,
  X,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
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

function isDedicatedOverlayWindow(): boolean {
  if (!isTauri()) return false;
  try {
    return getCurrentWindow().label === 'screenshot-overlay';
  } catch {
    return false;
  }
}

export const CaptureOverlay: React.FC<CaptureOverlayProps> = ({ onClose }) => {
  const [, setLangTick] = useState(0);
  useEffect(() => I18nService.subscribe(() => setLangTick((n) => n + 1)), []);

  // Sync language preference from backend SQLite in case CaptureOverlay runs in
  // the dedicated `screenshot-overlay` window where App.tsx has not hydrated StoreService.
  const syncLangFromBackend = useCallback(() => {
    if (!isTauri()) return;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<string | null>('db_pref_get', { key: 'tempo_lang' }))
      .then((raw) => {
        if (!raw) return;
        const clean = raw.replace(/^"|"$/g, '').trim().toLowerCase();
        if ((clean === 'en' || clean === 'ru') && clean !== I18nService.getLang()) {
          I18nService.setLang(clean);
        }
      })
      .catch(() => {});
  }, []);

  const isRu = I18nService.getLang() === 'ru';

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

  const refreshSources = useCallback(() => {
    void listSources().then((res) => setSources(res));
  }, []);

  // Load available sources and sync language on mount
  useEffect(() => {
    refreshSources();
    syncLangFromBackend();
  }, [refreshSources, syncLangFromBackend]);

  // Reset stale capture state whenever the persistent screenshot-overlay window is reopened
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen('tempo://screenshot/reset', () => {
          if (cancelled) return;
          setCapturedPng(null);
          setStartPos(null);
          setCurrentPos(null);
          setIsDragging(false);
          setShowPicker(false);
          setLoading(false);
          setError(null);
          setLangTick((n) => n + 1);
          syncLangFromBackend();
          refreshSources();
        }),
      )
      .then((u) => {
        if (cancelled) u();
        else unlisten = u;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refreshSources, syncLangFromBackend]);

  const handleClose = useCallback(async () => {
    setCapturedPng(null);
    setStartPos(null);
    setCurrentPos(null);
    setIsDragging(false);
    setLoading(false);
    setError(null);
    // Only hide the native window when running inside the dedicated fullscreen overlay;
    // never hide Tempo's main window on Escape/Cancel.
    if (isDedicatedOverlayWindow()) {
      try {
        await getCurrentWindow().hide();
      } catch {
        // fallback
      }
    }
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
    if (capturedPng || showPicker || loading) return;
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
    let scale = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

    if (isTauri()) {
      try {
        const win = getCurrentWindow();
        scale = await win.scaleFactor().catch(() => scale);
        const pos = await win.outerPosition();
        const logicalPos =
          typeof pos.toLogical === 'function'
            ? pos.toLogical(scale)
            : { x: pos.x / (scale || 1), y: pos.y / (scale || 1) };
        winX = logicalPos.x;
        winY = logicalPos.y;
      } catch {
        // outside tauri or unavailable
      }
    }

    const adjustedRect: shotRect = {
      x: Math.max(0, Math.round((x + winX) * scale)),
      y: Math.max(0, Math.round((y + winY) * scale)),
      w: Math.max(1, Math.round(w * scale)),
      h: Math.max(1, Math.round(h * scale)),
    };

    const dedicated = isDedicatedOverlayWindow();

    try {
      if (isTauri()) {
        // Let React remove the yellow selection box before hiding the window
        await new Promise((r) => window.requestAnimationFrame(() => r(undefined)));
        try {
          await getCurrentWindow().hide();
          await new Promise((r) => window.setTimeout(r, 120));
        } catch {
          // ignored outside Tauri
        }
      }
      // Source 0 corresponds to region / full virtual screen capture
      const png = await captureSource(0, adjustedRect);
      setCapturedPng(png);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/permission|access|denied|tcc/i.test(msg)) {
        setHasPermissionError(true);
      }
      setError(
        msg ||
          (isRu
            ? 'Не удалось захватить выделенную область'
            : 'Failed to capture the selected region'),
      );
    } finally {
      if (isTauri()) {
        try {
          await getCurrentWindow().show();
          await getCurrentWindow().setFocus();
          if (dedicated) {
            await getCurrentWindow().setAlwaysOnTop(true).catch(() => {});
          }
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
        await new Promise((r) => window.requestAnimationFrame(() => r(undefined)));
        try {
          await getCurrentWindow().hide();
          await new Promise((r) => window.setTimeout(r, 120));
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
      setError(
        msg || (isRu ? 'Ошибка захвата источника' : 'Failed to capture selected source'),
      );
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
          {isRu
            ? 'Выделите область мышью или выберите источник'
            : 'Drag to select a region or pick a source'}
        </span>

        <button
          type="button"
          onClick={() => setShowPicker(!showPicker)}
          className="flex items-center space-x-1.5 px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 text-xs text-white transition-all font-medium cursor-pointer"
        >
          <Layers size={13} />
          <span>{isRu ? 'Источники' : 'Sources'}</span>
        </button>

        <button
          type="button"
          onClick={() => void handleClose()}
          title={isRu ? 'Отмена (Esc)' : 'Cancel (Esc)'}
          aria-label={isRu ? 'Отмена' : 'Cancel'}
          className="p-1 rounded-full text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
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
          <span className="text-sm font-semibold text-white">
            {isRu ? 'Захват экрана...' : 'Capturing screen...'}
          </span>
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
            className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Rubber-band selection box */}
      {selectionRect && selectionRect.w > 2 && selectionRect.h > 2 && (
        <div
          style={{
            position: 'fixed',
            left: selectionRect.x,
            top: selectionRect.y,
            width: selectionRect.w,
            height: selectionRect.h,
            boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.45)',
          }}
          className="border-2 border-amber-400 bg-transparent pointer-events-none"
        >
          <div className="absolute -top-7 left-0 px-2 py-0.5 rounded bg-amber-400 text-black text-[11px] font-mono font-bold shadow-md whitespace-nowrap">
            {Math.round(selectionRect.w)} × {Math.round(selectionRect.h)}
          </div>
        </div>
      )}
    </div>
  );
};
