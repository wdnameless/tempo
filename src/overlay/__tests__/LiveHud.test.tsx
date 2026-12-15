import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LiveHud } from '../LiveHud';

const invokeMock = vi.fn();
const listenMock = vi.fn();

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

  it('renders Skydive floating HUD and submits text commands via live_send_text', async () => {
    render(<LiveHud />);
    expect(screen.getByTestId('live-hud-root')).toBeTruthy();

    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'прокрути вниз' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_send_text', { text: 'прокрути вниз' });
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
});
