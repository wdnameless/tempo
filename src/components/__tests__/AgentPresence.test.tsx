import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { AgentPresence } from '../AgentPresence';
import { LiveVoicePanel } from '../LiveVoicePanel';
import { LiveVoice, type LiveStatus } from '../../services/liveVoice';
import { saveLiveSettings } from '../../services/liveSettings';
let emitLiveStatus: (s: LiveStatus) => void = () => {};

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
    stop: vi.fn(async () => ({ state: 'idle' })),
    setVision: vi.fn(async () => ({ state: 'listening' })),
    armOs: vi.fn(async (armed: boolean) => ({ state: 'listening', osArmed: armed })),
    micLevel: vi.fn(async () => 0),
    agentLevel: vi.fn(async () => 0),
    setVolume: vi.fn(async () => {}),
    subscribe: vi.fn((cb: (s: LiveStatus) => void) => {
      emitLiveStatus = cb;
      return () => {
        emitLiveStatus = () => {};
      };
    }),
    subscribeTranscript: vi.fn(() => () => {}),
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
  it('renders core + 3 rings and reports its state', () => {
    render(<AgentPresence level={0.5} state="speaking" size={72} />);
    const svg = screen.getByTestId('agent-presence');
    expect(svg.getAttribute('data-state')).toBe('speaking');
    expect(svg.querySelectorAll('circle').length).toBe(4);
  });

  it('freezes rings under prefers-reduced-motion', () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((q: string) => ({
      matches: q.includes('reduce'),
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      const { container } = render(<AgentPresence level={0.9} state="speaking" size={72} />);
      const circles = container.querySelectorAll('circle');
      // Core stays at rest radius; rings stay at rest geometry.
      expect(circles[3].getAttribute('r')).toBe(String(72 * 0.09));
    } finally {
      window.matchMedia = matchMedia;
    }
  });
});

describe('LiveVoicePanel presence + volume', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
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

  it('slider drives setVolume and persists', () => {
    render(<LiveVoicePanel />);
    const slider = screen.getByTestId('live-agent-volume') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '0.5' } });
    expect(LiveVoice.setVolume).toHaveBeenCalledWith(0.5);
    expect(vi.mocked(saveLiveSettings)).toHaveBeenCalledWith({ agentVolume: 0.5 });
    expect(screen.getByTestId('live-agent-volume-value').textContent).toBe('50%');
  });
});
