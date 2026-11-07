// src/components/interview/LivecodeBlock.tsx
// Component for livecode answer mode: plan line + <pre> code (preserving indent) + copy button + narration.

import React, { useState } from 'react';
import { Code2, Copy, Check, Terminal } from 'lucide-react';
import { parseLivecode } from '../../services/interview/livecode';
import { I18nService } from '../../services/i18n';

export interface LivecodeBlockProps {
  /** Raw text containing plan, fenced code, and narration, or omit if passing props individually */
  text?: string;
  plan?: string;
  code?: string;
  language?: string;
  narration?: string;
  className?: string;
}

export const LivecodeBlock: React.FC<LivecodeBlockProps> = ({
  text,
  plan: propPlan,
  code: propCode,
  language: propLanguage,
  narration: propNarration,
  className = '',
}) => {
  const t = I18nService.t();
  const [copied, setCopied] = useState(false);

  const parsed = text ? parseLivecode(text) : null;
  const plan = propPlan !== undefined ? propPlan : parsed?.plan ?? '';
  const code = propCode !== undefined ? propCode : parsed?.code ?? '';
  const language = propLanguage !== undefined ? propLanguage : parsed?.language;
  const narration = propNarration !== undefined ? propNarration : parsed?.narration ?? '';

  const handleCopyCode = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (copied || !code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div
      data-testid="livecode-block"
      className={`rounded-xl border border-neutral-800 bg-neutral-950/60 p-3 space-y-2.5 font-sans text-xs ${className}`}
    >
      {/* Plan line */}
      {plan && (
        <div data-testid="livecode-plan" className="flex items-start gap-2 text-indigo-300 font-medium leading-relaxed">
          <Terminal size={14} className="mt-0.5 shrink-0 text-indigo-400" />
          <div className="flex-1">
            <span className="text-[10px] uppercase font-mono tracking-wider opacity-70 block mb-0.5">
              {t.livecode_plan || 'План'}
            </span>
            <span>{plan}</span>
          </div>
        </div>
      )}

      {/* Code block with copy button (preserving indent, no highlighter dependency) */}
      {code && (
        <div className="relative group rounded-lg overflow-hidden border border-neutral-800/80 bg-neutral-900/90">
          <div className="flex items-center justify-between px-3 py-1.5 bg-neutral-900 border-b border-neutral-800 text-[10px] font-mono text-neutral-400">
            <div className="flex items-center gap-1.5">
              <Code2 size={12} className="text-neutral-400" />
              <span>{language || 'code'}</span>
            </div>

            <button
              type="button"
              data-testid="livecode-copy-btn"
              onClick={handleCopyCode}
              aria-label={t.livecode_copy || 'Копировать код'}
              title={t.livecode_copy || 'Копировать код'}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-neutral-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check size={11} className="text-emerald-400" />
                  <span className="text-emerald-400">{t.livecode_copied || 'Скопировано'}</span>
                </>
              ) : (
                <>
                  <Copy size={11} />
                  <span>{t.livecode_copy || 'Копировать'}</span>
                </>
              )}
            </button>
          </div>

          <pre
            data-testid="livecode-pre"
            className="p-3 text-xs font-mono text-neutral-100 overflow-x-auto whitespace-pre leading-relaxed select-text"
          >
            <code>{code}</code>
          </pre>
        </div>
      )}

      {/* Narration */}
      {narration && (
        <div data-testid="livecode-narration" className="text-xs leading-relaxed text-neutral-300 whitespace-pre-wrap pt-0.5">
          {narration}
        </div>
      )}
    </div>
  );
};
