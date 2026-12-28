// src/services/__tests__/liveVoice.test.ts

import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import * as coreApi from '@tauri-apps/api/core';
import * as eventApi from '@tauri-apps/api/event';
import { LiveVoice, type LiveStatus, type LiveJob } from '../liveVoice';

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

describe('LiveVoice.listModels shared catalog cache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    LiveVoice.invalidateLiveModels();
  });

  it('passes the typed IPC result through untouched (Rust normalizes)', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    const catalog = [
      { id: 'gemini-4-live', displayName: 'Gemini 4 Live' },
      { id: 'gemini-3.1-flash-live-preview', displayName: 'gemini-3.1-flash-live-preview' },
    ];
    invoke.mockResolvedValue(catalog);

    const models = await LiveVoice.listModels();
    expect(models).toBe(catalog);
    expect(invoke).toHaveBeenCalledWith('live_list_models');
  });

  it('invokes live_list_models once, shares the result, and force refetches', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    invoke.mockResolvedValue([{ id: 'gemini-4-live', displayName: 'Gemini 4 Live' }]);

    const first = await LiveVoice.listModels();
    const second = await LiveVoice.listModels();
    expect(first).toEqual([{ id: 'gemini-4-live', displayName: 'Gemini 4 Live' }]);
    expect(second).toBe(first);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('live_list_models');

    await LiveVoice.listModels(true);
    expect(invoke).toHaveBeenCalledTimes(2);

    LiveVoice.invalidateLiveModels();
    await LiveVoice.listModels();
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('stale in-flight response never overwrites the cache after invalidation (key change)', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    const oldReq = Promise.withResolvers<unknown>();
    const newReq = Promise.withResolvers<unknown>();
    invoke.mockImplementationOnce(() => oldReq.promise).mockImplementationOnce(() => newReq.promise);

    // Request under the old key starts, then the key changes: invalidate
    // (no picker needs to be mounted) and a fresh request starts.
    const stale = LiveVoice.listModels(true);
    LiveVoice.invalidateLiveModels();
    const fresh = LiveVoice.listModels(true);

    newReq.resolve([{ id: 'gemini-new-key-live', displayName: 'New' }]);
    await expect(fresh).resolves.toEqual([{ id: 'gemini-new-key-live', displayName: 'New' }]);

    // The old-key response resolves LAST — it must not clobber the cache.
    oldReq.resolve([{ id: 'gemini-old-key-live', displayName: 'Old' }]);
    await stale;

    await expect(LiveVoice.listModels()).resolves.toEqual([
      { id: 'gemini-new-key-live', displayName: 'New' },
    ]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('older force-refetch resolving last does not overwrite the newer cache', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    const reqA = Promise.withResolvers<unknown>();
    const reqB = Promise.withResolvers<unknown>();
    invoke.mockImplementationOnce(() => reqA.promise).mockImplementationOnce(() => reqB.promise);

    const a = LiveVoice.listModels(true);
    const b = LiveVoice.listModels(true);
    reqB.resolve([{ id: 'gemini-b-live', displayName: 'B' }]);
    await b;
    reqA.resolve([{ id: 'gemini-a-live', displayName: 'A' }]);
    await a;

    await expect(LiveVoice.listModels()).resolves.toEqual([
      { id: 'gemini-b-live', displayName: 'B' },
    ]);
  });

  it('does not cache failures, so retry re-invokes', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    invoke.mockRejectedValueOnce(new Error('no_key'));
    invoke.mockResolvedValueOnce([{ id: 'gemini-4-live' }]);

    await expect(LiveVoice.listModels()).rejects.toThrow('no_key');
    await expect(LiveVoice.listModels()).resolves.toEqual([{ id: 'gemini-4-live' }]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

describe('LiveVoice slice D host binding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('toolsRegister/unregister invoke the right commands with payloads', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    invoke.mockResolvedValueOnce(['notes_search']);
    const names = await LiveVoice.toolsRegister([
      { name: 'notes_search', description: 'Search notes' },
    ]);
    expect(names).toEqual(['notes_search']);
    expect(invoke).toHaveBeenCalledWith('live_tools_register', {
      declarations: [{ name: 'notes_search', description: 'Search notes' }],
    });
    invoke.mockResolvedValueOnce(['notes_search']);
    await LiveVoice.toolsUnregister(['notes_search']);
    expect(invoke).toHaveBeenCalledWith('live_tools_unregister', { names: ['notes_search'] });
  });

  it('injectContext/setMicMuted/setVisionTarget map to IPC args', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    await LiveVoice.injectContext('meeting at 3');
    expect(invoke).toHaveBeenCalledWith('live_inject_context', { text: 'meeting at 3' });
    invoke.mockResolvedValueOnce(true);
    expect(await LiveVoice.setMicMuted(true)).toBe(true);
    expect(invoke).toHaveBeenCalledWith('live_set_mic_muted', { muted: true });
    await LiveVoice.setVisionTarget(2);
    expect(invoke).toHaveBeenCalledWith('live_set_vision_target', { monitorId: 2 });
    await LiveVoice.setVisionTarget(null);
    expect(invoke).toHaveBeenCalledWith('live_set_vision_target', { monitorId: null });
  });

  it('cancelJob invokes live_cancel_job with the job id', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    invoke.mockResolvedValueOnce(undefined);
    await LiveVoice.cancelJob('job-7');
    expect(invoke).toHaveBeenCalledWith('live_cancel_job', { id: 'job-7' });
  });

  it('subscribeJobs binds live://job and forwards payloads', async () => {
    let jobListener: ((event: { payload: unknown }) => void) | null = null;
    const unlistenFn = vi.fn();
    vi.mocked(eventApi.listen).mockImplementationOnce(async (_eventName, handler) => {
      jobListener = handler as (event: { payload: unknown }) => void;
      return unlistenFn;
    });
    const received: LiveJob[] = [];
    const unsub = LiveVoice.subscribeJobs((j) => received.push(j));
    await Promise.resolve();
    expect(eventApi.listen).toHaveBeenCalledWith('live://job', expect.any(Function));
    const job: LiveJob = { id: 'j1', kind: 'paseo', label: 'OMP dev task', status: 'running' };
    jobListener!({ payload: job });
    expect(received).toEqual([job]);
    unsub();
    expect(unlistenFn).toHaveBeenCalled();
  });

  it('starts training without resuming personal chat or sending normal user instructions', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    invoke.mockImplementation(async (cmd) => cmd === 'live_status' ? { state: 'idle' } : { state: 'listening' });
    await LiveVoice.startInterview('Backend', new AbortController().signal);
    expect(invoke).toHaveBeenCalledWith('live_start', { interviewPrompt: 'Backend' });
  });

  it('does not replace another session or start after cancellation', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    const controller = new AbortController();
    invoke.mockResolvedValueOnce({ state: 'speaking' });
    await expect(LiveVoice.startInterview('QA', controller.signal)).rejects.toThrow('live_busy');
    controller.abort();
    invoke.mockResolvedValueOnce({ state: 'idle' });
    await expect(LiveVoice.startInterview('QA', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('live_start');
    expect(invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('live_stop');
  });

  it('start pushes persisted settings (incl. mcpServers) before live_start', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    const order: string[] = [];
    invoke.mockImplementation(async (cmd: string) => {
      order.push(cmd);
      if (cmd === 'live_start') {
        return {
          state: 'listening',
          model: 'gemini-3.1-flash-live-preview',
          vision: 'off',
          osArmed: false,
          awaitingArm: false,
          sinceMs: null,
          error: null,
        };
      }
      return {};
    });
    const s = await LiveVoice.start();
    expect(s.state).toBe('listening');
    expect(order[0]).toBe('live_settings_set');
    expect(order[order.length - 1]).toBe('live_start');
    expect(order.indexOf('db_pref_set')).toBeGreaterThan(order.indexOf('live_settings_set'));
    expect(order.lastIndexOf('db_pref_set')).toBeLessThan(order.indexOf('live_start'));
    const settingsCall = invoke.mock.calls.find((c) => c[0] === 'live_settings_set');
    expect(settingsCall?.[1]).toEqual(
      expect.objectContaining({ patch: expect.objectContaining({ mcpServers: [] }) }),
    );
  });

  it('start propagates a locked-fleet rejection and never calls live_start', async () => {
    const invoke = vi.mocked(coreApi.invoke);
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_settings_set') throw 'mcp_fleet_locked_while_active';
      if (cmd === 'live_start') {
        return {
          state: 'listening',
          model: 'm',
          vision: 'off',
          osArmed: false,
          awaitingArm: false,
          sinceMs: null,
          error: null,
        };
      }
      return undefined;
    });
    await expect(LiveVoice.start()).rejects.toBe('mcp_fleet_locked_while_active');
    expect(invoke.mock.calls.filter((c) => c[0] === 'live_start')).toHaveLength(0);
  });

  it('subscribeCursor binds live://cursor and forwards payloads', async () => {
    let cursorListener: ((event: { payload: unknown }) => void) | null = null;
    const unlistenFn = vi.fn();
    vi.mocked(eventApi.listen).mockImplementationOnce(async (_eventName, handler) => {
      cursorListener = handler as (event: { payload: unknown }) => void;
      return unlistenFn;
    });
    const received: Array<{ x: number; y: number; action: string }> = [];
    const unsub = LiveVoice.subscribeCursor((c) => {
      received.push(c);
    });
    await Promise.resolve();
    expect(eventApi.listen).toHaveBeenCalledWith('live://cursor', expect.any(Function));
    cursorListener!({ payload: { x: 500, y: 250, action: 'click' } });
    expect(received).toEqual([{ x: 500, y: 250, action: 'click' }]);
    unsub();
    expect(unlistenFn).toHaveBeenCalled();
  });
});
