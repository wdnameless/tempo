export type PomodoroPhase = 'focus' | 'shortRest' | 'longRest';

export interface ProgressRingSnapshot {
  phase: PomodoroPhase;
  running: boolean;
  remainingSeconds: number;
  totalSeconds: number;
}

function clampSeconds(input: {
  remainingSeconds: number;
  totalSeconds: number;
}): { remaining: number; total: number } | null {
  if (
    !input ||
    typeof input.totalSeconds !== 'number' ||
    input.totalSeconds <= 0 ||
    !Number.isFinite(input.totalSeconds) ||
    typeof input.remainingSeconds !== 'number' ||
    !Number.isFinite(input.remainingSeconds)
  ) {
    return null;
  }
  return {
    remaining: Math.max(0, Math.min(input.totalSeconds, input.remainingSeconds)),
    total: input.totalSeconds,
  };
}

/**
 * Вычисляет долю завершения текущей фазы: 1 - remaining / total.
 * 0.0 — в самом начале фазы (remaining === total).
 * 1.0 — когда время истекло (remaining <= 0).
 * Защищена от деления на 0, NaN и Infinity (возвращает 0).
 */
export function calculateProgressFraction(input: {
  remainingSeconds: number;
  totalSeconds: number;
}): number {
  const clamped = clampSeconds(input);
  if (!clamped) return 0;
  const fraction = 1 - clamped.remaining / clamped.total;
  return Math.round(fraction * 10000) / 10000;
}

/**
 * Проверяет, находятся ли часы в состоянии покоя/простоя.
 * Часы считаются в простое (idle), если они не запущены и время фазы еще не начало убывать
 * (remainingSeconds >= totalSeconds).
 */
export function isTimerIdle(input: {
  running?: boolean;
  remainingSeconds: number;
  totalSeconds: number;
}): boolean {
  if (!input) return true;
  return !input.running && input.remainingSeconds >= input.totalSeconds;
}

/**
 * Вычисляет уровень песка в верхнем резервуаре песочных часов (от 1.0 до 0.0).
 * - В простое (idle) или в самом начале фазы: песок наверху (1.0).
 * - Во время выполнения: песок убывает от 1.0 к 0.0 пропорционально remaining / total.
 * - При паузе: песок замирает на текущем значении (детерминированно из snapshot, без дрейфа).
 * - По завершении фазы: 0.0.
 */
export function calculateSandLevel(input: {
  remainingSeconds: number;
  totalSeconds: number;
  running?: boolean;
}): number {
  const clamped = clampSeconds(input);
  if (!clamped) return 0;
  if (isTimerIdle(input)) {
    return 1;
  }
  const level = clamped.remaining / clamped.total;
  return Math.round(level * 10000) / 10000;
}

/**
 * Проверяет, перевернуты ли песочные часы.
 * В фазе фокуса часы стоят прямо (false, песок течет сверху вниз).
 * В фазах отдыха (shortRest, longRest) часы переворачиваются (true / 180°).
 */
export function isHourglassFlipped(phase: PomodoroPhase): boolean {
  return phase === 'shortRest' || phase === 'longRest';
}

/**
 * Возвращает CSS-класс для кольца в зависимости от фазы помодоро,
 * позволяя визуально различать фокус, короткий отдых и длинный отдых.
 */
export function getPhaseRingClass(phase: PomodoroPhase): string {
  switch (phase) {
    case 'focus':
      return 'tempo-widget-ring-focus';
    case 'shortRest':
      return 'tempo-widget-ring-short-rest';
    case 'longRest':
      return 'tempo-widget-ring-long-rest';
    default:
      return 'tempo-widget-ring-focus';
  }
}

/**
 * Вычисляет stroke-dasharray и stroke-dashoffset для SVG-круга радиуса r.
 */
export function calculateRingDash(fraction: number, radius: number): {
  circumference: number;
  dashArray: number;
  dashOffset: number;
} {
  const clamped = Math.max(0, Math.min(1, fraction));
  const circumference = Math.round(2 * Math.PI * radius * 100) / 100;
  const dashOffset = Math.round((1 - clamped) * circumference * 100) / 100;
  return {
    circumference,
    dashArray: circumference,
    dashOffset,
  };
}

/**
 * Полный расчет состояния визуальных элементов виджета (кольца и часов) из снапшота.
 */
export interface RingAndHourglassVisualState {
  progressFraction: number; // 0..1
  sandLevel: number;        // 1..0 в верхнем сосуде
  isIdle: boolean;
  isFlipped: boolean;
  phaseClass: string;
  ringDashOffset: number;
  ringCircumference: number;
  isFlowing: boolean;       // струйка песка течет только когда running и есть песок
}

export function getRingAndHourglassState(
  snap: ProgressRingSnapshot,
  ringRadius = 14,
): RingAndHourglassVisualState {
  const progressFraction = calculateProgressFraction(snap);
  const sandLevel = calculateSandLevel(snap);
  const idle = isTimerIdle(snap);
  const flipped = isHourglassFlipped(snap.phase);
  const phaseClass = getPhaseRingClass(snap.phase);
  const { circumference, dashOffset } = calculateRingDash(progressFraction, ringRadius);
  const isFlowing = Boolean(snap.running && sandLevel > 0 && sandLevel < 1);

  return {
    progressFraction,
    sandLevel,
    isIdle: idle,
    isFlipped: flipped,
    phaseClass,
    ringDashOffset: dashOffset,
    ringCircumference: circumference,
    isFlowing,
  };
}
