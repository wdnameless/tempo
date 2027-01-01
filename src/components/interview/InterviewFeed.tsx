// src/components/interview/InterviewFeed.tsx
// Editorial Q&A live feed for main interview view and pop-out widget:
// pairs interviewer utterances directly with full-width scannable AI answers
// and hides secondary rating/rule controls until hover to keep the screen calm.

import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Loader2, Check, BookmarkPlus } from 'lucide-react';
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
        <div className="w-full space-y-2">
          <ThoughtTrace text={text} />
          {spoken ? (
            <div className="w-full rounded-xl bg-white/[0.045] border border-white/[0.08] px-4 py-3 text-[13.5px] leading-[1.6] text-neutral-100 whitespace-pre-wrap font-sans">
              {spoken}
              {isStreaming && (
                <span className="inline-block w-1.5 h-3.5 ml-0.5 bg-white/80 animate-pulse align-middle" />
              )}
            </div>
          ) : isStreaming ? (
            <div className="flex items-center gap-1.5 text-[11px] text-neutral-400">
              <Loader2 size={11} className="animate-spin" />
              <span>{t.interviewStatusAnswering || 'Генерация...'}</span>
            </div>
          ) : null}
        </div>
      );
    }
    if (activeMode === 'livecode') {
      return (
        <div className="w-full">
          <LivecodeBlock text={text} />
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
          ? 'flex-1 overflow-y-auto px-4 py-3 space-y-2.5 font-sans'
          : 'flex-1 overflow-y-auto px-6 py-5 space-y-3'
      }
    >
      {turns.length === 0 && !streamingText && emptyState}

      {turns.map((turn, idx) => {
        const isSubtitleTurn = turn.role === 'question' && turn.stream === 'them';
        const prevTurn = idx > 0 ? turns[idx - 1] : null;
        // Start a fresh visual exchange section when a new question follows an answer
        const startsNewExchange =
          idx > 0 && turn.role === 'question' && prevTurn?.role === 'answer';

        return (
          <div
            key={turn.id}
            className={`relative group ${
              startsNewExchange ? 'pt-3 mt-1 border-t border-white/[0.06]' : ''
            }`}
          >
            {turn.stream && !isSubtitleTurn && (
              <div className="flex mb-0.5">
                <span
                  data-testid={`${testIdPrefix}stream-tag-${turn.stream}`}
                  className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500"
                >
                  {turn.stream === 'me'
                    ? (lang === 'ru' ? 'Вы' : 'Me')
                    : (lang === 'ru' ? 'Собеседник' : 'Interviewer')}
                </span>
              </div>
            )}

            {isSubtitleTurn ? (
              <SubtitleRow text={turn.text} stream={turn.stream} lang={lang} testIdPrefix={testIdPrefix} />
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
              <div className="flex items-center gap-2 mt-1 pl-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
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
                        ? 'text-emerald-400'
                        : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06]'
                    }`}
                  >
                    {capturedAnswerIds?.[turn.id] ? (
                      <Check className="w-3 h-3" />
                    ) : (
                      <BookmarkPlus className="w-3 h-3" />
                    )}
                    <span>
                      {capturedAnswerIds?.[turn.id]
                        ? (t.vocab_saved || 'Сохранено')
                        : (t.interviewLearnCapture || 'В правила')}
                    </span>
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
          className="flex items-center justify-between rounded-xl bg-white/[0.04] border border-white/10 text-neutral-300 text-xs px-3 py-2 my-1"
        >
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
            <span>{t.turnGateWaiting || t.turnGate_waiting || 'Ждёт продолжения'}</span>
          </div>
          <button
            type="button"
            data-testid={`${testIdPrefix}turn-gate-force-btn`}
            onClick={() => {
              if (gatedQuestion) void live.processQuestion(gatedQuestion, true);
            }}
            className="px-2.5 py-0.5 rounded-md text-[11px] font-medium bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            {t.turnGateForce || t.turnGate_force || 'Ответить сейчас'}
          </button>
        </div>
      )}

      {fillerText && (
        <div
          data-testid={`${testIdPrefix}filler-row`}
          className="text-[12px] text-neutral-400 italic pl-3 border-l-2 border-white/15 py-0.5"
        >
          {fillerText}
        </div>
      )}

      {streamingText !== null &&
        (renderModeAnswer(streamingText, true) ?? (
          <div className="w-full rounded-xl bg-white/[0.05] border border-white/[0.1] px-4 py-3 text-[var(--text)]">
            <div className="flex items-center gap-1.5 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
              <Loader2 size={10} className="animate-spin" />
              <span>{t.interviewAnswer}</span>
            </div>
            <div className="text-[13.5px] leading-[1.6] text-neutral-100 whitespace-pre-wrap font-sans">
              {streamingText}
              <span className="inline-block w-1.5 h-3.5 ml-0.5 bg-white/80 animate-pulse align-middle" />
            </div>
          </div>
        ))}

      <div ref={feedEndRef} />
    </div>
  );
}
