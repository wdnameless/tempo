import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { LiveHud } from '../LiveHud';

const invokeMock = vi.fn();
const listeners = new Map<string, (ev: { payload: unknown }) => void>();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, cb: (ev: { payload: unknown }) => void) => {
    listeners.set(eventName, cb);
    return () => {
      listeners.delete(eventName);
    };
  }),
}));

describe('LiveHud', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listeners.clear();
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
      if (cmd === 'live_tasks_list') {
        return [];
      }
      return { state: 'idle' };
    });
  });

  it('renders detached Paseo-style widget, streams real-time actions/tools/transcripts, and sends text commands', async () => {
    render(<LiveHud />);
    const root = screen.getByTestId('live-hud-root');
    expect(root).toBeTruthy();
    expect(root.textContent).not.toMatch(/skydive/i);

    await waitFor(() => expect(listeners.has('live://tool')).toBe(true));

    // Stream a shell tool call, a file read action, and a live model transcript
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'thinking' } });
      listeners.get('live://tool')?.({
        payload: { id: 'call-1', name: 'os_shell', args: { command: 'git status' } },
      });
      listeners.get('live://action-log')?.({
        payload: { id: 'act-1', source: 'ocr', label: 'Read', detail: 'src/App.tsx', ok: true, durationMs: 42 },
      });
      listeners.get('live://transcript')?.({
        payload: { id: 'tr-1', role: 'model', text: 'Проверяю статус репозитория', final: true },
      });
    });

    const feed = screen.getByTestId('live-hud-feed');
    expect(feed.textContent).toContain('Shell');
    expect(feed.textContent).toContain('git status');
    expect(feed.textContent).toContain('Read');
    expect(feed.textContent).toContain('src/App.tsx');
    expect(feed.textContent).toContain('Проверяю статус репозитория');
    expect(screen.getByTestId('live-hud-thinking-row')).toBeTruthy();

    // Status pill focuses main Tempo Live window
    fireEvent.click(screen.getByTestId('live-hud-status-btn'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('focus_main_window', { tab: 'live' });
    });

    // Clear feed button empties the live log
    fireEvent.click(screen.getByTestId('live-hud-clear-log-btn'));
    expect(feed.textContent).not.toContain('git status');

    // Command input sends text directly
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'прокрути вниз' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_send_text', { text: 'прокрути вниз' });
    });
  });

  it('shows reconnecting status and hides widget on Escape when idle', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://state')).toBe(true));

    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'reconnecting' } });
    });
    expect(screen.getByTestId('live-hud-status-btn').textContent).toContain('Переподключение…');

    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'idle' } });
    });

    const root = screen.getByTestId('live-hud-root');
    fireEvent.keyDown(root, { key: 'Escape' });

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_toggle_hud', { open: false });
    });
  });

  it('closes widget via right-click context menu', async () => {
    render(<LiveHud />);
    const root = screen.getByTestId('live-hud-root');
    fireEvent.contextMenu(root, { clientX: 80, clientY: 80 });
    expect(screen.getByTestId('live-hud-context-menu')).toBeTruthy();

    fireEvent.click(screen.getByTestId('live-hud-ctx-close'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_toggle_hud', { open: false });
    });
  });
});
