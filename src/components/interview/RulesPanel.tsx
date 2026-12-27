// src/components/interview/RulesPanel.tsx
// Management panel for interview self-learning rules and corrections.

import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  BookOpen,
  Plus,
  Trash2,
  Edit2,
  Check,
  X,
  Loader2,
  AlertCircle,
  Sparkles,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  listRules,
  saveRule,
  deleteRule,
  setRuleEnabled,
  type RuleRecord,
  type Invoker,
} from '../../services/interview/history';
import { sanitizeErrorMessage } from '../../services/interview/answers';

export interface RulesPanelProps {
  invoker?: Invoker;
}

export function RulesPanel({ invoker }: RulesPanelProps): React.ReactElement {
  const t = I18nService.t();
  const hasBackend = Boolean(invoker || isTauri());
  const activeInvoker: Invoker = invoker ?? invoke;

  const [rules, setRules] = useState<RuleRecord[]>([]);
  const [loading, setLoading] = useState(hasBackend);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formText, setFormText] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refreshRules = useCallback(() => {
    return listRules(activeInvoker)
      .then((data) => {
        setRules(data);
        setErrorMessage(null);
      })
      .catch((err) => {
        setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
      })
      .finally(() => {
        setLoading(false);
      });
  }, [activeInvoker]);

  useEffect(() => {
    if (!hasBackend) {
      return;
    }
    void refreshRules();
  }, [hasBackend, refreshRules]);

  const handleOpenCreate = () => {
    setEditingId(null);
    setFormText('');
    setErrorMessage(null);
    setIsFormOpen(true);
  };

  const handleOpenEdit = (rule: RuleRecord) => {
    setEditingId(rule.id);
    setFormText(rule.text);
    setErrorMessage(null);
    setIsFormOpen(true);
  };

  const handleCloseForm = () => {
    setIsFormOpen(false);
    setEditingId(null);
    setFormText('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = formText.trim();
    if (!text) return;

    try {
      await saveRule(activeInvoker, text, 'manual', editingId);
      handleCloseForm();
      setLoading(true);
      await refreshRules();
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }

    setConfirmDeleteId(null);
    try {
      await deleteRule(activeInvoker, id);
      if (editingId === id) {
        handleCloseForm();
      }
      setRules((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleCancelDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
  };

  const handleToggleEnabled = async (rule: RuleRecord) => {
    try {
      const nextState = !rule.enabled;
      await setRuleEnabled(activeInvoker, rule.id, nextState);
      setRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, enabled: nextState } : r)),
      );
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  // Non-Tauri fallback
  if (!hasBackend) {
    return (
      <div
        data-testid="interview-learn"
        className="flex flex-col items-center justify-center h-full w-full p-8 text-center bg-[var(--bg)] text-[var(--text)]"
      >
        <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-3 text-[var(--text-muted)] shadow-sm">
          <BookOpen size={22} />
        </div>
        <h3 className="text-sm font-semibold mb-1">{t.interviewLearnTitle}</h3>
        <p className="text-xs text-[var(--text-muted)] max-w-sm">
          {t.interviewLearnNonTauri}
        </p>
      </div>
    );
  }

  return (
    <div
      data-testid="interview-learn"
      className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Header */}
      <header className="px-6 py-3 border-b border-[var(--border)] bg-[var(--card)]/40 backdrop-blur-sm flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <BookOpen size={16} className="text-[var(--accent)]" />
          <h2 className="text-xs font-semibold">{t.interviewLearnTitle}</h2>
          <span className="text-[10px] text-[var(--text-muted)] font-mono ml-1">
            {rules.length}
          </span>
        </div>

        <button
          onClick={handleOpenCreate}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity shadow-sm"
        >
          <Plus size={13} />
          <span>{t.interviewLearnNew}</span>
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

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-6">
        {isFormOpen ? (
          <form
            onSubmit={(e) => void handleSave(e)}
            className="max-w-xl mx-auto p-6 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <h3 className="text-xs font-semibold text-[var(--text)]">
                {editingId ? t.interviewLearnEdit : t.interviewLearnNew}
              </h3>
              <button
                type="button"
                onClick={handleCloseForm}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text)] rounded-lg hover:bg-white/5 transition-colors"
                aria-label={t.interviewLearnCancel}
              >
                <X size={14} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium mb-1 text-[var(--text)]">
                {t.interviewLearnText}
              </label>
              <textarea
                required
                rows={5}
                value={formText}
                onChange={(e) => setFormText(e.target.value)}
                placeholder={t.interviewLearnText}
                aria-label={t.interviewLearnText}
                className="w-full bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] p-3 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)] resize-y font-sans leading-relaxed"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={handleCloseForm}
                className="px-3.5 py-1.5 rounded-xl text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors"
              >
                {t.interviewLearnCancel}
              </button>
              <button
                type="submit"
                disabled={!formText.trim()}
                className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 transition-opacity shadow-sm"
              >
                {t.interviewLearnSave}
              </button>
            </div>
          </form>
        ) : loading ? (
          <div className="flex items-center justify-center h-full p-8 text-[var(--text-muted)]">
            <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
          </div>
        ) : rules.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full min-h-[300px] text-center p-8">
            <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-3 text-[var(--accent)] shadow-sm">
              <Sparkles size={22} />
            </div>
            <h3 className="text-sm font-semibold mb-1">{t.interviewLearnTitle}</h3>
            <p className="text-xs text-[var(--text-muted)] max-w-sm mb-4">
              {t.interviewLearnEmpty}
            </p>
            <button
              onClick={handleOpenCreate}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity shadow-sm"
            >
              <Plus size={13} />
              <span>{t.interviewLearnNew}</span>
            </button>
          </div>
        ) : (
          <ul role="list" className="max-w-3xl mx-auto space-y-3">
            {rules.map((rule) => {
              const isConfirming = confirmDeleteId === rule.id;
              const formattedDate = new Date(rule.updated_at).toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              });
              const isAnswerSource = rule.source === 'answer';

              return (
                <li
                  key={rule.id}
                  role="listitem"
                  className={`p-4 rounded-2xl border transition-colors bg-[var(--card)]/50 ${
                    rule.enabled
                      ? 'border-[var(--border)]'
                      : 'border-[var(--border)]/40 opacity-70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          isAnswerSource
                            ? 'bg-purple-500/15 text-purple-300 border-purple-500/30'
                            : 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30'
                        }`}
                      >
                        {isAnswerSource
                          ? t.interviewLearnSourceAnswer
                          : t.interviewLearnSourceManual}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)] font-mono">
                        {formattedDate}
                      </span>
                    </div>

                    {/* Actions toolbar */}
                    <div className="flex items-center gap-2 shrink-0">
                      {/* Enabled switch toggle */}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rule.enabled}
                        aria-label={
                          rule.enabled
                            ? t.interviewLearnDisable
                            : t.interviewLearnEnable
                        }
                        title={
                          rule.enabled
                            ? t.interviewLearnDisable
                            : t.interviewLearnEnable
                        }
                        onClick={() => void handleToggleEnabled(rule)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-1 focus:ring-[var(--accent)] ${
                          rule.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border)]'
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                            rule.enabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>

                      {/* Edit button */}
                      <button
                        onClick={() => handleOpenEdit(rule)}
                        title={t.interviewLearnEdit}
                        aria-label={t.interviewLearnEdit}
                        className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 transition-colors"
                      >
                        <Edit2 size={13} />
                      </button>

                      {/* Delete button with two-click confirmation */}
                      {isConfirming ? (
                        <div
                          className="flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            onClick={(e) => void handleDelete(e, rule.id)}
                            aria-label={t.interviewLearnDeleteConfirm}
                            title={t.interviewLearnDeleteConfirm}
                            className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                          >
                            <Check size={11} />
                            <span>{t.interviewLearnDeleteConfirm}</span>
                          </button>
                          <button
                            onClick={handleCancelDelete}
                            aria-label={t.interviewLearnCancel}
                            title={t.interviewLearnCancel}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 transition-colors"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={(e) => void handleDelete(e, rule.id)}
                          title={t.interviewLearnDelete}
                          aria-label={t.interviewLearnDelete}
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Rule text */}
                  <p className="text-xs text-[var(--text)] whitespace-pre-wrap leading-relaxed bg-[var(--surface)] p-3 rounded-xl border border-[var(--border)] font-sans">
                    {rule.text}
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
