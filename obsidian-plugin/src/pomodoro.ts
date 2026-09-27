export type PomodoroPhase = 'focus' | 'shortRest' | 'longRest';

export interface PomodoroConfig {
  focusMin: number;
  shortRestMin: number;
  longRestMin: number;
  longBreakEvery: number;
  autoStart: boolean;
}

export interface PomodoroSnapshot {
  phase: PomodoroPhase;
  running: boolean;
  remainingSeconds: number;
  totalSeconds: number;
  cycleIndex: number; // 1..longBreakEvery
  completedToday: number;
  phaseEndsAt: number | null; // epoch ms
}

export interface PomodoroSavedState {
  phase: PomodoroPhase;
  running: boolean;
  remainingSeconds: number;
  cycleIndex: number;
  completedToday: number;
  todayDate: string; // YYYY-MM-DD
  phaseEndsAt: number | null;
}

export interface PhaseCompleteEvent {
  phase: PomodoroPhase;
  durationMinutes: number;
  completedAt: Date;
}

export interface PhaseMissedEvent {
  phase: PomodoroPhase;
  expiredAt: Date;
}

export type PhaseCompleteListener = (event: PhaseCompleteEvent) => void;
export type PhaseMissedListener = (event: PhaseMissedEvent) => void;
export type TickListener = (snapshot: PomodoroSnapshot) => void;

