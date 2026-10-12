import React, { useState, useEffect } from 'react';
import { PenTool, Palette, AlertCircle, AlertTriangle, ExternalLink } from 'lucide-react';
import { resolveCanvas } from '../../../services/canvasEmbed';
import { readNoteFile } from '../../../services/vault';
import { I18nService } from '../../../services/i18n';

export interface CanvasEmbedProps {
  canvasId: string;
  relpath: string;
  notePath?: string | null;
  onOpen?: (canvasId: string) => void;
  className?: string;
}

type CanvasStatus = 'loading' | 'ready' | 'missing' | 'invalid' | 'corrupt';

export function CanvasEmbed({
  canvasId,
  relpath,
  notePath,
  onOpen,
  className,
}: CanvasEmbedProps): React.JSX.Element {
  const t = I18nService.t();
  const [status, setStatus] = useState<CanvasStatus>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [elementCount, setElementCount] = useState<number>(0);

  useEffect(() => {
    let isMounted = true;

    async function inspectCanvas() {
      try {
        const effectiveNote = notePath || '';
        let vaultPath: string;
        try {
          vaultPath = resolveCanvas(effectiveNote, relpath);
        } catch (err) {
          if (isMounted) {
            setStatus('invalid');
            setErrorMessage(err instanceof Error ? err.message : String(err));
          }
          return;
        }

        let content: string;
        try {
          content = await readNoteFile(vaultPath);
        } catch {
          if (isMounted) {
            setStatus('missing');
            setErrorMessage(`File not found: ${vaultPath}`);
          }
          return;
        }

        if (!content) {
          if (isMounted) {
            setStatus('missing');
            setErrorMessage(`File not found or empty: ${vaultPath}`);
          }
          return;
        }

        try {
          const parsed = JSON.parse(content);
          if (!parsed || parsed.type !== 'excalidraw') {
            if (isMounted) {
              setStatus('corrupt');
              setErrorMessage('File is not a valid Excalidraw document');
            }
            return;
          }
          if (isMounted) {
            setStatus('ready');
            setElementCount(Array.isArray(parsed.elements) ? parsed.elements.length : 0);
          }
        } catch {
          if (isMounted) {
            setStatus('corrupt');
            setErrorMessage('File contains invalid JSON');
          }
        }
      } catch (err) {
        if (isMounted) {
          setStatus('corrupt');
          setErrorMessage(String(err));
        }
      }
    }

    void inspectCanvas();
    return () => {
      isMounted = false;
    };
  }, [notePath, relpath]);

  const handleOpen = () => {
    if (onOpen) {
      onOpen(canvasId);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('tempo:open-canvas', {
          detail: { canvasId },
        })
      );
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpen();
    }
  };

  if (status === 'invalid') {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={handleOpen}
        onKeyDown={handleKeyDown}
        data-testid="canvas-embed-invalid"
        data-canvas-id={canvasId}
        className="my-3 flex items-center gap-3 p-3 rounded-xl border border-amber-500/30 bg-amber-950/20 text-amber-300 cursor-pointer hover:bg-amber-950/30 transition-colors"
        title={t.notes_canvas_invalid}
      >
        <AlertTriangle className="w-5 h-5 shrink-0 text-amber-400" />
        <div className="flex-1 min-w-0">
          <div className="text-xs font-semibold">{t.notes_canvas_invalid}</div>
          <div className="text-[11px] opacity-75 truncate">{errorMessage || relpath}</div>
        </div>
      </div>
    );
  }

  if (status === 'missing') {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={handleOpen}
        onKeyDown={handleKeyDown}
        data-testid="canvas-embed-missing"
        data-canvas-id={canvasId}
        className="my-3 flex items-center gap-3 p-3 rounded-xl border border-red-500/30 bg-red-950/20 text-red-300 cursor-pointer hover:bg-red-950/30 transition-colors"
        title={t.notes_canvas_missing}
      >
        <AlertCircle className="w-5 h-5 shrink-0 text-red-400" />
        <div className="flex-1 min-w-0">
          <div className="text-xs font-semibold">{t.notes_canvas_missing}</div>
          <div className="text-[11px] opacity-75 truncate">{relpath}</div>
        </div>
      </div>
    );
  }

  if (status === 'corrupt') {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={handleOpen}
        onKeyDown={handleKeyDown}
        data-testid="canvas-embed-corrupt"
        data-canvas-id={canvasId}
        className="my-3 flex items-center gap-3 p-3 rounded-xl border border-red-500/30 bg-red-950/20 text-red-300 cursor-pointer hover:bg-red-950/30 transition-colors"
        title={t.notes_canvas_corrupt}
      >
        <AlertCircle className="w-5 h-5 shrink-0 text-red-400" />
        <div className="flex-1 min-w-0">
          <div className="text-xs font-semibold">{t.notes_canvas_corrupt}</div>
          <div className="text-[11px] opacity-75 truncate">{errorMessage || relpath}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKeyDown}
      data-testid="canvas-embed"
      data-canvas-id={canvasId}
      className={`my-3 group block rounded-xl border border-white/10 hover:border-white/25 bg-[#121214] hover:bg-[#161619] transition-all cursor-pointer overflow-hidden select-none ${className || ''}`}
      title={t.notes_canvas_click_to_open}
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-white/5 bg-white/[0.02]">
        <div className="flex items-center gap-2 text-xs text-white/80 font-medium">
          <PenTool className="w-3.5 h-3.5 text-indigo-400" />
          <span>{t.notes_canvas_title}</span>
          <span className="text-[10px] text-white/40 font-mono">({canvasId.slice(0, 8)})</span>
        </div>
        <span className="text-[10px] text-white/40 group-hover:text-white/70 transition-colors flex items-center gap-1">
          {t.notes_canvas_click_to_open}
          <ExternalLink className="w-3 h-3" />
        </span>
      </div>
      <div className="h-32 flex items-center justify-center bg-black/40 relative group-hover:bg-black/30 transition-colors">
        <div className="absolute inset-0 opacity-10 bg-[radial-gradient(#ffffff_1px,transparent_1px)] [background-size:16px_16px]" />
        <div className="flex flex-col items-center gap-1.5 text-white/40 group-hover:text-white/60 transition-colors z-10">
          <Palette className="w-6 h-6 stroke-[1.5]" />
          <span className="text-[11px]">
            {status === 'loading'
              ? t.notes_canvas_loading
              : elementCount > 0
              ? `${elementCount} elements`
              : 'Empty drawing canvas'}
          </span>
        </div>
      </div>
    </div>
  );
}
