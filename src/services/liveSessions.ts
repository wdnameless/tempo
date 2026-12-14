// src/services/liveSessions.ts
// Persistent multi-session memory for Gemini Live Operator:
// stores named conversation threads, auto-prunes expired/excess sessions per
// user retention settings, and formats previous-session context for continuity.

import { getPref, setPref, subscribePrefs } from './settings';
import { loadLiveSettings } from './liveSettings';
import { loadLiveHistory } from './liveHistory';
import type { LiveTurn } from './liveVoice';

export interface LiveSessionTurn {
  id: string;
  role: 'user' | 'model';
  text: string;
  at: number;
}

export interface LiveSessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: LiveSessionTurn[];
}

export interface SessionRetentionPolicy {
  autoCleanupDays: number;
  maxSavedSessions: number;
}

const SESSIONS_PREF_KEY = 'tempo_live_sessions_v1';
const ACTIVE_SESSION_PREF_KEY = 'tempo_live_active_session_v1';
const MAX_TURNS_PER_SESSION = 150;
const CONTEXT_MAX_TURNS = 12;
const CONTEXT_MAX_CHARS = 2400;
const DAY_MS = 24 * 60 * 60 * 1000;

function isTurn(v: unknown): v is LiveSessionTurn {
  if (!v || typeof v !== 'object') return false;
  const t = v as Record<string, unknown>;
  return (
    typeof t.id === 'string' &&
    (t.role === 'user' || t.role === 'model') &&
    typeof t.text === 'string' &&
    typeof t.at === 'number'
  );
}

function isSession(v: unknown): v is LiveSessionRecord {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.id === 'string' &&
    typeof s.title === 'string' &&
    typeof s.createdAt === 'number' &&
    typeof s.updatedAt === 'number' &&
    Array.isArray(s.turns)
  );
}

/** Pure pruning helper: drops sessions older than `autoCleanupDays` (if > 0)
 *  and trims to the newest `maxSavedSessions`. */
export function pruneLiveSessions(
  sessions: LiveSessionRecord[],
  policy: SessionRetentionPolicy,
  now: number = Date.now(),
): LiveSessionRecord[] {
  const cutoff = policy.autoCleanupDays > 0 ? now - policy.autoCleanupDays * DAY_MS : 0;
  const filtered = cutoff > 0 ? sessions.filter((s) => s.updatedAt >= cutoff) : [...sessions];
  filtered.sort((a, b) => b.updatedAt - a.updatedAt);
  const cap = Math.max(1, policy.maxSavedSessions);
  return filtered.slice(0, cap);
}

function deriveTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Новая сессия';
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
}

function readRawSessions(): LiveSessionRecord[] {
  const raw = getPref<unknown>(SESSIONS_PREF_KEY, null);
  if (Array.isArray(raw)) {
    return raw.filter(isSession).map((s) => ({
      ...s,
      turns: s.turns.filter(isTurn).slice(-MAX_TURNS_PER_SESSION),
    }));
  }

  // One-time migration from legacy flat `liveHistory` entries if present.
  const legacy = loadLiveHistory();
  if (legacy.length === 0) return [];
  const bySession = new Map<number, LiveSessionTurn[]>();
  for (const e of legacy) {
    const arr = bySession.get(e.session) ?? [];
    arr.push({ id: e.id, role: e.role, text: e.text, at: e.at });
    bySession.set(e.session, arr);
  }
  const migrated: LiveSessionRecord[] = [];
  for (const [sessTs, turns] of bySession.entries()) {
    const firstUser = turns.find((t) => t.role === 'user');
    const createdAt = turns[0]?.at ?? sessTs;
    const updatedAt = turns[turns.length - 1]?.at ?? sessTs;
    migrated.push({
      id: `session-${sessTs}`,
      title: deriveTitle(firstUser?.text ?? turns[0]?.text ?? 'Предыдущая сессия'),
      createdAt,
      updatedAt,
      turns: turns.slice(-MAX_TURNS_PER_SESSION),
    });
  }
  migrated.sort((a, b) => b.updatedAt - a.updatedAt);
  return migrated;
}

function persistSessions(sessions: LiveSessionRecord[]): void {
  void setPref(SESSIONS_PREF_KEY, sessions);
}

/** Loads sessions with retention policy auto-cleanup applied. */
export function loadLiveSessions(now: number = Date.now()): LiveSessionRecord[] {
  const cfg = loadLiveSettings();
  const raw = readRawSessions();
  const pruned = pruneLiveSessions(
    raw,
    { autoCleanupDays: cfg.autoCleanupDays, maxSavedSessions: cfg.maxSavedSessions },
    now,
  );
  if (pruned.length !== raw.length) {
    persistSessions(pruned);
  }
  return pruned;
}

export function getActiveLiveSessionId(): string | null {
  const val = getPref<unknown>(ACTIVE_SESSION_PREF_KEY, null);
  return typeof val === 'string' && val.trim().length > 0 ? val : null;
}

export function setActiveLiveSessionId(id: string | null): void {
  void setPref(ACTIVE_SESSION_PREF_KEY, id ?? '');
}

