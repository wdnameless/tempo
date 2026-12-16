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

  it('renders minimalist floating companion pill by default with dynamic icons for listening, thinking, and tools, and expands to full chat', async () => {
    render(<LiveHud />);
    expect(screen.getByTestId('live-hud-compact')).toBeTruthy();
    await waitFor(() => expect(listeners.has('live://state')).toBe(true));

    // Listening / recording state icon
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('recording');

    // Thinking state icon
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'thinking' } });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('thinking');

    // Tool call active -> dynamic tool icon (MCP)
    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-obs', name: 'mcp__obsidian__search', args: { query: 'roadmap' } },
      });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:mcp');
    expect(screen.getByTestId('live-hud-status-btn').textContent).toContain('MCP: roadmap');

    // Tool finishes -> returns to thinking/listening icon
    act(() => {
      listeners.get('live://tool-done')?.({ payload: { id: 'call-obs', ok: true } });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('thinking');

    // One-click expand to fullscreen Tempo chat for context & screenshots
    fireEvent.click(screen.getByTestId('live-hud-open-main-btn'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('focus_main_window', { tab: 'live', maximize: true });
    });
  });

  it('deduplicates streaming transcript chunks in expanded drawer and sends text commands', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://transcript')).toBe(true));

    // Expand from minimalist companion pill into activity log drawer
    fireEvent.click(screen.getByTestId('live-hud-collapse-btn'));
    const feed = screen.getByTestId('live-hud-feed');

    // Emit 4 incremental chunks of ONE model turn (exact bug reported in screenshot!)
    act(() => {
      listeners.get('live://transcript')?.({
        payload: { id: 'turn-abc:0', role: 'model', text: 'Понял, проверил инструменты: сервер', final: false, at: 1000 },
      });
      listeners.get('live://transcript')?.({
        payload: { id: 'turn-abc:1', role: 'model', text: 'Понял, проверил инструменты: сервер Obsidian сейчас', final: false, at: 1100 },
      });
      listeners.get('live://transcript')?.({
        payload: { id: 'turn-abc:2', role: 'model', text: 'Понял, проверил инструменты: сервер Obsidian сейчас отвечает.', final: false, at: 1200 },
      });
      listeners.get('live://transcript')?.({
        payload: { id: 'turn-abc:final', role: 'model', text: 'Понял, проверил инструменты: сервер Obsidian сейчас отвечает.', final: true, at: 1300 },
      });
    });

    // Must be merged into EXACTLY ONE row, never 4 duplicate rows!
    const entries = screen.getAllByTestId(/^live-hud-entry-turn:/);
    expect(entries).toHaveLength(1);
    expect(entries[0].textContent).toContain('сервер Obsidian сейчас отвечает.');

    // Send a text command from expanded bar
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'прокрути вниз' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_send_text', { text: 'прокрути вниз' });
    });

    // Clear log works
    fireEvent.click(screen.getByTestId('live-hud-clear-log-btn'));
    expect(feed.textContent).not.toContain('Obsidian');
  });

  it('closes widget via right-click context menu and Escape when idle', async () => {
    render(<LiveHud />);
    const root = screen.getByTestId('live-hud-root');

    fireEvent.contextMenu(root, { clientX: 80, clientY: 60 });
    expect(screen.getByTestId('live-hud-context-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('live-hud-ctx-close'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_toggle_hud', { open: false });
    });

    invokeMock.mockClear();
    fireEvent.keyDown(root, { key: 'Escape' });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_toggle_hud', { open: false });
    });
  });
});
