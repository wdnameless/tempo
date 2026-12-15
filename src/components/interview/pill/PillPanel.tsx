// src/components/interview/pill/PillPanel.tsx
// Docked resizable feed panel for the interview pill overlay.
// Live logic and feed rendering are shared with the main interview view
// (useInterviewLive + InterviewFeed + InterviewInputDock); this file keeps
// only pill-specific rendering: dictation buffer view and resize handling.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Send,
  Trash2,
  AlertCircle,
  Sparkles,
  X,
  GripHorizontal,
  Volume2,
  Zap,
  Check,
  Copy,
} from 'lucide-react';
import { I18nService } from '../../../services/i18n';
import { isTauri } from '../../../services/platform';
import { invoke } from '@tauri-apps/api/core';
import { setAnswerMode } from '../../../services/interview/answerMode';
import type { Scenario } from '../../../services/interview/session';
import type { PillStatus } from './PillBar';
import { InterviewFeed } from '../InterviewFeed';
import { InterviewInputDock } from '../InterviewInputDock';
import { useInterviewLive, useAnswerMode } from '../useInterviewLive';

export interface PillPanelProps {
  opacity?: number;
  height?: number;
  onHeightChange?: (height: number) => void;
  onClose?: () => void;
  onStatusChange?: (status: PillStatus) => void;
}

