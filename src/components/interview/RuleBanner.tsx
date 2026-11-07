// src/components/interview/RuleBanner.tsx
// Feed notification banner offering to turn a detected candidate or behavior pattern into a style rule.

import React, { useState } from 'react';
import { Sparkles, Check, X, Wand2 } from 'lucide-react';
import { I18nService } from '../../services/i18n';

export interface RuleBannerProps {
  text: string;
  title?: string;
  source?: 'candidate' | 'behavior-watch' | string;
  onApply: (ruleText: string) => void | Promise<void>;
  onDismiss: () => void;
  className?: string;
}

export function RuleBanner({
  text,
  title,
  source = 'candidate',
  onApply,
  onDismiss,
  className = '',
}: RuleBannerProps): React.ReactElement {
  const t = I18nService.t();
  const [isApplying, setIsApplying] = useState(false);

  const isBehaviorWatch = source === 'behavior-watch';

  const defaultTitle = isBehaviorWatch
    ? t.watch_prompt_title || 'Замечено повторяющееся пожелание к ответам'
    : t.banner_candidate_title || 'Обнаружено пожелание к стилю ответа';

  const handleApply = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsApplying(true);
    try {
      await onApply(text);
    } finally {
      setIsApplying(false);
    }
  };

  const handleDismiss = (e: React.MouseEvent) => {
    e.stopPropagation();
    onDismiss();
  };

  return (
    <div
      role="alert"
      data-testid={isBehaviorWatch ? 'behavior-watch-banner' : 'rule-candidate-banner'}
      className={`flex items-center justify-between p-3 rounded-xl border text-xs shadow-sm transition-all animate-fadeIn my-2 ${
        isBehaviorWatch
          ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
          : 'bg-indigo-500/10 border-indigo-500/30 text-indigo-200'
      } ${className}`}
    >
      <div className="flex items-start gap-2.5 max-w-[75%]">
        <div
          className={`p-1.5 rounded-lg shrink-0 ${
            isBehaviorWatch ? 'bg-amber-500/20 text-amber-300' : 'bg-indigo-500/20 text-indigo-300'
          }`}
        >
          {isBehaviorWatch ? <Wand2 size={13} /> : <Sparkles size={13} />}
        </div>
        <div>
          <div className="font-semibold text-[11px] mb-0.5">
            {title || defaultTitle}
          </div>
          <p
            data-testid="rule-candidate-text"
            className="text-[11px] opacity-90 line-clamp-2 italic"
          >
            «{text}»
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          data-testid="rule-candidate-dismiss"
          aria-label={t.banner_candidate_dismiss || 'Dismiss'}
          onClick={handleDismiss}
          className="p-1 rounded text-[var(--text-muted)] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X size={13} />
        </button>
        <button
          type="button"
          data-testid="rule-candidate-apply"
          disabled={isApplying}
          aria-label={t.banner_candidate_apply || 'Apply rule'}
          onClick={handleApply}
          className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold transition-all cursor-pointer shadow-sm ${
            isBehaviorWatch
              ? 'bg-amber-500/25 hover:bg-amber-500/35 text-amber-100 border border-amber-500/40'
              : 'bg-indigo-500/25 hover:bg-indigo-500/35 text-indigo-100 border border-indigo-500/40'
          }`}
        >
          <Check size={11} />
          <span>{isApplying ? '...' : t.banner_candidate_apply || 'Применить'}</span>
        </button>
      </div>
    </div>
  );
}
