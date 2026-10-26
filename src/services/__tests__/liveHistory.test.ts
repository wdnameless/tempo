import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadLiveHistory, appendLiveHistory, clearLiveHistory, LIVE_HISTORY_LIMIT } from '../liveHistory';
import { setPref, resetSettingsCacheForTesting } from '../settings';
import type { LiveTurn } from '../liveVoice';

const turn = (over: Partial<LiveTurn> = {}): LiveTurn => ({
  id: `t-${Math.random()}`,
  role: 'user',
  text: 'hello',
  final: true,
  at: 1000,
  ...over,
});

describe('liveHistory', () => {
  beforeEach(() => {
    resetSettingsCacheForTesting();
    vi.clearAllMocks();
  });

  it('returns empty list when nothing stored', () => {
    expect(loadLiveHistory()).toEqual([]);
  });

  it('appends final turns and skips interim + empty', () => {
    appendLiveHistory(turn({ id: 'a', text: 'one' }), 1);
    appendLiveHistory(turn({ id: 'b', text: 'two', final: false }), 1);
    appendLiveHistory(turn({ id: 'c', text: '   ' }), 1);
    const loaded = loadLiveHistory();
    expect(loaded.map((e) => e.id)).toEqual(['a']);
    expect(loaded[0].session).toBe(1);
  });

  it('dedupes by turn id', () => {
    appendLiveHistory(turn({ id: 'a', text: 'one' }), 1);
    appendLiveHistory(turn({ id: 'a', text: 'one-again' }), 1);
    expect(loadLiveHistory()).toHaveLength(1);
  });

  it('caps at LIVE_HISTORY_LIMIT, newest last', () => {
    for (let i = 0; i < LIVE_HISTORY_LIMIT + 10; i += 1) {
      appendLiveHistory(turn({ id: `t${i}`, text: `m${i}` }), 1);
    }
    const loaded = loadLiveHistory();
    expect(loaded).toHaveLength(LIVE_HISTORY_LIMIT);
    expect(loaded[0].id).toBe('t10');
    expect(loaded[loaded.length - 1].id).toBe(`t${LIVE_HISTORY_LIMIT + 9}`);
  });

  it('drops malformed rows on load', async () => {
    await setPref('tempo_live_history_v1', [
      { id: 'ok', role: 'user', text: 'hi', at: 1, session: 1 },
      { id: 'bad-role', role: 'system', text: 'x', at: 1, session: 1 },
      'not-an-object',
      null,
    ]);
    expect(loadLiveHistory().map((e) => e.id)).toEqual(['ok']);
  });

  it('clearLiveHistory empties the store', () => {
    appendLiveHistory(turn({ id: 'a' }), 1);
    clearLiveHistory();
    expect(loadLiveHistory()).toEqual([]);
  });
});
