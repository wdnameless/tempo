import React, { useState } from 'react';
import { Settings2, CreditCard, FolderKanban } from 'lucide-react';
import { I18nService } from '../services/i18n';
import { BillingTimesheet } from './BillingTimesheet';
import { BillingInvoiceView } from './BillingInvoiceView';
import { BillingLemonStatus } from './BillingLemonStatus';
import { BillingProjects } from './BillingProjects';
import type { InvoiceDraft } from '../services/billing';

export interface BillingSectionProps {
  className?: string;
  defaultCurrency?: string;
  initialShowProjects?: boolean;
}

export const BillingSection: React.FC<BillingSectionProps> = ({
  className = '',
  defaultCurrency = 'EUR',
  initialShowProjects = false,
}) => {
  const t = I18nService.t();
  const [activeDraft, setActiveDraft] = useState<InvoiceDraft | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showProjects, setShowProjects] = useState(initialShowProjects);
  const [projectsRevision, setProjectsRevision] = useState(0);
  const [currency] = useState(defaultCurrency);
  const [paymentUrl, setPaymentUrl] = useState('');
  return (
    <div
      data-testid="billing-section"
      className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)]/70">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <CreditCard size={15} className="text-[var(--accent)]" />
            <span>{t.billingTitle}</span>
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">
            {I18nService.getLang() === 'ru'
              ? 'Учёт оплачиваемого времени, проекты и генерация инвойсов'
              : 'Track billable hours, projects, and invoice drafts'}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="billing-toggle-projects-button"
            onClick={() => setShowProjects((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
              showProjects
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent'
                : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
            aria-label={t.billingProjects}
          >
            <FolderKanban size={13} />
            <span>{t.billingProjects}</span>
          </button>
          <button
            type="button"
            data-testid="billing-toggle-settings-button"
            onClick={() => setShowSettings((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors cursor-pointer ${
              showSettings
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent'
                : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
            aria-label={t.billingSettingsTitle}
          >
            <Settings2 size={13} />
            <span>{t.billingLemonStatus}</span>
          </button>
        </div>
      </div>

      {showSettings && (
        <BillingLemonStatus
          paymentUrl={paymentUrl}
          onPaymentUrlChange={setPaymentUrl}
          className="transition-all duration-200"
        />
      )}
      {showProjects && (
        <BillingProjects
          className="transition-all duration-200"
          onProjectChange={() => setProjectsRevision((r) => r + 1)}
        />
      )}

      <BillingTimesheet
        key={projectsRevision}
        currency={currency}
        onGenerateInvoice={(draft) => setActiveDraft(draft)}
      />

      {activeDraft && (
        <BillingInvoiceView
          draft={activeDraft}
          onClose={() => setActiveDraft(null)}
          onInvoiced={() => {
            // Can trigger a reload or toast notification
          }}
        />
      )}
    </div>
  );
};
