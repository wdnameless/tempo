import React from 'react';

export interface CardProps {
  /** The content inside the card */
  children: React.ReactNode;
  /** Background and elevation variant */
  variant?: 'surface' | 'elevated' | 'ghost';
  /** Padding scale: none (0), sm (12px), md (16px), lg (24px) */
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /** Additional CSS class names */
  className?: string;
  /** Optional click handler making the card interactive */
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  /** Optional inline styles */
  style?: React.CSSProperties;
  id?: string;
  role?: React.AriaRole;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'data-testid'?: string;
}

const PADDING_MAP = {
  none: 'p-0',
  sm: 'p-3',
  md: 'p-4',
  lg: 'p-6',
};

const VARIANT_BG = {
  surface: 'bg-[var(--surface)] border border-[var(--border)]',
  elevated: 'bg-[var(--elevated)] border border-[var(--border)]',
  ghost: 'bg-transparent border border-transparent',
};

/**
 * Surface container for grouped content, forms, and list items.
 */
export function Card({
  children,
  variant = 'surface',
  padding = 'md',
  className = '',
  onClick,
  style,
  id,
  role,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'data-testid': dataTestId,
}: CardProps) {
  const isClickable = Boolean(onClick);

  return (
    <div
      id={id}
      data-testid={dataTestId}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      role={isClickable ? 'button' : role}
      tabIndex={isClickable ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        isClickable
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick?.(e as unknown as React.MouseEvent<HTMLDivElement>);
              }
            }
          : undefined
      }
      className={`rounded-xl transition-colors ${VARIANT_BG[variant]} ${PADDING_MAP[padding]} ${
        isClickable
          ? 'cursor-pointer hover:border-[var(--border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]'
          : ''
      } ${className}`}
      style={style}
    >
      {children}
    </div>
  );
}
