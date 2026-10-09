import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Plus,
  Trash2,
  Edit2,
  FileText,
  DollarSign,
  Clock,
} from 'lucide-react';
import { I18nService } from '../services/i18n';
import { Card, Toggle } from './ui';
import {
  type LineItem,
  type WeekRange,
  type InvoiceDraft,
  type TimeEntryInput,
  weekTimesheet,
  invoiceFromWeek,
  setEntryBillable,
  addTimeEntry,
  updateTimeEntry,
  deleteTimeEntry,
} from '../services/billing';
import { BillingEntryDialog } from './BillingEntryDialog';
import { formatMoneyCents, formatLocaleDate } from './BillingFormatters';

export interface BillingTimesheetProps {
  onGenerateInvoice?: (draft: InvoiceDraft) => void;
  currency?: string;
  className?: string;
}

function getMondayOf(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  const diff = (day === 0 ? -6 : 1) - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function getWeekRangeFromMonday(monday: Date): WeekRange {
  const start = new Date(monday);
  start.setHours(0, 0, 0, 0);
  const end = new Date(monday);
  end.setDate(monday.getDate() + 6);
  end.setHours(23, 59, 59, 999);
  return {
    startISO: start.toISOString(),
    endISO: end.toISOString(),
  };
}

function formatShortDate(iso: string, lang: 'ru' | 'en'): string {
  return formatLocaleDate(iso, lang, {
    weekday: 'short',
    month: 'numeric',
    day: 'numeric',
  });
}

export const BillingTimesheet: React.FC<BillingTimesheetProps> = ({
  onGenerateInvoice,
  currency = 'EUR',
  className = '',
}) => {
  const t = I18nService.t();
  const lang = (I18nService.getLang() === 'en' ? 'en' : 'ru') as 'ru' | 'en';

  const [currentMonday, setCurrentMonday] = useState<Date>(() => getMondayOf(new Date()));
  const [entries, setEntries] = useState<LineItem[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<LineItem | null>(null);

  const range = useMemo(() => getWeekRangeFromMonday(currentMonday), [currentMonday]);

  const loadTimesheet = useCallback(async () => {
    try {
      const items = await weekTimesheet(range);
      setEntries(items);
    } catch (err) {
      console.error('Failed to load weekly timesheet:', err);
    }
  }, [range]);

  useEffect(() => {
    let active = true;
    const fetchItems = async () => {
      try {
        const items = await weekTimesheet(range);
        if (active) setEntries(items);
      } catch (err) {
        console.error('Failed to load weekly timesheet:', err);
      }
    };
    void fetchItems();
    return () => {
      active = false;
    };
  }, [range]);

  // Totals computed strictly with integer cents
  const { totalHours, billableHours, totalAmountCents } = useMemo(() => {
    let totHours = 0;
    let billHours = 0;
    let totCents = 0;

    for (const item of entries) {
      totHours += item.hours;
      if (item.billable) {
        billHours += item.hours;
        totCents += item.amountCents;
      }
    }

    return {
      totalHours: totHours,
      billableHours: billHours,
      totalAmountCents: totCents,
    };
  }, [entries]);

  const handlePrevWeek = () => {
    setCurrentMonday((prev) => {
      const next = new Date(prev);
      next.setDate(prev.getDate() - 7);
      return next;
    });
  };

  const handleNextWeek = () => {
    setCurrentMonday((prev) => {
      const next = new Date(prev);
      next.setDate(prev.getDate() + 7);
      return next;
    });
  };

  const handleThisWeek = () => {
    setCurrentMonday(getMondayOf(new Date()));
  };

  const handleToggleBillable = async (item: LineItem) => {
    const nextBillable = !item.billable;
    // Optimistically update local entries so totals recompute instantly
    setEntries((prev) =>
      prev.map((e) => (e.entryId === item.entryId ? { ...e, billable: nextBillable } : e))
    );

    try {
      await setEntryBillable(item.entryId, nextBillable);
    } catch (err) {
      console.error('Failed to update entry billable state:', err);
      // Revert on error
      setEntries((prev) =>
        prev.map((e) => (e.entryId === item.entryId ? { ...e, billable: item.billable } : e))
      );
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    if (!window.confirm(t.billingConfirmDelete)) return;
    try {
      await deleteTimeEntry(entryId);
      setEntries((prev) => prev.filter((e) => e.entryId !== entryId));
    } catch (err) {
      console.error('Failed to delete time entry:', err);
    }
  };

  const handleSaveEntry = async (input: TimeEntryInput, entryId?: string) => {
    if (entryId) {
      await updateTimeEntry(entryId, input);
    } else {
      await addTimeEntry(input);
    }
    await loadTimesheet();
  };

  const handleGenerateInvoice = async () => {
    try {
      const draft = await invoiceFromWeek(range, {
        lang,
        currency,
      });
      if (onGenerateInvoice) {
        onGenerateInvoice(draft);
      }
    } catch (err) {
      console.error('Failed to generate invoice:', err);
    }
  };

  const weekDisplay = useMemo(() => {
    const start = new Date(range.startISO);
    const end = new Date(range.endISO);
    const locale = lang === 'ru' ? 'ru-RU' : 'en-US';
    const fmt = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' });
    return `${fmt.format(start)} – ${fmt.format(end)}`;
  }, [range, lang]);

  return (
    <Card variant="surface" padding="md" className={`space-y-3.5 ${className}`} data-testid="billing-timesheet-card">
      {/* Header and Week Navigation */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Calendar size={15} className="text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text)]">{t.billingTitle}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="billing-prev-week"
            onClick={handlePrevWeek}
            aria-label={t.billingPrevWeek}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            data-testid="billing-this-week"
            onClick={handleThisWeek}
            className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] transition-colors"
          >
            {weekDisplay}
          </button>
          <button
            type="button"
            data-testid="billing-next-week"
            onClick={handleNextWeek}
            aria-label={t.billingNextWeek}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {/* Action Buttons: Add Entry, Generate Invoice */}
      <div className="flex items-center justify-between pt-0.5">
        <button
          type="button"
          data-testid="billing-add-entry-button"
          onClick={() => {
            setEditingEntry(null);
            setDialogOpen(true);
          }}
          className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] hover:bg-[var(--surface)] transition-colors"
        >
          <Plus size={13} className="text-[var(--accent)]" />
          <span>{t.billingAddEntry}</span>
        </button>

        <button
          type="button"
          data-testid="billing-generate-invoice-button"
          onClick={handleGenerateInvoice}
          disabled={billableHours === 0 && entries.length === 0}
          className="flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)] hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <FileText size={13} />
          <span>{t.billingGenerateInvoice}</span>
        </button>
      </div>

      {/* Timesheet Entries List / Table */}
      <div className="space-y-1.5 pt-1">
        {entries.length === 0 ? (
          <div data-testid="billing-empty-state" className="py-6 text-center space-y-1">
            <p className="text-xs text-[var(--text-muted)]">{t.billingNoEntries}</p>
          </div>
        ) : (
          <div className="border border-[var(--border)] rounded-lg overflow-hidden">
            <div className="divide-y divide-[var(--border)]">
              {entries.map((item) => (
                <div
                  key={item.entryId}
                  data-testid="timesheet-entry-row"
                  className="flex items-center justify-between p-2.5 hover:bg-[var(--elevated)]/60 transition-colors text-xs"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-[11px] font-mono text-[var(--text-faint)] shrink-0 w-12">
                      {formatShortDate(item.date, lang)}
                    </span>
                    <div className="min-w-0">
                      <span className="font-medium text-[var(--text)] block truncate">
                        {item.projectName || item.projectId}
                      </span>
                      {item.note && (
                        <span className="text-[10px] text-[var(--text-muted)] block truncate max-w-[170px]">
                          {item.note}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right">
                      <span className="font-mono text-[11px] text-[var(--text)] block">
                        {item.hours.toFixed(2)} {t.billingHours}
                      </span>
                      <span
                        data-testid="entry-amount"
                        className={`font-mono font-bold text-[11px] block ${
                          item.billable ? 'text-[var(--accent)]' : 'text-[var(--text-faint)] line-through'
                        }`}
                      >
                        {formatMoneyCents(item.amountCents, currency, lang)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 pl-1">
                      <Toggle
                        checked={item.billable}
                        onChange={() => handleToggleBillable(item)}
                      />
                      <button
                        type="button"
                        data-testid="entry-edit-button"
                        onClick={() => {
                          setEditingEntry(item);
                          setDialogOpen(true);
                        }}
                        className="p-1 text-[var(--text-faint)] hover:text-[var(--text)] rounded transition-colors"
                        aria-label={t.billingEditEntry}
                      >
                        <Edit2 size={12} />
                      </button>
                      <button
                        type="button"
                        data-testid="entry-delete-button"
                        onClick={() => handleDeleteEntry(item.entryId)}
                        className="p-1 text-[var(--text-faint)] hover:text-red-400 rounded transition-colors"
                        aria-label={t.billingDeleteEntry}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Totals Summary */}
      <div
        data-testid="billing-totals-bar"
        className="grid grid-cols-3 gap-2 pt-1 text-center"
      >
        <div className="p-2 rounded-lg bg-[var(--elevated)] border border-[var(--border)]">
          <span className="text-[10px] text-[var(--text-faint)] block flex items-center justify-center gap-1">
            <Clock size={10} />
            {t.billingTotalHours}
          </span>
          <span data-testid="timesheet-total-hours" className="text-sm font-bold font-mono text-[var(--text)]">
            {totalHours.toFixed(2)}
          </span>
        </div>

        <div className="p-2 rounded-lg bg-[var(--elevated)] border border-[var(--border)]">
          <span className="text-[10px] text-[var(--text-faint)] block flex items-center justify-center gap-1">
            <Clock size={10} className="text-[var(--accent)]" />
            {t.billingBillableHours}
          </span>
          <span data-testid="timesheet-billable-hours" className="text-sm font-bold font-mono text-[var(--accent)]">
            {billableHours.toFixed(2)}
          </span>
        </div>

        <div className="p-2 rounded-lg bg-[var(--elevated)] border border-[var(--border)]">
          <span className="text-[10px] text-[var(--text-faint)] block flex items-center justify-center gap-1">
            <DollarSign size={10} className="text-[var(--accent)]" />
            {t.billingTotalAmount}
          </span>
          <span
            data-testid="timesheet-total-amount"
            className="text-sm font-bold font-mono text-[var(--text)]"
          >
            {formatMoneyCents(totalAmountCents, currency, lang)}
          </span>
        </div>
      </div>

      {/* Manual Entry Add / Edit Dialog */}
      <BillingEntryDialog
        isOpen={dialogOpen}
        initialEntry={editingEntry}
        onClose={() => {
          setDialogOpen(false);
          setEditingEntry(null);
        }}
        onSave={handleSaveEntry}
      />
    </Card>
  );
};
