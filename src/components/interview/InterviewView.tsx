// src/components/interview/InterviewView.tsx
// Flagship minimalist interview workspace: calm monochrome chrome, inline model
// picker, system-wide Invisible mode, Pluely-style pop-out, and centered live feed.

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
  ExternalLink,
  Volume2,
  Zap,
  Eye,
  EyeOff,
  SlidersHorizontal,
  Languages,
  ChevronDown,
  Globe,
  FileText,
  Briefcase,
  Brain,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { sanitizeErrorMessage } from '../../services/interview/answers';
import {
  getDefaultPrompt,
  getEnabledDocs,
  getEnabledRules,
  jobList,
} from '../../services/interview/history';
import type { Scenario } from '../../services/interview/session';
import { setAnswerMode } from '../../services/interview/answerMode';
import { getPillMode, switchMode } from '../../services/interview/pillMode';
import { useStealthMode } from '../../services/interview/stealth';
import { useAutoTranslate } from '../../services/interview/translatePref';
import { HistoryPanel } from './HistoryPanel';
import { PromptsPanel } from './PromptsPanel';
import { ContextPanel } from './ContextPanel';
import { RulesPanel } from './RulesPanel';
import { SetupPanel } from './SetupPanel';
import { PracticeInterview } from './PracticeInterview';
import { InterviewFeed } from './InterviewFeed';
import { InterviewInputDock } from './InterviewInputDock';
import { InterviewModelPicker } from './InterviewModelPicker';
import { EmptyState } from '../ui/EmptyState';
import {
  useInterviewLive,
  useAnswerMode,
  type InterviewLiveStatus,
} from './useInterviewLive';

export type InterviewStatus = 'idle' | 'listening' | 'answering' | 'error';
export type InterviewTab = 'live' | 'practice' | 'history' | 'prompts' | 'context' | 'learn' | 'setup';

const PRIMARY_TABS: readonly InterviewTab[] = ['live', 'practice', 'history', 'setup'];
const SECONDARY_TABS: readonly InterviewTab[] = ['prompts', 'context', 'learn'];

