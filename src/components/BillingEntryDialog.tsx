import React, { useState, useEffect, useMemo } from 'react';
import { X, Clock, FileText, Check } from 'lucide-react';
import { I18nService } from '../services/i18n';
import { Toggle, Field } from './ui';
import {
  type TimeEntryInput,
  type LineItem,
  type ProjectRow,
  listProjects,
} from '../services/billing';

export interface BillingEntryDialogProps {
  isOpen: boolean;
  initialEntry?: LineItem | null;
  onClose: () => void;
  onSave: (entry: TimeEntryInput, entryId?: string) => Promise<void> | void;
}

export const BillingEntryDialog: React.FC<BillingEntryDialogProps> = ({
  isOpen,
  initialEntry,
  onClose,
  onSave,
}) => {
  const t = I18nService.t();

  const getInitialDate = () => {
    if (initialEntry?.date) return initialEntry.date.split('T')[0];
    const today = new Date();
    return today.toISOString().split('T')[0];
  };

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(initialEntry?.projectId || '');
  const [projectText, setProjectText] = useState(
    initialEntry?.projectName || initialEntry?.projectId || ''
  );

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void listProjects()
      .then((list) => {
        if (!active) return;
        const projs = list || [];
        setProjects(projs);
        if (initialEntry?.projectId) {
          const match = projs.find(
            (p) => p.id === initialEntry.projectId || p.name === initialEntry.projectName
          );
          if (match) {
            setSelectedProjectId(match.id);
            setProjectText(match.name);
          }
        }
      })
      .catch((err) => {
        console.error('Failed to load projects for entry dialog:', err);
      });
    return () => {
      active = false;
    };
  }, [isOpen, initialEntry]);

  const activeProject = useMemo(() => {
    if (selectedProjectId) {
      return projects.find((p) => p.id === selectedProjectId) || null;
    }
    if (projectText.trim()) {
      return (
        projects.find(
          (p) =>
            p.name.toLowerCase() === projectText.trim().toLowerCase() ||
            p.id === projectText.trim()
        ) || null
      );
    }
    return null;
  }, [selectedProjectId, projectText, projects]);

  const handleSelectProject = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    if (val === '__custom__') {
      setSelectedProjectId('');
    } else {
      setSelectedProjectId(val);
      const match = projects.find((p) => p.id === val);
      if (match) {
        setProjectText(match.name);
      }
    }
  };

  const handleProjectTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setProjectText(val);
    const match = projects.find(
      (p) => p.name.toLowerCase() === val.trim().toLowerCase() || p.id === val.trim()
    );
    if (match) {
      setSelectedProjectId(match.id);
    } else {
      setSelectedProjectId('');
    }
  };
  const [date, setDate] = useState(getInitialDate());
  const [startTime, setStartTime] = useState(
    initialEntry?.startedAt ? new Date(initialEntry.startedAt).toTimeString().substring(0, 5) : '09:00'
  );
  const [endTime, setEndTime] = useState(
    initialEntry?.endedAt
      ? new Date(initialEntry.endedAt).toTimeString().substring(0, 5)
      : initialEntry?.hours
      ? (() => {
          const start = 9;
          const end = start + Math.max(1, Math.round(initialEntry.hours));
          return `${String(Math.min(23, end)).padStart(2, '0')}:00`;
        })()
      : '11:00'
  );
  const [note, setNote] = useState(initialEntry?.note || '');
  const [billable, setBillable] = useState(initialEntry ? initialEntry.billable : true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedProjectId =
      selectedProjectId || activeProject?.id || projectText.trim();
    if (!resolvedProjectId) {
      setError(t.billingProjectPlaceholder);
      return;
    }

    try {
      setSaving(true);
      setError(null);

      const startDateTime = new Date(`${date}T${startTime}:00`);
      const endDateTime = new Date(`${date}T${endTime}:00`);
      let diffSeconds = Math.round((endDateTime.getTime() - startDateTime.getTime()) / 1000);
      if (diffSeconds <= 0) {
        diffSeconds = 3600; // default 1 hour if end is before start
      }

      const input: TimeEntryInput = {
        projectId: resolvedProjectId,
        startedAt: startDateTime.toISOString(),
        endedAt: endDateTime.toISOString(),
        seconds: diffSeconds,
        note: note.trim() || undefined,
        billable,
      };

      await onSave(input, initialEntry?.entryId);
      onClose();
    } catch (err) {
      console.error('Failed to save time entry:', err);
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="billing-entry-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 select-none"
    >
      <div className="w-full max-w-md bg-[var(--surface)] text-[var(--text)] rounded-xl border border-[var(--border)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--border)] bg-[var(--elevated)]">
          <div className="flex items-center gap-2">
            <Clock size={16} className="text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">
              {initialEntry ? t.billingEditEntry : t.billingAddEntry}
            </h2>
          </div>
          <button
            type="button"
            data-testid="billing-dialog-close"
            onClick={onClose}
            className="p-1 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] rounded transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {error && (
            <div className="p-2.5 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
              {error}
            </div>
          )}

          <Field label={t.billingProject} required className="text-xs">
            <div className="space-y-2">
              <select
                data-testid="entry-project-select"
                value={selectedProjectId || (activeProject ? activeProject.id : '')}
                onChange={handleSelectProject}
                className="w-full px-3 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="">{t.billingSelectProject}</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({(p.rate_cents / 100).toFixed(2)} {p.currency}/h)
                  </option>
                ))}
                <option value="__custom__">{t.billingCustomProject}</option>
              </select>

              <input
                type="text"
                data-testid="entry-project-input"
                value={projectText}
                placeholder={t.billingProjectPlaceholder}
                onChange={handleProjectTextChange}
                className="w-full px-3 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
                autoFocus
              />

              {activeProject && (
                <div
                  data-testid="entry-project-rate"
                  className="text-[11px] text-[var(--accent)] font-medium flex items-center gap-1"
                >
                  <span>{t.billingRateLabel}:</span>
                  <span className="font-mono">
                    {(activeProject.rate_cents / 100).toFixed(2)} {activeProject.currency}/h
                  </span>
                </div>
              )}
            </div>
          </Field>

          <Field label={t.billingDate} required className="text-xs">
            <input
              type="date"
              data-testid="entry-date-input"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full px-3 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label={t.billingStart} className="text-xs">
              <input
                type="time"
                data-testid="entry-start-time-input"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full px-3 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            </Field>
            <Field label={t.billingEnd} className="text-xs">
              <input
                type="time"
                data-testid="entry-end-time-input"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full px-3 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
              />
            </Field>
          </div>

          <Field label={t.billingDescription} className="text-xs">
            <div className="relative">
              <FileText size={13} className="absolute left-2.5 top-2.5 text-[var(--text-faint)]" />
              <input
                type="text"
                data-testid="entry-note-input"
                value={note}
                placeholder={t.billingNotePlaceholder}
                onChange={(e) => setNote(e.target.value)}
                className="w-full pl-7 pr-3 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </Field>

          <div className="flex items-center justify-between py-1">
            <span className="text-xs font-medium text-[var(--text)]">{t.billingBillable}</span>
            <Toggle checked={billable} onChange={setBillable} />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              data-testid="billing-dialog-cancel"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
            >
              {t.alarmsCancel}
            </button>
            <button
              type="submit"
              data-testid="billing-dialog-save"
              disabled={saving}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)] hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              <Check size={13} />
              <span>{t.alarmsSave}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
