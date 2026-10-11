import React, { useEffect, useRef } from 'react';
import clsx from 'clsx';
import type { SlashMenuItem } from './types';
import { I18nService } from '../../../services/i18n';

export interface SlashMenuProps {
  items: SlashMenuItem[];
  selectedIndex: number;
  coords: { top: number; left: number } | null;
  onSelect: (item: SlashMenuItem) => void;
  onClose: () => void;
}

export function SlashMenu({
  items,
  selectedIndex,
  coords,
  onSelect,
  onClose,
}: SlashMenuProps): React.JSX.Element | null {
  const t = I18nService.t();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [onClose]);

  // Scroll active item into view
  useEffect(() => {
    if (!menuRef.current) return;
    const activeEl = menuRef.current.querySelector('[data-selected="true"]');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  if (!coords) return null;

  return (
    <div
      ref={menuRef}
      className={clsx(
        'absolute z-50 w-64 max-h-72 overflow-y-auto rounded-lg shadow-xl',
        'bg-[#121214] border border-white/10 p-1 text-sm text-white select-none'
      )}
      style={{
        top: `${coords.top}px`,
        left: `${coords.left}px`,
      }}
      data-testid="slash-menu"
      role="menu"
    >
      {items.length === 0 ? (
        <div className="p-3 text-xs text-white/40 italic">
          {t.notes_editor_slash_no_matches}
        </div>
      ) : (
        items.map((item, index) => {
          const isSelected = index === selectedIndex;
          return (
            <button
              key={item.kind}
              type="button"
              role="menuitem"
              data-selected={isSelected}
              data-kind={item.kind}
              disabled={item.disabled}
              title={item.tooltip}
              onClick={(e) => {
                e.stopPropagation();
                if (!item.disabled) {
                  onSelect(item);
                }
              }}
              className={clsx(
                'w-full flex flex-col items-start px-2.5 py-1.5 rounded-md text-left transition-colors',
                isSelected && !item.disabled && 'bg-white/15 text-white',
                !isSelected && !item.disabled && 'hover:bg-white/10 text-white/80 hover:text-white',
                item.disabled && 'opacity-40 cursor-not-allowed text-white/40'
              )}
            >
              <span className="font-medium text-xs">{item.title}</span>
              <span className="text-[10px] text-white/40">{item.description}</span>
            </button>
          );
        })
      )}
    </div>
  );
}
