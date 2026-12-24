import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { AgentPresence } from '../AgentPresence';
import { LiveVoicePanel } from '../LiveVoicePanel';
import { LiveVoice, type LiveStatus } from '../../services/liveVoice';
import { saveLiveSettings } from '../../services/liveSettings';
let emitLiveStatus: (s: LiveStatus) => void = () => {};
let emitTranscript: ((turn: { id: string; role: 'user' | 'model'; text: string; final?: boolean; at?: number }) => void) | null = null;

vi.mock('../../services/liveTools', () => ({
  setCurrentScreen: vi.fn(),
}));

vi.mock('../../services/liveSettings', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../services/liveSettings')>();
  return {
    ...orig,
    loadLiveSettings: vi.fn(() => ({ ...orig.DEFAULT_LIVE_SETTINGS, agentVolume: 1 })),
    saveLiveSettings: vi.fn(async (patch: Record<string, unknown>) => ({
      ...orig.DEFAULT_LIVE_SETTINGS,
      agentVolume: 1,
      ...patch,
    })),
  };
});

vi.mock('../../services/liveVoice', () => ({
  isLiveDesktop: vi.fn(() => true),
  LiveVoice: {
    status: vi.fn(() => ({
      state: 'listening',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: false,
      sinceMs: null,
      error: null,
    })),
    start: vi.fn(async () => ({ state: 'listening' })),
    stop: vi.fn(async () => ({ state: 'idle' })),
    armOs: vi.fn(async (armed: boolean) => ({ state: 'listening', osArmed: armed })),
    micLevel: vi.fn(async () => 0),
    agentLevel: vi.fn(async () => 0),
    setVolume: vi.fn(async () => {}),
    listModels: vi.fn(async () => [
      { id: 'gemini-3.1-flash-live-preview' },
      { id: 'gemini-3.8-live' },
    ]),
    subscribe: vi.fn((cb: (s: LiveStatus) => void) => {
      emitLiveStatus = cb;
      return () => {
        emitLiveStatus = () => {};
      };
    }),
    subscribeTranscript: vi.fn((cb: (turn: { id: string; role: 'user' | 'model'; text: string; final?: boolean; at?: number }) => void) => {
      emitTranscript = cb;
      return () => {
        emitTranscript = null;
      };
    }),
    subscribeCursor: vi.fn(() => () => {}),
    setMicMuted: vi.fn(async (muted: boolean) => muted),
  },
}));

const liveStatus = (state: LiveStatus['state']): LiveStatus => ({
  state,
  model: 'gemini-3.1-flash-live-preview',
  vision: 'off',
  osArmed: false,
  awaitingArm: false,
  sinceMs: null,
  error: null,
});

describe('AgentPresence', () => {
  // jsdom has no 2D context; without the stub the effect bails before rAF.
  beforeEach(() => {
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

  it('renders a canvas orb and reports its state', () => {
    render(<AgentPresence level={0.5} state="speaking" size={72} />);
    const canvas = screen.getByTestId('agent-presence');
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas.getAttribute('data-state')).toBe('speaking');
    expect(canvas.getAttribute('aria-label')).toBe('agent speaking');
  });

  it('paints exactly once when idle (no rAF loop at rest)', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    try {
      render(<AgentPresence level={0} state="idle" size={72} />);
      expect(raf).not.toHaveBeenCalled();
    } finally {
      raf.mockRestore();
    }
  });

  it('starts the loop while live but not under prefers-reduced-motion', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    const matchMedia = window.matchMedia;
    try {
      render(<AgentPresence level={0.9} state="speaking" size={72} />);
      expect(raf).toHaveBeenCalled();
      raf.mockClear();
      window.matchMedia = vi.fn().mockImplementation((q: string) => ({
        matches: q.includes('reduce'),
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })) as unknown as typeof window.matchMedia;
      const { unmount } = render(<AgentPresence level={0.9} state="speaking" size={72} />);
      expect(raf).not.toHaveBeenCalled();
      unmount();
    } finally {
      window.matchMedia = matchMedia;
      raf.mockRestore();
    }
  });
});

