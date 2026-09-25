import type { SetupAlarm } from './model';

export function parseHHMM(timeStr: string): { hours: number; minutes: number; totalMinutes: number } | null {
  if (!timeStr) return null;
  const parts = timeStr.trim().split(':');
  if (parts.length !== 2) return null;
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes, totalMinutes: hours * 60 + minutes };
}

export function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function ringsOnDate(alarm: SetupAlarm, date: Date): boolean {
  if (!alarm.enabled) return false;
  const weekday = date.getDay(); // 0=Sun..6=Sat

  switch (alarm.repeat) {
    case 'once':
    case 'daily':
    case 'interval':
      return true;
    case 'days':
      return alarm.days.includes(weekday);
    case 'date':
      if (!alarm.date) return false;
      return alarm.date === formatLocalDate(date);
    default:
      return false;
  }
}

export function firingMinutesToday(alarm: SetupAlarm): number[] {
  if (alarm.repeat === 'interval') {
    const step = Math.max(1, alarm.intervalMinutes || 60);
    const startMin = alarm.windowStart ? parseHHMM(alarm.windowStart)?.totalMinutes ?? 0 : 0;
    const endMin = alarm.windowEnd ? parseHHMM(alarm.windowEnd)?.totalMinutes ?? 1439 : 1439;

    const minutes: number[] = [];
    if (startMin <= endMin) {
      for (let m = startMin; m <= endMin; m += step) {
        minutes.push(m);
      }
    } else {
      // Window crosses midnight (e.g. 22:00 -> 04:00)
      const totalSpan = 1440 - startMin + endMin;
      // Early morning portion (00:00 .. endMin)
      for (let offset = 1440 - startMin; offset <= totalSpan; offset += step) {
        const m = startMin + offset - 1440;
        if (m <= endMin) {
          minutes.push(m);
        }
      }
      // Late evening portion (startMin .. 23:59)
      for (let offset = 0; offset < 1440 - startMin; offset += step) {
        minutes.push(startMin + offset);
      }
    }
    return minutes.sort((a, b) => a - b);
  }

  const parsed = parseHHMM(alarm.time);
  return parsed ? [parsed.totalMinutes] : [];
}

export function dayRingTimestamps(alarm: SetupAlarm, day: Date): number[] {
  if (!ringsOnDate(alarm, day)) return [];
  const y = day.getFullYear();
  const mo = day.getMonth();
  const d = day.getDate();
  return firingMinutesToday(alarm).map((m) =>
    new Date(y, mo, d, Math.floor(m / 60), m % 60, 0, 0).getTime(),
  );
}

export function nextRing(alarm: SetupAlarm, from: Date): number | null {
  if (!alarm.enabled) return null;

  const fromTime = from.getTime();
  const startDay = new Date(from.getFullYear(), from.getMonth(), from.getDate());

  for (let dayOffset = 0; dayOffset <= 366; dayOffset++) {
    const day = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + dayOffset);
    const timestamps = dayRingTimestamps(alarm, day);
    for (const ringTime of timestamps) {
      if (ringTime >= fromTime) {
        return ringTime;
      }
    }

  }

  return null;
}

export function occurrencesBetween(alarm: SetupAlarm, from: Date, to: Date): number[] {
  if (!alarm.enabled) return [];
  const fromTime = from.getTime();
  const toTime = to.getTime();
  if (fromTime >= toTime) return [];

  const results: number[] = [];
  const startDay = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const endDay = new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1);
  const daysDiff = Math.ceil((endDay.getTime() - startDay.getTime()) / (24 * 60 * 60 * 1000)) + 1;

  for (let i = 0; i < daysDiff; i++) {
    const day = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + i);
    const timestamps = dayRingTimestamps(alarm, day);
    for (const ringTime of timestamps) {
      if (ringTime >= fromTime && ringTime < toTime) {
        results.push(ringTime);
        if (alarm.repeat === 'once' || alarm.repeat === 'date') {
          return results;
        }
      }
    }
  }

  return results.sort((a, b) => a - b);
}

const RU_DAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const EN_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function describeRepeat(alarm: SetupAlarm, locale: string = 'ru'): string {
  const isRu = locale.toLowerCase().startsWith('ru');
  const dayNames = isRu ? RU_DAYS : EN_DAYS;

  switch (alarm.repeat) {
    case 'once':
      return isRu ? 'Один раз' : 'Once';
    case 'daily':
      return isRu ? 'Каждый день' : 'Every day';
    case 'days': {
      if (!alarm.days || alarm.days.length === 0) return isRu ? 'По дням' : 'By days';
      const names = alarm.days.map((d) => dayNames[d] ?? String(d));
      return names.join(', ');
    }
    case 'date':
      return alarm.date || (isRu ? 'В дату' : 'On date');
    case 'interval': {
      const min = alarm.intervalMinutes ?? 60;
      const wStart = alarm.windowStart || '00:00';
      const wEnd = alarm.windowEnd || '23:59';
      return isRu
        ? `Каждые ${min} мин (${wStart} – ${wEnd})`
        : `Every ${min}m (${wStart} – ${wEnd})`;
    }
    default:
      return '';
  }
}
