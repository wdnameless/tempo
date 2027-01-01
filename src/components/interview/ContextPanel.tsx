// src/components/interview/ContextPanel.tsx
// Management panel for interview RAG context documents, resume/vacancy slots, and job profiles.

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
  Briefcase,
  User,
  Plus,
  ClipboardPaste,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  listDocs,
  saveDoc,
  deleteDoc,
  setDocEnabled,
  jobList,
  jobSave,
  jobDelete,
  jobActivate,
  type DocRecord,
  type JobProfile,
  type Invoker,
} from '../../services/interview/history';
import { extractTextFromFile } from '../../services/interview/docExtract';
import { sanitizeErrorMessage } from '../../services/interview/answers';

export interface ContextPanelProps {
  invoker?: Invoker;
}

export function ContextPanel({ invoker }: ContextPanelProps): React.ReactElement {
  const t = I18nService.t();
  const ru = I18nService.getLang() === 'ru';
  const hasBackend = Boolean(invoker || isTauri());
  const activeInvoker: Invoker = invoker ?? invoke;

  const [docs, setDocs] = useState<DocRecord[]>([]);
  const [jobs, setJobs] = useState<JobProfile[]>([]);
  const [loading, setLoading] = useState(hasBackend);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [confirmDeleteJobId, setConfirmDeleteJobId] = useState<string | null>(null);
  const [newJobName, setNewJobName] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pasteTarget, setPasteTarget] = useState<'resume' | 'vacancy' | null>(null);
  const [pasteName, setPasteName] = useState('');
  const [pasteBody, setPasteBody] = useState('');
  const [savingPaste, setSavingPaste] = useState(false);

  const resumeInputRef = useRef<HTMLInputElement | null>(null);
  const vacancyInputRef = useRef<HTMLInputElement | null>(null);
  const generalFileInputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(() => {
    return Promise.all([
      listDocs(activeInvoker),
      jobList(activeInvoker).catch(() => [] as JobProfile[]),
    ])
      .then(([docData, jobData]) => {
        setDocs(docData);
        setJobs(jobData);
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(sanitizeErrorMessage(msg));
      })
      .finally(() => {
        setLoading(false);
      });
  }, [activeInvoker]);

  useEffect(() => {
    if (!hasBackend) {
      return;
    }
    void refresh();
  }, [hasBackend, refresh]);

  const mapExtractError = useCallback((err: unknown): string => {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === 'ERR_EXT') return t.extractErr_ext;
    if (msg === 'ERR_SIZE') return t.extractErr_size;
    if (msg === 'ERR_EMPTY') return t.extractErr_empty;
    return t.extractErr_generic || msg;
  }, [t]);

  const uploadDoc = async (file: File, kindOverride?: string) => {
    setErrorMessage(null);
    try {
      const extracted = await extractTextFromFile(file);
      await saveDoc(activeInvoker, file.name, extracted.text, kindOverride ?? extracted.kind);
      await refresh();
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(mapExtractError(err)));
    }
  };

  const handleFileChangeFor = (kindOverride?: string) => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    await uploadDoc(file, kindOverride);
  };

  const openPaste = (kind: 'resume' | 'vacancy') => {
    if (pasteTarget === kind) {
      setPasteTarget(null);
      return;
    }
    setPasteTarget(kind);
    setPasteName(kind === 'resume' ? (ru ? 'Моё резюме' : 'My Resume') : (ru ? 'Вакансия' : 'Job Vacancy'));
    setPasteBody('');
    setErrorMessage(null);
  };

  const handleSavePaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteTarget || !pasteBody.trim() || savingPaste) return;
    setSavingPaste(true);
    setErrorMessage(null);
    try {
      const name =
        pasteName.trim() ||
        (pasteTarget === 'resume' ? (ru ? 'Моё резюме' : 'My Resume') : (ru ? 'Вакансия' : 'Job Vacancy'));
      const savedId = await saveDoc(activeInvoker, name, pasteBody.trim(), pasteTarget);
      await setDocEnabled(activeInvoker, savedId, true).catch(() => {});
      setPasteTarget(null);
      setPasteName('');
      setPasteBody('');
      await refresh();
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    } finally {
      setSavingPaste(false);
    }
  };

  const handleToggleDocEnabled = async (doc: DocRecord) => {
    try {
      await setDocEnabled(activeInvoker, doc.id, !doc.enabled);
      await refresh();
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleDeleteDoc = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (confirmDeleteDocId === id) {
      try {
        await deleteDoc(activeInvoker, id);
        setConfirmDeleteDocId(null);
        await refresh();
      } catch (err: unknown) {
        setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
      }
    } else {
      setConfirmDeleteDocId(id);
    }
  };

  const handleCreateJob = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = newJobName.trim();
    if (!name) return;
    try {
      await jobSave(activeInvoker, name, null, null, null);
      setNewJobName('');
      await refresh();
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleToggleJobActive = async (job: JobProfile) => {
    try {
      const nextId = job.is_active ? null : job.id;
      await jobActivate(activeInvoker, nextId);
      if (nextId) {
        if (job.resume_doc_id) {
          try {
            await setDocEnabled(activeInvoker, job.resume_doc_id, true);
          } catch {
            // catch and ignore
          }
        }
        if (job.vacancy_doc_id) {
          try {
            await setDocEnabled(activeInvoker, job.vacancy_doc_id, true);
          } catch {
            // catch and ignore
          }
        }
      }
      await refresh();
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleSelectResume = async (job: JobProfile, resumeDocId: string) => {
    try {
      const nextResume = resumeDocId.trim() ? resumeDocId.trim() : null;
      await jobSave(activeInvoker, job.name, nextResume, job.vacancy_doc_id ?? null, job.id);
      await refresh();
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleSelectVacancy = async (job: JobProfile, vacancyDocId: string) => {
    try {
      const nextVacancy = vacancyDocId.trim() ? vacancyDocId.trim() : null;
      await jobSave(activeInvoker, job.name, job.resume_doc_id ?? null, nextVacancy, job.id);
      await refresh();
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const handleDeleteJob = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (confirmDeleteJobId === id) {
      try {
        await jobDelete(activeInvoker, id);
        setConfirmDeleteJobId(null);
        await refresh();
      } catch (err: unknown) {
        setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
      }
    } else {
      setConfirmDeleteJobId(id);
    }
  };

  // Determine active linked docs for slots
  const activeJob = jobs.find((j) => j.is_active);

  const activeResumeDoc =
    (activeJob?.resume_doc_id ? docs.find((d) => d.id === activeJob.resume_doc_id) : null) ??
    docs.find((d) => d.kind === 'resume' && d.enabled) ??
    docs.find((d) => d.kind === 'resume') ??
    null;

  const activeVacancyDoc =
    (activeJob?.vacancy_doc_id ? docs.find((d) => d.id === activeJob.vacancy_doc_id) : null) ??
    docs.find((d) => d.kind === 'vacancy' && d.enabled) ??
    docs.find((d) => d.kind === 'vacancy') ??
    null;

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
            {docs.length} docs · {jobs.length} jobs
          </span>
        </div>

        <input
          ref={generalFileInputRef}
          type="file"
          accept=".pdf,.docx,.txt,.md"
          onChange={handleFileChangeFor()}
          className="hidden"
          aria-label={t.interviewContextUpload}
        />

        <button
          type="button"
          onClick={() => generalFileInputRef.current?.click()}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--surface)] hover:bg-white/5 border border-[var(--border)] text-[var(--text)] transition-colors shadow-sm"
          aria-label={t.interviewContextUpload}
        >
          <Upload size={13} />
          <span>{t.interviewContextUpload}</span>
        </button>
      </header>

      {/* Hidden file inputs for slots */}
      <input
        ref={resumeInputRef}
        type="file"
        data-testid="resume-upload"
        accept=".pdf,.docx,.txt,.md"
        onChange={handleFileChangeFor('resume')}
        className="hidden"
        aria-label={t.resume_upload}
      />
      <input
        ref={vacancyInputRef}
        type="file"
        data-testid="vacancy-upload"
        accept=".pdf,.docx,.txt,.md"
        onChange={handleFileChangeFor('vacancy')}
        className="hidden"
        aria-label={t.vacancy_upload}
      />

      {/* Error alert */}
      {errorMessage && (
        <div className="px-4 py-2 bg-rose-500/10 border-b border-rose-500/20 text-rose-300 text-xs flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle size={14} className="shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="p-1 hover:bg-rose-500/20 rounded transition-colors"
            aria-label="Close"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-6 space-y-6">
        {loading ? (
          <div className="flex items-center justify-center h-full p-8 text-[var(--text-muted)]">
            <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
          </div>
        ) : (
          <>
            {/* Resume Slot + Vacancy Slot Cards */}
            <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Resume Slot */}
              <div
                data-testid="resume-slot"
                className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--card)]/50 flex flex-col justify-between"
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <User size={15} className="text-[var(--accent)]" />
                    <h3 className="text-xs font-semibold text-[var(--text)]">{t.resume_title}</h3>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="resume-paste-btn"
                      onClick={() => openPaste('resume')}
                      className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                    >
                      <ClipboardPaste size={12} />
                      <span>{ru ? 'Вставить текст' : 'Paste'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => resumeInputRef.current?.click()}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                      aria-label={t.resume_upload}
                    >
                      <Upload size={12} />
                      <span>{t.resume_upload}</span>
                    </button>
                  </div>
                </div>

                {pasteTarget === 'resume' && (
                  <form onSubmit={(e) => void handleSavePaste(e)} className="mb-3 space-y-2 p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
                    <input
                      type="text"
                      value={pasteName}
                      onChange={(e) => setPasteName(e.target.value)}
                      placeholder={ru ? 'Название (например, Senior Frontend CV)' : 'Title (e.g. Senior Frontend CV)'}
                      className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <textarea
                      rows={5}
                      data-testid="resume-paste-textarea"
                      value={pasteBody}
                      onChange={(e) => setPasteBody(e.target.value)}
                      placeholder={ru ? 'Вставьте текст вашего резюме, ключевой стек и проекты…' : 'Paste your resume text, tech stack, and projects…'}
                      className="w-full px-2.5 py-2 rounded-lg text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)] resize-y"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPasteTarget(null)}
                        className="px-2.5 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                      >
                        {ru ? 'Отмена' : 'Cancel'}
                      </button>
                      <button
                        type="submit"
                        data-testid="resume-paste-save"
                        disabled={!pasteBody.trim() || savingPaste}
                        className="px-3 py-1 rounded-lg text-[11px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40 cursor-pointer"
                      >
                        {savingPaste ? (ru ? 'Сохранение…' : 'Saving…') : (ru ? 'Сохранить' : 'Save')}
                      </button>
                    </div>
                  </form>
                )}

                {activeResumeDoc ? (
                  <div
                    data-testid="resume-doc-row"
                    className="p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText size={14} className="text-[var(--accent)] shrink-0" />
                      <span className="text-xs font-medium truncate" title={activeResumeDoc.name}>
                        {activeResumeDoc.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase bg-[var(--card)] text-[var(--text-muted)] border border-[var(--border)] shrink-0">
                        {activeResumeDoc.kind}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(activeResumeDoc.enabled)}
                        aria-label={activeResumeDoc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                        title={activeResumeDoc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                        onClick={() => void handleToggleDocEnabled(activeResumeDoc)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                          activeResumeDoc.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border)]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                            activeResumeDoc.enabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>

                      {confirmDeleteDocId === activeResumeDoc.id ? (
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => void handleDeleteDoc(e, activeResumeDoc.id)}
                            aria-label={t.interviewContextDeleteConfirm}
                            className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                          >
                            <Check size={11} />
                            <span>{t.interviewContextDeleteConfirm}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDocId(null)}
                            aria-label={t.interviewLearnCancel}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => void handleDeleteDoc(e, activeResumeDoc.id)}
                          aria-label={t.interviewContextDelete}
                          title={t.interviewContextDelete}
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-[var(--text-muted)] py-2">
                    {t.resume_empty}
                  </div>
                )}
              </div>

              {/* Vacancy Slot */}
              <div
                data-testid="vacancy-slot"
                className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--card)]/50 flex flex-col justify-between"
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <Briefcase size={15} className="text-[var(--accent)]" />
                    <h3 className="text-xs font-semibold text-[var(--text)]">{t.vacancy_title}</h3>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="vacancy-paste-btn"
                      onClick={() => openPaste('vacancy')}
                      className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
                    >
                      <ClipboardPaste size={12} />
                      <span>{ru ? 'Вставить текст' : 'Paste'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => vacancyInputRef.current?.click()}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                      aria-label={t.vacancy_upload}
                    >
                      <Upload size={12} />
                      <span>{t.vacancy_upload}</span>
                    </button>
                  </div>
                </div>

                {pasteTarget === 'vacancy' && (
                  <form onSubmit={(e) => void handleSavePaste(e)} className="mb-3 space-y-2 p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)]">
                    <input
                      type="text"
                      value={pasteName}
                      onChange={(e) => setPasteName(e.target.value)}
                      placeholder={ru ? 'Название вакансии (например, Яндекс Go Backend)' : 'Vacancy title (e.g. Stripe Backend)'}
                      className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <textarea
                      rows={5}
                      data-testid="vacancy-paste-textarea"
                      value={pasteBody}
                      onChange={(e) => setPasteBody(e.target.value)}
                      placeholder={ru ? 'Вставьте описание вакансии, требования и стек…' : 'Paste the job description, requirements, and stack…'}
                      className="w-full px-2.5 py-2 rounded-lg text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)] resize-y"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPasteTarget(null)}
                        className="px-2.5 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                      >
                        {ru ? 'Отмена' : 'Cancel'}
                      </button>
                      <button
                        type="submit"
                        data-testid="vacancy-paste-save"
                        disabled={!pasteBody.trim() || savingPaste}
                        className="px-3 py-1 rounded-lg text-[11px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40 cursor-pointer"
                      >
                        {savingPaste ? (ru ? 'Сохранение…' : 'Saving…') : (ru ? 'Сохранить' : 'Save')}
                      </button>
                    </div>
                  </form>
                )}

                {activeVacancyDoc ? (
                  <div
                    data-testid="vacancy-doc-row"
                    className="p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText size={14} className="text-[var(--accent)] shrink-0" />
                      <span className="text-xs font-medium truncate" title={activeVacancyDoc.name}>
                        {activeVacancyDoc.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase bg-[var(--card)] text-[var(--text-muted)] border border-[var(--border)] shrink-0">
                        {activeVacancyDoc.kind}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(activeVacancyDoc.enabled)}
                        aria-label={activeVacancyDoc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                        title={activeVacancyDoc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                        onClick={() => void handleToggleDocEnabled(activeVacancyDoc)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                          activeVacancyDoc.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border)]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                            activeVacancyDoc.enabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>

                      {confirmDeleteDocId === activeVacancyDoc.id ? (
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => void handleDeleteDoc(e, activeVacancyDoc.id)}
                            aria-label={t.interviewContextDeleteConfirm}
                            className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                          >
                            <Check size={11} />
                            <span>{t.interviewContextDeleteConfirm}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDocId(null)}
                            aria-label={t.interviewLearnCancel}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => void handleDeleteDoc(e, activeVacancyDoc.id)}
                          aria-label={t.interviewContextDelete}
                          title={t.interviewContextDelete}
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-[var(--text-muted)] py-2">
                    {t.vacancy_empty}
                  </div>
                )}
              </div>
            </section>

            {/* Job Profiles Section */}
            <section
              data-testid="job-profile-section"
              className="p-5 rounded-2xl border border-[var(--border)] bg-[var(--card)]/30 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Briefcase size={16} className="text-[var(--accent)]" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
                    {t.job_profiles_title}
                  </h3>
                  <span className="text-[10px] text-[var(--text-muted)] font-mono">
                    ({jobs.length})
                  </span>
                </div>

                {/* Name-only create form */}
                <form onSubmit={handleCreateJob} className="flex items-center gap-2">
                  <input
                    type="text"
                    data-testid="job-profile-create-input"
                    value={newJobName}
                    onChange={(e) => setNewJobName(e.target.value)}
                    placeholder={t.job_create_placeholder}
                    className="px-3 py-1.5 rounded-xl text-xs bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors w-48 sm:w-60"
                    aria-label={t.job_create_placeholder}
                  />
                  <button
                    type="submit"
                    data-testid="job-profile-create-btn"
                    disabled={!newJobName.trim()}
                    className="flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 transition-opacity"
                    aria-label={t.job_create_button}
                  >
                    <Plus size={13} />
                    <span>{t.job_create_button}</span>
                  </button>
                </form>
              </div>

              {jobs.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] text-center py-4">
                  {t.job_empty}
                </p>
              ) : (
                <div data-testid="job-profile-list" className="space-y-2">
                  {jobs.map((job) => {
                    const isConfirming = confirmDeleteJobId === job.id;
                    const resumeOptions = docs.filter(
                      (d) => d.kind === 'resume' || d.id === job.resume_doc_id
                    );
                    const vacancyOptions = docs.filter(
                      (d) => d.kind === 'vacancy' || d.id === job.vacancy_doc_id
                    );

                    return (
                      <div
                        key={job.id}
                        data-testid={`job-profile-item-${job.id}`}
                        className={`p-3.5 rounded-xl border transition-colors flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                          job.is_active
                            ? 'bg-[var(--accent)]/10 border-[var(--accent)]/50'
                            : 'bg-[var(--surface)] border-[var(--border)]'
                        }`}
                      >
                        {/* Left: Job name and status */}
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={job.is_active}
                            data-testid={`job-profile-activate-${job.id}`}
                            onClick={() => void handleToggleJobActive(job)}
                            aria-label={job.is_active ? t.job_active : t.job_activate}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                              job.is_active
                                ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm'
                                : 'bg-[var(--card)] hover:bg-white/5 border border-[var(--border)] text-[var(--text-muted)]'
                            }`}
                          >
                            {job.is_active ? t.job_active : t.job_activate}
                          </button>

                          <span className="text-xs font-semibold text-[var(--text)]">
                            {job.name}
                          </span>
                        </div>

                        {/* Middle: Resume / Vacancy selects */}
                        <div className="flex items-center gap-2 flex-wrap flex-1 md:justify-end">
                          <select
                            data-testid={`job-profile-resume-select-${job.id}`}
                            value={job.resume_doc_id ?? ''}
                            onChange={(e) => void handleSelectResume(job, e.target.value)}
                            aria-label={t.job_select_resume}
                            className="px-2.5 py-1 rounded-lg text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                          >
                            <option value="">{t.job_no_resume}</option>
                            {resumeOptions.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>

                          <select
                            data-testid={`job-profile-vacancy-select-${job.id}`}
                            value={job.vacancy_doc_id ?? ''}
                            onChange={(e) => void handleSelectVacancy(job, e.target.value)}
                            aria-label={t.job_select_vacancy}
                            className="px-2.5 py-1 rounded-lg text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                          >
                            <option value="">{t.job_no_vacancy}</option>
                            {vacancyOptions.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>

                          {/* Right: Two-click delete */}
                          {isConfirming ? (
                            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                data-testid={`job-profile-delete-confirm-${job.id}`}
                                onClick={(e) => void handleDeleteJob(e, job.id)}
                                aria-label={t.job_delete_confirm}
                                className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                              >
                                <Check size={11} />
                                <span>{t.job_delete_confirm}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteJobId(null)}
                                aria-label={t.interviewLearnCancel}
                                className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
                              >
                                <X size={11} />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              data-testid={`job-profile-delete-${job.id}`}
                              onClick={(e) => void handleDeleteJob(e, job.id)}
                              aria-label={t.job_delete}
                              title={t.job_delete}
                              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* All Context Documents Section */}
            <section className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {t.interviewContextTitle}
              </h3>

              {docs.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-8 text-center rounded-2xl border border-[var(--border)] bg-[var(--card)]/20">
                  <Files size={20} className="text-[var(--text-muted)] mb-2" />
                  <p className="text-xs text-[var(--text-muted)]">
                    {t.interviewContextEmpty}
                  </p>
                </div>
              ) : (
                <ul role="list" className="space-y-2">
                  {docs.map((doc) => {
                    const isConfirming = confirmDeleteDocId === doc.id;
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
                        className={`p-3.5 rounded-xl border transition-colors bg-[var(--card)]/50 ${
                          doc.enabled
                            ? 'border-[var(--accent)]/50 shadow-sm'
                            : 'border-[var(--border)]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3 mb-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <FileText size={14} className="text-[var(--accent)] shrink-0" />
                            <h4 className="text-xs font-semibold text-[var(--text)]">
                              {doc.name}
                            </h4>
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)]">
                              {doc.kind}
                            </span>
                            <span className="text-[10px] text-[var(--text-muted)] font-mono">
                              {formattedDate}
                            </span>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={Boolean(doc.enabled)}
                              aria-label={doc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                              title={doc.enabled ? t.interviewContextDisable : t.interviewContextEnable}
                              onClick={() => void handleToggleDocEnabled(doc)}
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

                            {isConfirming ? (
                              <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={(e) => void handleDeleteDoc(e, doc.id)}
                                  aria-label={t.interviewContextDeleteConfirm}
                                  className="flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                                >
                                  <Check size={11} />
                                  <span>{t.interviewContextDeleteConfirm}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDocId(null)}
                                  aria-label={t.interviewLearnCancel}
                                  className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] transition-colors"
                                >
                                  <X size={11} />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) => void handleDeleteDoc(e, doc.id)}
                                aria-label={t.interviewContextDelete}
                                title={t.interviewContextDelete}
                                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        </div>

                        <p className="text-xs text-[var(--text-muted)] font-mono line-clamp-2 whitespace-pre-wrap bg-[var(--surface)] p-2.5 rounded-lg border border-[var(--border)]">
                          {doc.body.length > 200 ? `${doc.body.slice(0, 200)}…` : doc.body}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
