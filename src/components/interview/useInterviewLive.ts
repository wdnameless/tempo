// src/components/interview/useInterviewLive.ts
// Shared live-session logic for the main interview view and the pill panel:
// STT + WASAPI loopback subscriptions, question assembly, turn gating,
// prompt fetching, answer streaming, persistence, rule/behavior banners,
// manual input, and the pill dictation buffer. Rendering stays in the views.

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { coachPreference, factCheckWeb, formatWebFacts } from '../../services/interview/coach';
import { getAIProvider } from '../../services/providers';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../../services/platform';
import { onSttEvent } from '../../services/sttEvents';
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
  onStatusChange?: (status: InterviewLiveStatus) => void;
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
  factCheckEnabled: boolean;
  toggleFactCheck: () => void;
  factChecking: boolean;
  dictationText: string;
  setDictationText: Dispatch<SetStateAction<string>>;
  processQuestion: (
    questionText: string,
    force?: boolean,
    stream?: 'me' | 'them',
    alreadyCorrected?: boolean,
    withFactCheck?: boolean,
  ) => Promise<void>;
  factCheckQuestion: (questionText: string) => Promise<void>;
  handleManualAction: () => void;
  handleClearFeed: () => void;
  stopAnswer: () => void;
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
    onStatusChange,
    feedEndRef,
  } = options;

  const [turns, setTurns] = useState<InterviewTurn[]>([]);
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [isNoteMode, setIsNoteMode] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoAsk, setAutoAsk] = useState(true);
  const [factCheckEnabled, setFactCheckEnabled] = useState(false);
  const [factChecking, setFactChecking] = useState(false);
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
  const generation = useRef(0);
  const held = useRef<{ text: string; stream: 'me' | 'them' } | null>(null);
  const scenarioRef = useRef(scenario);
  const autoAskRef = useRef(autoAsk);
  const onStatusChangeRef = useRef(onStatusChange);
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  });

  useEffect(() => {
    turnsRef.current = turns;
  });
  const invalidateSession = useCallback(() => {
    generation.current++;
    held.current = null;
    assemblerRef.current?.destroy();
  }, []);
  useEffect(() => invalidateSession, [active, dictationMode, invalidateSession]);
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

  const factCheckRef = useRef(factCheckEnabled);
  useEffect(() => {
    factCheckRef.current = factCheckEnabled;
  }, [factCheckEnabled]);

  const toggleFactCheck = useCallback(() => {
    setFactCheckEnabled((prev) => !prev);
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
    withFactCheck = false,
  ) => {
    const speaker = stream ?? (force && held.current?.text === questionText
      ? held.current.stream : alreadyCorrected ? currentStreamRef.current : 'me');
    const text = (
      alreadyCorrected ? questionText : applyCorrections(questionText, correctionsRef.current)
    ).trim();
    if (!text) return;
    const q = !force && held.current?.stream === speaker ? `${held.current.text} ${text}` : text;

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
      held.current = { text: q, stream: speaker };
      setGatedQuestion(q);
      return;
    }
    held.current = null;
    setGatedQuestion(null);
    const request = ++generation.current;

    const historySnapshot = turnsRef.current;
    const qTurn = makeTurn('question', q, speaker);
    setTurns((prev) => [...prev, qTurn]);
    persistTurn('question', q);

    const runFactCheck = withFactCheck || factCheckRef.current;
    onStatusChange?.('answering');
    setStreamingText('');
    setFillerText(
      runFactCheck
        ? (lang === 'ru' ? 'Проверяю факты в сети…' : 'Fact-checking online…')
        : pickFiller(lang as FillerLang),
    );
    if (runFactCheck) setFactChecking(true);

    try {
      const explicitCoach = localStorage.getItem(coachPreference);
      let activeCustomChatRoute = '';
      if (!explicitCoach && isTauri()) {
        try {
          const p = getAIProvider();
          if (p?.id && p.model?.trim()) {
            activeCustomChatRoute = `profile:${p.id}:${p.model.trim()}`;
          }
        } catch {
          // ignore uninitialized provider
        }
      }
      const selectedCoach = explicitCoach || activeCustomChatRoute;
      const outputLangPref = localStorage.getItem('tempo_interview_output_lang');
      const targetLang = outputLangPref === 'ru' || outputLangPref === 'en' ? outputLangPref : lang;

      const [basePrompt, contextDocs, rules, hits, webFacts] = isTauri()
        ? await Promise.all([
            getDefaultPrompt(invoke).then((p) => p?.body).catch(() => undefined),
            getEnabledDocs(invoke).then((docs) => docs.map((d) => d.body)).catch(() => []),
            getEnabledRules(invoke).then((items) => items.map((r) => r.text)).catch(() => []),
            memorySearch(invoke, q, 3).catch(() => []),
            runFactCheck
              ? factCheckWeb(q)
                  .then((res) => formatWebFacts(res))
                  .catch(() => '')
              : Promise.resolve(''),
          ])
        : [undefined, [], [], [], ''] satisfies [undefined, string[], string[], never[], string];

      if (request !== generation.current) return;
      setFactChecking(false);

      const lengthPreset =
        typeof localStorage !== 'undefined'
          ? ((localStorage.getItem('tempo_interview_resp_len') as LengthPreset) || 'auto')
          : 'auto';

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
        webFacts: webFacts || undefined,
      });

      let accumulated = '';
      let isFirstToken = true;
      const finalAnswer = await streamAnswer(
        prompt,
        (token) => {
          if (request !== generation.current) return;
          if (isFirstToken) {
            isFirstToken = false;
            setFillerText(null);
          }
          accumulated += token;
          setStreamingText(accumulated);
        },
        {
          coachChoice: selectedCoach || undefined,
          lang: targetLang,
        },
      );

      if (request !== generation.current) return;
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
      if (request !== generation.current) return;
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
      onStatusChange?.('error');
    } finally {
      if (request === generation.current) {
        setFactChecking(false);
        setFillerText(null);
        setStreamingText(null);
      }
    }
  };

  const processRef = useRef(processQuestion);
  useEffect(() => {
    processRef.current = processQuestion;
  });

  const factCheckQuestion = useCallback(async (questionText: string) => {
    await processRef.current(questionText, true, 'them', true, true);
  }, []);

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

  useEffect(() => {
    if (!active || !dictationMode) return;
    return onSttEvent((e) => {
      if (e.type === 'dictation-stopped' && e.result?.text) {
        const text = applyCorrections(e.result.text, correctionsRef.current);
        setDictationText((prev) => appendDictationTranscript(prev, text));
      }
    });
  }, [active, dictationMode]);

  useEffect(() => {
    if (!active || !isTauri() || dictationMode) return;
    let cancelled = false;
    const report = (error: unknown) => {
      if (!cancelled) setErrorMessage(sanitizeErrorMessage(String(error)));
    };
    const subscriptions = [
      listen<LoopbackEvent>('interview://stream', ({ payload }) => {
        if (cancelled || !payload?.text || !(payload.is_final || payload.final)) return;
        const text = payload.text.trim();
        if (!text || (payload.stream !== 'me' && payload.stream !== 'them')) return;
        if (payload.stream === 'me' && getPillMode() === 'meeting') {
          const note = applyCorrections(text, correctionsRef.current);
          setTurns((prev) => [...prev, makeTurn('note', note, 'me')]);
          persistTurn('note', note);
          return;
        }
        const assembler = assemblerRef.current;
        if (!assembler) return;
        if (currentStreamRef.current !== payload.stream) {
          if (assembler.getAutoAsk()) assembler.flush();
          else {
            const previous = [assembler.getMonologue(), assembler.getBuffer()].join(' ').trim();
            if (previous) {
              const note = makeTurn('note', previous, currentStreamRef.current);
              setTurns((prev) => [...prev, note]);
              persistTurn('note', previous);
            }
            assembler.destroy();
          }
        }
        currentStreamRef.current = payload.stream;
        assembler.pushFinal(text);
        if (assembler.getAutoAsk() && /[?？]$/.test(text)) assembler.flush();
      }),
      listen<string>('interview://capture-ended', ({ payload }) => {
        if (cancelled) return;
        setErrorMessage(sanitizeErrorMessage(payload || 'Audio capture stopped unexpectedly'));
        onStatusChangeRef.current?.('error');
      }),
      listen<string>('interview://speech-error', ({ payload }) => report(payload)),
    ];
    for (const subscription of subscriptions) void subscription.catch(report);
    return () => {
      cancelled = true;
      for (const subscription of subscriptions) void subscription.then((off) => off()).catch(report);
    };
  }, [active, dictationMode, persistTurn]);

  const toggleLoopback = useCallback(async () => {
    const next: PillMode = getPillMode() === 'meeting' ? 'dictation' : 'meeting';
    await switchMode(
      next,
      (error) => setErrorMessage(sanitizeErrorMessage(String(error))),
      routeDictationToBuffer ? 'pill' : 'main',
    );
  }, [routeDictationToBuffer]);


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
      void processQuestion(q, true, held.current?.stream, true);
      return;
    }

    // Empty input flushes the speech assembler (monologue when autoAsk is off).
    if (assemblerRef.current) {
      if (autoAsk) assemblerRef.current.flush();
      else assemblerRef.current.flushMonologue();
    }
  };

  const stopAnswer = useCallback(() => {
    invalidateSession();
    setStreamingText(null);
    setGatedQuestion(null);
    setFillerText(null);
  }, [invalidateSession]);

  const handleClearFeed = useCallback(() => {
    stopAnswer();
    turnsRef.current = [];
    setTurns([]);
    setErrorMessage(null);
    setWatchPrompt(null);
    setRuleCandidate(null);
    onStatusChange?.('idle');
  }, [stopAnswer, onStatusChange]);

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
    factCheckEnabled,
    toggleFactCheck,
    factChecking,
    // pill dictation buffer
    dictationText,
    setDictationText,
    // actions
    processQuestion,
    factCheckQuestion,
    handleManualAction,
    handleClearFeed,
    stopAnswer,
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
