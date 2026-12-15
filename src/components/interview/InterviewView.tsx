// src/components/interview/InterviewView.tsx
// Main interview tab: session lifecycle + tabs around the shared live hook
// (useInterviewLive) and shared feed (InterviewFeed), also used by the pill.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Play,
  Square,
  Trash2,
  AlertCircle,
  Sparkles,
  Loader2,
  X,
  AppWindow,
  Volume2,
  Zap,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { startDictation, stopDictation } from '../../services/stt';
import type { Scenario } from '../../services/interview/session';
import { setAnswerMode } from '../../services/interview/answerMode';
import { getPillMode, switchMode } from '../../services/interview/pillMode';
import { HistoryPanel } from './HistoryPanel';
import { PromptsPanel } from './PromptsPanel';
import { ContextPanel } from './ContextPanel';
import { RulesPanel } from './RulesPanel';
import { SetupPanel } from './SetupPanel';
import { InterviewFeed } from './InterviewFeed';
import { InterviewInputDock } from './InterviewInputDock';
import {
  useInterviewLive,
  useAnswerMode,
  type InterviewLiveStatus,
} from './useInterviewLive';

export type InterviewStatus = 'idle' | 'listening' | 'answering' | 'error';
export type InterviewTab = 'live' | 'history' | 'prompts' | 'context' | 'learn' | 'setup';

