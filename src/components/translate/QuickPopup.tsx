import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listen } from '@tauri-apps/api/event';
import {
  ArrowLeftRight,
  Check,
  Copy,
  Languages,
  RefreshCw,
  Replace,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { EdgeTtsService } from '../../services/edgeTts';
import { I18nService } from '../../services/i18n';
import {
  COMMON_TRANSLATE_LANGUAGES,
  DEFAULT_TRANSLATE_SOURCE,
  DEFAULT_TRANSLATE_TARGET,
  extractTranslateErrorCode,
  getTranslateSourcePref,
  getTranslateTargetPref,
  injectTranslation,
  setTranslateSourcePref,
  setTranslateTargetPref,
  TRANSLATE_ERRORS,
  translateText,
  captureSelection,
  type TranslatePair,
} from '../../services/translate';

export const QuickPopup: React.FC = () => {
  const [sourceText, setSourceText] = useState(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('text') || '';
    }
    return '';
  });
  const [translatedText, setTranslatedText] = useState('');
  const [detectedLang, setDetectedLang] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);
  const [sourceLang, setSourceLang] = useState(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search).get('source');
      if (p) return p;
    }
    return getTranslateSourcePref() || DEFAULT_TRANSLATE_SOURCE;
  });
  const [targetLang, setTargetLang] = useState(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search).get('target');
      if (p) return p;
    }
    return getTranslateTargetPref() || DEFAULT_TRANSLATE_TARGET;
  });
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [elevatedNotice, setElevatedNotice] = useState(false);

  const t = I18nService.t();
