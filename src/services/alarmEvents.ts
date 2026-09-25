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

export interface AlarmStats {
  fired: number;
  done: number;
  missed: number;
  snoozed: number;
  completionRate: number; // done / max(1, fired) clamped to 0..1
  streakDays: number; // consecutive days with ≥1 'done'
  perAlarm: Array<{ alarmId: string; label: string; fired: number; done: number }>;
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
  return events.filter((e) => new Date(e.firedAt).getTime() >= cutoff.getTime());
}

/**
 * Returns alarm events sorted by firedAt descending, optionally filtered by the last `rangeDays` days.
 */
export async function listAlarmEvents(rangeDays?: number): Promise<AlarmEvent[]> {
  const rows = await alarmEventsRepo.all();
  let events = rows.map(eventFromRow);

  events = filterByRangeDays(events, rangeDays);

  events.sort((a, b) => new Date(b.firedAt).getTime() - new Date(a.firedAt).getTime());
  return events;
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

  let fired = 0;
  let done = 0;
  let missed = 0;
  let snoozed = 0;

  // Track per-alarm breakdown
  const alarmMap = new Map<
    string,
    { alarmId: string; label: string; fired: number; done: number; lastFiredAt: number }
  >();

  for (const e of events) {
    if (e.kind === 'fired') fired++;
    else if (e.kind === 'done') done++;
    else if (e.kind === 'missed') missed++;
    else if (e.kind === 'snoozed') snoozed++;

    const entry = alarmMap.get(e.alarmId) ?? {
      alarmId: e.alarmId,
      label: e.label,
      fired: 0,
      done: 0,
      lastFiredAt: 0,
    };
    const eventTime = new Date(e.firedAt).getTime();
    if (eventTime >= entry.lastFiredAt) {
      entry.label = e.label;
      entry.lastFiredAt = eventTime;
    }
    if (e.kind === 'fired') entry.fired++;
    if (e.kind === 'done') entry.done++;
    alarmMap.set(e.alarmId, entry);
  }

  const completionRate = calculateAlarmCompletionRate(done, fired);

  const doneDays = new Set(allEvents.filter((e) => e.kind === 'done').map((e) => dayKey(new Date(e.firedAt))));
  const streakDays = alarmStreak(doneDays, now);

  const perAlarm = Array.from(alarmMap.values())
    .map(({ alarmId, label, fired: f, done: d }) => ({ alarmId, label, fired: f, done: d }))
    .sort((a, b) => b.fired - a.fired || b.done - a.done || a.label.localeCompare(b.label));

  return {
    fired,
    done,
    missed,
    snoozed,
    completionRate,
    streakDays,
    perAlarm,
  };
}
