import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { RecordingOverlay } from '../RecordingOverlay';
import { DictationIndicator } from '../../components/DictationIndicator';
import * as stt from '../../services/stt';
import * as sttEvents from '../../services/sttEvents';
import * as speechSettings from '../../services/speechSettings';

type EventCallback = (e: { payload: unknown }) => void;
const listeners = vi.hoisted(() => new Map<string, Set<EventCallback>>());

// The overlay asks the backend for its current state on mount (late-mount
// catch-up). Without this stub that call throws and the component never paints.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(() => Promise.resolve(null)),
}));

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
      hotkey: true,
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

  it('renders pill with 12 wave bars and timer on stt://overlay-show (recording state)', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });

    const overlay = screen.getByTestId('recording-overlay');
    expect(overlay).toBeDefined();
    expect(overlay.getAttribute('data-state')).toBe('recording');

    // 12 bars read as a wave in a compact pill.
    const waveBars = screen.getAllByTestId('overlay-wave-bar');
    expect(waveBars).toHaveLength(12);

    // Timer is displayed
    expect(screen.getByTestId('overlay-timer')).toBeDefined();

    // Live panel must NOT be rendered in recording state
    expect(screen.queryByTestId('overlay-live-panel')).toBeNull();
  });

  it('animates 12 bars from the reported level', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });

    const barsBefore = screen.getAllByTestId('overlay-wave-bar');
    expect(barsBefore).toHaveLength(12);

    await act(async () => {
      emitEvent('stt://dictation-level', { level: 0.8 });
    });
    // The wave is animated per frame; give it one frame to react.
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });

    const barsAfter = screen.getAllByTestId('overlay-wave-bar');
    expect(barsAfter).toHaveLength(12);
    // R03: bars are updated via DOM refs (transform/opacity), not React state
    // or layout-triggering height.
    expect(
      barsAfter.every(
        (b) =>
          /^scaleY\([\d.]+\)$/.test(b.style.transform) &&
          b.style.opacity !== '' &&
          b.style.height === '',
      ),
    ).toBe(true);
    expect(barsAfter.every((b) => b.dataset.idle === 'true' || b.dataset.idle === 'false')).toBe(true);
  });

  it('renders live panel with committed and tentative text only in streaming state', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'streaming', origin: 'hotkey' });
    });

    // In streaming state, live panel is present
    expect(screen.getByTestId('overlay-live-panel')).toBeDefined();
    expect(screen.getAllByTestId('overlay-wave-bar')).toHaveLength(12);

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

    // Handy parity: the card widens while the transcript is open, which is what
    // gives the text room above the pill.
    const card = document.querySelector('.overlay-card');
    expect(card?.getAttribute('data-open')).toBe('true');
  });

  it('keeps the card collapsed until there is live text', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'streaming', origin: 'hotkey' });
    });

    // A streaming session with nothing heard yet must stay a compact pill; the
    // panel would otherwise open as an empty box over the desktop.
    const card = document.querySelector('.overlay-card');
    expect(card?.getAttribute('data-open')).toBe('false');
  });

  it('renders spinner and status text in transcribing state without live panel', async () => {
    render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'transcribing', origin: 'hotkey' });
    });

    expect(screen.queryByTestId('overlay-live-panel')).toBeNull();
    expect(screen.getByTestId('overlay-spinner')).toBeDefined();
    expect(screen.getByTestId('overlay-status-text').textContent).toBe('Распознаём…');
  });

  it('hides on stt://overlay-hide, dictation-stopped, cancelled, speech-error', async () => {
    const { container } = render(<RecordingOverlay />);

    // Test overlay-hide
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    await act(async () => {
      emitEvent('stt://overlay-hide');
    });
    expect(container.firstChild).toBeNull();

    // Test dictation-stopped
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    await act(async () => {
      emitEvent('stt://dictation-stopped');
    });
    expect(container.firstChild).toBeNull();

    // Test dictation-cancelled
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    await act(async () => {
      emitEvent('stt://dictation-cancelled');
    });
    expect(container.firstChild).toBeNull();

    // Test speech-error
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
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
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });

    const cancelBtn = screen.getByTestId('overlay-cancel-button');
    await act(async () => {
      fireEvent.click(cancelBtn);
    });

    expect(stt.cancelDictation).toHaveBeenCalled();
    expect(container.firstChild).toBeNull();
  });

  it('presents with the backend generation and never after hide', async () => {
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        x: 130,
        y: 124,
        width: 232,
        height: 40,
        top: 124,
        left: 130,
        right: 362,
        bottom: 164,
        toJSON: () => ({}),
      } as DOMRect);

    try {
      render(<RecordingOverlay />);

      await act(async () => {
        emitEvent('stt://overlay-show', { state: 'recording', generation: 5, origin: 'hotkey' });
      });
      await act(async () => {
        await Promise.resolve();
      });
      const presentCalls = () =>
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => cmd === 'stt_overlay_present');
      expect(presentCalls()).toContainEqual([
        'stt_overlay_present',
        { generation: 5, x: 130, y: 124, width: 232, height: 40 },
      ]);

      // After hide (generation bumped), no present may be signalled: a stale
      // present resurrecting the native window was the ghost-overlay bug.
      const before = presentCalls().length;
      await act(async () => {
        emitEvent('stt://overlay-hide', { generation: 6 });
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(presentCalls()).toHaveLength(before);
      expect(
        presentCalls().some(
          ([, arg]) =>
            typeof arg === 'object' &&
            arg !== null &&
            'generation' in arg &&
            arg.generation === 6,
        ),
      ).toBe(false);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('ignores stale show generations (older than current, and after hide)', async () => {
    const { container } = render(<RecordingOverlay />);

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', generation: 5, origin: 'hotkey' });
    });
    expect(screen.getByTestId('recording-overlay').getAttribute('data-state')).toBe(
      'recording',
    );

    // Older generation arriving late must not regress the live session.
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'transcribing', generation: 3, origin: 'hotkey' });
    });
    expect(screen.getByTestId('recording-overlay').getAttribute('data-state')).toBe(
      'recording',
    );

    await act(async () => {
      emitEvent('stt://overlay-hide', { generation: 6 });
    });
    expect(container.firstChild).toBeNull();

    // Replay of the pre-hide show must not resurrect the overlay.
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', generation: 5, origin: 'hotkey' });
    });
    expect(container.firstChild).toBeNull();

    // A genuinely newer generation still shows.
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', generation: 7, origin: 'hotkey' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
  });

  it('reports card bounds for the current generation, incl. top placement', async () => {
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({
        x: 130,
        y: 124,
        width: 232,
        height: 40,
        top: 124,
        left: 130,
        right: 362,
        bottom: 164,
        toJSON: () => ({}),
      } as DOMRect);

    try {
      render(<RecordingOverlay />);

      await act(async () => {
        emitEvent('stt://overlay-show', { state: 'recording', generation: 5, origin: 'hotkey' });
      });
      const boundsCalls = () =>
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => cmd === 'stt_overlay_present');
      expect(boundsCalls()).toContainEqual([
        'stt_overlay_present',
        { generation: 5, x: 130, y: 124, width: 232, height: 40 },
      ]);

      // Top placement: same card anchored to the top edge of the bounded
      // window; reported bounds must follow (backend re-clips there).
      rectSpy.mockReturnValue({
        x: 130,
        y: 12,
        width: 232,
        height: 40,
        top: 12,
        left: 130,
        right: 362,
        bottom: 52,
        toJSON: () => ({}),
      } as DOMRect);
      await act(async () => {
        emitEvent('stt://overlay-show', {
          origin: 'hotkey',
          state: 'recording',
          generation: 7,
          position: 'top',
        });
      });
      expect(boundsCalls()).toContainEqual([
        'stt_overlay_present',
        { generation: 7, x: 130, y: 12, width: 232, height: 40 },
      ]);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('applies mount catch-up only when no hide intervened', async () => {
    vi.mocked(invoke).mockImplementation(((cmd: string) =>
      cmd === 'stt_overlay_state'
        ? Promise.resolve({ state: 'recording', generation: 3, origin: 'hotkey' })
        : Promise.resolve(null)) as never);

    render(<RecordingOverlay />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
  });

  it('refuses shows without hotkey provenance and ignores stream events while hidden', async () => {
    // An earlier test installs a catch-up payload on the invoke mock; clear it.
    vi.mocked(invoke).mockImplementation((() => Promise.resolve(null)) as never);
    const { container } = render(<RecordingOverlay />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.firstChild).toBeNull();

    // A general/external transcription must never raise the floating window.
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'transcribing', origin: 'external' });
      emitEvent('stt://overlay-show', { state: 'transcribing' });
    });
    expect(container.firstChild).toBeNull();

    // Stream text/phase/level events arriving while hidden are dropped, not
    // queued for the next paint.
    await act(async () => {
      emitEvent('stt://stream-phase', { phase: 'finalizing', kind: 'transcribing' });
      emitEvent('stt://stream-text', { committed: 'модель говорит', tentative: '' });
      emitEvent('stt://dictation-level', { level: 0.9 });
    });
    expect(container.firstChild).toBeNull();

    // The user's own hotkey-origin show still works.
    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });
    expect(screen.getByTestId('recording-overlay')).toBeDefined();
    expect(screen.queryByText('модель говорит')).toBeNull();
  });

  it('drops stale catch-up that resolves after a hide (no resurrect)', async () => {
    const { promise: pending, resolve: resolveState } =
      Promise.withResolvers<{ state: string; generation: number; origin: string }>();
    vi.mocked(invoke).mockImplementation(((cmd: string) =>
      cmd === 'stt_overlay_state' ? pending : Promise.resolve(null)) as never);

    const { container } = render(<RecordingOverlay />);
    // Let listeners attach and the catch-up round-trip start.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // Hide/cancel lands while the catch-up is still in flight.
    await act(async () => {
      emitEvent('stt://overlay-hide', { generation: 2 });
    });
    await act(async () => {
      resolveState({ state: 'recording', generation: 1, origin: 'hotkey' });
    });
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
      hotkey: true,
      level: 0.5,
      since: Date.now() - 3000,
    });
  });

  it('keeps the pill visible while the backend overlay announces itself', async () => {
    // The regression this locks: the backend announced `overlay-show` before it
    // knew whether its separate window could render. On Windows that window is
    // created but its webview never loads, so the announcement hid the only
    // animation the user had and a hotkey produced no feedback at all.
    render(<DictationIndicator variant="pill" pollIntervalMs={50} />);

    await act(async () => {
      eventHandler?.({ type: 'dictation-started', mode: 'insert', hotkey: true });
    });
    expect(screen.getByTestId('dictation-indicator')).toBeDefined();

    await act(async () => {
      emitEvent('stt://overlay-show', { state: 'recording', origin: 'hotkey' });
    });
    expect(screen.getByTestId('dictation-indicator')).toBeDefined();
  });

  it('renders the recording wave and timer while recording', async () => {
    render(<DictationIndicator variant="pill" pollIntervalMs={50} />);

    await act(async () => {
      eventHandler?.({ type: 'dictation-started', mode: 'insert', hotkey: true });
    });

    expect(screen.getByTestId('dictation-wave')).toBeDefined();
    expect(screen.getAllByTestId('dictation-wave-bar').length).toBeGreaterThan(0);
    // A running timer, not an epoch-sized number.
    // Tenths, matching the reference pill ("00:03.4"); a whole-second counter
    // was indistinguishable from a frozen one.
    expect(screen.getByTestId('dictation-timer').textContent).toMatch(/^00:\d\d\.\d$/);
  });
});
