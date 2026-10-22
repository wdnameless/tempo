import { repo, type EntityMeta } from './db';
import { dayKey, alarmStreak, calculateAlarmCompletionRate } from './stats';

export type AlarmEventKind = 'fired' | 'snoozed' | 'missed' | 'done';

export interface AlarmEvent {
  id: string;
  alarmId: string;
  label: string;
  kind: AlarmEventKind;
  firedAt: string;
}

export interface AlarmEventRow extends EntityMeta {
  alarm_id: string;
  label: string;
  kind: AlarmEventKind;
  fired_at: string;
}

export interface PerAlarmStat {
  alarmId: string;
  label: string;
  fired: number;
  done: number;
  adherencePct: number;
  trend: 'up' | 'flat' | 'down';
  missStreak: number;
}

export interface AlarmStats {
  fired: number;
  done: number;
  missed: number;
  snoozed: number;
  completionRate: number; // done / max(1, fired) clamped to 0..1
  streakDays: number; // consecutive days with ≥1 'done'
  perAlarm: PerAlarmStat[];
  missedByWeekday: number[]; // [7], 0=Sun
  missedByHour: number[]; // [24]
  worstWeekday: number;
  worstHour: number;
}

const alarmEventsRepo = repo<AlarmEventRow>('alarm_events');

// In-memory set for deduplicating concurrent writes in the same tick/runtime
const recentlyRecorded = new Set<string>();

/** Exported for unit test isolation */
export function _clearRecentlyRecordedForTest(): void {
  recentlyRecorded.clear();
}

function eventFromRow(row: AlarmEventRow): AlarmEvent {
  return {
    id: row.id,
    alarmId: row.alarm_id,
    label: row.label,
    kind: row.kind,
    firedAt: row.fired_at,
  };
}

/**
 * Records an alarm lifecycle event ('fired' | 'snoozed' | 'missed' | 'done').
 * Rules:
 * - `missed` is recorded once per alarm per day (idempotent on open / duplicate calls).
 * - `fired` is deduped to one per alarm per minute (reopening mid-ring must not double-count).
 */
export async function recordAlarmEvent(
  alarmId: string,
  label: string,
  kind: AlarmEventKind,
  firedAt?: string | Date,
): Promise<void> {
  const at = firedAt ? new Date(firedAt) : new Date();
  const firedAtIso = at.toISOString();

  // Deduplication check: in-memory key first to handle concurrent synchronous/async calls
  if (kind === 'missed') {
    const memKey = `missed:${alarmId}:${dayKey(at)}`;
    if (recentlyRecorded.has(memKey)) {
      return;
    }
    const existing = await alarmEventsRepo.all();
    const targetDay = dayKey(at);
    const alreadyMissed = existing.some(
      (e) => e.alarm_id === alarmId && e.kind === 'missed' && dayKey(new Date(e.fired_at)) === targetDay,
    );
    if (alreadyMissed) {
      recentlyRecorded.add(memKey);
      return;
    }
    recentlyRecorded.add(memKey);
  } else if (kind === 'fired') {
    const minuteBucket = Math.floor(at.getTime() / 60_000);
    const memKey = `fired:${alarmId}:${minuteBucket}`;
    if (recentlyRecorded.has(memKey)) {
      return;
    }
    const existing = await alarmEventsRepo.all();
    const alreadyFired = existing.some(
      (e) =>
        e.alarm_id === alarmId &&
        e.kind === 'fired' &&
        Math.floor(new Date(e.fired_at).getTime() / 60_000) === minuteBucket,
    );
    if (alreadyFired) {
      recentlyRecorded.add(memKey);
      return;
    }
    recentlyRecorded.add(memKey);
  }

  await alarmEventsRepo.insert({
    alarm_id: alarmId,
    label,
    kind,
    fired_at: firedAtIso,
  });
}

function filterByRangeDays(events: AlarmEvent[], rangeDays?: number, now: Date = new Date()): AlarmEvent[] {
  if (rangeDays == null || rangeDays <= 0) return events;
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rangeDays - 1), 0, 0, 0, 0);
  const nowTime = now.getTime();
  return events.filter((e) => {
    const t = new Date(e.firedAt).getTime();
    return t >= cutoff.getTime() && t <= nowTime;
  });
}

/**
 * Returns alarm events sorted by firedAt descending, optionally filtered by the last `rangeDays` days.
 */
export async function listAlarmEvents(rangeDays?: number): Promise<AlarmEvent[]> {
  return getAlarmHistory({ rangeDays });
}

/**
 * Aggregates alarm statistics:
 * - counts for fired, done, missed, snoozed
 * - completionRate = done / max(1, fired) clamped to 0..1 (0 if no fired/done)
 * - streakDays = consecutive days ending today (or yesterday) with at least one 'done'
 * - perAlarm breakdown sorted by fired desc, then done desc, then label
 */
