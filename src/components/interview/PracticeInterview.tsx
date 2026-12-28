import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioWaveform, Lightbulb, Mic, Play, Square } from 'lucide-react';
import { LiveVoice, type LiveState, type LiveTurn } from '../../services/liveVoice';
import { coachError, coachHint, coachPreference, coachRoute, freeRouter, gemma } from '../../services/interview/coach';
import { useProviders } from '../../services/providers';
import { isTauri } from '../../services/platform';
import { Button, Input, Select } from '../ui';
import { CoachSettings } from './CoachSettings';

interface Question {
  text: string;
  previous: string;
  hint?: string;
  error?: string;
}

interface Session {
  controller: AbortController;
  connected: boolean;
  lastAnswer: string;
  seen: Set<string>;
}

export function PracticeInterview({ lang }: { lang: 'ru' | 'en' }) {
  const ru = lang === 'ru';
  const [topic, setTopic] = useState('');
  const [language, setLanguage] = useState<string>(lang);
  const [model, setModel] = useState(() => localStorage.getItem(coachPreference) || freeRouter);
  const updateModel = useCallback((nextModel: string) => {
    setModel(nextModel);
    if (nextModel) localStorage.setItem(coachPreference, nextModel);
    else localStorage.removeItem(coachPreference);
  }, []);
  const { profiles } = useProviders();
  const route = coachRoute(model);
  const provider = profiles.find((p) => p.id === route.providerId);
  const coachName = route.providerId ? `${provider?.name ?? '—'} · ${route.model}` : model === gemma ? 'Gemma 4' : 'OpenRouter Free';
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<LiveState>('idle');
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<LiveTurn[]>([]);
  const [question, setQuestion] = useState<Question | null>(null);
  const session = useRef<Session | null>(null);
  const latest = useRef(0);
  const active = phase !== 'idle' && phase !== 'error';
  const [review, setReview] = useState(false);

  function finish() {
    session.current = null;
    latest.current++;
    setDraft('');
    setStopping(false);
    setPhase('idle');
    setQuestion((q) => q?.hint ? q : null);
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
      setError(ru ? 'Не удалось остановить микрофон. Повторите остановку.' : 'Could not stop the microphone. Retry stop.');
    }
  }

  const requestHint = useCallback(async (q: Question) => {
    const request = ++latest.current;
    setQuestion(q);
    try {
      const hint = await coachHint(model, language, topic.trim(), q.text, q.previous, (partial) => {
        if (latest.current === request) setQuestion({ ...q, hint: partial });
      });
      if (latest.current === request) setQuestion({ ...q, hint });
    } catch (reason) {
      if (latest.current === request) setQuestion({ ...q, error: coachError(reason, ru) });
    }
  }, [language, model, topic, ru]);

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
      if (!run?.connected || run.controller.signal.aborted || !turn.text?.trim() || run.seen.has(turn.id)) return;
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
      } else {
        setDraft('');
        void requestHint({ text, previous: run.lastAnswer });
        run.lastAnswer = '';
      }
    });
    return () => { offTurns(); offState(); };
  }, [requestHint, ru]);

  useEffect(() => () => {
    const run = session.current;
    session.current = null;
    latest.current++;
    if (run?.connected) void LiveVoice.stop().catch(console.error);
    else run?.controller.abort();
  }, []);

  async function start() {
    if (session.current || !ready || !topic.trim() || !isTauri() || (route.providerId && !provider)) return;
    const run: Session = { controller: new AbortController(), connected: false, lastAnswer: '', seen: new Set() };
    session.current = run;
    setError('');
    setPhase('connecting');
    setReview(false);
    setQuestion(null);
    setTurns([]);
    const prompt = `Interview language: ${language === 'ru' ? 'Russian' : 'English'}. Role and focus: ${topic.trim()}`;
    try {
      const state = await LiveVoice.startInterview(prompt, run.controller.signal);
      if (session.current !== run) return;
      if (state.state === 'idle' || state.state === 'error') throw new Error(state.error?.code);
      run.connected = true;
      setPhase(state.state);
      setReview(true);
      await LiveVoice.sendText(language === 'ru' ? 'Начни интервью. Задай первый вопрос.' : 'Start the interview. Ask the first question.');
    } catch (reason) {
      if (session.current !== run) return;
      if (String(reason) !== 'cancelled_by_stop') setError(coachError(reason, ru));
      if (run.connected) await stop();
      else finish();
    }
  }

  const status = {
    idle: ru ? 'Завершено' : 'Finished', error: ru ? 'Ошибка' : 'Error',
    connecting: ru ? 'Подключение…' : 'Connecting…', reconnecting: ru ? 'Переподключение…' : 'Reconnecting…',
    paused: ru ? 'Пауза' : 'Paused', listening: ru ? 'Live слушает' : 'Live is listening',
    thinking: ru ? 'Live думает' : 'Live is thinking', speaking: ru ? 'Интервьюер говорит' : 'Interviewer speaking',
  }[phase];

  return (
    <section className="min-h-0 flex-1 overflow-y-auto p-5 lg:p-8">
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-page font-semibold tracking-tight break-words">{active || review ? topic : ru ? 'Пробное интервью' : 'Mock interview'}</h2>
            <p className="mt-1 flex items-center gap-2 text-body text-[var(--text-secondary)]" role="status">
              <AudioWaveform size={16} className="shrink-0" />
              {active || review ? status : ru ? 'Gemini Live задаёт вопросы. Вторая модель подсказывает только вам.' : 'Gemini Live asks questions. A second model gives you private hints.'}
            </p>
          </div>
          {active && <Button variant="danger" disabled={stopping} onClick={() => void stop()}><Square size={13} fill="currentColor" />{ru ? 'Завершить' : 'End interview'}</Button>}
          {!active && review && <Button onClick={() => { setReview(false); setError(''); }}>{ru ? 'Ещё раз' : 'New session'}</Button>}
        </div>
        {error && <p role="alert" className="text-body text-[var(--danger-text)]">{error}</p>}
        {!active && !review ? (
          <div className="rounded-panel border border-[var(--border)] bg-[var(--surface)] p-5 space-y-5">
            <div className="grid items-end gap-3 md:grid-cols-[1fr_150px]">
              <label className="block min-w-0 space-y-1.5"><span className="text-body font-medium">{ru ? 'Должность и тема' : 'Role and topic'}</span>
                <Input value={topic} maxLength={200} onChange={(e) => setTopic(e.target.value)} placeholder={ru ? 'Например, Senior Backend · системный дизайн' : 'Senior Backend · system design'} />
              </label>
              <label className="block space-y-1.5"><span className="text-body font-medium">{ru ? 'Язык' : 'Language'}</span>
                <Select value={language} onChange={(e) => setLanguage(e.target.value)}><option value="ru">Русский</option><option value="en">English</option></Select>
              </label>
            </div>
            <CoachSettings ru={ru} model={model} onChange={updateModel} onReady={setReady} />
            <p className="text-meta leading-relaxed text-[var(--text-muted)]">
              {ru
                ? `Микрофон → Gemini Live. Тема, вопрос и последний ответ текстом → ${provider?.name ?? 'OpenRouter'}. Тариф и обработка данных зависят от провайдера. При выходе тренировка остановится.`
                : `Microphone → Gemini Live. Topic, question and latest answer as text → ${provider?.name ?? 'OpenRouter'}. Provider rates and data policies apply. Leaving ends practice.`}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
              <span className="inline-flex items-center gap-2 text-meta text-[var(--text-secondary)]"><Mic size={15}/>{isTauri() ? (ru ? 'Без захвата экрана и звука ПК' : 'No screen or system audio capture') : (ru ? 'Для запуска откройте Tempo для Windows' : 'Open Tempo for Windows to start')}</span>
              <Button variant="primary" disabled={!isTauri() || !ready || !topic.trim()} onClick={() => void start()}><Play size={14}/>{ru ? 'Начать интервью' : 'Start interview'}</Button>
            </div>
          </div>
        ) : (
          <>
            <div className="border-l-2 border-[var(--accent)] pl-4 text-lg leading-relaxed break-words">{draft || question?.text || turns.find((t) => t.role === 'model')?.text || (ru ? 'Ждём первый вопрос…' : 'Waiting for the first question…')}</div>
            {question && !draft && <div aria-live="polite" className="space-y-3 rounded-panel border border-[var(--border)] bg-[var(--surface)] p-5">
              <h3 className="flex items-center gap-2 text-meta text-[var(--text-secondary)]"><Lightbulb size={16}/>{ru ? 'Подсказка' : 'Hint'} · {coachName}</h3>
              {question.error ? <div className="space-y-3"><p role="alert">{question.error}</p>{active && <Button variant="secondary" onClick={() => void requestHint({ text: question.text, previous: question.previous })}>{ru ? 'Повторить' : 'Retry'}</Button>}</div> : <p className="whitespace-pre-wrap break-words leading-7">{question.hint || (ru ? 'Готовлю подсказку…' : 'Preparing hint…')}</p>}
            </div>}
            {turns.length > 0 && <div className="divide-y divide-[var(--border)]">
              {turns.map((turn) => <div key={turn.id} className="grid grid-cols-[7rem_1fr] gap-3 py-3 text-body"><span className="text-[var(--text-muted)]">{turn.role === 'user' ? (ru ? 'Вы' : 'You') : 'Gemini Live'}</span><span className="min-w-0 break-words">{turn.text}</span></div>)}
            </div>}
          </>
        )}
      </div>
    </section>
  );
}
