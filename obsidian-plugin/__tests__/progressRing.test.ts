import { describe, expect, it } from 'vitest';
import {
  calculateProgressFraction,
  calculateSandLevel,
  isTimerIdle,
  isHourglassFlipped,
  getPhaseRingClass,
  calculateRingDash,
  getRingAndHourglassState,
  type ProgressRingSnapshot,
} from '../src/progressRing';

describe('progressRing pure helpers', () => {
  it('returns fraction 0.6 for 10 minutes remaining of 25', () => {
    // 25 minutes total = 1500 seconds, 10 minutes remaining = 600 seconds
    const fraction = calculateProgressFraction({
      remainingSeconds: 600,
      totalSeconds: 1500,
    });
    expect(fraction).toBe(0.6);
  });

  it('returns 0 at the very start of a phase', () => {
    const fraction = calculateProgressFraction({
      remainingSeconds: 1500,
      totalSeconds: 1500,
    });
    expect(fraction).toBe(0);
  });

  it('returns 1 when nothing remains', () => {
    const fractionZero = calculateProgressFraction({
      remainingSeconds: 0,
      totalSeconds: 1500,
    });
    expect(fractionZero).toBe(1);

    const fractionNegative = calculateProgressFraction({
      remainingSeconds: -5,
      totalSeconds: 1500,
    });
    expect(fractionNegative).toBe(1);
  });

  it('a paused snapshot produces the same progress value twice without drifting', () => {
    const pausedSnap: ProgressRingSnapshot = {
      phase: 'focus',
      running: false,
      remainingSeconds: 600,
      totalSeconds: 1500,
    };
    const val1 = calculateProgressFraction(pausedSnap);
    const val2 = calculateProgressFraction(pausedSnap);
    expect(val1).toBe(val2);
    expect(val1).toBe(0.6);
  });

  it('the three phases are distinguishable in the ring styling', () => {
    const focusClass = getPhaseRingClass('focus');
    const shortRestClass = getPhaseRingClass('shortRest');
    const longRestClass = getPhaseRingClass('longRest');

    expect(focusClass).toBe('tempo-widget-ring-focus');
    expect(shortRestClass).toBe('tempo-widget-ring-short-rest');
    expect(longRestClass).toBe('tempo-widget-ring-long-rest');

    expect(focusClass).not.toBe(shortRestClass);
    expect(shortRestClass).not.toBe(longRestClass);
    expect(focusClass).not.toBe(longRestClass);
  });

  it('a zero total or invalid values do not produce NaN or Infinity', () => {
    const zeroTotal = calculateProgressFraction({
      remainingSeconds: 0,
      totalSeconds: 0,
    });
    expect(Number.isFinite(zeroTotal)).toBe(true);
    expect(zeroTotal).toBe(0);

    const zeroTotalWithRemaining = calculateProgressFraction({
      remainingSeconds: 10,
      totalSeconds: 0,
    });
    expect(Number.isFinite(zeroTotalWithRemaining)).toBe(true);
    expect(zeroTotalWithRemaining).toBe(0);

    const negativeTotal = calculateProgressFraction({
      remainingSeconds: 10,
      totalSeconds: -100,
    });
    expect(Number.isFinite(negativeTotal)).toBe(true);
    expect(negativeTotal).toBe(0);

    const nanSand = calculateSandLevel({
      remainingSeconds: 10,
      totalSeconds: 0,
    });
    expect(Number.isFinite(nanSand)).toBe(true);
    expect(nanSand).toBe(0);
  });
});

describe('hourglass sand level and phase turnover', () => {
  it('sand sits at the top when idle (1.0)', () => {
    const idleSnap: ProgressRingSnapshot = {
      phase: 'focus',
      running: false,
      remainingSeconds: 1500,
      totalSeconds: 1500,
    };
    expect(isTimerIdle(idleSnap)).toBe(true);
    expect(calculateSandLevel(idleSnap)).toBe(1);
  });

  it('sand drains across the phase when running', () => {
    const halfSnap: ProgressRingSnapshot = {
      phase: 'focus',
      running: true,
      remainingSeconds: 750,
      totalSeconds: 1500,
    };
    expect(calculateSandLevel(halfSnap)).toBe(0.5);

    const finishedSnap: ProgressRingSnapshot = {
      phase: 'focus',
      running: true,
      remainingSeconds: 0,
      totalSeconds: 1500,
    };
    expect(calculateSandLevel(finishedSnap)).toBe(0);
  });

  it('stops when paused and feeding the same snapshot twice yields the same sand level', () => {
    const pausedSnap: ProgressRingSnapshot = {
      phase: 'focus',
      running: false,
      remainingSeconds: 600,
      totalSeconds: 1500,
    };
    // Crucial assertion: deterministic sand level derived purely from snapshot, not an independent timer
    const levelFirstCall = calculateSandLevel(pausedSnap);
    const levelSecondCall = calculateSandLevel(pausedSnap);
    expect(levelFirstCall).toBe(0.4);
    expect(levelFirstCall).toBe(levelSecondCall);
  });

  it('hourglass turns over between focus and rest phases', () => {
    expect(isHourglassFlipped('focus')).toBe(false);
    expect(isHourglassFlipped('shortRest')).toBe(true);
    expect(isHourglassFlipped('longRest')).toBe(true);
  });

  it('calculateRingDash returns valid SVG dash values', () => {
    const dash0 = calculateRingDash(0, 14);
    expect(dash0.dashOffset).toBe(dash0.circumference);

    const dash1 = calculateRingDash(1, 14);
    expect(dash1.dashOffset).toBe(0);

    const dashHalf = calculateRingDash(0.5, 14);
    expect(dashHalf.dashOffset).toBeCloseTo(dashHalf.circumference / 2, 1);
  });

  it('getRingAndHourglassState bundles all visual properties correctly', () => {
    const state = getRingAndHourglassState({
      phase: 'focus',
      running: true,
      remainingSeconds: 600,
      totalSeconds: 1500,
    });

    expect(state.progressFraction).toBe(0.6);
    expect(state.sandLevel).toBe(0.4);
    expect(state.isIdle).toBe(false);
    expect(state.isFlipped).toBe(false);
    expect(state.phaseClass).toBe('tempo-widget-ring-focus');
    expect(state.isFlowing).toBe(true);
    expect(state.ringDashOffset).toBeLessThan(state.ringCircumference);
  });
});
