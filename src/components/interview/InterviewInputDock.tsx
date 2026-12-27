// src/components/interview/InterviewInputDock.tsx
// Shared manual-input dock (note toggle + text input + send) for the main
// interview view and the pill panel.

import React from 'react';
import { Send, StickyNote } from 'lucide-react';
import { I18nService } from '../../services/i18n';

export interface InterviewInputDockProps {
  variant: 'main' | 'pill';
  inputText: string;
  onInputTextChange: (value: string) => void;
  isNoteMode: boolean;
  onToggleNoteMode: () => void;
  onManualAction: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

export function InterviewInputDock(props: InterviewInputDockProps): React.ReactElement {
  const { variant, inputText, onInputTextChange, isNoteMode, onToggleNoteMode, onManualAction, inputRef } =
    props;
  const t = I18nService.t();
  const isPill = variant === 'pill';
  const placeholder = isNoteMode ? t.interviewNotePlaceholder : t.interviewPlaceholder;

  const dock = (
    <>
      <button
        type="button"
        data-testid={isPill ? 'pill-note-btn' : undefined}
        onClick={onToggleNoteMode}
        title={t.interviewNote}
        aria-label={t.interviewNote}
        aria-pressed={isNoteMode}
        className={
          isPill
            ? `p-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                isNoteMode
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                  : 'bg-white/[0.04] text-neutral-400 border-white/[0.08] hover:text-white'
              }`
            : `inline-flex items-center justify-center h-9 w-9 rounded-[var(--radius-control)] text-xs font-medium border transition-colors cursor-pointer shrink-0 ${
                isNoteMode
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border-strong)]'
                  : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)] hover:border-[var(--border-strong)]'
              }`
        }
      >
        <StickyNote size={isPill ? 14 : 16} className={isPill ? 'w-3.5 h-3.5' : undefined} />
      </button>

      <input
        ref={inputRef}
        type="text"
        data-testid={isPill ? 'pill-input' : undefined}
        value={inputText}
        onChange={(e) => onInputTextChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onManualAction();
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className={
          isPill
            ? 'flex-1 bg-white/[0.04] text-xs text-white placeholder-neutral-500 px-3 py-2 rounded-xl border border-white/[0.08] focus:outline-none focus:ring-1 focus:ring-white/30'
            : 'flex-1 h-9 bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-faint)] px-3.5 rounded-[var(--radius-control)] border border-[var(--border)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]'
        }
      />

      <button
        type="button"
        data-testid={isPill ? 'pill-send-btn' : undefined}
        onClick={onManualAction}
        className={
          isPill
            ? 'flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-black hover:bg-neutral-200 transition-colors cursor-pointer shrink-0 shadow-sm'
            : 'flex items-center gap-1.5 h-9 px-3.5 rounded-[var(--radius-control)] text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity cursor-pointer shrink-0'
        }
      >
        <Send size={13} className={isPill ? 'w-3.5 h-3.5' : undefined} />
        <span>{isNoteMode ? t.interviewNote : t.interviewAnswer}</span>
      </button>
    </>
  );

  if (isPill) {
    return (
      <div className="p-2.5 border-t border-white/[0.08] bg-white/[0.02] shrink-0 flex items-center gap-1.5">
        {dock}
      </div>
    );
  }
  return (
    <footer className="px-4 py-3 border-t border-[var(--border)] bg-[var(--bg)] shrink-0">
      <div className="flex items-center gap-2">{dock}</div>
    </footer>
  );
}
