import React, { useState, useEffect } from 'react';
import { Printer, X, Check, Globe, CreditCard, ExternalLink } from 'lucide-react';
import { TRANSLATIONS, type Language } from '../services/i18n';
import { type InvoiceDraft, markInvoiced, lemonConfigured } from '../services/billing';
import { formatMoneyCents, formatLocaleDate } from './BillingFormatters';

export interface BillingInvoiceViewProps {
  draft: InvoiceDraft;
  onClose: () => void;
  onInvoiced?: (invoiceRef: string) => void;
  initialLang?: 'ru' | 'en';
}

export const BillingInvoiceView: React.FC<BillingInvoiceViewProps> = ({
  draft,
  onClose,
  onInvoiced,
  initialLang,
}) => {
  const [lang, setLang] = useState<'ru' | 'en'>(initialLang || draft.lang || 'ru');
  const [currency, setCurrency] = useState<string>(draft.currency || 'EUR');
  const [invoiceRef] = useState<string>(
    draft.invoiceRef ||
      `INV-${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}${String(
        new Date().getDate()
      ).padStart(2, '0')}-01`
  );
  const [paymentUrl, setPaymentUrl] = useState<string>(draft.paymentUrl || '');
  const [isLemonConfigured, setIsLemonConfigured] = useState(false);
  const [invoicedNotice, setInvoicedNotice] = useState(false);

  const t = TRANSLATIONS[lang as Language];

  useEffect(() => {
    let active = true;
    const checkLemon = async () => {
      try {
        const conf = await lemonConfigured();
        if (active) setIsLemonConfigured(conf);
      } catch {
        if (active) setIsLemonConfigured(false);
      }
    };
    void checkLemon();
    return () => {
      active = false;
    };
  }, []);

  const handlePrint = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const handleMarkInvoiced = async () => {
    try {
      const entryIds = draft.lines.map((l) => l.entryId).filter(Boolean);
      if (entryIds.length > 0) {
        await markInvoiced(entryIds, invoiceRef);
      }
      setInvoicedNotice(true);
      if (onInvoiced) {
        onInvoiced(invoiceRef);
      }
      setTimeout(() => setInvoicedNotice(false), 3000);
    } catch (err) {
      console.error('Failed to mark entries as invoiced:', err);
    }
  };

  const rangeText = draft.range
    ? `${formatLocaleDate(draft.range.startISO, lang)} – ${formatLocaleDate(draft.range.endISO, lang)}`
    : '';

  return (
    <div
      data-testid="billing-invoice-view"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto"
    >
      <style>{`
        @media print {
          body * {
            visibility: hidden !important;
          }
          .billing-invoice-sheet, .billing-invoice-sheet * {
            visibility: visible !important;
          }
          .billing-invoice-sheet {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: 100% !important;
            margin: 0 !important;
            padding: 20mm !important;
            background: #ffffff !important;
            color: #111827 !important;
            box-shadow: none !important;
            border: none !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      <div className="relative w-full max-w-3xl bg-[var(--surface)] text-[var(--text)] rounded-xl border border-[var(--border)] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Controls Bar (hidden during print) */}
        <div className="no-print flex items-center justify-between px-5 py-3 border-b border-[var(--border)] bg-[var(--elevated)]">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              {t.invoiceTitle}
            </span>
            <div className="flex items-center gap-1 bg-[var(--surface)] border border-[var(--border)] rounded px-1.5 py-0.5">
              <Globe size={12} className="text-[var(--text-faint)]" />
              <button
                type="button"
                data-testid="invoice-lang-ru"
                onClick={() => setLang('ru')}
                className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${
                  lang === 'ru'
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                RU
              </button>
              <button
                type="button"
                data-testid="invoice-lang-en"
                onClick={() => setLang('en')}
                className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${
                  lang === 'en'
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                EN
              </button>
            </div>
            <select
              data-testid="invoice-currency-select"
              aria-label={t.invoiceCurrency}
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="text-[11px] bg-[var(--surface)] border border-[var(--border)] rounded px-2 py-1 text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
            >
              <option value="EUR">EUR (€)</option>
              <option value="USD">USD ($)</option>
              <option value="RUB">RUB (₽)</option>
              <option value="GBP">GBP (£)</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="invoice-print-button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)] hover:opacity-90 transition-opacity"
            >
              <Printer size={13} />
              <span>{t.invoicePrint}</span>
            </button>
            <button
              type="button"
              data-testid="invoice-mark-invoiced-button"
              onClick={handleMarkInvoiced}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded bg-[var(--elevated)] border border-[var(--border)] text-[var(--text)] hover:bg-[var(--surface)] transition-colors"
            >
              <Check size={13} />
              <span>{t.invoiceMarkInvoiced}</span>
            </button>
            <button
              type="button"
              data-testid="invoice-close-button"
              onClick={onClose}
              className="p-1.5 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] rounded transition-colors"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {invoicedNotice && (
          <div
            data-testid="invoice-marked-notice"
            className="no-print bg-emerald-500/10 border-b border-emerald-500/30 px-5 py-2 text-xs text-emerald-400 font-medium flex items-center gap-1.5"
          >
            <Check size={14} />
            <span>{t.invoiceMarkedSuccess}</span>
          </div>
        )}

        {/* Printable Invoice Sheet */}
        <div className="overflow-y-auto p-8 space-y-6 bg-[var(--bg)] text-[var(--text)] billing-invoice-sheet">
          {/* Header */}
          <div className="flex items-start justify-between border-b border-[var(--border)] pb-6">
            <div>
              <h1
                data-testid="invoice-header-title"
                className="text-2xl font-bold tracking-tight text-[var(--text)]"
              >
                {t.invoiceTitle}
              </h1>
              <div className="mt-1 flex items-center gap-2 text-xs text-[var(--text-muted)] font-mono">
                <span data-testid="invoice-ref-text">{t.invoiceRef}: {invoiceRef}</span>
              </div>
            </div>
            <div className="text-right text-xs space-y-1">
              <div>
                <span className="text-[var(--text-faint)]">{t.invoiceDate}: </span>
                <span className="font-medium font-mono text-[var(--text)]" data-testid="invoice-date-value">
                  {formatLocaleDate(new Date().toISOString(), lang)}
                </span>
              </div>
              {rangeText ? (
                <div>
                  <span className="text-[var(--text-faint)]">{t.invoicePeriod}: </span>
                  <span className="font-medium font-mono text-[var(--text)]" data-testid="invoice-period-value">
                    {rangeText}
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          {/* Client & Provider Parties */}
          <div className="grid grid-cols-2 gap-6 text-xs">
            <div className="p-3 rounded-lg bg-[var(--elevated)] border border-[var(--border)] space-y-1">
              <span className="font-semibold uppercase tracking-wider text-[10px] text-[var(--text-faint)] block">
                {t.invoiceBilledTo}
              </span>
              <p className="font-medium text-sm text-[var(--text)]" data-testid="invoice-client-name">
                {draft.lines[0]?.clientName || 'Client'}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-[var(--elevated)] border border-[var(--border)] space-y-1">
              <span className="font-semibold uppercase tracking-wider text-[10px] text-[var(--text-faint)] block">
                {t.invoiceFrom}
              </span>
              <p className="font-medium text-sm text-[var(--text)]" data-testid="invoice-provider-name">
                Alarmer User
              </p>
            </div>
          </div>

          {/* Line Items Table */}
          <div className="border border-[var(--border)] rounded-lg overflow-hidden">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-[var(--elevated)] border-b border-[var(--border)] text-[10px] uppercase font-semibold text-[var(--text-faint)]">
                  <th className="py-2.5 px-3">{t.billingDate}</th>
                  <th className="py-2.5 px-3">{t.invoiceItem}</th>
                  <th className="py-2.5 px-3 text-right">{t.invoiceHours}</th>
                  <th className="py-2.5 px-3 text-right">{t.invoiceRate}</th>
                  <th className="py-2.5 px-3 text-right">{t.invoiceAmount}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {draft.lines.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-xs text-[var(--text-muted)]">
                      {t.invoiceNoBillableLines}
                    </td>
                  </tr>
                ) : (
                  draft.lines.map((line, idx) => (
                    <tr key={line.entryId || idx} data-testid="invoice-line-row" className="hover:bg-[var(--elevated)]/50">
                      <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--text-muted)]">
                        {formatLocaleDate(line.date, lang)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="font-medium text-[var(--text)]">
                          {line.projectName || line.projectId || 'Task'}
                        </span>
                        {line.note ? (
                          <span className="block text-[11px] text-[var(--text-faint)] truncate max-w-sm">
                            {line.note}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-medium text-[var(--text)]">
                        {line.hours.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[var(--text-muted)]">
                        {formatMoneyCents(line.rateCents, currency, lang)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-[var(--text)]">
                        {formatMoneyCents(line.amountCents, currency, lang)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Totals Summary */}
          <div className="flex flex-col items-end pt-2">
            <div className="w-64 space-y-2 p-3 rounded-lg bg-[var(--elevated)] border border-[var(--border)]">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>{t.billingBillableHours}:</span>
                <span className="font-mono font-medium text-[var(--text)]" data-testid="invoice-total-hours">
                  {draft.lines.reduce((acc, l) => acc + l.hours, 0).toFixed(2)}
                </span>
              </div>
              <div className="border-t border-[var(--border)] pt-2 flex items-center justify-between">
                <span className="text-xs font-bold text-[var(--text)]">{t.invoiceTotalDue}:</span>
                <span
                  data-testid="invoice-total-due"
                  className="text-base font-bold font-mono text-[var(--accent)]"
                >
                  {formatMoneyCents(draft.totalCents, currency, lang)}
                </span>
              </div>
            </div>
          </div>

          {/* Payment Details & Lemon Squeezy integration */}
          <div className="border-t border-[var(--border)] pt-5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-xs text-[var(--text)] flex items-center gap-1.5">
                <CreditCard size={13} className="text-[var(--accent)]" />
                {t.invoicePaymentDetails}
              </span>
              <span
                data-testid="invoice-lemon-status"
                className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  isLemonConfigured
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                }`}
              >
                {t.billingLemonStatus}:{' '}
                {isLemonConfigured ? t.billingLemonConfigured : t.billingLemonNotConfigured}
              </span>
            </div>

            <div className="space-y-1 pt-1">
              <span className="text-[11px] text-[var(--text-muted)] block">{t.invoicePaymentLink}:</span>
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  data-testid="invoice-payment-url-input"
                  value={paymentUrl}
                  placeholder={t.billingPaymentUrlPlaceholder}
                  onChange={(e) => setPaymentUrl(e.target.value)}
                  className="flex-1 px-3 py-1.5 text-xs font-mono bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
                />
                {paymentUrl ? (
                  <a
                    data-testid="invoice-payment-link-button"
                    href={paymentUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)] hover:opacity-90 transition-opacity"
                  >
                    <ExternalLink size={12} />
                    <span>{t.invoicePaymentLink}</span>
                  </a>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
