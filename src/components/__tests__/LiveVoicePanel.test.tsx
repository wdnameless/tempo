import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LiveVoicePanel } from '../LiveVoicePanel';
import { LiveVoice, type LiveStatus, type LiveTurn } from '../../services/liveVoice';
import { resetSettingsCacheForTesting } from '../../services/settings';
import * as liveTools from '../../services/liveTools';

let emitLiveStatus: (s: LiveStatus) => void = () => {};
let emitLiveTranscript: (t: LiveTurn) => void = () => {};
let emitLiveCursor: (c: { x: number; y: number; action: string }) => void = () => {};
vi.mock('../../services/liveTools', () => ({
  setCurrentScreen: vi.fn(),
}));

vi.mock('../../services/liveVoice', () => ({
  LiveVoice: {
    status: vi.fn(() => ({
      state: 'idle',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: false,
      sinceMs: null,
      error: null,
    })),
    start: vi.fn(async () => ({ state: 'listening' })),
    stop: vi.fn(async () => ({ state: 'idle' })),
    setVision: vi.fn(async () => ({ state: 'listening' })),
    armOs: vi.fn(async (armed: boolean) => ({ state: 'listening', osArmed: armed })),
    setVolume: vi.fn(async () => {}),
    setMicMuted: vi.fn(async (muted: boolean) => muted),
    subscribe: vi.fn((cb: (s: LiveStatus) => void) => {
      emitLiveStatus = cb;
      return () => {
        emitLiveStatus = () => {};
      };
    }),
    subscribeTranscript: vi.fn((cb: (t: LiveTurn) => void) => {
      emitLiveTranscript = cb;
      return () => {
        emitLiveTranscript = () => {};
      };
    }),
    subscribeCursor: vi.fn((cb: (c: { x: number; y: number; action: string }) => void) => {
      emitLiveCursor = cb;
      return () => {
        emitLiveCursor = () => {};
      };
    }),
  },
}));

