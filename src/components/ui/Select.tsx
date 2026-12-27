import React from 'react';
import { ChevronDown } from 'lucide-react';

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  wrapperClassName?: string;
}

export function Select({
  wrapperClassName = '',
  className = '',
  children,
  ...props
}: SelectProps) {
  return (
    <div className={`relative ${wrapperClassName || 'w-full'}`}>
      <select {...props} className={`ds-select ${className}`}>
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
      />
    </div>
  );
}
