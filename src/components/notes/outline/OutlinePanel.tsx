import React, { useState, useEffect, useCallback } from 'react';
import { AlignLeft, Hash } from 'lucide-react';
import { I18nService } from '../../../services/i18n';
import type { OutlinePanelProps, HeadingItem } from './types';

export function OutlinePanel({
  handle,
  docText,
  className = '',
  onSelectHeading,
}: OutlinePanelProps): React.ReactElement {
  const t = I18nService.t();
  const [selectedPos, setSelectedPos] = useState<number | null>(null);

  let headings: HeadingItem[] = [];
  if (handle && docText !== undefined) {
    try {
      headings = handle.headings();
    } catch {
      headings = [];
    }
  } else if (handle) {
    try {
      headings = handle.headings();
    } catch {
      headings = [];
    }
  }

  const refreshActivePos = useCallback(() => {
    if (!handle) return;
    try {
      setSelectedPos(handle.currentHeadingPos());
    } catch {
      // ignore
    }
  }, [handle]);

  // Sync active heading on editor cursor movements
  useEffect(() => {
    let rafId: number | null = null;
    const onEvent = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        refreshActivePos();
      });
    };
    document.addEventListener('selectionchange', onEvent);
    window.addEventListener('keyup', onEvent);
    window.addEventListener('mouseup', onEvent);
    window.addEventListener('scroll', onEvent, true);

    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      document.removeEventListener('selectionchange', onEvent);
      window.removeEventListener('keyup', onEvent);
      window.removeEventListener('mouseup', onEvent);
      window.removeEventListener('scroll', onEvent, true);
    };
  }, [refreshActivePos]);

  let activePos = selectedPos;
  if (activePos === null && handle) {
    try {
      activePos = handle.currentHeadingPos();
    } catch {
      activePos = null;
    }
  }

  const handleHeadingClick = (item: HeadingItem) => {
    if (handle) {
      handle.scrollTo(item.pos);
    }
    setSelectedPos(item.pos);
    onSelectHeading?.(item.pos);
  };

  return (
    <div
      data-testid="notes-outline-panel"
      className={`flex flex-col h-full overflow-hidden select-none ${className}`}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border)] text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        <AlignLeft className="h-3.5 w-3.5" />
        <span>{t.notes_outline_title}</span>
        {headings.length > 0 && (
          <span className="ml-auto text-[10px] font-mono rounded-full bg-[var(--elevated)] border border-[var(--border)] px-1.5 py-0.2">
            {headings.length}
          </span>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {headings.length === 0 ? (
          <div
            data-testid="notes-outline-empty"
            className="py-8 px-3 text-center text-xs text-[var(--text-muted)] flex flex-col items-center gap-2"
          >
            <Hash className="h-6 w-6 text-[var(--text-faint)] opacity-40" />
            <p className="leading-snug">{t.notes_outline_empty}</p>
          </div>
        ) : (
          headings.map((item, index) => {
            const isActive = activePos === item.pos;
            const indentClass =
              item.level === 1
                ? 'pl-2'
                : item.level === 2
                ? 'pl-4'
                : item.level === 3
                ? 'pl-6'
                : item.level === 4
                ? 'pl-8'
                : item.level === 5
                ? 'pl-10'
                : 'pl-12';

            return (
              <button
                key={`${item.pos}-${index}`}
                type="button"
                data-testid="notes-outline-item"
                data-level={item.level}
                data-heading-pos={item.pos}
                aria-current={isActive ? 'true' : undefined}
                onClick={() => handleHeadingClick(item)}
                className={`flex w-full items-center gap-1.5 py-1.5 pr-2 rounded-[6px] text-left text-xs transition-colors cursor-pointer truncate ${indentClass} ${
                  isActive
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]'
                }`}
              >
                <span className="text-[10px] opacity-60 font-mono shrink-0">H{item.level}</span>
                <span className="truncate">{item.text || '...'}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
