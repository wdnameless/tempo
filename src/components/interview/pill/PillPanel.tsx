// src/components/interview/pill/PillPanel.tsx
// Docked resizable feed panel for the Pluely-style floating interview widget.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Send,
  Trash2,
  AlertCircle,
  Sparkles,
  X,
  GripHorizontal,
  Zap,
  Check,
  Copy,
  Languages,
  Globe,
} from 'lucide-react';
import { I18nService } from '../../../services/i18n';
import { isTauri } from '../../../services/platform';
import { invoke } from '@tauri-apps/api/core';
import { setAnswerMode } from '../../../services/interview/answerMode';
import { useAutoTranslate } from '../../../services/interview/translatePref';
import type { Scenario } from '../../../services/interview/session';
import type { PillStatus } from './PillBar';
import { InterviewFeed } from '../InterviewFeed';
import { InterviewInputDock } from '../InterviewInputDock';
import { useInterviewLive, useAnswerMode } from '../useInterviewLive';

export interface PillPanelProps {
  opacity?: number;
  width?: number;
  height?: number;
  onHeightChange?: (height: number) => void;
  onSizeChange?: (width: number, height: number) => void;
  onClose?: () => void;
  onStatusChange?: (status: PillStatus) => void;
}

export const PillPanel: React.FC<PillPanelProps> = ({
  opacity = 0.95,
  width = 680,
  height = 460,
  onHeightChange,
  onSizeChange,
  onStatusChange,
}) => {
  const t = I18nService.t();
  const lang = I18nService.getLang();
  const ru = lang === 'ru';

  const [scenario] = useState<Scenario>('interview');
  const [copiedDictation, setCopiedDictation] = useState(false);
  const [insertedFeedback, setInsertedFeedback] = useState(false);
  const [autoTranslate, setAutoTranslate] = useAutoTranslate();

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const live = useInterviewLive({
    scenario,
    lang: ru ? 'ru' : 'en',
    routeDictationToBuffer: true,
    onStatusChange: (s) => onStatusChange?.(s),
    feedEndRef,
  });
  const currentMode = live.pillMode;
  const activeMode = useAnswerMode();

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isResizingRef = useRef<'height' | 'width' | 'both' | null>(null);
  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const startWidthRef = useRef(width);
  const startHeightRef = useRef(height);

  useEffect(() => {
    const handleFocusInput = () => {
      inputRef.current?.focus();
    };
    window.addEventListener('pill://focus-input', handleFocusInput);
    return () => window.removeEventListener('pill://focus-input', handleFocusInput);
  }, []);

  const hasWarmedRef = useRef(false);
  useEffect(() => {
    if (!hasWarmedRef.current && isTauri()) {
      hasWarmedRef.current = true;
      void invoke('interview_warm_llm').catch(() => {});
    }
  }, []);

  const handleClearDictation = useCallback(() => {
    live.setDictationText('');
  }, [live]);

  const handleCopyDictation = useCallback(async () => {
    const trimmed = live.dictationText.trim();
    if (!trimmed) return;
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopiedDictation(true);
      setTimeout(() => setCopiedDictation(false), 1500);
    } catch {
      // ignore clipboard error
    }
  }, [live.dictationText]);

  const handleInsertDictation = useCallback(async () => {
    const trimmed = live.dictationText.trim();
    if (!trimmed) return;
    try {
      if (isTauri()) {
        await invoke('inject_translation', { text: trimmed });
      } else {
        await navigator.clipboard.writeText(trimmed);
      }
      setInsertedFeedback(true);
      setTimeout(() => setInsertedFeedback(false), 1500);
    } catch {
      try {
        await navigator.clipboard.writeText(trimmed);
        setInsertedFeedback(true);
        setTimeout(() => setInsertedFeedback(false), 1500);
      } catch {
        // ignore fallback error
      }
    }
  }, [live.dictationText]);

  const startResize = (axis: 'height' | 'width' | 'both', e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    isResizingRef.current = axis;
    startXRef.current = e.screenX;
    startYRef.current = e.screenY;
    startWidthRef.current = width;
    startHeightRef.current = height;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const mode = isResizingRef.current;
      if (!mode) return;
      const dx = moveEvent.screenX - startXRef.current;
      const dy = moveEvent.screenY - startYRef.current;
      const nextW =
        mode === 'width' || mode === 'both'
          ? Math.max(480, Math.min(1160, startWidthRef.current + dx))
          : startWidthRef.current;
      const nextH =
        mode === 'height' || mode === 'both'
          ? Math.max(240, Math.min(860, startHeightRef.current + dy))
          : startHeightRef.current;
      if (onSizeChange) onSizeChange(nextW, nextH);
      else onHeightChange?.(nextH);
    };

    const handleMouseUp = () => {
      isResizingRef.current = null;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const emptyState = (
    <div className="flex flex-col items-center justify-center h-full min-h-[160px] text-center p-5">
      <div className="w-8 h-8 rounded-lg bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mb-2 text-neutral-400">
        <Sparkles className="w-3.5 h-3.5" />
      </div>
      <p className="text-xs text-neutral-200 font-medium mb-1">
        {ru ? 'Готов к интервью' : 'Ready for interview'}
      </p>
      <p className="text-[11px] text-neutral-500 max-w-xs leading-relaxed">
        {ru
          ? 'Слушаю собеседника и готовлю подсказки. Вопрос можно ввести ниже.'
          : 'Listening to the interviewer for live hints, or type a question below.'}
      </p>
    </div>
  );

  return (
    <div
      data-testid="pill-panel"
      className="relative z-10 w-full flex-1 min-h-0 select-none flex flex-col rounded-2xl border backdrop-blur-xl shadow-2xl transition-colors duration-150 overflow-hidden mt-1.5"
      style={{
        height: `${height}px`,
        backgroundColor: `rgba(12, 12, 14, ${opacity})`,
        borderColor: 'var(--border)',
        color: 'var(--text)',
      }}
    >
      {/* Right-edge horizontal resize strip */}
      <div
        data-testid="pill-resize-right"
        onMouseDown={(e) => startResize('width', e)}
        title={ru ? 'Потяните, чтобы изменить ширину' : 'Drag to resize width'}
        className="absolute right-0 top-3 bottom-4 w-1.5 cursor-ew-resize hover:bg-white/10 transition-colors z-20"
      />
      {currentMode === 'dictation' ? (
        <div
          data-testid="pill-dictation-view"
          className="flex-1 flex flex-col p-3.5 space-y-3 font-sans text-xs overflow-hidden"
        >
          <div className="flex-1 flex flex-col relative min-h-0">
            <textarea
              data-testid="pill-dictation-textarea"
              value={live.dictationText}
              onChange={(e) => live.setDictationText(e.target.value)}
              placeholder={t.dictation_textarea_placeholder}
              aria-label={t.dictation_textarea_placeholder}
              className="flex-1 w-full bg-white/[0.03] border border-white/[0.08] rounded-xl p-3 text-sm text-neutral-100 placeholder-neutral-500 resize-none focus:outline-none focus:border-white/25 font-sans leading-relaxed selection:bg-white/20"
            />
          </div>

          <div className="flex items-center justify-between shrink-0 pt-0.5">
            <div
              data-testid="pill-dictation-lang-note"
              className="flex items-center gap-1.5 text-[11px] text-neutral-400 font-mono"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>{t.dictation_lang_note}: {lang.toUpperCase()}</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="pill-dictation-clear-btn"
                aria-label={t.dictation_clear_btn}
                onClick={handleClearDictation}
                disabled={!live.dictationText}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-neutral-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t.dictation_clear_btn}</span>
              </button>

              <button
                type="button"
                data-testid="pill-dictation-copy-btn"
                aria-label={t.dictation_copy_btn}
                onClick={() => void handleCopyDictation()}
                disabled={!live.dictationText}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/10 text-neutral-200 border border-white/[0.08] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                {copiedDictation ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedDictation ? t.dictation_copied : t.dictation_copy_btn}</span>
              </button>

              <button
                type="button"
                data-testid="pill-dictation-insert-btn"
                aria-label={t.dictation_insert_btn}
                onClick={() => void handleInsertDictation()}
                disabled={!live.dictationText}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white text-black hover:bg-neutral-200 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                {insertedFeedback ? <Check className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
                <span>{insertedFeedback ? t.dictation_inserted : t.dictation_insert_btn}</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Whisper-quiet monochrome micro-toolbar */}
          <div className="flex items-center justify-between gap-2 px-3 h-9 border-b border-white/[0.06] shrink-0">
            <div
              data-testid="mode-switch"
              role="radiogroup"
              aria-label={t.thought_toggle || 'Answer mode'}
              className="flex items-center gap-0.5 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.06]"
            >
              {(['interview', 'thought', 'livecode'] as const).map((m) => {
                const label =
                  m === 'interview'
                    ? (t.mode_interview || (ru ? 'Ответ' : 'Answer'))
                    : m === 'thought'
                    ? (t.mode_thought || (ru ? 'Мысли' : 'Thought'))
                    : (t.mode_livecode || (ru ? 'Код' : 'Code'));
                const active = activeMode === m;
                return (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`mode-switch-${m}`}
                    onClick={() => setAnswerMode(m)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-white text-black'
                        : 'text-neutral-400 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="pill-auto-ask-btn"
                aria-pressed={live.autoAsk}
                aria-label={t.interviewAutoAskAria || t.autoAsk_aria || 'Auto-answer'}
                title={live.autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}
                onClick={live.toggleAutoAsk}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer flex items-center gap-1 ${
                  live.autoAsk
                    ? 'bg-white/15 text-white'
                    : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.05]'
                }`}
              >
                <Zap className={`w-3 h-3 ${live.autoAsk ? 'fill-current' : ''}`} />
                <span>{ru ? 'Авто' : 'Auto'}</span>
              </button>

              <button
                type="button"
                data-testid="pill-factcheck-btn"
                aria-pressed={live.factCheckEnabled}
                title={ru ? 'Веб-фактчек для проверки фактов в звонке' : 'Web fact-check during calls'}
                onClick={live.toggleFactCheck}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  live.factCheckEnabled
                    ? 'bg-white/15 text-emerald-400'
                    : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.05]'
                }`}
              >
                <Globe className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="pill-translate-btn"
                aria-pressed={autoTranslate}
                title={ru ? 'Автоперевод иностранных реплик собеседника' : 'Auto-translate foreign interviewer speech'}
                onClick={() => setAutoTranslate(!autoTranslate)}
                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                  autoTranslate
                    ? 'bg-white/15 text-white'
                    : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.05]'
                }`}
              >
                <Languages className="w-3.5 h-3.5" />
              </button>

              {live.turns.length > 0 && (
                <button
                  type="button"
                  data-testid="pill-clear-feed-btn"
                  onClick={live.handleClearFeed}
                  title={t.interviewClear}
                  aria-label={t.interviewClear}
                  className="p-1.5 rounded-md text-neutral-500 hover:text-rose-400 hover:bg-white/[0.05] transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {live.errorMessage && (
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-rose-500/10 border-b border-rose-500/20 text-rose-300 text-xs shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{live.errorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => live.setErrorMessage(null)}
                className="p-0.5 hover:bg-rose-500/20 rounded cursor-pointer shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          <InterviewFeed
            live={live}
            lang={ru ? 'ru' : 'en'}
            variant="pill"
            testIdPrefix="pill-"
            feedEndRef={feedEndRef}
            emptyState={emptyState}
            showCaptureButton
          />

          <InterviewInputDock
            variant="pill"
            inputText={live.inputText}
            onInputTextChange={live.setInputText}
            isNoteMode={live.isNoteMode}
            onToggleNoteMode={() => live.setIsNoteMode((prev) => !prev)}
            onManualAction={live.handleManualAction}
            inputRef={inputRef}
          />
        </>
      )}

      {/* Bottom resize bar + corner grip (width & height) */}
      <div className="relative h-3 w-full flex items-center justify-center shrink-0">
        <div
          data-testid="pill-resize-handle"
          onMouseDown={(e) => startResize('height', e)}
          title={ru ? 'Потяните, чтобы изменить высоту' : 'Drag to resize height'}
          className="h-full flex-1 flex items-center justify-center cursor-ns-resize bg-transparent hover:bg-white/[0.06] transition-colors"
        >
          <GripHorizontal className="w-5 h-2.5 text-neutral-600" />
        </div>
        <div
          data-testid="pill-resize-corner"
          onMouseDown={(e) => startResize('both', e)}
          title={ru ? 'Потяните за угол, чтобы изменить размер окна' : 'Drag corner to resize width and height'}
          className="w-4 h-4 absolute right-0.5 bottom-0.5 cursor-nwse-resize flex items-end justify-end p-0.5 text-neutral-500 hover:text-neutral-200 transition-colors"
        >
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden="true">
            <path d="M7 1L1 7M7 4L4 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
};
