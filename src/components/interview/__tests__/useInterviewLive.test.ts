import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInterviewLive, type LoopbackEvent } from '../useInterviewLive';
import { streamAnswer } from '../../../services/interview/answers';
import type * as Answers from '../../../services/interview/answers';
import { setPillMode } from '../../../services/interview/pillMode';
import { coachPreference, gemma } from '../../../services/interview/coach';

const ipc = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  invoke: vi.fn(async (command: string): Promise<unknown> => command === 'interview_loopback_status' ? true : []),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc.invoke, Channel: class {} }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    ipc.listeners.set(name, handler);
    return () => ipc.listeners.delete(name);
  },
}));
vi.mock('../../../services/platform', () => ({ isTauri: () => true }));
vi.mock('../../../services/sttEvents', () => ({ onSttEvent: () => () => {} }));
vi.mock('../../../services/interview/answers', async (original) => ({
  ...await original<typeof Answers>(),
  streamAnswer: vi.fn(async () => 'Ответ'),
}));

function final(stream: 'me' | 'them', text: string) {
  const payload: LoopbackEvent = { stream, text, final: true };
  ipc.listeners.get('interview://stream')!({ payload });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  setPillMode('meeting');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Interview audio routing', () => {
  it('keeps mic notes out of the system question and answers only the remote speaker', async () => {
    const { result } = renderHook(() => useInterviewLive({ scenario: 'interview', lang: 'ru' }));
    await act(async () => {
      final('them', 'Как устроен');
      final('me', 'Секунду');
      final('them', 'индекс?');
    });
    expect(result.current.turns).toMatchObject([
      { role: 'note', text: 'Секунду', stream: 'me' },
      { role: 'question', text: 'Как устроен индекс?', stream: 'them' },
      { role: 'answer', text: 'Ответ' },
    ]);
    expect(streamAnswer).toHaveBeenCalledTimes(1);
  });

  it('sends only the current question to an opted-in coach during an ordinary meeting', async () => {
    localStorage.setItem(coachPreference, gemma);
    try {
      ipc.invoke.mockImplementation(async (command: string): Promise<unknown> =>
        command === 'interview_coach_hint' ? 'План ответа' : []);
      const { result } = renderHook(() => useInterviewLive({ scenario: 'interview', lang: 'ru' }));
      await act(async () => {
        final('me', 'Приватная заметка');
        final('them', 'Что такое B-tree?');
      });
      expect(ipc.invoke).toHaveBeenCalledWith('interview_coach_hint', {
        model: gemma, language: 'ru', previous: '', question: 'Что такое B-tree?', topic: '',
        onDelta: expect.anything(),
      });
      expect(result.current.turns.at(-1)?.text).toBe('План ответа');
      expect(streamAnswer).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(coachPreference);
      ipc.invoke.mockRestore();
    }
  });

  it('leaves explicit questions in the manual buffer when auto-answer is off', async () => {
    const { result } = renderHook(() => useInterviewLive({ scenario: 'interview', lang: 'ru' }));
    act(() => result.current.toggleAutoAsk());
    await act(async () => {
      final('them', 'Что такое индекс?');
      await vi.advanceTimersByTimeAsync(1300);
    });
    expect(streamAnswer).not.toHaveBeenCalled();
    await act(async () => result.current.handleManualAction());
    expect(result.current.turns[0]).toMatchObject({ stream: 'them', text: 'Что такое индекс?' });
    expect(streamAnswer).toHaveBeenCalledTimes(1);
  });

  it('keeps a held question until the same speaker completes it', async () => {
    const { result } = renderHook(() => useInterviewLive({ scenario: 'interview', lang: 'ru' }));
    await act(async () => {
      final('them', 'Расскажите как');
      await vi.advanceTimersByTimeAsync(1300);
    });
    expect(streamAnswer).not.toHaveBeenCalled();
    await act(async () => {
      final('them', 'работает поиск?');
      await vi.advanceTimersByTimeAsync(1300);
    });
    expect(result.current.turns[0].text).toBe('Расскажите как работает поиск?');
  });

  it('does not repopulate a cleared feed with a late answer', async () => {
    const { promise, resolve } = Promise.withResolvers<string>();
    vi.mocked(streamAnswer).mockReturnValueOnce(promise);
    const { result } = renderHook(() => useInterviewLive({ scenario: 'interview', lang: 'ru' }));
    await act(async () => {
      final('them', 'Что такое индекс?');
      await vi.advanceTimersByTimeAsync(1300);
    });
    await act(async () => {
      result.current.handleClearFeed();
      resolve('Устаревший ответ');
    });
    expect(result.current.turns).toEqual([]);
  });
});
