import React, { useRef, useEffect } from 'react';
import clsx from 'clsx';
import { GripVertical } from 'lucide-react';
import type { EditorView } from '@codemirror/view';
import type { LineBlock } from '../editor/types';
import type { BlockConvertKind } from './types';
import { duplicateBlock, deleteBlock, convertBlock } from './blockActions';
import { I18nService } from '../../../services/i18n';

export interface BlockHandleProps {
  view: EditorView | null;
  block: LineBlock | null;
  top: number;
  visible: boolean;
  menuOpen: boolean;
  onMenuToggle: (open: boolean) => void;
  onDragStart: (block: LineBlock) => void;
}

export function BlockHandle({
  view,
  block,
  top,
  visible,
  menuOpen,
  onMenuToggle,
  onDragStart,
}: BlockHandleProps): React.JSX.Element | null {
  const t = I18nService.t();
  const menuRef = useRef<HTMLDivElement>(null);
  const touchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onMenuToggle(false);
      }
    };
    if (menuOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [menuOpen, onMenuToggle]);

  if (!visible || !block) return null;

  const handleAction = (action: () => void) => {
    action();
    onMenuToggle(false);
  };

  const onTouchStart = () => {
    touchTimerRef.current = setTimeout(() => {
      onMenuToggle(true);
    }, 450);
  };

  const onTouchEnd = () => {
    if (touchTimerRef.current) {
      clearTimeout(touchTimerRef.current);
      touchTimerRef.current = null;
    }
  };

  return (
    <div
      className="absolute left-2 z-30"
      style={{ top: `${top}px` }}
      data-testid="block-handle-container"
    >
      <button
        type="button"
        draggable
        aria-label={t.notes_editor_block_handle_label}
        className={clsx(
          'cm-block-handle',
          menuOpen && 'active opacity-100',
          'hover:opacity-100 focus:opacity-100 focus:outline-none'
        )}
        data-testid="block-handle"
        onClick={(e) => {
          e.stopPropagation();
          onMenuToggle(!menuOpen);
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', view?.state.doc.sliceString(block.from, block.to) ?? '');
          e.dataTransfer.effectAllowed = 'move';
          onDragStart(block);
        }}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchMove={onTouchEnd}
      >
        <GripVertical size={14} />
      </button>

      {menuOpen && view && (
        <div
          ref={menuRef}
          className={clsx(
            'absolute left-7 top-0 z-50 w-44 rounded-lg shadow-xl',
            'bg-[#121214] border border-white/10 p-1 text-xs text-white select-none'
          )}
          data-testid="block-handle-menu"
          role="menu"
        >
          <button
            type="button"
            role="menuitem"
            className="w-full text-left px-2 py-1.5 rounded hover:bg-white/10 transition-colors"
            onClick={() => handleAction(() => duplicateBlock(view, block))}
          >
            {t.notes_editor_block_duplicate}
          </button>
          <button
            type="button"
            role="menuitem"
            className="w-full text-left px-2 py-1.5 rounded text-red-400 hover:bg-white/10 transition-colors"
            onClick={() => handleAction(() => deleteBlock(view, block))}
          >
            {t.notes_editor_block_delete}
          </button>

          <div className="my-1 border-t border-white/10" />
          <div className="px-2 py-1 text-[10px] text-white/40 uppercase tracking-wider font-semibold">
            {t.notes_editor_block_turn_into}
          </div>

          {(
            [
              ['h1', t.notes_editor_block_turn_h1],
              ['h2', t.notes_editor_block_turn_h2],
              ['h3', t.notes_editor_block_turn_h3],
              ['quote', t.notes_editor_block_turn_quote],
              ['code', t.notes_editor_block_turn_code],
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              data-convert={kind}
              className="w-full text-left px-2 py-1 rounded hover:bg-white/10 transition-colors"
              onClick={() =>
                handleAction(() => convertBlock(view, block, kind as BlockConvertKind))
              }
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
