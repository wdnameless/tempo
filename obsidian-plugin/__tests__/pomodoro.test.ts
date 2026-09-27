import { describe, expect, it, vi } from 'vitest';
import {
  PhaseCompleteEvent,
  PhaseMissedEvent,
  PomodoroClock,
  type PomodoroConfig,
} from '../src/pomodoro';

describe('pomodoro clock', () => {
  const config: PomodoroConfig = {
    focusMin: 50,
    shortRestMin: 10,
    longRestMin: 20,
    longBreakEvery: 4,
    autoStart: false,
  };

  it('initializes with focus phase and full duration', () => {
    const clock = new PomodoroClock(config);
    const snap = clock.snapshot();

    expect(snap.phase).toBe('focus');
    expect(snap.running).toBe(false);
    expect(snap.remainingSeconds).toBe(50 * 60);
    expect(snap.totalSeconds).toBe(50 * 60);
    expect(snap.cycleIndex).toBe(1);
    expect(snap.completedToday).toBe(0);
  });

  it('starts and pauses, preserving remaining seconds', () => {
    const clock = new PomodoroClock(config);
    const startMs = 10000000;

    clock.start(startMs);
    let snap = clock.snapshot();
    expect(snap.running).toBe(true);
    expect(snap.phaseEndsAt).toBe(startMs + 50 * 60 * 1000);

    // 10 minutes pass (600 seconds)
    clock.tick(startMs + 600 * 1000);
    snap = clock.snapshot();
    expect(snap.remainingSeconds).toBe(40 * 60);

    // Pause
    clock.pause(startMs + 600 * 1000);
    snap = clock.snapshot();
    expect(snap.running).toBe(false);
    expect(snap.remainingSeconds).toBe(40 * 60);
    expect(snap.phaseEndsAt).toBeNull();

    // 5 minutes later, resume
    clock.start(startMs + 900 * 1000);
    snap = clock.snapshot();
    expect(snap.running).toBe(true);
    expect(snap.remainingSeconds).toBe(40 * 60); // Resumes from where it stopped
    expect(snap.phaseEndsAt).toBe(startMs + 900 * 1000 + 40 * 60 * 1000);
  });

  it('completes focus phase and advances to short rest, incrementing completedToday', () => {
    const clock = new PomodoroClock(config);
    const completedEvents: PhaseCompleteEvent[] = [];
    clock.onPhaseComplete((e) => completedEvents.push(e));

    const startMs = 10000000;
    clock.start(startMs);

    // Tick to end of focus phase
    const endMs = startMs + 50 * 60 * 1000;
    clock.tick(endMs);

    expect(completedEvents).toHaveLength(1);
    expect(completedEvents[0].phase).toBe('focus');
    expect(completedEvents[0].durationMinutes).toBe(50);

    const snap = clock.snapshot();
    expect(snap.completedToday).toBe(1);
    expect(snap.phase).toBe('shortRest');
    expect(snap.cycleIndex).toBe(1);
    expect(snap.remainingSeconds).toBe(10 * 60);
    expect(snap.running).toBe(false); // autoStart is false
  });

  it('cycles through 4 focus phases then enters long rest', () => {
    const autoClock = new PomodoroClock({ ...config, autoStart: true });
    let nowMs = 1000000;

    autoClock.start(nowMs);

    // Focus 1 (50 min)
    nowMs += 50 * 60 * 1000;
    autoClock.tick(nowMs);
    expect(autoClock.snapshot().phase).toBe('shortRest');
    expect(autoClock.snapshot().cycleIndex).toBe(1);

    // Short Rest 1 (10 min)
    nowMs += 10 * 60 * 1000;
    autoClock.tick(nowMs);
    expect(autoClock.snapshot().phase).toBe('focus');
    expect(autoClock.snapshot().cycleIndex).toBe(2);

    // Focus 2 (50 min)
    nowMs += 50 * 60 * 1000;
    autoClock.tick(nowMs);
    expect(autoClock.snapshot().phase).toBe('shortRest');

    // Short Rest 2 (10 min)
    nowMs += 10 * 60 * 1000;
    autoClock.tick(nowMs);
    expect(autoClock.snapshot().phase).toBe('focus');
    expect(autoClock.snapshot().cycleIndex).toBe(3);

    // Focus 3 (50 min)
    nowMs += 50 * 60 * 1000;
    autoClock.tick(nowMs);
    expect(autoClock.snapshot().phase).toBe('shortRest');

    // Short Rest 3 (10 min)
    nowMs += 10 * 60 * 1000;
    autoClock.tick(nowMs);
    expect(autoClock.snapshot().phase).toBe('focus');
    expect(autoClock.snapshot().cycleIndex).toBe(4);

    // Focus 4 (50 min) -> 4th focus finishes!
    nowMs += 50 * 60 * 1000;
    autoClock.tick(nowMs);

    // Next phase MUST be longRest!
    const snap = autoClock.snapshot();
    expect(snap.phase).toBe('longRest');
    expect(snap.remainingSeconds).toBe(20 * 60);
    expect(snap.cycleIndex).toBe(1);
    expect(snap.completedToday).toBe(4);
  });

  it('recovers running phase when restarted before expiration', () => {
    const nowMs = 20000000;
    const phaseEndsAt = nowMs + 15 * 60 * 1000; // 15 minutes left

    const savedState = {
      phase: 'focus' as const,
      running: true,
      remainingSeconds: 30 * 60,
      cycleIndex: 2,
      completedToday: 1,
      todayDate: '2026-09-25',
      phaseEndsAt,
    };

    const clock = new PomodoroClock(config);
    clock.restore(savedState, nowMs);

    const snap = clock.snapshot();
    expect(snap.running).toBe(true);
    expect(snap.phaseEndsAt).toBe(phaseEndsAt);
    expect(snap.remainingSeconds).toBe(15 * 60); // Accounted for elapsed wall-clock time
  });

  it('reports phase as missed and does NOT ring late if expired while Obsidian was closed', () => {
    const closedAt = 20000000;
    const phaseEndsAt = closedAt + 10 * 60 * 1000; // was due 10 min after closing
    const restartAt = closedAt + 45 * 60 * 1000; // restarted 45 min later (expired 35 min ago)

    const savedState = {
      phase: 'focus' as const,
      running: true,
      remainingSeconds: 10 * 60,
      cycleIndex: 1,
      completedToday: 0,
      todayDate: '2026-09-25',
      phaseEndsAt,
    };

    const missedEvents: PhaseMissedEvent[] = [];
    const completedEvents: PhaseCompleteEvent[] = [];

    const clock = new PomodoroClock(config);
    clock.onPhaseMissed((e) => missedEvents.push(e));
    clock.onPhaseComplete((e) => completedEvents.push(e));

    clock.restore(savedState, restartAt);

    // Proves: reported as missed, never rung late
    expect(missedEvents).toHaveLength(1);
    expect(missedEvents[0].phase).toBe('focus');
    expect(missedEvents[0].expiredAt.getTime()).toBe(phaseEndsAt);

    // Focus did NOT ring/complete normally
    expect(completedEvents).toHaveLength(0);

    const snap = clock.snapshot();
    expect(snap.running).toBe(false);
    expect(snap.phase).toBe('shortRest'); // advanced to next phase paused
    expect(snap.remainingSeconds).toBe(10 * 60);
  });

  it('advances automatically when driven by a 1-second interval timer without manual tick calls', () => {
    vi.useFakeTimers();
    try {
      const clock = new PomodoroClock({ ...config, focusMin: 1 }); // 1 min focus
      let completed = false;
      clock.onPhaseComplete(() => {
        completed = true;
      });

      clock.start();
      expect(clock.snapshot().running).toBe(true);
      expect(clock.snapshot().remainingSeconds).toBe(60);

      // Wire the 1-second interval driver exactly as registered in main.ts
      const intervalId = setInterval(() => {
        clock.tick();
      }, 1000);

      // Advance by 30 seconds
      vi.advanceTimersByTime(30 * 1000);
      expect(clock.snapshot().remainingSeconds).toBe(30);
      expect(completed).toBe(false);

      // Advance by remaining 30 seconds (full 60s total)
      vi.advanceTimersByTime(30 * 1000);
      expect(completed).toBe(true);
      expect(clock.snapshot().phase).toBe('shortRest');
      expect(clock.snapshot().completedToday).toBe(1);

      clearInterval(intervalId);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('config change while the clock is idle or running (the stale widget)', () => {
  const config = { focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false };

  it('notifies subscribers when the config changes while idle, so the shown time updates', () => {
    // Regression: `updateConfig` wrote the new durations but told nobody, so the widget kept
    // showing the old time until the next tick or a restart — a preset applied from the widget
    // appeared to do nothing.
    const clock = new PomodoroClock({ ...config });
    const snaps: number[] = [];
    clock.onTick((s) => snaps.push(s.remainingSeconds));
    snaps.length = 0;

    clock.updateConfig({ ...config, focusMin: 50 });

    expect(snaps.length).toBe(1);
    expect(snaps[0]).toBe(50 * 60);
    expect(clock.snapshot().remainingSeconds).toBe(50 * 60);
  });

  it('does not stretch a phase that is already running', () => {
    // A preset applied mid-phase must apply to the NEXT phase: the running phase's deadline is
    // already fixed, so its total cannot be rewritten without the ring jumping.
    const clock = new PomodoroClock({ ...config });
    clock.start();
    clock.tick(Date.now() + 60_000); // one minute in
    const midPhase = clock.snapshot();
    expect(midPhase.totalSeconds).toBe(25 * 60);
    expect(midPhase.remainingSeconds).toBe(24 * 60);

    clock.updateConfig({ ...config, focusMin: 50 });

    const after = clock.snapshot();
    expect(after.running).toBe(true);
    expect(after.totalSeconds).toBe(25 * 60); // unchanged for this phase
    expect(after.remainingSeconds).toBe(24 * 60); // still counting down
  });

  it('uses the new duration for the next phase', () => {
    const clock = new PomodoroClock({ ...config });
    clock.start();
    clock.updateConfig({ ...config, focusMin: 50 });
    clock.skip(); // finish this focus

    // The next focus (after the short rest) carries the new length; the rest itself is unchanged.
    expect(clock.snapshot().phase).toBe('shortRest');
    clock.skip();
    expect(clock.snapshot().phase).toBe('focus');
    expect(clock.snapshot().totalSeconds).toBe(50 * 60);
  });
});
