import type { StatsData } from './stats';

export interface CompleteWithJournalOptions {
  stats: StatsData;
  journalEnabled: boolean;
  writeJournal: () => Promise<boolean>;
  recordStats: (s: StatsData) => StatsData;
}

export interface CompleteWithJournalResult {
  stats: StatsData;
  journalOk: boolean;
}

export async function completeWithJournal({
  stats,
  journalEnabled,
  writeJournal,
  recordStats,
}: CompleteWithJournalOptions): Promise<CompleteWithJournalResult> {
  if (!journalEnabled) {
    return { stats: recordStats(stats), journalOk: true };
  }
  try {
    const ok = await writeJournal();
    if (!ok) {
      return { stats, journalOk: false };
    }
  } catch {
    return { stats, journalOk: false };
  }
  return { stats: recordStats(stats), journalOk: true };
}
