// src/components/interview/pill/PillPanel.tsx
// Docked resizable feed panel for the interview pill overlay.
// Reuses TurnBubble + scenario tabs + manual input.
// Note: duplicated small live feed markup from InterviewView for zero-risk isolation.

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Send,
  StickyNote,
  Trash2,
  AlertCircle,
  Sparkles,
  Bot,
  Loader2,
  X,
  GripHorizontal,
  Volume2,
  Zap,
  Check,
  BookmarkPlus,
  Copy,
} from 'lucide-react';
import { I18nService } from '../../../services/i18n';
import { isTauri } from '../../../services/platform';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  pillModeState,
  switchMode,
  appendDictationTranscript,
  type PillMode,
} from '../../../services/interview/pillMode';
import type { PillStatus } from './PillBar';
import { TurnBubble } from '../TurnBubble';
import {
  InterviewAssembler,
  type Scenario,
  type TurnRole,
} from '../../../services/interview/session';
import { buildPrompt, streamAnswer, extractRuleCandidate, sanitizeErrorMessage } from '../../../services/interview/answers';
import { RatingButtons } from '../RatingButtons';
import { RuleBanner } from '../RuleBanner';
import {
  BehaviorWatchSession,
  getSuggestedRuleText,
} from '../../../services/interview/behaviorWatch';
import {
  getDefaultPrompt,
  getEnabledDocs,
  getEnabledRules,
  saveRule,
  memorySearch,
  memoryIndex,
} from '../../../services/interview/history';
import { shouldHold } from '../../../services/interview/turnGate';
import { pickFiller, type FillerLang } from '../../../services/interview/fillers';
import type { LoopbackEvent } from '../../../services/interview/dualStream';
import { onSttEvent } from '../../../services/sttEvents';
import {
  getAnswerMode,
  setAnswerMode,
  subscribeAnswerMode,
  type AnswerMode,
} from '../../../services/interview/answerMode';
import { splitThought } from '../../../services/interview/livecode';
import { ThoughtTrace } from '../ThoughtTrace';
import { LivecodeBlock } from '../LivecodeBlock';
import { SubtitleRow } from '../SubtitleRow';

export interface InterviewTurn {
  id: string;
  role: TurnRole;
  text: string;
  timestamp: number;
  stream?: 'me' | 'them';
}

