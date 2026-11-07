// src/services/interview/behaviorWatch.ts
// Pure counter and heuristic watcher for shorten/elaborate user signals per interview session.

export type BehaviorSignal = 'shorten' | 'elaborate';

export interface BehaviorCounts {
  shorten: number;
  elaborate: number;
}

export interface BehaviorWatchState {
  shorten: number;
  elaborate: number;
  threshold: number;
  prompted: {
    shorten: boolean;
    elaborate: boolean;
  };
}

export const SHORTEN_REGEX =
  /(?:^|[^\p{L}\p{N}_])(короче|покороче|кратко|сократи|лаконичнее|shorten|shorter|concise|brief)(?:$|[^\p{L}\p{N}_])/iu;

export const ELABORATE_REGEX =
  /(?:^|[^\p{L}\p{N}_])(подробнее|поподробнее|разверни|детальнее|поясни|распиши|elaborate|expand|longer|detail)(?:$|[^\p{L}\p{N}_])/iu;

/**
 * Pure function: creates an initial behavior watch state with configurable trigger threshold.
 */
export function createBehaviorWatchState(threshold = 3): BehaviorWatchState {
  return {
    shorten: 0,
    elaborate: 0,
    threshold,
    prompted: {
      shorten: false,
      elaborate: false,
    },
  };
}

/**
 * Pure function: records a signal and checks if threshold is crossed.
 */
export function recordBehaviorSignal(
  state: BehaviorWatchState,
  signal: BehaviorSignal,
): { nextState: BehaviorWatchState; triggered: BehaviorSignal | null } {
  const next: BehaviorWatchState = {
    ...state,
    prompted: { ...state.prompted },
  };

  let triggered: BehaviorSignal | null = null;

  if (signal === 'shorten') {
    next.shorten = state.shorten + 1;
    if (next.shorten >= next.threshold && !state.prompted.shorten) {
      next.prompted.shorten = true;
      triggered = 'shorten';
    }
  } else {
    next.elaborate = state.elaborate + 1;
    if (next.elaborate >= next.threshold && !state.prompted.elaborate) {
      next.prompted.elaborate = true;
      triggered = 'elaborate';
    }
  }

  return { nextState: next, triggered };
}

/**
 * Pure heuristic: detects shorten or elaborate request from question text.
 */
export function detectSignalFromText(text: string): BehaviorSignal | null {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (SHORTEN_REGEX.test(trimmed)) {
    return 'shorten';
  }
  if (ELABORATE_REGEX.test(trimmed)) {
    return 'elaborate';
  }
  return null;
}

/**
 * Returns user-facing suggested rule text for the triggered direction.
 */
export function getSuggestedRuleText(signal: BehaviorSignal, lang: 'ru' | 'en' = 'ru'): string {
  if (signal === 'shorten') {
    return lang === 'ru'
      ? 'Отвечать более кратко и лаконично'
      : 'Keep answers concise and brief';
  }
  return lang === 'ru'
    ? 'Давать более подробные и развернутые ответы'
    : 'Provide more detailed and comprehensive answers';
}

/**
 * Stateful wrapper for interview session lifecycle.
 */
export class BehaviorWatchSession {
  private state: BehaviorWatchState;

  constructor(threshold = 3) {
    this.state = createBehaviorWatchState(threshold);
  }

  /**
   * Records a direct signal ('shorten' | 'elaborate'). Returns signal if threshold is met.
   */
  recordSignal(signal: BehaviorSignal): BehaviorSignal | null {
    const { nextState, triggered } = recordBehaviorSignal(this.state, signal);
    this.state = nextState;
    return triggered;
  }

  /**
   * Manual Answer clicks <60 chars are counted as shorten signals.
   */
  recordManualAnswer(text: string): BehaviorSignal | null {
    const trimmed = text.trim();
    if (trimmed.length > 0 && trimmed.length < 60) {
      return this.recordSignal('shorten');
    }
    return null;
  }

  /**
   * Evaluates question text for verbal shorten/elaborate intent.
   */
  evaluateQuestion(text: string): BehaviorSignal | null {
    const signal = detectSignalFromText(text);
    if (signal) {
      return this.recordSignal(signal);
    }
    return null;
  }

  getCounts(): BehaviorCounts {
    return {
      shorten: this.state.shorten,
      elaborate: this.state.elaborate,
    };
  }

  dismiss(signal?: BehaviorSignal): void {
    if (!signal || signal === 'shorten') {
      this.state.shorten = 0;
      this.state.prompted.shorten = false;
    }
    if (!signal || signal === 'elaborate') {
      this.state.elaborate = 0;
      this.state.prompted.elaborate = false;
    }
  }

  reset(): void {
    this.state = createBehaviorWatchState(this.state.threshold);
  }
}
