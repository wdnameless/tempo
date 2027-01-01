import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AudioWaveform,
  Brain,
  Briefcase,
  Check,
  Copy,
  FileText,
  Globe,
  Lightbulb,
  Mic,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Square,
} from 'lucide-react';
import { LiveVoice, type LiveState, type LiveTurn } from '../../services/liveVoice';
import {
  coachError,
  coachPreference,
  coachRoute,
  factCheckWeb,
  formatWebFacts,
  freeRouter,
  gemma,
  streamInterviewCompletion,
} from '../../services/interview/coach';
import { buildPrompt, type Turn } from '../../services/interview/answers';
import {
  appendTurn,
  getDefaultPrompt,
  getEnabledDocs,
  getEnabledRules,
  jobList,
  type DocRecord,
  type JobProfile,
} from '../../services/interview/history';
import { type AnswerMode } from '../../services/interview/answerMode';
import { useProviders } from '../../services/providers';
import { isTauri } from '../../services/platform';
import { StoreService, DEFAULT_AI_SETTINGS } from '../../services/store';
import { Button, Input, Select } from '../ui';
import { CoachSettings } from './CoachSettings';
import { RatingButtons } from './RatingButtons';
import { ThoughtTrace } from './ThoughtTrace';
import { LivecodeBlock } from './LivecodeBlock';
import { splitThought } from '../../services/interview/livecode';

interface Question {
  id: string;
  text: string;
  previous: string;
  hint?: string;
  error?: string;
  factChecked?: boolean;
}

interface Session {
  controller: AbortController;
  connected: boolean;
  lastAnswer: string;
  seen: Set<string>;
  sessionId: string | null;
  qaHistory: Turn[];
}

interface ContextSnapshot {
  promptName: string | null;
  promptBody: string | undefined;
  docs: DocRecord[];
  rules: string[];
  activeJob: JobProfile | null;
}

const EMPTY_CONTEXT: ContextSnapshot = {
  promptName: null,
  promptBody: undefined,
  docs: [],
  rules: [],
  activeJob: null,
};

function buildInterviewerPrompt(
  language: string,
  topic: string,
  brief: string,
  docs: DocRecord[],
  useContext: boolean,
): string {
  const parts = [
    `Interview language: ${language === 'ru' ? 'Russian' : 'English'}.`,
    `Role and focus: ${topic.trim()}.`,
  ];
  if (brief.trim()) {
    parts.push(`Interviewer assignment and style: ${brief.trim()}`);
  }
  if (useContext && docs.length > 0) {
    const snippets = docs
      .slice(0, 3)
      .map((d) => `[${d.kind.toUpperCase()}: ${d.name}]\n${d.body.slice(0, 1400)}`)
      .join('\n\n');
    parts.push(
      `Use the candidate's resume and target vacancy below to ask realistic, tailored technical and behavioral follow-up questions:\n${snippets}`,
    );
  }
  return parts.join('\n\n');
}

