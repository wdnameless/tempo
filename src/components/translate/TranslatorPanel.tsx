import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ArrowLeftRight,
  BookOpen,
  Check,
  ClipboardPaste,
  Copy,
  History,
  Languages,
  Pin,
  RotateCcw,
  Trash2,
  WrapText,
  Plus,
  SlidersHorizontal,
  Sparkles,
  FileText,
  Layers,
  Loader2,
} from 'lucide-react';
import { ReferencePanel } from './ReferencePanel';
import { DocsPanel } from './DocsPanel';
import { CompareView } from './CompareView';
import { ProviderBar } from './ProviderBar';
import { Button, EmptyState, ScreenHeader, Select } from '../ui';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { getPref, setPref } from '../../services/settings';
import { isMacPlatform, registerShortcut } from '../../services/shortcuts';
import {
  COMMON_TRANSLATE_LANGUAGES,
  DEFAULT_TRANSLATE_SOURCE,
  DEFAULT_TRANSLATE_TARGET,
  extractTranslateErrorCode,
  getTranslateProviderPref,
  getTranslateSourcePref,
  getTranslateTargetPref,
  setTranslateProviderPref,
  setTranslateSourcePref,
  setTranslateTargetPref,
  TRANSLATE_ERRORS,
  TRANSLATE_PROVIDERS,
  translateText,
  type TranslatePair,
  type TranslateProviderId,
  type TranslateResponse,
} from '../../services/translate';
import {
  addHistoryEntry,
  clearAllHistory,
  getHistory,
  restoreHistoryEntry,
  subscribeTranslateHistory,
  type TranslateHistoryEntry,
} from '../../services/translateHistory';

import {
  summarizeText,
  rewriteText,
  type SummarizeLength,
  type RewriteStyle,
} from '../../services/translateAi';
import {
  applyRules,
  getTranslateRules,
  addTranslateRule,
  deleteTranslateRule,
  toggleTranslateRule,
  type TranslateRule,
} from '../../services/translateRules';
export const PREF_TRANSLATE_PINNED = 'tempo_translate_pinned';
export const DEFAULT_TRANSLATE_PINNED = ['en', 'ru', 'de', 'zh'];

