// src/services/interview/answerMode.ts
// Global tiny store for the interview answer mode: interview | thought | livecode.

export type AnswerMode = 'interview' | 'thought' | 'livecode';

type Listener = (mode: AnswerMode) => void;

let currentMode: AnswerMode = 'interview';
const listeners = new Set<Listener>();

/**
 * Returns the currently active answer mode.
 */
export function getAnswerMode(): AnswerMode {
  return currentMode;
}

/**
 * Updates the active answer mode and notifies subscribers.
 */
export function setAnswerMode(mode: AnswerMode): void {
  if (currentMode === mode) return;
  currentMode = mode;
  for (const listener of listeners) {
    try {
      listener(currentMode);
    } catch {
      // ignore listener error
    }
  }
}

/**
 * Subscribes to changes in answer mode. Returns an unsubscribe callback.
 */
export function subscribeAnswerMode(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Resets answer mode back to default 'interview'.
 */
export function resetAnswerMode(): void {
  setAnswerMode('interview');
}