export interface PillPanelProps {
  mode?: PillMode;
  scenario?: Scenario;
  onScenarioChange?: (scenario: Scenario) => void;
  turns?: InterviewTurn[];
  onTurnsChange?: React.Dispatch<React.SetStateAction<InterviewTurn[]>>;
  streamingText?: string | null;
  onProcessQuestion?: (question: string, force?: boolean) => Promise<void>;
  onClearFeed?: () => void;
  opacity?: number;
  height?: number;
  onHeightChange?: (height: number) => void;
  onClose?: () => void;
  onStatusChange?: (status: PillStatus) => void;
  sessionId?: string;
}
export const PillPanel: React.FC<PillPanelProps> = ({
  mode: propMode,
  scenario: propScenario,
  onScenarioChange,
  turns: propTurns,
  onTurnsChange,
  streamingText: propStreamingText,
  onProcessQuestion,
  onClearFeed,
  opacity = 0.95,
  height = 360,
  onHeightChange,
  onClose,
  onStatusChange,
  sessionId,
}) => {
  const t = I18nService.t();
  const lang = I18nService.getLang();

  const [subscribedMode, setSubscribedMode] = useState<PillMode>(() => pillModeState.mode);
  const currentMode = propMode ?? subscribedMode;

  useEffect(() => {
    return pillModeState.subscribe((m) => {
      setSubscribedMode(m);
    });
  }, []);

  const [dictationText, setDictationText] = useState('');
  const [copiedDictation, setCopiedDictation] = useState(false);
  const [insertedFeedback, setInsertedFeedback] = useState(false);

  const handleClearDictation = useCallback(() => {
    setDictationText('');
  }, []);

  const handleCopyDictation = useCallback(async () => {
    const trimmed = dictationText.trim();
    if (!trimmed) return;
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopiedDictation(true);
      setTimeout(() => setCopiedDictation(false), 1500);
    } catch {
      // ignore clipboard error
    }
  }, [dictationText]);

  const handleInsertDictation = useCallback(async () => {
    const trimmed = dictationText.trim();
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
  }, [dictationText]);
  // Internal scenario and turns fallback if not managed by parent

  // Internal state fallback if not managed by parent
  const [internalScenario, setInternalScenario] = useState<Scenario>('interview');
  const scenario = propScenario ?? internalScenario;

  const [internalTurns, setInternalTurns] = useState<InterviewTurn[]>([]);
  const turns = propTurns ?? internalTurns;
  const setTurns = onTurnsChange ?? setInternalTurns;

  const [internalStreamingText, setInternalStreamingText] = useState<string | null>(null);
  const streamingText = propStreamingText !== undefined ? propStreamingText : internalStreamingText;

  const [inputText, setInputText] = useState('');
  const [isNoteMode, setIsNoteMode] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoAsk, setAutoAsk] = useState<boolean>(true);
  const isLoopbackActive = currentMode === 'meeting';
  const [gatedQuestion, setGatedQuestion] = useState<string | null>(null);
  const [fillerText, setFillerText] = useState<string | null>(null);
  const currentStreamRef = useRef<'me' | 'them'>('me');
  const [ruleCandidate, setRuleCandidate] = useState<string | null>(null);
  const [watchPrompt, setWatchPrompt] = useState<'shorten' | 'elaborate' | null>(null);
  const behaviorWatcherRef = useRef<BehaviorWatchSession>(new BehaviorWatchSession(3));

  const [activeMode, setActiveMode] = useState<AnswerMode>(getAnswerMode);
  const [capturedAnswerIds, setCapturedAnswerIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    return subscribeAnswerMode((m) => {
      setActiveMode(m);
    });
  }, []);
  const handleRuleSaved = useCallback(async () => {
    if (isTauri()) {
      try {
        await getEnabledRules(invoke);
      } catch {
        // ignore
      }
    }
  }, []);
  const assemblerRef = useRef<InterviewAssembler | null>(null);
  const turnsRef = useRef<InterviewTurn[]>(turns);

  useEffect(() => {
    turnsRef.current = turns;
  });

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isResizingRef = useRef(false);
  const startYRef = useRef(0);
  const startHeightRef = useRef(height);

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

  // Listen to pill://focus-input event
  useEffect(() => {
    const handleFocusInput = () => {
      inputRef.current?.focus();
    };
    window.addEventListener('pill://focus-input', handleFocusInput);
    return () => window.removeEventListener('pill://focus-input', handleFocusInput);
  }, []);

  // Internal question processor if parent does not provide one
  const handleProcessQuestion = useCallback(
    async (questionText: string, force = false, stream?: 'me' | 'them') => {
      if (onProcessQuestion) {
        return onProcessQuestion(questionText, force);
      }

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
      setInternalStreamingText('');

      // Instant conversational filler before first token
      const fillerLang: FillerLang = lang === 'ru' ? 'ru' : 'en';
      const filler = pickFiller(fillerLang);
      setFillerText(filler);
      try {
        let basePrompt: string | undefined;
        let contextDocs: string[] | undefined;
        let rules: string[] | undefined;

        if (isTauri()) {
          const invoker = invoke;
          const def = await getDefaultPrompt(invoker);
          basePrompt = def ? def.body : undefined;
          const docs = await getEnabledDocs(invoker);
          contextDocs = docs.map((d) => d.body);
          const rl = await getEnabledRules(invoker);
          rules = rl.map((r) => r.text);
        }

        const hits = isTauri() ? await memorySearch(invoke, q, 3).catch(() => []) : [];
        const memorySnippets = hits.map((h) => h.snippet);

        const historyTurns = turnsRef.current.map((t) => ({ role: t.role, text: t.text }));
        const promptInput = {
          scenario,
          mode: getAnswerMode(),
          base: basePrompt,
          history: historyTurns,
          question: q,
          lang: (lang === 'ru' ? 'ru' : 'en') as 'ru' | 'en',
          context: contextDocs,
          rules,
          memory: memorySnippets,
        };

        const built = buildPrompt(promptInput);
        let accumulated = '';
        let isFirstToken = true;
        if (onStatusChange) onStatusChange('answering');
        await streamAnswer(built, (token) => {
          if (isFirstToken) {
            isFirstToken = false;
            setFillerText(null);
          }
          accumulated += token;
          setInternalStreamingText(accumulated);
        });
        const aTurn: InterviewTurn = {
          id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role: 'answer',
          text: accumulated,
          timestamp: Date.now(),
        };

        setTurns((prev) => [...prev, aTurn]);

        if (isTauri() && sessionId) {
          void memoryIndex(invoke, sessionId, `Q: ${q}\nA: ${accumulated.trim()}`).catch(() => {});
        }
      } catch (err: unknown) {
        setFillerText(null);
        setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
      } finally {
        setFillerText(null);
        setInternalStreamingText(null);
        if (onStatusChange) onStatusChange('idle');
      }
    },
    [onProcessQuestion, scenario, lang, setTurns, onStatusChange, sessionId]
  );

  const processQuestionRef = useRef(handleProcessQuestion);
  const scenarioRef = useRef<Scenario>(scenario);
  const autoAskRef = useRef(autoAsk);

  useEffect(() => {
    processQuestionRef.current = handleProcessQuestion;
    scenarioRef.current = scenario;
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
      if (isTauri()) {
        void invoke('interview_set_session_active', { active: false }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    assemblerRef.current?.setScenario(scenario);
  }, [scenario]);

  useEffect(() => {
    assemblerRef.current?.setAutoAsk(autoAsk);
  }, [autoAsk]);

  // STT finals subscription
  useEffect(() => {
    const unlisten = onSttEvent((e) => {
      if (e.type === 'dictation-stopped' && e.result?.text) {
        currentStreamRef.current = 'me';
        if (currentMode === 'dictation') {
          setDictationText((prev) => appendDictationTranscript(prev, e.result.text));
        } else {
          assemblerRef.current?.pushFinal(e.result.text);
        }
      }
    });
    return () => {
      unlisten();
    };
  }, [currentMode]);

  // Pre-warm LLM once on mount
  const hasWarmedRef = useRef(false);
  useEffect(() => {
    if (!hasWarmedRef.current && isTauri()) {
      hasWarmedRef.current = true;
      void invoke('interview_warm_llm').catch(() => {});
    }
  }, []);

  // Dual-stream listen
  useEffect(() => {
    if (!isTauri()) return;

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
      if (currentMode === 'dictation' && payload.stream === 'me') {
        setDictationText((prev) => appendDictationTranscript(prev, text));
      } else {
        assemblerRef.current?.pushFinal(text);
      }
    }).then((unsub) => {
      unlisten = unsub;
    }).catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [currentMode]);

  // Loopback toggle uses single source of truth pillMode store
  const toggleLoopback = useCallback(async () => {
    const willStart = !isLoopbackActive;
    await switchMode(willStart ? 'meeting' : 'dictation');
    if (isTauri()) {
      void invoke('interview_set_session_active', { active: willStart }).catch(() => {});
    }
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


  useEffect(() => {
    if (!isTauri()) return;
    if (isLoopbackActive) {
      void invoke('interview_set_session_active', { active: true }).catch(() => {});
    }
    return () => {
      void invoke('interview_set_session_active', { active: false }).catch(() => {});
    };
  }, [isLoopbackActive]);
  // (No local unmount teardown needed; pillMode owns loopback lifecycle)

  const handleManualAction = () => {
    const trimmed = inputText.trim();
    if (trimmed) {
      if (isNoteMode) {
        const nTurn: InterviewTurn = {
          id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          role: 'note',
          text: trimmed,
          timestamp: Date.now(),
        };
        setTurns((prev) => [...prev, nTurn]);
        setInputText('');
      } else {
        const watchSignal = behaviorWatcherRef.current.recordManualAnswer(trimmed);
        if (watchSignal) {
          setWatchPrompt(watchSignal);
        }
        setInputText('');
        void handleProcessQuestion(trimmed, true);
      }
      return;
    }

    // If turn-gate banner is waiting, manual action forces answering
    if (gatedQuestion) {
      const q = gatedQuestion;
      setGatedQuestion(null);
      void handleProcessQuestion(q, true);
      return;
    }

    // If input is empty, manual trigger flushes speech assembler (monologue buffer when autoAsk is off)
    if (assemblerRef.current) {
      if (autoAsk) {
        assemblerRef.current.flush();
      } else {
        assemblerRef.current.flushMonologue();
      }
    }
  };

  const handleClear = () => {
    assemblerRef.current?.clearBuffer();
    assemblerRef.current?.clearMonologue();
    setGatedQuestion(null);
    setFillerText(null);
    if (onClearFeed) {
      onClearFeed();
    } else {
      setTurns([]);
      setInternalStreamingText(null);
    }
  };

  const handleCaptureRule = async (text: string, turnId?: string) => {
    if (isTauri()) {
      try {
        await saveRule(invoke, text, 'answer');
      } catch (err) {
        console.error('Failed to capture rule:', err);
      }
    }
    if (turnId) {
      setCapturedAnswerIds((prev) => ({ ...prev, [turnId]: true }));
    }
  };

  const renderModeAnswer = (text: string, isStreaming = false) => {
    if (activeMode === 'thought') {
      const { spoken } = splitThought(text);
      return (
        <div className="flex justify-start">
          <div className="max-w-[85%] w-full space-y-2">
            <ThoughtTrace text={text} />
            {spoken ? (
              <div className="rounded-2xl p-3 bg-white/[0.04] border border-white/[0.08] text-neutral-100 shadow-sm text-xs leading-relaxed whitespace-pre-wrap font-sans">
                {spoken}
                {isStreaming && (
                  <span className="inline-block w-1.5 h-3 ml-0.5 bg-indigo-500 animate-pulse" />
                )}
              </div>
            ) : isStreaming ? (
              <div className="flex items-center gap-1.5 text-[10px] text-amber-300">
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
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
              value={dictationText}
              onChange={(e) => setDictationText(e.target.value)}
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
                disabled={!dictationText}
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
                disabled={!dictationText}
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
                disabled={!dictationText}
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
                onClick={() => {
                  if (onScenarioChange) onScenarioChange(sc);
                  else setInternalScenario(sc);
                }}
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
            className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors cursor-pointer flex items-center gap-1 ${
              autoAsk
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
                : 'bg-white/[0.04] text-neutral-400 border-white/[0.08] hover:text-white'
            }`}
          >
            <Zap className={`w-3 h-3 ${autoAsk ? 'fill-current' : ''}`} />
            <span>{autoAsk ? (t.interviewAutoAskOn || t.autoAsk_on) : (t.interviewAutoAskOff || t.autoAsk_off)}</span>
          </button>

          {/* Loopback toggle */}
          <button
            type="button"
            data-testid="pill-loopback-btn"
            aria-pressed={isLoopbackActive}
            aria-label={t.interviewLoopbackAria || t.loopback_aria || 'Loopback'}
            title={isLoopbackActive ? (t.interviewLoopbackOn || t.loopback_on) : (t.interviewLoopbackOff || t.loopback_off)}
            onClick={() => void toggleLoopback()}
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

          {turns.length > 0 && (
            <button
              type="button"
              data-testid="pill-clear-feed-btn"
              onClick={handleClear}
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
      {errorMessage && (
        <div className="flex items-center justify-between px-3 py-1.5 bg-rose-500/10 border-b border-rose-500/20 text-rose-300 text-xs shrink-0">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="p-0.5 hover:bg-rose-500/20 rounded cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Main Feed Container */}
      <div
        role="log"
        aria-live="polite"
        data-testid="pill-feed"
        className="flex-1 overflow-y-auto p-3.5 space-y-3 font-sans text-xs"
      >
        {turns.length === 0 && !streamingText && (
          <div className="flex flex-col items-center justify-center h-full min-h-[140px] text-center p-4">
            <div className="w-8 h-8 rounded-xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mb-2 text-neutral-400">
              <Sparkles className="w-4 h-4" />
            </div>
            <p className="text-xs text-neutral-400 max-w-xs leading-relaxed">
              {t.interviewEmpty}
            </p>
          </div>
        )}

        {/* Turn bubbles with stream tags */}
        {turns.map((turn) => (
          <div key={turn.id} className="relative group">
            {turn.stream && (
              <div className={`flex mb-1 ${turn.role === 'question' ? 'justify-end' : 'justify-start'}`}>
                <span
                  data-testid={`pill-stream-tag-${turn.stream}`}
                  className={`text-[9px] font-mono uppercase px-1 py-0.2 rounded border ${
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
              <div className="flex items-center gap-2 justify-start pl-8 -mt-1.5 mb-1.5">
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
                  {capturedAnswerIds[turn.id] ? <Check className="w-3 h-3" /> : <BookmarkPlus className="w-3 h-3" />}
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
                  console.error('Failed to save rule candidate in pill', err);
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
                  console.error('Failed to save behavior rule in pill', err);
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
        {/* Turn-gate banner */}
        {gatedQuestion && (
          <div
            data-testid="pill-turn-gate-banner"
            className="flex items-center justify-between p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs my-2"
          >
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
              <span>{t.turnGateWaiting || t.turnGate_waiting || 'Ждёт продолжения'}</span>
            </div>
            <button
              type="button"
              data-testid="pill-turn-gate-force-btn"
              onClick={() => void handleProcessQuestion(gatedQuestion, true)}
              className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 transition-colors cursor-pointer"
            >
              {t.turnGateForce || t.turnGate_force || 'Ответить всё равно'}
            </button>
          </div>
        )}

        {/* Filler row: visible from question until first answer token */}
        {fillerText && (
          <div
            data-testid="pill-filler-row"
            className="flex justify-start my-1"
          >
            <div className="max-w-[85%] rounded-2xl p-2.5 bg-white/[0.04] border border-white/10 text-neutral-300 italic text-xs flex items-center gap-2 shadow-sm">
              <Bot className="w-3 h-3 text-amber-400 animate-pulse shrink-0" />
              <span>{fillerText}</span>
            </div>
          </div>
        )}

        {/* In-flight streaming answer turn */}
        {streamingText !== null && (
          renderModeAnswer(streamingText, true) ?? (
            <div className="flex justify-start">
              <div className="max-w-[85%] rounded-2xl p-3 bg-white/[0.06] border border-white/10 text-white shadow-sm">
                <div className="flex items-center gap-1.5 mb-1 text-[10px] font-semibold text-emerald-400">
                  <Bot className="w-3 h-3" />
                  <span>{t.interviewAnswer}</span>
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                </div>
                <div className="text-xs leading-relaxed whitespace-pre-wrap font-sans">
                  {streamingText}
                  <span className="inline-block w-1.5 h-3 ml-0.5 bg-white animate-pulse" />
                </div>
              </div>
            </div>
          )
        )}

        <div ref={feedEndRef} />
      </div>

      {/* Input & manual action dock */}
      <div className="p-2.5 border-t border-white/[0.08] bg-white/[0.02] shrink-0 flex items-center gap-1.5">
        <button
          type="button"
          data-testid="pill-note-btn"
          onClick={() => setIsNoteMode((prev) => !prev)}
          title={t.interviewNote}
          aria-label={t.interviewNote}
          aria-pressed={isNoteMode}
          className={`p-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
            isNoteMode
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm'
              : 'bg-white/[0.04] text-neutral-400 border-white/[0.08] hover:text-white'
          }`}
        >
          <StickyNote className="w-4 h-4" />
        </button>

        <input
          ref={inputRef}
          type="text"
          data-testid="pill-input"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleManualAction();
            }
          }}
          placeholder={isNoteMode ? t.interviewNotePlaceholder : t.interviewPlaceholder}
          aria-label={isNoteMode ? t.interviewNotePlaceholder : t.interviewPlaceholder}
          className="flex-1 bg-white/[0.04] text-xs text-white placeholder-neutral-500 px-3 py-2 rounded-xl border border-white/[0.08] focus:outline-none focus:ring-1 focus:ring-white/30"
        />

        <button
          type="button"
          data-testid="pill-send-btn"
          onClick={handleManualAction}
          className="flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-black hover:bg-neutral-200 transition-colors cursor-pointer shrink-0 shadow-sm"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{isNoteMode ? t.interviewNote : t.interviewAnswer}</span>
        </button>
      </div>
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
