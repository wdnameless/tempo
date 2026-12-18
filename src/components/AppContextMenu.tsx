import React, { useEffect, useRef, useState } from 'react';
import { Clipboard, Copy, Scissors, TextSelect } from 'lucide-react';
import { I18nService } from '../services/i18n';

interface MenuState {
  x: number;
  y: number;
  canCopy: boolean;
  canCut: boolean;
  canPaste: boolean;
  canSelectAll: boolean;
  selectedText: string;
  target: HTMLElement | null;
}

function isEditableElement(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement) {
    return !el.readOnly && !el.disabled && el.type !== 'checkbox' && el.type !== 'radio' && el.type !== 'button';
  }
  if (el instanceof HTMLTextAreaElement) {
    return !el.readOnly && !el.disabled;
  }
  return el.isContentEditable;
}

function getSelectedText(target: HTMLElement | null): string {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart ?? 0;
    const end = target.selectionEnd ?? 0;
    if (end > start) {
      return target.value.slice(start, end);
    }
  }
  return window.getSelection()?.toString() ?? '';
}

function insertTextIntoEditable(target: HTMLElement, text: string): void {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    const next = target.value.slice(0, start) + text + target.value.slice(end);
    const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(target, next);
    } else {
      target.value = next;
    }
    const cursor = start + text.length;
    target.setSelectionRange(cursor, cursor);
    target.dispatchEvent(new Event('input', { bubbles: true }));
    return;
  }
  if (target.isContentEditable) {
    target.focus();
    document.execCommand('insertText', false, text);
  }
}

/**
 * Global Tempo-branded right-click context menu.
 * Suppresses WebView2's raw browser context menu ("Back / Refresh / Save as / Print / More tools")
 * everywhere in Tempo, while preserving component-owned custom context menus (which call `preventDefault()`).
 */
export const AppContextMenu: React.FC = () => {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      // Respect component-level custom context menus (Notes, Drawings, Live HUD, etc.).
      if (e.defaultPrevented) return;
      e.preventDefault();

      const rawTarget = e.target instanceof HTMLElement ? e.target : null;
      const editable = isEditableElement(rawTarget);
      const selectedText = getSelectedText(rawTarget);
      const hasSelection = selectedText.trim().length > 0;
      const canSelectAll = editable || Boolean(rawTarget?.closest('[data-testid="live-voice-panel"], article, pre, code'));

      // Outside editable fields with no text selection: suppress the browser menu cleanly.
      if (!editable && !hasSelection) {
        setMenu(null);
        return;
      }

      const menuW = 192;
      const menuH = 168;
      const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8));
      const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8));

      setMenu({
        x,
        y,
        canCopy: hasSelection,
        canCut: editable && hasSelection,
        canPaste: editable,
        canSelectAll,
        selectedText,
        target: rawTarget,
      });
    };

    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    const onBlur = () => setMenu(null);

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [menu]);

  if (!menu) return null;

  const isRu = I18nService.getLang() === 'ru';

  const handleCopy = async () => {
    const text = menu.selectedText;
    setMenu(null);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      document.execCommand('copy');
    }
  };

  const handleCut = async () => {
    const { target, selectedText } = menu;
    setMenu(null);
    if (!target || !selectedText) return;
    try {
      await navigator.clipboard.writeText(selectedText);
    } catch {
      document.execCommand('cut');
      return;
    }
    insertTextIntoEditable(target, '');
  };

  const handlePaste = async () => {
    const { target } = menu;
    setMenu(null);
    if (!target || !isEditableElement(target)) return;
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) {
        insertTextIntoEditable(target, clip);
      }
    } catch {
      target.focus();
      document.execCommand('paste');
    }
  };

  const handleSelectAll = () => {
    const { target } = menu;
    setMenu(null);
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      target.focus();
      target.select();
    } else if (target) {
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  };

  const itemClass =
    'w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default hover:bg-white/10';

  return (
    <div
      ref={menuRef}
      role="menu"
      data-testid="tempo-context-menu"
      style={{
        position: 'fixed',
        left: menu.x,
        top: menu.y,
        zIndex: 9999,
        minWidth: 184,
        backgroundColor: 'var(--surface, #111114)',
        borderColor: 'var(--border, rgba(255, 255, 255, 0.14))',
        color: 'var(--text, #f4f4f5)',
      }}
      className="p-1.5 rounded-xl border shadow-2xl backdrop-blur-xl flex flex-col gap-0.5 select-none"
    >
      {menu.canCopy && (
        <button type="button" role="menuitem" data-testid="ctx-copy" className={itemClass} onClick={() => void handleCopy()}>
          <Copy className="w-3.5 h-3.5 opacity-75" />
          <span>{isRu ? 'Копировать' : 'Copy'}</span>
        </button>
      )}
      {menu.canCut && (
        <button type="button" role="menuitem" data-testid="ctx-cut" className={itemClass} onClick={() => void handleCut()}>
          <Scissors className="w-3.5 h-3.5 opacity-75" />
          <span>{isRu ? 'Вырезать' : 'Cut'}</span>
        </button>
      )}
      {menu.canPaste && (
        <button type="button" role="menuitem" data-testid="ctx-paste" className={itemClass} onClick={() => void handlePaste()}>
          <Clipboard className="w-3.5 h-3.5 opacity-75" />
          <span>{isRu ? 'Вставить' : 'Paste'}</span>
        </button>
      )}
      {menu.canSelectAll && (
        <button type="button" role="menuitem" data-testid="ctx-select-all" className={itemClass} onClick={handleSelectAll}>
          <TextSelect className="w-3.5 h-3.5 opacity-75" />
          <span>{isRu ? 'Выделить всё' : 'Select All'}</span>
        </button>
      )}
    </div>
  );
};

export default AppContextMenu;