describe('LiveVoicePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSettingsCacheForTesting();
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      scale: vi.fn(),
      clearRect: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      set fillStyle(_v: string) {},
      set strokeStyle(_v: string) {},
      set lineWidth(_v: number) {},
      set lineCap(_v: string) {},
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  it('no_key / auth / busy render three different error messages', () => {
    const errorCodes = ['no_key', 'auth', 'busy'] as const;
    const renderedMessages: string[] = [];

    for (const code of errorCodes) {
      vi.mocked(LiveVoice.status).mockReturnValueOnce({
        state: 'error',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: null,
        error: { code, message: 'Google error' },
      });

      const { unmount } = render(<LiveVoicePanel />);
      const errorEl = screen.getByTestId('live-error-message');
      expect(errorEl).toBeTruthy();
      const text = errorEl.textContent?.trim() || '';
      expect(text.length).toBeGreaterThan(0);
      renderedMessages.push(text);
      unmount();
    }

    // Verify all 3 messages are mutually distinct
    const unique = new Set(renderedMessages);
    expect(unique.size).toBe(3);
    expect(renderedMessages[0]).not.toBe(renderedMessages[1]);
    expect(renderedMessages[1]).not.toBe(renderedMessages[2]);
    expect(renderedMessages[0]).not.toBe(renderedMessages[2]);
  });

  it('offers settings shortcut when error is no_key', () => {
    vi.mocked(LiveVoice.status).mockReturnValueOnce({
      state: 'error',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: false,
      sinceMs: null,
      error: { code: 'no_key', message: 'No key' },
    });

    const onOpenSettings = vi.fn();
    render(<LiveVoicePanel onOpenSettings={onOpenSettings} />);

    const settingsBtn = screen.getByTestId('live-settings-shortcut-btn');
    expect(settingsBtn).toBeTruthy();
    fireEvent.click(settingsBtn);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('awaitingArm shows the arm button and hides it after arming', async () => {
    vi.mocked(LiveVoice.status).mockReturnValueOnce({
      state: 'listening',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: true,
      sinceMs: 100,
      error: null,
    });

    render(<LiveVoicePanel />);

    // Prompt and button should be visible
    const armBtn = screen.getByTestId('live-arm-btn');
    expect(armBtn).toBeTruthy();
    expect(screen.getByTestId('live-awaiting-arm-prompt')).toBeTruthy();

    // Click arm
    fireEvent.click(armBtn);
    expect(LiveVoice.armOs).toHaveBeenCalledWith(true);

    // Backend emits armed status -> button must disappear
    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: true,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });

    expect(screen.queryByTestId('live-arm-btn')).toBeNull();
    expect(screen.queryByTestId('live-awaiting-arm-prompt')).toBeNull();
  });

  it('interim transcript is replaced and not duplicated by final transcript', () => {
    render(<LiveVoicePanel />);

    // 1. Emit interim transcript
    act(() => {
      emitLiveTranscript({
        id: 'turn-1',
        role: 'user',
        text: 'Поставь',
        final: false,
        at: 100,
      });
    });

    const turnsBefore = screen.getAllByTestId('live-turn-text');
    expect(turnsBefore).toHaveLength(1);
    expect(turnsBefore[0].textContent).toBe('Поставь');

    // 2. Emit final transcript with the same ID
    act(() => {
      emitLiveTranscript({
        id: 'turn-1',
        role: 'user',
        text: 'Поставь будильник на 7',
        final: true,
        at: 105,
      });
    });

    const turnsAfter = screen.getAllByTestId('live-turn-text');
    // Must NOT append duplicate: still exactly 1 turn
    expect(turnsAfter).toHaveLength(1);
    expect(turnsAfter[0].textContent).toBe('Поставь будильник на 7');
  });

  it('model interim chunks with turn prefix update one row, new turn appends', () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveTranscript({ id: 'aaa:0', role: 'model', text: 'При', final: false, at: 100 });
    });
    act(() => {
      emitLiveTranscript({ id: 'aaa:1', role: 'model', text: 'Привет', final: false, at: 101 });
    });
    let turns = screen.getAllByTestId('live-turn-text');
    expect(turns).toHaveLength(1);
    expect(turns[0].textContent).toBe('Привет');
    act(() => {
      emitLiveTranscript({ id: 'aaa:final', role: 'model', text: 'Привет!', final: true, at: 102 });
    });
    act(() => {
      emitLiveTranscript({ id: 'bbb:0', role: 'model', text: 'Чем', final: false, at: 103 });
    });
    turns = screen.getAllByTestId('live-turn-text');
    expect(turns).toHaveLength(2);
    expect(turns[1].textContent).toBe('Чем');
  });
  it('renders single config line in header with model and voice', () => {
    render(<LiveVoicePanel />);
    const configLine = screen.getByTestId('live-config-line');
    expect(configLine).toBeTruthy();
    expect(configLine.textContent).toBe('gemini-3.1-flash-live-preview · Puck');
    expect(screen.getByTestId('live-model-label').textContent).toBe('gemini-3.1-flash-live-preview');
    expect(screen.getByTestId('live-voice-label').textContent).toBe('Puck');
  });

  it('orb block absorbs state label into hearing row with visualizer', () => {
    render(<LiveVoicePanel />);
    const orbBlock = screen.getByTestId('live-orb-block');
    expect(orbBlock).toBeTruthy();
    const hearingRow = screen.getByTestId('live-hearing-row');
    expect(hearingRow).toBeTruthy();
    expect(orbBlock.contains(hearingRow)).toBe(true);

    const stateLabel = screen.getByTestId('live-state-label');
    expect(hearingRow.contains(stateLabel)).toBe(true);
    expect(stateLabel.textContent?.trim().length).toBeGreaterThan(0);
  });

  it('manages activeScreen and clean unmount', () => {
    const { unmount } = render(<LiveVoicePanel activeScreen="alarms" />);
    expect(liveTools.setCurrentScreen).toHaveBeenCalledWith('alarms');

    unmount();
    expect(liveTools.setCurrentScreen).toHaveBeenCalledWith(null);
  });

  it('renders without throw when status.model is undefined in partial reconnecting payload', () => {
    vi.mocked(LiveVoice.status).mockReturnValueOnce({
      state: 'reconnecting',
      model: undefined as unknown as string,
      vision: 'off',
      osArmed: false,
      awaitingArm: false,
      sinceMs: null,
      error: null,
    });

    render(<LiveVoicePanel />);
    const modelLabel = screen.getByTestId('live-model-label');
    expect(modelLabel.textContent).toBe('');

    act(() => {
      emitLiveStatus({
        state: 'reconnecting',
      } as unknown as LiveStatus);
    });
    expect(modelLabel.textContent).toBe('');
  });

  it('second cursor event resets the flash timer instead of early clear', () => {
    vi.useFakeTimers();
    try {
      render(<LiveVoicePanel />);
      act(() => {
        emitLiveCursor({ x: 100, y: 100, action: 'move' });
      });
      expect(screen.getByTestId('live-cursor-flash')).toBeDefined();
      // 1 s later a fresh event arrives: the old 1.5 s timer must be
      // cancelled, otherwise it clears the NEW flash at t=1.5 s.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      act(() => {
        emitLiveCursor({ x: 500, y: 250, action: 'click' });
      });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      // t=2 s: first timer would have fired at 1.5 s — flash must survive
      // until 1.5 s after the SECOND event.
      expect(screen.getByTestId('live-cursor-flash')).toBeDefined();
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(screen.queryByTestId('live-cursor-flash')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
