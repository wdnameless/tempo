// src/components/interview/SetupPanel.tsx
// Configuration sub-tab for interview response presets and TEMPO links.
// Only settings actually consumed by the interview views live here:
// response length, output language, autoscroll (localStorage keys are read
// in InterviewView/PillPanel).

import React, { useState } from 'react';
import {
  SlidersHorizontal,
  ExternalLink,
  Sliders,
  Sparkles,
  Layers,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { StoreService, DEFAULT_AI_SETTINGS } from '../../services/store';
import type { LengthPreset } from '../../services/interview/answers';
import { CoachSettings } from './CoachSettings';
import { coachPreference } from '../../services/interview/coach';
import { useAutoTranslate } from '../../services/interview/translatePref';

export function SetupPanel(): React.ReactElement {
  const t = I18nService.t();
  const ru = I18nService.getLang() === 'ru';
  const [coachModel, setCoachModel] = useState(() => localStorage.getItem(coachPreference) ?? '');

  // (a) Responses presets state
  const [lengthPreset, setLengthPreset] = useState<LengthPreset>(() => {
    if (typeof localStorage === 'undefined') return 'auto';
    return (localStorage.getItem('tempo_interview_resp_len') as LengthPreset) || 'auto';
  });

  const [outputLang, setOutputLang] = useState<string>(() => {
    if (typeof localStorage === 'undefined') return 'auto';
    return localStorage.getItem('tempo_interview_output_lang') || 'auto';
  });

  const [autoScroll, setAutoScroll] = useState<boolean>(() => {
    if (typeof localStorage === 'undefined') return true;
    return localStorage.getItem('tempo_interview_autoscroll') !== 'false';
  });
  const [autoTranslate, setAutoTranslate] = useAutoTranslate();

  // Provider / model badge state
  const [aiBaseUrl] = useState<string>(() =>
    StoreService.getPreference<string>('tempo_ai_base_url', DEFAULT_AI_SETTINGS.baseUrl),
  );
  const [aiModel] = useState<string>(() =>
    StoreService.getPreference<string>('tempo_ai_model', DEFAULT_AI_SETTINGS.model),
  );

  // Handlers for responses presets
  const handleLengthPresetChange = (preset: LengthPreset) => {
    setLengthPreset(preset);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_resp_len', preset);
    }
  };

  const handleOutputLangChange = (lang: string) => {
    setOutputLang(lang);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_output_lang', lang);
    }
  };

  const handleAutoScrollToggle = () => {
    const next = !autoScroll;
    setAutoScroll(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('tempo_interview_autoscroll', String(next));
    }
  };

  // Navigation link dispatchers
  const handleNavigateStt = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'stt' }));
    }
  };

  const handleNavigateAi = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'settings' }));
      window.dispatchEvent(new CustomEvent('tempo:settings-section', { detail: 'ai' }));
    }
  };

  // Derive friendly provider name from baseUrl
  const providerLabel = (() => {
    try {
      const parsed = new URL(aiBaseUrl);
      if (parsed.hostname.includes('openrouter')) return 'OpenRouter';
      if (parsed.hostname.includes('openai')) return 'OpenAI';
      if (parsed.hostname.includes('anthropic')) return 'Anthropic';
      if (parsed.hostname.includes('groq')) return 'Groq';
      if (parsed.hostname.includes('localhost') || parsed.hostname.includes('127.0.0.1')) return 'Local';
      return parsed.hostname;
    } catch {
      return 'AI Provider';
    }
  })();

  return (
    <div
      data-testid="interview-setup"
      className="flex flex-col h-full w-full overflow-y-auto bg-[var(--bg)] text-[var(--text)] select-text p-6 max-w-4xl mx-auto space-y-6"
    >
      {/* Header */}
      <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
        <div className="flex items-center gap-2">
          <SlidersHorizontal size={18} className="text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">{t.setup_title || 'Настройки интервью'}</h2>
        </div>
      </div>

      <section className="space-y-3 rounded-panel border border-[var(--border)] bg-[var(--surface)] p-5">
        <CoachSettings ru={ru} model={coachModel} onChange={(value) => {
          localStorage.setItem(coachPreference, value);
          setCoachModel(value);
        }} />
        <p className="text-meta text-[var(--text-muted)]">
          {coachModel
            ? (ru ? 'Для коротких подсказок в обычном интервью выбранный провайдер получает только текущий вопрос. Память и документы не передаются.' : 'For quick hints during regular interviews, the selected provider receives only the current question. Memory and documents are not shared.')
            : (ru ? 'Обычное интервью использует модель чата. Для тренировки модель выбирается отдельно.' : 'Regular interviews use the chat model. Practice has a separate model selector.')}
        </p>
      </section>
      {/* (a) Responses presets */}
      <section className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Sliders size={16} className="text-[var(--accent)]" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
            {t.responses_title || 'Параметры ответов'}
          </h3>
        </div>

        {/* Length preset segmented buttons */}
        <div>
          <label className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]">
            {t.responses_lenLabel || 'Длина ответов'}
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(
              [
                { id: 'auto', label: t.responses_lenAuto || 'Авто' },
                { id: 'short', label: t.responses_lenShort || 'Короткие (~200)' },
                { id: 'medium', label: t.responses_lenMedium || 'Средние (~600)' },
                { id: 'long', label: t.responses_lenLong || 'Развернутые (~1200)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleLengthPresetChange(opt.id)}
                aria-pressed={lengthPreset === opt.id}
                className={`px-3 py-2 rounded-xl text-xs font-medium transition-colors border text-center ${
                  lengthPreset === opt.id
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-[var(--accent)] shadow-sm'
                    : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Output language select */}
        <div>
          <label
            htmlFor="setup-output-lang"
            className="block text-xs font-medium mb-1.5 text-[var(--text-muted)]"
          >
            {t.responses_langLabel || 'Язык ответов'}
          </label>
          <select
            id="setup-output-lang"
            value={outputLang}
            onChange={(e) => handleOutputLangChange(e.target.value)}
            aria-label={t.responses_langLabel || 'Язык ответов'}
            className="w-full sm:w-64 bg-[var(--surface)] text-xs text-[var(--text)] px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          >
            <option value="auto">{t.responses_langAuto || 'Авто (язык системы)'}</option>
            <option value="ru">{t.responses_langRu || 'Русский'}</option>
            <option value="en">{t.responses_langEn || 'English'}</option>
          </select>
        </div>

        {/* Auto-scroll toggle */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]/50">
          <div>
            <span className="text-xs font-medium text-[var(--text)] block">
              {t.responses_autoscroll || 'Автопрокрутка ленты'}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              {t.responses_autoscrollDesc || 'Автоматически прокручивать к новым репликам'}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoScroll}
            aria-label={t.responses_autoscroll || 'Автопрокрутка ленты'}
            onClick={handleAutoScrollToggle}
            className={`w-10 h-5 rounded-full transition-colors relative cursor-pointer ${
              autoScroll ? 'bg-[var(--accent)]' : 'bg-[var(--surface)] border border-[var(--border)]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                autoScroll ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Auto-translate interviewer speech toggle */}
        <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]/50">
          <div>
            <span className="text-xs font-medium text-[var(--text)] block">
              {ru ? 'Автоперевод реплик собеседника' : 'Auto-translate interviewer speech'}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              {ru
                ? 'Показывать перевод только если собеседник говорит на другом языке'
                : 'Show translation column only when the interviewer speaks a different language'}
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoTranslate}
            aria-label={ru ? 'Автоперевод реплик собеседника' : 'Auto-translate interviewer speech'}
            onClick={() => setAutoTranslate(!autoTranslate)}
            className={`w-10 h-5 rounded-full transition-colors relative cursor-pointer ${
              autoTranslate ? 'bg-[var(--accent)]' : 'bg-[var(--surface)] border border-[var(--border)]'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                autoTranslate ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </section>

      {/* (d) Links row & provider/model badge */}
      <section className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
          <div className="flex items-center gap-2">
            <Layers size={16} className="text-[var(--accent)]" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text)]">
              {t.setup_linksTitle || 'Службы и настройки'}
            </h3>
          </div>

          {/* Current provider/model badge */}
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider">
              {t.setup_currentBadge || 'Провайдер'}:
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-mono font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--accent)]">
              <Sparkles size={11} />
              <span>
                {providerLabel} · {aiModel || 'default'}
              </span>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap pt-2 border-t border-[var(--border)]/50">
          <button
            type="button"
            onClick={handleNavigateStt}
            aria-label={t.setup_linkStt || 'Каталог моделей STT'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors shadow-sm"
          >
            <Layers size={14} className="text-[var(--accent)]" />
            <span>{t.setup_linkStt || 'Каталог моделей STT'}</span>
            <ExternalLink size={12} className="text-[var(--text-muted)]" />
          </button>

          <button
            type="button"
            onClick={handleNavigateAi}
            aria-label={t.setup_linkAi || 'Провайдеры AI'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors shadow-sm"
          >
            <Sparkles size={14} className="text-[var(--accent)]" />
            <span>{t.setup_linkAi || 'Провайдеры AI'}</span>
            <ExternalLink size={12} className="text-[var(--text-muted)]" />
          </button>
        </div>
      </section>
    </div>
  );
}
