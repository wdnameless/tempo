// src/components/interview/ContextPanel.tsx
// Management panel for interview RAG context documents.

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Files,
  Upload,
  Trash2,
  Check,
  X,
  Loader2,
  AlertCircle,
  FileText,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  listDocs,
  saveDoc,
  deleteDoc,
  setDocEnabled,
  type DocRecord,
  type Invoker,
} from '../../services/interview/history';

export interface ContextPanelProps {
  invoker?: Invoker;
}

export function ContextPanel({ invoker }: ContextPanelProps): React.ReactElement {
  const t = I18nService.t();
  const hasBackend = Boolean(invoker || isTauri());
  const activeInvoker: Invoker = invoker ?? invoke;

  const [docs, setDocs] = useState<DocRecord[]>([]);
  const [loading, setLoading] = useState(hasBackend);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshDocs = useCallback(() => {
    return listDocs(activeInvoker)
      .then((data) => {
        setDocs(data);
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
      })
      .finally(() => {
        setLoading(false);
      });
  }, [activeInvoker]);

  useEffect(() => {
    if (!hasBackend) {
      return;
    }
    void refreshDocs();
  }, [hasBackend, refreshDocs]);

  const handleUploadClick = () => {
    setErrorMessage(null);
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Reset file input so re-selecting same file triggers change
    e.target.value = '';

    const name = file.name;
    const ext = name.toLowerCase().split('.').pop();
    if (ext !== 'txt' && ext !== 'md') {
      setErrorMessage(t.interviewContextErrorInvalidType);
      return;
    }
    const kind: 'txt' | 'md' = ext;

    if (file.size > 200 * 1024) {
      setErrorMessage(t.interviewContextErrorTooLarge);
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      try {
        await saveDoc(activeInvoker, name, text, kind);
        refreshDocs();
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    };
    reader.onerror = () => {
      setErrorMessage(t.interviewContextErrorRead);
    };
    reader.readAsText(file);
  };

  const handleToggleEnabled = async (doc: DocRecord) => {
    try {
      await setDocEnabled(activeInvoker, doc.id, !doc.enabled);
      refreshDocs();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (confirmDeleteId === id) {
      try {
        await deleteDoc(activeInvoker, id);
        setConfirmDeleteId(null);
        refreshDocs();
      } catch (err: unknown) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    } else {
      setConfirmDeleteId(id);
    }
  };

  const handleCancelDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
  };

  // Non-Tauri fallback
  if (!hasBackend) {
    return (
      <div
        data-testid="interview-context"
        className="flex flex-col items-center justify-center h-full w-full p-8 text-center bg-[var(--bg)] text-[var(--text)]"
      >
        <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-3 text-[var(--text-muted)] shadow-sm">
          <Files size={22} />
        </div>
        <h3 className="text-sm font-semibold mb-1">{t.interviewContextTitle}</h3>
        <p className="text-xs text-[var(--text-muted)] max-w-sm">
          {t.interviewContextNonTauri}
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="interview-context"
      className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Header */}
      <header className="px-6 py-3 border-b border-[var(--border)] bg-[var(--card)]/40 backdrop-blur-sm flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Files size={16} className="text-[var(--accent)]" />
          <h2 className="text-xs font-semibold">{t.interviewContextTitle}</h2>
          <span className="text-[10px] text-[var(--text-muted)] font-mono ml-1">
            {docs.length}
          </span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".txt,.md"
          onChange={handleFileChange}
          className="hidden"
          aria-label={t.interviewContextUpload}
        />

        <button
          onClick={handleUploadClick}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-white hover:opacity-90 transition-opacity shadow-sm"
          aria-label={t.interviewContextUpload}
        >
          <Upload size={13} />
          <span>{t.interviewContextUpload}</span>
        </button>
      </header>

      {/* Error alert */}
      {errorMessage && (
        <div className="px-4 py-2 bg-rose-500/10 border-b border-rose-500/20 text-rose-300 text-xs flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle size={14} className="shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            onClick={() => setErrorMessage(null)}
            className="p-1 hover:bg-rose-500/20 rounded transition-colors"
            aria-label="Close"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* Main Content: list or empty state */}
      <main className="flex-1 overflow-y-auto p-6">
        {loading ? (
          <div className="flex items-center justify-center h-full p-8 text-[var(--text-muted)]">
            <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
          </div>
        ) : docs.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full min-h-[300px] text-center p-8">
            <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-3 text-[var(--accent)] shadow-sm">
              <Files size={22} />
            </div>
            <h3 className="text-sm font-semibold mb-1">{t.interviewContextEmpty}</h3>
            <p className="text-xs text-[var(--text-muted)] max-w-sm mb-4">
              {t.interviewContextUploadHint}
            </p>
            <button
              onClick={handleUploadClick}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--accent)] text-white hover:opacity-90 transition-opacity shadow-sm"
              aria-label={t.interviewContextUpload}
            >
              <Upload size={13} />
              <span>{t.interviewContextUpload}</span>
            </button>
          </div>
        ) : (
          <ul role="list" className="max-w-3xl mx-auto space-y-3">
            {docs.map((doc) => {
              const isConfirming = confirmDeleteId === doc.id;
              const formattedDate = new Date(doc.updated_at).toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              });

              return (
                <li
                  key={doc.id}
                  role="listitem"
                  className={`p-4 rounded-2xl border transition-colors bg-[var(--card)]/50 ${
                    doc.enabled
                      ? 'border-[var(--accent)]/50 shadow-sm'
                      : 'border-[var(--border)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <FileText size={14} className="text-[var(--accent)] shrink-0" />
                      <h3 className="text-xs font-semibold text-[var(--text)]">
                        {doc.name}
                      </h3>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)]">
                        {doc.kind}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)] font-mono">
                        {formattedDate}
                      </span>
                    </div>

                    {/* Actions toolbar */}
                    <div className="flex items-center gap-2 shrink-0">
                      {/* Enabled toggle switch */}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(doc.enabled)}
                        aria-label={doc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                        title={doc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                        onClick={() => void handleToggleEnabled(doc)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                          doc.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border)]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                            doc.enabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>

                      {/* Delete button with two-click confirmation */}
                      {isConfirming ? (
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={(e) => void handleDelete(e, doc.id)}
                            aria-label={t.interviewContextDeleteConfirm}
                            title={t.interviewContextDeleteConfirm}
                            className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                          >
                            <Check size={11} />
                            <span>{t.interviewContextDeleteConfirm}</span>
                          </button>
                          <button
                            onClick={handleCancelDelete}
                            aria-label={t.interviewPromptCancel}
                            title={t.interviewPromptCancel}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 transition-colors"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={(e) => void handleDelete(e, doc.id)}
                          title={t.interviewContextDelete}
                          aria-label={t.interviewContextDelete}
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Body preview (first ~200 chars) */}
                  <p className="text-xs text-[var(--text-muted)] font-mono line-clamp-3 whitespace-pre-wrap bg-[var(--surface)] p-2.5 rounded-xl border border-[var(--border)]">
                    {doc.body.length > 200 ? `${doc.body.slice(0, 200)}…` : doc.body}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </div>
  );
}
