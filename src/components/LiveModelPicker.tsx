import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { isLiveDesktop, LiveVoice, type LiveModelOption } from '../services/liveVoice';
import { I18nService } from '../services/i18n';

export interface LiveModelPickerProps {
  value: string;
  onChange: (model: string) => void;
  testId: string;
  selectClassName?: string;
  selectStyle?: React.CSSProperties;
  compact?: boolean;
  // No refreshKey prop: to refetch after a credential change, the parent
  // remounts this picker with a new React `key` (generation). Remount resets
  // to the initial loading state and the mount effect refetches.
}

/**
 * Shared Live model picker for Settings and the Live panel: one fetched
 * catalog (`LiveVoice.listModels`, cached/shared — Rust already filters,
 * dedupes, and normalizes), displayName + full ID per option, loading,
 * error+retry, empty state. The saved selection is preserved when absent
 * from the catalog, but clearly marked as saved-only, not a supported option.
 * No hardcoded fallback choices are ever offered.
 */
export const LiveModelPicker: React.FC<LiveModelPickerProps> = ({
  value,
  onChange,
  testId,
  selectClassName,
  selectStyle,
  compact = false,
}) => {
  const t = I18nService.t();
  const [models, setModels] = useState<LiveModelOption[] | null>(null);
  // Initial load: starts true so the mount effect never sets state
  // synchronously; it only updates state after the await settles.
  const [loading, setLoading] = useState(true);
  // Manual refresh (button/retry) busy flag, driven from click handlers only.
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    let cancelled = false;
    LiveVoice.listModels(false)
      .then((fetched) => {
        if (cancelled || requestRef.current !== request) return;
        setModels(fetched ?? []);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled || requestRef.current !== request) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRefresh = useCallback(() => {
    const request = ++requestRef.current;
    setRefreshing(true);
    setError(null);
    LiveVoice.listModels(true)
      .then((fetched) => {
        if (requestRef.current !== request) return;
        setModels(fetched ?? []);
      })
      .catch((err: unknown) => {
        if (requestRef.current !== request) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (requestRef.current === request) setRefreshing(false);
      });
  }, []);

  const busy = loading || refreshing;

  const fetchedIds = new Set((models ?? []).map((m) => m.id));
  const savedAbsent = Boolean(value) && !fetchedIds.has(value);
  // Options: the saved selection only when the catalog lacks it (marked),
  // then every fetched supported model. Nothing else is ever offered.
  const options: Array<{ id: string; label: string; savedOnly: boolean }> = [];
  if (savedAbsent) {
    options.push({ id: value, label: `${value} (${t.liveModelsSaved})`, savedOnly: true });
  }
  for (const m of models ?? []) {
    options.push({
      id: m.id,
      label: m.displayName && m.displayName !== m.id ? `${m.displayName} · ${m.id}` : m.id,
      savedOnly: false,
    });
  }

  const desktop = isLiveDesktop();
  const showEmpty = desktop && !busy && !error && models !== null && models.length === 0;
  // Browser preview has no Live IPC: never claim Gemini returned zero models.
  const showDesktopRequired = !desktop && !busy && !error;

  const mergedSelectStyle: React.CSSProperties = {
    backgroundColor: compact ? 'var(--elevated)' : 'var(--elevated)',
    color: 'var(--text)',
    ...selectStyle,
  };

  return (
    <div className={compact ? 'inline-flex flex-col min-w-0 max-w-full' : 'space-y-1.5 flex-1 basis-40 min-w-0'}>
      <div className="flex items-center gap-1 min-w-0">
        <select
          data-testid={testId}
          aria-label={t.settingsVoiceModel}
          value={value}
          disabled={busy && options.length === 0}
          onChange={(e) => onChange(e.target.value)}
          className={
            selectClassName ||
            'min-w-0 text-xs rounded-lg border border-[var(--border)] px-2.5 py-1.5 cursor-pointer truncate focus:outline-none focus:border-[var(--accent)]'
          }
          style={mergedSelectStyle}
        >
          {options.map((o) => (
            <option
              key={o.id}
              value={o.id}
              data-saved-only={o.savedOnly || undefined}
              style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}
            >
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid={`${testId}-refresh`}
          aria-label={t.liveModelsRefresh}
          title={t.liveModelsRefresh}
          disabled={busy || !desktop}
          onClick={handleRefresh}
          className={
            compact
              ? 'shrink-0 p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] cursor-pointer disabled:opacity-40 transition-colors'
              : 'shrink-0 p-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer disabled:opacity-50 transition-colors'
          }
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {loading && !compact && (
        <p data-testid={`${testId}-loading`} className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.liveModelsLoading}
        </p>
      )}
      {error && (
        <div data-testid={`${testId}-error`} role="alert" className="flex flex-wrap items-center gap-2 text-xs mt-1">
          <span style={{ color: 'var(--danger)' }}>{t.liveModelsError.replace('{error}', error)}</span>
          <button
            type="button"
            data-testid={`${testId}-retry`}
            onClick={handleRefresh}
            className="px-2 py-0.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] cursor-pointer"
          >
            {t.liveModelsRetry}
          </button>
        </div>
      )}
      {showEmpty && !compact && (
        <p data-testid={`${testId}-empty`} className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.liveModelsEmpty}
        </p>
      )}
      {showDesktopRequired && !compact && (
        <p data-testid={`${testId}-desktop-required`} className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.liveModelsDesktopRequired}
        </p>
      )}
    </div>
  );
};
