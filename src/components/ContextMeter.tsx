import React from 'react';
import { I18nService } from '../services/i18n';
import { formatTokenCount, type ContextUsageSnapshot } from '../services/contextMeter';

export interface ContextMeterProps {
  usage: ContextUsageSnapshot;
  testId?: string;
  compact?: boolean;
  className?: string;
}

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export const ContextMeter: React.FC<ContextMeterProps> = ({
  usage,
  testId = 'context-meter',
  compact = false,
  className = '',
}) => {
  const t = I18nService.t();
  const clampedPct = Math.max(0, Math.min(100, usage.percent));
  const roundedPct = clampedPct > 0 && clampedPct < 1 ? '<1' : String(Math.round(clampedPct));
  const dashOffset = RING_CIRCUMFERENCE * (1 - clampedPct / 100);
  const usedLabel = formatTokenCount(usage.usedTokens);
  const maxLabel = formatTokenCount(usage.maxTokens);
  const prefix = usage.source === 'estimated' && usage.usedTokens > 0 ? '~' : '';

  const pillClasses =
    usage.level === 'critical'
      ? 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]'
      : usage.level === 'warning'
        ? 'border-amber-500/45 bg-amber-500/10 text-amber-600 dark:text-amber-300'
        : 'border-[var(--border)]/75 bg-[var(--elevated)]/70 text-[var(--text-muted)]';

  const barFillClass =
    usage.level === 'critical'
      ? 'bg-[var(--danger)]'
      : usage.level === 'warning'
        ? 'bg-amber-500'
        : 'bg-[var(--accent)]';

  const ringStrokeColor =
    usage.level === 'critical'
      ? 'var(--danger)'
      : usage.level === 'warning'
        ? '#f59e0b'
        : 'var(--accent)';

  const sourceLabel = usage.source === 'exact' ? t.contextUsageExact : t.contextUsageEstimated;
  const tooltipParts = [
    `${t.contextUsageLabel}: ${prefix}${usedLabel} / ${maxLabel} (${roundedPct}%)`,
    sourceLabel,
  ];
  if (usage.peakTokens && usage.peakTokens > usage.usedTokens) {
    tooltipParts.push(`peak ${formatTokenCount(usage.peakTokens)}`);
  }
  if (usage.compressionCount && usage.compressionCount > 0) {
    tooltipParts.push(`compressed ×${usage.compressionCount}`);
  }
  if (usage.level === 'warning' || usage.level === 'critical') {
    tooltipParts.push(t.contextUsageNearLimit);
  }
  const tooltip = tooltipParts.join(' · ');

  return (
    <div
      role="meter"
      data-testid={testId}
      data-level={usage.level}
      data-source={usage.source}
      aria-label={tooltip}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clampedPct)}
      title={tooltip}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10.5px] leading-none select-none transition-colors ${pillClasses} ${className}`}
    >
      <svg
        width={14}
        height={14}
        viewBox="0 0 14 14"
        aria-hidden="true"
        className="shrink-0 -rotate-90"
      >
        <circle
          cx={7}
          cy={7}
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.2}
          strokeWidth={1.75}
        />
        <circle
          cx={7}
          cy={7}
          r={RING_RADIUS}
          fill="none"
          stroke={ringStrokeColor}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
          style={{ transition: 'stroke-dashoffset 220ms ease, stroke 220ms ease' }}
        />
      </svg>

      {!compact && (
        <span className="hidden sm:inline text-[10px] opacity-80 font-sans">
          {t.contextUsageLabel}
        </span>
      )}

      <span data-testid={`${testId}-percent`} className="font-semibold tabular-nums text-[var(--text)]">
        {roundedPct}%
      </span>

      <span
        aria-hidden="true"
        className="hidden sm:inline-block w-9 h-1 rounded-full bg-current/15 overflow-hidden shrink-0"
      >
        <span
          data-testid={`${testId}-bar`}
          className={`block h-full rounded-full transition-all duration-200 ${barFillClass}`}
          style={{ width: `${Math.max(clampedPct > 0 ? 4 : 0, clampedPct)}%` }}
        />
      </span>

      <span data-testid={`${testId}-tokens`} className="tabular-nums opacity-85">
        {prefix}
        {usedLabel}/{maxLabel}
      </span>
    </div>
  );
};
