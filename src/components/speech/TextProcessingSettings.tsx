import React from 'react';
import type { SpeechConfig } from '../../services/speechSettings';
import { I18nService } from '../../services/i18n';
import { Row } from '../ui/Row';
import { Toggle } from '../ui/Toggle';
import { WordListEditor } from './WordListEditor';
import { PhraseExpansionsSettings } from './PhraseExpansionsSettings';
import { SharedVocabSettings } from './SharedVocabSettings';
import { WHISPER_LANGUAGES } from './LanguageSettings';

export interface SpeechSectionProps {
  config: SpeechConfig;
  onChange: (patch: Partial<SpeechConfig>) => void;
  disabled?: boolean;
}

export type TextProcessingSettingsProps = SpeechSectionProps;

const selectClass =
  'px-2.5 py-1.5 rounded-md border text-xs bg-[var(--elevated)] text-[var(--text)] border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)] disabled:opacity-50';

/**
 * Text-level shaping that runs after transcription: the user's own filler words,
 * Chinese script conversion, and the preferred-language shortlist.
 *
 * All three are pure text transforms, so they behave identically for every engine.
 */
export const TextProcessingSettings: React.FC<TextProcessingSettingsProps> = ({
  config,
  onChange,
  disabled = false,
}) => {
  const t = I18nService.t();
  const script = config.chineseScript ?? 'as_transcribed';

  return (
    <div data-testid="text-processing-settings" className="space-y-5">
      <div
        className="p-4 rounded-[10px] border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <WordListEditor
          testId="custom-filler-words"
          label={t.settingsSpeechCustomFillers}
          description={t.settingsSpeechCustomFillersHint}
          values={config.customFillerWords ?? []}
          placeholder="ну, вот, типа"
          disabled={disabled}
          addLabel={t.speechAdd}
          clearLabel={t.speechClear}
          normalizeToLowerCase
          onChange={(next) => onChange({ customFillerWords: next })}
        />
      </div>

      <div
        className="p-4 rounded-[10px] border space-y-4"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <Row
          label={t.settingsSpeechChineseScript}
          description={t.settingsSpeechChineseScriptHint}
          control={
            <select
              aria-label={t.settingsSpeechChineseScript}
              data-testid="chinese-script-select"
              value={script}
              disabled={disabled}
              onChange={(e) => onChange({ chineseScript: e.target.value as SpeechConfig['chineseScript'] })}
              className={selectClass}
            >
              <option value="as_transcribed">{t.settingsSpeechChineseAsTranscribed}</option>
              <option value="simplified">{t.settingsSpeechChineseSimplified}</option>
              <option value="traditional">{t.settingsSpeechChineseTraditional}</option>
            </select>
          }
        />

        <Row
          label={t.settingsSpeechCapitalizeSentences}
          description={t.settingsSpeechCapitalizeSentencesHint}
          control={
            <Toggle
              checked={config.capitalizeSentences ?? false}
              disabled={disabled}
              onChange={(checked) => onChange({ capitalizeSentences: checked })}
            />
          }
        />

        <Row
          label={t.settingsSpeechFixDoubleCapitals}
          description={t.settingsSpeechFixDoubleCapitalsHint}
          control={
            <Toggle
              checked={config.fixDoubleInitialCapitals ?? false}
              disabled={disabled}
              onChange={(checked) => onChange({ fixDoubleInitialCapitals: checked })}
            />
          }
        />

        <Row
          label={t.settingsSpeechApplyInterviewVocab}
          description={t.settingsSpeechApplyInterviewVocabHint}
          control={
            <Toggle
              checked={config.applyInterviewVocabCorrections ?? false}
              disabled={disabled}
              onChange={(checked) => onChange({ applyInterviewVocabCorrections: checked })}
            />
          }
        />

        <WordListEditor
          testId="preferred-languages"
          label={t.settingsSpeechPreferredLanguages}
          description={t.settingsSpeechPreferredLanguagesHint}
          values={config.preferredLanguages ?? []}
          placeholder="ru, en"
          disabled={disabled}
          addLabel={t.speechAdd}
          clearLabel={t.speechClear}
          normalizeToLowerCase
          onChange={(next) =>
            // Only codes the picker knows: a typo would be a language that can
            // never be selected, which looks like a broken preference.
            onChange({ preferredLanguages: next.filter((c) => WHISPER_LANGUAGES.some((l) => l.code === c)) })
          }
        />
      </div>

      <div
        className="p-4 rounded-[10px] border space-y-5"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <PhraseExpansionsSettings config={config} onChange={onChange} disabled={disabled} />
        <SharedVocabSettings disabled={disabled} />
      </div>
    </div>
  );
};

