// src/services/__tests__/liveVoice.test.ts

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import * as eventApi from '@tauri-apps/api/event';
import { LiveVoice, type LiveStatus } from '../liveVoice';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

vi.mock('../platform', () => ({
  isTauri: vi.fn(() => true),
}));

describe('LiveVoice.subscribe', () => {
  let stateListener: ((event: { payload: unknown }) => void) | null = null;
  let unlistenFn: Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    stateListener = null;
    unlistenFn = vi.fn();

    vi.mocked(eventApi.listen).mockImplementation(async (eventName, handler) => {
      if (eventName === 'live://state') {
        stateListener = handler as (event: { payload: unknown }) => void;
      }
      return unlistenFn;
    });
  });

  it('merges partial payload {state: "reconnecting"} over prior status keeping prior model', async () => {
    const received: LiveStatus[] = [];
    const unsub = LiveVoice.subscribe((s) => {
      received.push(s);
    });

    await Promise.resolve();
    expect(stateListener).toBeDefined();

    // 1. Initial full status
    const initialStatus: LiveStatus = {
      state: 'listening',
      model: 'models/gemini-3.8-live',
      vision: 'once',
      osArmed: true,
      sinceMs: 1234,
      error: null,
      awaitingArm: false,
    };
    stateListener!({ payload: initialStatus });

    expect(received).toHaveLength(1);
    expect(received[0].model).toBe('models/gemini-3.8-live');
    expect(received[0].state).toBe('listening');

    // 2. Partial reconnecting payload without model
    stateListener!({ payload: { state: 'reconnecting' } });

    expect(received).toHaveLength(2);
    const reconnectingStatus = received[1];
    expect(reconnectingStatus.state).toBe('reconnecting');
    expect(reconnectingStatus.model).toBe('models/gemini-3.8-live');
    expect(reconnectingStatus.vision).toBe('once');
    expect(reconnectingStatus.osArmed).toBe(true);
    expect(reconnectingStatus.sinceMs).toBe(1234);
    expect(reconnectingStatus.error).toBeNull();
    expect(reconnectingStatus.awaitingArm).toBe(false);

    // LiveVoice.status() returns the merged status
    expect(LiveVoice.status()?.model).toBe('models/gemini-3.8-live');
    expect(LiveVoice.status()?.state).toBe('reconnecting');

    unsub();
    expect(unlistenFn).toHaveBeenCalled();
  });

  it('absent fields keep previous values when status has partial fields', async () => {
    const received: LiveStatus[] = [];
    LiveVoice.subscribe((s) => received.push(s));
    await Promise.resolve();

    stateListener!({
      payload: {
        state: 'listening',
        model: 'gemini-test-model',
        vision: 'continuous',
        osArmed: false,
        sinceMs: null,
        error: { code: 'network', message: 'timeout' },
        awaitingArm: false,
      },
    });

    // Partial update clearing error and enabling awaitingArm
    stateListener!({
      payload: {
        error: null,
        awaitingArm: true,
      },
    });

    const last = received[received.length - 1];
    expect(last.model).toBe('gemini-test-model');
    expect(last.vision).toBe('continuous');
    expect(last.error).toBeNull();
    expect(last.awaitingArm).toBe(true);
  });
});
