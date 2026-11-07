// src/components/interview/SubtitleRow.tsx
// Two-column utterance + auto-translation row for interview feed segments.

import React, { useState, useEffect, useRef } from 'react';
import { Languages, Loader2 } from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { AIGateway } from '../../services/aiGateway';
import { StoreService, DEFAULT_AI_SETTINGS } from '../../services/store';

export interface SubtitleRowProps {
  text: string;
  stream?: 'me' | 'them';
  lang?: 'ru' | 'en';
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
  completeFn,
  className = '',
}) => {
  const currentLang = lang ?? I18nService.getLang();
  const t = I18nService.t();

  const trimmed = text.trim();
  const key = `${currentLang}:${trimmed}`;
  const needsFetch = Boolean(trimmed) && stream === 'them' && !translationCache.has(key);

  const [fetchedTranslation, setFetchedTranslation] = useState<string>('');
  const [fetched, setFetched] = useState<boolean>(false);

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
            DEFAULT_AI_SETTINGS.baseUrl
          );
          const model = StoreService.getPreference<string>(
            'tempo_ai_model',
            DEFAULT_AI_SETTINGS.model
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

  return (
    <div
      data-testid="subtitle-row"
      className={`grid grid-cols-1 md:grid-cols-2 gap-3 p-3 rounded-xl bg-white/[0.03] border border-white/[0.06] text-xs font-sans ${className}`}
    >
      {/* Column 1: Original utterance */}
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-[10px] font-mono text-neutral-400 uppercase tracking-wide">
          <span
            className={`px-1 py-0.2 rounded border ${
              stream === 'me'
                ? 'text-indigo-300 bg-indigo-500/10 border-indigo-500/30'
                : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
            }`}
          >
            {stream}
          </span>
          <span>{t.subtitle_original || 'Оригинал'}</span>
        </div>
        <div
          data-testid="subtitle-original-text"
          className="text-neutral-200 leading-relaxed whitespace-pre-wrap select-text"
        >
          {text}
        </div>
      </div>

      {/* Column 2: Translation (for them-segments) */}
      <div className="space-y-1 border-t md:border-t-0 md:border-l md:pl-3 border-white/[0.06]">
        <div className="flex items-center gap-1.5 text-[10px] font-mono text-neutral-400 uppercase tracking-wide">
          <Languages size={11} className="text-amber-400" />
          <span>{t.subtitle_translation || 'Перевод'}</span>
          {loading && <Loader2 size={10} className="animate-spin text-amber-400 ml-1" />}
        </div>
        <div
          data-testid="subtitle-translation-text"
          className="text-neutral-300 leading-relaxed whitespace-pre-wrap select-text italic"
        >
          {loading && !translation ? (
            <span className="text-neutral-500 text-[11px] not-italic">
              {t.subtitle_translating || 'Перевод...'}
            </span>
          ) : (
            translation || (stream !== 'them' ? '—' : '')
          )}
        </div>
      </div>
    </div>
  );
};
