import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { RecordingOverlay } from '../RecordingOverlay';
import { DictationIndicator } from '../../components/DictationIndicator';
import * as stt from '../../services/stt';
import * as sttEvents from '../../services/sttEvents';
import * as speechSettings from '../../services/speechSettings';

type EventCallback = (e: { payload: unknown }) => void;
const listeners = new Map<string, Set<EventCallback>>();

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((event: string, handler: EventCallback) => {
    if (!listeners.has(event)) {
      listeners.set(event, new Set());
    }
    listeners.get(event)!.add(handler);
    return Promise.resolve(() => {
      listeners.get(event)?.delete(handler);
    });
  }),
  emit: vi.fn(),
}));

vi.mock('../../services/stt', () => ({
  dictationState: vi.fn(),
  stopDictation: vi.fn().mockResolvedValue({ text: '', duration_ms: 0, engine: 'local' }),
  cancelDictation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../services/sttEvents', () => ({
  onSttEvent: vi.fn(() => () => {}),
}));

vi.mock('../../services/speechSettings', async (importOriginal) => {
  const actual = await importOriginal<typeof speechSettings>();
  return {
    ...actual,
    loadSpeechConfig: vi.fn(() => ({
      ...actual.DEFAULT_SPEECH_CONFIG,
      overlayEnabled: true,
      dictationWave: true,
      dictationWaveBars: 24,
    })),
    subscribeSpeechConfig: vi.fn(() => () => {}),
  };
});

function emitEvent(event: string, payload?: unknown) {
  const set = listeners.get(event);
  if (set) {
    set.forEach((cb) => cb({ payload }));
  }
}

describe('RecordingOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    vi.mocked(stt.dictationState).mockResolvedValue({
      recording: true,
      level: 0.5,
      since: Date.now() - 2000,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders nothing initially when not visible', () => {
    const { container } = render(<RecordingOverlay />);
    expect(container.firstChild).toBeNull();
  });

  it('renders pill with 9 wave bars and timer on stt://overlay-show (recording state)', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });

    const overlay = screen.getByTestId('recording-overlay');
    expect(overlay).toBeDefined();
    expect(overlay.getAttribute('data-state')).toBe('recording');

    // 9 wave bars
    const waveBars = screen.getAllByTestId('overlay-wave-bar');
    expect(waveBars).toHaveLength(9);

    // Timer is displayed
    expect(screen.getByTestId('overlay-timer')).toBeDefined();

    // Live panel must NOT be rendered in recording state
    expect(screen.queryByTestId('overlay-live-panel')).toBeNull();
  });

  it('smooths 9 bars exponentially on stt://dictation-level events', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });

    const barsBefore = screen.getAllByTestId('overlay-wave-bar');
    expect(barsBefore).toHaveLength(9);

    await act(async () => {
      emitEvent('stt://dictation-level', { level: 0.8 });
    });

    const barsAfter = screen.getAllByTestId('overlay-wave-bar');
    expect(barsAfter).toHaveLength(9);
    // Center bar should have non-minimal height
    const centerBar = barsAfter[4];
    expect(centerBar.style.height).not.toBe('0px');
  });

  it('renders live panel with committed and tentative text only in streaming state', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'streaming' });
    });

    // In streaming state, live panel is present
    expect(screen.getByTestId('overlay-live-panel')).toBeDefined();
    expect(screen.getAllByTestId('overlay-wave-bar')).toHaveLength(9);

    // Emit live text
    await act(async () => {
      emitEvent('stt://stream-text', {
        committed: 'Привет мир',
        tentative: 'продолжение',
      });
    });

    const committedEl = screen.getByTestId('overlay-committed-text');
    const tentativeEl = screen.getByTestId('overlay-tentative-text');

    expect(committedEl.textContent).toContain('Привет мир');
    expect(tentativeEl.textContent).toBe('продолжение');
  });

  it('renders spinner and status text in transcribing state without live panel', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'transcribing' });
    });

    expect(screen.queryByTestId('overlay-live-panel')).toBeNull();
    expect(screen.getByTestId('overlay-spinner')).toBeDefined();
    expect(screen.getByTestId('overlay-status-text').textContent).toBe('Распознаём…');
  });

  it('hides on stt://overlay-hide, dictation-stopped, cancelled, speech-error', async () => {
    const { container } = render(<RecordingOverlay />);

    // Test overlay-hide
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    await act(async () => {
      emitEvent('stt://overlay-hide');
    });
    expect(container.firstChild).toBeNull();

    // Test dictation-stopped
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    await act(async () => {
      emitEvent('stt://dictation-stopped');
    });
    expect(container.firstChild).toBeNull();

    // Test dictation-cancelled
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    await act(async () => {
      emitEvent('stt://dictation-cancelled');
    });
    expect(container.firstChild).toBeNull();

    // Test speech-error
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    await act(async () => {
      emitEvent('stt://speech-error');
    });
    expect(container.firstChild).toBeNull();
  });

  it('cancels dictation and hides overlay when cancel button is clicked', async () => {
    const { container } = render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });

    const cancelBtn = screen.getByTestId('overlay-cancel-button');
    await act(async () => {
      fireEvent.click(cancelBtn);
    });

    expect(stt.cancelDictation).toHaveBeenCalled();
    expect(container.firstChild).toBeNull();
  });
});

describe('DictationIndicator overlay suppression (R06)', () => {
  let eventHandler: ((e: sttEvents.SttEvent) => void) | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    listeners.clear();
    eventHandler = null;

    vi.mocked(sttEvents.onSttEvent).mockImplementation((handler) => {
      eventHandler = handler;
      return () => {
        eventHandler = null;
      };
    });

    vi.mocked(stt.dictationState).mockResolvedValue({
      recording: true,
      level: 0.5,
      since: Date.now() - 3000,
    });
  });

  it('suppresses pill variant while overlay is active', async () => {
    const { container } = render(<DictationIndicator variant="pill" pollIntervalMs={50} />);

    // Start recording
    await act(async () => {
      eventHandler?.({ type: 'dictation-started', mode: 'insert' });
    });

    // Indicator is rendered
    expect(screen.getByTestId('dictation-indicator')).toBeDefined();

    // Overlay shows -> indicator suppressed (returns null)
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording' });
    });
    expect(container.firstChild).toBeNull();

    // Overlay hides -> indicator reappears
    await act(async () => {
      emitEvent('stt://overlay-hide');
    });
    expect(screen.getByTestId('dictation-indicator')).toBeDefined();
  });

  it('suppresses overlay variant while external overlay is active', async () => {
    const { container } = render(<DictationIndicator variant="overlay" pollIntervalMs={50} />);

    // Start recording
    await act(async () => {
      eventHandler?.({ type: 'dictation-started', mode: 'insert' });
    });

    expect(screen.getByTestId('dictation-indicator')).toBeDefined();

    // Overlay shows -> indicator suppressed
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'streaming' });
    });
    expect(container.firstChild).toBeNull();

    // Overlay hides -> indicator restored
    await act(async () => {
      emitEvent('stt://overlay-hide');
    });
    expect(screen.getByTestId('dictation-indicator')).toBeDefined();
  });
});
