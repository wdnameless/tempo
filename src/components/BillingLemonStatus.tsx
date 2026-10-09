import React, { useState, useEffect } from 'react';
import { CreditCard, CheckCircle2, AlertCircle, Link as LinkIcon, Key, ExternalLink } from 'lucide-react';
import { I18nService } from '../services/i18n';
import { Card, Field } from './ui';
import {
  lemonConfigured,
  lemonStatusText,
  setLemonApiKey,
  getLemonApiKey,
  LEMON_SQUEEZY_KEY_PREF,
  DEFAULT_PAYMENT_URL_PREF,
} from '../services/billing';
import { getPref, setPref } from '../services/settings';

export interface BillingLemonStatusProps {
  paymentUrl?: string;
  onPaymentUrlChange?: (url: string) => void;
  className?: string;
}

export const BillingLemonStatus: React.FC<BillingLemonStatusProps> = ({
  paymentUrl: paymentUrlProp,
  onPaymentUrlChange,
  className = '',
}) => {
  const t = I18nService.t();
  const [configured, setConfigured] = useState(false);
  const [statusText, setStatusText] = useState<'configured' | 'not-configured'>('not-configured');
  const [apiKey, setApiKey] = useState('');
  const [paymentUrl, setPaymentUrl] = useState(
    paymentUrlProp ?? getPref<string>(DEFAULT_PAYMENT_URL_PREF, '')
  );
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      try {
        const isConf = await lemonConfigured();
        const stText = lemonStatusText();
        const storedKey = getLemonApiKey() || getPref<string>(LEMON_SQUEEZY_KEY_PREF, '');
        if (active) {
          setConfigured(isConf);
          setStatusText(stText);
          setApiKey(storedKey);
        }
      } catch (err) {
        console.error('Failed to check Lemon Squeezy status:', err);
        if (active) {
          setConfigured(false);
          setStatusText('not-configured');
        }
      }
    };
    void checkStatus();
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async () => {
    try {
      await setLemonApiKey(apiKey.trim());
      await setPref(LEMON_SQUEEZY_KEY_PREF, apiKey.trim());
      await setPref(DEFAULT_PAYMENT_URL_PREF, paymentUrl.trim());
      if (onPaymentUrlChange) {
        onPaymentUrlChange(paymentUrl.trim());
      }
      const isConf = await lemonConfigured();
      setConfigured(isConf);
      setStatusText(lemonStatusText());
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch (err) {
      console.error('Failed to save Lemon Squeezy settings:', err);
    }
  };

  return (
    <Card variant="surface" padding="md" className={`space-y-3 ${className}`} data-testid="billing-lemon-status-card">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <CreditCard size={14} className="text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text)]">{t.billingLemonStatus}</span>
        </div>
        <div
          data-testid="lemon-status-badge"
          className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-medium ${
            configured
              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
              : 'bg-amber-500/10 text-amber-400 border border-amber-500/30'
          }`}
        >
          {configured ? <CheckCircle2 size={10} /> : <AlertCircle size={10} />}
          <span>{configured ? t.billingLemonConfigured : t.billingLemonNotConfigured}</span>
        </div>
      </div>

      <div className="text-[11px] text-[var(--text-muted)] space-y-1">
        <p data-testid="lemon-status-text">
          {configured
            ? `${t.billingLemonStatus}: ${t.billingLemonConfigured} (${statusText})`
            : `${t.billingLemonStatus}: ${t.billingLemonNotConfigured} (${statusText})`}
        </p>
      </div>

      <div className="space-y-2.5 pt-1">
        <Field label={t.billingLemonKeyLabel} className="text-xs">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Key size={12} className="absolute left-2.5 top-2.5 text-[var(--text-faint)]" />
              <input
                data-testid="lemon-api-key-input"
                type="password"
                value={apiKey}
                placeholder={t.billingLemonKeyPlaceholder}
                onChange={(e) => setApiKey(e.target.value)}
                className="w-full pl-7 pr-2.5 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>
        </Field>

        <Field label={t.billingPaymentUrlLabel} className="text-xs">
          <div className="space-y-1.5">
            <div className="relative">
              <LinkIcon size={12} className="absolute left-2.5 top-2.5 text-[var(--text-faint)]" />
              <input
                data-testid="billing-payment-url-input"
                type="url"
                value={paymentUrl}
                placeholder={t.billingPaymentUrlPlaceholder}
                onChange={(e) => {
                  setPaymentUrl(e.target.value);
                  if (onPaymentUrlChange) onPaymentUrlChange(e.target.value);
                }}
                className="w-full pl-7 pr-2.5 py-1.5 text-xs bg-[var(--elevated)] border border-[var(--border)] rounded text-[var(--text)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
            {paymentUrl ? (
              <div className="flex items-center gap-1.5 pt-0.5">
                <a
                  data-testid="billing-payment-link-anchor"
                  href={paymentUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                >
                  <ExternalLink size={11} />
                  <span className="truncate max-w-[320px]">{paymentUrl}</span>
                </a>
              </div>
            ) : null}
          </div>
        </Field>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            data-testid="lemon-save-button"
            onClick={handleSave}
            className="px-3 py-1 text-xs font-medium rounded bg-[var(--accent)] text-[var(--accent-contrast,#ffffff)] hover:opacity-90 transition-opacity"
          >
            {t.billingSaveSettings}
          </button>
          {savedNotice && (
            <span data-testid="lemon-saved-notice" className="text-[11px] text-emerald-400 font-medium">
              {t.billingSaved}
            </span>
          )}
        </div>
      </div>
    </Card>
  );
};
