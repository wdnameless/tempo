import type { SessionRecord } from '../types';
import type { StoredSession } from './sessionStore';

export interface DayFocusAggregate {
  /** YYYY-MM-DD in the user's local timezone. */
  day: string;
  totalFocusedSec: number;
  completedSessions: number;
  abandonedSessions: number;
  /**
   * Average rated quality in [1..5], or undefined if none of the day's sessions
   * were rated.
   */
  averageQuality?: number;
}

export interface HistoryDigest {
  /** Trailing calendar days, oldest first. Empty days are included with zeros. */
  days: DayFocusAggregate[];
  /** 24 bins, index 0 = 00:00..00:59 local time. Values are total seconds focused. */
  hourHistogram: number[];
  totals: {
    focusedSec: number;
    sessions: number;
    daysActive: number;
  };
}

const PAD = (n: number) => (n < 10 ? `0${n}` : `${n}`);

export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${PAD(d.getMonth() + 1)}-${PAD(d.getDate())}`;
}

export function buildHistoryDigest(
  sessions: Array<SessionRecord | StoredSession>,
  daysCount = 14,
  now: Date = new Date(),
): HistoryDigest {
  const clampedDays = Math.max(1, Math.min(daysCount, 60));

  // Build the list of target day keys in chronological order.
  const dayKeys: string[] = [];
  for (let i = clampedDays - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    dayKeys.push(localDayKey(d));
  }
  const dayKeySet = new Set(dayKeys);

  const byDay = new Map<
    string,
    { focusedSec: number; completed: number; abandoned: number; qualitySum: number; qualityCount: number }
  >();
  for (const k of dayKeys) {
    byDay.set(k, { focusedSec: 0, completed: 0, abandoned: 0, qualitySum: 0, qualityCount: 0 });
  }

  const hourHistogram = new Array<number>(24).fill(0);
  let totalFocusedSec = 0;
  let totalSessions = 0;

  for (const s of sessions) {
    const raw = s as unknown as Record<string, unknown>;
    const rawStarted = typeof raw.startedAt === 'string'
      ? raw.startedAt
      : typeof raw.started_at === 'string'
        ? raw.started_at
        : null;
    if (!rawStarted) continue;
    const started = new Date(rawStarted);
    if (isNaN(started.getTime())) continue;

    const key = localDayKey(started);
    const rawSec = typeof raw.focusedSec === 'number'
      ? raw.focusedSec
      : typeof raw.duration_sec === 'number'
        ? raw.duration_sec
        : 0;
    const sec = Math.max(0, rawSec || 0);
    if (dayKeySet.has(key)) {
      const bucket = byDay.get(key)!;
      bucket.focusedSec += sec;
      if ('completed' in s && s.completed) bucket.completed += 1;
      else bucket.abandoned += 1;
      const quality = 'quality' in s && typeof s.quality === 'number' ? s.quality : undefined;
      if (quality !== undefined && quality >= 1 && quality <= 5) {
        bucket.qualitySum += quality;
        bucket.qualityCount += 1;
      }

      const h = started.getHours();
      if (h >= 0 && h < 24) {
        hourHistogram[h] += sec;
      }

      totalFocusedSec += sec;
      totalSessions += 1;
    }
  }

  const days: DayFocusAggregate[] = dayKeys.map((day) => {
    const b = byDay.get(day)!;
    return {
      day,
      totalFocusedSec: b.focusedSec,
      completedSessions: b.completed,
      abandonedSessions: b.abandoned,
      averageQuality: b.qualityCount > 0 ? Math.round((b.qualitySum / b.qualityCount) * 10) / 10 : undefined,
    };
  });

  const daysActive = days.filter((d) => d.totalFocusedSec > 0 || d.completedSessions > 0).length;

  return {
    days,
    hourHistogram,
    totals: {
      focusedSec: totalFocusedSec,
      sessions: totalSessions,
      daysActive,
    },
  };
}
