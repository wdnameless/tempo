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
  Download,
  Search,
  Send,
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
  appendTurn,
  type SessionSummary,
  type SessionDetail,
  type ScoreRecord,
  type Invoker,
} from '../../services/interview/history';
import {
  exportSessionsToJson,
  exportSessionsToMarkdown,
  exportSingleSessionToJson,
  exportSingleSessionToMarkdown,
  filterSessions,
  downloadFile,
} from '../../services/interview/historyExport';
import { requestScore } from '../../services/interview/scoring';
import type { TurnRole } from '../../services/interview/session';
import { TurnBubble } from './TurnBubble';
import { RatingButtons } from './RatingButtons';
import { detectAnswerMode, splitThought } from '../../services/interview/livecode';
import { ThoughtTrace } from './ThoughtTrace';
import { LivecodeBlock } from './LivecodeBlock';
import { sanitizeErrorMessage } from '../../services/interview/answers';
export interface HistoryPanelProps {
  invoker?: Invoker;
}

export function HistoryPanel({ invoker }: HistoryPanelProps): React.ReactElement {
  const t = I18nService.t();
  const isRu = I18nService.getLang() === 'ru';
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
  const [searchQuery, setSearchQuery] = useState('');
  const [detailsCache, setDetailsCache] = useState<Record<string, SessionDetail>>({});
  const [manualText, setManualText] = useState('');
  const [manualRole, setManualRole] = useState<'question' | 'note'>('question');
  const [sendingManual, setSendingManual] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);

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
          setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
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
        if (!cancelled && d) {
          setDetail(d);
          setDetailsCache((prev) => ({ ...prev, [d.session.id]: d }));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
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
  // Prefetch session details for search across turn texts and quick export
  useEffect(() => {
    if (!hasBackend || sessions.length === 0) return;
    let cancelled = false;

    const unbacked = sessions.filter((s) => !detailsCache[s.id]);
    if (unbacked.length === 0) return;

    void Promise.all(
      unbacked.map((s) =>
        getSession(activeInvoker, s.id)
          .then((d) => {
            if (!cancelled && d) {
              setDetailsCache((prev) => ({ ...prev, [s.id]: d }));
            }
          })
          .catch(() => {}),
      ),
    );

    return () => {
      cancelled = true;
    };
  }, [hasBackend, sessions, activeInvoker, detailsCache]);

  // Export all sessions
  const handleExportAll = async () => {
    if (sessions.length === 0 || exportingAll) return;
    setExportingAll(true);
    try {
      const fullDetails: SessionDetail[] = [];
      for (const s of sessions) {
        let d: SessionDetail | undefined = detailsCache[s.id];
        if (!d) {
          const fetched = await getSession(activeInvoker, s.id);
          if (fetched) {
            d = fetched;
            setDetailsCache((prev) => ({ ...prev, [s.id]: fetched }));
          }
        }
        if (d) fullDetails.push(d);
      }
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadFile(`interview-chats-${dateStr}.json`, exportSessionsToJson(fullDetails), 'application/json');
      downloadFile(`interview-chats-${dateStr}.md`, exportSessionsToMarkdown(fullDetails), 'text/markdown');
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    } finally {
      setExportingAll(false);
    }
  };

  // Export single chat
  const handleExportSingle = () => {
    if (!currentDetail) return;
    const dateStr = new Date().toISOString().slice(0, 10);
    downloadFile(
      `interview-chats-${dateStr}.json`,
      exportSingleSessionToJson(currentDetail),
      'application/json',
    );
    downloadFile(
      `interview-chats-${dateStr}.md`,
      exportSingleSessionToMarkdown(currentDetail),
      'text/markdown',
    );
  };

  // Manual turn sender in thread
  const handleSendManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = manualText.trim();
    if (!currentDetail || !text || sendingManual) return;
    setSendingManual(true);
    try {
      await appendTurn(activeInvoker, currentDetail.session.id, manualRole, text);
      setManualText('');
      const updated = await getSession(activeInvoker, currentDetail.session.id);
      if (updated) {
        setDetail(updated);
        setDetailsCache((prev) => ({ ...prev, [updated.session.id]: updated }));
      }
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
    } finally {
      setSendingManual(false);
    }
  };

  const filteredSessions = filterSessions(sessions, searchQuery, detailsCache);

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
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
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
        setErrorMessage(sanitizeErrorMessage(t.interviewScoreError));
      }
    } catch (err) {
      setErrorMessage(sanitizeErrorMessage(err instanceof Error ? err.message : String(err)));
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
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MessageSquare size={15} className="text-[var(--accent)]" />
            <h3 className="text-xs font-semibold">{t.interviewHistoryTitle}</h3>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="history-export-all"
              onClick={() => void handleExportAll()}
              disabled={sessions.length === 0 || exportingAll}
              title={t.historyExport_all || 'Экспорт всех'}
              aria-label={t.historyExport_all || 'Экспорт всех'}
              className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--accent)] hover:bg-white/5 disabled:opacity-40 transition-colors"
            >
              <Download size={11} className={exportingAll ? 'animate-bounce' : ''} />
              <span>{t.historyExport_all || 'Экспорт'}</span>
            </button>
            <span className="text-[10px] text-[var(--text-muted)] font-mono">
              {filteredSessions.length}
            </span>
          </div>
        </div>

        {/* Search box */}
        <div className="px-3 py-2 border-b border-[var(--border)] bg-[var(--surface)]/30">
          <div className="relative flex items-center">
            <Search size={12} className="absolute left-2.5 text-[var(--text-muted)] pointer-events-none" />
            <input
              type="text"
              data-testid="history-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.historySearch_placeholder || 'Поиск по истории...'}
              aria-label={t.historySearch_placeholder || 'Поиск по истории...'}
              className="w-full bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] pl-7 pr-7 py-1.5 rounded-lg border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 text-[var(--text-muted)] hover:text-[var(--text)] p-0.5"
                aria-label="Clear search"
              >
                <X size={11} />
              </button>
            )}
          </div>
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
          ) : filteredSessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full p-6 text-center text-[var(--text-muted)]">
              <Search size={22} className="mb-2 opacity-30" />
              <p className="text-xs">{t.historySearch_empty || (isRu ? 'Сессии не найдены' : 'No sessions found')}</p>
            </div>
          ) : (
            <ul role="list" className="divide-y divide-[var(--border)]/30">
              {filteredSessions.map((session) => {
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
              <div className="flex items-center gap-2">
                <span className="text-xs text-[var(--text-muted)] font-mono">
                  {currentDetail.turns.length} {t.interviewHistoryTurns}
                </span>
                <button
                  type="button"
                  data-testid="thread-export"
                  onClick={handleExportSingle}
                  title={t.threadExport_button || 'Экспорт чата'}
                  aria-label={t.threadExport_button || 'Экспорт чата'}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] hover:bg-white/5 transition-colors shadow-sm"
                >
                  <Download size={12} />
                  <span>{t.threadExport_button || 'Экспорт'}</span>
                </button>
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
                currentDetail.turns.map((turn) => {
                  const isAnswer = turn.role === 'answer';
                  const detectedMode = isAnswer ? detectAnswerMode(turn.text) : 'interview';
                  const { spoken } = isAnswer ? splitThought(turn.text) : { spoken: '' };

                  return (
                    <div key={turn.id} className="space-y-1">
                      {isAnswer && detectedMode === 'thought' ? (
                        <div className="space-y-2">
                          <ThoughtTrace text={turn.text} />
                          {spoken ? (
                            <div className="flex justify-start">
                              <div className="max-w-[85%] rounded-2xl p-4 bg-[var(--card)] border border-[var(--border)] text-[var(--text)] shadow-sm text-xs leading-relaxed whitespace-pre-wrap font-sans">
                                {spoken}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      ) : isAnswer && detectedMode === 'livecode' ? (
                        <div className="flex justify-start">
                          <div className="max-w-[85%] w-full">
                            <LivecodeBlock text={turn.text} />
                          </div>
                        </div>
                      ) : (
                        <TurnBubble
                          role={turn.role}
                          text={turn.text}
                          invoker={activeInvoker}
                        />
                      )}
                      {isAnswer && (
                        <div className="flex justify-start pl-10 -mt-2 mb-2">
                          <RatingButtons
                            turnId={turn.id}
                            turnText={turn.text}
                            invoker={activeInvoker}
                          />
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Manual message sender in thread detail */}
            <form
              onSubmit={(e) => void handleSendManual(e)}
              className="p-3 border-t border-[var(--border)] bg-[var(--card)]/40 flex items-center gap-2 shrink-0"
            >
              <div className="flex items-center rounded-lg bg-[var(--surface)] border border-[var(--border)] p-0.5 shrink-0 text-[11px]">
                <button
                  type="button"
                  onClick={() => setManualRole('question')}
                  className={`px-2 py-1 rounded-md transition-colors ${
                    manualRole === 'question'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {t.threadSend_roleQuestion || 'Вопрос'}
                </button>
                <button
                  type="button"
                  onClick={() => setManualRole('note')}
                  className={`px-2 py-1 rounded-md transition-colors ${
                    manualRole === 'note'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {t.threadSend_roleNote || 'Заметка'}
                </button>
              </div>
              <input
                type="text"
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder={t.threadSend_placeholder || 'Введите сообщение или заметку...'}
                aria-label={t.threadSend_placeholder || 'Введите сообщение или заметку...'}
                className="flex-1 bg-[var(--surface)] text-xs text-[var(--text)] placeholder-[var(--text-muted)] px-3 py-2 rounded-xl border border-[var(--border)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
              />
              <button
                type="submit"
                data-testid="thread-send"
                disabled={!manualText.trim() || sendingManual}
                aria-label={t.threadSend_send || 'Отправить'}
                title={t.threadSend_send || 'Отправить'}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 transition-opacity shrink-0 shadow-sm"
              >
                {sendingManual ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Send size={13} />
                )}
                <span>{t.threadSend_send || 'Отправить'}</span>
              </button>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
