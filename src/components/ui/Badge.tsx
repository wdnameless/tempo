import React from 'react';

const TONE_CLASS = {
  neutral: 'border-[var(--border)] bg-[var(--surface-hover)] text-[var(--text-muted)]',
  accent: 'border-[var(--border-strong)] bg-[var(--accent-soft)] text-[var(--accent)]',
  success: 'border-[var(--success-border)] bg-[var(--success-soft)] text-[var(--success)]',
  warning: 'border-[var(--warning-border)] bg-[var(--warning-soft)] text-[var(--warning)]',
  danger: 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger-text)]',
} as const;

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: keyof typeof TONE_CLASS;
}

export function Badge({ tone = 'neutral', className = '', ...props }: BadgeProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-meta font-medium leading-[18px] ${TONE_CLASS[tone]} ${className}`}
      {...props}
    />
  );
}
