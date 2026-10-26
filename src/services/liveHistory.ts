// src/services/liveHistory.ts
// Persistent spoken history for Gemini Live: final turns only, newest last,
// capped so the prefs row cannot grow without bound.

import type { LiveTurn } from './liveVoice';
import { getPref, setPref } from './settings';

export interface LiveHistoryEntry {
  id: string;
  role: 'user' | 'model';
  text: string;
  at: number;
  /** Wall-clock session marker: turns sharing it were spoken in one call. */
  session: number;
}

/** Hard cap: 200 turns × ~1 KB ≈ 200 KB worst case in one prefs row. */
export const LIVE_HISTORY_LIMIT = 200;
const PREF_KEY = 'tempo_live_history_v1';

function isEntry(v: unknown): v is LiveHistoryEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' &&
    (e.role === 'user' || e.role === 'model') &&
    typeof e.text === 'string' &&
    typeof e.at === 'number' &&
    typeof e.session === 'number'
  );
}

export function loadLiveHistory(): LiveHistoryEntry[] {
  const raw = getPref<unknown>(PREF_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(isEntry);
}

function store(entries: LiveHistoryEntry[]): void {
  void setPref(PREF_KEY, entries.slice(-LIVE_HISTORY_LIMIT));
}

/** Appends one final turn. Interim turns are never stored. */
export function appendLiveHistory(turn: LiveTurn, session: number): LiveHistoryEntry[] {
  if (!turn.final || !turn.text.trim()) return loadLiveHistory();
  const entries = loadLiveHistory();
  if (entries.some((e) => e.id === turn.id)) return entries;
  const next = [...entries, { id: turn.id, role: turn.role, text: turn.text, at: turn.at, session }].slice(
    -LIVE_HISTORY_LIMIT,
  );
  store(next);
  return next;
}

export function clearLiveHistory(): void {
  store([]);
}
