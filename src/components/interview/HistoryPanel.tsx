// src/components/interview/HistoryPanel.tsx
// History viewer for persisted interview sessions and turns.

import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  MessageSquare,
  Clock,
  Trash2,
  Check,
  X,
  Loader2,
  AlertCircle,
  Award,
} from 'lucide-react';
import { I18nService } from '../../services/i18n';
import { isTauri } from '../../services/platform';
import { AIGateway } from '../../services/aiGateway';
import { StoreService, DEFAULT_AI_SETTINGS } from '../../services/store';
import {
  listSessions,
  getSession,
  deleteSession,
  saveScore,
  listScores,
  type SessionSummary,
  type SessionDetail,
  type ScoreRecord,
  type Invoker,
} from '../../services/interview/history';
import { requestScore } from '../../services/interview/scoring';
import type { TurnRole } from '../../services/interview/session';
import { TurnBubble } from './TurnBubble';
export interface HistoryPanelProps {
  invoker?: Invoker;
}

export function HistoryPanel({ invoker }: HistoryPanelProps): React.ReactElement {
  const t = I18nService.t();
  const hasBackend = Boolean(invoker || isTauri());
  const activeInvoker: Invoker = invoker ?? invoke;

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [scores, setScores] = useState<ScoreRecord[]>([]);
  const [loadingList, setLoadingList] = useState(hasBackend);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [scoringLoading, setScoringLoading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Derive selected detail during render
  const currentDetail = selectedId && detail?.session.id === selectedId ? detail : null;

  // Load session list
  useEffect(() => {
    if (!hasBackend) {
      return;
    }
    let cancelled = false;

    listSessions(activeInvoker)
      .then((data) => {
        if (!cancelled) {
          setSessions(data);
          if (data.length > 0) {
            setSelectedId((prev) => prev ?? data[0].id);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingList(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [hasBackend, activeInvoker]);

  // Load session detail on selection
  useEffect(() => {
    if (!hasBackend || !selectedId) {
      return;
    }
    let cancelled = false;

    getSession(activeInvoker, selectedId)
      .then((d) => {
        if (!cancelled) {
          setDetail(d);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingDetail(false);
        }
      });

    listScores(activeInvoker, selectedId)
      .then((s) => {
        if (!cancelled) {
          setScores(s);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [hasBackend, selectedId, activeInvoker]);

  const handleSelectSession = (id: string) => {
    if (id !== selectedId) {
      setSelectedId(id);
      setLoadingDetail(true);
    }
  };

  // Delete session with two-click confirmation
  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }

    setConfirmDeleteId(null);
    try {
      await deleteSession(activeInvoker, id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (selectedId === id) {
        setSelectedId(null);
        setDetail(null);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
  };

  const handleScoreSession = async () => {
    if (!currentDetail || currentDetail.turns.length === 0 || scoringLoading) return;
    setScoringLoading(true);
    setErrorMessage(null);

    const completeFn = async (system: string, user: string) => {
      const baseUrl = StoreService.getPreference<string>(
        'tempo_ai_base_url',
        DEFAULT_AI_SETTINGS.baseUrl,
      );
      const model = StoreService.getPreference<string>(
        'tempo_ai_model',
        DEFAULT_AI_SETTINGS.model,
      );
      return AIGateway.generateCompletion(system, user, { baseUrl, model });
    };

    try {
      const lang = I18nService.getLang();
      const turns = currentDetail.turns.map((t) => ({
        role: t.role as TurnRole,
        text: t.text,
      }));
      const { score, summary } = await requestScore(completeFn, turns, lang);
      if (score !== null) {
        await saveScore(activeInvoker, currentDetail.session.id, score, summary);
        const updated = await listScores(activeInvoker, currentDetail.session.id);
        setScores(updated);
      } else {
        setErrorMessage(t.interviewScoreError);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setScoringLoading(false);
    }
  };

  const latestScore = scores.length > 0 ? scores[scores.length - 1] : null;
  // If running in plain browser with no backend, show non-Tauri note
  if (!hasBackend) {
    return (
      <div
        data-testid="interview-history"
        className="flex flex-col items-center justify-center h-full w-full p-8 text-center bg-[var(--bg)] text-[var(--text)]"
      >
        <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] flex items-center justify-center mb-3 text-[var(--text-muted)] shadow-sm">
          <Clock size={22} />
        </div>
        <h3 className="text-sm font-semibold mb-1">{t.interviewHistoryTitle}</h3>
        <p className="text-xs text-[var(--text-muted)] max-w-sm">
          {t.interviewHistoryNonTauri}
        </p>
      </div>
    );
  }
  return (
    <div
      data-testid="interview-history"
      className="flex h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-text"
    >
      {/* Session list sidebar */}
      <aside className="w-72 sm:w-80 border-r border-[var(--border)] flex flex-col shrink-0 bg-[var(--card)]/30 backdrop-blur-sm">
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquare size={15} className="text-[var(--accent)]" />
            <h3 className="text-xs font-semibold">{t.interviewHistoryTitle}</h3>
          </div>
          <span className="text-[10px] text-[var(--text-muted)] font-mono">
            {sessions.length}
          </span>
        </div>

        {errorMessage && (
          <div className="p-2 bg-rose-500/10 border-b border-rose-500/20 text-rose-300 text-xs flex items-center gap-1.5">
            <AlertCircle size={13} className="shrink-0" />
            <span className="truncate">{errorMessage}</span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {loadingList ? (
            <div className="flex items-center justify-center p-8 text-[var(--text-muted)]">
              <Loader2 size={18} className="animate-spin" />
            </div>
          ) : sessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full p-6 text-center text-[var(--text-muted)]">
              <MessageSquare size={24} className="mb-2 opacity-40" />
              <p className="text-xs">{t.interviewHistoryEmpty}</p>
            </div>
          ) : (
            <ul role="list" className="divide-y divide-[var(--border)]/30">
              {sessions.map((session) => {
                const isSelected = selectedId === session.id;
                const isConfirming = confirmDeleteId === session.id;
                const formattedDate = new Date(session.updated_at).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                });

                return (
                  <li key={session.id} role="listitem">
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => handleSelectSession(session.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          handleSelectSession(session.id);
                        }
                      }}
                      className={`group w-full text-left px-3.5 py-3 transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--surface)] text-[var(--text)] border-l-2 border-l-[var(--accent)]'
                          : 'hover:bg-white/5 text-[var(--text-muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 mb-1">
                          <span className="text-xs font-semibold text-[var(--text)] truncate">
                            {session.title || t.navInterview}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[10px] text-[var(--text-muted)] font-mono">
                          <span>{formattedDate}</span>
                          {isSelected && currentDetail && (
                            <span className="px-1.5 py-0.2 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--accent)] font-sans">
                              {currentDetail.session.scenario} · {currentDetail.turns.length} {t.interviewHistoryTurns}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Delete button with inline confirmation */}
                      <div className="shrink-0 flex items-center">
                        {isConfirming ? (
                          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            <button
                              onClick={(e) => void handleDelete(e, session.id)}
                              aria-label={t.interviewHistoryDeleteConfirm}
                              title={t.interviewHistoryDeleteConfirm}
                              className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 transition-colors"
                            >
                              <Check size={11} />
                              <span>{t.interviewHistoryDeleteConfirm}</span>
                            </button>
                            <button
                              onClick={handleCancelDelete}
                              aria-label={t.interviewPromptCancel}
                              title={t.interviewPromptCancel}
                              className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-white/5 transition-colors"
                            >
                              <X size={11} />
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={(e) => void handleDelete(e, session.id)}
                            aria-label={t.interviewHistoryDelete}
                            title={t.interviewHistoryDelete}
                            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-400 hover:bg-rose-500/10 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      {/* Main turn viewer pane */}
      <main className="flex-1 flex flex-col overflow-hidden">
        {loadingDetail ? (
          <div className="flex-1 flex items-center justify-center text-[var(--text-muted)]">
            <Loader2 size={24} className="animate-spin text-[var(--accent)]" />
          </div>
        ) : !selectedId || !currentDetail ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-[var(--text-muted)]">
            <Clock size={32} className="mb-2 opacity-30" />
            <p className="text-xs">{t.interviewHistorySelectSession}</p>
          </div>
        ) : (
          <div className="flex-1 flex flex-col h-full overflow-hidden">
            {/* Header with session summary */}
            {/* Header with session summary & scoring */}
            <div className="px-6 py-3 border-b border-[var(--border)] bg-[var(--card)]/40 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <h2 className="text-xs font-semibold text-[var(--text)]">
                  {currentDetail.session.title || t.navInterview}
                </h2>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--surface)] border border-[var(--border)] text-[var(--accent)] font-medium">
                  {currentDetail.session.scenario}
                </span>
                {latestScore && (
                  <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                    <Award size={11} />
                    <span>{latestScore.score} / 10</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-[var(--text-muted)] font-mono">
                  {currentDetail.turns.length} {t.interviewHistoryTurns}
                </span>
                {currentDetail.turns.length > 0 && (
                  <button
                    onClick={() => void handleScoreSession()}
                    disabled={scoringLoading}
                    aria-label={t.interviewScoreButton}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--accent)] hover:bg-white/5 disabled:opacity-50 transition-colors shadow-sm"
                  >
                    {scoringLoading ? (
                      <Loader2 size={13} className="animate-spin text-[var(--accent)]" />
                    ) : (
                      <Award size={13} />
                    )}
                    <span>
                      {scoringLoading ? t.interviewScoreScoring : t.interviewScoreButton}
                    </span>
                  </button>
                )}
              </div>
            </div>
            {/* Read-only turns feed */}
            <div
              role="log"
              aria-label={t.interviewHistoryTitle}
              className="flex-1 overflow-y-auto p-6 space-y-4"
            >
              {latestScore && latestScore.summary && (
                <div className="p-3.5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] text-xs text-[var(--text)] mb-4 shadow-sm">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-semibold text-xs text-[var(--accent)] flex items-center gap-1.5">
                      <Award size={13} />
                      {t.interviewScoreTitle}
                    </span>
                    <span className="text-[10px] font-bold text-amber-300">
                      {latestScore.score} / 10
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] whitespace-pre-wrap leading-relaxed">
                    {latestScore.summary}
                  </p>
                </div>
              )}
              {currentDetail.turns.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center text-[var(--text-muted)]">
                  <p className="text-xs">{t.interviewEmpty}</p>
                </div>
              ) : (
                currentDetail.turns.map((turn) => (
                  <TurnBubble
                    key={turn.id}
                    role={turn.role}
                    text={turn.text}
                    invoker={activeInvoker}
                  />
                ))
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