export function createLiveSession(title = 'Новая сессия', now: number = Date.now()): LiveSessionRecord {
  const cfg = loadLiveSettings();
  const id = `live-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const record: LiveSessionRecord = {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    turns: [],
  };
  if (cfg.saveSessions) {
    const existing = loadLiveSessions(now);
    const next = pruneLiveSessions(
      [record, ...existing],
      { autoCleanupDays: cfg.autoCleanupDays, maxSavedSessions: cfg.maxSavedSessions },
      now,
    );
    persistSessions(next);
  }
  setActiveLiveSessionId(id);
  return record;
}

/** Appends a final turn to `sessionId` (creating it if needed) when `saveSessions` is on. */
export function appendTurnToLiveSession(
  sessionId: string,
  turn: LiveTurn,
  now: number = Date.now(),
): LiveSessionRecord[] {
  if (!turn.final || !turn.text.trim()) return loadLiveSessions(now);
  const cfg = loadLiveSettings();
  if (!cfg.saveSessions) return loadLiveSessions(now);

  const sessions = loadLiveSessions(now);
  const idx = sessions.findIndex((s) => s.id === sessionId);
  const entry: LiveSessionTurn = {
    id: turn.id,
    role: turn.role,
    text: turn.text.trim(),
    at: turn.at || now,
  };

  let next: LiveSessionRecord[];
  if (idx >= 0) {
    const target = sessions[idx];
    if (target.turns.some((t) => t.id === entry.id)) return sessions;
    const turns = [...target.turns, entry].slice(-MAX_TURNS_PER_SESSION);
    const title =
      target.turns.length === 0 || target.title === 'Новая сессия'
        ? deriveTitle(entry.role === 'user' ? entry.text : target.title)
        : target.title;
    const updated: LiveSessionRecord = {
      ...target,
      title,
      updatedAt: entry.at,
      turns,
    };
    next = [updated, ...sessions.filter((_, i) => i !== idx)];
  } else {
    const created: LiveSessionRecord = {
      id: sessionId,
      title: deriveTitle(entry.text),
      createdAt: entry.at,
      updatedAt: entry.at,
      turns: [entry],
    };
    next = [created, ...sessions];
  }

  const pruned = pruneLiveSessions(
    next,
    { autoCleanupDays: cfg.autoCleanupDays, maxSavedSessions: cfg.maxSavedSessions },
    now,
  );
  persistSessions(pruned);
  setActiveLiveSessionId(sessionId);
  return pruned;
}

export function deleteLiveSession(sessionId: string, now: number = Date.now()): LiveSessionRecord[] {
  const remaining = loadLiveSessions(now).filter((s) => s.id !== sessionId);
  persistSessions(remaining);
  if (getActiveLiveSessionId() === sessionId) {
    setActiveLiveSessionId(remaining[0]?.id ?? null);
  }
  return remaining;
}

export function clearAllLiveSessions(): void {
  persistSessions([]);
  setActiveLiveSessionId(null);
}

export function pruneExpiredLiveSessionsNow(
  now: number = Date.now(),
): { removedCount: number; remainingCount: number } {
  const cfg = loadLiveSettings();
  const raw = readRawSessions();
  const pruned = pruneLiveSessions(
    raw,
    { autoCleanupDays: cfg.autoCleanupDays, maxSavedSessions: cfg.maxSavedSessions },
    now,
  );
  persistSessions(pruned);
  return {
    removedCount: Math.max(0, raw.length - pruned.length),
    remainingCount: pruned.length,
  };
}

/** Formats the active session's recent turns — or if empty, the most recent
 *  previous non-empty session — as a bounded memory block for Gemini Live. */
export function buildPreviousSessionContext(
  activeSessionId?: string | null,
  now: number = Date.now(),
): string | undefined {
  const cfg = loadLiveSettings();
  if (!cfg.injectPreviousContext) return undefined;

  const sessions = loadLiveSessions(now);
  if (sessions.length === 0) return undefined;

  const targetId = activeSessionId ?? getActiveLiveSessionId();
  const active = targetId ? sessions.find((s) => s.id === targetId && s.turns.length > 0) : undefined;
  const source = active ?? sessions.find((s) => s.turns.length > 0);
  if (!source || source.turns.length === 0) return undefined;

  const recent = source.turns.slice(-CONTEXT_MAX_TURNS);
  const lines = recent.map((t) => `${t.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${t.text}`);
  let joined = `Сессия «${source.title}»:\n${lines.join('\n')}`;
  if (joined.length > CONTEXT_MAX_CHARS) {
    joined = `…${joined.slice(joined.length - CONTEXT_MAX_CHARS)}`;
  }
  return joined;
}

export function subscribeLiveSessions(cb: (sessions: LiveSessionRecord[]) => void): () => void {
  return subscribePrefs((key) => {
    if (key === SESSIONS_PREF_KEY || key === ACTIVE_SESSION_PREF_KEY || key.startsWith('tempo_live_')) {
      cb(loadLiveSessions());
    }
  });
}
