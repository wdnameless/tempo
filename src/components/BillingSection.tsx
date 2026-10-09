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
    <div data-testid="billing-section" className={`space-y-3 ${className}`}>
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
          <CreditCard size={13} className="text-[var(--accent)]" />
          <span>{t.billingTitle}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="billing-toggle-projects-button"
            onClick={() => setShowProjects((prev) => !prev)}
            className={`flex items-center gap-1 text-[11px] px-2 py-0.5 rounded transition-colors ${
              showProjects
                ? 'bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
            }`}
            aria-label={t.billingProjects}
          >
            <FolderKanban size={12} />
            <span>{t.billingProjects}</span>
          </button>
          <button
            type="button"
            data-testid="billing-toggle-settings-button"
            onClick={() => setShowSettings((prev) => !prev)}
            className={`flex items-center gap-1 text-[11px] px-2 py-0.5 rounded transition-colors ${
              showSettings
                ? 'bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
            }`}
            aria-label={t.billingSettingsTitle}
          >
            <Settings2 size={12} />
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
