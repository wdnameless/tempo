import { describe, it, expect, beforeEach } from 'vitest';
import { resetSettingsCacheForTesting } from '../settings';
import { saveLiveSettings } from '../liveSettings';
import {
  createLiveSession,
  appendTurnToLiveSession,
  loadLiveSessions,
  deleteLiveSession,
  clearAllLiveSessions,
  pruneLiveSessions,
  pruneExpiredLiveSessionsNow,
  buildPreviousSessionContext,
} from '../liveSessions';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('liveSessions persistent memory and auto-cleanup', () => {
  beforeEach(() => {
    resetSettingsCacheForTesting();
  });

  it('persists sessions, auto-titles from first user message, and builds continuity context', async () => {
    const t0 = 1_700_000_000_000;
    const s1 = createLiveSession('Новая сессия', t0);
    appendTurnToLiveSession(
      s1.id,
      { id: 'u1', role: 'user', text: 'Проверь ветку master в репозитории Tempo', final: true, at: t0 + 1000 },
      t0 + 1000,
    );
    appendTurnToLiveSession(
      s1.id,
      { id: 'm1', role: 'model', text: 'Ветка master чистая, последний коммит fcaa5e7.', final: true, at: t0 + 2000 },
      t0 + 2000,
    );

    const list = loadLiveSessions(t0 + 5000);
    expect(list.length).toBe(1);
    expect(list[0].title).toContain('Проверь ветку master');
    expect(list[0].turns.length).toBe(2);

    const s2 = createLiveSession('Новая сессия', t0 + 10_000);
    expect(buildPreviousSessionContext(s2.id, t0 + 10_000)).toBeUndefined();
    expect(buildPreviousSessionContext('deleted', t0 + 10_000)).toBeUndefined();
    const ctx = buildPreviousSessionContext(s1.id, t0 + 10_000);
    expect(ctx).toBeDefined();
    expect(ctx).toContain('Проверь ветку master');
    expect(ctx).toContain('fcaa5e7');

    // Disabling injectPreviousContext suppresses injection
    await saveLiveSettings({ injectPreviousContext: false });
    expect(buildPreviousSessionContext(s1.id, t0 + 10_000)).toBeUndefined();
  });

  it('auto-prunes expired sessions based on autoCleanupDays and caps maxSavedSessions', async () => {
    const now = 1_750_000_000_000;
    const pruned = pruneLiveSessions(
      [
        { id: 'old', title: 'Old', createdAt: now - 40 * DAY_MS, updatedAt: now - 40 * DAY_MS, turns: [] },
        { id: 'recent', title: 'Recent', createdAt: now - 3 * DAY_MS, updatedAt: now - 3 * DAY_MS, turns: [] },
        { id: 'newest', title: 'Newest', createdAt: now - 1000, updatedAt: now - 1000, turns: [] },
      ],
      { autoCleanupDays: 14, maxSavedSessions: 2 },
      now,
    );
    expect(pruned.map((s) => s.id)).toEqual(['newest', 'recent']);

    await saveLiveSettings({ autoCleanupDays: 30 });
    const oldSession = createLiveSession('Старая', now - 10 * DAY_MS);
    appendTurnToLiveSession(
      oldSession.id,
      { id: 'o1', role: 'user', text: 'Давний вопрос', final: true, at: now - 10 * DAY_MS },
      now - 10 * DAY_MS,
    );
    const freshSession = createLiveSession('Свежая', now - 1000);
    appendTurnToLiveSession(
      freshSession.id,
      { id: 'f1', role: 'user', text: 'Свежий вопрос', final: true, at: now - 500 },
      now - 500,
    );

    // Lower retention window to 7 days and run manual prune
    await saveLiveSettings({ autoCleanupDays: 7 });
    const res = pruneExpiredLiveSessionsNow(now);
    expect(res.removedCount).toBe(1);
    expect(res.remainingCount).toBe(1);
    expect(loadLiveSessions(now)[0].id).toBe(freshSession.id);
  });

  it('respects saveSessions=false and supports delete + clear', async () => {
    await saveLiveSettings({ saveSessions: false });
    const s = createLiveSession('Ephemeral', 1000);
    appendTurnToLiveSession(s.id, { id: 'e1', role: 'user', text: 'Do not save', final: true, at: 1001 }, 1001);
    expect(loadLiveSessions(2000)).toEqual([]);

    await saveLiveSettings({ saveSessions: true });
    const kept = createLiveSession('Kept', 3000);
    expect(loadLiveSessions(3001).length).toBe(1);
    deleteLiveSession(kept.id, 3002);
    expect(loadLiveSessions(3003).length).toBe(0);

    createLiveSession('One', 4000);
    createLiveSession('Two', 4001);
    clearAllLiveSessions();
    expect(loadLiveSessions(4002).length).toBe(0);
  });

  it('B1 privateMode suppresses session saving and previous-context injection', async () => {
    const t0 = 1_760_000_000_000;
    const saved = createLiveSession('Public Session', t0);
    appendTurnToLiveSession(
      saved.id,
      { id: 'pub-1', role: 'user', text: 'Обычный диалог до приватного режима', final: true, at: t0 + 100 },
      t0 + 100,
    );
    expect(buildPreviousSessionContext(saved.id, t0 + 200)).toContain('Обычный диалог');

    await saveLiveSettings({ privateMode: true, saveSessions: true, injectPreviousContext: true });
    // Previous context injection must be disabled in private mode.
    expect(buildPreviousSessionContext(saved.id, t0 + 300)).toBeUndefined();

    // Creating a session or appending turns in private mode must not persist anything new.
    const priv = createLiveSession('Private', t0 + 400);
    appendTurnToLiveSession(
      priv.id,
      { id: 'priv-1', role: 'user', text: 'Секретный разговор', final: true, at: t0 + 500 },
      t0 + 500,
    );
    const all = loadLiveSessions(t0 + 600);
    expect(all.map((s) => s.id)).toEqual([saved.id]);
    expect(all[0].turns.some((t) => t.text.includes('Секретный разговор'))).toBe(false);
  });
});
