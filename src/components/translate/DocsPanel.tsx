import React, { useCallback, useEffect, useReducer, useState } from 'react';
import { Check, ExternalLink, FileText, Loader2, Upload, X } from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  cancelDocumentTranslation,
  docProgressReducer,
  initialDocJobState,
  onDocDone,
  onDocProgress,
  openDocumentResult,
  pickDocumentFile,
  translateDocument,
} from '../../services/translateDocs';
import { extractTranslateErrorCode, TRANSLATE_ERRORS } from '../../services/translate';

interface DocsPanelProps {
  sourceLang: string;
  targetLang: string;
  className?: string;
}

export const DocsPanel: React.FC<DocsPanelProps> = ({
  sourceLang,
  targetLang,
  className = '',
}) => {
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [state, dispatch] = useReducer(docProgressReducer, initialDocJobState);
  const [localError, setLocalError] = useState<string | null>(null);

  const t = I18nService.t();
  const tRecord = t as unknown as Record<string, string>;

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
        dispatch({ type: 'RESET' });
      }
    } catch (err) {
      setLocalError(String(err));
    }
  }, []);

  const handleStart = useCallback(async () => {
    if (!selectedFile) return;
    setLocalError(null);
    try {
      const res = await translateDocument(selectedFile, {
        source: sourceLang,
        target: targetLang,
      });
      dispatch({
        type: 'START',
        jobId: res.job_id,
        filePath: selectedFile,
        source: sourceLang,
        target: targetLang,
      });
    } catch (err) {
      setLocalError(String(err));
    }
  }, [selectedFile, sourceLang, targetLang]);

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
    try {
      await openDocumentResult(state.resultPath);
    } catch (err) {
      setLocalError(String(err));
    }
  }, [state.resultPath]);

  const percent = state.total > 0 ? Math.min(100, Math.round((state.done / state.total) * 100)) : 0;
  const fileName = selectedFile ? selectedFile.split(/[\\/]/).pop() : '';

  return (
    <div
      data-testid="docs-panel"
      className={`flex flex-col h-full bg-[var(--surface,#121216)] border border-white/10 rounded-2xl p-5 gap-4 overflow-y-auto ${className}`}
    >
      <div className="flex items-center justify-between pb-3 border-b border-white/10">
        <div className="flex items-center gap-2">
          <FileText className="w-5 h-5 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold text-[var(--text)]">
            {t.tempo_translate_doc_title || 'Документы'}
          </h2>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] font-mono">
          <span className="uppercase text-[var(--accent)] font-semibold">{sourceLang}</span>
          <span>→</span>
          <span className="uppercase text-[var(--accent)] font-semibold">{targetLang}</span>
        </div>
      </div>

      <div className="text-xs text-[var(--text-muted)]">
        {t.tempo_translate_doc_supported_formats || 'Поддерживаются форматы: TXT, MD, SRT, VTT, DOCX'}
      </div>

      {/* File Selection Box */}
      <div className="flex flex-col gap-2 p-4 rounded-xl bg-white/5 border border-white/10">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            data-testid="docs-pick-btn"
            onClick={() => void handlePickFile()}
            disabled={state.status === 'running'}
            className="flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium bg-[var(--surface,#18181f)] hover:bg-white/10 border border-white/10 text-[var(--text)] transition-colors disabled:opacity-40"
          >
            <Upload size={14} />
            <span>{t.tempo_translate_doc_select_file || 'Выбрать файл...'}</span>
          </button>

          <span
            data-testid="docs-file-name"
            className="text-xs text-[var(--text-muted)] truncate flex-1 font-mono"
            title={selectedFile}
          >
            {fileName || (t.tempo_translate_doc_no_file || 'Файл не выбран')}
          </span>
        </div>

        {selectedFile && (
          <div className="text-[11px] text-[var(--text-muted)]/70 truncate select-all">
            {selectedFile}
          </div>
        )}
      </div>

      {/* Action and Progress Controls */}
      <div className="flex flex-col gap-3">
        {state.status === 'running' ? (
          <div className="flex flex-col gap-2 p-3.5 rounded-xl bg-[var(--surface,#18181f)] border border-white/10">
            <div className="flex items-center justify-between text-xs font-medium">
              <span className="flex items-center gap-1.5 text-[var(--accent)]">
                <Loader2 size={13} className="animate-spin" />
                {t.tempo_translate_doc_progress || 'Перевод документа...'}
              </span>
              <span className="font-mono text-[var(--text-muted)]">
                {state.done}/{state.total} ({percent}%)
              </span>
            </div>

            <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                data-testid="docs-progress-bar"
                className="h-full bg-[var(--accent)] transition-all duration-300"
                style={{ width: `${percent}%` }}
              />
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                data-testid="docs-cancel-btn"
                onClick={() => void handleCancel()}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium text-red-400 hover:bg-red-500/10 transition-colors"
              >
                <X size={13} />
                <span>{t.tempo_translate_doc_cancel || 'Отменить'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="docs-start-btn"
              onClick={() => void handleStart()}
              disabled={!selectedFile}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium bg-[var(--accent)] text-white hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-all shadow-sm"
            >
              <FileText size={14} />
              <span>{t.tempo_translate_doc_start || 'Перевести документ'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Success Status */}
      {state.status === 'completed' && state.resultPath && (
        <div
          data-testid="docs-success-card"
          className="flex flex-col gap-2 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-xs"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-medium">
              <Check size={14} className="text-emerald-400" />
              <span>{t.tempo_translate_doc_completed || 'Перевод завершён!'}</span>
            </div>
            <button
              type="button"
              data-testid="docs-open-btn"
              onClick={() => void handleOpenResult()}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 transition-colors"
            >
              <ExternalLink size={12} />
              <span>{t.tempo_translate_doc_open_result || 'Открыть результат'}</span>
            </button>
          </div>
          <p className="text-[11px] text-emerald-400/80 truncate font-mono select-all">
            {state.resultPath}
          </p>
        </div>
      )}

      {/* Error Displays */}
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
              {t.tempo_translate_doc_error || 'Ошибка перевода документа'}:
            </span>
            <span className="font-mono text-[11px] opacity-90 break-words">
              {displayError}
            </span>
          </div>
        );
      })()}

      {state.status === 'cancelled' && !state.error && (
        <div className="p-3 rounded-xl bg-white/5 border border-white/10 text-[var(--text-muted)] text-xs">
          {t.tempo_translate_err_cancelled || 'Перевод отменён'}
        </div>
      )}
    </div>
  );
};
