import React from 'react';

export interface SectionHeaderProps {
  children: React.ReactNode;
}

export function SectionHeader({ children }: SectionHeaderProps) {
  return (
    <h3 className="select-none px-3.5 pb-1.5 pt-4 text-micro font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
      {children}
    </h3>
  );
}
