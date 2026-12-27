import React, { useState } from 'react';
import { Plus, X, ArrowRight } from 'lucide-react';
import type { SpeechConfig, PhraseExpansion } from '../../services/speechSettings';
import { I18nService } from '../../services/i18n';

export interface PhraseExpansionsSettingsProps {
  config: SpeechConfig;
  onChange: (patch: Partial<SpeechConfig>) => void;
  disabled?: boolean;
}

const inputClass =
  'flex-1 min-w-0 px-3 py-2 rounded-[8px] border text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] disabled:opacity-40 disabled:cursor-not-allowed';

export const PhraseExpansionsSettings: React.FC<PhraseExpansionsSettingsProps> = ({
  config,
  onChange,
  disabled = false,
}) => {
  const t = I18nService.t();
  const [trigger, setTrigger] = useState('');
  const [replacement, setReplacement] = useState('');
  const expansions = config.phraseExpansions ?? [];

  const commit = () => {
    const nextTrigger = trigger.trim();
    if (!nextTrigger) return;
    const rest = expansions.filter((e) => e.trigger.toLowerCase() !== nextTrigger.toLowerCase());
    onChange({ phraseExpansions: [...rest, { trigger: nextTrigger, replacement: replacement.trim() }] });
    setTrigger('');
    setReplacement('');
  };

  const remove = (target: PhraseExpansion) => {
    onChange({ phraseExpansions: expansions.filter((e) => e.trigger !== target.trigger) });
  };

  const commitOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    }
  };

  return (
    <div data-testid="phrase-expansions-settings" className="space-y-3">
      <div className="flex flex-col gap-0.5">
        <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
          {t.settingsSpeechPhraseExpansions}
        </div>
        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t.settingsSpeechPhraseExpansionsHint}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <input
          type="text"
          data-testid="phrase-expansion-trigger-input"
          aria-label={t.settingsSpeechPhraseTrigger}
          value={trigger}
          onChange={(e) => setTrigger(e.target.value)}
          onKeyDown={commitOnEnter}
          placeholder={t.settingsSpeechPhraseTrigger}
          disabled={disabled}
          className={inputClass}
          style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
        />
        <ArrowRight className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
        <input
          type="text"
          data-testid="phrase-expansion-replacement-input"
          aria-label={t.settingsSpeechPhraseReplacement}
          value={replacement}
          onChange={(e) => setReplacement(e.target.value)}
          onKeyDown={commitOnEnter}
          placeholder={t.settingsSpeechPhraseReplacement}
          disabled={disabled}
          className={inputClass}
          style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
        />
        <button
          type="button"
          data-testid="phrase-expansion-add"
          onClick={commit}
          disabled={disabled || !trigger.trim()}
          className="flex items-center gap-1.5 px-3 py-2 rounded-[8px] text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{t.speechAdd}</span>
        </button>
      </div>

      {expansions.length > 0 && (
        <div className="flex flex-wrap gap-1.5" data-testid="phrase-expansions-list">
          {expansions.map((e) => (
            <span
              key={e.trigger}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-xs border"
              style={{
                backgroundColor: 'var(--elevated)',
                borderColor: 'var(--border)',
                color: 'var(--text)',
              }}
            >
              <span>{e.trigger}</span>
              <ArrowRight className="w-3 h-3" style={{ color: 'var(--text-muted)' }} />
              <span>{e.replacement}</span>
              <button
                type="button"
                aria-label={`${t.speechClear}: ${e.trigger}`}
                data-testid={`phrase-expansion-remove-${e.trigger}`}
                disabled={disabled}
                onClick={() => remove(e)}
                className="hover:text-red-400 transition-colors cursor-pointer disabled:opacity-40"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export default PhraseExpansionsSettings;
