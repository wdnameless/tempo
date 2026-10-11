import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Check,
  Copy,
  Crop,
  Loader2,
  Replace,
  X,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  extractTranslateErrorCode,
  injectTranslation,
  normalizeRect,
  ocrTranslateRegion,
  TRANSLATE_ERRORS,
  type OcrTranslateResponse,
  type Rect,
} from '../../services/translate';

export const OcrOverlay: React.FC = () => {
  const [startPos, setStartPos] = useState<{ x: number; y: number } | null>(null);
  const [currentPos, setCurrentPos] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [cropRect, setCropRect] = useState<Rect | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OcrTranslateResponse | null>(null);
  const [copiedType, setCopiedType] = useState<'text' | 'trans' | null>(null);

  const t = I18nService.t();
  const tRecord = t as unknown as Record<string, string>;
  const cardRef = useRef<HTMLDivElement>(null);

  const handleClose = useCallback(async () => {
    if (isTauri()) {
      try {
        await getCurrentWindow().hide();
      } catch {
        try {
          await getCurrentWindow().close();
        } catch {
          // fallback
        }
      }
    } else {
      setCropRect(null);
      setResult(null);
      setError(null);
    }
  }, []);

  // Esc key listener to cancel / close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose]);

  const handleMouseDown = (e: React.MouseEvent) => {
    // If clicking inside the result card, do not start new crop
    if (cardRef.current && cardRef.current.contains(e.target as Node)) {
      return;
    }
    if (e.button !== 0) return; // Left button only

    setStartPos({ x: e.clientX, y: e.clientY });
    setCurrentPos({ x: e.clientX, y: e.clientY });
    setIsDragging(true);
    setError(null);
    setResult(null);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging || !startPos) return;
    setCurrentPos({ x: e.clientX, y: e.clientY });
  };

  const handleMouseUp = async (e: React.MouseEvent) => {
    if (!isDragging || !startPos) return;
    setIsDragging(false);

    const rect = normalizeRect(startPos, { x: e.clientX, y: e.clientY });
    setStartPos(null);
    setCurrentPos(null);

    // Ignore tiny accidental selections
    if (rect.w < 6 || rect.h < 6) {
      return;
    }

    setCropRect(rect);
    setLoading(true);
    setError(null);

    if (!isTauri()) {
      setLoading(false);
      setError(t.tempo_translate_err_offline);
      return;
    }
    let winX = 0;
    let winY = 0;
    try {
      const win = getCurrentWindow();
      const pos = await win.outerPosition();
      const factor = await win.scaleFactor().catch(() => 1);
      const logicalPos =
        typeof pos.toLogical === 'function'
          ? pos.toLogical(factor)
          : { x: pos.x / (factor || 1), y: pos.y / (factor || 1) };
      winX = logicalPos.x;
      winY = logicalPos.y;
    } catch {
      // outside tauri or mock
    }

    const adjustedRect: Rect = {
      ...rect,
      x: rect.x + winX,
      y: rect.y + winY,
    };

    try {
      try {
        await getCurrentWindow().hide();
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, 60);
        await promise;
      } catch {
        // outside tauri
      }

      const res = await ocrTranslateRegion(adjustedRect);
      setResult(res);
    } catch (err) {
      const code = extractTranslateErrorCode(err);
      const errKey = TRANSLATE_ERRORS[code];
      const localized = errKey && tRecord[errKey];
      setError(localized || (err instanceof Error ? err.message : String(err)));
    } finally {
      try {
        await getCurrentWindow().show();
        await getCurrentWindow().setFocus();
      } catch {
        // outside tauri
      }
      setLoading(false);
    }
  };
  const handleCopyText = async () => {
    if (!result?.text) return;
    await navigator.clipboard.writeText(result.text);
    setCopiedType('text');
    setTimeout(() => setCopiedType(null), 1500);
  };

  const handleCopyTrans = async () => {
    const textToCopy = result?.translated_text || result?.text;
    if (!textToCopy) return;
    await navigator.clipboard.writeText(textToCopy);
    setCopiedType('trans');
    setTimeout(() => setCopiedType(null), 1500);
  };

  const handleInject = async () => {
    const textToInject = result?.translated_text || result?.text;
    if (!textToInject) return;
    try {
      await injectTranslation(textToInject);
      await handleClose();
    } catch (err) {
      const code = extractTranslateErrorCode(err);
      const errKey = TRANSLATE_ERRORS[code];
      const localized = errKey && tRecord[errKey];
      setError(localized || String(err));
    }
  };

  const handleRecrop = () => {
    setCropRect(null);
    setResult(null);
    setError(null);
  };

  // Active dragged rectangle
  const activeRect = isDragging && startPos && currentPos
    ? normalizeRect(startPos, currentPos)
    : cropRect;

  // Determine popup placement near the crop rect
  const cardStyle: React.CSSProperties = {
    position: 'absolute',
    left: cropRect ? Math.min(Math.max(16, cropRect.x), window.innerWidth - 380) : '50%',
    top: cropRect
      ? (cropRect.y + cropRect.h + 12 + 280 > window.innerHeight
          ? Math.max(16, cropRect.y - 290)
          : cropRect.y + cropRect.h + 12)
      : '50%',
    transform: cropRect ? undefined : 'translate(-50%, -50%)',
  };

  return (
    <div
      role="presentation"
      className="fixed inset-0 select-none cursor-crosshair z-50 bg-black/40 backdrop-blur-[0.5px]"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* Top hint bar when idle */}
      {!activeRect && !loading && !result && !error && (
        <div className="absolute top-6 left-1/2 -translate-x-1/2 px-4 py-2 rounded-full bg-[var(--card)]/90 text-[var(--text)] text-xs border border-[var(--border)] shadow-lg pointer-events-none flex items-center gap-2">
          <Crop className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>{t.tempo_translate_ocr_hint}</span>
        </div>
      )}

      {/* Selected Box Outline */}
      {activeRect && (
        <div
          data-testid="ocr-selection-box"
          className="absolute border-2 border-[var(--accent)] bg-[var(--accent)]/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)] pointer-events-none rounded-sm transition-[border-color]"
          style={{
            left: activeRect.x,
            top: activeRect.y,
            width: activeRect.w,
            height: activeRect.h,
          }}
        />
      )}

      {/* Result / Status Card */}
      {(loading || error || result) && (
        <div
          ref={cardRef}
          data-testid="ocr-result-card"
          style={cardStyle}
          className="cursor-default w-96 max-w-[calc(100vw-32px)] bg-[var(--card)] border border-[var(--border)] rounded-xl shadow-2xl p-4 flex flex-col gap-3 text-sm text-[var(--text)] z-50 pointer-events-auto animate-in fade-in zoom-in-95 duration-150"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {/* Card Header */}
          <div className="flex items-center justify-between pb-2 border-b border-[var(--border)]/60">
            <div className="flex items-center gap-2 font-medium">
              <Crop className="w-4 h-4 text-[var(--accent)]" />
              <span>{t.tempo_translate_ocr_title}</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleRecrop}
                title={t.tempo_translate_ocr_recrop}
                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
              >
                <Crop className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleClose()}
                title={t.tempo_translate_ocr_cancel}
                className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Loading State */}
          {loading && (
            <div className="py-6 flex flex-col items-center justify-center gap-2 text-[var(--text-muted)]">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
              <span className="text-xs">{t.tempo_translate_ocr_recognizing}</span>
            </div>
          )}

          {/* Error State */}
          {!loading && error && (
            <div className="py-2 flex flex-col gap-3">
              <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-xs leading-relaxed">
                {error}
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={handleRecrop}
                  className="px-3 py-1.5 rounded-lg text-xs bg-[var(--elevated)] hover:bg-[var(--card)] border border-[var(--border)] transition-colors"
                >
                  {t.tempo_translate_ocr_recrop}
                </button>
                <button
                  type="button"
                  onClick={() => void handleClose()}
                  className="px-3 py-1.5 rounded-lg text-xs bg-[var(--elevated)] hover:bg-[var(--card)] border border-[var(--border)] transition-colors"
                >
                  {t.tempo_translate_ocr_cancel}
                </button>
              </div>
            </div>
          )}

          {/* Result State */}
          {!loading && !error && result && (
            <div className="flex flex-col gap-3">
              {/* Recognized original text */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>{t.tempo_translate_source}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyText()}
                    className="flex items-center gap-1 hover:text-[var(--text)] transition-colors"
                  >
                    {copiedType === 'text' ? (
                      <Check className="w-3 h-3 text-green-500" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedType === 'text' ? t.tempo_translate_copied : t.tempo_translate_ocr_copy_text}</span>
                  </button>
                </div>
                <div
                  data-testid="ocr-recognized-text"
                  className="p-2 rounded-lg bg-[var(--elevated)] text-xs text-[var(--text)] max-h-24 overflow-y-auto whitespace-pre-wrap select-text"
                >
                  {result.text}
                </div>
              </div>

              {/* Translation text */}
              {result.translated_text && (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>{t.tempo_translate_target}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyTrans()}
                      className="flex items-center gap-1 hover:text-[var(--text)] transition-colors"
                    >
                      {copiedType === 'trans' ? (
                        <Check className="w-3 h-3 text-green-500" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedType === 'trans' ? t.tempo_translate_copied : t.tempo_translate_ocr_copy_trans}</span>
                    </button>
                  </div>
                  <div
                    data-testid="ocr-translated-text"
                    className="p-2 rounded-lg bg-[var(--elevated)] text-xs text-[var(--text)] max-h-28 overflow-y-auto whitespace-pre-wrap select-text font-medium"
                  >
                    {result.translated_text}
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="pt-2 border-t border-[var(--border)]/60 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleRecrop}
                  className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--elevated)] hover:bg-[var(--card)] border border-[var(--border)] transition-colors flex items-center gap-1.5"
                >
                  <Crop className="w-3 h-3" />
                  <span>{t.tempo_translate_ocr_recrop}</span>
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyTrans()}
                    className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--elevated)] hover:bg-[var(--card)] border border-[var(--border)] transition-colors flex items-center gap-1.5"
                  >
                    <Copy className="w-3 h-3" />
                    <span>{t.tempo_translate_ocr_copy_trans}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleInject()}
                    className="px-3 py-1.5 rounded-lg text-xs bg-[var(--accent)] text-white hover:opacity-90 font-medium transition-opacity flex items-center gap-1.5"
                  >
                    <Replace className="w-3 h-3" />
                    <span>{t.tempo_translate_ocr_inject}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
