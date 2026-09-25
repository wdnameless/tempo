export interface SessionRecord {
  at: string; // ISO local: YYYY-MM-DDTHH:mm:ss
  minutes: number;
  phase: 'focus';
}

export interface DoneRecord {
  at: string; // ISO local: YYYY-MM-DDTHH:mm:ss
  id: string;
  label: string;
}

export interface DayAggregate {
  sessions: number;
  minutes: number;
  done: number;
}

export interface StatsData {
  sessions: SessionRecord[]; // сырые события, обрезаются по retention
  done: DoneRecord[];
  days: Record<string, DayAggregate>; // ключ YYYY-MM-DD (локальный)
  retentionDays: number; // 400 по умолчанию
}

export const EMPTY_STATS: StatsData = {
  sessions: [],
  done: [],
  days: {},
  retentionDays: 400,
};

export function normalizeStats(raw?: Partial<StatsData> | null): StatsData {
  if (!raw || typeof raw !== 'object') {
    return { ...EMPTY_STATS };
  }
  return {
    sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
    done: Array.isArray(raw.done) ? raw.done : [],
    days: raw.days && typeof raw.days === 'object' ? raw.days : {},
    retentionDays:
      typeof raw.retentionDays === 'number' && raw.retentionDays > 0 ? raw.retentionDays : 400,
  };
}

export function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toLocalISOString(d: Date): string {
  const datePart = toLocalDateKey(d);
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${datePart}T${h}:${min}:${s}`;
}

/** Pure: adds a completed focus session and updates the day aggregate */
export function recordSession(stats: StatsData, at: Date, minutes: number): StatsData {
  const s = normalizeStats(stats);
  const dateKey = toLocalDateKey(at);
  const prevDay = s.days[dateKey] || { sessions: 0, minutes: 0, done: 0 };

  const newSession: SessionRecord = {
    at: toLocalISOString(at),
    minutes,
    phase: 'focus',
  };

  const newDay: DayAggregate = {
    sessions: prevDay.sessions + 1,
    minutes: prevDay.minutes + minutes,
    done: prevDay.done,
  };

  return {
    ...s,
    sessions: [...s.sessions, newSession],
    days: {
      ...s.days,
      [dateKey]: newDay,
    },
  };
}

/** Pure: adds an alarm completion (deduplicated within 60s for same id) and updates day aggregate */
export function recordDone(stats: StatsData, at: Date, id: string, label: string): StatsData {
  const s = normalizeStats(stats);
  const atMs = at.getTime();

  const isDuplicate = s.done.some(
    (r) => r.id === id && Math.abs(new Date(r.at).getTime() - atMs) < 60_000,
  );
  if (isDuplicate) {
    return s;
  }

  const dateKey = toLocalDateKey(at);
  const prevDay = s.days[dateKey] || { sessions: 0, minutes: 0, done: 0 };

  const newDone: DoneRecord = {
    at: toLocalISOString(at),
    id,
    label,
  };

  const newDay: DayAggregate = {
    sessions: prevDay.sessions,
    minutes: prevDay.minutes,
    done: prevDay.done + 1,
  };

  return {
    ...s,
    done: [...s.done, newDone],
    days: {
      ...s.days,
      [dateKey]: newDay,
    },
  };
}

/** Pure: removes completion records of an alarm for a specific local day and decrements day aggregate */
export function unrecordDone(stats: StatsData, id: string, dayKey: string): StatsData {
  const s = normalizeStats(stats);
  const matching = s.done.filter(
    (r) => r.id === id && (r.at.startsWith(dayKey) || toLocalDateKey(new Date(r.at)) === dayKey),
  );
  if (matching.length === 0) {
    return s;
  }

  const newDone = s.done.filter(
    (r) => !(r.id === id && (r.at.startsWith(dayKey) || toLocalDateKey(new Date(r.at)) === dayKey)),
  );
  const removedCount = matching.length;
  const prevDay = s.days[dayKey];
  const days = { ...s.days };

  if (prevDay) {
    days[dayKey] = {
      ...prevDay,
      done: Math.max(0, prevDay.done - removedCount),
    };
  }

  return {
    ...s,
    done: newDone,
    days,
  };
}

/** Pure: removes raw events older than retentionDays; day aggregates stay intact */
export function pruneStats(stats: StatsData, now: Date): StatsData {
  const s = normalizeStats(stats);
  const retentionDays = s.retentionDays || 400;
  const cutoffMs = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;

  const sessions = s.sessions.filter((rec) => new Date(rec.at).getTime() >= cutoffMs);
  const done = s.done.filter((rec) => new Date(rec.at).getTime() >= cutoffMs);

  return {
    ...s,
    sessions,
    done,
  };
}

export interface StatsSummary {
  sessions: number;
  minutes: number;
  done: number;
  streak: number;
  perDay: { date: string; minutes: number; done: number }[];
}

export function calculateStreak(days: Record<string, DayAggregate>, now: Date): number {
  const todayKey = toLocalDateKey(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = toLocalDateKey(yesterday);

  const hasSessions = (k: string) => (days[k]?.sessions || 0) > 0;

  let cursor: Date;
  if (hasSessions(todayKey)) {
    cursor = new Date(now);
  } else if (hasSessions(yesterdayKey)) {
    cursor = yesterday;
  } else {
    return 0;
  }

  let streak = 0;
  while (hasSessions(toLocalDateKey(cursor))) {
    streak++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/** Summarise stats for 1, 7 or 30 trailing days ending at `now` */
export function summarise(stats: StatsData, now: Date, days: number): StatsSummary {
  const s = normalizeStats(stats);
  const safeDays = Math.max(1, Math.round(days));
  const perDay: { date: string; minutes: number; done: number }[] = [];

  let totalSessions = 0;
  let totalMinutes = 0;
  let totalDone = 0;

  for (let i = safeDays - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const dateKey = toLocalDateKey(d);
    const agg = s.days[dateKey];
    const dayMinutes = agg?.minutes || 0;
    const dayDone = agg?.done || 0;
    const daySessions = agg?.sessions || 0;

    perDay.push({
      date: dateKey,
      minutes: dayMinutes,
      done: dayDone,
    });

    totalSessions += daySessions;
    totalMinutes += dayMinutes;
    totalDone += dayDone;
  }

  const streak = calculateStreak(s.days, now);

  return {
    sessions: totalSessions,
    minutes: totalMinutes,
    done: totalDone,
    streak,
    perDay,
  };
}

export function formatMinutes(total: number, locale: 'ru' | 'en'): string {
  const t = Math.max(0, Math.round(total));
  const h = Math.floor(t / 60);
  const m = t % 60;
  if (locale === 'ru') {
    if (h === 0) return `${m} мин`;
    if (m === 0) return `${h} ч`;
    return `${h} ч ${m} мин`;
  } else {
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  }
}

export function pluralSessions(n: number, locale: 'ru' | 'en'): string {
  const num = Math.max(0, Math.round(n));
  if (locale === 'ru') {
    const mod100 = num % 100;
    const mod10 = num % 10;
    let word = 'сессий';
    if (mod100 < 11 || mod100 > 19) {
      if (mod10 === 1) {
        word = 'сессия';
      } else if (mod10 >= 2 && mod10 <= 4) {
        word = 'сессии';
      }
    }
    return `${num} ${word}`;
  } else {
    return `${num} ${num === 1 ? 'session' : 'sessions'}`;
  }
}
