import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { LiveHud } from '../LiveHud';
import { serveHudSession } from '../../services/hudSession';

const invokeMock = vi.fn();
const listenMock = vi.fn();

const liveModesMock = vi.hoisted(() => ({
  state: {
    replyMode: 'voice' as 'voice' | 'captions',
    inputMode: 'micAndText' as 'micAndText' | 'keyboard',
    busy: false,
    error: null as string | null,
  },
  setReplyMode: vi.fn(async () => {}),
  setInputMode: vi.fn(async () => {}),
}));

vi.mock('../../services/liveModes', () => ({
  useLiveModes: () => ({
    ...liveModesMock.state,
    setReplyMode: liveModesMock.setReplyMode,
    setInputMode: liveModesMock.setInputMode,
  }),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

describe('LiveHud', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
    liveModesMock.setReplyMode.mockReset();
    liveModesMock.setReplyMode.mockResolvedValue(undefined);
    liveModesMock.setInputMode.mockReset();
    liveModesMock.setInputMode.mockResolvedValue(undefined);
    liveModesMock.state.replyMode = 'voice';
    liveModesMock.state.inputMode = 'micAndText';
    liveModesMock.state.busy = false;
    liveModesMock.state.error = null;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_telemetry_get') {
        return {
          framesSent: 2,
          framesSkippedDedup: 5,
          framesSkippedSpeechGate: 10,
          fastCommandsHit: 3,
          uiaHits: 2,
          ocrHits: 1,
          executorCalls: 1,
          memoryRecalls: 1,
          memoryRetains: 0,
          estimatedSessionUsd: 0.002,
          estimatedSavedUsd: 0.019,
        };
      }
      return { state: 'idle' };
    });
    listenMock.mockResolvedValue(() => {});
  });

  it('routes commands through the main conversation and keeps failed input for retry', async () => {
    const handle = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const close = serveHudSession(handle);
    try {
      render(<LiveHud />);
      const input = screen.getByRole('textbox') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'прокрути вниз' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText(/offline/);
      expect(input.value).toBe('прокрути вниз');
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(input.value).toBe(''));
      expect(handle).toHaveBeenCalledWith({ action: 'send', text: 'прокрути вниз' });
      expect(handle).toHaveBeenCalledTimes(2);
    } finally {
      close();
    }
  });

  it('starts keyboard Live before the first typed request and does not request the mic', async () => {
    liveModesMock.state.inputMode = 'keyboard';
    const handle = vi.fn().mockResolvedValue(undefined);
    const close = serveHudSession(handle);
    try {
      render(<LiveHud />);
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'поясни текст' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(handle).toHaveBeenCalledTimes(2));
      expect(handle.mock.calls.map(([request]) => request)).toEqual([
        { action: 'start' }, { action: 'send', text: 'поясни текст' },
      ]);
      expect(invokeMock).not.toHaveBeenCalledWith('live_mic_level');
    } finally {
      close();
    }
  });

  it('shows a pause button while active and toggles pause via direct commands', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_status') return { state: 'listening' };
      return {};
    });
    render(<LiveHud />);
    const btn = await screen.findByTestId('live-hud-pause-btn');
    expect(btn.getAttribute('aria-label')).toBe('Пауза');
    fireEvent.click(btn);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_pause');
    });
  });

  it('offers resume while paused', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_status') return { state: 'paused' };
      return {};
    });
    render(<LiveHud />);
    const btn = await screen.findByTestId('live-hud-pause-btn');
    expect(btn.getAttribute('aria-label')).toBe('Продолжить');
    fireEvent.click(btn);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_resume');
    });
  });

  it('hides HUD on Escape when idle', async () => {
    render(<LiveHud />);
    const root = screen.getByTestId('live-hud-root');
    fireEvent.keyDown(root, { key: 'Escape' });

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_toggle_hud', { open: false });
    });
  });

  it('toggles reply output mid-session and reflects captions state without touching lastReply', async () => {
    const listeners: Record<string, (ev: { payload: unknown }) => void> = {};
    listenMock.mockImplementation(async (event: string, cb: (ev: { payload: unknown }) => void) => {
      listeners[event] = cb;
      return () => {};
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_status') return { state: 'listening' };
      return {};
    });
    render(<LiveHud />);
    act(() => listeners['live://transcript']?.({ payload: { role: 'model', text: 'Готово, легенда не тронута' } }));
    await screen.findByText('Готово, легенда не тронута');

    const replyBtn = await screen.findByTestId('live-hud-reply-mode-btn');
    expect(replyBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(replyBtn);
    await waitFor(() => expect(liveModesMock.setReplyMode).toHaveBeenCalledWith('captions'));
    expect(invokeMock).not.toHaveBeenCalledWith('live_pause');
    expect(screen.getByText('Готово, легенда не тронута')).toBeTruthy();
  });

  it('shows the captions label and keeps the output toggle available while idle', async () => {
    liveModesMock.state.replyMode = 'captions';
    render(<LiveHud />);
    const replyBtn = await screen.findByTestId('live-hud-reply-mode-btn');
    expect(replyBtn.getAttribute('aria-pressed')).toBe('false');
    expect(replyBtn.getAttribute('aria-label')).toBe('Озвучка выключена · ответы на экране');
    fireEvent.click(replyBtn);
    await waitFor(() => expect(liveModesMock.setReplyMode).toHaveBeenCalledWith('voice'));
  });

  it('opens keyboard-only input only while idle and never presents it as listening', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_status') return { state: 'idle' };
      return {};
    });
    const { unmount } = render(<LiveHud />);
    const inputBtn = await screen.findByTestId('live-hud-input-mode-btn');
    expect(inputBtn.hasAttribute('disabled')).toBe(false);
    fireEvent.click(inputBtn);
    await waitFor(() => expect(liveModesMock.setInputMode).toHaveBeenCalledWith('keyboard'));
    unmount();

    liveModesMock.setInputMode.mockClear();
    liveModesMock.state.inputMode = 'keyboard';
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_status') return { state: 'listening' };
      return {};
    });
    render(<LiveHud />);
    const activeInputBtn = await screen.findByTestId('live-hud-input-mode-btn');
    expect(activeInputBtn.hasAttribute('disabled')).toBe(true);
    fireEvent.click(activeInputBtn);
    expect(liveModesMock.setInputMode).not.toHaveBeenCalled();
    expect(screen.getByText('Только клавиатура')).toBeTruthy();
    expect(screen.queryByText('Слушаю')).toBeNull();
    expect(invokeMock).not.toHaveBeenCalledWith('live_mic_level');
  });

  it('shows liveModes errors visibly and surfaces rejected mode changes', async () => {
    liveModesMock.state.error = 'mode save failed';
    const { unmount } = render(<LiveHud />);
    expect(screen.getByTestId('live-hud-mode-error').textContent).toContain('mode save failed');
    unmount();

    liveModesMock.state.error = null;
    liveModesMock.setReplyMode.mockRejectedValueOnce(new Error('ipc down'));
    render(<LiveHud />);
    fireEvent.click(screen.getByTestId('live-hud-reply-mode-btn'));
    await waitFor(() => expect(screen.getByTestId('live-hud-mode-error').textContent).toContain('ipc down'));
  });
});
