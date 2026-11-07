// src/components/interview/InterviewView.tsx
// Pure TEMPO interview view with real STT subscription, pure assembler, and streaming AI.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Play,
  Square,
  Send,
  StickyNote,
  Trash2,
  AlertCircle,
  Sparkles,
  Bot,
  Loader2,
  X,
  AppWindow,
  Volume2,
  Zap,
  Check,
  BookmarkPlus,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { onSttEvent } from '../../services/sttEvents';
import { startDictation, stopDictation } from '../../services/stt';
import {
  InterviewAssembler,
  type Scenario,
  type TurnRole,
} from '../../services/interview/session';
import { buildPrompt, streamAnswer, extractRuleCandidate, sanitizeErrorMessage } from '../../services/interview/answers';
import { RatingButtons } from './RatingButtons';
import { RuleBanner } from './RuleBanner';
import {
  BehaviorWatchSession,
  getSuggestedRuleText,
} from '../../services/interview/behaviorWatch';
import { shouldHold } from '../../services/interview/turnGate';
import { pickFiller, type FillerLang } from '../../services/interview/fillers';
import type { LoopbackEvent } from '../../services/interview/dualStream';
import {
  getDefaultPrompt,
  getEnabledDocs,
  getEnabledRules,
  saveRule,
  memorySearch,
  memoryIndex,
} from '../../services/interview/history';
import { HistoryPanel } from './HistoryPanel';
import { PromptsPanel } from './PromptsPanel';
import { ContextPanel } from './ContextPanel';
import { RulesPanel } from './RulesPanel';
import { TurnBubble } from './TurnBubble';
import { SetupPanel } from './SetupPanel';
import type { LengthPreset } from '../../services/interview/answers';
import {
  getAnswerMode,
  setAnswerMode,
  subscribeAnswerMode,
  type AnswerMode,
} from '../../services/interview/answerMode';
import {
  getPillMode,
  pillModeState,
  switchMode,
  type PillMode,
} from '../../services/interview/pillMode';
import { splitThought } from '../../services/interview/livecode';
import { ThoughtTrace } from './ThoughtTrace';
import { LivecodeBlock } from './LivecodeBlock';
import { SubtitleRow } from './SubtitleRow';

export interface InterviewTurn {
  id: string;
  role: TurnRole;
  text: string;
  timestamp: number;
  stream?: 'me' | 'them';
}