export function InterviewView(): React.ReactElement {
  const t = I18nService.t();
  const lang = I18nService.getLang();

  const [activeTab, setActiveTab] = useState<InterviewTab>('live');
  const [isRunning, setIsRunning] = useState(false);
  const isRunningRef = useRef(isRunning);
  const [status, setStatus] = useState<InterviewStatus>('idle');
  const [scenario, setScenario] = useState<Scenario>('interview');
  const activeSessionRef = useRef<string | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    isRunningRef.current = isRunning;
  }, [isRunning]);

  // Ensure STT dictation is stopped on unmount so no mic session leaks on tab switch.
  // Guard: only stop when pill is NOT listening. When getPillMode() === 'meeting',
  // pill owns both loopback and mic session, so navigating between app tabs must not
  // kill the ongoing pill meeting capture. Keep leak-fix for tab-only sessions.
  useEffect(() => {
    return () => {
      if (isTauri()) {
        void invoke('interview_set_session_active', { active: false }).catch(() => {});
      }
      if (getPillMode() === 'meeting') {
        return;
      }
      void stopDictation().catch(() => {});
    };
  }, []);

  const getSessionId = useCallback(() => activeSessionRef.current, []);

  const handleLiveStatus = useCallback((s: InterviewLiveStatus) => {
    if (s === 'answering') {
      setStatus('answering');
    } else if (s === 'error') {
      setStatus('error');
    } else {
      setStatus(isRunningRef.current ? 'listening' : 'idle');
    }
  }, []);

  const handleEmptyFlush = useCallback(() => {
    if (isRunningRef.current) {
      void stopDictation().then(() => startDictation('insert')).catch(() => {});
    }
  }, []);

  const live = useInterviewLive({
    scenario,
    lang: lang === 'ru' ? 'ru' : 'en',
    active: isRunning,
    persistTurns: true,
    getSessionId,
    reportSpeechErrors: true,
    restartDictationOnStop: true,
    onStatusChange: handleLiveStatus,
    onEmptyFlush: handleEmptyFlush,
    feedEndRef,
  });
  const activeMode = useAnswerMode();
  const {
    turns,
    errorMessage,
    setErrorMessage,
    inputText,
    setInputText,
    isNoteMode,
    setIsNoteMode,
    autoAsk,
  } = live;

  // Start / Stop session lifecycle
  const handleStartSession = async () => {
    setErrorMessage(null);
    isRunningRef.current = true;
    setIsRunning(true);
    setStatus('listening');

    // Fire-and-forget LLM pre-warm once per session start
    if (isTauri()) {
      void invoke('interview_warm_llm').catch(() => {});
    }

    // Create session in backend if Tauri
    if (isTauri()) {
      try {
        const sid = await invoke<string>('interview_create_session', {
          title: `${t.navInterview} ${new Date().toLocaleTimeString()}`,
          scenario,
        });
        activeSessionRef.current = sid;
      } catch {
        // Fallback to local session if Rust backend not yet compiled
        activeSessionRef.current = `session_${Date.now()}`;
      }
    }
    // Start STT recording loop
    try {
      await startDictation('insert');
      if (isTauri()) {
        void invoke('interview_set_session_active', { active: true }).catch(() => {});
      }
    } catch (err) {
      console.warn('STT start warning:', err);
    }
  };

  const handleStopSession = async () => {
    isRunningRef.current = false;
    setIsRunning(false);
    setStatus('idle');
    live.assemblerRef.current?.flush();

    if (isTauri()) {
      void invoke('interview_set_session_active', { active: false }).catch(() => {});
    }

    if (live.isLoopbackActive) {
      void switchMode('dictation');
    }

    try {
      await stopDictation();
    } catch {
      // Ignore
    }
  };

  const emptyState = (
    <div className="flex flex-col items-center justify-center h-full min-h-[300px] text-center p-8">
      <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-4 text-[var(--accent)] shadow-sm">
        <Sparkles size={24} />
      </div>
      <h3 className="text-base font-semibold mb-1">{t.navInterview}</h3>
      <p className="text-xs text-[var(--text-muted)] max-w-sm mb-6 leading-relaxed">
        {t.interviewEmpty}
      </p>
      {!isRunning && (
        <button
          onClick={() => void handleStartSession()}
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium bg-[var(--accent)] text-white hover:opacity-90 transition-opacity shadow-sm"
        >
          <Play size={13} className="fill-current" />
          <span>{t.interviewStart}</span>
        </button>
      )}
    </div>
  );

  return (
    <div
      data-testid="interview-view"
      className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Header: tabs + session on top, work controls below — was one overflowing row */}
      <header className="px-4 py-2 border-b border-[var(--border)] bg-[var(--card)]/50 backdrop-blur-sm shrink-0 space-y-2">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
          {/* Sub-tab switcher: Live | History | Prompts */}
          <div className="flex items-center p-0.5 rounded-lg bg-[var(--surface)] border border-[var(--border)]">
            {(['live', 'history', 'prompts', 'context', 'learn', 'setup'] as const).map((tab) => {
              const label =
                tab === 'live'
                  ? t.interviewTabLive
                  : tab === 'history'
                  ? t.interviewTabHistory
                  : tab === 'prompts'
                  ? t.interviewTabPrompts
                  : tab === 'context'
                  ? t.interviewTabContext
                  : tab === 'learn'
                  ? t.interviewTabLearn
                  : (t.interviewTabSetup || 'Настройки');
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[var(--card)] text-[var(--text)] shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {isRunning ? (
            <button
              onClick={() => void handleStopSession()}
              className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/30 hover:bg-rose-500/30 transition-colors shadow-sm"
            >
              <Square size={13} className="fill-current" />
              <span>{t.interviewStop}</span>
            </button>
          ) : (
            <button
              onClick={() => void handleStartSession()}
              className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent)] text-white hover:opacity-90 transition-opacity shadow-sm"
            >
              <Play size={13} className="fill-current" />
              <span>{t.interviewStart}</span>
            </button>
          )}

          {/* Scenario tabs */}
          <div className="flex items-center p-0.5 rounded-lg bg-[var(--surface)] border border-[var(--border)]">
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
                  onClick={() => setScenario(sc)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[var(--card)] text-[var(--text)] shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div
            data-testid="mode-switch"
            role="radiogroup"
            aria-label={t.thought_toggle || 'Answer mode'}
            className="flex items-center p-0.5 rounded-lg bg-[var(--surface)] border border-[var(--border)]"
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
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--accent)] text-white shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            data-testid="interview-auto-ask-btn"
            aria-pressed={autoAsk}
            aria-label={t.interviewAutoAskAria || t.autoAsk_aria || 'Auto-ask'}
            title={autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}
            onClick={live.toggleAutoAsk}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              autoAsk
                ? 'bg-[var(--accent)]/15 text-[var(--accent)] border-[var(--accent)]/30 shadow-sm'
                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            <Zap size={13} className={autoAsk ? 'fill-current' : ''} />
            <span>{autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}</span>
          </button>

          <button
            type="button"
            data-testid="interview-loopback-btn"
            aria-pressed={live.isLoopbackActive}
            aria-label={t.interviewLoopbackAria || t.loopback_aria || 'Loopback'}
            title={live.isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}
            onClick={() => void live.toggleLoopback()}
            disabled={!isTauri()}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              live.isLoopbackActive
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 shadow-sm'
                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            <Volume2 size={13} />
            <span>{live.isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}</span>
          </button>
        </div>

        {/* Status indicator and clear */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            {status === 'listening' && (
              <span className="flex items-center gap-1.5 text-emerald-400">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                <span>{t.interviewStatusListening}</span>
              </span>
            )}
            {status === 'answering' && (
              <span className="flex items-center gap-1.5 text-[var(--accent)]">
                <Loader2 size={13} className="animate-spin" />
                <span>{t.interviewStatusAnswering}</span>
              </span>
            )}
            {status === 'idle' && (
              <span className="flex items-center gap-1.5 text-[var(--text-muted)]">
                <span className="inline-block h-2 w-2 rounded-full bg-zinc-500" />
                <span>{t.interviewStatusIdle}</span>
              </span>
            )}
            {status === 'error' && (
              <span className="flex items-center gap-1.5 text-rose-400">
                <AlertCircle size={13} />
                <span>{t.interviewError}</span>
              </span>
            )}
          </div>

          <button
            type="button"
            data-testid="open-pill-btn"
            title={t.interviewOpenPill}
            aria-label={t.interviewOpenPill}
            onClick={() => {
              if (isTauri()) {
                void invoke('pill_toggle').catch(() => {});
              }
            }}
            className="p-1.5 text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 rounded-lg transition-colors"
          >
            <AppWindow size={14} />
          </button>

          {turns.length > 0 && (
            <button
              onClick={live.handleClearFeed}
              title={t.interviewClear}
              aria-label={t.interviewClear}
              className="p-1.5 text-[var(--text-muted)] hover:text-rose-400 hover:bg-white/5 rounded-lg transition-colors"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      </header>

      {activeTab === 'history' && <HistoryPanel />}
      {activeTab === 'prompts' && <PromptsPanel />}
      {activeTab === 'context' && <ContextPanel />}
      {activeTab === 'learn' && <RulesPanel />}
      {activeTab === 'setup' && <SetupPanel />}
      {activeTab === 'live' && (
        <>
      {/* Error notification banner */}
      {errorMessage && (
        <div className="flex items-center justify-between px-4 py-2 bg-rose-500/10 border-b border-rose-500/20 text-rose-300 text-xs shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle size={14} className="shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            onClick={() => setErrorMessage(null)}
            aria-label={t.overlayClose || 'Close'}
            className="p-1 hover:bg-rose-500/20 rounded transition-colors"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <InterviewFeed
        live={live}
        lang={lang === 'ru' ? 'ru' : 'en'}
        variant="main"
        feedEndRef={feedEndRef}
        emptyState={emptyState}
      />

      {/* Input & manual action dock */}
      <InterviewInputDock
        variant="main"
        inputText={inputText}
        onInputTextChange={setInputText}
        isNoteMode={isNoteMode}
        onToggleNoteMode={() => setIsNoteMode((prev) => !prev)}
        onManualAction={live.handleManualAction}
      />
        </>
      )}
    </div>
  );
}
