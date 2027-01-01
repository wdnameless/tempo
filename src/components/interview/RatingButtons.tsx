// src/components/interview/RatingButtons.tsx
// Thumbs up/down feedback widget with dislike reasons, positive style reinforcement, and rule persistence.

import React, { useState } from 'react';
import { ThumbsUp, ThumbsDown, Check, X, Send, Sparkles } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import {
  DISLIKE_REASONS,
  LIKE_REASONS,
  recordFeedback,
  recordPositiveFeedback,
} from '../../services/interview/feedback';
import type { Invoker } from '../../services/interview/history';

export interface RatingButtonsProps {
  turnId?: string;
  turnText?: string;
  invoker?: Invoker;
  onRuleSaved?: (ruleId: string, ruleText: string) => void;
  className?: string;
}

export function RatingButtons({
  invoker,
  onRuleSaved,
  className = '',
}: RatingButtonsProps): React.ReactElement {
  const t = I18nService.t();
  const ru = I18nService.getLang() === 'ru';
  const [upVoted, setUpVoted] = useState(false);
  const [downVoted, setDownVoted] = useState(false);
  const [showReasons, setShowReasons] = useState(false);
  const [showPositiveReasons, setShowPositiveReasons] = useState(false);
  const [selectedReasons, setSelectedReasons] = useState<string[]>([]);
  const [selectedLikeReasons, setSelectedLikeReasons] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [likeNote, setLikeNote] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const handleThumbsUp = (e: React.MouseEvent) => {
    e.stopPropagation();
    setUpVoted((prev) => !prev);
    setDownVoted(false);
    setShowReasons(false);
    setShowPositiveReasons(false);
    // Single click on Up does not spam rules automatically; user can optionally reinforce style
    setToast(t.feedback_toast_up || (ru ? 'Хороший ответ!' : 'Thanks for the feedback!'));
    setTimeout(() => setToast(null), 3500);
  };

  const handleThumbsDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowPositiveReasons(false);
    setShowReasons((prev) => !prev);
  };

  const toggleReason = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedReasons((prev) =>
      prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id],
    );
  };

  const toggleLikeReason = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedLikeReasons((prev) =>
      prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id],
    );
  };

  const handleSaveFeedback = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (selectedReasons.length === 0 && !note.trim()) {
      return;
    }
    setIsSaving(true);
    try {
      const activeInvoker = invoker ?? (isTauri() ? ((cmd, args) => invoke(cmd, args)) : undefined);
      const ruleId = activeInvoker
        ? await recordFeedback(activeInvoker, note.trim(), selectedReasons)
        : null;

      setDownVoted(true);
      setUpVoted(false);
      setShowReasons(false);
      setSelectedReasons([]);
      setNote('');
      setToast(t.feedback_toast_saved || (ru ? 'Правило стиля сохранено' : 'Style rule saved'));
      setTimeout(() => setToast(null), 2500);

      if (ruleId && onRuleSaved) {
        onRuleSaved(ruleId, note.trim());
      }
    } catch (err) {
      console.error('Failed to save dislike feedback rule', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSavePositiveFeedback = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (selectedLikeReasons.length === 0 && !likeNote.trim()) {
      return;
    }
    setIsSaving(true);
    try {
      const activeInvoker = invoker ?? (isTauri() ? ((cmd, args) => invoke(cmd, args)) : undefined);
      const ruleId = activeInvoker
        ? await recordPositiveFeedback(activeInvoker, likeNote.trim(), selectedLikeReasons)
        : null;

      setUpVoted(true);
      setShowPositiveReasons(false);
      setSelectedLikeReasons([]);
      setLikeNote('');
      setToast(ru ? 'Стиль закреплён в самообучении' : 'Positive style saved');
      setTimeout(() => setToast(null), 2500);

      if (ruleId && onRuleSaved) {
        onRuleSaved(ruleId, likeNote.trim());
      }
    } catch (err) {
      console.error('Failed to save positive feedback rule', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowReasons(false);
    setShowPositiveReasons(false);
  };

  return (
    <div
      data-testid="rating-buttons"
      className={`inline-flex flex-col gap-1.5 text-xs ${className}`}
    >
      <div className="flex items-center gap-1 flex-wrap">
        {/* Thumbs Up button */}
        <button
          type="button"
          data-testid="rating-up"
          aria-label={t.feedback_thumbs_up_aria || 'Good answer'}
          aria-pressed={upVoted}
          onClick={handleThumbsUp}
          className={`p-1 rounded transition-colors cursor-pointer ${
            upVoted
              ? 'text-emerald-400 bg-emerald-500/15'
              : 'text-[var(--text-muted)] hover:text-emerald-400 hover:bg-white/5'
          }`}
        >
          <ThumbsUp size={12} className={upVoted ? 'fill-current' : ''} />
        </button>

        {/* Thumbs Down button */}
        <button
          type="button"
          data-testid="rating-down"
          aria-label={t.feedback_thumbs_down_aria || 'Poor answer'}
          aria-pressed={downVoted || showReasons}
          onClick={handleThumbsDown}
          className={`p-1 rounded transition-colors cursor-pointer ${
            downVoted || showReasons
              ? 'text-rose-400 bg-rose-500/15'
              : 'text-[var(--text-muted)] hover:text-rose-400 hover:bg-white/5'
          }`}
        >
          <ThumbsDown size={12} className={downVoted ? 'fill-current' : ''} />
        </button>

        {/* Optional 1-click "Why good / Save style" trigger after thumbs up */}
        {upVoted && !showPositiveReasons && (
          <button
            type="button"
            data-testid="rating-teach-positive"
            onClick={(e) => {
              e.stopPropagation();
              setShowPositiveReasons(true);
            }}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 transition-colors cursor-pointer"
          >
            <Sparkles size={10} />
            <span>{ru ? 'Закрепить стиль' : 'Reinforce style'}</span>
          </button>
        )}

        {/* Toast confirmation */}
        {toast && (
          <span
            data-testid="feedback-toast"
            className="text-[11px] text-emerald-400 font-medium ml-1 flex items-center gap-1 animate-fadeIn"
          >
            <Check size={11} />
            <span>{toast}</span>
          </span>
        )}
      </div>

      {/* Positive style reinforcement panel */}
      {showPositiveReasons && (
        <div
          data-testid="feedback-positive-panel"
          className="mt-1 p-3 rounded-xl bg-[var(--surface)] border border-emerald-500/30 shadow-lg max-w-sm space-y-2 z-10"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--text)]">
              {ru ? 'Что сработало хорошо?' : 'What worked well?'}
            </span>
            <button
              type="button"
              aria-label={t.feedback_cancel || 'Cancel'}
              onClick={handleCancel}
              className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              <X size={12} />
            </button>
          </div>
          <div className="flex flex-wrap gap-1">
            {LIKE_REASONS.map((reason) => {
              const isSelected = selectedLikeReasons.includes(reason.id);
              return (
                <button
                  key={reason.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={(e) => toggleLikeReason(reason.id, e)}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors border cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-white/[0.03] text-[var(--text-muted)] border-white/[0.08] hover:text-[var(--text)] hover:border-white/20'
                  }`}
                >
                  {ru ? reason.ru : reason.en}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            value={likeNote}
            onChange={(e) => setLikeNote(e.target.value)}
            placeholder={ru ? 'Почему ответ удачный (необязательно)…' : 'Why this answer worked (optional)…'}
            className="w-full px-2.5 py-1 text-[11px] rounded bg-white/[0.04] border border-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-emerald-500/50"
          />
          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={handleCancel}
              className="px-2 py-1 rounded text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
            >
              {t.feedback_cancel || (ru ? 'Отмена' : 'Cancel')}
            </button>
            <button
              type="button"
              disabled={isSaving || (selectedLikeReasons.length === 0 && !likeNote.trim())}
              onClick={handleSavePositiveFeedback}
              className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-emerald-500 text-black hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
            >
              <Send size={11} />
              <span>{ru ? 'Запомнить стиль' : 'Save style'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Dislike reasons multi-select panel */}
      {showReasons && (
        <div
          data-testid="feedback-reasons-panel"
          className="mt-1 p-3 rounded-xl bg-[var(--surface)] border border-[var(--border)] shadow-lg max-w-sm space-y-2 z-10"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--text)]">
              {t.feedback_reasons_title || 'Что не так с ответом?'}
            </span>
            <button
              type="button"
              data-testid="feedback-cancel-btn"
              aria-label={t.feedback_cancel || 'Cancel'}
              onClick={handleCancel}
              className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              <X size={12} />
            </button>
          </div>

          {/* 12 Reason chips */}
          <div className="flex flex-wrap gap-1 max-h-40 overflow-y-auto pr-0.5">
            {DISLIKE_REASONS.map((reason) => {
              const isSelected = selectedReasons.includes(reason.id);
              // SAFETY: index into Translations with known dynamic key
              const label = (t as unknown as Record<string, string>)[reason.labelKey] ?? reason.id;
              return (
                <button
                  key={reason.id}
                  type="button"
                  data-testid={`feedback-reason-${reason.id}`}
                  aria-pressed={isSelected}
                  onClick={(e) => toggleReason(reason.id, e)}
                  className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors border cursor-pointer ${
                    isSelected
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      : 'bg-white/[0.03] text-[var(--text-muted)] border-white/[0.08] hover:text-[var(--text)] hover:border-white/20'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {/* Optional Note input */}
          <input
            type="text"
            data-testid="feedback-note-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={
              t.feedback_note_placeholder ||
              'Дополнительное пожелание к стилю (необязательно)...'
            }
            className="w-full px-2.5 py-1 text-[11px] rounded bg-white/[0.04] border border-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
          />

          {/* Actions */}
          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={handleCancel}
              className="px-2 py-1 rounded text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
            >
              {t.feedback_cancel || 'Отмена'}
            </button>
            <button
              type="button"
              data-testid="feedback-submit-btn"
              disabled={isSaving || (selectedReasons.length === 0 && !note.trim())}
              onClick={handleSaveFeedback}
              className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer shadow-sm"
            >
              <Send size={11} />
              <span>{t.feedback_submit || 'Сохранить правило'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
