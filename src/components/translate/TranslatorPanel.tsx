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
  Volume2,
  VolumeX,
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
import { EdgeTtsService } from '../../services/edgeTts';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { getPref, setPref } from '../../services/settings';
import { isMacPlatform, registerShortcut } from '../../services/shortcuts';
import {
  COMMON_TRANSLATE_LANGUAGES,
  DEFAULT_TRANSLATE_SOURCE,
  DEFAULT_TRANSLATE_TARGET,
  extractTranslateErrorCode,
  getTranslateSourcePref,
  getTranslateTargetPref,
  setTranslateSourcePref,
  setTranslateTargetPref,
  TRANSLATE_ERRORS,
  translateText,
  type TranslatePair,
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
  const [speaking, setSpeaking] = useState(false);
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
  const [aiSpeaking, setAiSpeaking] = useState<boolean>(false);

  const [rulesAppliedCount, setRulesAppliedCount] = useState<number>(0);
  const [showRulesDrawer, setShowRulesDrawer] = useState<boolean>(false);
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

  const executeBackTranslation = useCallback(async (text: string, effSource: string, effTarget: string, reqId: number) => {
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
            void executeBackTranslation(transResult, backSource, pair.target, reqId);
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
    (text: string, sLang: string, tLang: string) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        void runTranslation(text, { source: sLang, target: tLang });
      }, 500);
    },
    [runTranslation],
  );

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
    void runTranslation(nextText, { source: nextSource, target: nextTarget });
  };

  // Button: Remove line breaks (unwrap)
  const handleUnwrapLines = () => {
    if (!sourceText) return;
    const unwrapped = sourceText.replace(/\r?\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    setSourceText(unwrapped);
    void runTranslation(unwrapped, { source: sourceLang, target: targetLang });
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
        void runTranslation(text, { source: sourceLang, target: targetLang });
      }
    } catch {
      // Ignore clipboard permission error
    }
  };

  const handleSpeak = async () => {
    if (speaking) {
      EdgeTtsService.stop();
      setSpeaking(false);
      return;
    }
    if (!translatedText) return;
    const voiceId = targetLang.toLowerCase() === 'en' ? 'en-US-JennyNeural' : 'ru-RU-SvetlanaNeural';
    setSpeaking(true);
    try {
      await EdgeTtsService.speak(translatedText, voiceId);
    } catch (err) {
      console.warn('TTS playback error:', err);
    } finally {
      setSpeaking(false);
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

  const handleAiSpeak = async () => {
    if (!aiResult) return;
    if (aiSpeaking) {
      EdgeTtsService.stop();
      setAiSpeaking(false);
      return;
    }
    const voiceId = targetLang.toLowerCase() === 'en' ? 'en-US-JennyNeural' : 'ru-RU-SvetlanaNeural';
    setAiSpeaking(true);
    try {
      await EdgeTtsService.speak(aiResult, voiceId);
    } catch (err) {
      console.warn('AI TTS playback error:', err);
    } finally {
      setAiSpeaking(false);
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
    <div className="flex flex-col h-full w-full bg-[var(--bg)] text-[var(--text)] overflow-hidden">
      {/* Header & Controls Toolbar */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 shrink-0 gap-4">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-[var(--accent)]/15 flex items-center justify-center text-[var(--accent)]">
            <Languages size={18} />
          </div>
          <div>
            <h1 className="text-base font-semibold leading-none">
              {t.tempo_translate_panel_title || 'Переводчик'}
            </h1>
            <p className="text-xs text-[var(--text-muted)] mt-1">
              {t.tempo_translate_panel_cycle_hint || 'Ctrl+L: переключить пин'}
            </p>
          </div>
        </div>
        {/* Mode Switcher: Text vs Docs */}
        <div className="flex items-center gap-1 bg-white/5 p-1 rounded-xl border border-white/10">
          <button
            type="button"
            onClick={() => setActiveMode('text')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              activeMode === 'text'
                ? 'bg-[var(--accent)] text-white shadow-sm'
                : 'text-[var(--text-muted)] hover:text-white'
            }`}
          >
            {t.tempo_translate_panel_title || 'Текст'}
          </button>
          <button
            type="button"
            data-testid="mode-tab-docs"
            onClick={() => setActiveMode('docs')}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              activeMode === 'docs'
                ? 'bg-[var(--accent)] text-white shadow-sm'
                : 'text-[var(--text-muted)] hover:text-white'
            }`}
          >
            <FileText size={13} />
            <span>{t.tempo_translate_doc_title || 'Документы'}</span>
          </button>
          <button
            type="button"
            data-testid="mode-tab-compare"
            onClick={() => setActiveMode('compare')}
            className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
              activeMode === 'compare'
                ? 'bg-[var(--accent)] text-white shadow-sm'
                : 'text-[var(--text-muted)] hover:text-white'
            }`}
          >
            <Layers size={13} />
            <span>{tRecord.tempo_translate_cmp_title || 'Сравнение'}</span>
          </button>
        </div>

        {/* Language Selection Bar & Pinned Languages */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 bg-[var(--surface)] border border-white/10 rounded-xl p-1">
            <select
              aria-label={t.tempo_translate_source || 'Исходный язык'}
              value={sourceLang}
              onChange={(e) => void handleSourceChange(e.target.value)}
              className="bg-transparent text-xs font-medium text-[var(--text)] px-2 py-1 rounded-lg focus:outline-none focus:ring-1 focus:ring-[var(--accent)] cursor-pointer"
            >
              <option value="auto" className="bg-[#121216] text-white">
                {detectedLang ? `Авто (${detectedLang})` : t.tempo_translate_panel_source_auto || 'Авто'}
              </option>
              {COMMON_TRANSLATE_LANGUAGES.map((lang) => (
                <option key={`src-${lang.code}`} value={lang.code} className="bg-[#121216] text-white">
                  {lang.name}
                </option>
              ))}
            </select>

            <button
              onClick={() => void handleSwap()}
              title={t.tempo_translate_panel_swap || 'Поменять языки'}
              aria-label={t.tempo_translate_panel_swap || 'Поменять языки'}
              className="p-1 rounded-lg hover:bg-white/10 text-[var(--text-muted)] hover:text-white transition-colors"
            >
              <ArrowLeftRight size={14} />
            </button>

            <select
              aria-label={t.tempo_translate_target || 'Целевой язык'}
              value={targetLang}
              onChange={(e) => void handleTargetChange(e.target.value)}
              className="bg-transparent text-xs font-medium text-[var(--text)] px-2 py-1 rounded-lg focus:outline-none focus:ring-1 focus:ring-[var(--accent)] cursor-pointer"
            >
              {COMMON_TRANSLATE_LANGUAGES.map((lang) => (
                <option key={`tgt-${lang.code}`} value={lang.code} className="bg-[#121216] text-white">
                  {lang.name}
                </option>
              ))}
            </select>
          </div>

          {/* Quick Pinned Languages */}
          <div className="flex items-center gap-1 bg-[var(--surface)] border border-white/10 rounded-xl p-1">
            <button
              type="button"
              onClick={() => void handleTogglePin(targetLang)}
              title={pinnedLangs.includes(targetLang) ? 'Открепить целевой язык' : 'Закрепить целевой язык'}
              aria-label="Toggle pin language"
              className={`p-1 rounded-lg transition-colors ${
                pinnedLangs.includes(targetLang)
                  ? 'text-[var(--accent)] hover:bg-white/10'
                  : 'text-[var(--text-muted)] hover:text-white hover:bg-white/10'
              }`}
            >
              <Pin size={12} className={pinnedLangs.includes(targetLang) ? 'fill-[var(--accent)]' : ''} />
            </button>
            {pinnedLangs.map((pCode) => {
              const isActive = targetLang.toLowerCase() === pCode.toLowerCase();
              return (
                <button
                  key={`pin-${pCode}`}
                  onClick={() => void handleTargetChange(pCode)}
                  className={`px-2 py-0.5 rounded-lg text-xs font-medium uppercase transition-colors ${
                    isActive
                      ? 'bg-[var(--accent)] text-black font-semibold'
                      : 'text-[var(--text-muted)] hover:text-white hover:bg-white/10'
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

      {/* Main Translation Split View & History Pane */}
      <div className="flex flex-1 min-h-0 divide-x divide-white/10 overflow-hidden">
        {/* Left Side: Translation Workspace */}
        <div className="flex-1 flex flex-col p-6 gap-4 overflow-y-auto">
          {activeMode === 'docs' ? (
            <DocsPanel sourceLang={sourceLang} targetLang={targetLang} className="flex-1" />
          ) : activeMode === 'compare' ? (
            <CompareView
              text={sourceText}
              sourceLang={sourceLang}
              targetLang={targetLang}
              className="flex-1"
            />
          ) : (
            <>
          {/* Action Toolbar above editors */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <button
                onClick={handleUnwrapLines}
                disabled={!sourceText}
                title={t.tempo_translate_panel_unwrap || 'Убрать переносы'}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--surface)] border border-white/10 text-[var(--text)] hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <WrapText size={13} />
                <span>{t.tempo_translate_panel_unwrap || 'Убрать переносы'}</span>
              </button>
              <button
                onClick={() => void handlePaste()}
                title={t.tempo_translate_panel_paste || 'Вставить из буфера'}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--surface)] border border-white/10 text-[var(--text)] hover:bg-white/10 transition-colors"
              >
                <ClipboardPaste size={13} />
                <span>{t.tempo_translate_panel_paste || 'Вставить'}</span>
              </button>
              <button
                onClick={handleClear}
                disabled={!sourceText && !translatedText}
                title={t.tempo_translate_panel_clear || 'Очистить'}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--surface)] border border-white/10 text-[var(--text-muted)] hover:text-red-400 hover:bg-white/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <RotateCcw size={13} />
                <span>{t.tempo_translate_panel_clear || 'Очистить'}</span>
              </button>
              <button
                onClick={() => setShowRulesDrawer((curr) => !curr)}
                title={t.tempo_translate_ai_rules_title || 'Правила автозамены'}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  showRulesDrawer
                    ? 'bg-[var(--accent)] text-black border-[var(--accent)]'
                    : 'bg-[var(--surface)] border-white/10 text-[var(--text)] hover:bg-white/10'
                }`}
              >
                <SlidersHorizontal size={13} />
                <span>{t.tempo_translate_ai_rules_title || 'Правила'}</span>
                {rulesAppliedCount > 0 && (
                  <span className="px-1.5 py-0.2 bg-amber-500/20 text-amber-300 rounded text-[10px] font-bold">
                    {rulesAppliedCount}
                  </span>
                )}
              </button>
            </div>
              <button
                onClick={() => setSidebarTab((curr) => (curr === 'reference' ? 'history' : 'reference'))}
                title={t.tempo_translate_ref_title || 'Справочник'}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  sidebarTab === 'reference'
                    ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                    : 'bg-[var(--surface)] border-white/10 text-[var(--text)] hover:bg-white/10'
                }`}
              >
                <BookOpen size={13} />
                <span>{t.tempo_translate_ref_title || 'Справочник'}</span>
              </button>

            <div className="flex items-center gap-2">
              <button
                onClick={() => void handleSpeak()}
                disabled={!translatedText}
                title={speaking ? t.tempo_translate_panel_stop_speak || 'Остановить' : t.tempo_translate_panel_speak || 'Озвучить'}
                className={`p-2 rounded-lg border transition-colors ${
                  speaking
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                    : 'bg-[var(--surface)] border-white/10 text-[var(--text-muted)] hover:text-white hover:bg-white/10 disabled:opacity-40'
                }`}
              >
                {speaking ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
              <button
                onClick={() => void handleCopy()}
                disabled={!translatedText && !sourceText}
                title={copied ? t.tempo_translate_copied || 'Скопировано!' : t.tempo_translate_panel_copy || 'Копировать'}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  copied
                    ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                    : 'bg-[var(--surface)] border-white/10 text-[var(--text)] hover:bg-white/10 disabled:opacity-40'
                }`}
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
                <span>{copied ? (t.tempo_translate_copied || 'Скопировано!') : (t.tempo_translate_panel_copy || 'Копировать')}</span>
              </button>
            </div>
          </div>

          {/* Two-Pane Text Area Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1 min-h-[280px]">
            {/* Source Box */}
            <div className="flex flex-col bg-[var(--surface)] border border-white/10 rounded-2xl p-4 focus-within:border-[var(--accent)]/50 transition-colors relative">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)] font-medium mb-2">
                <span>{t.tempo_translate_panel_source_label || 'Исходный текст'}</span>
                <span>{sourceText.length} символов</span>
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
                className="flex-1 bg-transparent resize-none focus:outline-none text-sm text-[var(--text)] leading-relaxed placeholder:text-[var(--text-muted)]/50"
              />
            </div>

            {/* Translation Output Box */}
            <div className="flex flex-col bg-[var(--surface)] border border-white/10 rounded-2xl p-4 relative">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)] font-medium mb-2">
                <span className="flex items-center gap-1.5">
                  <span>{t.tempo_translate_panel_target_label || 'Перевод'}</span>
                  {loading && (
                    <span className="text-[10px] text-[var(--accent)] animate-pulse">
                      {t.tempo_translate_panel_translating || 'Перевод...'}
                    </span>
                  )}
                </span>
                <span>{translatedText.length} символов</span>
              </div>

              {errorMessage ? (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
                  {errorMessage}
                </div>
              ) : (
                <div
                  aria-label={t.tempo_translate_panel_target_label || 'Перевод'}
                  className="flex-1 text-sm text-[var(--text)] leading-relaxed select-text whitespace-pre-wrap overflow-y-auto"
                >
                  {translatedText || (
                    <span className="text-[var(--text-muted)]/50 italic">
                      {loading ? (t.tempo_translate_panel_translating || 'Перевод...') : (t.tempo_translate_panel_target_placeholder || 'Перевод появится здесь...')}
                    </span>
                  )}
                </div>
              )}

              {/* Back Translation Display */}
              {(backTranslatedText || backLoading) && (
                <div className="mt-4 pt-3 border-t border-white/10">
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
                      <span className="flex items-center gap-1 text-[var(--text-muted)]/60 not-italic">
                        <Loader2 size={11} className="animate-spin text-[var(--accent)]" />
                        <span>{t.commonLoading || 'Загрузка…'}</span>
                      </span>
                    )}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Rules Drawer / Manager */}
          {showRulesDrawer && (
            <div className="p-3.5 rounded-2xl bg-[var(--surface)] border border-white/10 flex flex-col gap-2.5 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal size={14} className="text-[var(--accent)]" />
                  <span className="font-semibold text-[var(--text)]">
                    {t.tempo_translate_ai_rules_title || 'Правила автозамены'}
                  </span>
                </div>
                {rulesAppliedCount > 0 && (
                  <span className="text-[11px] text-amber-400 font-medium">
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
                  className="flex-1 bg-white/5 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
                <input
                  type="text"
                  placeholder={t.tempo_translate_ai_rules_replace || 'Заменить на'}
                  value={newRuleReplace}
                  onChange={(e) => setNewRuleReplace(e.target.value)}
                  className="flex-1 bg-white/5 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={() => void handleAddRule()}
                  disabled={!newRuleFind.trim()}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-black font-semibold disabled:opacity-40"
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
                      className="flex items-center justify-between p-2 rounded-lg bg-white/5 border border-white/5"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          onChange={() => void handleToggleRule(r.id)}
                          aria-label={`Toggle rule ${r.find}`}
                          className="rounded text-[var(--accent)] cursor-pointer"
                        />
                        <span className="font-mono text-white/90 truncate max-w-[140px]">"{r.find}"</span>
                        <span className="text-[var(--text-muted)]">→</span>
                        <span className="font-mono text-emerald-400 truncate max-w-[140px]">"{r.replace}"</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRule(r.id)}
                        className="text-[var(--text-muted)] hover:text-red-400 p-1"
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

          {/* AI Text Processing Section */}
          <div className="bg-[var(--surface)] border border-white/10 rounded-2xl p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <Sparkles size={16} className="text-[var(--accent)]" />
                <span className="text-xs font-semibold text-[var(--text)]">
                  {t.tempo_translate_ai_title || 'AI-текст'}
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {/* Mode toggle */}
                <div className="flex items-center gap-1 bg-white/5 p-0.5 rounded-lg border border-white/10">
                  <button
                    type="button"
                    onClick={() => setAiMode('summarize')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                      aiMode === 'summarize'
                        ? 'bg-[var(--accent)] text-black font-semibold'
                        : 'text-[var(--text-muted)] hover:text-white'
                    }`}
                  >
                    {t.tempo_translate_ai_tab_summarize || 'Суммаризация'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAiMode('rewrite')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                      aiMode === 'rewrite'
                        ? 'bg-[var(--accent)] text-black font-semibold'
                        : 'text-[var(--text-muted)] hover:text-white'
                    }`}
                  >
                    {t.tempo_translate_ai_tab_rewrite || 'Рерайт'}
                  </button>
                </div>

                {/* Length selector (3 variants) */}
                {aiMode === 'summarize' ? (
                  <select
                    value={summarizeLength}
                    onChange={(e) => setSummarizeLength(e.target.value as SummarizeLength)}
                    aria-label={t.tempo_translate_ai_tab_summarize || 'Суммаризация'}
                    className="bg-white/5 border border-white/10 text-xs font-medium text-[var(--text)] px-2.5 py-1 rounded-lg focus:outline-none focus:ring-1 focus:ring-[var(--accent)] cursor-pointer"
                  >
                    <option value="short" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_len_short || 'Кратко'}
                    </option>
                    <option value="medium" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_len_medium || 'Средне'}
                    </option>
                    <option value="detailed" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_len_detailed || 'Подробно'}
                    </option>
                  </select>
                ) : (
                  /* Style selector (5 variants) */
                  <select
                    value={rewriteStyle}
                    onChange={(e) => setRewriteStyle(e.target.value as RewriteStyle)}
                    aria-label={t.tempo_translate_ai_tab_rewrite || 'Рерайт'}
                    className="bg-white/5 border border-white/10 text-xs font-medium text-[var(--text)] px-2.5 py-1 rounded-lg focus:outline-none focus:ring-1 focus:ring-[var(--accent)] cursor-pointer"
                  >
                    <option value="formal" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_style_formal || 'Деловой'}
                    </option>
                    <option value="casual" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_style_casual || 'Разговорный'}
                    </option>
                    <option value="concise" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_style_concise || 'Лаконичный'}
                    </option>
                    <option value="detailed" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_style_detailed || 'Развёрнутый'}
                    </option>
                    <option value="simplified" className="bg-[#121216] text-white">
                      {t.tempo_translate_ai_style_simplified || 'Упрощённый'}
                    </option>
                  </select>
                )}

                {/* Run button */}
                <button
                  type="button"
                  onClick={() => void handleRunAi()}
                  disabled={!sourceText.trim() || aiLoading}
                  className="px-3 py-1 rounded-lg text-xs font-medium bg-[var(--accent)] text-black hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed font-semibold"
                >
                  {aiLoading
                    ? (t.tempo_translate_ai_processing || 'Обработка...')
                    : aiMode === 'summarize'
                    ? (t.tempo_translate_ai_btn_summarize || 'Суммаризировать')
                    : (t.tempo_translate_ai_btn_rewrite || 'Переписать')}
                </button>
              </div>
            </div>

            {/* AI Error display */}
            {aiError && (
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
                {aiError}
              </div>
            )}

            {/* AI Result display & action buttons */}
            {aiResult && (
              <div className="flex flex-col gap-2 pt-2 border-t border-white/10">
                <div
                  aria-label="AI Output"
                  className="text-xs text-[var(--text)] whitespace-pre-wrap leading-relaxed max-h-48 overflow-y-auto p-3 bg-black/20 rounded-xl border border-white/5 select-text"
                >
                  {aiResult}
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void handleAiCopy()}
                    title={aiCopied ? (t.tempo_translate_copied || 'Скопировано!') : (t.tempo_translate_ai_copy || 'Копировать')}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border border-white/10 text-[var(--text)] hover:bg-white/10 transition-colors"
                  >
                    {aiCopied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                    <span>{aiCopied ? (t.tempo_translate_copied || 'Скопировано!') : (t.tempo_translate_ai_copy || 'Копировать')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAiSpeak()}
                    title={aiSpeaking ? (t.tempo_translate_panel_stop_speak || 'Остановить') : (t.tempo_translate_ai_speak || 'Озвучить')}
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                      aiSpeaking
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                        : 'border-white/10 text-[var(--text)] hover:bg-white/10'
                    }`}
                  >
                    {aiSpeaking ? <VolumeX size={12} /> : <Volume2 size={12} />}
                    <span>{aiSpeaking ? (t.tempo_translate_panel_stop_speak || 'Остановить') : (t.tempo_translate_ai_speak || 'Озвучить')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAiToCabinet}
                    title={t.tempo_translate_ai_to_cabinet || 'В кабинет'}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-[var(--accent)] text-black hover:opacity-90 transition-opacity"
                  >
                    <ArrowLeftRight size={12} />
                    <span>{t.tempo_translate_ai_to_cabinet || 'В кабинет'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
            </>
          )}
        </div>

        {/* Right Side: Translation History */}
        <div className="w-80 flex flex-col bg-[#070709] shrink-0 overflow-hidden">
          <div className="flex items-center justify-between p-2.5 border-b border-white/10">
            <h2 className="sr-only">
              {t.tempo_translate_hist_title || 'История'}
            </h2>
            <div className="flex items-center gap-1 bg-white/5 p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setSidebarTab('history')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  sidebarTab === 'history'
                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-muted)] hover:text-white'
                }`}
              >
                <History size={13} />
                <span>{t.tempo_translate_hist_title || 'История'}</span>
                <span className="text-[10px] text-[var(--text-muted)]">({historyItems.length})</span>
              </button>
              <button
                type="button"
                data-testid="sidebar-tab-reference"
                onClick={() => setSidebarTab('reference')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  sidebarTab === 'reference'
                    ? 'bg-[var(--surface)] text-[var(--text)] shadow-sm'
                    : 'text-[var(--text-muted)] hover:text-white'
                }`}
              >
                <BookOpen size={13} />
                <span>{t.tempo_translate_ref_title || 'Справочник'}</span>
              </button>
            </div>
            {sidebarTab === 'history' && historyItems.length > 0 && (
              <button
                onClick={() => void handleClearHistory()}
                title={t.tempo_translate_hist_clear || 'Очистить историю'}
                aria-label={t.tempo_translate_hist_clear || 'Очистить историю'}
                className="p-1 rounded-lg text-[var(--text-muted)] hover:text-red-400 hover:bg-white/10 transition-colors"
              >
                <Trash2 size={13} />
              </button>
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
            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {historyItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-48 text-[var(--text-muted)] text-center p-4">
                  <History size={24} className="opacity-30 mb-2" />
                  <p className="text-xs">{t.tempo_translate_hist_empty || 'История пуста'}</p>
                </div>
              ) : (
                historyItems.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => handleRestoreHistory(item)}
                    className="w-full text-left p-2.5 rounded-xl bg-[var(--surface)] hover:bg-white/10 border border-white/5 hover:border-white/15 transition-all group"
                    title="Кликните для восстановления"
                  >
                    <div className="flex items-center justify-between text-[10px] font-semibold text-[var(--text-muted)] mb-1">
                      <span className="uppercase text-[var(--accent)]">
                        {item.source} → {item.target}
                      </span>
                      <span className="opacity-60 text-[9px]">
                        {new Date(item.translated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text)] truncate font-medium">
                      {item.src_text}
                    </p>
                    <p className="text-xs text-[var(--text-muted)] truncate mt-0.5">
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
