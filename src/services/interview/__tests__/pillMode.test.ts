// src/services/interview/__tests__/pillMode.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import {
  resolveMode,
  appendDictationTranscript,
  getPillMode,
  setPillMode,
  switchMode,
  subscribePillMode,
  pillModeState,
  resetPillModeForTesting,
} from '../pillMode';

describe('pillMode pure helpers', () => {
  describe('resolveMode matrix', () => {
    it('resolves capturing = true to "meeting"', () => {
      expect(resolveMode(true)).toBe('meeting');
    });

    it('resolves capturing = false to "dictation"', () => {
      expect(resolveMode(false)).toBe('dictation');
    });
  });

  describe('appendDictationTranscript pure accumulation', () => {
    it('returns trimmed next chunk when current transcript is empty', () => {
      expect(appendDictationTranscript('', 'Hello')).toBe('Hello');
      expect(appendDictationTranscript('   ', 'World')).toBe('World');
    });

    it('returns current transcript if next chunk is empty or blank', () => {
      expect(appendDictationTranscript('Hello', '')).toBe('Hello');
      expect(appendDictationTranscript('Hello', '   ')).toBe('Hello');
    });

    it('joins current and next chunks with a single space and trims edges', () => {
      expect(appendDictationTranscript('Hello', 'world')).toBe('Hello world');
      expect(appendDictationTranscript('  Hello  ', '  world  ')).toBe('Hello world');
    });

    it('accumulates multiple sequential chunks correctly', () => {
      let text = '';
      text = appendDictationTranscript(text, 'Первое');
      text = appendDictationTranscript(text, 'предложение.');
      text = appendDictationTranscript(text, 'Второе');
      text = appendDictationTranscript(text, 'предложение.');
      expect(text).toBe('Первое предложение. Второе предложение.');
    });
  });
});

describe('pillMode store', () => {
  beforeEach(() => {
    resetPillModeForTesting('dictation');
  });

  it('exposes initial dictation mode via getPillMode and state object', () => {
    expect(getPillMode()).toBe('dictation');
    expect(pillModeState.mode).toBe('dictation');
  });

  it('notifies subscribers when mode is updated', () => {
    const subscriber = vi.fn();
    const unsub = subscribePillMode(subscriber);

    setPillMode('meeting');
    expect(subscriber).toHaveBeenCalledWith('meeting');
    expect(getPillMode()).toBe('meeting');
    expect(pillModeState.mode).toBe('meeting');

    unsub();
    setPillMode('dictation');
    expect(subscriber).toHaveBeenCalledTimes(1);
  });

  it('switches mode via switchMode in non-Tauri mode', async () => {
    const tauriWindow = window as unknown as Record<string, unknown>;
    const savedInternals = tauriWindow.__TAURI_INTERNALS__;
    delete tauriWindow.__TAURI_INTERNALS__;

    try {
      const seen: string[] = [];
      const unsub = pillModeState.subscribe((m) => seen.push(m));

      await switchMode('meeting');
      expect(seen).toContain('meeting');
      expect(pillModeState.mode).toBe('meeting');

      await switchMode('dictation');
      expect(seen).toContain('dictation');
      expect(pillModeState.mode).toBe('dictation');

      unsub();
    } finally {
      if (savedInternals !== undefined) {
        Object.defineProperty(window, '__TAURI_INTERNALS__', {
          value: savedInternals,
          writable: true,
          configurable: true,
        });
      }
    }
  });
});