export const TranslatorPanel: React.FC = () => {
  const [sourceLang, setSourceLang] = useState(() => getTranslateSourcePref() || DEFAULT_TRANSLATE_SOURCE);
  const [targetLang, setTargetLang] = useState(() => getTranslateTargetPref() || DEFAULT_TRANSLATE_TARGET);
  const [activeProvider, setActiveProvider] = useState<TranslateProviderId>(() => getTranslateProviderPref());
  const [pinnedLangs, setPinnedLangs] = useState<string[]>(() =>
    getPref<string[]>(PREF_TRANSLATE_PINNED, DEFAULT_TRANSLATE_PINNED),
  );
  const [activeMode, setActiveMode] = useState<'text' | 'docs' | 'compare'>('text');

  const [sourceText, setSourceText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [backTranslatedText, setBackTranslatedText] = useState('');
  const [detectedLang, setDetectedLang] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [backLoading, setBackLoading] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);

  const [copied, setCopied] = useState(false);
  const [historyItems, setHistoryItems] = useState<TranslateHistoryEntry[]>([]);
  const [sidebarTab, setSidebarTab] = useState<'history' | 'reference'>('history');
  const [selectedTerm, setSelectedTerm] = useState<string>('');

  const [aiMode, setAiMode] = useState<'summarize' | 'rewrite'>('summarize');
  const [summarizeLength, setSummarizeLength] = useState<SummarizeLength>('medium');
  const [rewriteStyle, setRewriteStyle] = useState<RewriteStyle>('formal');
  const [aiResult, setAiResult] = useState<string>('');
  const [aiLoading, setAiLoading] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiCopied, setAiCopied] = useState<boolean>(false);

  const [rulesAppliedCount, setRulesAppliedCount] = useState<number>(0);
  const [showRulesDrawer, setShowRulesDrawer] = useState<boolean>(false);
  const [showAiDrawer, setShowAiDrawer] = useState<boolean>(false);
  const [rulesList, setRulesList] = useState<TranslateRule[]>(() => getTranslateRules());
  const [newRuleFind, setNewRuleFind] = useState<string>('');
  const [newRuleReplace, setNewRuleReplace] = useState<string>('');
  const t = I18nService.t();
  const tRecord = t as unknown as Record<string, string>;

  const activeReqRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const pinnedLangsRef = useRef(pinnedLangs);
  const targetLangRef = useRef(targetLang);
  const sourceLangRef = useRef(sourceLang);

  useEffect(() => {
    pinnedLangsRef.current = pinnedLangs;
    targetLangRef.current = targetLang;
    sourceLangRef.current = sourceLang;
  }, [pinnedLangs, targetLang, sourceLang]);

  // Load history on mount and subscribe to changes
  const refreshHistory = useCallback(async () => {
    try {
      const items = await getHistory(200);
      setHistoryItems(items);
    } catch (err) {
      console.error('Failed to load translate history:', err);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void refreshHistory();
    });
    return subscribeTranslateHistory(() => {
      void refreshHistory();
    });
  }, [refreshHistory]);

  const executeBackTranslation = useCallback(async (text: string, effSource: string, effTarget: string, reqId: number, provider?: TranslateProviderId) => {
    if (!text.trim() || !effSource || effSource.toLowerCase() === 'auto' || !effTarget) {
      setBackTranslatedText('');
      return;
    }
    setBackLoading(true);
    try {
      if (isTauri()) {
        const res = await invoke<TranslateResponse>('translate_back', {
          text: text.trim(),
          source: effSource,
          target: effTarget,
          provider,
        });
        if (reqId === activeReqRef.current) {
          setBackTranslatedText(res?.translated_text || '');
        }
      } else {
        if (reqId === activeReqRef.current) {
          setBackTranslatedText(`[Reversed] ${text}`);
        }
      }
    } catch (err) {
      if (reqId === activeReqRef.current) {
        console.warn('Back translation failed:', err);
        setBackTranslatedText('');
      }
    } finally {
      if (reqId === activeReqRef.current) {
        setBackLoading(false);
      }
    }
  }, []);

  const runTranslation = useCallback(
    async (text: string, pair: TranslatePair) => {
      const trimmed = text.trim();
      if (!trimmed) {
        setTranslatedText('');
        setBackTranslatedText('');
        setDetectedLang(null);
        setErrorKey(null);
        setCustomError(null);
        setLoading(false);
        setRulesAppliedCount(0);
        return;
      }

      // Apply find->replace rules before translation
      const { text: processedText, count: appliedCount } = applyRules(trimmed);
      setRulesAppliedCount(appliedCount);

      const reqId = ++activeReqRef.current;
      setLoading(true);
      setErrorKey(null);
      setCustomError(null);

      try {
        const res = await translateText(processedText, pair);
        if (reqId === activeReqRef.current) {
          const transResult = res.translated_text || '';
          setTranslatedText(transResult);
          const detected = res.detected_language ?? null;
          setDetectedLang(detected);

          // Record to persistent history
          const effSource = (pair.source === 'auto' ? detected || 'auto' : pair.source) || 'auto';
          void addHistoryEntry(effSource, pair.target, trimmed, transResult).catch(() => {});

          // Execute back translation if possible
          const backSource = effSource === 'auto' ? (detected && detected !== 'auto' ? detected : '') : effSource;
          if (backSource && backSource !== pair.target && transResult) {
            void executeBackTranslation(transResult, backSource, pair.target, reqId, pair.provider);
          } else {
            setBackTranslatedText('');
          }
        }
      } catch (err) {
        if (reqId === activeReqRef.current) {
          const code = extractTranslateErrorCode(err);
          const i18nCode = TRANSLATE_ERRORS[code];
          if (i18nCode) {
            setErrorKey(i18nCode);
          } else {
            setCustomError(err instanceof Error ? err.message : String(err));
          }
          setTranslatedText('');
          setBackTranslatedText('');
        }
      } finally {
        if (reqId === activeReqRef.current) {
          setLoading(false);
        }
      }
    },
    [executeBackTranslation],
  );

  // Debounced translation trigger (500ms)
  const triggerDebouncedTranslate = useCallback(
    (text: string, sLang: string, tLang: string, providerOverride?: TranslateProviderId) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      const effProvider = providerOverride ?? activeProvider;
      debounceTimerRef.current = window.setTimeout(() => {
        void runTranslation(text, { source: sLang, target: tLang, provider: effProvider });
      }, 500);
    },
    [runTranslation, activeProvider],
  );

  const handleSelectProvider = async (nextProvider: TranslateProviderId) => {
    setActiveProvider(nextProvider);
    await setTranslateProviderPref(nextProvider);
    if (sourceText.trim()) {
      void runTranslation(sourceText, {
        source: sourceLang,
        target: targetLang,
        provider: nextProvider,
      });
    }
  };

  const handleSourceChange = async (newSource: string) => {
    setSourceLang(newSource);
    await setTranslateSourcePref(newSource);
    triggerDebouncedTranslate(sourceText, newSource, targetLang);
  };

  const handleTargetChange = async (newTarget: string) => {
    if (newTarget === 'auto') return;
    setTargetLang(newTarget);
    await setTranslateTargetPref(newTarget);
    triggerDebouncedTranslate(sourceText, sourceLang, newTarget);
  };

  const handleSwap = async () => {
    const effectiveSource = sourceLang === 'auto' ? detectedLang : sourceLang;
    if (!effectiveSource || effectiveSource === 'auto' || effectiveSource === targetLang) {
      return;
    }
    const nextSource = targetLang;
    const nextTarget = effectiveSource;

    setSourceLang(nextSource);
    setTargetLang(nextTarget);
    await setTranslateSourcePref(nextSource);
    await setTranslateTargetPref(nextTarget);

    const nextText = translatedText || sourceText;
    setSourceText(nextText);
    void runTranslation(nextText, { source: nextSource, target: nextTarget, provider: activeProvider });
  };

  // Button: Remove line breaks (unwrap)
  const handleUnwrapLines = () => {
    if (!sourceText) return;
    const unwrapped = sourceText.replace(/\r?\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    setSourceText(unwrapped);
    void runTranslation(unwrapped, { source: sourceLang, target: targetLang, provider: activeProvider });
  };

  const handleCopy = async () => {
    const textToCopy = translatedText || sourceText;
    if (!textToCopy) return;
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard error
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setSourceText(text);
        void runTranslation(text, { source: sourceLang, target: targetLang, provider: activeProvider });
      }
    } catch {
      // Ignore clipboard permission error
    }
  };

  const handleClear = () => {
    setSourceText('');
    setTranslatedText('');
    setBackTranslatedText('');
    setDetectedLang(null);
    setErrorKey(null);
    setCustomError(null);
  };

  // Pin language handling
  const handleTogglePin = async (langCode: string) => {
    if (langCode === 'auto') return;
    let next: string[];
    if (pinnedLangs.includes(langCode)) {
      next = pinnedLangs.filter((l) => l !== langCode);
    } else {
      if (pinnedLangs.length >= 4) {
        next = [...pinnedLangs.slice(1), langCode];
      } else {
        next = [...pinnedLangs, langCode];
      }
    }
    setPinnedLangs(next);
    await setPref(PREF_TRANSLATE_PINNED, next);
  };

  const handleRunAi = async () => {
    const textToProcess = sourceText.trim();
    if (!textToProcess) return;
    setAiLoading(true);
    setAiError(null);
    try {
      if (aiMode === 'summarize') {
        const res = await summarizeText(textToProcess, summarizeLength);
        setAiResult(res.text);
      } else {
        const res = await rewriteText(textToProcess, rewriteStyle);
        setAiResult(res.text);
      }
    } catch (err) {
      const code = extractTranslateErrorCode(err);
      const i18nCode = TRANSLATE_ERRORS[code];
      setAiError(i18nCode ? (tRecord[i18nCode] || i18nCode) : String(err));
    } finally {
      setAiLoading(false);
    }
  };

  const handleAiCopy = async () => {
    if (!aiResult) return;
    try {
      await navigator.clipboard.writeText(aiResult);
      setAiCopied(true);
      window.setTimeout(() => setAiCopied(false), 2000);
    } catch (e) {
      console.error('Failed to copy AI text:', e);
    }
  };

  const handleAiToCabinet = () => {
    if (!aiResult) return;
    setSourceText(aiResult);
    triggerDebouncedTranslate(aiResult, sourceLang, targetLang);
  };

  const handleAddRule = async () => {
    if (!newRuleFind.trim()) return;
    await addTranslateRule({
      find: newRuleFind.trim(),
      replace: newRuleReplace,
      enabled: true,
    });
    setRulesList(getTranslateRules());
    setNewRuleFind('');
    setNewRuleReplace('');
  };

  const handleToggleRule = async (id: string) => {
    await toggleTranslateRule(id);
    setRulesList(getTranslateRules());
  };

  const handleDeleteRule = async (id: string) => {
    await deleteTranslateRule(id);
    setRulesList(getTranslateRules());
  };

  // Cycle pinned languages via Ctrl+L
  const cyclePinned = useCallback(async () => {
    const pins = pinnedLangsRef.current;
    if (pins.length === 0) return;
    const current = targetLangRef.current;
    const idx = pins.indexOf(current);
    const nextIdx = idx >= 0 ? (idx + 1) % pins.length : 0;
    const nextTarget = pins[nextIdx];
    setTargetLang(nextTarget);
    await setTranslateTargetPref(nextTarget);
    triggerDebouncedTranslate(sourceText, sourceLangRef.current, nextTarget);
  }, [sourceText, triggerDebouncedTranslate]);

  // App-local Ctrl+L shortcut
  useEffect(() => {
    const unregister = registerShortcut({
      id: 'translate-cycle-pinned',
      keys: isMacPlatform() ? ['⌘', 'L'] : ['Ctrl', 'L'],
      scope: 'app',
      run: () => {
        void cyclePinned();
      },
      description: 'Cycle pinned target languages',
      group: 'Translate',
    });
    return () => {
      unregister();
    };
  }, [cyclePinned]);

  const handleRestoreHistory = (item: TranslateHistoryEntry) => {
    const restored = restoreHistoryEntry(item);
    setSourceLang(restored.pair.source);
    setTargetLang(restored.pair.target);
    setSourceText(restored.srcText);
    setTranslatedText(restored.trans);
    setBackTranslatedText('');
    setErrorKey(null);
    setCustomError(null);
    void setTranslateSourcePref(restored.pair.source);
    void setTranslateTargetPref(restored.pair.target);
  };

  const handleClearHistory = async () => {
    await clearAllHistory();
    setHistoryItems([]);
  };

  const errorMessage = errorKey
    ? tRecord[errorKey] || errorKey
    : customError || null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <div className="flex shrink-0 flex-col gap-3 border-b border-[var(--border)] bg-[var(--bg)] px-4 py-3 lg:px-5">
        <ScreenHeader
          className="pb-0"
          title={
            <div className="flex items-center gap-2">
              <Languages size={18} className="text-[var(--accent)]" />
              <span>{t.tempo_translate_panel_title || 'Переводчик'}</span>
            </div>
          }
          action={
            <div className="flex items-center gap-1 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-1">
              <Button
                type="button"
                variant={activeMode === 'text' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setActiveMode('text')}
              >
                {t.tempo_translate_panel_title || 'Текст'}
              </Button>
              <Button
                type="button"
                data-testid="mode-tab-docs"
                variant={activeMode === 'docs' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setActiveMode('docs')}
              >
                <FileText size={12} />
                <span>{t.tempo_translate_doc_title || 'Документы'}</span>
              </Button>
              <Button
                type="button"
                data-testid="mode-tab-compare"
                variant={activeMode === 'compare' ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setActiveMode('compare')}
              >
                <Layers size={12} />
                <span>{tRecord.tempo_translate_cmp_title || 'Сравнение'}</span>
              </Button>
            </div>
          }
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Select
              aria-label={t.tempo_translate_source || 'Исходный язык'}
              value={sourceLang}
              onChange={(e) => void handleSourceChange(e.target.value)}
              wrapperClassName="w-auto"
              className="min-w-[136px] pr-8 text-body"
            >
              <option value="auto">
                {detectedLang ? `Авто (${detectedLang})` : t.tempo_translate_panel_source_auto || 'Авто'}
              </option>
              {COMMON_TRANSLATE_LANGUAGES.map((lang) => (
                <option key={`src-${lang.code}`} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </Select>

            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void handleSwap()}
              title={t.tempo_translate_panel_swap || 'Поменять языки'}
              aria-label={t.tempo_translate_panel_swap || 'Поменять языки'}
            >
              <ArrowLeftRight size={14} />
            </Button>

            <Select
              aria-label={t.tempo_translate_target || 'Целевой язык'}
              value={targetLang}
              onChange={(e) => void handleTargetChange(e.target.value)}
              wrapperClassName="w-auto"
              className="min-w-[136px] pr-8 text-body"
            >
              {COMMON_TRANSLATE_LANGUAGES.map((lang) => (
                <option key={`tgt-${lang.code}`} value={lang.code}>
                  {lang.name}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void handleTogglePin(targetLang)}
              title={pinnedLangs.includes(targetLang) ? 'Открепить целевой язык' : 'Закрепить целевой язык'}
              aria-label="Toggle pin language"
              className="px-2"
            >
              <Pin size={12} className={pinnedLangs.includes(targetLang) ? 'fill-[var(--accent)]' : ''} />
            </Button>
            {pinnedLangs.map((pCode) => {
              const isActive = targetLang.toLowerCase() === pCode.toLowerCase();
              return (
                <button
                  key={`pin-${pCode}`}
                  type="button"
                  onClick={() => void handleTargetChange(pCode)}
                  className={`h-8 cursor-pointer rounded-[6px] px-2.5 text-meta font-semibold uppercase transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                    isActive
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                  }`}
                  title={`Выбрать ${pCode} (Ctrl+L)`}
                >
                  {pCode.toUpperCase()}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* QTranslate-style 1-click Provider Selector Bar */}
      <ProviderBar
        activeProvider={activeProvider}
        onSelectProvider={(p) => void handleSelectProvider(p)}
      />

      {/* Main Translation Split View & Clean History Sidebar */}
      <div className="flex min-h-0 flex-1 divide-x divide-[var(--border)] overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col gap-3.5 overflow-y-auto bg-[var(--bg)] p-4 lg:p-5">
          {activeMode === 'docs' ? (
            <DocsPanel
              sourceLang={sourceLang}
              targetLang={targetLang}
              provider={activeProvider}
              className="flex-1"
            />
          ) : activeMode === 'compare' ? (
            <CompareView
              text={sourceText}
              sourceLang={sourceLang}
              targetLang={targetLang}
              className="flex-1"
            />
          ) : (
            <>
              {/* Compact Action Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void handlePaste()}
                    title={t.tempo_translate_panel_paste || 'Вставить из буфера'}
                  >
                    <ClipboardPaste size={13} />
                    <span>{t.tempo_translate_panel_paste || 'Вставить'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleUnwrapLines}
                    disabled={!sourceText}
                    title={t.tempo_translate_panel_unwrap || 'Убрать переносы'}
                  >
                    <WrapText size={13} />
                    <span>{t.tempo_translate_panel_unwrap || 'Убрать переносы'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleClear}
                    disabled={!sourceText && !translatedText}
                    title={t.tempo_translate_panel_clear || 'Очистить'}
                  >
                    <RotateCcw size={13} />
                    <span>{t.tempo_translate_panel_clear || 'Очистить'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant={showRulesDrawer ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => setShowRulesDrawer((curr) => !curr)}
                    title={t.tempo_translate_ai_rules_title || 'Правила автозамены'}
                  >
                    <SlidersHorizontal size={13} />
                    <span>{t.tempo_translate_ai_rules_title || 'Правила'}</span>
                    {rulesAppliedCount > 0 && (
                      <span className="rounded bg-[var(--warning-soft)] px-1 text-micro font-bold text-[var(--warning)]">
                        {rulesAppliedCount}
                      </span>
                    )}
                  </Button>
                  <Button
                    type="button"
                    data-testid="translate-ai-toggle-btn"
                    variant={showAiDrawer || aiResult ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => setShowAiDrawer((v) => !v)}
                  >
                    <Sparkles size={13} />
                    <span>{t.tempo_translate_ai_title || 'AI-текст'}</span>
                  </Button>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleCopy()}
                  disabled={!translatedText && !sourceText}
                  title={copied ? t.tempo_translate_copied || 'Скопировано!' : t.tempo_translate_panel_copy || 'Копировать'}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copied ? (t.tempo_translate_copied || 'Скопировано!') : (t.tempo_translate_panel_copy || 'Копировать')}</span>
                </Button>
              </div>

              {/* Clean High-Contrast Two-Pane Text Area Grid */}
              <div className="grid min-h-[300px] flex-1 grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="flex flex-col rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 transition-colors focus-within:border-[var(--accent)]">
                  <div className="mb-2 flex items-center justify-between text-meta font-medium text-[var(--text-muted)]">
                    <span>{t.tempo_translate_panel_source_label || 'Исходный текст'}</span>
                    <span className="font-mono text-micro">{sourceText.length}</span>
                  </div>
                  <textarea
                    aria-label={t.tempo_translate_panel_source_label || 'Исходный текст'}
                    value={sourceText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSourceText(val);
                      triggerDebouncedTranslate(val, sourceLang, targetLang);
                    }}
                    placeholder={t.tempo_translate_panel_source_placeholder || 'Введите текст для перевода...'}
                    onSelect={(e) => {
                      const el = e.currentTarget;
                      const sel = el.value.substring(el.selectionStart, el.selectionEnd).trim();
                      if (sel && sel.length <= 100) {
                        setSelectedTerm(sel);
                      }
                    }}
                    className="flex-1 resize-none bg-transparent text-copy leading-relaxed text-[var(--text)] placeholder:text-[var(--text-faint)] focus:outline-none"
                  />
                </div>

                <div className="flex flex-col rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="mb-2 flex items-center justify-between gap-2 text-meta font-medium text-[var(--text-muted)]">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span>{t.tempo_translate_panel_target_label || 'Перевод'}</span>
                      <span className="rounded bg-[var(--elevated)] px-1.5 py-0.5 text-micro font-medium text-[var(--text-muted)]">
                        {TRANSLATE_PROVIDERS.find((p) => p.id === activeProvider)?.shortLabel ?? activeProvider}
                      </span>
                      {loading && (
                        <span className="animate-pulse text-micro text-[var(--accent)]">
                          {t.tempo_translate_panel_translating || 'Перевод...'}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 font-mono text-micro">{translatedText.length}</span>
                  </div>

                  {errorMessage ? (
                    <div className="rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-body text-[var(--danger-text)]">
                      {errorMessage}
                    </div>
                  ) : (
                    <div
                      aria-label={t.tempo_translate_panel_target_label || 'Перевод'}
                      className="flex-1 select-text overflow-y-auto whitespace-pre-wrap text-copy leading-relaxed text-[var(--text)]"
                    >
                      {translatedText || (
                        <span className="text-[var(--text-muted)] italic">
                          {loading ? (t.tempo_translate_panel_translating || 'Перевод...') : (t.tempo_translate_panel_target_placeholder || 'Перевод появится здесь...')}
                        </span>
                      )}
                    </div>
                  )}

                  {(backTranslatedText || backLoading) && (
                    <div className="mt-4 pt-3 border-t border-[var(--border)]">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1">
                        <span className="font-medium text-[var(--accent)]">
                          {t.tempo_translate_panel_back_trans || 'Обратный перевод'}
                        </span>
                        {backLoading && (
                          <span className="flex items-center gap-1 text-[10px] text-[var(--accent)]">
                            <Loader2 size={11} className="animate-spin" />
                            <span>{t.commonLoading || 'Загрузка…'}</span>
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--text-muted)] italic select-text leading-relaxed">
                        {backTranslatedText || (
                          <span className="flex items-center gap-1 text-[var(--text-muted)] not-italic">
                            <Loader2 size={11} className="animate-spin text-[var(--accent)]" />
                            <span>{t.commonLoading || 'Загрузка…'}</span>
                          </span>
                        )}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Collapsible Rules Drawer */}
              {showRulesDrawer && (
                <div className="p-3.5 rounded-xl bg-[var(--surface)] border border-[var(--border)] flex flex-col gap-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <SlidersHorizontal size={14} className="text-[var(--accent)]" />
                      <span className="font-semibold text-[var(--text)]">
                        {t.tempo_translate_ai_rules_title || 'Правила автозамены'}
                      </span>
                    </div>
                    {rulesAppliedCount > 0 && (
                      <span className="text-meta font-medium text-[var(--warning)]">
                        {t.tempo_translate_ai_rules_applied || 'Применено правил'}: {rulesAppliedCount}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder={t.tempo_translate_ai_rules_find || 'Найти'}
                      value={newRuleFind}
                      onChange={(e) => setNewRuleFind(e.target.value)}
                      className="flex-1 bg-[var(--bg)] border border-[var(--border)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <input
                      type="text"
                      placeholder={t.tempo_translate_ai_rules_replace || 'Заменить на'}
                      value={newRuleReplace}
                      onChange={(e) => setNewRuleReplace(e.target.value)}
                      className="flex-1 bg-[var(--bg)] border border-[var(--border)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAddRule()}
                      disabled={!newRuleFind.trim()}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      <Plus size={12} />
                      <span>{t.tempo_translate_ai_rules_add || 'Добавить'}</span>
                    </button>
                  </div>

                  <div className="max-h-36 overflow-y-auto space-y-1.5">
                    {rulesList.length === 0 ? (
                      <p className="text-[var(--text-muted)] italic text-[11px] py-1">
                        {t.tempo_translate_ai_rules_empty || 'Нет правил автозамены'}
                      </p>
                    ) : (
                      rulesList.map((r) => (
                        <div
                          key={r.id}
                          className="flex items-center justify-between p-2 rounded-lg bg-[var(--elevated)] border border-[var(--border)]"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={r.enabled}
                              onChange={() => void handleToggleRule(r.id)}
                              aria-label={`Toggle rule ${r.find}`}
                              className="rounded accent-[var(--accent)] cursor-pointer"
                            />
                            <span className="font-mono text-[var(--text)] truncate max-w-[140px]">"{r.find}"</span>
                            <span className="text-[var(--text-muted)]">→</span>
                            <span className="max-w-[140px] truncate font-mono text-[var(--success)]">"{r.replace}"</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteRule(r.id)}
                            className="text-[var(--text-muted)] hover:text-[var(--danger)] p-1 cursor-pointer"
                            title={t.tempo_translate_hist_delete || 'Удалить'}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Collapsible AI Text Processing Drawer */}
              {(showAiDrawer || aiResult || aiError) && (
                <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-3.5 flex flex-col gap-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles size={14} className="text-[var(--accent)]" />
                      <span className="text-xs font-semibold text-[var(--text)]">
                        {t.tempo_translate_ai_title || 'AI-текст'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="flex items-center gap-0.5 bg-[var(--bg)] p-0.5 rounded-lg border border-[var(--border)]">
                        <button
                          type="button"
                          onClick={() => setAiMode('summarize')}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                            aiMode === 'summarize'
                              ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                              : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {t.tempo_translate_ai_tab_summarize || 'Суммаризация'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setAiMode('rewrite')}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                            aiMode === 'rewrite'
                              ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                              : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {t.tempo_translate_ai_tab_rewrite || 'Рерайт'}
                        </button>
                      </div>

                      {aiMode === 'summarize' ? (
                        <select
                          value={summarizeLength}
                          onChange={(e) => setSummarizeLength(e.target.value as SummarizeLength)}
                          aria-label={t.tempo_translate_ai_tab_summarize || 'Суммаризация'}
                          style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
                          className="border border-[var(--border)] text-xs font-medium px-2.5 py-1 rounded-lg cursor-pointer"
                        >
                          <option value="short" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_len_short || 'Кратко'}
                          </option>
                          <option value="medium" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_len_medium || 'Средне'}
                          </option>
                          <option value="detailed" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_len_detailed || 'Подробно'}
                          </option>
                        </select>
                      ) : (
                        <select
                          value={rewriteStyle}
                          onChange={(e) => setRewriteStyle(e.target.value as RewriteStyle)}
                          aria-label={t.tempo_translate_ai_tab_rewrite || 'Рерайт'}
                          style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
                          className="border border-[var(--border)] text-xs font-medium px-2.5 py-1 rounded-lg cursor-pointer"
                        >
                          <option value="formal" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_style_formal || 'Деловой'}
                          </option>
                          <option value="casual" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_style_casual || 'Разговорный'}
                          </option>
                          <option value="concise" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_style_concise || 'Лаконичный'}
                          </option>
                          <option value="detailed" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_style_detailed || 'Развёрнутый'}
                          </option>
                          <option value="simplified" style={{ backgroundColor: 'var(--surface)', color: 'var(--text)' }}>
                            {t.tempo_translate_ai_style_simplified || 'Упрощённый'}
                          </option>
                        </select>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleRunAi()}
                        disabled={!sourceText.trim() || aiLoading}
                        className="px-3 py-1 rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
                      >
                        {aiLoading
                          ? (t.tempo_translate_ai_processing || 'Обработка...')
                          : aiMode === 'summarize'
                          ? (t.tempo_translate_ai_btn_summarize || 'Суммаризировать')
                          : (t.tempo_translate_ai_btn_rewrite || 'Переписать')}
                      </button>
                    </div>
                  </div>

                  {aiError && (
                    <div className="p-2.5 rounded-lg bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[var(--danger)] text-xs">
                      {aiError}
                    </div>
                  )}

                  {aiResult && (
                    <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border)]">
                      <div
                        aria-label="AI Output"
                        className="text-xs text-[var(--text)] whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto p-3 bg-[var(--bg)] rounded-lg border border-[var(--border)] select-text"
                      >
                        {aiResult}
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => void handleAiCopy()}
                          title={aiCopied ? (t.tempo_translate_copied || 'Скопировано!') : (t.tempo_translate_ai_copy || 'Копировать')}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-[var(--border)] text-[var(--text)] hover:bg-[var(--elevated)] transition-colors cursor-pointer"
                        >
                          {aiCopied ? <Check size={12} className="text-[var(--success)]" /> : <Copy size={12} />}
                          <span>{aiCopied ? (t.tempo_translate_copied || 'Скопировано!') : (t.tempo_translate_ai_copy || 'Копировать')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleAiToCabinet}
                          title={t.tempo_translate_ai_to_cabinet || 'В кабинет'}
                          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 cursor-pointer"
                        >
                          <ArrowLeftRight size={12} />
                          <span>{t.tempo_translate_ai_to_cabinet || 'В кабинет'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Clean Theme-Safe History / Reference Sidebar */}
        <div className="flex w-64 shrink-0 flex-col overflow-hidden bg-[var(--surface)]/50 xl:w-72">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] p-2.5">
            <h2 className="sr-only">
              {t.tempo_translate_hist_title || 'История'}
            </h2>
            <div className="flex min-w-0 items-center gap-0.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)] p-1">
              <button
                type="button"
                onClick={() => setSidebarTab('history')}
                className={`flex min-w-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-meta font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                  sidebarTab === 'history'
                    ? 'bg-[var(--elevated)] text-[var(--text)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <History size={13} className="shrink-0" />
                <span className="truncate">{t.tempo_translate_hist_title || 'История'}</span>
                <span className="text-micro text-[var(--text-muted)]">({historyItems.length})</span>
              </button>
              <button
                type="button"
                data-testid="sidebar-tab-reference"
                onClick={() => setSidebarTab('reference')}
                className={`flex min-w-0 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-meta font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                  sidebarTab === 'reference'
                    ? 'bg-[var(--elevated)] text-[var(--text)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <BookOpen size={13} className="shrink-0" />
                <span className="truncate">{t.tempo_translate_ref_title || 'Справочник'}</span>
              </button>
            </div>
            {sidebarTab === 'history' && historyItems.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => void handleClearHistory()}
                title={t.tempo_translate_hist_clear || 'Очистить историю'}
                aria-label={t.tempo_translate_hist_clear || 'Очистить историю'}
              >
                <Trash2 size={14} />
              </Button>
            )}
          </div>

          {sidebarTab === 'reference' ? (
            <ReferencePanel
              initialTerm={selectedTerm}
              sourceLang={sourceLang}
              onClose={() => setSidebarTab('history')}
              className="flex-1"
            />
          ) : (
            <div className="flex-1 space-y-1.5 overflow-y-auto p-2">
              {historyItems.length === 0 ? (
                <EmptyState
                  className="w-full border-0"
                  icon={<History size={24} />}
                  title={t.tempo_translate_hist_empty || 'История пуста'}
                />
              ) : (
                historyItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleRestoreHistory(item)}
                    className="w-full cursor-pointer rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-2.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    title="Кликните для восстановления"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 text-micro font-semibold text-[var(--text-muted)]">
                      <span className="uppercase text-[var(--accent)]">
                        {item.source} → {item.target}
                      </span>
                      <span className="shrink-0 font-mono text-micro opacity-70">
                        {new Date(item.translated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="truncate text-body font-medium text-[var(--text)]">
                      {item.src_text}
                    </p>
                    <p className="mt-0.5 truncate text-meta text-[var(--text-muted)]">
                      {item.trans}
                    </p>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