// SAFETY: Translations provides all localized string values indexed by key tokens.
  const tRecord = t as unknown as Record<string, string>;
  const activeReqRef = useRef(0);
  const initialDoneRef = useRef(false);
  const sourceLangRef = useRef(sourceLang);
  const targetLangRef = useRef(targetLang);

  useEffect(() => {
    sourceLangRef.current = sourceLang;
    targetLangRef.current = targetLang;
  }, [sourceLang, targetLang]);

  const handleClose = useCallback(async () => {
    EdgeTtsService.stop();
    try {
      await getCurrentWindow().hide();
    } catch {
      // Ignored outside Tauri / in browser preview
    }
  }, []);

  // Esc key listener to close popup
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose]);

  const executeTranslation = useCallback(
    async (text: string, pair: TranslatePair) => {
      const trimmed = text.trim();
      if (!trimmed) {
        setErrorKey('tempo_translate_err_empty');
        setTranslatedText('');
        return;
      }

      const reqId = ++activeReqRef.current;
      setLoading(true);
      setErrorKey(null);
      setCustomError(null);
      setElevatedNotice(false);

      try {
        const res = await translateText(trimmed, pair);
        if (reqId === activeReqRef.current) {
          setTranslatedText(res.translated_text);
          setDetectedLang(res.detected_language ?? null);
        }
      } catch (err) {
        if (reqId === activeReqRef.current) {
          const code = extractTranslateErrorCode(err);
          const i18nKey = TRANSLATE_ERRORS[code];
          if (i18nKey) {
            setErrorKey(i18nKey);
          } else {
            const rawMsg = err instanceof Error ? err.message : String(err);
            setCustomError(rawMsg);
          }
          setTranslatedText('');
        }
      } finally {
        if (reqId === activeReqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  const captureAndTranslate = useCallback(
    async (sLang: string, tLang: string) => {
      setLoading(true);
      try {
        const captured = await captureSelection();
        if (!captured || !captured.trim()) {
          setErrorKey('tempo_translate_err_no_selection');
          return;
        }
        setSourceText(captured);
        await executeTranslation(captured, { source: sLang, target: tLang });
      } catch (err) {
        const code = extractTranslateErrorCode(err);
        setErrorKey(TRANSLATE_ERRORS[code] || 'tempo_translate_err_no_selection');
      } finally {
        setLoading(false);
      }
    },
    [executeTranslation],
  );
  // Listen for set-text and set-error Tauri events from backend
  useEffect(() => {
    let unlistenText: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;
    let cancelled = false;

    void listen<unknown>('translate://set-text', (event) => {
      let text = '';
      const p = event.payload;
      if (typeof p === 'string') {
        text = p;
      } else if (p && typeof p === 'object' && 'text' in p && typeof p.text === 'string') {
        text = p.text;
      }
      if (!text) return;
      setSourceText(text);
      setErrorKey(null);
      setCustomError(null);
      setElevatedNotice(false);
      void executeTranslation(text, {
        source: sourceLangRef.current,
        target: targetLangRef.current,
      });
    }).then((un) => {
      if (cancelled) {
        un();
      } else {
        unlistenText = un;
      }
    });

    void listen<unknown>('translate://set-error', (event) => {
      let rawCode = '';
      const p = event.payload;
      if (typeof p === 'string') {
        rawCode = p;
      } else if (p && typeof p === 'object' && 'error' in p && typeof p.error === 'string') {
        rawCode = p.error;
      }
      const code = extractTranslateErrorCode(rawCode);
      const key = TRANSLATE_ERRORS[code] || 'tempo_translate_err_no_selection';
      setErrorKey(key);
      if (code === 'elevated') {
        setElevatedNotice(true);
      }
      setLoading(false);
      setTranslatedText('');
    }).then((un) => {
      if (cancelled) {
        un();
      } else {
        unlistenError = un;
      }
    });

    return () => {
      cancelled = true;
      if (unlistenText) unlistenText();
      if (unlistenError) unlistenError();
    };
  }, [executeTranslation]);

  // Initial load: parse URL query or capture OS selection
  useEffect(() => {
    if (initialDoneRef.current) return;
    initialDoneRef.current = true;

    const params = new URLSearchParams(window.location.search);
    const textParam = params.get('text');
    const errParam = params.get('error');
    const sLang = params.get('source') || getTranslateSourcePref() || DEFAULT_TRANSLATE_SOURCE;
    const tLang = params.get('target') || getTranslateTargetPref() || DEFAULT_TRANSLATE_TARGET;

    queueMicrotask(() => {
      if (textParam) {
        void executeTranslation(textParam, { source: sLang, target: tLang });
      } else if (errParam) {
        const code = extractTranslateErrorCode(errParam);
        const key = TRANSLATE_ERRORS[code] || 'tempo_translate_err_no_selection';
        setErrorKey(key);
        if (code === 'elevated') {
          setElevatedNotice(true);
        }
        setLoading(false);
      } else {
        void captureAndTranslate(sLang, tLang);
      }
    });
  }, [captureAndTranslate, executeTranslation]);

  const handleSourceChange = async (newSource: string) => {
    setSourceLang(newSource);
    await setTranslateSourcePref(newSource);
    if (sourceText) {
      void executeTranslation(sourceText, { source: newSource, target: targetLang });
    }
  };

  const handleTargetChange = async (newTarget: string) => {
    if (newTarget === 'auto') return; // Target cannot be auto
    setTargetLang(newTarget);
    await setTranslateTargetPref(newTarget);
    if (sourceText) {
      void executeTranslation(sourceText, { source: sourceLang, target: newTarget });
    }
  };

  const handleSwap = async () => {
    // If source is auto, use detected language if known, otherwise swap is not allowed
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

    // If we have translated text, swap source text and translated text
    if (translatedText) {
      const nextText = translatedText;
      setSourceText(nextText);
      void executeTranslation(nextText, { source: nextSource, target: nextTarget });
    } else if (sourceText) {
      void executeTranslation(sourceText, { source: nextSource, target: nextTarget });
    }
  };

  const handleCopy = async () => {
    const textToCopy = translatedText || sourceText;
    if (!textToCopy) return;

    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard error
    }
  };

  const handleReplace = async () => {
    if (!translatedText) return;
    try {
      const outcome = await injectTranslation(translatedText);
      if (outcome === 'copied') {
        setElevatedNotice(true);
      } else {
        await handleClose();
      }
    } catch (err) {
      const code = extractTranslateErrorCode(err);
      if (code === 'elevated') {
        setElevatedNotice(true);
      } else {
        const key = TRANSLATE_ERRORS[code];
        setErrorKey(key || 'tempo_translate_err_offline');
      }
    }
  };

  const handleSpeak = async () => {
    if (speaking) {
      EdgeTtsService.stop();
      setSpeaking(false);
      return;
    }

    if (!translatedText) return;

    // Determine voice based on target language
    const voiceId =
      targetLang.toLowerCase() === 'en'
        ? 'en-US-JennyNeural'
        : targetLang.toLowerCase() === 'ru'
          ? 'ru-RU-SvetlanaNeural'
          : 'ru-RU-SvetlanaNeural';

    setSpeaking(true);
    try {
      await EdgeTtsService.speak(translatedText, voiceId);
    } finally {
      setSpeaking(false);
    }
  };

  const handleRetry = () => {
    if (sourceText) {
      void executeTranslation(sourceText, { source: sourceLang, target: targetLang });
    } else {
      void captureAndTranslate(sourceLang, targetLang);
    }
  };

  // Truncate source preview to ~200 chars
  const sourcePreview =
    sourceText.length > 200 ? `${sourceText.slice(0, 200)}...` : sourceText;

  const errorMessage = errorKey ? tRecord[errorKey] ?? errorKey : customError;

  return (
    <div
      className="flex flex-col w-full h-full select-none text-[var(--text)] bg-[var(--surface)] border border-[var(--border)] rounded-xl shadow-2xl overflow-hidden p-3 gap-2.5"
      style={{
        minWidth: 320,
        maxWidth: 440,
        boxSizing: 'border-box',
      }}
    >
      {/* Title bar / Drag region */}
      <div
        data-tauri-drag-region
        className="flex items-center justify-between pb-1.5 border-b border-[var(--border)] cursor-grab active:cursor-grabbing"
      >
        <div className="flex items-center gap-1.5">
          <Languages className="w-4 h-4 text-[var(--text-muted)]" />
          <span className="text-xs font-semibold tracking-wide text-[var(--text)]">
            {t.tempo_translate_title}
          </span>
          {detectedLang && sourceLang === 'auto' && (
            <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-[var(--elevated)] text-[var(--text-muted)] border border-[var(--border)]">
              {detectedLang}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => void handleClose()}
          title={t.tempo_translate_close}
          className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Language pair selector bar */}
      <div className="flex items-center justify-between gap-1.5 bg-[var(--elevated)] rounded-lg px-2 py-1 border border-[var(--border)]">
        <select
          value={sourceLang}
          onChange={(e) => void handleSourceChange(e.target.value)}
          className="text-xs bg-transparent text-[var(--text)] outline-none border-none cursor-pointer py-0.5"
        >
          <option value="auto" className="bg-[var(--elevated)] text-[var(--text)]">
            Auto
          </option>
          {COMMON_TRANSLATE_LANGUAGES.map((lang) => (
            <option
              key={lang.code}
              value={lang.code}
              className="bg-[var(--elevated)] text-[var(--text)]"
            >
              {lang.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => void handleSwap()}
          title={t.tempo_translate_swap}
          disabled={sourceLang === 'auto' && !detectedLang}
          className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          <ArrowLeftRight className="w-3 h-3" />
        </button>

        <select
          value={targetLang}
          onChange={(e) => void handleTargetChange(e.target.value)}
          className="text-xs bg-transparent text-[var(--text)] outline-none border-none cursor-pointer py-0.5"
        >
          {COMMON_TRANSLATE_LANGUAGES.map((lang) => (
            <option
              key={lang.code}
              value={lang.code}
              className="bg-[var(--elevated)] text-[var(--text)]"
            >
              {lang.name}
            </option>
          ))}
        </select>
      </div>

      {/* Source preview (first ~200 characters) */}
      {sourcePreview && (
        <div className="text-[11px] text-[var(--text-muted)] bg-[var(--elevated)]/50 border border-[var(--border)]/60 rounded-lg p-2 max-h-16 overflow-y-auto leading-relaxed break-words font-sans">
          {sourcePreview}
        </div>
      )}

      {/* Content area: translation or error or loading */}
      <div className="flex-1 flex flex-col justify-center min-h-[70px]">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-4 text-xs text-[var(--text-muted)]">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>{t.tempo_translate_translating}</span>
          </div>
        ) : errorMessage ? (
          <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-red-950/20 border border-red-500/30 text-red-200">
            <span className="text-xs leading-normal">{errorMessage}</span>
            <button
              type="button"
              onClick={handleRetry}
              className="self-start text-[11px] underline text-red-300 hover:text-white flex items-center gap-1"
            >
              <RefreshCw className="w-2.5 h-2.5" />
              {t.tempo_translate_retry}
            </button>
          </div>
        ) : (
          <div className="text-xs font-sans text-[var(--text)] leading-relaxed max-h-36 overflow-y-auto break-words p-1">
            {translatedText}
          </div>
        )}

        {elevatedNotice && (
          <div className="mt-1 text-[11px] p-1.5 rounded bg-amber-950/30 border border-amber-500/40 text-amber-200">
            {t.tempo_translate_err_elevated}
          </div>
        )}
      </div>

      {/* Action buttons footer */}
      <div className="flex items-center justify-between pt-1 border-t border-[var(--border)] gap-1">
        <div className="flex items-center gap-1">
          {/* Replace in window */}
          <button
            type="button"
            onClick={() => void handleReplace()}
            disabled={!translatedText || loading}
            title={t.tempo_translate_replace}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
          >
            <Replace className="w-3 h-3" />
            <span>{t.tempo_translate_replace}</span>
          </button>

          {/* Speak */}
          <button
            type="button"
            onClick={() => void handleSpeak()}
            disabled={!translatedText || loading}
            title={speaking ? t.tempo_translate_speaking : t.tempo_translate_speak}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-[var(--elevated)] hover:bg-[var(--accent-soft)] text-[var(--text)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors border border-[var(--border)]"
          >
            {speaking ? (
              <VolumeX className="w-3 h-3 text-red-400" />
            ) : (
              <Volume2 className="w-3 h-3 text-[var(--text-muted)]" />
            )}
          </button>
        </div>

        <div className="flex items-center gap-1">
          {/* Copy */}
          <button
            type="button"
            onClick={() => void handleCopy()}
            disabled={(!translatedText && !sourceText) || loading}
            title={t.tempo_translate_copy}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-[var(--elevated)] hover:bg-[var(--accent-soft)] text-[var(--text)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors border border-[var(--border)]"
          >
            {copied ? (
              <>
                <Check className="w-3 h-3 text-emerald-400" />
                <span className="text-[10px] text-emerald-400">{t.tempo_translate_copied}</span>
              </>
            ) : (
              <Copy className="w-3 h-3 text-[var(--text-muted)]" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
