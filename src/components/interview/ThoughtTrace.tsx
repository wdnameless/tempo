// src/components/interview/ThoughtTrace.tsx
// Amber container rendering <think> content extracted from answer text.
// Copy button copies SPOKEN text only.

import React, { useState } from 'react';
import { Brain, ChevronDown, ChevronRight, Copy, Check } from 'lucide-react';
import { splitThought } from '../../services/interview/livecode';
import { I18nService } from '../../services/i18n';

export interface ThoughtTraceProps {
  /** Raw model output containing <think>...</think>, or thought text if pre-split */
  text: string;
  /** Optional spoken answer override if already split */
  spoken?: string;
  defaultExpanded?: boolean;
  className?: string;
}

export const ThoughtTrace: React.FC<ThoughtTraceProps> = ({
  text,
  spoken: propSpoken,
  defaultExpanded = true,
  className = '',
}) => {
  const t = I18nService.t();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [copied, setCopied] = useState(false);

  const { thought, spoken: parsedSpoken } = splitThought(text);
  const spokenText = propSpoken !== undefined ? propSpoken : parsedSpoken;

  if (!thought) {
    return null;
  }

  const handleCopySpoken = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (copied) return;
    try {
      await navigator.clipboard.writeText(spokenText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div
      data-testid="thought-trace"
      className={`rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-xs overflow-hidden transition-all ${className}`}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((prev) => !prev);
          }
        }}
        className="flex items-center justify-between px-3 py-2 cursor-pointer select-none bg-amber-500/5 hover:bg-amber-500/15 transition-colors"
      >
        <div className="flex items-center gap-2 font-medium text-[11px] text-amber-300">
          <Brain size={13} className="text-amber-400 shrink-0" />
          <span>{t.thought_title || 'Ход мыслей'}</span>
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </div>

        <button
          type="button"
          data-testid="thought-copy-spoken-btn"
          onClick={handleCopySpoken}
          title={t.thought_copy || 'Скопировать ответ (без мыслей)'}
          aria-label={t.thought_copy || 'Скопировать ответ'}
          className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-amber-300 hover:text-amber-100 hover:bg-amber-500/20 transition-colors cursor-pointer"
        >
          {copied ? (
            <>
              <Check size={11} className="text-emerald-400" />
              <span className="text-emerald-400">{t.thought_copied || 'Скопировано'}</span>
            </>
          ) : (
            <>
              <Copy size={11} />
              <span>{t.thought_copy || 'Ответ'}</span>
            </>
          )}
        </button>
      </div>

      {expanded && (
        <div
          data-testid="thought-trace-body"
          className="px-3 pb-2.5 pt-1 text-[11px] leading-relaxed font-sans text-amber-100/90 whitespace-pre-wrap border-t border-amber-500/20"
        >
          {thought}
        </div>
      )}
    </div>
  );
};
