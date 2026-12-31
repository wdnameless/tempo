// src/components/interview/InterviewInputDock.tsx
// Minimalist unified composer dock for the main interview view and the pill panel.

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

  const composer = (
    <div
      className={
        isPill
          ? 'flex items-center gap-1.5 w-full rounded-xl border border-white/[0.08] bg-white/[0.03] px-1.5 py-1 focus-within:border-white/25 transition-colors'
          : 'flex items-center gap-1.5 w-full max-w-3xl mx-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 focus-within:border-[var(--border-strong)] transition-colors'
      }
    >
      <button
        type="button"
        data-testid={isPill ? 'pill-note-btn' : undefined}
        onClick={onToggleNoteMode}
        title={t.interviewNote}
        aria-label={t.interviewNote}
        aria-pressed={isNoteMode}
        className={
          isPill
            ? `w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                isNoteMode
                  ? 'bg-white/15 text-white'
                  : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06]'
              }`
            : `inline-flex items-center justify-center h-8 w-8 rounded-lg transition-colors cursor-pointer shrink-0 ${
                isNoteMode
                  ? 'bg-[var(--surface-active)] text-[var(--text)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
              }`
        }
      >
        <StickyNote size={isPill ? 13 : 15} />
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
            ? 'flex-1 min-w-0 bg-transparent text-xs text-white placeholder-neutral-500 px-1.5 py-1 focus:outline-none'
            : 'flex-1 min-w-0 h-8 bg-transparent text-xs text-[var(--text)] placeholder-[var(--text-faint)] px-2 focus:outline-none'
        }
      />

      <button
        type="button"
        data-testid={isPill ? 'pill-send-btn' : undefined}
        onClick={onManualAction}
        className={
          isPill
            ? 'flex items-center gap-1 h-7 px-2.5 rounded-lg text-[11px] font-medium bg-white text-black hover:bg-neutral-200 transition-colors cursor-pointer shrink-0'
            : 'flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium bg-[var(--text)] text-[var(--bg)] hover:opacity-90 transition-opacity cursor-pointer shrink-0'
        }
      >
        <Send size={12} />
        <span>{isNoteMode ? t.interviewNote : t.interviewAnswer}</span>
      </button>
    </div>
  );

  if (isPill) {
    return (
      <div className="px-2.5 py-2 border-t border-white/[0.06] shrink-0">
        {composer}
      </div>
    );
  }
  return (
    <footer className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg)] shrink-0">
      {composer}
    </footer>
  );
}
