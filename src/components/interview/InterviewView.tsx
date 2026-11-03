// src/components/interview/InterviewView.tsx
// Pure TEMPO interview view with real STT subscription, pure assembler, and streaming AI.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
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
import { buildPrompt, streamAnswer } from '../../services/interview/answers';
import {
  getDefaultPrompt,
  getEnabledDocs,
  getEnabledRules,
  saveRule,
} from '../../services/interview/history';
import { HistoryPanel } from './HistoryPanel';
import { PromptsPanel } from './PromptsPanel';
import { ContextPanel } from './ContextPanel';
import { RulesPanel } from './RulesPanel';
import { TurnBubble } from './TurnBubble';
export interface InterviewTurn {
  id: string;
  role: TurnRole;
  text: string;
  timestamp: number;
}

export type InterviewStatus = 'idle' | 'listening' | 'answering' | 'error';
export type InterviewTab = 'live' | 'history' | 'prompts' | 'context' | 'learn';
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

  // Ensure STT dictation is stopped on unmount so no mic session leaks on tab switch
  useEffect(() => {
    return () => {
      void stopDictation().catch(() => {});
    };
  }, []);
  const [status, setStatus] = useState<InterviewStatus>('idle');
  const [scenario, setScenario] = useState<Scenario>('interview');
  const [turns, setTurns] = useState<InterviewTurn[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [isNoteMode, setIsNoteMode] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const assemblerRef = useRef<InterviewAssembler | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const turnsRef = useRef<InterviewTurn[]>(turns);

  useEffect(() => {
    turnsRef.current = turns;
  });

  // Auto-scroll feed on new content
  const scrollToBottom = useCallback(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [turns, streamingText, scrollToBottom]);

  // Handle question emission from speech or manual input
  const processQuestion = useCallback(
    async (questionText: string) => {
      const q = questionText.trim();
      if (!q) return;

      const qTurn: InterviewTurn = {
        id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        role: 'question',
        text: q,
        timestamp: Date.now(),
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
        const prompt = buildPrompt({
          scenario,
          base: basePrompt,
          history: turnsRef.current,
          question: q,
          lang,
          context: contextDocs,
          rules,
        });
        let accumulatedAnswer = '';
        const finalAnswer = await streamAnswer(prompt, (token) => {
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
          }
        }
        setStreamingText(null);
        setStatus(isRunningRef.current ? 'listening' : 'idle');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMessage(msg);
        setStreamingText(null);
        setStatus('error');
      }
    },
    [scenario, lang],
  );
  const scenarioRef = useRef<Scenario>(scenario);
  const processQuestionRef = useRef(processQuestion);

  useEffect(() => {
    scenarioRef.current = scenario;
    processQuestionRef.current = processQuestion;
  });

  // Initialize assembler once
  useEffect(() => {
    const assembler = new InterviewAssembler({
      scenario: scenarioRef.current,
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


  // Subscribe to real STT finals path
  useEffect(() => {
    if (!isRunning) return;

    const unlisten = onSttEvent((e) => {
      if (e.type === 'dictation-stopped') {
        if (e.result?.text) {
          assemblerRef.current?.pushFinal(e.result.text);
        }
        if (isRunningRef.current) {
          void startDictation('insert').catch(() => {});
        }
      } else if (e.type === 'speech-error') {
        if (e.code !== 'no_speech') {
          setErrorMessage(e.message || e.code);
        }
      }
    });

    return () => {
      unlisten();
    };
  }, [isRunning]);

  // Start / Stop session lifecycle
  const handleStartSession = async () => {
    setErrorMessage(null);
    isRunningRef.current = true;
    setIsRunning(true);
    setStatus('listening');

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
        setInputText('');
        void processQuestion(text);
      }
      return;
    }

    // If input is empty, manual trigger flushes speech assembler
    const buffered = assemblerRef.current?.flush();
    if (!buffered && isRunning) {
      void stopDictation().then(() => startDictation('insert')).catch(() => {});
    }
  };

  const handleClearFeed = () => {
    setTurns([]);
    setStreamingText(null);
    setErrorMessage(null);
    assemblerRef.current?.clearBuffer();
  };
  const handleCaptureRule = useCallback(async (text: string) => {
    if (isTauri()) {
      await saveRule(invoke, text, 'answer');
      cachedRulesRef.current = undefined;
    }
  }, []);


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
            {(['live', 'history', 'prompts', 'context', 'learn'] as const).map((tab) => {
              const label =
                tab === 'live'
                  ? t.interviewTabLive
                  : tab === 'history'
                  ? t.interviewTabHistory
                  : tab === 'prompts'
                  ? t.interviewTabPrompts
                  : tab === 'context'
                  ? t.interviewTabContext
                  : t.interviewTabLearn;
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
        {turns.map((turn) => (
          <TurnBubble
            key={turn.id}
            role={turn.role}
            text={turn.text}
            onCaptureRule={handleCaptureRule}
          />
        ))}

        {/* In-flight streaming answer turn */}
        {streamingText !== null && (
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
