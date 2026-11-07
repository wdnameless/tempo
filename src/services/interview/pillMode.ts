// src/services/interview/pillMode.ts
// Pure state and event bindings for pill Dictation/Meeting modes.
// Single source of truth: mode = loopback_capturing ? 'meeting' : 'dictation'.

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../platform';

export type PillMode = 'dictation' | 'meeting';

export interface PillModeState {
  readonly mode: PillMode;
  setMode: (mode: PillMode) => void;
  subscribe: (listener: (mode: PillMode) => void) => () => void;
}

/**
 * Resolves pill mode from loopback capturing state.
 * Single source of truth: mode = capturing ? 'meeting' : 'dictation'.
 */
export function resolveMode(capturing: boolean): PillMode {
  return capturing ? 'meeting' : 'dictation';
}

/**
 * Pure accumulation helper for dictation transcript.
 * Appends new transcript chunk with spacing normalization.
 */
export function appendDictationTranscript(current: string, next: string): string {
  const trimmedNext = next.trim();
  if (!trimmedNext) return current;
  const trimmedCurrent = current.trim();
  if (!trimmedCurrent) return trimmedNext;
  return `${trimmedCurrent} ${trimmedNext}`;
}

let currentMode: PillMode = 'dictation';
const listeners = new Set<(mode: PillMode) => void>();
let isListening = false;
let unlistenState: (() => void) | null = null;
let pollTimeoutId: number | undefined;

function notifySubscribers(mode: PillMode): void {
  currentMode = mode;
  for (const listener of listeners) {
    try {
      listener(currentMode);
    } catch (err) {
      console.error('Error in pillMode subscriber:', err);
    }
  }
}

/**
 * Returns the currently cached pill mode.
 */
export function getPillMode(): PillMode {
  return currentMode;
}

/**
 * Directly sets local mode and notifies subscribers.
 */
export function setPillMode(mode: PillMode): void {
  notifySubscribers(mode);
}

/**
 * Queries the current loopback status from Tauri backend.
 */
export async function refreshLoopbackStatus(): Promise<PillMode> {
  if (!isTauri()) return currentMode;
  try {
    const capturing = await invoke<boolean>('interview_loopback_status');
    const resolved = resolveMode(Boolean(capturing));
    if (resolved !== currentMode) {
      notifySubscribers(resolved);
    }
    return resolved;
  } catch {
    return currentMode;
  }
}

function scheduleStatusPoll(): void {
  clearTimeout(pollTimeoutId);
  pollTimeoutId = setTimeout(() => {
    void refreshLoopbackStatus();
  }, 120);
}

/**
 * Switches mode by starting or stopping backend loopback capture.
 * meeting  -> invokes interview_loopback_start + status poll fallback
 * dictation -> invokes interview_loopback_stop + status poll fallback
 * non-Tauri -> local state update only.
 */
export async function switchMode(next: PillMode): Promise<void> {
  if (!isTauri()) {
    notifySubscribers(next);
    return;
  }

  try {
    if (next === 'meeting') {
      await invoke('interview_loopback_start');
    } else {
      await invoke('interview_loopback_stop');
    }
    scheduleStatusPoll();
  } catch (err) {
    console.warn('Failed to switch loopback mode in Tauri:', err);
    scheduleStatusPoll();
  }
}

/**
 * Initializes Tauri listener for interview://loopback-state and performs initial status check.
 */
export function initPillMode(): () => void {
  if (isListening) return () => {};
  isListening = true;

  if (isTauri()) {
    void refreshLoopbackStatus();

    void listen<{ capturing: boolean }>('interview://loopback-state', (event) => {
      const capturing = Boolean(event.payload?.capturing);
      notifySubscribers(resolveMode(capturing));
    }).then((unsub) => {
      unlistenState = unsub;
    }).catch((err) => {
      console.warn('Failed to subscribe to interview://loopback-state:', err);
    });
  }

  const handleWebToggle = () => {
    const next = currentMode === 'meeting' ? 'dictation' : 'meeting';
    void switchMode(next);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('pill://loopback-toggle', handleWebToggle);
  }

  return () => {
    isListening = false;
    if (unlistenState) {
      unlistenState();
      unlistenState = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pill://loopback-toggle', handleWebToggle);
    }
  };
}

/**
 * Subscribes to changes in pill mode. Returns an unsubscribe callback.
 */
export function subscribePillMode(listener: (mode: PillMode) => void): () => void {
  listeners.add(listener);
  if (!isListening) {
    initPillMode();
  }
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Default PillModeState object implementation.
 */
export const pillModeState: PillModeState = {
  get mode() {
    return currentMode;
  },
  setMode: (mode: PillMode) => {
    void switchMode(mode);
  },
  subscribe: subscribePillMode,
};

/**
 * Resets store state for unit testing.
 */
export function resetPillModeForTesting(initialMode: PillMode = 'dictation'): void {
  currentMode = initialMode;
  listeners.clear();
  isListening = false;
  clearTimeout(pollTimeoutId);
  pollTimeoutId = undefined;
  if (unlistenState) {
    unlistenState();
    unlistenState = null;
  }
}

// Auto-initialize when running in browser or Tauri environment
if (typeof window !== 'undefined') {
  initPillMode();
}
