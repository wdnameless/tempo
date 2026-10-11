import {
  clearTranslateHistory,
  deleteTranslateHistory,
  insertTranslateHistory,
  listTranslateHistory,
  TRANSLATE_HISTORY_CAP,
  type TranslateHistoryRow,
} from './db';

export interface TranslateHistoryEntry {
  id: string;
  source: string;
  target: string;
  src_text: string;
  trans: string;
  translated_at: string;
}

export interface RestoredHistoryState {
  pair: {
    source: string;
    target: string;
  };
  srcText: string;
  trans: string;
}

export { TRANSLATE_HISTORY_CAP };

type HistoryListener = () => void;
const listeners = new Set<HistoryListener>();

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch (err) {
      console.error('Translate history listener error:', err);
    }
  }
}

export function subscribeTranslateHistory(listener: HistoryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function addHistoryEntry(
  source: string,
  target: string,
  srcText: string,
  trans: string,
): Promise<TranslateHistoryEntry> {
  const trimmedSrc = srcText.trim();
  const trimmedTrans = trans.trim();
  if (!trimmedSrc || !trimmedTrans) {
    throw new Error('empty: source and translated text cannot be empty');
  }

  const row = await insertTranslateHistory({
    source: source.trim() || 'auto',
    target: target.trim(),
    src_text: trimmedSrc,
    trans: trimmedTrans,
    translated_at: new Date().toISOString(),
  });

  notifyListeners();
  return {
    id: row.id,
    source: row.source,
    target: row.target,
    src_text: row.src_text,
    trans: row.trans,
    translated_at: row.translated_at,
  };
}

export async function getHistory(limit = TRANSLATE_HISTORY_CAP): Promise<TranslateHistoryEntry[]> {
  const rows = await listTranslateHistory(limit);
  return rows.map((r: TranslateHistoryRow) => ({
    id: r.id,
    source: r.source,
    target: r.target,
    src_text: r.src_text,
    trans: r.trans,
    translated_at: r.translated_at,
  }));
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  await deleteTranslateHistory(id);
  notifyListeners();
}

export async function clearAllHistory(): Promise<void> {
  await clearTranslateHistory();
  notifyListeners();
}

export function restoreHistoryEntry(entry: TranslateHistoryEntry): RestoredHistoryState {
  return {
    pair: {
      source: entry.source,
      target: entry.target,
    },
    srcText: entry.src_text,
    trans: entry.trans,
  };
}
