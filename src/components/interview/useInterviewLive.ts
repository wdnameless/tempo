// src/components/interview/useInterviewLive.ts
// Shared live-session logic for the main interview view and the pill panel:
// STT + WASAPI loopback subscriptions, question assembly, turn gating,
// prompt fetching, answer streaming, persistence, rule/behavior banners,
// manual input, and the pill dictation buffer. Rendering stays in the views.

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../../services/platform';
import { onSttEvent } from '../../services/sttEvents';
import { startDictation } from '../../services/stt';
import {
  InterviewAssembler,
  type Scenario,
  type TurnRole,
} from '../../services/interview/session';
import {
  buildPrompt,
  streamAnswer,
  extractRuleCandidate,
  sanitizeErrorMessage,
  type LengthPreset,
} from '../../services/interview/answers';
import {
  BehaviorWatchSession,
  type BehaviorSignal,
} from '../../services/interview/behaviorWatch';
import { shouldHold } from '../../services/interview/turnGate';
import { pickFiller, type FillerLang } from '../../services/interview/fillers';
import {
  getDefaultPrompt,
  getEnabledDocs,
  getEnabledRules,
  listVocab,
  saveRule,
  memorySearch,
  memoryIndex,
} from '../../services/interview/history';
import {
  getAnswerMode,
  subscribeAnswerMode,
  type AnswerMode,
} from '../../services/interview/answerMode';
import {
  getPillMode,
  subscribePillMode,
  switchMode,
  appendDictationTranscript,
  type PillMode,
} from '../../services/interview/pillMode';
import {
  applyCorrections,
  type VocabCorrection,
} from '../../services/interview/vocab';

export interface InterviewTurn {
  id: string;
  role: TurnRole;
  text: string;
  timestamp: number;
  stream?: 'me' | 'them';
}

/** Payload emitted by the Rust loopback pump on `interview://stream`. */
export interface LoopbackEvent {
  stream: string;
  text: string;
  is_final?: boolean;
  final?: boolean;
}

export type InterviewLiveStatus = 'answering' | 'idle' | 'error';

export interface UseInterviewLiveOptions {
  scenario: Scenario;
  lang: 'ru' | 'en';
  /** Gates STT/loopback subscriptions (main view: session running). Default true. */
  active?: boolean;
  /** Pill only: in dictation mode, mic finals accumulate into dictationText instead of questions. */
  routeDictationToBuffer?: boolean;
  /** Append turns to the persisted session (main view only). */
  persistTurns?: boolean;
  getSessionId?: () => string | null;
  /** Report STT speech errors in the error banner (main view). */
  reportSpeechErrors?: boolean;
  /** Restart dictation after each dictation-stopped final (main view loop). */
  restartDictationOnStop?: boolean;
  /** Set `interview_set_session_active` from the loopback toggle (pill). */
  sessionActiveOnToggle?: boolean;
  onStatusChange?: (status: InterviewLiveStatus) => void;
  /** Called when manual action flushes an empty speech buffer. */
  onEmptyFlush?: () => void;
  feedEndRef?: React.RefObject<HTMLDivElement | null>;
}

/** Subscribes to the global answer-mode store. */
export function useAnswerMode(): AnswerMode {
  const [mode, setMode] = useState<AnswerMode>(getAnswerMode);
  useEffect(() => subscribeAnswerMode(setMode), []);
  return mode;
}

/** Subscribes to the pill mode store (dictation/meeting). */
export function usePillMode(): PillMode {
  const [mode, setMode] = useState<PillMode>(() => getPillMode());
  useEffect(() => subscribePillMode(setMode), []);
  return mode;
}

/** Named return contract of useInterviewLive, consumed by InterviewFeed. */
export interface InterviewLiveState {
  turns: InterviewTurn[];
  setTurns: Dispatch<SetStateAction<InterviewTurn[]>>;
  streamingText: string | null;
  errorMessage: string | null;
  setErrorMessage: Dispatch<SetStateAction<string | null>>;
  gatedQuestion: string | null;
  fillerText: string | null;
  ruleCandidate: string | null;
  watchPrompt: BehaviorSignal | null;
  capturedAnswerIds: Record<string, boolean>;
  inputText: string;
  setInputText: Dispatch<SetStateAction<string>>;
  isNoteMode: boolean;
  setIsNoteMode: Dispatch<SetStateAction<boolean>>;
  pillMode: PillMode;
  isLoopbackActive: boolean;
  autoAsk: boolean;
  toggleAutoAsk: () => void;
  dictationText: string;
  setDictationText: Dispatch<SetStateAction<string>>;
  processQuestion: (
    questionText: string,
    force?: boolean,
    stream?: 'me' | 'them',
    alreadyCorrected?: boolean,
  ) => Promise<void>;
  handleManualAction: () => void;
  handleClearFeed: () => void;
  handleCaptureRule: (text: string, turnId?: string) => Promise<void>;
  applyRuleCandidate: () => Promise<void>;
  dismissRuleCandidate: () => void;
  applyWatchSuggestion: (text: string) => Promise<void>;
  dismissWatchPrompt: () => void;
  toggleLoopback: () => Promise<void>;
  assemblerRef: React.RefObject<InterviewAssembler | null>;
  behaviorWatcherRef: React.RefObject<BehaviorWatchSession>;
}

