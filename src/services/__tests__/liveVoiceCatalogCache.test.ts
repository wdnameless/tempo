import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import * as coreApi from '@tauri-apps/api/core';
import * as eventApi from '@tauri-apps/api/event';
import { LiveVoice, type LiveVoiceOption } from '../liveVoice';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => null),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

vi.mock('../platform', () => ({
  isTauri: vi.fn(() => true),
}));

describe('LiveVoice voice catalog cache', () => {
  let invoke: Mock;
  let unlistenFn: Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    LiveVoice.invalidateLiveModels();
    invoke = vi.mocked(coreApi.invoke);
    unlistenFn = vi.fn();
    vi.mocked(eventApi.listen).mockResolvedValue(unlistenFn);
  });

  const voices: LiveVoiceOption[] = [
    { id: 'Kore', displayName: 'Kore' },
    { id: 'Fola', displayName: 'Fola' },
  ];

  it('invokes live_list_voices once, shares the result, and force refetches', async () => {
    invoke.mockResolvedValueOnce(voices);
    await expect(LiveVoice.listVoices()).resolves.toEqual(voices);
    await expect(LiveVoice.listVoices()).resolves.toEqual(voices);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('live_list_voices');

    invoke.mockResolvedValueOnce([{ id: 'Puck', displayName: 'Puck' }]);
    await expect(LiveVoice.listVoices(true)).resolves.toEqual([{ id: 'Puck', displayName: 'Puck' }]);
    expect(invoke).toHaveBeenCalledTimes(2);
    await expect(LiveVoice.listVoices()).resolves.toEqual([{ id: 'Puck', displayName: 'Puck' }]);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('shares an in-flight voice request', async () => {
    let resolve: (v: LiveVoiceOption[]) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const first = LiveVoice.listVoices();
    const second = LiveVoice.listVoices();
    expect(invoke).toHaveBeenCalledTimes(1);
    resolve(voices);
    await expect(first).resolves.toEqual(voices);
    await expect(second).resolves.toEqual(voices);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('does not cache failures, so retry re-invokes', async () => {
    invoke.mockRejectedValueOnce(new Error('no_key'));
    invoke.mockResolvedValueOnce(voices);
    await expect(LiveVoice.listVoices()).rejects.toThrow('no_key');
    await expect(LiveVoice.listVoices()).resolves.toEqual(voices);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('invalidateLiveModels drops both model and voice caches', async () => {
    invoke
      .mockResolvedValueOnce([{ id: 'gemini-4-live', displayName: 'Gemini 4 Live' }])
      .mockResolvedValueOnce(voices);
    await expect(LiveVoice.listModels()).resolves.toHaveLength(1);
    await expect(LiveVoice.listVoices()).resolves.toEqual(voices);
    expect(invoke).toHaveBeenCalledTimes(2);

    LiveVoice.invalidateLiveModels();
    invoke
      .mockResolvedValueOnce([{ id: 'gemini-live-1', displayName: 'Gemini Live 1' }])
      .mockResolvedValueOnce([{ id: 'Puck', displayName: 'Puck' }]);
    await expect(LiveVoice.listModels()).resolves.toEqual([
      { id: 'gemini-live-1', displayName: 'Gemini Live 1' },
    ]);
    await expect(LiveVoice.listVoices()).resolves.toEqual([{ id: 'Puck', displayName: 'Puck' }]);
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it('a stale in-flight voice response cannot repopulate the cache after invalidation', async () => {
    let resolveOld: (v: LiveVoiceOption[]) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
    const stale = LiveVoice.listVoices();
    LiveVoice.invalidateLiveModels();

    const fresh: LiveVoiceOption[] = [{ id: 'Fresh', displayName: 'Fresh' }];
    invoke.mockResolvedValueOnce(fresh);
    await expect(LiveVoice.listVoices()).resolves.toEqual(fresh);

    resolveOld(voices);
    await expect(stale).resolves.toEqual(voices);
    await expect(LiveVoice.listVoices()).resolves.toEqual(fresh);
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
