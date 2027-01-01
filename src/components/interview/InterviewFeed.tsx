// src/components/interview/InterviewFeed.tsx
// Shared live-feed rendering for the main interview view and the pill panel:
// turn bubbles, stream tags, subtitles, thought/livecode answers, rule and
// behavior banners, turn-gate banner, filler, and the in-flight answer.

import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Bot, Loader2, Check, BookmarkPlus, Globe } from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { getSuggestedRuleText } from '../../services/interview/behaviorWatch';
import { splitThought } from '../../services/interview/livecode';
import { TurnBubble } from './TurnBubble';
import { RatingButtons } from './RatingButtons';
import { RuleBanner } from './RuleBanner';
import { ThoughtTrace } from './ThoughtTrace';
import { LivecodeBlock } from './LivecodeBlock';
import { SubtitleRow } from './SubtitleRow';
import { useAnswerMode, type InterviewLiveState } from './useInterviewLive';

export interface InterviewFeedProps {
  live: InterviewLiveState;
  lang: 'ru' | 'en';
  variant: 'main' | 'pill';
  /** data-testid prefix: '' for main view, 'pill-' for pill panel. */
  testIdPrefix?: string;
  feedEndRef?: React.RefObject<HTMLDivElement | null>;
  emptyState?: React.ReactNode;
  showCaptureButton?: boolean;
}

