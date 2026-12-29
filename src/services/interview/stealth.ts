// src/services/interview/stealth.ts
// Shared reactive store for system-wide Invisible / Stealth mode across main
// window and floating interview pill.

import { useCallback, useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '../platform';

let stealthState = false;
const listeners = new Set<(enabled: boolean) => void>();
let initialized = false;

function notify(enabled: boolean): void {
  if (stealthState === enabled) return;
  stealthState = enabled;
  for (const listener of listeners) {
    try {
      listener(stealthState);
    } catch {
      // ignore subscriber errors
    }
  }
}

function initStealthSync(): void {
  if (initialized) return;
  initialized = true;
  if (!isTauri()) return;

  void invoke<boolean>('interview_get_stealth')
    .then((active) => notify(Boolean(active)))
    .catch(() => {});

  void listen<boolean>('interview://stealth', (event) => {
    notify(Boolean(event.payload));
  }).catch(() => {});

  void listen<boolean>('pill://stealth', (event) => {
    notify(Boolean(event.payload));
  }).catch(() => {});
}

export function getStealthMode(): boolean {
  return stealthState;
}

export async function setStealthMode(enabled: boolean): Promise<boolean> {
  if (!isTauri()) {
    notify(enabled);
    return enabled;
  }
  const applied = await invoke<boolean>('interview_set_stealth', { enabled });
  notify(Boolean(applied));
  return Boolean(applied);
}

export function subscribeStealthMode(listener: (enabled: boolean) => void): () => void {
  initStealthSync();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useStealthMode(): [boolean, (enabled: boolean) => Promise<void>] {
  const enabled = useSyncExternalStore(
    (onStoreChange) => subscribeStealthMode(() => onStoreChange()),
    getStealthMode,
    getStealthMode,
  );

  const update = useCallback(async (next: boolean) => {
    try {
      await setStealthMode(next);
    } catch (err) {
      console.error('Failed to toggle stealth mode:', err);
    }
  }, []);

  return [enabled, update];
}

export function resetStealthForTesting(): void {
  stealthState = false;
  listeners.clear();
  initialized = false;
}
