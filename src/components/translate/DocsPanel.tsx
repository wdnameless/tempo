import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Upload,
  X,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  cancelDocumentTranslation,
  docProgressReducer,
  getFileExtension,
  initialDocJobState,
  isSupportedDocFile,
  onDocDone,
  onDocProgress,
  openDocumentResult,
  pickDocumentFile,
  readDocumentPreview,
  revealDocumentResult,
  SUPPORTED_DOC_EXTENSIONS,
  translateDocument,
} from '../../services/translateDocs';
import {
  extractTranslateErrorCode,
  TRANSLATE_ERRORS,
  TRANSLATE_PROVIDERS,
  type TranslateProviderId,
} from '../../services/translate';

interface DocsPanelProps {
  sourceLang: string;
  targetLang: string;
  provider?: TranslateProviderId;
  className?: string;
}

export const DocsPanel: React.FC<DocsPanelProps> = ({
  sourceLang,
  targetLang,
  provider = 'google',
  className = '',
}) => {
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [state, dispatch] = useReducer(docProgressReducer, initialDocJobState);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [autoTranslate, setAutoTranslate] = useState(true);
  const [previewText, setPreviewText] = useState<string>('');
  const [copiedPreview, setCopiedPreview] = useState(false);

  const isRu = I18nService.getLang() === 'ru';
  const t = I18nService.t();
  const tRecord = t as unknown as Record<string, string>;

  const providerLabel =
    TRANSLATE_PROVIDERS.find((p) => p.id === provider)?.label ?? provider;

  const startTranslationForFile = useCallback(
    async (filePath: string) => {
      if (!filePath) return;
      if (!isSupportedDocFile(filePath)) {
        const ext = getFileExtension(filePath) || 'unknown';
        setLocalError(
          isRu
            ? `Формат .${ext} не поддерживается. Поддерживаются: ${SUPPORTED_DOC_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')}`
            : `Format .${ext} is not supported. Supported: ${SUPPORTED_DOC_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')}`,
        );
        return;
      }
      setLocalError(null);
      setPreviewText('');
      try {
        const res = await translateDocument(
          filePath,
          { source: sourceLang, target: targetLang },
          provider,
        );
        dispatch({
          type: 'START',
          jobId: res.job_id,
          filePath,
          source: sourceLang,
          target: targetLang,
        });
      } catch (err) {
        setLocalError(String(err));
      }
    },
    [sourceLang, targetLang, provider, isRu],
  );

  const startRef = useRef(startTranslationForFile);
  const autoRef = useRef(autoTranslate);
  const statusRef = useRef(state.status);
  useEffect(() => {
    startRef.current = startTranslationForFile;
    autoRef.current = autoTranslate;
    statusRef.current = state.status;
  }, [startTranslationForFile, autoTranslate, state.status]);

  // Subscribe to backend document translation progress & completion events
  useEffect(() => {
    if (!isTauri()) return;

    let unlistenProgress: (() => void) | undefined;
    let unlistenDone: (() => void) | undefined;

    void onDocProgress((evt) => {
      dispatch({ type: 'PROGRESS', jobId: evt.job_id, done: evt.done, total: evt.total });
    }).then((un) => {
      unlistenProgress = un;
    });

    void onDocDone((evt) => {
      dispatch({ type: 'DONE', jobId: evt.job_id, path: evt.path, error: evt.error });
    }).then((un) => {
      unlistenDone = un;
    });

    return () => {
      unlistenProgress?.();
      unlistenDone?.();
    };
  }, []);

  // Load instant preview once translation completes for plain-text formats
  useEffect(() => {
    if (state.status !== 'completed' || !state.resultPath) {
      return;
    }
    let active = true;
    void readDocumentPreview(state.resultPath).then((content) => {
      if (active) setPreviewText(content);
    });
    return () => {
      active = false;
    };
  }, [state.status, state.resultPath]);

  // Native Tauri v2 OS drag-and-drop listener (gives full native file paths on Windows/macOS/Linux)
  useEffect(() => {
    if (!isTauri()) return;
    let unlistenDrop: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          if (cancelled) return;
          const kind = event.payload.type;
          if (kind === 'enter' || kind === 'over') {
            setIsDragging(true);
          } else if (kind === 'leave') {
            setIsDragging(false);
          } else if (kind === 'drop') {
            setIsDragging(false);
            if (statusRef.current === 'running') return;
            const paths = event.payload.paths;
            if (paths && paths.length > 0) {
              const droppedPath = paths[0];
              setSelectedFile(droppedPath);
              setLocalError(null);
              setPreviewText('');
              dispatch({ type: 'RESET' });
              if (autoRef.current) {
                void startRef.current(droppedPath);
              }
            }
          }
        }),
      )
      .then((un) => {
        if (cancelled) {
          un();
        } else {
          unlistenDrop = un;
        }
      })
      .catch(() => {
        // Ignore in non-webview environments
      });

    return () => {
      cancelled = true;
      unlistenDrop?.();
    };
  }, []);

  const handlePickFile = useCallback(async () => {
    setLocalError(null);
    try {
      if (!isTauri()) {
        setLocalError('Tauri desktop environment required for native file picker');
        return;
      }
      const chosen = await pickDocumentFile();
      if (chosen) {
        setSelectedFile(chosen);
        setPreviewText('');
        dispatch({ type: 'RESET' });
        if (autoTranslate) {
          void startTranslationForFile(chosen);
        }
      }
    } catch (err) {
      setLocalError(String(err));
    }
  }, [autoTranslate, startTranslationForFile]);

  const handleStart = useCallback(async () => {
    if (!selectedFile) return;
    await startTranslationForFile(selectedFile);
  }, [selectedFile, startTranslationForFile]);

  const handleCancel = useCallback(async () => {
    if (!state.jobId || state.status !== 'running') return;
    try {
      await cancelDocumentTranslation(state.jobId);
      dispatch({ type: 'CANCEL', jobId: state.jobId });
    } catch (err) {
      setLocalError(String(err));
    }
  }, [state.jobId, state.status]);

  const handleOpenResult = useCallback(async () => {
    if (!state.resultPath) return;
    setLocalError(null);
    try {
      await openDocumentResult(state.resultPath);
    } catch (err) {
      setLocalError(String(err));
    }
  }, [state.resultPath]);

  const handleRevealResult = useCallback(async () => {
    if (!state.resultPath) return;
    setLocalError(null);
    try {
      await revealDocumentResult(state.resultPath);
    } catch (err) {
      setLocalError(String(err));
    }
  }, [state.resultPath]);

  const handleCopyPreview = useCallback(async () => {
    if (!previewText) return;
    try {
      await navigator.clipboard.writeText(previewText);
      setCopiedPreview(true);
      window.setTimeout(() => setCopiedPreview(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  }, [previewText]);

  const handleReset = useCallback(() => {
    setSelectedFile('');
    setLocalError(null);
    setPreviewText('');
    dispatch({ type: 'RESET' });
  }, []);

  const percent = state.total > 0 ? Math.min(100, Math.round((state.done / state.total) * 100)) : 0;
  const fileName = selectedFile ? selectedFile.split(/[\\/]/).pop() ?? '' : '';
  const fileExt = selectedFile ? getFileExtension(selectedFile).toUpperCase() : '';

  return (
    <div
      data-testid="docs-panel"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
      }}
      className={`flex flex-col h-full bg-[var(--surface,#121216)] border border-[var(--border)] rounded-2xl p-6 gap-5 overflow-y-auto ${className}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border)]">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
            <FileText size={16} />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-[var(--text)] leading-tight">
              {t.tempo_translate_doc_title || (isRu ? 'Перевод документов' : 'Documents')}
            </h2>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
              {isRu
                ? 'Перетащите файл — перевод запустится автоматически'
                : 'Drop any supported file for instant translation'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoTranslate}
              onChange={(e) => setAutoTranslate(e.target.checked)}
              className="rounded accent-[var(--accent)] cursor-pointer"
            />
            <span>{isRu ? 'Автоперевод' : 'Auto-translate'}</span>
          </label>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs font-mono">
            <span className="uppercase text-[var(--accent)] font-semibold">{sourceLang}</span>
            <span className="text-[var(--text-muted)]">→</span>
            <span className="uppercase text-[var(--accent)] font-semibold">{targetLang}</span>
            <span className="text-[var(--border)] mx-1">|</span>
            <span className="text-[11px] font-sans text-[var(--text-muted)]">{providerLabel}</span>
          </div>
        </div>
      </div>

      {/* Google Translate-style Hero Dropzone */}
      <div
        data-testid="docs-dropzone"
        role="button"
        tabIndex={0}
        onClick={() => {
          if (state.status !== 'running') {
            void handlePickFile();
          }
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && state.status !== 'running') {
            e.preventDefault();
            void handlePickFile();
          }
        }}
        className={`relative flex flex-col items-center justify-center text-center rounded-2xl border-2 border-dashed transition-all px-6 py-10 cursor-pointer ${
          isDragging
            ? 'border-[var(--accent)] bg-[var(--accent-soft)] scale-[1.005]'
            : 'border-[var(--border)] hover:border-[var(--accent)]/60 bg-[var(--bg)]/60 hover:bg-[var(--bg)]'
        } ${state.status === 'running' ? 'pointer-events-none opacity-60' : ''}`}
      >
        <div
          className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-4 transition-transform ${
            isDragging
              ? 'bg-[var(--accent)] text-[var(--accent-fg)] scale-110'
              : 'bg-[var(--accent-soft)] text-[var(--accent)]'
          }`}
        >
          <Upload size={26} />
        </div>

        <p className="text-base font-semibold text-[var(--text)]">
          {isDragging
            ? isRu
              ? 'Отпустите файл для мгновенного перевода'
              : 'Drop your file to translate immediately'
            : isRu
              ? 'Перетащите документ сюда'
              : 'Drag and drop a document here'}
        </p>

        <p className="text-xs text-[var(--text-muted)] mt-1.5 mb-5">
          {isRu ? 'или выберите файл на компьютере' : 'or browse files on your computer'}
        </p>

        <button
          type="button"
          data-testid="docs-pick-btn"
          onClick={(e) => {
            e.stopPropagation();
            void handlePickFile();
          }}
          disabled={state.status === 'running'}
          className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 active:scale-[0.98] transition-all shadow-sm disabled:opacity-40 cursor-pointer"
        >
          <Upload size={14} />
          <span>{t.tempo_translate_doc_select_file || (isRu ? 'Выбрать файл на компьютере' : 'Browse your computer')}</span>
        </button>

        {/* Supported format badges */}
        <div className="flex items-center justify-center gap-1.5 mt-5 flex-wrap">
          {SUPPORTED_DOC_EXTENSIONS.map((ext) => (
            <span
              key={ext}
              className="px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold uppercase tracking-wide bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)]"
            >
              .{ext}
            </span>
          ))}
        </div>
      </div>

      {/* Selected file bar + manual re-translate action */}
      {selectedFile && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[var(--bg)] border border-[var(--border)]">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <span className="px-2 py-1 rounded-lg text-[10px] font-mono font-bold uppercase bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
              {fileExt || 'DOC'}
            </span>
            <div className="min-w-0 flex-1">
              <div
                data-testid="docs-file-name"
                className="text-xs font-medium text-[var(--text)] truncate"
                title={selectedFile}
              >
                {fileName}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]/75 truncate font-mono">
                {selectedFile}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {state.status !== 'running' && (
              <button
                type="button"
                data-testid="docs-start-btn"
                onClick={() => void handleStart()}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 transition-all cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>
                  {state.status === 'completed'
                    ? isRu
                      ? 'Перевести снова'
                      : 'Translate again'
                    : t.tempo_translate_doc_start || (isRu ? 'Перевести' : 'Translate')}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleReset}
              disabled={state.status === 'running'}
              title={isRu ? 'Очистить' : 'Clear'}
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-40 cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Active Progress Card */}
      {state.status === 'running' && (
        <div className="flex flex-col gap-2.5 p-4 rounded-xl bg-[var(--bg)] border border-[var(--accent)]/30">
          <div className="flex items-center justify-between text-xs font-medium">
            <span className="flex items-center gap-2 text-[var(--accent)]">
              <Loader2 size={14} className="animate-spin" />
              <span>
                {t.tempo_translate_doc_progress || (isRu ? 'Перевод документа…' : 'Translating document…')}
              </span>
            </span>
            <span className="font-mono text-[var(--text-muted)]">
              {state.total > 0 ? `${state.done}/${state.total} (${percent}%)` : '…'}
            </span>
          </div>

          <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
            <div
              data-testid="docs-progress-bar"
              className="h-full bg-[var(--accent)] transition-all duration-300 rounded-full"
              style={{ width: `${state.total > 0 ? Math.max(percent, 5) : 20}%` }}
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              data-testid="docs-cancel-btn"
              onClick={() => void handleCancel()}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
            >
              <X size={13} />
              <span>{t.tempo_translate_doc_cancel || (isRu ? 'Отменить' : 'Cancel')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Completed Result Card + Live Preview */}
      {state.status === 'completed' && state.resultPath && (
        <div
          data-testid="docs-success-card"
          className="flex flex-col gap-3 p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-300 font-semibold">
              <div className="w-6 h-6 rounded-full bg-emerald-500/20 flex items-center justify-center">
                <Check size={14} className="text-emerald-400" />
              </div>
              <span>{t.tempo_translate_doc_completed || (isRu ? 'Перевод готов!' : 'Translation completed!')}</span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                data-testid="docs-open-btn"
                onClick={() => void handleOpenResult()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-semibold hover:bg-emerald-400 transition-colors cursor-pointer"
              >
                <ExternalLink size={12} />
                <span>{t.tempo_translate_doc_open_result || (isRu ? 'Открыть файл' : 'Open file')}</span>
              </button>
              <button
                type="button"
                data-testid="docs-reveal-btn"
                onClick={() => void handleRevealResult()}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 font-medium transition-colors cursor-pointer"
              >
                <FolderOpen size={12} />
                <span>{isRu ? 'В папке' : 'Show in folder'}</span>
              </button>
              {previewText && (
                <button
                  type="button"
                  onClick={() => void handleCopyPreview()}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-emerald-100 font-medium transition-colors cursor-pointer"
                >
                  {copiedPreview ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedPreview ? (isRu ? 'Скопировано' : 'Copied') : isRu ? 'Копировать' : 'Copy'}</span>
                </button>
              )}
            </div>
          </div>

          <p className="text-[11px] text-emerald-300/80 truncate font-mono select-all">
            {state.resultPath}
          </p>

          {previewText && (
            <div className="mt-1 rounded-xl bg-[var(--bg)]/90 border border-[var(--border)] p-3.5 max-h-56 overflow-y-auto">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)] mb-1.5">
                {isRu ? 'Предпросмотр перевода' : 'Translated preview'}
              </div>
              <pre className="text-xs text-[var(--text)] whitespace-pre-wrap font-sans leading-relaxed select-text">
                {previewText}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Error Display */}
      {(localError || state.error) && (() => {
        const rawErr = localError || state.error;
        const code = rawErr ? extractTranslateErrorCode(rawErr) : '';
        const i18nKey = TRANSLATE_ERRORS[code];
        const displayError = (i18nKey && tRecord[i18nKey]) || rawErr;
        return (
          <div
            data-testid="docs-error-card"
            className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs flex flex-col gap-1"
          >
            <span className="font-semibold">
              {t.tempo_translate_doc_error || (isRu ? 'Ошибка перевода документа' : 'Document translation error')}:
            </span>
            <span className="font-mono text-[11px] opacity-90 break-words">
              {displayError}
            </span>
          </div>
        );
      })()}

      {state.status === 'cancelled' && !state.error && (
        <div className="p-3 rounded-xl bg-white/5 border border-white/10 text-[var(--text-muted)] text-xs">
          {t.tempo_translate_err_cancelled || (isRu ? 'Перевод отменён' : 'Translation cancelled')}
        </div>
      )}
    </div>
  );
};
