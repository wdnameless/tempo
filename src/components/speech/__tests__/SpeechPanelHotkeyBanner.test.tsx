import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SpeechPanel } from '../SpeechPanel';
import { DEFAULT_SPEECH_CONFIG } from '../../../services/speechSettings';
import { GLOBAL_HOTKEYS_PREF_KEY } from '../PttSettings';

const hotkeyStatusMock = vi.fn();
const resumeShortcutsMock = vi.fn();
const setPrefMock = vi.fn();

vi.mock('../../../services/stt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/stt')>();
  return {
    ...actual,
    hotkeyStatus: () => hotkeyStatusMock(),
    resumeShortcuts: () => resumeShortcutsMock(),
    listModels: vi.fn(async () => []),
    downloadProgress: vi.fn(async () => []),
    setEngine: vi.fn(async () => {}),
  };
});

vi.mock('../../../services/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/settings')>();
  return {
    ...actual,
    setPref: (...args: unknown[]) => setPrefMock(...args),
    subscribePrefs: vi.fn(() => () => {}),
  };
});

vi.mock('../../../services/sttEvents', () => ({
  onSttEvent: vi.fn(() => () => {}),
}));

describe('SpeechPanel hotkey warning banner', () => {
  beforeEach(() => {
    hotkeyStatusMock.mockReset();
    resumeShortcutsMock.mockReset();
    setPrefMock.mockReset();
    resumeShortcutsMock.mockResolvedValue(undefined);
    setPrefMock.mockResolvedValue(undefined);
  });

  it('surfaces a 1-click re-enable banner when global hotkeys are suspended', async () => {
    hotkeyStatusMock
      .mockResolvedValueOnce({
        transcribe: 'Ctrl+Space',
        cancel: 'Escape',
        transcribeRegistered: false,
        cancelRegistered: false,
        suspended: true,
      })
      .mockResolvedValueOnce({
        transcribe: 'Ctrl+Space',
        cancel: 'Escape',
        transcribeRegistered: true,
        cancelRegistered: false,
        suspended: false,
      });

    render(
      <SpeechPanel
        config={{ ...DEFAULT_SPEECH_CONFIG, enabled: true, onboarded: true, hotkey: 'Ctrl+Space' }}
        onChange={vi.fn()}
      />,
    );

    const banner = await screen.findByTestId('speech-hotkey-warning-banner');
    expect(banner.textContent).toContain('Ctrl+Space');

    fireEvent.click(screen.getByTestId('speech-enable-hotkeys-btn'));

    await waitFor(() => {
      expect(setPrefMock).toHaveBeenCalledWith(GLOBAL_HOTKEYS_PREF_KEY, true);
      expect(resumeShortcutsMock).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('speech-hotkey-warning-banner')).toBeNull();
    });
  });

  it('stays hidden when transcribe shortcut is active and registered', async () => {
    hotkeyStatusMock.mockResolvedValue({
      transcribe: 'Ctrl+Space',
      cancel: 'Escape',
      transcribeRegistered: true,
      cancelRegistered: false,
      suspended: false,
    });

    render(
      <SpeechPanel
        config={{ ...DEFAULT_SPEECH_CONFIG, enabled: true, onboarded: true, hotkey: 'Ctrl+Space' }}
        onChange={vi.fn()}
      />,
    );

    await waitFor(() => expect(hotkeyStatusMock).toHaveBeenCalled());
    expect(screen.queryByTestId('speech-hotkey-warning-banner')).toBeNull();
  });
});