function getTodayString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class PomodoroClock {
  private phase: PomodoroPhase = 'focus';
  private running: boolean = false;
  private remainingSeconds: number;
  private cycleIndex: number = 1;
  private completedToday: number = 0;
  private todayDate: string;
  private phaseEndsAt: number | null = null;
  /** Total the running phase started with, so a mid-phase config change cannot rewrite it. */
  private phaseTotalForRunningPhase: number | null = null;

  private onPhaseCompleteListeners: PhaseCompleteListener[] = [];
  private onPhaseMissedListeners: PhaseMissedListener[] = [];
  private onTickListeners: TickListener[] = [];

  constructor(
    private config: PomodoroConfig,
    savedState?: Partial<PomodoroSavedState>,
  ) {
    this.todayDate = getTodayString();
    this.remainingSeconds = this.phaseTotalSeconds('focus');

    if (savedState) {
      this.restore(savedState);
    }
  }

  updateConfig(config: PomodoroConfig): void {
    const prevPhaseTotal = this.phaseTotalSeconds(this.phase);
    this.config = config;
    const newPhaseTotal = this.phaseTotalSeconds(this.phase);

    if (!this.running && this.remainingSeconds === prevPhaseTotal) {
      this.remainingSeconds = newPhaseTotal;
    } else if (this.running) {
      // A preset applied mid-phase must not make the current phase longer than it started:
      // the deadline is fixed, so `remaining` stays and only the *fraction already elapsed*
      // changes. The displayed totals would otherwise claim a phase the user is not in, and
      // the progress ring would jump (measured: total 1500 -> 3000 mid-run, ring 0% -> 50%).
      this.phaseTotalForRunningPhase = Math.max(this.remainingSeconds, prevPhaseTotal);
    }

    // Subscribers (the widget's digits, ring and hourglass) render from a snapshot; without
    // this they kept showing the previous durations until the next tick or a restart, which
    // is exactly what happened when a preset was applied from the widget while idle.
    this.notifyTick();
  }

  getConfig(): PomodoroConfig {
    return { ...this.config };
  }

  onPhaseComplete(listener: PhaseCompleteListener): () => void {
    this.onPhaseCompleteListeners.push(listener);
    return () => {
      this.onPhaseCompleteListeners = this.onPhaseCompleteListeners.filter((l) => l !== listener);
    };
  }

  onPhaseMissed(listener: PhaseMissedListener): () => void {
    this.onPhaseMissedListeners.push(listener);
    return () => {
      this.onPhaseMissedListeners = this.onPhaseMissedListeners.filter((l) => l !== listener);
    };
  }

  onTick(listener: TickListener): () => void {
    this.onTickListeners.push(listener);
    return () => {
      this.onTickListeners = this.onTickListeners.filter((l) => l !== listener);
    };
  }

  private checkDateRollover(now: Date = new Date()): void {
    const today = getTodayString(now);
    if (this.todayDate !== today) {
      this.todayDate = today;
      this.completedToday = 0;
    }
  }

  private phaseTotalSeconds(phase: PomodoroPhase): number {
    switch (phase) {
      case 'focus':
        return Math.max(1, this.config.focusMin) * 60;
      case 'shortRest':
        return Math.max(1, this.config.shortRestMin) * 60;
      case 'longRest':
        return Math.max(1, this.config.longRestMin) * 60;
    }
  }

  start(nowMs: number = Date.now()): void {
    this.checkDateRollover(new Date(nowMs));
    if (this.running) return;

    if (this.remainingSeconds <= 0) {
      this.remainingSeconds = this.phaseTotalSeconds(this.phase);
    }

    this.running = true;
    this.phaseEndsAt = nowMs + this.remainingSeconds * 1000;
    this.phaseTotalForRunningPhase = this.remainingSeconds;
    this.notifyTick();
  }

  pause(nowMs: number = Date.now()): void {
    if (!this.running) return;

    if (this.phaseEndsAt !== null) {
      const diffSec = Math.max(0, Math.round((this.phaseEndsAt - nowMs) / 1000));
      this.remainingSeconds = diffSec;
    }

    this.running = false;
    this.phaseEndsAt = null;
    this.phaseTotalForRunningPhase = null;
    this.notifyTick();
  }

  reset(): void {
    this.running = false;
    this.phaseEndsAt = null;
    this.remainingSeconds = this.phaseTotalSeconds(this.phase);
    this.notifyTick();
  }

  skip(nowMs: number = Date.now()): void {
    this.advancePhase(false, nowMs);
  }

  tick(nowMs: number = Date.now()): void {
    this.checkDateRollover(new Date(nowMs));

    if (!this.running || this.phaseEndsAt === null) {
      return;
    }

    const remaining = Math.max(0, Math.round((this.phaseEndsAt - nowMs) / 1000));
    this.remainingSeconds = remaining;

    if (remaining <= 0) {
      this.advancePhase(true, nowMs);
    } else {
      this.notifyTick();
    }
  }

  private advancePhase(completedNormally: boolean, nowMs: number): void {
    const finishedPhase = this.phase;
    const durationMinutes = Math.round(this.phaseTotalSeconds(finishedPhase) / 60);

    if (completedNormally && finishedPhase === 'focus') {
      this.completedToday++;
      for (const listener of this.onPhaseCompleteListeners) {
        try {
          listener({
            phase: finishedPhase,
            durationMinutes,
            completedAt: new Date(nowMs),
          });
        } catch {
          // ignore listener errors
        }
      }
    }

    // Determine next phase and cycle index
    if (finishedPhase === 'focus') {
      if (this.cycleIndex >= this.config.longBreakEvery) {
        this.phase = 'longRest';
        this.cycleIndex = 1;
      } else {
        this.phase = 'shortRest';
      }
    } else if (finishedPhase === 'shortRest') {
      this.cycleIndex++;
      this.phase = 'focus';
    } else {
      // longRest
      this.cycleIndex = 1;
      this.phase = 'focus';
    }

    const nextDuration = this.phaseTotalSeconds(this.phase);
    this.remainingSeconds = nextDuration;

    if (this.config.autoStart) {
      this.running = true;
      this.phaseEndsAt = nowMs + nextDuration * 1000;
      this.phaseTotalForRunningPhase = nextDuration;
    } else {
      this.running = false;
      this.phaseEndsAt = null;
      this.phaseTotalForRunningPhase = null;
    }

    this.notifyTick();
  }

  snapshot(): PomodoroSnapshot {
    return {
      phase: this.phase,
      running: this.running,
      remainingSeconds: this.remainingSeconds,
      // While a phase is running its total is fixed at the moment it started; a config change
      // mid-phase applies to the NEXT phase, not retroactively to this one.
      totalSeconds: this.running
        ? Math.max(this.remainingSeconds, this.phaseTotalForRunningPhase ?? this.phaseTotalSeconds(this.phase))
        : this.phaseTotalSeconds(this.phase),
      cycleIndex: this.cycleIndex,
      completedToday: this.completedToday,
      phaseEndsAt: this.phaseEndsAt,
    };
  }

  serialize(): PomodoroSavedState {
    return {
      phase: this.phase,
      running: this.running,
      remainingSeconds: this.remainingSeconds,
      cycleIndex: this.cycleIndex,
      completedToday: this.completedToday,
      todayDate: this.todayDate,
      phaseEndsAt: this.phaseEndsAt,
    };
  }

  restore(saved: Partial<PomodoroSavedState>, nowMs: number = Date.now()): void {
    if (saved.todayDate === getTodayString(new Date(nowMs))) {
      this.completedToday = typeof saved.completedToday === 'number' ? saved.completedToday : 0;
    } else {
      this.completedToday = 0;
      this.todayDate = getTodayString(new Date(nowMs));
    }

    if (saved.phase && ['focus', 'shortRest', 'longRest'].includes(saved.phase)) {
      this.phase = saved.phase;
    } else {
      this.phase = 'focus';
    }

    this.cycleIndex = typeof saved.cycleIndex === 'number' && saved.cycleIndex >= 1 ? saved.cycleIndex : 1;

    if (saved.running && typeof saved.phaseEndsAt === 'number') {
      if (saved.phaseEndsAt <= nowMs) {
        // Expired while Obsidian was closed: report as missed, never ring late
        const missedPhase = this.phase;
        const expiredAt = new Date(saved.phaseEndsAt);
        this.running = false;
        this.phaseEndsAt = null;

        // Advance to next phase paused
        if (missedPhase === 'focus') {
          if (this.cycleIndex >= this.config.longBreakEvery) {
            this.phase = 'longRest';
          } else {
            this.phase = 'shortRest';
          }
        } else if (missedPhase === 'shortRest') {
          this.cycleIndex++;
          this.phase = 'focus';
        } else {
          this.cycleIndex = 1;
          this.phase = 'focus';
        }
        this.remainingSeconds = this.phaseTotalSeconds(this.phase);

        for (const listener of this.onPhaseMissedListeners) {
          try {
            listener({ phase: missedPhase, expiredAt });
          } catch {
            // ignore
          }
        }
      } else {
        // Still running, recover remaining wall-clock seconds
        this.running = true;
        this.phaseEndsAt = saved.phaseEndsAt;
        this.remainingSeconds = Math.max(0, Math.round((saved.phaseEndsAt - nowMs) / 1000));
      }
    } else {
      this.running = false;
      this.phaseEndsAt = null;
      this.remainingSeconds =
        typeof saved.remainingSeconds === 'number' && saved.remainingSeconds > 0
          ? saved.remainingSeconds
          : this.phaseTotalSeconds(this.phase);
    }

    this.notifyTick();
  }

  private notifyTick(): void {
    const snap = this.snapshot();
    for (const listener of this.onTickListeners) {
      try {
        listener(snap);
      } catch {
        // ignore
      }
    }
  }
}