export async function alarmStats(rangeDays?: number, now: Date = new Date()): Promise<AlarmStats> {
  const rows = await alarmEventsRepo.all();
  const allEvents = rows.map(eventFromRow);

  const events = filterByRangeDays(allEvents, rangeDays, now);
  // Sort chronologically for sequential missStreak tracking
  events.sort((a, b) => new Date(a.firedAt).getTime() - new Date(b.firedAt).getTime());

  let fired = 0;
  let done = 0;
  let missed = 0;
  let snoozed = 0;

  const missedByWeekday = [0, 0, 0, 0, 0, 0, 0];
  const missedByHour = Array<number>(24).fill(0);

  const nowTime = now.getTime();
  let startTime: number;
  if (rangeDays && rangeDays > 0) {
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rangeDays - 1), 0, 0, 0, 0);
    startTime = cutoff.getTime();
  } else if (events.length > 0) {
    startTime = new Date(events[0].firedAt).getTime();
  } else {
    startTime = nowTime;
  }
  const endTime = events.length > 0
    ? Math.max(nowTime, new Date(events[events.length - 1].firedAt).getTime())
    : nowTime;
  const midTime = startTime + (endTime - startTime) / 2;

  const alarmMap = new Map<
    string,
    {
      alarmId: string;
      label: string;
      fired: number;
      done: number;
      lastFiredAt: number;
      firedH1: number;
      doneH1: number;
      firedH2: number;
      doneH2: number;
      missStreak: number;
    }
  >();

  for (const e of events) {
    if (e.kind === 'fired') fired++;
    else if (e.kind === 'done') done++;
    else if (e.kind === 'missed') missed++;
    else if (e.kind === 'snoozed') snoozed++;

    const eventDate = new Date(e.firedAt);
    const eventTime = eventDate.getTime();

    if (e.kind === 'missed' || e.kind === 'snoozed') {
      missedByWeekday[eventDate.getDay()]++;
      missedByHour[eventDate.getHours()]++;
    }

    const entry = alarmMap.get(e.alarmId) ?? {
      alarmId: e.alarmId,
      label: e.label,
      fired: 0,
      done: 0,
      lastFiredAt: 0,
      firedH1: 0,
      doneH1: 0,
      firedH2: 0,
      doneH2: 0,
      missStreak: 0,
    };

    if (eventTime >= entry.lastFiredAt) {
      entry.label = e.label;
      entry.lastFiredAt = eventTime;
    }

    const isSecondHalf = eventTime >= midTime;

    if (e.kind === 'fired') {
      entry.fired++;
      if (isSecondHalf) entry.firedH2++;
      else entry.firedH1++;
    } else if (e.kind === 'done') {
      entry.done++;
      if (isSecondHalf) entry.doneH2++;
      else entry.doneH1++;
      entry.missStreak = 0; // reset on done
    } else if (e.kind === 'missed' || e.kind === 'snoozed') {
      entry.missStreak++; // consecutive trailing missed/snoozed
    }

    alarmMap.set(e.alarmId, entry);
  }

  const completionRate = calculateAlarmCompletionRate(done, fired);

  const doneDays = new Set(allEvents.filter((e) => e.kind === 'done').map((e) => dayKey(new Date(e.firedAt))));
  const streakDays = alarmStreak(doneDays, now);

  let worstWeekday = 0;
  let maxWeekday = missedByWeekday[0];
  for (let i = 1; i < 7; i++) {
    if (missedByWeekday[i] > maxWeekday) {
      maxWeekday = missedByWeekday[i];
      worstWeekday = i;
    }
  }

  let worstHour = 0;
  let maxHour = missedByHour[0];
  for (let h = 1; h < 24; h++) {
    if (missedByHour[h] > maxHour) {
      maxHour = missedByHour[h];
      worstHour = h;
    }
  }

  const perAlarm: PerAlarmStat[] = Array.from(alarmMap.values())
    .map((entry) => {
      const adherencePct = Math.round(calculateAlarmCompletionRate(entry.done, entry.fired) * 100);

      const adh1 = entry.firedH1 > 0 ? (entry.doneH1 / entry.firedH1) * 100 : 0;
      const adh2 = entry.firedH2 > 0 ? (entry.doneH2 / entry.firedH2) * 100 : 0;
      const delta = Math.round((adh2 - adh1) * 1e4) / 1e4;
      let trend: 'up' | 'flat' | 'down' = 'flat';
      if (delta > 5) {
        trend = 'up';
      } else if (delta < -5) {
        trend = 'down';
      }
      return {
        alarmId: entry.alarmId,
        label: entry.label,
        fired: entry.fired,
        done: entry.done,
        adherencePct,
        trend,
        missStreak: entry.missStreak,
      };
    })
    .sort((a, b) => b.fired - a.fired || b.done - a.done || a.label.localeCompare(b.label));

  return {
    fired,
    done,
    missed,
    snoozed,
    completionRate,
    streakDays,
    perAlarm,
    missedByWeekday,
    missedByHour,
    worstWeekday,
    worstHour,
  };
}

/**
 * Returns alarm lifecycle events newest-first, optionally filtered by alarmId, rangeDays and capped by limit.
 */
export async function getAlarmHistory(options?: {
  alarmId?: string;
  limit?: number;
  rangeDays?: number;
}): Promise<AlarmEvent[]> {
  const rows = await alarmEventsRepo.all();
  let events = rows.map(eventFromRow);

  if (options?.rangeDays && options.rangeDays > 0) {
    events = filterByRangeDays(events, options.rangeDays);
  }
  if (options?.alarmId) {
    events = events.filter((e) => e.alarmId === options.alarmId);
  }

  events.sort((a, b) => new Date(b.firedAt).getTime() - new Date(a.firedAt).getTime());

  if (typeof options?.limit === 'number' && options.limit > 0) {
    events = events.slice(0, options.limit);
  }

  return events;
}
