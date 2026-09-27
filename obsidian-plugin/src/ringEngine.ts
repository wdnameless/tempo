import type { SetupAlarm } from './model';
import { dayRingTimestamps, occurrencesBetween } from './scheduler';

export interface MissedAlarmInfo {
  alarm: SetupAlarm;
  missedAt: Date;
}

export type RingListener = (alarm: SetupAlarm) => void;
export type MissedListener = (missed: MissedAlarmInfo[]) => void;
export type ConsumedListener = (alarmId: string) => void;

export class RingEngine {
  private timer: ReturnType<typeof setInterval> | null = null;
  private snoozedUntil: Map<string, number> = new Map();
  private lastRungMinute: Map<string, string> = new Map();
  private scheduleEnabled: boolean = true;

  private lastTickTime: number | null = null;
  private onRingListeners: RingListener[] = [];
  private onMissedListeners: MissedListener[] = [];
  private onConsumedListeners: ConsumedListener[] = [];

  constructor(private getAlarms: () => SetupAlarm[]) {}

  onRing(listener: RingListener): () => void {
    this.onRingListeners.push(listener);
    return () => {
      this.onRingListeners = this.onRingListeners.filter((l) => l !== listener);
    };
  }

  onMissed(listener: MissedListener): () => void {
    this.onMissedListeners.push(listener);
    return () => {
      this.onMissedListeners = this.onMissedListeners.filter((l) => l !== listener);
    };
  }

  onConsumed(listener: ConsumedListener): () => void {
    this.onConsumedListeners.push(listener);
    return () => {
      this.onConsumedListeners = this.onConsumedListeners.filter((l) => l !== listener);
    };
  }

  start(lastClosedAt?: number, now: Date = new Date()): void {
    this.stop();

    if (lastClosedAt && lastClosedAt > 0 && lastClosedAt < now.getTime()) {
      this.checkMissedAlarms(lastClosedAt, now);
      this.lastTickTime = now.getTime();
    } else {
      this.lastTickTime = now.getTime();
    }

    this.timer = setInterval(() => {
      this.tick(new Date());
    }, 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.lastTickTime = null;
  }

  snooze(id: string, minutes: number, now: Date = new Date()): void {
    this.snoozedUntil.set(id, now.getTime() + minutes * 60 * 1000);
  }

  clearSnooze(id: string): void {
    this.snoozedUntil.delete(id);
  }

  /** When this alarm is deferred to (epoch ms), or null when it is not deferred. */
  snoozeTarget(id: string): number | null {
    return this.snoozedUntil.get(id) ?? null;
  }
  /** Пока false — ни один звонок не выдаётся: ни обычный, ни отложенный, ни восстановленный. */
  setScheduleEnabled(enabled: boolean): void {
    this.scheduleEnabled = enabled;
  }

  isScheduleEnabled(): boolean {
    return this.scheduleEnabled;
  }


  due(now: Date = new Date()): SetupAlarm[] {
    if (!this.scheduleEnabled) {
      return [];
    }

    const alarms = this.getAlarms();
    const nowTime = now.getTime();
    const currentMinuteEpoch = Math.floor(nowTime / 60000);
    const minuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()} ${now.getHours()}:${now.getMinutes()}`;

    const dueList: SetupAlarm[] = [];

    for (const alarm of alarms) {
      if (!alarm.enabled) continue;

      // Check snooze
      const snoozeTarget = this.snoozedUntil.get(alarm.id);
      if (snoozeTarget !== undefined) {
        if (nowTime >= snoozeTarget) {
          this.snoozedUntil.delete(alarm.id);
          dueList.push(alarm);
          continue;
        }
        // Still snoozed, skip regular schedule
        continue;
      }

      // Check if already rung for this minute
      const lastRung = this.lastRungMinute.get(alarm.id);
      if (lastRung === minuteKey) {
        continue;
      }

      // Check today's ring times
      const timestamps = dayRingTimestamps(alarm, now);
      for (const t of timestamps) {
        if (Math.floor(t / 60000) === currentMinuteEpoch) {
          dueList.push(alarm);
          break;
        }
      }
    }

    return dueList;
  }

  tick(now: Date = new Date()): void {
    const nowMs = now.getTime();
    if (this.lastTickTime !== null) {
      const gapMs = nowMs - this.lastTickTime;
      if (gapMs > 90 * 1000 && this.scheduleEnabled) {
        this.checkMissedAlarms(this.lastTickTime, now);
      }
    }
    this.lastTickTime = nowMs;
    if (!this.scheduleEnabled) {
      return;
    }


    const dueAlarms = this.due(now);
    const minuteKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()} ${now.getHours()}:${now.getMinutes()}`;

    for (const alarm of dueAlarms) {
      this.lastRungMinute.set(alarm.id, minuteKey);

      this.consumeIfOnceOrDate(alarm);

      for (const listener of this.onRingListeners) {
        try {
          listener(alarm);
        } catch {
          // ignore
        }
      }
    }
  }

  private checkMissedAlarms(lastClosedAt: number, now: Date): void {
    if (!this.scheduleEnabled) {
      return;
    }

    const from = new Date(lastClosedAt);
    const missedList: MissedAlarmInfo[] = [];

    for (const alarm of this.getAlarms()) {
      if (!alarm.enabled) continue;
      const occurrences = occurrencesBetween(alarm, from, now);
      if (occurrences.length > 0) {
        const lastMissedTime = new Date(occurrences[occurrences.length - 1]);
        missedList.push({
          alarm,
          missedAt: lastMissedTime,
        });

        const minuteKey = `${lastMissedTime.getFullYear()}-${lastMissedTime.getMonth() + 1}-${lastMissedTime.getDate()} ${lastMissedTime.getHours()}:${lastMissedTime.getMinutes()}`;
        this.lastRungMinute.set(alarm.id, minuteKey);

        this.consumeIfOnceOrDate(alarm);
      }
    }

    if (missedList.length > 0) {
      for (const listener of this.onMissedListeners) {
        try {
          listener(missedList);
        } catch {
          // ignore
        }
      }
    }
  }

  private consumeIfOnceOrDate(alarm: SetupAlarm): void {
    if (alarm.repeat === 'once' || alarm.repeat === 'date') {
      alarm.enabled = false;
      for (const listener of this.onConsumedListeners) {
        try {
          listener(alarm.id);
        } catch {
          // ignore
        }
      }
    }
  }
}