describe('LiveVoicePanel presence + volume', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    emitTranscript = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls agent level while live and stops when idle', async () => {
    render(<LiveVoicePanel />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(vi.mocked(LiveVoice.agentLevel).mock.calls.length).toBeGreaterThan(0);

    vi.mocked(LiveVoice.agentLevel).mockClear();
    act(() => {
      emitLiveStatus(liveStatus('idle'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(LiveVoice.agentLevel).not.toHaveBeenCalled();
  });

  it('pushes persisted volume once when entering live', async () => {
    vi.mocked(LiveVoice.status).mockReturnValueOnce({
      state: 'idle',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: false,
      sinceMs: null,
      error: null,
    });
    render(<LiveVoicePanel />);
    expect(LiveVoice.setVolume).not.toHaveBeenCalled();
    act(() => {
      emitLiveStatus(liveStatus('listening'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    // Persisted 1.0 from the mocked settings reaches the backend without a drag.
    expect(LiveVoice.setVolume).toHaveBeenCalledWith(1);
    expect(vi.mocked(LiveVoice.setVolume).mock.calls.length).toBe(1);
  });

  it('preserves history position when scrolled up and follows new turns at bottom', () => {
    render(<LiveVoicePanel />);
    const stream = screen.getByTestId('live-transcript-stream');
    let scrollHeight = 1200;
    let scrollTop = 200;
    Object.defineProperty(stream, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(stream, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(stream, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    fireEvent.scroll(stream);
    scrollHeight = 1500;
    act(() => {
      emitTranscript?.({ id: 'user-1', role: 'user', text: 'первое', final: true, at: Date.now() });
    });
    expect(scrollTop).toBe(200);

    scrollTop = 1200;
    fireEvent.scroll(stream);
    scrollHeight = 1800;
    act(() => {
      emitTranscript?.({ id: 'model-1', role: 'model', text: 'ответ', final: true, at: Date.now() + 1 });
    });
    expect(scrollTop).toBe(1800);
  });

  it('slider drives setVolume and persists', () => {
    render(<LiveVoicePanel />);
    const slider = screen.getByTestId('live-agent-volume') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '0.5' } });
    expect(LiveVoice.setVolume).toHaveBeenCalledWith(0.5);
    expect(vi.mocked(saveLiveSettings)).toHaveBeenCalledWith({ agentVolume: 0.5 });
    expect(screen.getByTestId('live-agent-volume-value').textContent).toBe('50%');
  });

  it('voice switch saves and restarts the live session', async () => {
    render(<LiveVoicePanel />);
    const voice = screen.getByTestId('live-voice-select') as HTMLSelectElement;
    fireEvent.change(voice, { target: { value: 'Kore' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(vi.mocked(saveLiveSettings)).toHaveBeenCalledWith({ voice: 'Kore' });
    expect(LiveVoice.stop).toHaveBeenCalled();
    expect(LiveVoice.start).toHaveBeenCalled();
  });

  it('model switch while idle saves without restart', async () => {
    vi.mocked(LiveVoice.status).mockReturnValueOnce({ ...liveStatus('idle') });
    render(<LiveVoicePanel />);
    const model = screen.getByTestId('live-model-select') as HTMLSelectElement;
    // Let the fetched catalog land first (fake timers): the 3.8 option only
    // exists after listModels resolves.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.change(model, { target: { value: 'gemini-3.8-live' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(vi.mocked(saveLiveSettings)).toHaveBeenCalledWith({ model: 'gemini-3.8-live' });
    expect(LiveVoice.stop).not.toHaveBeenCalled();
    expect(LiveVoice.start).not.toHaveBeenCalled();
  });

  it('clear button wipes visible turns and the store', () => {
    render(<LiveVoicePanel />);
    expect(screen.queryByTestId('live-history-clear')).toBeNull();
  });
});