export function PracticeInterview({ lang }: { lang: 'ru' | 'en' }) {
  const ru = lang === 'ru';
  const [topic, setTopic] = useState('');
  const [interviewerBrief, setInterviewerBrief] = useState('');
  const [language, setLanguage] = useState<string>(lang);
  const [model, setModel] = useState(() => localStorage.getItem(coachPreference) || freeRouter);
  const [answerMode, setLocalAnswerMode] = useState<AnswerMode>('interview');
  const [useContext, setUseContext] = useState(true);
  const [factCheckOn, setFactCheckOn] = useState(false);
  const [ctx, setCtx] = useState<ContextSnapshot>(EMPTY_CONTEXT);
  const ctxRef = useRef<ContextSnapshot>(EMPTY_CONTEXT);
  const [steerInput, setSteerInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const updateModel = useCallback((nextModel: string) => {
    setModel(nextModel);
    if (nextModel) localStorage.setItem(coachPreference, nextModel);
    else localStorage.removeItem(coachPreference);
  }, []);

  const { profiles } = useProviders();
  const route = coachRoute(model);
  const provider = profiles.find((p) => p.id === route.providerId);
  const coachName = route.providerId
    ? `${provider?.name ?? '—'} · ${route.model}`
    : model === gemma
      ? 'Gemma 4'
      : model === freeRouter
        ? 'OpenRouter Free'
        : (ru ? 'Основная модель Tempo' : 'Tempo default model');

  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<LiveState>('idle');
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<LiveTurn[]>([]);
  const [question, setQuestion] = useState<Question | null>(null);
  const [pastAnswers, setPastAnswers] = useState<Question[]>([]);
  const session = useRef<Session | null>(null);
  const latest = useRef(0);
  const active = phase !== 'idle' && phase !== 'error';
  const [review, setReview] = useState(false);

  const loadContextSnapshot = useCallback(async (): Promise<ContextSnapshot> => {
    if (!isTauri()) return EMPTY_CONTEXT;
    const [prompt, docs, rules, jobs] = await Promise.all([
      getDefaultPrompt(invoke).catch(() => null),
      getEnabledDocs(invoke).catch(() => [] as DocRecord[]),
      getEnabledRules(invoke).catch(() => []),
      jobList(invoke).catch(() => [] as JobProfile[]),
    ]);
    const safeDocs = Array.isArray(docs) ? docs : [];
    const safeRules = Array.isArray(rules) ? rules.map((r) => r.text).filter(Boolean) : [];
    const safeJobs = Array.isArray(jobs) ? jobs : [];
    const activeJob = safeJobs.find((j) => j.is_active) ?? null;
    const snapshot: ContextSnapshot = {
      promptName: prompt?.name ?? null,
      promptBody: prompt?.body,
      docs: safeDocs,
      rules: safeRules,
      activeJob,
    };
    ctxRef.current = snapshot;
    setCtx(snapshot);
    return snapshot;
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void Promise.all([
      getDefaultPrompt(invoke).catch(() => null),
      getEnabledDocs(invoke).catch(() => [] as DocRecord[]),
      getEnabledRules(invoke).catch(() => []),
      jobList(invoke).catch(() => [] as JobProfile[]),
    ]).then(([prompt, docs, rules, jobs]) => {
      if (cancelled) return;
      const safeDocs = Array.isArray(docs) ? docs : [];
      const safeRules = Array.isArray(rules) ? rules.map((r) => r.text).filter(Boolean) : [];
      const safeJobs = Array.isArray(jobs) ? jobs : [];
      const activeJob = safeJobs.find((j) => j.is_active) ?? null;
      const snapshot: ContextSnapshot = {
        promptName: prompt?.name ?? null,
        promptBody: prompt?.body,
        docs: safeDocs,
        rules: safeRules,
        activeJob,
      };
      ctxRef.current = snapshot;
      setCtx(snapshot);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const answerModeRef = useRef(answerMode);
  useEffect(() => {
    answerModeRef.current = answerMode;
  }, [answerMode]);

  const factCheckRef = useRef(factCheckOn);
  useEffect(() => {
    factCheckRef.current = factCheckOn;
  }, [factCheckOn]);

  const useContextRef = useRef(useContext);
  useEffect(() => {
    useContextRef.current = useContext;
  }, [useContext]);

  function finish() {
    session.current = null;
    latest.current++;
    setDraft('');
    setStopping(false);
    setPhase('idle');
    setQuestion((q) => (q?.hint ? q : null));
  }

  async function stop() {
    const run = session.current;
    if (!run) return;
    setStopping(true);
    run.controller.abort();
    latest.current++;
    if (!run.connected) {
      finish();
      return;
    }
    try {
      await LiveVoice.stop();
      if (session.current === run) finish();
    } catch {
      if (session.current !== run) return;
      setStopping(false);
      setError(
        ru
          ? 'Не удалось остановить микрофон. Повторите остановку.'
          : 'Could not stop the microphone. Retry stop.',
      );
    }
  }

  const requestHint = useCallback(
    async (q: Question, forceFactCheck = false) => {
      const request = ++latest.current;
      const runFactCheck = forceFactCheck || factCheckRef.current;
      setQuestion({ ...q, error: undefined, factChecked: runFactCheck });

      try {
        const snap = ctxRef.current;

        const webFacts = runFactCheck
          ? await factCheckWeb(q.text)
              .then((res) => formatWebFacts(res))
              .catch(() => '')
          : '';
        if (latest.current !== request) return;

        const runHistory = session.current?.qaHistory ?? [];
        const historyTurns: Turn[] = q.previous
          ? [...runHistory, { role: 'note', text: `${ru ? 'Мой ответ' : 'My answer'}: ${q.previous}` }]
          : runHistory;

        const defaultBase =
          snap.promptBody ||
          (language === 'ru'
            ? `Ты личный суфлёр кандидата на IT-интервью (${topic.trim()}). Дай готовый, естественный ответ от первого лица, который можно сразу сказать вслух. Сначала прямой ответ (1–2 предложения), затем 2–3 конкретных тезиса или примера. Опирайся на резюме и вакансию из Reference, если они есть. Не выдумывай факты.`
            : `You are the candidate's private IT interview copilot (${topic.trim()}). Give a ready-to-speak first-person answer. Start with a direct 1-2 sentence answer, then 2-3 concrete bullet points. Ground answers in the Resume and Vacancy in Reference when attached. Never fabricate facts.`);

        const built = buildPrompt({
          scenario: 'interview',
          mode: answerModeRef.current,
          base: defaultBase,
          history: historyTurns,
          question: q.text,
          lang: language === 'en' ? 'en' : 'ru',
          context: useContextRef.current ? snap.docs.map((d) => `[${d.kind}: ${d.name}]\n${d.body}`) : [],
          rules: snap.rules,
          webFacts: webFacts || undefined,
        });

        const baseUrl = StoreService.getPreference<string>(
          'tempo_ai_base_url',
          DEFAULT_AI_SETTINGS.baseUrl,
        );
        const defaultModel = StoreService.getPreference<string>(
          'tempo_ai_model',
          DEFAULT_AI_SETTINGS.model,
        );

        let accumulated = '';
        const hint = await streamInterviewCompletion(
          built.system,
          built.user,
          {
            choice: model || undefined,
            baseUrl: model ? undefined : baseUrl,
            model: model ? undefined : defaultModel,
          },
          (delta) => {
            if (latest.current !== request) return;
            accumulated += delta;
            setQuestion({ ...q, hint: accumulated, factChecked: runFactCheck });
          },
        );
        if (latest.current !== request) return;

        const finalHint = (hint || accumulated).trim();
        const completed: Question = { ...q, hint: finalHint, factChecked: runFactCheck };
        setQuestion(completed);
        setPastAnswers((prev) => {
          const filtered = prev.filter((item) => item.id !== completed.id);
          return [completed, ...filtered].slice(0, 12);
        });

        if (session.current) {
          session.current.qaHistory = [
            ...session.current.qaHistory,
            { role: 'question' as const, text: q.text },
            { role: 'answer' as const, text: finalHint },
          ].slice(-10);
          if (session.current.sessionId && finalHint) {
            void appendTurn(invoke, session.current.sessionId, 'answer', finalHint).catch(() => {});
          }
        }
      } catch (reason) {
        if (latest.current === request) {
          setQuestion({ ...q, error: coachError(reason, ru), factChecked: runFactCheck });
        }
      }
    },
    [language, model, ru, topic],
  );

  useEffect(() => {
    const offState = LiveVoice.subscribe((state) => {
      if (!session.current?.connected) return;
      if (state.state === 'idle' || state.state === 'error') {
        if (state.state === 'error') setError(coachError(state.error?.code, ru));
        finish();
      } else setPhase(state.state);
    });
    const offTurns = LiveVoice.subscribeTranscript((turn) => {
      const run = session.current;
      if (
        !run?.connected ||
        run.controller.signal.aborted ||
        !turn.text?.trim() ||
        run.seen.has(turn.id)
      ) {
        return;
      }
      const text = turn.text.trim();
      if (!turn.final) {
        if (turn.role === 'model') setDraft(text);
        else setDraft('');
        return;
      }
      run.seen.add(turn.id);
      setTurns((prev) => [turn, ...prev]);
      if (turn.role === 'user') {
        run.lastAnswer = text;
        if (run.sessionId) {
          void appendTurn(invoke, run.sessionId, 'note', text).catch(() => {});
        }
      } else {
        setDraft('');
        if (run.sessionId) {
          void appendTurn(invoke, run.sessionId, 'question', text).catch(() => {});
        }
        void requestHint({ id: turn.id, text, previous: run.lastAnswer });
        run.lastAnswer = '';
      }
    });
    return () => {
      offTurns();
      offState();
    };
  }, [requestHint, ru]);

  useEffect(
    () => () => {
      const run = session.current;
      session.current = null;
      latest.current++;
      if (run?.connected) void LiveVoice.stop().catch(console.error);
      else run?.controller.abort();
    },
    [],
  );

  async function start() {
    if (session.current || !ready || !topic.trim() || !isTauri() || (route.providerId && !provider)) {
      return;
    }
    const run: Session = {
      controller: new AbortController(),
      connected: false,
      lastAnswer: '',
      seen: new Set(),
      sessionId: null,
      qaHistory: [],
    };
    session.current = run;
    setError('');
    setPhase('connecting');
    setReview(false);
    setQuestion(null);
    setPastAnswers([]);
    setTurns([]);

    const snap = ctxRef.current;

    const prompt = buildInterviewerPrompt(
      language,
      topic,
      interviewerBrief,
      snap.docs,
      useContextRef.current,
    );

    try {
      const state = await LiveVoice.startInterview(prompt, run.controller.signal);
      if (session.current !== run) return;
      if (state.state === 'idle' || state.state === 'error') throw new Error(state.error?.code);
      run.connected = true;
      setPhase(state.state);
      setReview(true);

      // Persist mock interview session to History asynchronously (non-blocking)
      void invoke<string>('interview_create_session', {
        title: `${ru ? 'Мок' : 'Mock'}: ${topic.trim().slice(0, 48)}`,
        scenario: 'interview',
      })
        .then((sid) => {
          if (session.current === run) run.sessionId = sid;
        })
        .catch(() => {});

      await LiveVoice.sendText(
        language === 'ru'
          ? 'Начни интервью. Поздоровайся коротко и задай первый вопрос.'
          : 'Start the interview. Greet briefly and ask the first question.',
      );
    } catch (reason) {
      if (session.current !== run) return;
      if (String(reason) !== 'cancelled_by_stop') setError(coachError(reason, ru));
      if (run.connected) await stop();
      else finish();
    }
  }

  const sendInterviewerSteer = async (instruction: string) => {
    const trimmed = instruction.trim();
    if (!trimmed || !active) return;
    setSteerInput('');
    try {
      await LiveVoice.sendText(trimmed);
    } catch (err) {
      setError(coachError(err, ru));
    }
  };

  const handleCopyAnswer = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const status = {
    idle: ru ? 'Завершено' : 'Finished',
    error: ru ? 'Ошибка' : 'Error',
    connecting: ru ? 'Подключение…' : 'Connecting…',
    reconnecting: ru ? 'Переподключение…' : 'Reconnecting…',
    paused: ru ? 'Пауза' : 'Paused',
    listening: ru ? 'Live слушает' : 'Live is listening',
    thinking: ru ? 'Live думает' : 'Live is thinking',
    speaking: ru ? 'Интервьюер говорит' : 'Interviewer speaking',
  }[phase];

  const renderCopilotBody = (text: string) => {
    if (answerMode === 'thought') {
      const { spoken } = splitThought(text);
      return (
        <div className="space-y-2.5">
          <ThoughtTrace text={text} />
          {spoken && (
            <p className="whitespace-pre-wrap break-words text-sm leading-7 text-[var(--text)]">
              {spoken}
            </p>
          )}
        </div>
      );
    }
    if (answerMode === 'livecode') {
      return <LivecodeBlock text={text} />;
    }
    return (
      <p className="whitespace-pre-wrap break-words text-sm leading-7 text-[var(--text)]">
        {text}
      </p>
    );
  };

  return (
    <section
      data-testid="practice-studio"
      className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-6"
    >
      <div className={`mx-auto space-y-4 ${active || review ? 'max-w-6xl' : 'max-w-3xl'}`}>
        {/* Header */}
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <h2 className="text-page font-semibold tracking-tight break-words">
              {active || review
                ? topic
                : ru
                  ? 'Пробное интервью с Live-агентом'
                  : 'Live Mock Interview Studio'}
            </h2>
            <p
              className="mt-1 flex items-center gap-2 text-body text-[var(--text-secondary)]"
              role="status"
            >
              <AudioWaveform size={15} className="shrink-0" />
              {active || review
                ? status
                : ru
                  ? 'Live-агент проводит голосовой созвон, а интервью-модуль в реальном времени выдаёт готовые ответы по вашему резюме.'
                  : 'Live Voice Agent interviews you aloud while the Interview Copilot streams private, context-grounded answers.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {active && (
              <Button variant="danger" disabled={stopping} onClick={() => void stop()}>
                <Square size={13} fill="currentColor" />
                {ru ? 'Завершить' : 'End interview'}
              </Button>
            )}
            {!active && review && (
              <Button
                onClick={() => {
                  setReview(false);
                  setError('');
                }}
              >
                {ru ? 'Новая тренировка' : 'New session'}
              </Button>
            )}
          </div>
        </div>

        {error && (
          <p role="alert" className="text-body text-[var(--danger-text)]">
            {error}
          </p>
        )}

        {!active && !review ? (
          /* Pre-session minimalist setup */
          <div className="rounded-panel border border-[var(--border)] bg-[var(--surface)] p-5 space-y-5">
            <div className="grid items-end gap-3 md:grid-cols-[1fr_150px]">
              <label className="block min-w-0 space-y-1.5">
                <span className="text-body font-medium">
                  {ru ? 'Должность и тема' : 'Role and topic'}
                </span>
                <Input
                  value={topic}
                  maxLength={200}
                  onChange={(e) => setTopic(e.target.value)}
                  placeholder={
                    ru
                      ? 'Например, Senior Frontend · React & System Design'
                      : 'Senior Frontend · React & System Design'
                  }
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-body font-medium">{ru ? 'Язык' : 'Language'}</span>
                <Select value={language} onChange={(e) => setLanguage(e.target.value)}>
                  <option value="ru">Русский</option>
                  <option value="en">English</option>
                </Select>
              </label>
            </div>

            {ctx.activeJob && !topic.trim() && (
              <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                <span>{ru ? 'Активная вакансия:' : 'Active job profile:'}</span>
                <button
                  type="button"
                  onClick={() => setTopic(ctx.activeJob!.name)}
                  className="px-2 py-0.5 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                >
                  + {ctx.activeJob.name}
                </button>
              </div>
            )}

            <label className="block space-y-1.5">
              <span className="text-meta font-medium text-[var(--text-secondary)]">
                {ru
                  ? 'Задание для Live-агента (необязательно)'
                  : 'Assignment for Live Voice Agent (optional)'}
              </span>
              <textarea
                rows={2}
                data-testid="practice-interviewer-brief"
                value={interviewerBrief}
                onChange={(e) => setInterviewerBrief(e.target.value)}
                placeholder={
                  ru
                    ? 'Например: Проведи жёсткое техническое интервью на 15 минут, задавай уточняющие вопросы по моему резюме и проверяй глубину знаний.'
                    : 'e.g. Run a strict 15-min technical round, probe deeply into my resume projects and trade-offs.'
                }
                className="w-full px-3 py-2 rounded-xl text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] resize-y"
              />
            </label>

            {/* Context & Self-Learning Summary Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[var(--card)]/60 border border-[var(--border)] text-xs">
              <div className="flex flex-wrap items-center gap-2 text-[var(--text-muted)]">
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--surface)] border border-[var(--border)] text-[var(--text)]">
                  <Briefcase size={12} className={ctx.docs.length > 0 ? 'text-emerald-400' : ''} />
                  {ctx.activeJob
                    ? ctx.activeJob.name
                    : ru
                      ? `Документы: ${ctx.docs.length}`
                      : `Context docs: ${ctx.docs.length}`}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--surface)] border border-[var(--border)]">
                  <FileText size={12} />
                  {ctx.promptName || (ru ? 'Базовый шаблон' : 'Default template')}
                </span>
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--surface)] border border-[var(--border)]">
                  <Brain size={12} className={ctx.rules.length > 0 ? 'text-emerald-400' : ''} />
                  {ru ? `Самообучение: ${ctx.rules.length}` : `Rules: ${ctx.rules.length}`}
                </span>
              </div>

              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={useContext}
                  onChange={(e) => setUseContext(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>{ru ? 'Учитывать резюме и вакансию' : 'Use resume & vacancy'}</span>
              </label>
            </div>

            <CoachSettings ru={ru} model={model} onChange={updateModel} onReady={setReady} />

            <p className="text-meta leading-relaxed text-[var(--text-muted)]">
              {ru
                ? `Микрофон → Gemini Live (интервьюер). Вопросы + резюме/вакансия/правила → ${provider?.name ?? 'OpenRouter'} (ваш приватный суфлёр). Ответы суфлёра никогда не озвучиваются.`
                : `Microphone → Gemini Live (interviewer). Questions + resume/vacancy/rules → ${provider?.name ?? 'OpenRouter'} (your private copilot). Copilot answers are never spoken aloud.`}
            </p>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
              <span className="inline-flex items-center gap-2 text-meta text-[var(--text-secondary)]">
                <Mic size={15} />
                {isTauri()
                  ? ru
                    ? 'Сессия сохранится в Историю'
                    : 'Session is saved to History'
                  : ru
                    ? 'Для запуска откройте Tempo для Windows'
                    : 'Open Tempo for Windows to start'}
              </span>
              <Button
                variant="primary"
                disabled={!isTauri() || !ready || !topic.trim()}
                onClick={() => void start()}
              >
                <Play size={14} />
                {ru ? 'Начать интервью' : 'Start interview'}
              </Button>
            </div>
          </div>
        ) : (
          /* Active / Review Dual-Pane Studio: Left = Live Voice Agent, Right = Interview Copilot */
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {/* LEFT WIDGET: Live Voice Interviewer */}
            <div
              data-testid="practice-interviewer-pane"
              className="rounded-panel border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4 flex flex-col"
            >
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)]">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      phase === 'speaking'
                        ? 'bg-amber-400 animate-pulse'
                        : phase === 'listening'
                          ? 'bg-emerald-400 animate-pulse'
                          : 'bg-[var(--text-muted)]'
                    }`}
                  />
                  <span>{ru ? 'Live-агент · Интервьюер' : 'Live Agent · Interviewer'}</span>
                </div>
                <span className="text-[11px] font-mono text-[var(--text-muted)]">Gemini Live</span>
              </div>

              {/* Current spoken question spotlight */}
              <div className="border-l-2 border-[var(--accent)] pl-3.5 py-1 text-base leading-relaxed break-words text-[var(--text)]">
                {draft ||
                  question?.text ||
                  turns.find((t) => t.role === 'model')?.text ||
                  (ru ? 'Ждём первый вопрос…' : 'Waiting for the first question…')}
              </div>

              {/* Live steering controls */}
              {active && (
                <div className="space-y-2 pt-1">
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      {
                        label: ru ? 'Следующий вопрос' : 'Next question',
                        cmd: ru ? 'Перейди к следующему вопросу.' : 'Move on to the next question.',
                      },
                      {
                        label: ru ? 'Углубиться' : 'Dig deeper',
                        cmd: ru
                          ? 'Задай сложный уточняющий вопрос по этой же теме.'
                          : 'Ask a deeper follow-up question on this same topic.',
                      },
                      {
                        label: ru ? 'Дай фидбек' : 'Give feedback',
                        cmd: ru
                          ? 'Кратко оцени мой последний ответ и подскажи, что улучшить.'
                          : 'Briefly evaluate my last answer and tell me how to improve it.',
                      },
                    ].map((action) => (
                      <button
                        key={action.label}
                        type="button"
                        onClick={() => void sendInterviewerSteer(action.cmd)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--card)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                      >
                        {action.label}
                      </button>
                    ))}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void sendInterviewerSteer(steerInput);
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      data-testid="practice-steer-input"
                      value={steerInput}
                      onChange={(e) => setSteerInput(e.target.value)}
                      placeholder={
                        ru
                          ? 'Указание интервьюеру (например: спроси про Redis)…'
                          : 'Steer interviewer (e.g. ask about Redis)…'
                      }
                      className="flex-1 px-3 py-1.5 rounded-lg text-xs bg-[var(--card)] border border-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      disabled={!steerInput.trim()}
                      aria-label={ru ? 'Отправить интервьюеру' : 'Send to interviewer'}
                      className="inline-flex items-center justify-center h-8 w-8 rounded-lg bg-[var(--card)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--border-strong)] disabled:opacity-40 cursor-pointer"
                    >
                      <Send size={13} />
                    </button>
                  </form>
                </div>
              )}

              {/* Dual-stream dialogue log */}
              {turns.length > 0 && (
                <div className="divide-y divide-[var(--border)] max-h-[340px] overflow-y-auto pt-1">
                  {turns.map((turn) => (
                    <div
                      key={turn.id}
                      className="grid grid-cols-[6rem_1fr] gap-2.5 py-2.5 text-xs leading-relaxed"
                    >
                      <span
                        className={
                          turn.role === 'user'
                            ? 'text-indigo-300 font-medium'
                            : 'text-[var(--text-muted)] font-medium'
                        }
                      >
                        {turn.role === 'user' ? (ru ? 'Вы' : 'You') : 'Gemini Live'}
                      </span>
                      <span className="min-w-0 break-words text-[var(--text)]">{turn.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* RIGHT WIDGET: Interview Copilot (Ready Answers + Self-Learning) */}
            <div
              data-testid="practice-copilot-pane"
              aria-live="polite"
              className="rounded-panel border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4 flex flex-col"
            >
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border)] flex-wrap">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                  <Lightbulb size={14} className="text-emerald-400" />
                  <span>{ru ? 'Суфлёр · Готовый ответ' : 'Copilot · Ready Answer'}</span>
                  <span className="font-normal text-[var(--text-muted)]">· {coachName}</span>
                </h3>

                <div className="flex items-center gap-1.5">
                  <div className="flex items-center p-0.5 rounded-lg bg-[var(--card)] border border-[var(--border)]">
                    {(['interview', 'thought', 'livecode'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setLocalAnswerMode(m)}
                        className={`px-2 py-0.5 rounded-md text-[10px] font-medium transition-colors cursor-pointer ${
                          answerMode === m
                            ? 'bg-[var(--text)] text-[var(--bg)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {m === 'interview'
                          ? ru
                            ? 'Ответ'
                            : 'Answer'
                          : m === 'thought'
                            ? ru
                              ? 'Мысли'
                              : 'Thought'
                            : ru
                              ? 'Код'
                              : 'Code'}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    aria-pressed={factCheckOn}
                    onClick={() => setFactCheckOn((prev) => !prev)}
                    title={ru ? 'Проверять факты в сети' : 'Fact-check online'}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium border transition-colors cursor-pointer ${
                      factCheckOn
                        ? 'bg-[var(--surface-active)] text-[var(--text)] border-[var(--border-strong)]'
                        : 'bg-transparent text-[var(--text-muted)] border-transparent hover:text-[var(--text)]'
                    }`}
                  >
                    <Globe size={11} className={factCheckOn ? 'text-emerald-400' : ''} />
                    <span>{ru ? 'Фактчек' : 'Facts'}</span>
                  </button>
                </div>
              </div>

              {/* Active Copilot Answer */}
              {!question || draft ? (
                <div className="flex flex-col items-center justify-center py-10 text-center text-xs text-[var(--text-muted)] space-y-2">
                  <Sparkles size={18} className="opacity-50" />
                  <p>
                    {draft
                      ? ru
                        ? 'Интервьюер договаривает вопрос…'
                        : 'Interviewer is speaking…'
                      : ru
                        ? 'Как только интервьюер задаст вопрос, здесь мгновенно появится готовый ответ.'
                        : 'As soon as the interviewer asks a question, a ready answer will stream here.'}
                  </p>
                </div>
              ) : question.error ? (
                <div className="space-y-3">
                  <p role="alert" className="text-xs text-[var(--danger-text)]">
                    {question.error}
                  </p>
                  {active && (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        void requestHint({
                          id: question.id,
                          text: question.text,
                          previous: question.previous,
                        })
                      }
                    >
                      {ru ? 'Повторить' : 'Retry'}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="min-h-[80px]">
                    {question.hint ? (
                      renderCopilotBody(question.hint)
                    ) : (
                      <p className="text-xs text-[var(--text-muted)]">
                        {question.factChecked
                          ? ru
                            ? 'Проверяю факты и готовлю ответ…'
                            : 'Fact-checking and preparing answer…'
                          : ru
                            ? 'Готовлю ответ…'
                            : 'Preparing answer…'}
                      </p>
                    )}
                  </div>

                  {/* Rating (Self-Learning) + Copy + Regenerate */}
                  {question.hint && (
                    <div className="flex items-start justify-between gap-2 pt-2.5 border-t border-[var(--border)] flex-wrap">
                      <RatingButtons
                        key={question.id}
                        turnId={question.id}
                        turnText={question.hint}
                        invoker={isTauri() ? invoke : undefined}
                        onRuleSaved={() => void loadContextSnapshot()}
                      />

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleCopyAnswer(question.id, question.hint!)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] bg-[var(--card)] border border-[var(--border)] cursor-pointer"
                        >
                          {copiedId === question.id ? (
                            <Check size={11} className="text-emerald-400" />
                          ) : (
                            <Copy size={11} />
                          )}
                          <span>{copiedId === question.id ? (ru ? 'Скопировано' : 'Copied') : (ru ? 'Копировать' : 'Copy')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void requestHint(
                              {
                                id: question.id,
                                text: question.text,
                                previous: question.previous,
                              },
                              true,
                            )
                          }
                          title={ru ? 'Перегенерировать с веб-фактчеком' : 'Regenerate with web fact-check'}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] bg-[var(--card)] border border-[var(--border)] cursor-pointer"
                        >
                          <RefreshCw size={11} />
                          <span>{ru ? 'С фактчеком' : 'Fact-check'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Previous Copilot Answers in this mock */}
              {pastAnswers.length > 1 && (
                <div className="pt-2 border-t border-[var(--border)] space-y-2">
                  <span className="text-[11px] font-medium text-[var(--text-muted)] block">
                    {ru ? 'Предыдущие подсказки' : 'Previous answers'}
                  </span>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {pastAnswers.slice(1).map((item) => (
                      <div
                        key={item.id}
                        className="p-2.5 rounded-xl bg-[var(--card)]/60 border border-[var(--border)] space-y-1 text-xs"
                      >
                        <p className="text-[11px] text-[var(--text-muted)] truncate">
                          Q: {item.text}
                        </p>
                        <p className="text-[var(--text)] line-clamp-3 whitespace-pre-wrap">
                          {item.hint}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