function makeTurn(
  role: TurnRole,
  text: string,
  stream?: 'me' | 'them',
): InterviewTurn {
  return {
    id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    role,
    text,
    timestamp: Date.now(),
    stream,
  };
}

export function useInterviewLive(options: UseInterviewLiveOptions): InterviewLiveState {
  const {
    scenario,
    lang,
    active = true,
    routeDictationToBuffer = false,
    persistTurns = false,
    getSessionId,
    reportSpeechErrors = false,
    restartDictationOnStop = false,
    sessionActiveOnToggle = false,
    onStatusChange,
    onEmptyFlush,
    feedEndRef,
  } = options;

  const [turns, setTurns] = useState<InterviewTurn[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [isNoteMode, setIsNoteMode] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoAsk, setAutoAsk] = useState(true);
  const [gatedQuestion, setGatedQuestion] = useState<string | null>(null);
  const [fillerText, setFillerText] = useState<string | null>(null);
  const [ruleCandidate, setRuleCandidate] = useState<string | null>(null);
  const [watchPrompt, setWatchPrompt] = useState<BehaviorSignal | null>(null);
  const [dictationText, setDictationText] = useState('');
  const [capturedAnswerIds, setCapturedAnswerIds] = useState<Record<string, boolean>>({});

  const pillMode = usePillMode();
  const isLoopbackActive = pillMode === 'meeting';
  const dictationMode = routeDictationToBuffer && pillMode === 'dictation';

  const assemblerRef = useRef<InterviewAssembler | null>(null);
  const turnsRef = useRef<InterviewTurn[]>(turns);
  const behaviorWatcherRef = useRef(new BehaviorWatchSession(3));
  const currentStreamRef = useRef<'me' | 'them'>('me');
  const correctionsRef = useRef<VocabCorrection[]>([]);
  const activeRef = useRef(active);
  const scenarioRef = useRef(scenario);
  const autoAskRef = useRef(autoAsk);

  useEffect(() => {
    turnsRef.current = turns;
  });
  useEffect(() => {
    activeRef.current = active;
  }, [active]);
  useEffect(() => {
    scenarioRef.current = scenario;
    assemblerRef.current?.setScenario(scenario);
  }, [scenario]);
  useEffect(() => {
    autoAskRef.current = autoAsk;
    assemblerRef.current?.setAutoAsk(autoAsk);
  }, [autoAsk]);

  const toggleAutoAsk = useCallback(() => {
    setAutoAsk((prev) => !prev);
  }, []);

  // Auto-scroll feed on new content (respects the SetupPanel autoscroll preference)
  useEffect(() => {
    if (
      typeof localStorage !== 'undefined' &&
      localStorage.getItem('tempo_interview_autoscroll') === 'false'
    ) {
      return;
    }
    feedEndRef?.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, streamingText, feedEndRef]);

  const persistTurn = useCallback(
    (role: TurnRole, text: string) => {
      if (!persistTurns || !isTauri()) return;
      const sessionId = getSessionId?.();
      if (!sessionId) return;
      void invoke('interview_append_turn', { sessionId, role, text }).catch(() => {});
    },
    [getSessionId, persistTurns],
  );

  const processQuestion = async (
    questionText: string,
    force = false,
    stream?: 'me' | 'them',
    alreadyCorrected = false,
  ) => {
    const q = (
      alreadyCorrected ? questionText : applyCorrections(questionText, correctionsRef.current)
    ).trim();
    if (!q) return;

    const candidate = extractRuleCandidate(q);
    if (candidate) {
      setRuleCandidate(candidate);
    }
    const verbalSignal = behaviorWatcherRef.current.evaluateQuestion(q);
    if (verbalSignal) {
      setWatchPrompt(verbalSignal);
    }

    // Turn-gate: speech ended on an unfinished marker and not forced -> hold.
    if (!force && shouldHold(q)) {
      setGatedQuestion(q);
      return;
    }
    setGatedQuestion(null);

    const historySnapshot = turnsRef.current;
    const qTurn = makeTurn('question', q, stream ?? currentStreamRef.current);
    setTurns((prev) => [...prev, qTurn]);
    persistTurn('question', q);

    onStatusChange?.('answering');
    setStreamingText('');
    setFillerText(pickFiller(lang as FillerLang));

    try {
      // Fresh context per question: prompt/docs/rules edits apply immediately.
      let basePrompt: string | undefined;
      let contextDocs: string[] = [];
      let rules: string[] = [];
      if (isTauri()) {
        try {
          basePrompt = (await getDefaultPrompt(invoke))?.body;
        } catch {
          basePrompt = undefined;
        }
        try {
          contextDocs = (await getEnabledDocs(invoke)).map((d) => d.body);
        } catch {
          contextDocs = [];
        }
        try {
          rules = (await getEnabledRules(invoke)).map((r) => r.text);
        } catch {
          rules = [];
        }
      }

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
      const prompt = buildPrompt({
        scenario,
        mode: getAnswerMode(),
        base: basePrompt,
        history: historySnapshot,
        question: q,
        lang: targetLang,
        context: contextDocs,
        rules,
        lengthPreset,
        memory: hits.map((h) => h.snippet),
      });

      let accumulated = '';
      let isFirstToken = true;
      const finalAnswer = await streamAnswer(prompt, (token) => {
        if (isFirstToken) {
          isFirstToken = false;
          setFillerText(null);
        }
        accumulated += token;
        setStreamingText(accumulated);
      });

      const ansText = (finalAnswer || accumulated).trim();
      if (ansText) {
        setTurns((prev) => [...prev, makeTurn('answer', ansText)]);
        persistTurn('answer', ansText);
        const sessionId = getSessionId?.();
        if (isTauri() && sessionId) {
          void memoryIndex(invoke, sessionId, `Q: ${q}\nA: ${ansText}`).catch(() => {});
        }
      }
      onStatusChange?.('idle');
    } catch (err: unknown) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
      onStatusChange?.('error');
    } finally {
      setFillerText(null);
      setStreamingText(null);
    }
  };

  const processRef = useRef(processQuestion);
  useEffect(() => {
    processRef.current = processQuestion;
  });

  // Speech assembler (scenario/autoAsk synced by effects above)
  useEffect(() => {
    const assembler = new InterviewAssembler({
      scenario: scenarioRef.current,
      autoAsk: autoAskRef.current,
      onQuestion: (q) => {
        void processRef.current(q, false, undefined, true);
      },
    });
    assemblerRef.current = assembler;
    return () => {
      assembler.destroy();
      assemblerRef.current = null;
    };
  }, []);

  // Load vocab corrections into the assembler and manual-input path.
  useEffect(() => {
    if (!active || !isTauri()) return;
    let cancelled = false;
    void listVocab(invoke)
      .then((records) => {
        if (cancelled) return;
        const corrections = records.map((r) => ({ wrong: r.wrong, right: r.right }));
        correctionsRef.current = corrections;
        assemblerRef.current?.setCorrections(corrections);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active]);

  // Microphone STT finals
  useEffect(() => {
    if (!active) return;
    const unlisten = onSttEvent((e) => {
      if (e.type === 'dictation-stopped' && e.result?.text) {
        if (dictationMode) {
          setDictationText((prev) =>
            appendDictationTranscript(prev, applyCorrections(e.result.text, correctionsRef.current)),
          );
        } else {
          currentStreamRef.current = 'me';
          assemblerRef.current?.pushFinal(e.result.text);
        }
      }
      if (restartDictationOnStop && activeRef.current) {
        void startDictation('insert').catch(() => {});
      }
      if (reportSpeechErrors && e.type === 'speech-error' && e.code !== 'no_speech') {
        setErrorMessage(sanitizeErrorMessage(e.message || e.code));
      }
    });
    return unlisten;
  }, [active, dictationMode, restartDictationOnStop, reportSpeechErrors]);

  // System loopback finals (dual stream)
  useEffect(() => {
    if (!active || !isTauri()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen<LoopbackEvent>('interview://stream', (event) => {
      const payload = event.payload;
      if (!payload?.text || !(payload.is_final || payload.final)) return;
      const text = payload.text.trim();
      if (!text) return;
      currentStreamRef.current = payload.stream === 'me' ? 'me' : 'them';
      if (dictationMode && payload.stream === 'me') {
        setDictationText((prev) =>
          appendDictationTranscript(prev, applyCorrections(text, correctionsRef.current)),
        );
      } else {
        assemblerRef.current?.pushFinal(text);
      }
    })
      .then((unsub) => {
        if (cancelled) unsub();
        else unlisten = unsub;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [active, dictationMode]);

  const toggleLoopback = useCallback(async () => {
    const next: PillMode = getPillMode() === 'meeting' ? 'dictation' : 'meeting';
    await switchMode(next);
    if (sessionActiveOnToggle && isTauri()) {
      void invoke('interview_set_session_active', { active: next === 'meeting' }).catch(() => {});
    }
  }, [sessionActiveOnToggle]);

  useEffect(() => {
    const handleToggle = () => {
      void toggleLoopback();
    };
    window.addEventListener('pill://loopback-toggle', handleToggle);
    return () => window.removeEventListener('pill://loopback-toggle', handleToggle);
  }, [toggleLoopback]);

  const handleManualAction = () => {
    const trimmed = inputText.trim();
    if (trimmed) {
      if (isNoteMode) {
        setTurns((prev) => [...prev, makeTurn('note', trimmed)]);
        persistTurn('note', trimmed);
      } else {
        const watchSignal = behaviorWatcherRef.current.recordManualAnswer(trimmed);
        if (watchSignal) {
          setWatchPrompt(watchSignal);
        }
        void processQuestion(trimmed, true);
      }
      setInputText('');
      return;
    }

    // Turn-gate banner waiting -> force answer.
    if (gatedQuestion) {
      const q = gatedQuestion;
      setGatedQuestion(null);
      void processQuestion(q, true);
      return;
    }

    // Empty input flushes the speech assembler (monologue when autoAsk is off).
    if (assemblerRef.current) {
      const buffered = autoAsk
        ? assemblerRef.current.flush()
        : assemblerRef.current.flushMonologue();
      if (!buffered) {
        onEmptyFlush?.();
      }
    }
  };

  const handleClearFeed = useCallback(() => {
    setTurns([]);
    setStreamingText(null);
    setErrorMessage(null);
    setGatedQuestion(null);
    setFillerText(null);
    assemblerRef.current?.clearBuffer();
    assemblerRef.current?.clearMonologue();
  }, []);

  const handleCaptureRule = useCallback(async (text: string, turnId?: string) => {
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
  }, []);

  const saveCandidateRule = useCallback(async (text: string, source: string) => {
    if (!isTauri()) return;
    try {
      await saveRule(invoke, text, source);
    } catch (err) {
      console.error('Failed to save rule candidate', err);
    }
  }, []);

  const dismissRuleCandidate = useCallback(() => {
    setRuleCandidate(null);
  }, []);

  const applyRuleCandidate = useCallback(async () => {
    const toSave = ruleCandidate;
    setRuleCandidate(null);
    if (toSave) {
      await saveCandidateRule(toSave, 'candidate');
    }
  }, [ruleCandidate, saveCandidateRule]);

  const applyWatchSuggestion = useCallback(
    async (suggestedText: string) => {
      const dir = watchPrompt;
      setWatchPrompt(null);
      if (dir) behaviorWatcherRef.current.dismiss(dir);
      await saveCandidateRule(suggestedText, 'candidate');
    },
    [watchPrompt, saveCandidateRule],
  );

  const dismissWatchPrompt = useCallback(() => {
    if (watchPrompt) behaviorWatcherRef.current.dismiss(watchPrompt);
    setWatchPrompt(null);
  }, [watchPrompt]);

  return {
    // feed state
    turns,
    setTurns,
    streamingText,
    errorMessage,
    setErrorMessage,
    gatedQuestion,
    fillerText,
    ruleCandidate,
    watchPrompt,
    capturedAnswerIds,
    // input state
    inputText,
    setInputText,
    isNoteMode,
    setIsNoteMode,
    // modes
    pillMode,
    isLoopbackActive,
    autoAsk,
    toggleAutoAsk,
    // pill dictation buffer
    dictationText,
    setDictationText,
    // actions
    processQuestion,
    handleManualAction,
    handleClearFeed,
    handleCaptureRule,
    applyRuleCandidate,
    dismissRuleCandidate,
    applyWatchSuggestion,
    dismissWatchPrompt,
    toggleLoopback,
    // internals for session start/stop in the main view
    assemblerRef,
    behaviorWatcherRef,
  };
}