export const PillPanel: React.FC<PillPanelProps> = ({
  opacity = 0.95,
  height = 360,
  onHeightChange,
  onClose,
  onStatusChange,
}) => {
  const t = I18nService.t();
  const lang = I18nService.getLang();

  const [scenario, setScenario] = useState<Scenario>('interview');
  const [copiedDictation, setCopiedDictation] = useState(false);
  const [insertedFeedback, setInsertedFeedback] = useState(false);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const live = useInterviewLive({
    scenario,
    lang: lang === 'ru' ? 'ru' : 'en',
    routeDictationToBuffer: true,
    sessionActiveOnToggle: true,
    onStatusChange: (s) => onStatusChange?.(s),
    feedEndRef,
  });
  const currentMode = live.pillMode;
  const isLoopbackActive = live.isLoopbackActive;
  const activeMode = useAnswerMode();

  const inputRef = useRef<HTMLInputElement | null>(null);
  const isResizingRef = useRef(false);
  const startYRef = useRef(0);
  const startHeightRef = useRef(height);

  // Listen to pill://focus-input event (global shortcut)
  useEffect(() => {
    const handleFocusInput = () => {
      inputRef.current?.focus();
    };
    window.addEventListener('pill://focus-input', handleFocusInput);
    return () => window.removeEventListener('pill://focus-input', handleFocusInput);
  }, []);

  // Pre-warm LLM once on mount
  const hasWarmedRef = useRef(false);
  useEffect(() => {
    if (!hasWarmedRef.current && isTauri()) {
      hasWarmedRef.current = true;
      void invoke('interview_warm_llm').catch(() => {});
    }
  }, []);

  // Backend suppresses global dictation while the pill meeting session is live.
  useEffect(() => {
    if (!isTauri() || !isLoopbackActive) return;
    void invoke('interview_set_session_active', { active: true }).catch(() => {});
    return () => {
      void invoke('interview_set_session_active', { active: false }).catch(() => {});
    };
  }, [isLoopbackActive]);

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

  // Resizing logic via bottom drag handle
  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    startYRef.current = e.clientY;
    startHeightRef.current = height;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isResizingRef.current) return;
      const delta = moveEvent.clientY - startYRef.current;
      const nextHeight = Math.max(200, Math.min(640, startHeightRef.current + delta));
      onHeightChange?.(nextHeight);
    };

    const handleMouseUp = () => {
      isResizingRef.current = false;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const emptyState = (
    <div className="flex flex-col items-center justify-center h-full min-h-[140px] text-center p-4">
      <div className="w-8 h-8 rounded-xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mb-2 text-neutral-400">
        <Sparkles className="w-4 h-4" />
      </div>
      <p className="text-xs text-neutral-400 max-w-xs leading-relaxed">{t.interviewEmpty}</p>
    </div>
  );

  return (
    <div
      data-testid="pill-panel"
      className="w-[520px] select-none flex flex-col rounded-2xl border backdrop-blur-xl shadow-2xl transition-all duration-150 overflow-hidden mt-1.5"
      style={{
        height: `${height}px`,
        backgroundColor: `rgba(10, 10, 14, ${opacity})`,
        borderColor: 'var(--border)',
        color: 'var(--text)',
      }}
    >
      {currentMode === 'dictation' ? (
        <div
          data-testid="pill-dictation-view"
          className="flex-1 flex flex-col p-3.5 space-y-3 font-sans text-xs overflow-hidden"
        >
          {/* Big text area showing accumulating transcript */}
          <div className="flex-1 flex flex-col relative min-h-0">
            <textarea
              data-testid="pill-dictation-textarea"
              value={live.dictationText}
              onChange={(e) => live.setDictationText(e.target.value)}
              placeholder={t.dictation_textarea_placeholder}
              aria-label={t.dictation_textarea_placeholder}
              className="flex-1 w-full bg-white/[0.03] border border-white/10 rounded-xl p-3 text-sm text-neutral-100 placeholder-neutral-500 resize-none focus:outline-none focus:ring-1 focus:ring-white/30 font-sans leading-relaxed selection:bg-white/20"
            />
          </div>

          {/* Bottom Bar: Language note (left) + Action Buttons (right) */}
          <div className="flex items-center justify-between shrink-0 pt-1">
            <div
              data-testid="pill-dictation-lang-note"
              className="flex items-center gap-1.5 text-[11px] text-neutral-400 font-mono bg-white/[0.04] px-2.5 py-1 rounded-lg border border-white/[0.08]"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>{t.dictation_lang_note}: {lang.toUpperCase()}</span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="pill-dictation-clear-btn"
                aria-label={t.dictation_clear_btn}
                onClick={handleClearDictation}
                disabled={!live.dictationText}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-neutral-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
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
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/10 text-neutral-200 hover:text-white border border-white/10 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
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
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 shadow-sm transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {insertedFeedback ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Send className="w-3.5 h-3.5" />}
                <span>{insertedFeedback ? t.dictation_inserted : t.dictation_insert_btn}</span>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Header: Scenario tabs + Clear button */}
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/[0.08] bg-white/[0.02] shrink-0">
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.06]">
          {(['interview', 'chat', 'code'] as const).map((sc) => {
            const label =
              sc === 'interview'
                ? t.interviewScenarioInterview
                : sc === 'chat'
                ? t.interviewScenarioChat
                : t.interviewScenarioCode;
            const active = scenario === sc;
            return (
              <button
                key={sc}
                type="button"
                data-testid={`pill-scenario-${sc}`}
                onClick={() => setScenario(sc)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-white/15 text-white shadow-sm'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Mode switch */}
        <div
          data-testid="mode-switch"
          role="radiogroup"
          aria-label={t.thought_toggle || 'Answer mode'}
          className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.06]"
        >
          {(['interview', 'thought', 'livecode'] as const).map((m) => {
            const label =
              m === 'interview'
                ? (t.mode_interview || 'Ответ')
                : m === 'thought'
                ? (t.mode_thought || 'Мысли')
                : (t.mode_livecode || 'Код');
            const active = activeMode === m;
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`mode-switch-${m}`}
                onClick={() => setAnswerMode(m)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-white/15 text-white shadow-sm'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {/* Auto-ask toggle */}
          <button
            type="button"
            data-testid="pill-auto-ask-btn"
            aria-pressed={live.autoAsk}
            aria-label={t.interviewAutoAskAria || t.autoAsk_aria || 'Auto-ask'}
            title={live.autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}
            onClick={live.toggleAutoAsk}
            className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors cursor-pointer flex items-center gap-1 ${
              live.autoAsk
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                : 'bg-white/[0.04] text-neutral-400 border-white/[0.08] hover:text-white'
            }`}
          >
            <Zap className={`w-3 h-3 ${live.autoAsk ? 'fill-current' : ''}`} />
            <span>{live.autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}</span>
          </button>

          {/* Loopback toggle */}
          <button
            type="button"
            data-testid="pill-loopback-btn"
            aria-pressed={isLoopbackActive}
            aria-label={t.interviewLoopbackAria || t.loopback_aria || 'Loopback'}
            title={isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}
            onClick={() => void live.toggleLoopback()}
            disabled={!isTauri()}
            className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed ${
              isLoopbackActive
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 shadow-sm'
                : 'bg-white/[0.04] text-neutral-400 border-white/[0.08] hover:text-white'
            }`}
          >
            <Volume2 className="w-3 h-3" />
            <span>{isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}</span>
          </button>

          {live.turns.length > 0 && (
            <button
              type="button"
              data-testid="pill-clear-feed-btn"
              onClick={live.handleClearFeed}
              title={t.interviewClear}
              aria-label={t.interviewClear}
              className="p-1 rounded text-neutral-400 hover:text-rose-400 hover:bg-white/5 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close panel"
              className="p-1 rounded text-neutral-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Error notification banner */}
      {live.errorMessage && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-rose-500/10 border-b border-rose-500/20 text-rose-300 text-xs shrink-0">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{live.errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => live.setErrorMessage(null)}
            className="p-0.5 hover:bg-rose-500/20 rounded cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      <InterviewFeed
        live={live}
        lang={lang === 'ru' ? 'ru' : 'en'}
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

      {/* Resize handle at bottom */}
      <div
        data-testid="pill-resize-handle"
        onMouseDown={handleResizeStart}
        title="Drag to resize panel"
        className="h-2 w-full flex items-center justify-center cursor-row-resize bg-transparent hover:bg-white/10 transition-colors shrink-0"
      >
        <GripHorizontal className="w-4 h-2.5 text-neutral-600" />
      </div>
    </div>
  );
};
