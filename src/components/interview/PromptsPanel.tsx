// src/components/interview/PromptsPanel.tsx
// Management panel for interview system prompt templates.

import React, { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  FileText,
  Plus,
  Trash2,
  Edit2,
  Star,
  Check,
  X,
  Loader2,
  AlertCircle,
  Sparkles,
  Search,
  BookOpen,
  Wand2,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { AIGateway } from '../../services/aiGateway';
import { StoreService, DEFAULT_AI_SETTINGS } from '../../services/store';
import {
  BUILTIN_TEMPLATES,
  applyTemplate,
  generatePromptWithWizard,
  type PromptTemplate,
} from '../../services/interview/promptsTemplates';
import { filterPrompts } from '../../services/interview/historyExport';
import {
  listPrompts,
  savePrompt,
  deletePrompt,
  setDefaultPrompt,
  type PromptRecord,
  type Invoker,
} from '../../services/interview/history';
import { sanitizeErrorMessage } from '../../services/interview/answers';

export interface PromptsPanelProps {
  invoker?: Invoker;
}

export function PromptsPanel({ invoker }: PromptsPanelProps): React.ReactElement {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';
  const hasBackend = Boolean(invoker || isTauri());
  const activeInvoker: Invoker = invoker ?? invoke;

  const [prompts, setPrompts] = useState<PromptRecord[]>([]);
  const [loading, setLoading] = useState(hasBackend);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formBody, setFormBody] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [wizardDesc, setWizardDesc] = useState('');
  const [wizardLoading, setWizardLoading] = useState(false);
  const [activatingTplId, setActivatingTplId] = useState<string | null>(null);
  const lang = I18nService.getLang();
  const refreshPrompts = useCallback(() => {
    return listPrompts(activeInvoker)
      .then((data) => {
        setPrompts(data);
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
    void refreshPrompts();
  }, [hasBackend, refreshPrompts]);
  const handleOpenCreate = () => {
    setEditingId(null);
    setFormName('');
    setFormBody('');
    setErrorMessage(null);
    setIsFormOpen(true);
  };

  const handleOpenEdit = (prompt: PromptRecord) => {
    setEditingId(prompt.id);
    setFormName(prompt.name);
    setFormBody(prompt.body);
    setErrorMessage(null);
    setIsFormOpen(true);
  };

  const handleCloseForm = () => {
    setIsFormOpen(false);
    setEditingId(null);
    setFormName('');
    setFormBody('');
  };
  // Apply built-in template into form
  const handleApplyTemplate = (tpl: PromptTemplate) => {
    const applied = applyTemplate(tpl, lang);
    setFormName(applied.name);
    setFormBody(applied.body);
    setEditingId(null);
    setErrorMessage(null);
    setIsFormOpen(true);
  };

  // 1-click activate built-in template (saves & marks default immediately)
  const handleActivateTemplate = async (tpl: PromptTemplate) => {
    setActivatingTplId(tpl.id);
    setErrorMessage(null);
    try {
      const applied = applyTemplate(tpl, lang);
      const id = await savePrompt(activeInvoker, applied.name, applied.body, null);
      await setDefaultPrompt(activeInvoker, id);
      await refreshPrompts();
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    } finally {
      setActivatingTplId(null);
    }
  };

  // Run AI wizard to generate prompt body
  const handleRunWizard = async (e: React.FormEvent) => {
    e.preventDefault();
    const desc = wizardDesc.trim();
    if (!desc || wizardLoading) return;
    setWizardLoading(true);
    setErrorMessage(null);
    try {
      const completeFn = async (system: string, user: string) => {
        const baseUrl = StoreService.getPreference<string>(
          'tempo_ai_base_url',
          DEFAULT_AI_SETTINGS.baseUrl,
        );
        const model = StoreService.getPreference<string>(
          'tempo_ai_model',
          DEFAULT_AI_SETTINGS.model,
        );
        return AIGateway.generateCompletion(system, user, { baseUrl, model });
      };
      const generated = await generatePromptWithWizard(desc, completeFn, lang);
      setFormName(desc.slice(0, 32));
      setFormBody(generated);
      setEditingId(null);
      setIsWizardOpen(false);
      setWizardDesc('');
      setIsFormOpen(true);
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : (t.wizard_error || 'Ошибка генерации промпта')));
    } finally {
      setWizardLoading(false);
    }
  };

  const filteredPrompts = filterPrompts(prompts, searchQuery);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = formName.trim();
    const body = formBody.trim();
    if (!name || !body) return;

    try {
      await savePrompt(activeInvoker, name, body, editingId);
      handleCloseForm();
      setLoading(true);
      await refreshPrompts();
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
      await deletePrompt(activeInvoker, id);
      if (editingId === id) {
        handleCloseForm();
      }
      setPrompts((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleCancelDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
  };

  // Toggle default: if already default, unset; if not, set
  const handleToggleDefault = async (e: React.MouseEvent, prompt: PromptRecord) => {
    e.stopPropagation();
    try {
      const newDefaultId = prompt.is_default ? null : prompt.id;
      await setDefaultPrompt(activeInvoker, newDefaultId);
      setPrompts((prev) =>
        prev.map((p) => ({
          ...p,
          is_default: p.id === newDefaultId,
        })),
      );
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };
  // Non-Tauri fallback
  if (!hasBackend) {
    return (
      <div
        data-testid="interview-prompts"
        className="flex flex-col items-center justify-center h-full w-full p-8 text-center bg-[var(--bg)] text-[var(--text)]"
      >
        <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-3 text-[var(--text-muted)] shadow-sm">
          <FileText size={22} />
        </div>
        <h3 className="text-sm font-semibold mb-1">{t.interviewPromptTitle}</h3>
        <p className="text-xs text-[var(--text-muted)] max-w-sm">
          {t.interviewPromptNonTauri}
        </p>
      </div>
    );
  }


  return (
    <div
      data-testid="interview-prompts"
      className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Header */}
      <header className="px-6 py-3 border-b border-[var(--border)] bg-[var(--card)]/40 backdrop-blur-sm flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <FileText size={16} className="text-[var(--accent)]" />
          <h2 className="text-xs font-semibold">{t.interviewPromptTitle}</h2>
          <span className="text-[10px] text-[var(--text-muted)] font-mono ml-1">
            {filteredPrompts.length}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="prompts-wizard"
            onClick={() => {
              setIsWizardOpen(true);
              setErrorMessage(null);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--accent)] hover:bg-white/5 transition-colors shadow-sm"
          >
            <Sparkles size={13} />
            <span>{t.wizard_button || 'AI-мастер'}</span>
          </button>

          <button
            onClick={handleOpenCreate}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity shadow-sm"
          >
            <Plus size={13} />
            <span>{t.interviewPromptNew}</span>
          </button>
        </div>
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

      {/* Main Content: Form modal/section or list */}
      <main className="flex-1 overflow-y-auto p-6 space-y-6">
        {/* AI Wizard Form */}
        {isWizardOpen && (
          <form
            onSubmit={(e) => void handleRunWizard(e)}
            className="max-w-2xl mx-auto p-5 rounded-2xl bg-[var(--card)] border border-[var(--accent)]/40 shadow-md space-y-3"
          >
            <div className="flex items-center justify-between pb-2 border-b border-[var(--border)]">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
                <Wand2 size={15} className="text-[var(--accent)]" />
                <span>{t.wizard_title || 'Мастер системных промптов'}</span>
              </div>
              <button
                type="button"
                onClick={() => setIsWizardOpen(false)}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text)] rounded-lg hover:bg-white/5 transition-colors"
                aria-label="Close wizard"
              >
                <X size={14} />
              </button>
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              {t.wizard_descPlaceholder || 'Опишите роль, компанию или требования к ответам...'}
            </p>
            <textarea
              rows={3}
              required
              value={wizardDesc}
              onChange={(e) => setWizardDesc(e.target.value)}
              placeholder={t.wizard_descPlaceholder || 'Например: Senior Go backend developer, фокус на concurrency и highload...'}
              aria-label={t.wizard_descPlaceholder || 'Описание промпта'}
              className="w-full bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] p-3 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)] resize-y"
            />
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsWizardOpen(false)}
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors"
              >
                {t.wizard_cancel || 'Отмена'}
              </button>
              <button
                type="submit"
                disabled={!wizardDesc.trim() || wizardLoading}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 transition-opacity shadow-sm"
              >
                {wizardLoading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Sparkles size={13} />
                )}
                <span>{wizardLoading ? (t.wizard_generating || 'Генерация...') : (t.wizard_generate || 'Сгенерировать')}</span>
              </button>
            </div>
          </form>
        )}

        {isFormOpen ? (
          <form
            onSubmit={(e) => void handleSave(e)}
            className="max-w-xl mx-auto p-6 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <h3 className="text-xs font-semibold text-[var(--text)]">
                {editingId ? t.interviewPromptEdit : t.interviewPromptNew}
              </h3>
              <button
                type="button"
                onClick={handleCloseForm}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text)] rounded-lg hover:bg-white/5 transition-colors"
                aria-label={t.interviewPromptCancel}
              >
                <X size={14} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium mb-1 text-[var(--text)]">
                {t.interviewPromptName}
              </label>
              <input
                type="text"
                required
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder={t.interviewPromptName}
                aria-label={t.interviewPromptName}
                className="w-full bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1 text-[var(--text)]">
                {t.interviewPromptBody}
              </label>
              <textarea
                required
                rows={8}
                value={formBody}
                onChange={(e) => setFormBody(e.target.value)}
                placeholder={t.interviewPromptBody}
                aria-label={t.interviewPromptBody}
                className="w-full bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] p-3 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)] font-mono resize-y"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={handleCloseForm}
                className="px-3.5 py-1.5 rounded-xl text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors"
              >
                {t.interviewPromptCancel}
              </button>
              <button
                type="submit"
                disabled={!formName.trim() || !formBody.trim()}
                className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 transition-opacity shadow-sm"
              >
                {t.interviewPromptSave}
              </button>
            </div>
          </form>
        ) : loading ? (
          <div className="flex items-center justify-center h-full p-8 text-[var(--text-muted)]">
            <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
          </div>
        ) : (
          <div className="max-w-3xl mx-auto space-y-6">
            {/* Search Box */}
            <div className="relative flex items-center">
              <Search size={14} className="absolute left-3 text-[var(--text-muted)] pointer-events-none" />
              <input
                type="text"
                data-testid="prompts-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.promptsSearch_placeholder || 'Поиск по промптам...'}
                aria-label={t.promptsSearch_placeholder || 'Поиск по промптам...'}
                className="w-full bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] pl-9 pr-8 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 text-[var(--text-muted)] hover:text-[var(--text)] p-0.5"
                  aria-label="Clear search"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            {/* Built-in Templates Section */}
            <section
              data-testid="prompts-templates"
              className="p-4 rounded-2xl bg-[var(--card)]/60 border border-[var(--border)] space-y-3"
            >
              <div className="flex items-center gap-2">
                <BookOpen size={14} className="text-[var(--accent)]" />
                <h3 className="text-xs font-semibold text-[var(--text)]">
                  {t.template_sectionTitle || 'Встроенные шаблоны'}
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {BUILTIN_TEMPLATES.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)]/70 flex flex-col justify-between gap-2"
                  >
                    <div>
                      <h4 className="text-xs font-semibold text-[var(--text)] mb-0.5">
                        {tpl.name[lang] || tpl.name.en}
                      </h4>
                      <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                        {tpl.description[lang] || tpl.description.en}
                      </p>
                    </div>
                    <div className="flex justify-end gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => handleApplyTemplate(tpl)}
                        aria-label={`${t.template_apply || 'Применить'} ${tpl.name[lang] || tpl.name.en}`}
                        className="px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--card)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                      >
                        {t.template_apply || (isRu ? 'Настроить' : 'Customize')}
                      </button>
                      <button
                        type="button"
                        data-testid={`template-activate-${tpl.id}`}
                        disabled={activatingTplId === tpl.id}
                        onClick={() => void handleActivateTemplate(tpl)}
                        className="px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--accent)]/15 text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] disabled:opacity-40 transition-colors cursor-pointer"
                      >
                        {activatingTplId === tpl.id
                          ? (isRu ? 'Активация…' : 'Activating…')
                          : (isRu ? 'Активировать' : 'Activate')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Prompts List / Empty States */}
            {prompts.length === 0 ? (
              <div className="flex flex-col items-center justify-center min-h-[180px] text-center p-6 border border-dashed border-[var(--border)] rounded-2xl">
                <div className="w-10 h-10 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-2 text-[var(--accent)] shadow-sm">
                  <Sparkles size={18} />
                </div>
                <h3 className="text-xs font-semibold mb-1">{t.interviewPromptEmpty}</h3>
                <p className="text-[11px] text-[var(--text-muted)] max-w-sm mb-3">
                  {t.interviewPromptTitle}
                </p>
                <button
                  onClick={handleOpenCreate}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity shadow-sm"
                >
                  <Plus size={13} />
                  <span>{t.interviewPromptNew}</span>
                </button>
              </div>
            ) : filteredPrompts.length === 0 ? (
              <div className="flex flex-col items-center justify-center min-h-[140px] text-center p-6 border border-[var(--border)] rounded-2xl">
                <Search size={20} className="mb-2 opacity-30 text-[var(--text-muted)]" />
                <p className="text-xs text-[var(--text-muted)]">
                  {t.promptsSearch_empty || (isRu ? 'Промпты не найдены' : 'No prompts found')}
                </p>
              </div>
            ) : (
              <ul role="list" className="space-y-3">
                {filteredPrompts.map((prompt) => {
                  const isConfirming = confirmDeleteId === prompt.id;
                  const formattedDate = new Date(prompt.updated_at).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  });

                  return (
                    <li
                      key={prompt.id}
                      role="listitem"
                      className={`p-4 rounded-2xl border transition-colors bg-[var(--card)]/50 ${
                        prompt.is_default
                          ? 'border-[var(--accent)]/50 shadow-sm'
                          : 'border-[var(--border)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-xs font-semibold text-[var(--text)]">
                            {prompt.name}
                          </h3>
                          {prompt.is_default && (
                            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                              <Star size={10} className="fill-current" />
                              <span>{t.interviewPromptDefaultBadge}</span>
                            </span>
                          )}
                          <span className="text-[10px] text-[var(--text-muted)] font-mono">
                            {formattedDate}
                          </span>
                        </div>

                        {/* Actions toolbar */}
                        <div className="flex items-center gap-1 shrink-0">
                          {/* Set / Unset default toggle */}
                          <button
                            onClick={(e) => void handleToggleDefault(e, prompt)}
                            title={
                              prompt.is_default
                                ? t.interviewPromptUnsetDefault
                                : t.interviewPromptSetDefault
                            }
                            aria-label={
                              prompt.is_default
                                ? t.interviewPromptUnsetDefault
                                : t.interviewPromptSetDefault
                            }
                            className={`p-1.5 rounded-lg text-xs transition-colors ${
                              prompt.is_default
                                ? 'text-amber-400 bg-amber-500/10 hover:bg-amber-500/20'
                                : 'text-[var(--text-muted)] hover:text-amber-400 hover:bg-white/5'
                            }`}
                          >
                            <Star
                              size={14}
                              className={prompt.is_default ? 'fill-current' : ''}
                            />
                          </button>

                          {/* Edit button */}
                          <button
                            onClick={() => handleOpenEdit(prompt)}
                            title={t.interviewPromptEdit}
                            aria-label={t.interviewPromptEdit}
                            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 transition-colors"
                          >
                            <Edit2 size={13} />
                          </button>

                          {/* Delete button with two-click confirmation */}
                          {isConfirming ? (
                            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                              <button
                                onClick={(e) => void handleDelete(e, prompt.id)}
                                aria-label={t.interviewPromptDeleteConfirm}
                                title={t.interviewPromptDeleteConfirm}
                                className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                              >
                                <Check size={11} />
                                <span>{t.interviewPromptDeleteConfirm}</span>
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
                              onClick={(e) => void handleDelete(e, prompt.id)}
                              title={t.interviewPromptDelete}
                              aria-label={t.interviewPromptDelete}
                              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Body preview */}
                      <p className="text-xs text-[var(--text-muted)] font-mono line-clamp-3 whitespace-pre-wrap bg-[var(--surface)] p-2.5 rounded-xl border border-[var(--border)]">
                        {prompt.body}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
