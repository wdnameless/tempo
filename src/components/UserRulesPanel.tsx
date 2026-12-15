import React, { useEffect, useState } from 'react';
import { BookMarked, Sparkles, Check, RotateCcw } from 'lucide-react';
import {
  loadUserRules,
  saveUserRules,
  subscribeUserRules,
  DEFAULT_PROACTIVE_RULE,
  type UserRulesConfig,
} from '../services/userRules';

export interface UserRulesPanelProps {
  compact?: boolean;
  onSaved?: () => void;
}

const QUICK_RULE_PRESETS = [
  {
    label: 'Краткость и факты',
    text: 'Отвечай максимально сжато, по делу, без воды и вводных фраз.',
  },
  {
    label: 'Проактивные улучшения',
    text: DEFAULT_PROACTIVE_RULE,
  },
  {
    label: 'Сначала план',
    text: 'Перед сложными изменениями сначала предложи короткий план из 3–5 шагов.',
  },
];

export const UserRulesPanel: React.FC<UserRulesPanelProps> = ({ compact = false, onSaved }) => {
  const [cfg, setCfg] = useState<UserRulesConfig>(() => loadUserRules());
  const [draft, setDraft] = useState<string>(() => loadUserRules().rules);
  const [savedFeedback, setSavedFeedback] = useState(false);

  useEffect(() => {
    return subscribeUserRules((next) => {
      setCfg(next);
      setDraft(next.rules);
    });
  }, []);

  const handleSave = () => {
    const next = saveUserRules({ rules: draft });
    setCfg(next);
    setSavedFeedback(true);
    onSaved?.();
    window.setTimeout(() => setSavedFeedback(false), 1800);
  };

  const handleToggleProactive = (checked: boolean) => {
    const next = saveUserRules({ proactiveImprovements: checked });
    setCfg(next);
  };

  const handleAppendPreset = (text: string) => {
    const nextText = draft.trim() ? `${draft.trim()}\n- ${text}` : `- ${text}`;
    setDraft(nextText);
  };

  return (
    <div
      data-testid="user-rules-panel"
      className={`rounded-xl border space-y-3 ${compact ? 'p-3.5' : 'p-5'}`}
      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <BookMarked className="w-4 h-4 text-[var(--accent)]" />
            <span>User Rules (Инструкции поведения агента)</span>
          </div>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Правила действуют в обоих режимах AI: в чате и в Live. Задайте тон, ограничения и рабочие привычки.
          </p>
        </div>
      </div>

      {/* Proactive Improvement Practice toggle */}
      <label
        className="flex items-start justify-between gap-3 p-3 rounded-lg border cursor-pointer"
        style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
      >
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Проактивно предлагать улучшения</span>
          </div>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Агент сам подсвечивает слабые места и предлагает 1–2 конкретных улучшения после выполнения задач.
          </p>
        </div>
        <input
          type="checkbox"
          data-testid="user-rules-proactive-toggle"
          checked={cfg.proactiveImprovements}
          onChange={(e) => handleToggleProactive(e.target.checked)}
          className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer shrink-0"
        />
      </label>

      {/* Quick preset chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        {QUICK_RULE_PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            onClick={() => handleAppendPreset(p.text)}
            className="px-2 py-1 rounded-md border text-[11px] font-medium hover:bg-[var(--elevated)] transition-colors cursor-pointer"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            + {p.label}
          </button>
        ))}
      </div>

      {/* Free-form Markdown rules textarea */}
      <textarea
        data-testid="user-rules-textarea"
        rows={compact ? 4 : 6}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Например:\n- Всегда отвечай на русском и приводи проверяемые факты\n- Перед деструктивными командами переспрашивай\n- Предпочитай CLI-инструменты и прямую работу с файлами"
        className="w-full rounded-lg border px-3 py-2 text-xs font-mono leading-relaxed bg-[var(--bg)] text-[var(--text)] placeholder:text-[var(--text-muted)]/60 focus:outline-none focus:border-[var(--accent)] resize-y"
        style={{ borderColor: 'var(--border)' }}
      />

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            setDraft('');
            saveUserRules({ rules: '' });
          }}
          className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Сбросить текст</span>
        </button>

        <button
          type="button"
          data-testid="user-rules-save-btn"
          onClick={handleSave}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity cursor-pointer"
        >
          {savedFeedback ? <Check className="w-3.5 h-3.5" /> : null}
          <span>{savedFeedback ? 'Сохранено' : 'Сохранить правила'}</span>
        </button>
      </div>
    </div>
  );
};
