import { describe, expect, it, vi } from 'vitest';
import { completeWithJournal } from '../src/completion';
import { EMPTY_STATS, recordDone, type StatsData } from '../src/stats';

describe('completeWithJournal', () => {
  const sampleDate = new Date(2026, 9, 8, 9, 30, 0);

  const makeInitialStats = (): StatsData => ({
    sessions: [{ at: '2026-10-07T10:00:00', minutes: 25, phase: 'focus' }],
    done: [{ at: '2026-10-07T08:00:00', id: 'a1', label: 'Warmup' }],
    days: { '2026-10-07': { sessions: 1, minutes: 25, done: 1 } },
    retentionDays: 400,
  });

  it('applies recordStats when journalEnabled is true and writeJournal succeeds', async () => {
    const initial = makeInitialStats();
    const writeJournal = vi.fn().mockResolvedValue(true);
    const recordStats = vi.fn((s: StatsData) => recordDone(s, sampleDate, 'a2', 'Stretch'));

    const res = await completeWithJournal({
      stats: initial,
      journalEnabled: true,
      writeJournal,
      recordStats,
    });

    expect(writeJournal).toHaveBeenCalledTimes(1);
    expect(recordStats).toHaveBeenCalledTimes(1);
    expect(recordStats).toHaveBeenCalledWith(initial);
    expect(res.journalOk).toBe(true);
    expect(res.stats.done).toHaveLength(2);
    expect(res.stats.done[1]).toEqual({
      at: '2026-10-08T09:30:00',
      id: 'a2',
      label: 'Stretch',
    });
  });

  it('returns unchanged stats and journalOk false when writeJournal resolves to false', async () => {
    const initial = makeInitialStats();
    const expectedSnapshot = makeInitialStats();
    const writeJournal = vi.fn().mockResolvedValue(false);
    const recordStats = vi.fn((s: StatsData) => recordDone(s, sampleDate, 'a2', 'Stretch'));

    const res = await completeWithJournal({
      stats: initial,
      journalEnabled: true,
      writeJournal,
      recordStats,
    });

    expect(writeJournal).toHaveBeenCalledTimes(1);
    expect(recordStats).not.toHaveBeenCalled();
    expect(res.journalOk).toBe(false);
    expect(res.stats).toEqual(expectedSnapshot);
  });

  it('returns unchanged stats and journalOk false when writeJournal throws', async () => {
    const initial = makeInitialStats();
    const expectedSnapshot = makeInitialStats();
    const writeJournal = vi.fn().mockRejectedValue(new Error('disk full'));
    const recordStats = vi.fn((s: StatsData) => recordDone(s, sampleDate, 'a2', 'Stretch'));

    const res = await completeWithJournal({
      stats: initial,
      journalEnabled: true,
      writeJournal,
      recordStats,
    });

    expect(writeJournal).toHaveBeenCalledTimes(1);
    expect(recordStats).not.toHaveBeenCalled();
    expect(res.journalOk).toBe(false);
    expect(res.stats).toEqual(expectedSnapshot);
  });

  it('skips writeJournal and applies recordStats when journalEnabled is false', async () => {
    const initial = EMPTY_STATS;
    const writeJournal = vi.fn().mockResolvedValue(true);
    const recordStats = vi.fn((s: StatsData) => recordDone(s, sampleDate, 'a2', 'Stretch'));

    const res = await completeWithJournal({
      stats: initial,
      journalEnabled: false,
      writeJournal,
      recordStats,
    });

    expect(writeJournal).not.toHaveBeenCalled();
    expect(recordStats).toHaveBeenCalledTimes(1);
    expect(res.journalOk).toBe(true);
    expect(res.stats.done).toHaveLength(1);
  });
});