export function InterviewFeed(props: InterviewFeedProps): React.ReactElement {
  const { live, lang, variant, testIdPrefix = '', feedEndRef, emptyState, showCaptureButton = false } =
    props;
  const { turns, streamingText, fillerText, gatedQuestion, ruleCandidate, watchPrompt } = live;
  const capturedAnswerIds = live.capturedAnswerIds;

  const t = I18nService.t();
  const activeMode = useAnswerMode();
  const isPill = variant === 'pill';

  const renderModeAnswer = (text: string, isStreaming = false) => {
    if (activeMode === 'thought') {
      const { spoken } = splitThought(text);
      return (
        <div className="flex justify-start">
          <div className="max-w-[85%] w-full space-y-2">
            <ThoughtTrace text={text} />
            {spoken ? (
              <div
                className={`rounded-2xl border shadow-sm text-xs leading-relaxed whitespace-pre-wrap font-sans ${
                  isPill
                    ? 'p-3 bg-white/[0.04] border-white/[0.08] text-neutral-100'
                    : 'p-4 bg-[var(--card)] border-[var(--border)] text-[var(--text)]'
                }`}
              >
                {spoken}
                {isStreaming && (
                  <span
                    className={`inline-block w-1.5 h-3 ml-0.5 bg-[var(--accent)] animate-pulse ${isPill ? 'bg-indigo-500' : ''}`}
                  />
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
      role="log"
      aria-live="polite"
      data-testid={isPill ? 'pill-feed' : undefined}
      className={
        isPill
          ? 'flex-1 overflow-y-auto p-3.5 space-y-3 font-sans text-xs'
          : 'flex-1 overflow-y-auto p-6 space-y-4'
      }
    >
      {turns.length === 0 && !streamingText && emptyState}

      {turns.map((turn) => {
        const isSubtitleTurn = turn.role === 'question' && turn.stream === 'them';
        return (
        <div key={turn.id} className="relative group">
          {turn.stream && !isSubtitleTurn && (
            <div className={`flex mb-1 ${turn.role === 'question' ? 'justify-end' : 'justify-start'}`}>
              <span
                data-testid={`${testIdPrefix}stream-tag-${turn.stream}`}
                className={`font-medium py-0.5 rounded-md border ${
                  isPill ? 'text-[9px] px-1.5' : 'text-[10px] px-1.5'
                } ${
                  turn.stream === 'me'
                    ? 'text-indigo-300 bg-indigo-500/10 border-indigo-500/25'
                    : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                }`}
              >
                {turn.stream === 'me'
                  ? (lang === 'ru' ? 'Вы' : 'Me')
                  : (lang === 'ru' ? 'Собеседник' : 'Interviewer')}
              </span>
            </div>
          )}
          {isSubtitleTurn ? (
            <div className="space-y-1">
              <SubtitleRow text={turn.text} stream={turn.stream} lang={lang} testIdPrefix={testIdPrefix} />
              <div className="flex justify-end opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                <button
                  type="button"
                  onClick={() => void live.factCheckQuestion(turn.text)}
                  title={lang === 'ru' ? 'Проверить факт в сети и дополнить ответ' : 'Fact-check online and answer'}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] bg-[var(--surface)] border border-[var(--border)] transition-colors cursor-pointer"
                >
                  <Globe size={10} />
                  <span>{lang === 'ru' ? 'Фактчек' : 'Fact-check'}</span>
                </button>
              </div>
            </div>
          ) : turn.role === 'answer' && renderModeAnswer(turn.text) ? (
            renderModeAnswer(turn.text)
          ) : (
            <TurnBubble
              role={turn.role}
              text={turn.text}
              onCaptureRule={(text) => void live.handleCaptureRule(text)}
            />
          )}
          {turn.role === 'answer' && (
            <div
              className={`flex items-center gap-2 justify-start ${
                isPill ? 'pl-8 -mt-1.5 mb-1.5' : 'pl-10 -mt-2 mb-2'
              }`}
            >
              <RatingButtons
                turnId={turn.id}
                turnText={turn.text}
                invoker={isTauri() ? invoke : undefined}
              />
              {showCaptureButton && (
                <button
                  type="button"
                  onClick={() => void live.handleCaptureRule(turn.text, turn.id)}
                  disabled={Boolean(capturedAnswerIds?.[turn.id])}
                  aria-label={t.interviewLearnCapture || 'Сохранить как правило'}
                  title={t.interviewLearnCapture || 'Сохранить как правило'}
                  data-testid="answer-capture-btn"
                  className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-all cursor-pointer ${
                    capturedAnswerIds?.[turn.id]
                      ? 'text-purple-400 bg-purple-500/10'
                      : 'text-[var(--text-muted)] hover:text-purple-400 hover:bg-white/5'
                  }`}
                >
                  {capturedAnswerIds?.[turn.id] ? <Check className="w-3 h-3" /> : <BookmarkPlus className="w-3 h-3" />}
                  <span>{capturedAnswerIds?.[turn.id] ? (t.vocab_saved || 'Сохранено') : (t.interviewLearnCapture || 'В правила')}</span>
                </button>
              )}
            </div>
          )}
        </div>
        );
      })}

      {ruleCandidate && (
        <RuleBanner
          text={ruleCandidate}
          source="candidate"
          onApply={() => void live.applyRuleCandidate()}
          onDismiss={live.dismissRuleCandidate}
        />
      )}

      {watchPrompt && (
        <RuleBanner
          text={getSuggestedRuleText(watchPrompt, lang)}
          source="behavior-watch"
          onApply={(suggestedText) => void live.applyWatchSuggestion(suggestedText)}
          onDismiss={live.dismissWatchPrompt}
        />
      )}

      {gatedQuestion && (
        <div
          data-testid={`${testIdPrefix}turn-gate-banner`}
          className={`flex items-center justify-between rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs my-2 ${
            isPill ? 'p-2' : 'p-3'
          }`}
        >
          <div className="flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
            <span>{t.turnGateWaiting || t.turnGate_waiting || 'Ждёт продолжения'}</span>
          </div>
          <button
            type="button"
            data-testid={`${testIdPrefix}turn-gate-force-btn`}
            onClick={() => {
              if (gatedQuestion) void live.processQuestion(gatedQuestion, true);
            }}
            className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 border border-amber-500/40 transition-colors cursor-pointer"
          >
            {t.turnGateForce || t.turnGate_force || 'Ответить всё равно'}
          </button>
        </div>
      )}

      {fillerText && (
        <div data-testid={`${testIdPrefix}filler-row`} className="flex justify-start my-1">
          <div
            className={`max-w-[85%] rounded-2xl italic text-xs flex items-center gap-2 shadow-sm ${
              isPill
                ? 'p-2.5 bg-white/[0.04] border border-white/10 text-neutral-300'
                : 'p-3 bg-[var(--card)] border border-[var(--border)] text-[var(--text-muted)]'
            }`}
          >
            <Bot size={12} className="shrink-0 text-amber-400 animate-pulse" />
            <span>{fillerText}</span>
          </div>
        </div>
      )}

      {streamingText !== null &&
        (renderModeAnswer(streamingText, true) ?? (
          <div className="flex justify-start">
            <div
              className={`max-w-[85%] rounded-2xl border shadow-sm ${
                isPill
                  ? 'p-3 bg-white/[0.06] border-white/10 text-white'
                  : 'p-4 bg-[var(--card)] border border-[var(--border)] text-[var(--text)]'
              }`}
            >
              <div className="flex items-center gap-1.5 mb-1.5 text-[10px] font-semibold text-emerald-400">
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
        ))}

      <div ref={feedEndRef} />
    </div>
  );
}
