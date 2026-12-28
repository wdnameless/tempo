// src/components/interview/InterviewView.tsx
// Main interview tab: session lifecycle + tabs around the shared live hook
// (useInterviewLive) and shared feed (InterviewFeed), also used by the pill.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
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
import { sanitizeErrorMessage } from '../../services/interview/answers';
import type { Scenario } from '../../services/interview/session';
import { setAnswerMode } from '../../services/interview/answerMode';
import { getPillMode, switchMode } from '../../services/interview/pillMode';
import { HistoryPanel } from './HistoryPanel';
import { PromptsPanel } from './PromptsPanel';
import { ContextPanel } from './ContextPanel';
import { RulesPanel } from './RulesPanel';
import { SetupPanel } from './SetupPanel';
import { PracticeInterview } from './PracticeInterview';
import { InterviewFeed } from './InterviewFeed';
import { InterviewInputDock } from './InterviewInputDock';
import { EmptyState } from '../ui/EmptyState';
import {
  useInterviewLive,
  useAnswerMode,
  type InterviewLiveStatus,
} from './useInterviewLive';

export type InterviewStatus = 'idle' | 'listening' | 'answering' | 'error';
export type InterviewTab = 'live' | 'practice' | 'history' | 'prompts' | 'context' | 'learn' | 'setup';

