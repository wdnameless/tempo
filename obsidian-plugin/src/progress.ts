import { toLocalDateKey } from './stats';
import type { SetupAlarm } from './model';

export type TodayStatus = 'done' | 'passed' | 'waiting' | 'disabled';

export interface AlarmToday {
  alarm: SetupAlarm;
  status: TodayStatus;
  /** Когда прозвенит (или когда прозвенел) сегодня; null если сегодня не звонит. */
  atToday: number | null;
  /** Отложен ли (epoch ms), иначе null. */
  snoozedUntil: number | null;
}

export interface DayProgress {
  done: number;
  total: number; // выключенные не считаются
  remaining: number;
  byAlarm: AlarmToday[];
}

/** Локальный ключ дня YYYY-MM-DD — тот же, что в stats.ts. */
export function localDayKey(d: Date): string {
  return toLocalDateKey(d);
}
export type DayPart = 'morning' | 'day' | 'evening' | 'night';

export function dayPartOf(time: string): DayPart {
  const parts = time.split(':');
  const hour = parseInt(parts[0], 10);
  if (isNaN(hour)) return 'morning';
  if (hour >= 5 && hour <= 11) return 'morning';
  if (hour >= 12 && hour <= 16) return 'day';
  if (hour >= 17 && hour <= 21) return 'evening';
  return 'night';
}

function alarmMatchesDate(alarm: SetupAlarm, date: Date): boolean {
  const weekday = date.getDay();
  switch (alarm.repeat) {
    case 'once':
    case 'daily':
    case 'interval':
      return true;
    case 'days':
      return Array.isArray(alarm.days) && alarm.days.includes(weekday);
    case 'date':
      return Boolean(alarm.date && alarm.date === localDayKey(date));
    default:
      return false;
  }
}

/**
 * Статусы и прогресс дня. `doneRecords` — settings.stats.done.
 * Выключенный будильник → 'disabled' и не входит в total.
 * Время прошло, записи за сегодня нет → 'passed'. Запись есть → 'done'.
 */
export function summariseDay(
  alarms: SetupAlarm[],
  doneRecords: { at: string; id: string }[],
  now: Date,
  snoozeTarget?: (id: string) => number | null,
): DayProgress {
  const todayKey = localDayKey(now);
  const nowMs = now.getTime();

  const byAlarm: AlarmToday[] = alarms.map((alarm) => {
    let atToday: number | null = null;
    if (alarmMatchesDate(alarm, now)) {
      const parts = alarm.time.split(':');
      const hours = parseInt(parts[0], 10);
      const minutes = parseInt(parts[1], 10);
      if (!isNaN(hours) && !isNaN(minutes)) {
        atToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0).getTime();
      }
    }

    const snoozedMs = snoozeTarget ? snoozeTarget(alarm.id) : null;
    const snoozedUntil = snoozedMs && snoozedMs > nowMs ? snoozedMs : null;

    if (!alarm.enabled) {
      return {
        alarm,
        status: 'disabled' as TodayStatus,
        atToday,
        snoozedUntil,
      };
    }

    const isDone = doneRecords.some(
      (r) => r.id === alarm.id && (r.at.startsWith(todayKey) || localDayKey(new Date(r.at)) === todayKey),
    );

    if (isDone) {
      return {
        alarm,
        status: 'done' as TodayStatus,
        atToday,
        snoozedUntil,
      };
    }

    if (atToday !== null && atToday < nowMs) {
      return {
        alarm,
        status: 'passed' as TodayStatus,
        atToday,
        snoozedUntil,
      };
    }

    return {
      alarm,
      status: 'waiting' as TodayStatus,
      atToday,
      snoozedUntil,
    };
  });

  const activeToday = byAlarm.filter(
    (item) => item.status !== 'disabled' && (item.atToday !== null || item.status === 'done'),
  );

  const doneCount = activeToday.filter((item) => item.status === 'done').length;
  const totalCount = activeToday.length;
  const remainingCount = Math.max(0, totalCount - doneCount);

  return {
    done: doneCount,
    total: totalCount,
    remaining: remainingCount,
    byAlarm,
  };
}