export type InterviewStatus = 'idle' | 'listening' | 'answering' | 'error';
export type InterviewTab = 'live' | 'history' | 'prompts' | 'context' | 'learn' | 'setup';
export function InterviewView(): React.ReactElement {
  const t = I18nService.t();
  const lang = I18nService.getLang();

  const [activeTab, setActiveTab] = useState<InterviewTab>('live');
  const cachedPromptBaseRef = useRef<string | null | undefined>(undefined);
  const cachedContextDocsRef = useRef<string[] | undefined>(undefined);
  const cachedRulesRef = useRef<string[] | undefined>(undefined);
  const [isRunning, setIsRunning] = useState(false);
  const isRunningRef = useRef(isRunning);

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
  const [status, setStatus] = useState<InterviewStatus>('idle');
  const [activeMode, setActiveMode] = useState<AnswerMode>(getAnswerMode);
  const [capturedAnswerIds, setCapturedAnswerIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    return subscribeAnswerMode((m) => {
      setActiveMode(m);
    });
  }, []);
  const [scenario, setScenario] = useState<Scenario>('interview');
  const [turns, setTurns] = useState<InterviewTurn[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [isNoteMode, setIsNoteMode] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoAsk, setAutoAsk] = useState<boolean>(true);
  const [pillMode, setPillMode] = useState<PillMode>(() => pillModeState.mode);

  useEffect(() => {
    return pillModeState.subscribe((m) => {
      setPillMode(m);
    });
  }, []);

  const isLoopbackActive = pillMode === 'meeting';
  const [gatedQuestion, setGatedQuestion] = useState<string | null>(null);
  const [fillerText, setFillerText] = useState<string | null>(null);
  const currentStreamRef = useRef<'me' | 'them'>('me');
  const [ruleCandidate, setRuleCandidate] = useState<string | null>(null);
  const [watchPrompt, setWatchPrompt] = useState<'shorten' | 'elaborate' | null>(null);
  const behaviorWatcherRef = useRef<BehaviorWatchSession>(new BehaviorWatchSession(3));

  const handleRuleSaved = useCallback(async () => {
    if (isTauri()) {
      try {
        const r = await getEnabledRules(invoke);
        cachedRulesRef.current = r.map((rule) => rule.text);
      } catch {
        // ignore
      }
    }
  }, []);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const assemblerRef = useRef<InterviewAssembler | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const turnsRef = useRef<InterviewTurn[]>(turns);

  useEffect(() => {
    turnsRef.current = turns;
  });

  // Auto-scroll feed on new content
  const scrollToBottom = useCallback(() => {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('tempo_interview_autoscroll') === 'false') {
      return;
    }
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [turns, streamingText, scrollToBottom]);

  // Handle question emission from speech or manual input
  const processQuestion = useCallback(
    async (questionText: string, force = false, stream?: 'me' | 'them') => {
      const q = questionText.trim();
      if (!q) return;
      const candidate = extractRuleCandidate(q);
      if (candidate) {
        setRuleCandidate(candidate);
      }
      const verbalSignal = behaviorWatcherRef.current.evaluateQuestion(q);
      if (verbalSignal) {
        setWatchPrompt(verbalSignal);
      }


      // Turn-gate: if speech ended on an unfinished marker and not forced, hold for continuation
      if (!force && shouldHold(q)) {
        setGatedQuestion(q);
        return;
      }
      setGatedQuestion(null);

      const turnStream = stream ?? currentStreamRef.current ?? 'me';
      const qTurn: InterviewTurn = {
        id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        role: 'question',
        text: q,
        timestamp: Date.now(),
        stream: turnStream,
      };

      setTurns((prev) => [...prev, qTurn]);

      if (isTauri() && activeSessionRef.current) {
        void invoke('interview_append_turn', {
          sessionId: activeSessionRef.current,
          role: 'question',
          text: q,
        }).catch(() => {});
      }

      setStatus('answering');
      setStreamingText('');

      // Filler visible from question until first answer token
      const fillerLang: FillerLang = lang === 'ru' ? 'ru' : 'en';
      const filler = pickFiller(fillerLang);
      setFillerText(filler);
      let basePrompt = cachedPromptBaseRef.current;
      if (basePrompt === undefined) {
        if (isTauri()) {
          try {
            const def = await getDefaultPrompt(invoke);
            basePrompt = def ? def.body : null;
          } catch {
            basePrompt = null;
          }
        } else {
          basePrompt = null;
        }
        cachedPromptBaseRef.current = basePrompt;
      }
      let contextDocs = cachedContextDocsRef.current;
      if (contextDocs === undefined) {
        if (isTauri()) {
          try {
            const docs = await getEnabledDocs(invoke);
            contextDocs = docs.map((d) => d.body);
          } catch {
            contextDocs = [];
          }
        } else {
          contextDocs = [];
        }
        cachedContextDocsRef.current = contextDocs;
      }
      let rules = cachedRulesRef.current;
      if (rules === undefined) {
        if (isTauri()) {
          try {
            const r = await getEnabledRules(invoke);
            rules = r.map((rule) => rule.text);
          } catch {
            rules = [];
          }
        } else {
          rules = [];
        }
        cachedRulesRef.current = rules;
      }

      try {
        const lengthPreset =
          typeof localStorage !== 'undefined'
            ? ((localStorage.getItem('tempo_interview_resp_len') as LengthPreset) || 'auto')
            : 'auto';
        const outputLangPref =
          typeof localStorage !== 'undefined'
            ? localStorage.getItem('tempo_interview_output_lang')
            : null;
        const targetLang: 'ru' | 'en' =
          outputLangPref === 'ru' || outputLangPref === 'en' ? outputLangPref : lang;
        const hits = isTauri() ? await memorySearch(invoke, q, 3).catch(() => []) : [];
        const memorySnippets = hits.map((h) => h.snippet);

        const prompt = buildPrompt({
          scenario,
          mode: getAnswerMode(),
          base: basePrompt,
          history: turnsRef.current,
          question: q,
          lang: targetLang,
          context: contextDocs,
          rules,
          lengthPreset,
          memory: memorySnippets,
        });
        let accumulatedAnswer = '';
        let isFirstToken = true;
        const finalAnswer = await streamAnswer(prompt, (token) => {
          if (isFirstToken) {
            isFirstToken = false;
            setFillerText(null);
          }
          accumulatedAnswer += token;
          setStreamingText(accumulatedAnswer);
        });

        const ansText = (finalAnswer || accumulatedAnswer).trim();
        if (ansText) {
          const aTurn: InterviewTurn = {
            id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            role: 'answer',
            text: ansText,
            timestamp: Date.now(),
          };
          setTurns((prev) => [...prev, aTurn]);

          if (isTauri() && activeSessionRef.current) {
            void invoke('interview_append_turn', {
              sessionId: activeSessionRef.current,
              role: 'answer',
              text: ansText,
            }).catch(() => {});

            void memoryIndex(invoke, activeSessionRef.current, `Q: ${q}\nA: ${ansText}`).catch(() => {});
          }
        }
        setStreamingText(null);
        setFillerText(null);
        setStatus(isRunningRef.current ? 'listening' : 'idle');
      } catch (err: unknown) {
        setFillerText(null);
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(sanitizeErrorMessage(msg));
        setStreamingText(null);
        setStatus('error');
      }
    },
    [scenario, lang],
  );
  const scenarioRef = useRef<Scenario>(scenario);
  const processQuestionRef = useRef(processQuestion);
  const autoAskRef = useRef(autoAsk);

  useEffect(() => {
    scenarioRef.current = scenario;
    processQuestionRef.current = processQuestion;
    autoAskRef.current = autoAsk;
  });

  // Initialize assembler once
  useEffect(() => {
    const assembler = new InterviewAssembler({
      scenario: scenarioRef.current,
      autoAsk: autoAskRef.current,
      onQuestion: (q) => {
        void processQuestionRef.current(q);
      },
    });
    assemblerRef.current = assembler;

    return () => {
      assembler.destroy();
      assemblerRef.current = null;
    };
  }, []);

  // Sync scenario changes to assembler
  useEffect(() => {
    assemblerRef.current?.setScenario(scenario);
  }, [scenario]);

  // Sync autoAsk toggle to assembler
  useEffect(() => {
    assemblerRef.current?.setAutoAsk(autoAsk);
  }, [autoAsk]);


  // Subscribe to real STT finals path
  useEffect(() => {
    if (!isRunning) return;

    const unlisten = onSttEvent((e) => {
      if (e.type === 'dictation-stopped') {
        if (e.result?.text) {
          currentStreamRef.current = 'me';
          assemblerRef.current?.pushFinal(e.result.text);
        }
        if (isRunningRef.current) {
          void startDictation('insert').catch(() => {});
        }
      } else if (e.type === 'speech-error') {
        if (e.code !== 'no_speech') {
          setErrorMessage(sanitizeErrorMessage(e.message || e.code));
        }
      }
    });

    return () => {
      unlisten();
    };
  }, [isRunning]);

  // Subscribe to loopback and dual-stream events while running
  useEffect(() => {
    if (!isRunning || !isTauri()) return;

    let unlisten: (() => void) | undefined;
    listen<LoopbackEvent>('interview://stream', (event) => {
      const payload = event.payload;
      if (!payload || !payload.text) return;
      const isFinal = Boolean(
        payload.is_final || ('final' in payload && payload.final),
      );
      if (!isFinal) return;

      const text = payload.text.trim();
      if (!text) return;

      currentStreamRef.current = payload.stream === 'me' ? 'me' : 'them';
      assemblerRef.current?.pushFinal(text);
    }).then((unsub) => {
      unlisten = unsub;
    }).catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [isRunning]);

  // Loopback start/stop toggle uses single truth pillMode store
  const toggleLoopback = useCallback(async () => {
    await switchMode(isLoopbackActive ? 'dictation' : 'meeting');
  }, [isLoopbackActive]);

  useEffect(() => {
    const handleToggle = () => {
      void toggleLoopback();
    };
    window.addEventListener('pill://loopback-toggle', handleToggle);
    return () => {
      window.removeEventListener('pill://loopback-toggle', handleToggle);
    };
  }, [toggleLoopback]);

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
        const localSid = `session_${Date.now()}`;
        activeSessionRef.current = localSid;
      }
    }
    // Cache default prompt for this session
    cachedPromptBaseRef.current = undefined;
    if (isTauri()) {
      try {
        const def = await getDefaultPrompt(invoke);
        cachedPromptBaseRef.current = def ? def.body : null;
      } catch {
        cachedPromptBaseRef.current = null;
      }
    } else {
      cachedPromptBaseRef.current = null;
    }
    // Cache enabled context docs for this session
    cachedContextDocsRef.current = undefined;
    if (isTauri()) {
      try {
        const docs = await getEnabledDocs(invoke);
        cachedContextDocsRef.current = docs.map((d) => d.body);
      } catch {
        cachedContextDocsRef.current = [];
      }
    } else {
      cachedContextDocsRef.current = [];
    }
    // Cache enabled rules for this session
    cachedRulesRef.current = undefined;
    if (isTauri()) {
      try {
        const r = await getEnabledRules(invoke);
        cachedRulesRef.current = r.map((rule) => rule.text);
      } catch {
        cachedRulesRef.current = [];
      }
    } else {
      cachedRulesRef.current = [];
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
    cachedPromptBaseRef.current = undefined;
    cachedContextDocsRef.current = undefined;
    assemblerRef.current?.flush();

    if (isTauri()) {
      void invoke('interview_set_session_active', { active: false }).catch(() => {});
    }

    if (isLoopbackActive) {
      void switchMode('dictation');
    }

    try {
      await stopDictation();
    } catch {
      // Ignore
    }
  };
  // Manual trigger / send
  const handleManualAction = () => {
    if (inputText.trim()) {
      if (isNoteMode) {
        // Add note bubble
        const noteTurn: InterviewTurn = {
          id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role: 'note',
          text: inputText.trim(),
          timestamp: Date.now(),
        };
        setTurns((prev) => [...prev, noteTurn]);
        if (isTauri() && activeSessionRef.current) {
          void invoke('interview_append_turn', {
            sessionId: activeSessionRef.current,
            role: 'note',
            text: inputText.trim(),
          }).catch(() => {});
        }
        setInputText('');
      } else {
        const text = inputText.trim();
        const watchSignal = behaviorWatcherRef.current.recordManualAnswer(text);
        if (watchSignal) {
          setWatchPrompt(watchSignal);
        }
        setInputText('');
        void processQuestion(text, true);
      }
    }

    // If turn-gate banner is waiting, manual action forces answering
    if (gatedQuestion) {
      const q = gatedQuestion;
      setGatedQuestion(null);
      void processQuestion(q, true);
      return;
    }

    // If input is empty, manual trigger flushes speech assembler (monologue buffer when autoAsk is off)
    if (assemblerRef.current) {
      const buffered = autoAsk
        ? assemblerRef.current.flush()
        : assemblerRef.current.flushMonologue();
      if (!buffered && isRunning) {
        void stopDictation().then(() => startDictation('insert')).catch(() => {});
      }
    }
  };
  const handleClearFeed = () => {
    setTurns([]);
    setStreamingText(null);
    setErrorMessage(null);
    assemblerRef.current?.clearBuffer();
  };
  const handleCaptureRule = useCallback(async (text: string, turnId?: string) => {
    if (isTauri()) {
      await saveRule(invoke, text, 'answer');
      cachedRulesRef.current = undefined;
    }
    if (turnId) {
      setCapturedAnswerIds((prev) => ({ ...prev, [turnId]: true }));
    }
  }, []);

  const renderModeAnswer = (text: string, isStreaming = false) => {
    if (activeMode === 'thought') {
      const { spoken } = splitThought(text);
      return (
        <div className="flex justify-start">
          <div className="max-w-[85%] w-full space-y-2">
            <ThoughtTrace text={text} />
            {spoken ? (
              <div className="rounded-2xl p-4 bg-[var(--card)] border border-[var(--border)] text-[var(--text)] shadow-sm text-xs leading-relaxed whitespace-pre-wrap font-sans">
                {spoken}
                {isStreaming && (
                  <span className="inline-block w-1.5 h-3 ml-0.5 bg-[var(--accent)] animate-pulse" />
                )}
              </div>
            ) : isStreaming ? (
              <div className="flex items-center gap-1.5 text-[10px] text-amber-300">
                <Loader2 size={10} className="animate-spin" />
                <span>{t.interviewStatusAnswering || 'Генерация...'}</span>
              </div>
            ) : null}
          </div>
        </div>
      );
    }
    if (activeMode === 'livecode') {
      return (
        <div className="flex justify-start">
          <div className="max-w-[85%] w-full">
            <LivecodeBlock text={text} />
          </div>
        </div>
      );
    }
    return null;
  };


  return (
    <div
      data-testid="interview-view"
      className="flex flex-col h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Header bar: controls, scenarios, status */}
      <header className="flex items-center justify-between px-6 py-3 border-b border-[var(--border)] bg-[var(--card)]/50 backdrop-blur-sm shrink-0">
        <div className="flex items-center gap-3">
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

          {/* Start/Stop Button */}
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

          {/* Mode switch */}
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
                      ? 'bg-[var(--card)] text-[var(--text)] shadow-sm'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Auto-ask toggle */}
          <button
            type="button"
            data-testid="interview-auto-ask-btn"
            aria-pressed={autoAsk}
            aria-label={t.interviewAutoAskAria || t.autoAsk_aria || 'Auto-ask'}
            title={autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}
            onClick={() => {
              setAutoAsk((prev) => {
                const next = !prev;
                assemblerRef.current?.setAutoAsk(next);
                return next;
              });
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              autoAsk
                ? 'bg-[var(--accent)]/15 text-[var(--accent)] border-[var(--accent)]/30 shadow-sm'
                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            <Zap size={13} className={autoAsk ? 'fill-current' : ''} />
            <span>{autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}</span>
          </button>

          {/* Loopback toggle */}
          <button
            type="button"
            data-testid="interview-loopback-btn"
            aria-pressed={isLoopbackActive}
            aria-label={t.interviewLoopbackAria || t.loopback_aria || 'Loopback'}
            title={isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}
            onClick={() => void toggleLoopback()}
            disabled={!isTauri()}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              isLoopbackActive
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 shadow-sm'
                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            <Volume2 size={13} />
            <span>{isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}</span>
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
              onClick={handleClearFeed}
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

      {/* Main feed container */}
      <div
        role="log"
        aria-live="polite"
        className="flex-1 overflow-y-auto p-6 space-y-4"
      >
        {turns.length === 0 && !streamingText && (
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
        )}

        {/* Turn bubbles */}
        {/* Turn bubbles with stream tags */}
        {turns.map((turn) => (
          <div key={turn.id} className="relative group">
            {turn.stream && (
              <div className={`flex mb-1 ${turn.role === 'question' ? 'justify-end' : 'justify-start'}`}>
                <span
                  data-testid={`stream-tag-${turn.stream}`}
                  className={`text-[10px] font-mono uppercase px-1.5 py-0.2 rounded border ${
                    turn.stream === 'me'
                      ? 'text-indigo-300 bg-indigo-500/10 border-indigo-500/30'
                      : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                  }`}
                >
                  {turn.stream}
                </span>
              </div>
            )}
            {turn.role === 'question' && turn.stream === 'them' ? (
              <SubtitleRow
                text={turn.text}
                stream={turn.stream}
                lang={lang === 'ru' ? 'ru' : 'en'}
              />
            ) : turn.role === 'answer' && renderModeAnswer(turn.text) ? (
              renderModeAnswer(turn.text)
            ) : (
              <TurnBubble
                role={turn.role}
                text={turn.text}
                onCaptureRule={handleCaptureRule}
              />
            )}
            {turn.role === 'answer' && (
              <div className="flex items-center gap-2 justify-start pl-10 -mt-2 mb-2">
                <RatingButtons
                  turnId={turn.id}
                  turnText={turn.text}
                  invoker={isTauri() ? invoke : undefined}
                  onRuleSaved={handleRuleSaved}
                />
                <button
                  type="button"
                  onClick={() => void handleCaptureRule(turn.text, turn.id)}
                  disabled={Boolean(capturedAnswerIds[turn.id])}
                  aria-label={t.interviewLearnCapture || 'Сохранить как правило'}
                  title={t.interviewLearnCapture || 'Сохранить как правило'}
                  data-testid="answer-capture-btn"
                  className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-all cursor-pointer ${
                    capturedAnswerIds[turn.id]
                      ? 'text-purple-400 bg-purple-500/10'
                      : 'text-[var(--text-muted)] hover:text-purple-400 hover:bg-white/5'
                  }`}
                >
                  {capturedAnswerIds[turn.id] ? <Check size={11} /> : <BookmarkPlus size={11} />}
                  <span>{capturedAnswerIds[turn.id] ? (t.vocab_saved || 'Сохранено') : (t.interviewLearnCapture || 'В правила')}</span>
                </button>
              </div>
            )}
          </div>
        ))}

        {/* Rule-candidate banner */}
        {ruleCandidate && (
          <RuleBanner
            text={ruleCandidate}
            source="candidate"
            onApply={async () => {
              const toSave = ruleCandidate;
              setRuleCandidate(null);
              if (isTauri()) {
                try {
                  await saveRule(invoke, toSave, 'candidate');
                  await handleRuleSaved();
                } catch (err) {
                  console.error('Failed to save rule candidate', err);
                }
              }
            }}
            onDismiss={() => setRuleCandidate(null)}
          />
        )}

        {/* Behavior-watch banner */}
        {watchPrompt && (
          <RuleBanner
            text={getSuggestedRuleText(watchPrompt, lang)}
            source="behavior-watch"
            onApply={async (suggestedText) => {
              const dir = watchPrompt;
              setWatchPrompt(null);
              behaviorWatcherRef.current.dismiss(dir);
              if (isTauri()) {
                try {
                  await saveRule(invoke, suggestedText, 'candidate');
                  await handleRuleSaved();
                } catch (err) {
                  console.error('Failed to save behavior rule', err);
                }
              }
            }}
            onDismiss={() => {
              const dir = watchPrompt;
              setWatchPrompt(null);
              behaviorWatcherRef.current.dismiss(dir);
            }}
          />
        )}
        {/* Turn-gate banner: holds trailing conjunctions with force-answer button */}
        {gatedQuestion && (
          <div
            data-testid="turn-gate-banner"
            className="flex items-center justify-between p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs my-2"
          >
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
              <span>{t.turnGateWaiting || t.turnGate_waiting || 'Ждёт продолжения'}</span>
            </div>
            <button
              type="button"
              data-testid="turn-gate-force-btn"
              onClick={() => void processQuestion(gatedQuestion, true)}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 border border-amber-500/40 transition-colors cursor-pointer"
            >
              {t.turnGateForce || t.turnGate_force || 'Ответить всё равно'}
            </button>
          </div>
        )}

        {/* Filler row: visible from question until first answer token */}
        {fillerText && (
          <div
            data-testid="interview-filler-row"
            className="flex justify-start my-1"
          >
            <div className="max-w-[85%] rounded-2xl p-3 bg-[var(--card)] border border-[var(--border)] text-[var(--text-muted)] italic text-xs flex items-center gap-2 shadow-sm">
              <Bot size={12} className="shrink-0 text-amber-400 animate-pulse" />
              <span>{fillerText}</span>
            </div>
          </div>
        )}

        {/* In-flight streaming answer turn */}
        {streamingText !== null && (
          renderModeAnswer(streamingText, true) ?? (
            <div className="flex justify-start">
              <div className="max-w-[85%] rounded-2xl p-4 bg-[var(--card)] border border-[var(--border)] text-[var(--text)] shadow-sm animate-pulse-none">
                <div className="flex items-center gap-2 mb-1.5 text-[10px] font-semibold text-emerald-400">
                  <Bot size={12} />
                  <span>{t.interviewAnswer}</span>
                  <Loader2 size={10} className="animate-spin" />
                </div>
                <div className="text-xs leading-relaxed whitespace-pre-wrap font-sans">
                  {streamingText}
                  <span className="inline-block w-1.5 h-3 ml-0.5 bg-[var(--accent)] animate-pulse" />
                </div>
              </div>
            </div>
          )
        )}

        <div ref={feedEndRef} />
      </div>

      {/* Input & manual action dock */}
      <footer className="p-4 border-t border-[var(--border)] bg-[var(--card)]/40 backdrop-blur-sm shrink-0">
        <div className="flex items-center gap-2">
          {/* Note mode toggle */}
          <button
            onClick={() => setIsNoteMode((prev) => !prev)}
            title={t.interviewNote}
            aria-label={t.interviewNote}
            aria-pressed={isNoteMode}
            className={`p-2 rounded-xl text-xs font-medium border transition-colors ${
              isNoteMode
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                : 'bg-[var(--surface)] text-[var(--text-muted)] border-[var(--border)] hover:text-[var(--text)]'
            }`}
          >
            <StickyNote size={16} />
          </button>

          {/* Input field */}
          <input
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleManualAction();
              }
            }}
            placeholder={
              isNoteMode
                ? t.interviewNotePlaceholder
                : t.interviewPlaceholder
            }
            aria-label={
              isNoteMode
                ? t.interviewNotePlaceholder
                : t.interviewPlaceholder
            }
            className="flex-1 bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] px-3.5 py-2.5 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
          />

          {/* Action button: «Ответить» / Send */}
          <button
            onClick={handleManualAction}
            className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-white hover:opacity-90 transition-opacity shadow-sm"
          >
            <Send size={13} />
            <span>{isNoteMode ? t.interviewNote : t.interviewAnswer}</span>
          </button>
        </div>
      </footer>
        </>
      )}
    </div>
  );
}