export function InterviewView({ practiceEntry = false }: { practiceEntry?: boolean }): React.ReactElement {
  const t = I18nService.t();
  const lang = I18nService.getLang();

  const [activeTab, setActiveTab] = useState<InterviewTab>(practiceEntry ? 'practice' : 'live');
  const [isRunning, setIsRunning] = useState(false);
  const isRunningRef = useRef(isRunning);
  const sessionEpoch = useRef(0);
  const ownsLoopback = useRef(false);
  const [status, setStatus] = useState<InterviewStatus>('idle');
  const [scenario, setScenario] = useState<Scenario>('interview');
  const activeSessionRef = useRef<string | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const stopCapture = useCallback(() => {
    if (!isRunningRef.current) return;
    isRunningRef.current = false;
    sessionEpoch.current++;
    activeSessionRef.current = null;
    if (!isTauri()) return;
    void invoke('interview_microphone', { active: false }).catch(console.error);
    if (ownsLoopback.current) void switchMode('dictation', undefined, 'main');
    ownsLoopback.current = false;
  }, []);

  useEffect(() => stopCapture, [stopCapture]);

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

  const live = useInterviewLive({
    scenario,
    lang: lang === 'ru' ? 'ru' : 'en',
    active: isRunning,
    persistTurns: true,
    getSessionId,
    onStatusChange: handleLiveStatus,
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
    if (isRunningRef.current) return;
    if (!isTauri()) {
      setErrorMessage(lang === 'ru' ? 'Запись доступна в приложении Tempo для Windows.' : 'Recording requires Tempo for Windows.');
      return;
    }
    const epoch = ++sessionEpoch.current;
    live.handleClearFeed();
    isRunningRef.current = true;
    setIsRunning(true);
    setStatus('idle');
    void invoke('interview_warm_llm').catch(() => {});
    try {
      const sid = await invoke<string>('interview_create_session', {
        title: `${t.navInterview} ${new Date().toLocaleTimeString()}`,
        scenario,
      });
      if (epoch !== sessionEpoch.current) return;
      activeSessionRef.current = sid;
      await invoke('interview_microphone', { active: true });
      if (activeSessionRef.current !== sid) return;
      setStatus('listening');
    } catch (error) {
      if (epoch !== sessionEpoch.current) return;
      stopCapture();
      setIsRunning(false);
      setStatus('error');
      setErrorMessage(sanitizeErrorMessage(String(error)));
    }
  };

  const handleStopSession = () => {
    stopCapture();
    setIsRunning(false);
    setStatus('idle');
    live.stopAnswer();
  };

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void listen<string>('interview://capture-ended', () => {
      if (!isRunningRef.current) return;
      isRunningRef.current = false;
      sessionEpoch.current++;
      activeSessionRef.current = null;
      ownsLoopback.current = false;
      setIsRunning(false);
    }).then((off) => {
      if (cancelled) off();
      else unlisten = off;
    }).catch(console.error);
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  const emptyState = (
    <div className="flex items-center justify-center h-full min-h-[300px] p-6">
      <EmptyState
        icon={<Sparkles size={22} />}
        title={t.navInterview}
        description={
          live.isLoopbackActive
            ? (lang === 'ru'
              ? 'Автоответ реагирует на собеседника. Ваша речь остаётся в ленте как заметки.'
              : 'Auto-answer follows the other speaker. Your speech appears as notes.')
            : (lang === 'ru'
              ? 'Начните сессию для записи микрофона. Для звонка включите «Системный звук», чтобы получать ответы на вопросы собеседника.'
              : 'Start a session for microphone input. On a call, enable system audio to answer the other speaker’s questions.')
        }
        action={
          !isRunning ? (
            <button
              type="button"
              onClick={() => void handleStartSession()}
              className="flex items-center gap-2 h-9 px-3.5 rounded-[var(--radius-control)] text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Play size={13} className="fill-current" />
              <span>{t.interviewStart}</span>
            </button>
          ) : undefined
        }
        className="w-full max-w-md bg-[var(--surface)]"
      />
    </div>
  );

  return (
    <div
      data-testid="interview-view"
      className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Header: compact navigation on top, live session controls below */}
      <header className="px-4 py-2.5 border-b border-[var(--border)] bg-[var(--bg)] shrink-0 space-y-2">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {/* Sub-tab switcher */}
          <div className="flex items-center flex-wrap p-0.5 rounded-[var(--radius-control)] bg-[var(--surface)] border border-[var(--border)]">
            {(['live', 'practice', 'history', 'prompts', 'context', 'learn', 'setup'] as const).map((tab) => {
              const label =
                tab === 'live'
                  ? t.interviewTabLive
                  : tab === 'practice'
                  ? (lang === 'ru' ? 'Тренировка' : 'Practice')
                  : tab === 'history'
                  ? t.interviewTabHistory
                  : tab === 'prompts'
                  ? t.interviewTabPrompts
                  : tab === 'context'
                  ? t.interviewTabContext
                  : tab === 'learn'
                  ? t.interviewTabLearn
                  : (t.interviewTabSetup || (lang === 'ru' ? 'Настройки' : 'Settings'));
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  disabled={tab === 'practice' && isRunning}
                  title={tab === 'practice' && isRunning ? t.interviewStop : undefined}
                  onClick={() => setActiveTab(tab)}
                  aria-pressed={active}
                  className={`h-8 px-3 rounded-[8px] text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                    active
                      ? 'bg-[var(--surface-active)] text-[var(--text)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {activeTab !== 'practice' && (isRunning ? (
            <button
              type="button"
              onClick={() => void handleStopSession()}
              className="flex items-center gap-2 h-9 px-3.5 rounded-[var(--radius-control)] text-xs font-semibold border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger-text)] hover:border-[var(--danger)] transition-colors cursor-pointer"
            >
              <Square size={13} className="fill-current" />
              <span>{t.interviewStop}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleStartSession()}
              className="flex items-center gap-2 h-9 px-3.5 rounded-[var(--radius-control)] text-xs font-medium bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Play size={13} className="fill-current" />
              <span>{t.interviewStart}</span>
            </button>
          ))}

          {activeTab === 'live' && (
            <>
              {/* Scenario switcher */}
              <div className="flex items-center p-0.5 rounded-[var(--radius-control)] bg-[var(--surface)] border border-[var(--border)]">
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
                      onClick={() => setScenario(sc)}
                      aria-pressed={active}
                      className={`h-8 px-3 rounded-[8px] text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--surface-active)] text-[var(--text)]'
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
                aria-label={t.thought_toggle || (lang === 'ru' ? 'Режим ответа' : 'Answer mode')}
                className="flex items-center p-0.5 rounded-[var(--radius-control)] bg-[var(--surface)] border border-[var(--border)]"
              >
                {(['interview', 'thought', 'livecode'] as const).map((m) => {
                  const label =
                    m === 'interview'
                      ? (t.mode_interview || (lang === 'ru' ? 'Ответ' : 'Answer'))
                      : m === 'thought'
                      ? (t.mode_thought || (lang === 'ru' ? 'Мысли' : 'Thoughts'))
                      : (t.mode_livecode || (lang === 'ru' ? 'Код' : 'Code'));
                  const active = activeMode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`mode-switch-${m}`}
                      onClick={() => setAnswerMode(m)}
                      className={`h-8 px-3 rounded-[8px] text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        </div>
        {activeTab === 'live' && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            data-testid="interview-auto-ask-btn"
            aria-pressed={autoAsk}
            aria-label={t.interviewAutoAskAria || t.autoAsk_aria || (lang === 'ru' ? 'Автоответ' : 'Auto-answer')}
            title={autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}
            onClick={live.toggleAutoAsk}
            className={`flex items-center gap-1.5 h-8 px-3 rounded-[var(--radius-control)] text-xs font-medium border transition-colors cursor-pointer ${
              autoAsk
                ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--border-strong)]'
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
            aria-label={t.interviewLoopbackAria || t.loopback_aria || (lang === 'ru' ? 'Системный звук' : 'System audio')}
            title={live.isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}
            onClick={() => {
              ownsLoopback.current = getPillMode() !== 'meeting';
              void live.toggleLoopback();
            }}
            disabled={!isTauri() || !isRunning}
            className={`flex items-center gap-1.5 h-8 px-3 rounded-[var(--radius-control)] text-xs font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              live.isLoopbackActive
                ? 'bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)]'
                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            <Volume2 size={13} />
            <span>{live.isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}</span>
          </button>
        </div>
        )}

        {activeTab !== 'practice' && <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-medium">
            {status === 'listening' && (
              <span className="flex items-center gap-1.5 text-[var(--success)]">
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
                <span className="inline-block h-2 w-2 rounded-full bg-[var(--text-faint)]" />
                <span>{t.interviewStatusIdle}</span>
              </span>
            )}
            {status === 'error' && (
              <span className="flex items-center gap-1.5 text-[var(--danger-text)]">
                <AlertCircle size={13} />
                <span>{t.interviewError}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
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
              className="inline-flex items-center justify-center w-9 h-9 rounded-[var(--radius-control)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
            >
              <AppWindow size={15} />
            </button>

            {turns.length > 0 && (
              <button
                type="button"
                onClick={live.handleClearFeed}
                title={t.interviewClear}
                aria-label={t.interviewClear}
                className="inline-flex items-center justify-center w-9 h-9 rounded-[var(--radius-control)] text-[var(--text-muted)] hover:text-[var(--danger-text)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        </div>}
      </header>
      {activeTab === 'practice' && <PracticeInterview lang={lang === 'ru' ? 'ru' : 'en'} />}

      {activeTab === 'history' && <HistoryPanel />}
      {activeTab === 'prompts' && <PromptsPanel />}
      {activeTab === 'context' && <ContextPanel />}
      {activeTab === 'learn' && <RulesPanel />}
      {activeTab === 'setup' && <SetupPanel />}
      {activeTab === 'live' && (
        <>
      {/* Error notification banner */}
      {errorMessage && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-2 bg-[var(--danger-soft)] border-b border-[var(--danger-border)] text-[var(--danger-text)] text-xs shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle size={14} className="shrink-0" />
            <span className="truncate">{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            aria-label={t.overlayClose || (lang === 'ru' ? 'Закрыть' : 'Close')}
            className="p-1 rounded-[6px] hover:bg-[var(--danger-soft)] transition-colors cursor-pointer"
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