export function InterviewView({ practiceEntry = false }: { practiceEntry?: boolean }): React.ReactElement {
  const t = I18nService.t();
  const lang = I18nService.getLang();
  const ru = lang === 'ru';

  const [activeTab, setActiveTab] = useState<InterviewTab>(practiceEntry ? 'practice' : 'live');
  const [isRunning, setIsRunning] = useState(false);
  const isRunningRef = useRef(isRunning);
  const sessionEpoch = useRef(0);
  const ownsLoopback = useRef(false);
  const [status, setStatus] = useState<InterviewStatus>('idle');
  const [scenario, setScenario] = useState<Scenario>('interview');
  const [showOptionsMenu, setShowOptionsMenu] = useState(false);
  const [showMoreTabs, setShowMoreTabs] = useState(false);
  const optionsMenuRef = useRef<HTMLDivElement | null>(null);
  const moreTabsRef = useRef<HTMLDivElement | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const [isStealth, setStealth] = useStealthMode();
  const [autoTranslate, setAutoTranslate] = useAutoTranslate();
  const [ctxMeta, setCtxMeta] = useState<{
    promptName: string | null;
    jobName: string | null;
    docsCount: number;
    rulesCount: number;
  }>({ promptName: null, jobName: null, docsCount: 0, rulesCount: 0 });

  const refreshCtxMeta = useCallback(() => {
    if (!isTauri()) return;
    void Promise.all([
      getDefaultPrompt(invoke).catch(() => null),
      getEnabledDocs(invoke).catch(() => []),
      getEnabledRules(invoke).catch(() => []),
      jobList(invoke).catch(() => []),
    ]).then(([prompt, docs, rules, jobs]) => {
      const activeJob = Array.isArray(jobs) ? jobs.find((j) => j.is_active) : undefined;
      setCtxMeta({
        promptName: prompt?.name ?? null,
        jobName: activeJob?.name ?? null,
        docsCount: Array.isArray(docs) ? docs.length : 0,
        rulesCount: Array.isArray(rules) ? rules.length : 0,
      });
    });
  }, []);

  useEffect(() => {
    if (activeTab === 'live') refreshCtxMeta();
  }, [activeTab, refreshCtxMeta]);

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

  useEffect(() => {
    if (!showOptionsMenu && !showMoreTabs) return;
    const onOutside = (e: MouseEvent) => {
      if (optionsMenuRef.current && !optionsMenuRef.current.contains(e.target as Node)) {
        setShowOptionsMenu(false);
      }
      if (moreTabsRef.current && !moreTabsRef.current.contains(e.target as Node)) {
        setShowMoreTabs(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [showOptionsMenu, showMoreTabs]);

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
    lang: ru ? 'ru' : 'en',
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

  const tabLabel = (tab: InterviewTab): string => {
    switch (tab) {
      case 'live':
        return t.interviewTabLive;
      case 'practice':
        return ru ? 'Тренировка' : 'Practice';
      case 'history':
        return t.interviewTabHistory;
      case 'prompts':
        return t.interviewTabPrompts;
      case 'context':
        return t.interviewTabContext;
      case 'learn':
        return t.interviewTabLearn;
      case 'setup':
        return t.interviewTabSetup || (ru ? 'Настройки' : 'Setup');
    }
  };

  const handleStartSession = async (withSystemAudio = false) => {
    if (isRunningRef.current) return;
    if (!isTauri()) {
      setErrorMessage(
        ru ? 'Запись доступна в приложении Tempo для Windows.' : 'Recording requires Tempo for Windows.',
      );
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
      if (withSystemAudio && getPillMode() !== 'meeting') {
        ownsLoopback.current = true;
        await live.toggleLoopback();
      }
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

  const handlePopout = async () => {
    if (!isTauri()) return;
    const wasRunning = isRunningRef.current;
    if (wasRunning) {
      handleStopSession();
    }
    try {
      await invoke('pill_popout', { hideMain: isStealth });
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(String(err)));
    }
  };

  const handleLoopbackClick = () => {
    if (!isTauri()) return;
    if (!isRunning) {
      void handleStartSession(true);
      return;
    }
    ownsLoopback.current = getPillMode() !== 'meeting';
    void live.toggleLoopback();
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

  const isSecondaryActive = SECONDARY_TABS.includes(activeTab);

  const emptyState = (
    <div className="flex items-center justify-center h-full min-h-[280px] p-6">
      <EmptyState
        icon={<Sparkles size={20} />}
        title={ru ? 'Ассистент интервью' : t.navInterview}
        description={
          live.isLoopbackActive
            ? (ru
              ? 'Слушаю собеседника и готовлю подсказки. Ваша речь остаётся в ленте как заметки.'
              : 'Auto-answer follows the interviewer. Your speech appears as notes.')
            : (ru
              ? 'Запустите сессию или откройте компактный виджет поверх звонка. Выберите нужную модель в правом верхнем углу.'
              : 'Start a session or pop out a floating widget over your call. Choose your model in the top right.')
        }
        action={
          !isRunning ? (
            <div className="flex items-center gap-2 flex-wrap justify-center">
              <button
                type="button"
                onClick={() => void handleStartSession(true)}
                className="flex items-center gap-2 h-8 px-3.5 rounded-lg text-xs font-medium bg-[var(--text)] text-[var(--bg)] hover:opacity-90 transition-opacity cursor-pointer"
              >
                <Play size={12} className="fill-current" />
                <span>{ru ? 'Начать со звуком звонка' : 'Start with call audio'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handlePopout()}
                className="flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium bg-transparent border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
              >
                <ExternalLink size={12} />
                <span>{ru ? 'Виджет' : 'Pop out'}</span>
              </button>
            </div>
          ) : undefined
        }
        className="w-full max-w-md bg-transparent border-none shadow-none"
      />
    </div>
  );

  return (
    <div
      data-testid="interview-view"
      className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Row 1: Calm Flagship Navigation + Model Picker + Window Actions */}
      <header className="border-b border-[var(--border)] bg-[var(--bg)] shrink-0">
        <div className="flex items-center justify-between gap-3 px-4 h-11">
          <nav aria-label={t.navInterview} className="flex items-center gap-1 min-w-0">
            {PRIMARY_TABS.map((tab) => {
              const active = activeTab === tab;
              return (
                <button
                  key={tab}
                  type="button"
                  disabled={tab === 'practice' && isRunning}
                  title={tab === 'practice' && isRunning ? t.interviewStop : undefined}
                  onClick={() => setActiveTab(tab)}
                  aria-pressed={active}
                  className={`h-7 px-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap ${
                    active
                      ? 'bg-[var(--surface-active)] text-[var(--text)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
                  }`}
                >
                  {tabLabel(tab)}
                </button>
              );
            })}

            {/* Secondary sections tucked into a calm More menu */}
            <div className="relative" ref={moreTabsRef}>
              <button
                type="button"
                aria-expanded={showMoreTabs}
                onClick={() => setShowMoreTabs((prev) => !prev)}
                className={`flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  isSecondaryActive || showMoreTabs
                    ? 'bg-[var(--surface-active)] text-[var(--text)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
                }`}
              >
                <span>{isSecondaryActive ? tabLabel(activeTab) : (ru ? 'Ещё' : 'More')}</span>
                <ChevronDown size={11} className="opacity-70" />
              </button>
              {showMoreTabs && (
                <div
                  style={{ backgroundColor: '#121318' }}
                  className="absolute left-0 top-full mt-1 w-40 p-1 rounded-xl border border-[var(--border-strong)] shadow-2xl z-[120]"
                >
                  {SECONDARY_TABS.map((tab) => {
                    const active = activeTab === tab;
                    return (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => {
                          setActiveTab(tab);
                          setShowMoreTabs(false);
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--surface-active)] text-[var(--text)] font-medium'
                            : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
                        }`}
                      >
                        {tabLabel(tab)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </nav>

          {/* Right cluster: Model Picker + Invisible + Pop-out */}
          <div className="flex items-center gap-1.5 shrink-0">
            <InterviewModelPicker ru={ru} />

            <button
              type="button"
              data-testid="interview-stealth-btn"
              aria-pressed={isStealth}
              onClick={() => void setStealth(!isStealth)}
              title={
                isStealth
                  ? (ru
                    ? 'Невидимка ВКЛ: скрыто от скриншотов, показа экрана, панели задач и трея. Ctrl+\\ — показать/скрыть.'
                    : 'Invisible ON: hidden from screenshots, screen share, taskbar & tray. Ctrl+\\ to toggle.')
                  : (ru
                    ? 'Режим невидимки: скрыть от записи экрана, скриншотов, панели задач и трея'
                    : 'Invisible mode: hide from screen share, capture, taskbar & tray')
              }
              className={`flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                isStealth
                  ? 'bg-[var(--surface-active)] text-[var(--text)] border-[var(--border-strong)]'
                  : 'bg-transparent text-[var(--text-muted)] border-transparent hover:text-[var(--text)] hover:bg-[var(--surface)]'
              }`}
            >
              {isStealth ? <EyeOff size={13} className="text-emerald-400" /> : <Eye size={13} />}
              <span className="hidden md:inline">{ru ? 'Невидимка' : 'Invisible'}</span>
            </button>

            <button
              type="button"
              data-testid="open-pill-btn"
              onClick={() => void handlePopout()}
              title={ru ? 'Открыть компактный виджет поверх созвона (Ctrl+\\)' : 'Pop out floating widget (Ctrl+\\)'}
              aria-label={t.interviewOpenPill}
              className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium bg-transparent text-[var(--text-muted)] border border-[var(--border)] hover:text-[var(--text)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
            >
              <ExternalLink size={12} />
              <span>{ru ? 'Виджет' : 'Pop out'}</span>
            </button>
          </div>
        </div>

        {/* Row 2 (Live tab only): Quiet monochrome session controls */}
        {activeTab === 'live' && (
          <div className="flex items-center justify-between gap-2 px-4 h-10 border-t border-[var(--border-subtle)] bg-[var(--bg)] flex-wrap">
            {/* Left: Start / Stop + minimal live status */}
            <div className="flex items-center gap-2.5">
              {isRunning ? (
                <button
                  type="button"
                  onClick={handleStopSession}
                  className="flex items-center gap-1.5 h-7 px-3 rounded-lg text-xs font-medium border border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger-text)] hover:border-[var(--danger)] transition-colors cursor-pointer"
                >
                  <Square size={10} className="fill-current" />
                  <span>{t.interviewStop}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStartSession(false)}
                  className="flex items-center gap-1.5 h-7 px-3 rounded-lg text-xs font-medium bg-[var(--text)] text-[var(--bg)] hover:opacity-90 transition-opacity cursor-pointer"
                >
                  <Play size={10} className="fill-current" />
                  <span>{t.interviewStart}</span>
                </button>
              )}

              <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                {status === 'listening' && (
                  <span className="flex items-center gap-1.5 text-[var(--text)]">
                    <span className="relative flex h-1.5 w-1.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400" />
                    </span>
                    <span>{t.interviewStatusListening}</span>
                  </span>
                )}
                {status === 'answering' && (
                  <span className="flex items-center gap-1.5 text-[var(--text)]">
                    <Loader2 size={11} className="animate-spin" />
                    <span>{t.interviewStatusAnswering}</span>
                  </span>
                )}
                {status === 'idle' && (
                  <span className="flex items-center gap-1.5">
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--text-faint)]" />
                    <span>{t.interviewStatusIdle}</span>
                  </span>
                )}
                {status === 'error' && (
                  <span className="flex items-center gap-1.5 text-[var(--danger-text)]">
                    <AlertCircle size={11} />
                    <span>{t.interviewError}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Right: Minimal monochrome toggles */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="interview-loopback-btn"
                aria-pressed={live.isLoopbackActive}
                aria-label={t.interviewLoopbackAria || t.loopback_aria || (ru ? 'Системный звук' : 'System audio')}
                title={
                  live.isLoopbackActive
                    ? (t.interviewLoopbackOn || t.loopback_on)
                    : (ru ? 'Включить захват звука собеседника' : 'Capture interviewer system audio')
                }
                onClick={handleLoopbackClick}
                disabled={!isTauri()}
                className={`flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  live.isLoopbackActive
                    ? 'bg-[var(--surface-active)] text-[var(--text)] border-[var(--border-strong)]'
                    : 'bg-transparent text-[var(--text-muted)] border-transparent hover:text-[var(--text)] hover:bg-[var(--surface)]'
                }`}
              >
                {live.isLoopbackActive && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                <Volume2 size={12} />
                <span>{ru ? 'Звук звонка' : 'Call audio'}</span>
              </button>

              <button
                type="button"
                data-testid="interview-auto-ask-btn"
                aria-pressed={autoAsk}
                aria-label={t.interviewAutoAskAria || t.autoAsk_aria || (ru ? 'Автоответ' : 'Auto-answer')}
                title={autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}
                onClick={live.toggleAutoAsk}
                className={`flex items-center gap-1 h-7 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  autoAsk
                    ? 'bg-[var(--surface-active)] text-[var(--text)] border-[var(--border-strong)]'
                    : 'bg-transparent text-[var(--text-muted)] border-transparent hover:text-[var(--text)] hover:bg-[var(--surface)]'
                }`}
              >
                <Zap size={11} className={autoAsk ? 'fill-current' : ''} />
                <span>{ru ? 'Авто' : 'Auto'}</span>
              </button>

              <div
                data-testid="mode-switch"
                role="radiogroup"
                aria-label={t.thought_toggle || (ru ? 'Режим ответа' : 'Answer mode')}
                className="flex items-center p-0.5 rounded-lg bg-[var(--surface)] border border-[var(--border)]"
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
                      className={`h-6 px-2 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--text)] text-[var(--bg)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <div className="relative" ref={optionsMenuRef}>
                <button
                  type="button"
                  data-testid="interview-options-btn"
                  aria-expanded={showOptionsMenu}
                  onClick={() => setShowOptionsMenu((prev) => !prev)}
                  title={ru ? 'Параметры сессии' : 'Session options'}
                  className={`inline-flex items-center justify-center w-7 h-7 rounded-lg transition-colors cursor-pointer ${
                    showOptionsMenu || autoTranslate || scenario !== 'interview'
                      ? 'bg-[var(--surface-active)] text-[var(--text)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
                  }`}
                >
                  <SlidersHorizontal size={13} />
                </button>

                {showOptionsMenu && (
                  <div
                    data-testid="interview-options-popover"
                    style={{ backgroundColor: '#121318' }}
                    className="absolute right-0 top-full mt-1.5 w-64 p-3 rounded-xl border border-[var(--border-strong)] shadow-2xl z-[120] space-y-3"
                  >
                    <div className="space-y-1.5">
                      <span className="text-[11px] font-medium text-[var(--text-muted)] block">
                        {ru ? 'Сценарий' : 'Scenario'}
                      </span>
                      <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[var(--surface)] border border-[var(--border)]">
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
                              className={`h-7 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[var(--text)] text-[var(--bg)]'
                                  : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text)]">
                        <Languages size={13} className="text-[var(--text-muted)]" />
                        <span>{ru ? 'Автоперевод' : 'Auto-translate'}</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={autoTranslate}
                        data-testid="interview-autotranslate-switch"
                        onClick={() => setAutoTranslate(!autoTranslate)}
                        className={`w-8 h-4.5 rounded-full transition-colors relative cursor-pointer ${
                          autoTranslate ? 'bg-[var(--text)]' : 'bg-[var(--surface)] border border-[var(--border)]'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full transition-transform ${
                            autoTranslate ? 'translate-x-3.5 bg-[var(--bg)]' : 'translate-x-0 bg-[var(--text-muted)]'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                      <div className="flex items-center gap-1.5 text-xs text-[var(--text)]">
                        <Globe size={13} className={live.factCheckEnabled ? 'text-emerald-400' : 'text-[var(--text-muted)]'} />
                        <span>{ru ? 'Веб-фактчек' : 'Web fact-check'}</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={live.factCheckEnabled}
                        data-testid="interview-factcheck-btn"
                        onClick={live.toggleFactCheck}
                        className={`w-8 h-4.5 rounded-full transition-colors relative cursor-pointer ${
                          live.factCheckEnabled ? 'bg-[var(--text)]' : 'bg-[var(--surface)] border border-[var(--border)]'
                        }`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full transition-transform ${
                            live.factCheckEnabled ? 'translate-x-3.5 bg-[var(--bg)]' : 'translate-x-0 bg-[var(--text-muted)]'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1">
                      <button
                        type="button"
                        onClick={() => { setActiveTab('prompts'); setShowOptionsMenu(false); }}
                        className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.06] cursor-pointer"
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <FileText size={11} />
                          <span>{ctxMeta.promptName || (ru ? 'Шаблон: базовый' : 'Template: default')}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setActiveTab('context'); setShowOptionsMenu(false); }}
                        className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.06] cursor-pointer"
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <Briefcase size={11} className={ctxMeta.docsCount > 0 ? 'text-emerald-400' : ''} />
                          <span>{ctxMeta.jobName || (ru ? 'Резюме и вакансия' : 'Resume & vacancy')}</span>
                        </span>
                        {ctxMeta.docsCount > 0 && <span className="font-mono text-[10px]">{ctxMeta.docsCount}</span>}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setActiveTab('learn'); setShowOptionsMenu(false); }}
                        className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/[0.06] cursor-pointer"
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <Brain size={11} className={ctxMeta.rulesCount > 0 ? 'text-emerald-400' : ''} />
                          <span>{ru ? 'Самообучение' : 'Learned rules'}</span>
                        </span>
                        <span className="font-mono text-[10px]">{ctxMeta.rulesCount}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={live.handleClearFeed}
                  title={t.interviewClear}
                  aria-label={t.interviewClear}
                  className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-[var(--text-muted)] hover:text-[var(--danger-text)] hover:bg-[var(--surface)] transition-colors cursor-pointer"
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* Subtle monochrome status strip when Invisible mode is active */}
      {isStealth && (
        <div
          data-testid="stealth-active-banner"
          className="flex items-center justify-between gap-3 px-4 py-1.5 bg-[var(--surface)] border-b border-[var(--border)] text-[var(--text-muted)] text-[11px] shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
            <span className="truncate">
              {ru
                ? 'Невидимка активна: скрыто от скриншотов, показа экрана, панели задач и трея · Ctrl+\\ — переключить'
                : 'Invisible active: hidden from screenshots, screen share, taskbar & tray · Ctrl+\\ toggles widget'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void setStealth(false)}
            className="text-[11px] font-medium text-[var(--text)] hover:underline cursor-pointer shrink-0"
          >
            {ru ? 'Выключить' : 'Turn off'}
          </button>
        </div>
      )}

      {activeTab === 'practice' && <PracticeInterview lang={ru ? 'ru' : 'en'} />}
      {activeTab === 'history' && <HistoryPanel />}
      {activeTab === 'prompts' && <PromptsPanel />}
      {activeTab === 'context' && <ContextPanel />}
      {activeTab === 'learn' && <RulesPanel />}
      {activeTab === 'setup' && <SetupPanel />}

      {activeTab === 'live' && (
        <>
          {errorMessage && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 px-4 py-2 bg-[var(--danger-soft)] border-b border-[var(--danger-border)] text-[var(--danger-text)] text-xs shrink-0"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertCircle size={13} className="shrink-0" />
                <span className="truncate" title={errorMessage}>{errorMessage}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('setup')}
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[var(--surface)] text-[var(--text)] border border-[var(--border)] transition-colors cursor-pointer"
                >
                  {ru ? 'Настройки' : 'Setup'}
                </button>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  aria-label={t.overlayClose || (ru ? 'Закрыть' : 'Close')}
                  className="p-1 rounded-md hover:bg-[var(--danger-soft)] transition-colors cursor-pointer"
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 flex flex-col min-h-0 w-full max-w-3xl mx-auto">
            <InterviewFeed
              live={live}
              lang={ru ? 'ru' : 'en'}
              variant="main"
              feedEndRef={feedEndRef}
              emptyState={emptyState}
            />
          </div>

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
