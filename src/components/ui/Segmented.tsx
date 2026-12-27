import React from 'react';

export interface SegmentOption<T extends string | number> {
  value: T;
  label: string;
}

export interface SegmentedProps<T extends string | number> {
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
  ariaLabelledBy?: string;
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  ariaLabelledBy,
}: SegmentedProps<T>) {
  const buttonsRef = React.useRef<Array<HTMLButtonElement | null>>([]);
  const hasSelected = options.some((option) => option.value === value);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (disabled || options.length === 0) return;
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (index + 1) % options.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (index - 1 + options.length) % options.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = options.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const next = options[nextIndex];
    if (next.value !== value) onChange(next.value);
    buttonsRef.current[nextIndex]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-orientation="horizontal"
      className={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-[var(--radius-control)] p-1 ${
        disabled ? 'pointer-events-none opacity-40' : ''
      }`}
      style={{
        backgroundColor: 'var(--surface)',
        border: '1px solid var(--border)',
      }}
    >
      {options.map((option, index) => {
        const isSelected = option.value === value;
        return (
          <button
            key={String(option.value)}
            ref={(node) => {
              buttonsRef.current[index] = node;
            }}
            type="button"
            role="radio"
            aria-checked={isSelected}
            tabIndex={isSelected || (!hasSelected && index === 0) ? 0 : -1}
            disabled={disabled}
            onKeyDown={(event) => handleKeyDown(event, index)}
            onClick={(e) => {
              e.stopPropagation();
              if (!disabled && option.value !== value) {
                onChange(option.value);
              }
            }}
            className={`cursor-pointer rounded-[6px] px-3 py-1.5 text-meta font-medium transition-all duration-150 select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
              isSelected ? 'shadow-sm' : 'hover:text-[var(--text)]'
            }`}
            style={{
              backgroundColor: isSelected ? 'var(--accent)' : 'transparent',
              color: isSelected ? 'var(--accent-fg)' : 'var(--text-muted)',
              fontWeight: isSelected ? 600 : 500,
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
