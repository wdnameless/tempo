// src/components/interview/SubtitleRow.tsx
// Clean utterance card for interviewer segments with opt-in auto-translation
// (only splits into two columns when auto-translate is enabled and the spoken
// language differs from the user's target language).

import React, { useState, useEffect, useRef } from 'react';
import { Languages, Loader2, Copy, Check } from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { AIGateway } from '../../services/aiGateway';
import { StoreService, DEFAULT_AI_SETTINGS } from '../../services/store';
import {
  detectUtteranceLang,
  useAutoTranslate,
} from '../../services/interview/translatePref';

export interface SubtitleRowProps {
  text: string;
  stream?: 'me' | 'them';
  lang?: 'ru' | 'en';
  autoTranslate?: boolean;
  testIdPrefix?: string;
  completeFn?: (system: string, user: string) => Promise<string>;
  className?: string;
}

// In-memory module-level cache for translations to avoid redundant LLM calls
const translationCache = new Map<string, string>();

export function clearSubtitleTranslationCache(): void {
  translationCache.clear();
}

export function getSubtitleTranslationFromCache(key: string): string | undefined {
  return translationCache.get(key);
}

export const SubtitleRow: React.FC<SubtitleRowProps> = ({
  text,
  stream = 'them',
  lang,
  autoTranslate: autoTranslateProp,
  testIdPrefix = '',
  completeFn,
  className = '',
}) => {
  const currentLang = lang ?? I18nService.getLang();
  const ru = currentLang === 'ru';
  const t = I18nService.t();
  const [autoTranslatePref] = useAutoTranslate();

  const translateEnabled =
    autoTranslateProp !== undefined
      ? autoTranslateProp
      : completeFn !== undefined
      ? true
      : autoTranslatePref;

  const trimmed = text.trim();
  const spokenLang = detectUtteranceLang(trimmed);
  const shouldTranslate =
    translateEnabled &&
    Boolean(trimmed) &&
    stream === 'them' &&
    (spokenLang === null || spokenLang !== currentLang);

  const key = `${currentLang}:${trimmed}`;
  const needsFetch = shouldTranslate && !translationCache.has(key);

  const [fetchedTranslation, setFetchedTranslation] = useState<string>('');
  const [fetched, setFetched] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const loading = needsFetch && !fetched;
  const translation = translationCache.get(key) ?? fetchedTranslation;

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!needsFetch) {
      return;
    }

    let isCancelled = false;

    const translate = async () => {
      try {
        const targetLangName = currentLang === 'ru' ? 'Russian' : 'English';
        const system = `Translate the following interview speech segment into ${targetLangName}. Output ONLY the direct translation, without any quotes, notes, or commentary.`;
        const user = trimmed;

        let result = '';
        if (completeFn) {
          result = await completeFn(system, user);
        } else {
          const baseUrl = StoreService.getPreference<string>(
            'tempo_ai_base_url',
            DEFAULT_AI_SETTINGS.baseUrl,
          );
          const model = StoreService.getPreference<string>(
            'tempo_ai_model',
            DEFAULT_AI_SETTINGS.model,
          );
          result = await AIGateway.generateCompletion(system, user, { baseUrl, model });
        }

        const clean = (result || '').trim();
        if (clean) {
          translationCache.set(key, clean);
        }
        if (!isCancelled && mountedRef.current) {
          setFetchedTranslation(clean);
        }
      } catch {
        // graceful fallback on error
      } finally {
        if (!isCancelled && mountedRef.current) {
          setFetched(true);
        }
      }
    };

    void translate();

    return () => {
      isCancelled = true;
    };
  }, [needsFetch, text, stream, currentLang, completeFn, key, trimmed]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // clipboard unavailable
    }
  };

  const speakerLabel =
    stream === 'me'
      ? (ru ? 'Вы' : 'Me')
      : (ru ? 'Собеседник' : 'Interviewer');

  const showTranslationColumn = shouldTranslate && (loading || Boolean(translation));

  return (
    <div
      data-testid="subtitle-row"
      className={`group/sub rounded-xl bg-[var(--surface)]/80 border border-[var(--border)] px-3.5 py-2.5 text-xs font-sans transition-colors hover:border-[var(--border-strong)] ${
        showTranslationColumn ? 'grid grid-cols-1 md:grid-cols-2 gap-3' : 'space-y-1'
      } ${className}`}
    >
      {/* Original utterance */}
      <div className="space-y-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span
            data-testid={`${testIdPrefix}stream-tag-${stream}`}
            className={`inline-flex items-center px-1.5 py-0.5 rounded-md border text-[10px] font-medium ${
              stream === 'me'
                ? 'text-indigo-300 bg-indigo-500/10 border-indigo-500/25'
                : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
            }`}
          >
            {speakerLabel}
          </span>
          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label="Copy"
            title="Copy"
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 opacity-0 group-hover/sub:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
          >
            {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
          </button>
        </div>
        <div
          data-testid="subtitle-original-text"
          className="text-[var(--text)] leading-relaxed whitespace-pre-wrap select-text"
        >
          {text}
        </div>
      </div>

      {/* Translation column (only rendered when auto-translate is ON and languages differ) */}
      {showTranslationColumn && (
        <div className="space-y-1 border-t md:border-t-0 md:border-l md:pl-3 pt-2 md:pt-0 border-[var(--border)] min-w-0">
          <div className="flex items-center gap-1.5 text-[10px] font-medium text-[var(--text-muted)]">
            <Languages size={11} className="text-amber-400" />
            <span>{t.subtitle_translation || (ru ? 'Перевод' : 'Translation')}</span>
            {loading && <Loader2 size={10} className="animate-spin text-amber-400" />}
          </div>
          <div
            data-testid="subtitle-translation-text"
            className="text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap select-text"
          >
            {loading && !translation ? (
              <span className="text-[var(--text-faint)] text-[11px]">
                {t.subtitle_translating || (ru ? 'Перевод…' : 'Translating…')}
              </span>
            ) : (
              translation
            )}
          </div>
        </div>
      )}
    </div>
  );
};
