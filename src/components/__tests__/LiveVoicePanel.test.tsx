import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { LiveVoicePanel } from '../LiveVoicePanel';
import {
  LiveVoice,
  type LiveStatus,
  type LiveTurn,
  type LiveJob,
  type LiveToolCall,
  type LiveToolDoneEvent,
  type LiveActionLogEvent,
} from '../../services/liveVoice';
import { I18nService } from '../../services/i18n';
import { resetSettingsCacheForTesting } from '../../services/settings';
import { clearAllLiveSessions } from '../../services/liveSessions';
import * as liveTools from '../../services/liveTools';

let emitLiveStatus: (s: LiveStatus) => void = () => {};
let emitLiveTranscript: (t: LiveTurn) => void = () => {};
let emitLiveCursor: (c: { x: number; y: number; action: string }) => void = () => {};
let emitLiveJob: (j: LiveJob) => void = () => {};
let emitLiveToolCall: (c: LiveToolCall) => void = () => {};
let emitLiveToolDone: (e: LiveToolDoneEvent) => void = () => {};
let emitLiveActionLog: (e: LiveActionLogEvent) => void = () => {};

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

vi.mock('../../services/liveTools', () => ({
  setCurrentScreen: vi.fn(),
}));

const liveTasksMock = vi.hoisted(() => ({
  state: { tasks: [] as unknown[], mirror: false, error: null as string | null, hasLedger: false },
  setMirror: vi.fn(),
  approveLiveTask: vi.fn(async () => {}),
  cancelLiveTask: vi.fn(async () => {}),
  rollbackLiveTask: vi.fn(async () => {}),
  clearFinishedLiveTasks: vi.fn(async () => {}),
}));

vi.mock('../../services/liveTasks', () => ({
  useLiveTasks: () => ({
    tasks: liveTasksMock.state.tasks,
    mirror: liveTasksMock.state.mirror,
    error: liveTasksMock.state.error,
    hasLedger: liveTasksMock.state.hasLedger,
    setMirror: liveTasksMock.setMirror,
  }),
  approveLiveTask: liveTasksMock.approveLiveTask,
  cancelLiveTask: liveTasksMock.cancelLiveTask,
  rollbackLiveTask: liveTasksMock.rollbackLiveTask,
  clearFinishedLiveTasks: liveTasksMock.clearFinishedLiveTasks,
}));


vi.mock('../../services/liveVoice', () => ({
  isLiveDesktop: vi.fn(() => true),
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
    pause: vi.fn(async () => ({ state: 'paused' })),
    resume: vi.fn(async () => ({ state: 'listening' })),
    setVision: vi.fn(async () => ({ state: 'listening' })),
    armOs: vi.fn(async (armed: boolean) => ({ state: 'listening', osArmed: armed })),
    setVolume: vi.fn(async () => {}),
    switchVoice: vi.fn(async () => {}),
    getInvokeHotkey: vi.fn(async () => 'Alt+Space'),
    setInvokeHotkey: vi.fn(async (hk: string) => hk),
    listModels: vi.fn(async () => [
      { id: 'gemini-3.1-flash-live-preview', displayName: 'Gemini 3.1 Flash Live' },
      { id: 'gemini-3.8-live', displayName: 'gemini-3.8-live' },
    ]),
    listMonitors: vi.fn(async () => [
      { id: 1, name: 'DISPLAY1', width: 1920, height: 1080, x: 0, y: 0, isPrimary: true },
      { id: 2, name: 'DISPLAY2', width: 2560, height: 1440, x: 1920, y: 0, isPrimary: false },
    ]),
    setVisionTarget: vi.fn(async () => {}),
    setMicMuted: vi.fn(async (muted: boolean) => muted),
    micLevel: vi.fn(async () => 0),
    agentLevel: vi.fn(async () => 0),
    sendText: vi.fn(async () => {}),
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
    subscribeJobs: vi.fn((cb: (j: LiveJob) => void) => {
      emitLiveJob = cb;
      return () => {
        emitLiveJob = () => {};
      };
    }),
    subscribeTools: vi.fn((cb: (c: LiveToolCall) => void) => {
      emitLiveToolCall = cb;
      return () => {
        emitLiveToolCall = () => {};
      };
    }),
    subscribeToolDone: vi.fn((cb: (e: LiveToolDoneEvent) => void) => {
      emitLiveToolDone = cb;
      return () => {
        emitLiveToolDone = () => {};
      };
    }),
    subscribeActionLog: vi.fn((cb: (e: LiveActionLogEvent) => void) => {
      emitLiveActionLog = cb;
      return () => {
        emitLiveActionLog = () => {};
      };
    }),
    cancelJob: vi.fn(async () => {}),
  },
}));

describe('LiveVoicePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    liveTasksMock.state.tasks = [];
    liveTasksMock.state.mirror = false;
    liveTasksMock.state.error = null;
    liveTasksMock.state.hasLedger = false;
    liveModesMock.setReplyMode.mockReset();
    liveModesMock.setReplyMode.mockResolvedValue(undefined);
    liveModesMock.setInputMode.mockReset();
    liveModesMock.setInputMode.mockResolvedValue(undefined);
    liveModesMock.state.replyMode = 'voice';
    liveModesMock.state.inputMode = 'micAndText';
    liveModesMock.state.busy = false;
    liveModesMock.state.error = null;

    resetSettingsCacheForTesting();
    clearAllLiveSessions();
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

  it('points to the sole PC control while awaiting permission and dismisses the prompt after arming', () => {
    vi.mocked(LiveVoice.status).mockReturnValueOnce({
      state: 'listening',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: true,
      sinceMs: 100,
      error: null,
    });

    const toggle = vi.fn();
    render(<LiveVoicePanel onTogglePcControl={toggle} />);
    expect(screen.getByTestId('live-awaiting-arm-prompt')).toBeTruthy();
    expect(screen.queryByTestId('live-arm-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('live-hub-pc-control-btn'));
    expect(toggle).toHaveBeenCalledOnce();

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

  it('Esc closes an open menu first, then stops the active session', () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    fireEvent.click(screen.getByTestId('live-controls-menu-btn'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(vi.mocked(LiveVoice.stop)).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-controls-popover').getAttribute('aria-hidden')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(vi.mocked(LiveVoice.stop)).toHaveBeenCalledTimes(1);
  });

  it('Esc with idle session does nothing', () => {
    render(<LiveVoicePanel />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(vi.mocked(LiveVoice.stop)).not.toHaveBeenCalled();
  });

  it('pause button freezes the session and resumes from paused state', () => {
    render(<LiveVoicePanel />);
    expect(screen.queryByTestId('live-pause-btn')).toBeNull();
    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    fireEvent.click(screen.getByTestId('live-pause-btn'));
    expect(vi.mocked(LiveVoice.pause)).toHaveBeenCalledTimes(1);
    act(() => {
      emitLiveStatus({
        state: 'paused',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    fireEvent.click(screen.getByTestId('live-pause-btn'));
    expect(vi.mocked(LiveVoice.resume)).toHaveBeenCalledTimes(1);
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
  it('has no duplicated model/voice readout; the switcher shows both', async () => {
    render(<LiveVoicePanel />);
    expect(screen.queryByTestId('live-config-line')).toBeNull();
    expect(screen.queryByTestId('live-model-label')).toBeNull();
    expect(screen.queryByTestId('live-voice-label')).toBeNull();
    const modelSelect = await screen.findByTestId('live-model-select') as HTMLSelectElement;
    expect(modelSelect.value).toBe('gemini-3.1-flash-live-preview');
    expect((screen.getByTestId('live-voice-select') as HTMLSelectElement).value).toBe('Puck');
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
    // No header readout reads status.model anymore; picker keeps saved value.
    expect((screen.getByTestId('live-model-select') as HTMLSelectElement).value).toBe(
      'gemini-3.1-flash-live-preview',
    );

    act(() => {
      emitLiveStatus({
        state: 'reconnecting',
      } as unknown as LiveStatus);
    });
    expect(screen.getByTestId('live-model-select')).toBeTruthy();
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

  it('toolbar wraps so the stop button remains reachable at drawer width', () => {
    render(<LiveVoicePanel />);
    const toolbar = screen.getByTestId('live-toolbar');
    expect(toolbar.className).toContain('flex-wrap');
    expect(toolbar.className).toContain('max-w-full');
    const stop = screen.getByTestId('live-stop-btn');
    expect(toolbar.contains(stop)).toBe(true);
  });

  it('indicates screen permission mode, updating with status', () => {
    render(<LiveVoicePanel />);
    const screenEl = screen.getByTestId('live-permission-screen');
    expect(screenEl.textContent).toContain('Выключено');

    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'continuous',
        osArmed: true,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screenEl.textContent).toContain('Непрерывно');
  });

  it('keeps only continuous screen sharing and one PC control outside the settings menu', () => {
    render(<LiveVoicePanel onTogglePcControl={vi.fn()} />);
    expect(screen.queryByTestId('live-vision-once-btn')).toBeNull();
    expect(screen.queryByTestId('live-arm-toggle-btn')).toBeNull();
    expect(screen.getAllByTestId('live-hub-pc-control-btn')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('live-vision-continuous-btn'));
    expect(LiveVoice.setVision).toHaveBeenCalledWith('continuous');

    // While continuous is reported active, the same control turns it off.
    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'continuous',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    fireEvent.click(screen.getByTestId('live-vision-continuous-btn'));
    expect(LiveVoice.setVision).toHaveBeenCalledWith('off');
  });

  it('shows running jobs, cancels them, and reflects the cancelled status', async () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({ id: 'j1', kind: 'hermes', label: 'Поиск в заметках', status: 'running' });
    });
    const row = screen.getByTestId('live-job-j1');
    expect(row.getAttribute('data-status')).toBe('running');
    expect(row.textContent).toContain('Поиск в заметках');

    fireEvent.click(screen.getByTestId('live-job-cancel-j1'));
    expect(LiveVoice.cancelJob).toHaveBeenCalledWith('j1');

    act(() => {
      emitLiveJob({ id: 'j1', kind: 'hermes', label: 'Поиск в заметках', status: 'cancelled' });
    });
    expect(screen.getByTestId('live-job-j1').getAttribute('data-status')).toBe('cancelled');
    expect(screen.queryByTestId('live-job-cancel-j1')).toBeNull();
  });

  it('shows OMP / Paseo badge for paseo job and cancels it', async () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({ id: 'p1', kind: 'paseo', label: 'OMP dev task', status: 'running' });
    });
    const row = screen.getByTestId('live-job-p1');
    expect(row.textContent).toContain('OMP / Paseo');
    expect(row.textContent).toContain('OMP dev task');
    fireEvent.click(screen.getByTestId('live-job-cancel-p1'));
    expect(LiveVoice.cancelJob).toHaveBeenCalledWith('p1');
  });

  it('shows failed job messages and visible cancel errors', async () => {
    vi.mocked(LiveVoice.cancelJob).mockRejectedValueOnce(new Error('unknown_job'));
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({ id: 'j2', kind: 'mcp', label: 'fs', status: 'failed', message: 'spawn failed' });
    });
    expect(screen.getByTestId('live-job-message-j2').textContent).toContain('spawn failed');

    act(() => {
      emitLiveJob({ id: 'j3', kind: 'mcp', label: 'gh', status: 'running' });
    });
    fireEvent.click(screen.getByTestId('live-job-cancel-j3'));
    // Cancel rejection is rendered, not swallowed.
    expect(await screen.findByTestId('live-job-error')).toBeTruthy();
    expect(screen.getByTestId('live-job-error').textContent).toContain('unknown_job');
  });

  it('shows a bounded completed Hermes job message (not completed MCP)', () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({
        id: 'h1',
        kind: 'hermes',
        label: 'Hermes',
        status: 'completed',
        message: 'x'.repeat(500),
      });
      emitLiveJob({ id: 'm1', kind: 'mcp', label: 'mcp', status: 'completed', message: 'mcp result' });
    });
    const msg = screen.getByTestId('live-job-message-h1');
    expect(msg.textContent).toContain('Hermes:');
    expect(msg.textContent).toContain('…');
    expect((msg.textContent ?? '').length).toBeLessThanOrEqual(300);
    expect(screen.queryByTestId('live-job-message-m1')).toBeNull();
  });

  it('clears jobs when the session ends', () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({ id: 'j9', kind: 'hermes', label: 'work', status: 'running' });
    });
    expect(screen.getByTestId('live-job-j9')).toBeTruthy();
    act(() => {
      emitLiveStatus({
        state: 'idle',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: null,
        error: null,
      });
    });
    expect(screen.queryByTestId('live-jobs')).toBeNull();
  });

  it('renders the drawer start failure with a retry button', () => {
    const onRetryStart = vi.fn();
    render(<LiveVoicePanel startError="no_key" onRetryStart={onRetryStart} />);
    expect(screen.getByTestId('live-start-error').textContent).toContain('no_key');
    fireEvent.click(screen.getByTestId('live-start-retry-btn'));
    expect(onRetryStart).toHaveBeenCalledTimes(1);
  });

  it('surfaces vision action failures instead of swallowing them', async () => {
    vi.mocked(LiveVoice.setVision).mockRejectedValueOnce(new Error('session_not_active'));
    render(<LiveVoicePanel />);
    fireEvent.click(screen.getByTestId('live-vision-continuous-btn'));
    expect(await screen.findByTestId('live-action-error')).toBeTruthy();
    expect(screen.getByTestId('live-action-error').textContent).toContain('session_not_active');
  });

  it('lists monitors and switches vision target when a display is picked', async () => {
    render(<LiveVoicePanel />);
    const select = (await screen.findByTestId('live-monitor-select')) as HTMLSelectElement;
    expect(select.options.length).toBe(3); // auto + 2 monitors
    fireEvent.change(select, { target: { value: '2' } });
    expect(LiveVoice.setVisionTarget).toHaveBeenCalledWith(2);
    fireEvent.change(select, { target: { value: 'auto' } });
    expect(LiveVoice.setVisionTarget).toHaveBeenCalledWith(null);
  });

  it('sends a text message via the chat composer and appends user turn', async () => {
    const onEnsureLiveStarted = vi.fn(async () => true);
    render(<LiveVoicePanel onEnsureLiveStarted={onEnsureLiveStarted} />);
    const input = screen.getByTestId('live-chat-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Проверь git статус' } });
    fireEvent.click(screen.getByTestId('live-chat-send-btn'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(onEnsureLiveStarted).toHaveBeenCalledTimes(1);
    expect(LiveVoice.sendText).toHaveBeenCalledWith('Проверь git статус');
    const turns = screen.getAllByTestId('live-turn-text');
    expect(turns.some((el) => el.textContent === 'Проверь git статус')).toBe(true);
  });

  it('hides secondary controls behind the context popover until opened and closes on Escape', () => {
    render(<LiveVoicePanel />);
    const popover = screen.getByTestId('live-controls-popover');
    const trigger = screen.getByTestId('live-controls-menu-btn');

    expect(popover.getAttribute('aria-hidden')).toBe('true');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    expect(popover.getAttribute('aria-hidden')).toBe('false');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(popover.getAttribute('aria-hidden')).toBe('true');
  });

  it('provides reasoning model picker and inline User Rules panel in bottom controls', () => {
    render(<LiveVoicePanel />);
    const reasoningSelect = screen.getByTestId('live-reasoning-model-select') as HTMLSelectElement;
    expect(reasoningSelect).toBeDefined();
    fireEvent.change(reasoningSelect, { target: { value: 'claude-3.7-sonnet' } });
    expect(reasoningSelect.value).toBe('claude-3.7-sonnet');

    expect(screen.queryByTestId('user-rules-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('live-rules-btn'));
    expect(screen.getByTestId('user-rules-panel')).toBeDefined();
  });

  it('shows the tasks drawer instead of the job list when agent tasks exist', async () => {
    liveTasksMock.state.tasks = [
      {
        id: 't1',
        dependsOn: [],
        kind: 'shell',
        title: 'Сборка проекта',
        status: 'running',
        requiresApproval: false,
        rollbackAvailable: false,
        cancellable: true,
        createdAtMs: 1,
        updatedAtMs: 2,
        logs: [],
      },
    ];
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({ id: 'j1', kind: 'mcp', label: 'legacy job', status: 'running' });
    });
    const list = screen.getByTestId('live-tasks-drawer');
    expect(screen.getByTestId('live-transcript-stream').compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.compareDocumentPosition(screen.getByTestId('live-chat-input')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('live-task-t1')).toBeTruthy();
    expect(screen.queryByTestId('live-jobs')).toBeNull();
  });

  it('keeps the legacy job list when there are no agent tasks', async () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({ id: 'j9', kind: 'hermes', label: 'Поиск в заметках', status: 'running' });
    });
    expect(screen.getByTestId('live-jobs')).toBeTruthy();
    expect(screen.queryByTestId('live-tasks-drawer')).toBeNull();
  });

  it('removes the redundant Turbo toggle while keeping the single PC control button', () => {
    const toggle = vi.fn();
    render(<LiveVoicePanel onTogglePcControl={toggle} />);
    expect(screen.queryByTestId('live-turbo-toggle')).toBeNull();
    expect(screen.queryByText('Турбо')).toBeNull();
    const pcBtn = screen.getByTestId('live-hub-pc-control-btn');
    expect(pcBtn).toBeTruthy();
    fireEvent.click(pcBtn);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('shows shell job progress in the inline chat history even when the task ledger exists', () => {
    liveTasksMock.state.hasLedger = true;
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({
        id: 'sh-1',
        kind: 'shell' as unknown as LiveJob['kind'],
        label: 'os_shell',
        status: 'running',
        message: 'строка вывода',
      });
    });
    expect(screen.queryByTestId('live-jobs')).toBeNull();
    const stream = screen.getByTestId('live-transcript-stream');
    const card = within(stream).getByTestId('live-inline-tool');
    expect(card.getAttribute('data-tool-status')).toBe('running');
    expect(card.getAttribute('data-tool-source')).toBe('SHELL');
    expect(card.textContent).toContain('os_shell');
    expect(card.textContent).toContain('строка вывода');
  });

  it('toggles reply output while idle and mid-session without touching mic mute', async () => {
    render(<LiveVoicePanel />);
    const replyBtn = screen.getByTestId('live-reply-mode-btn');
    expect(replyBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(replyBtn);
    expect(liveModesMock.setReplyMode).toHaveBeenCalledWith('captions');
    expect(vi.mocked(LiveVoice.setMicMuted)).not.toHaveBeenCalled();

    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screen.getByTestId('live-reply-mode-btn').hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTestId('live-reply-mode-btn'));
    expect(liveModesMock.setReplyMode).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('live-mute-btn'));
    await waitFor(() => expect(LiveVoice.setMicMuted).toHaveBeenCalledWith(true));
  });

  it('reflects captions mode in the reply control and status text', () => {
    liveModesMock.state.replyMode = 'captions';
    render(<LiveVoicePanel />);
    const replyBtn = screen.getByTestId('live-reply-mode-btn');
    expect(replyBtn.getAttribute('aria-pressed')).toBe('false');
    expect(replyBtn.getAttribute('aria-label')).toBe('Озвучка выключена · ответы на экране');
    expect(screen.getByTestId('live-captions-hint')).toBeTruthy();

    act(() => {
      emitLiveStatus({
        state: 'speaking',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screen.getByTestId('live-state-label').textContent).toContain('Отвечаю текстом');

    fireEvent.click(replyBtn);
    expect(liveModesMock.setReplyMode).toHaveBeenCalledWith('voice');
  });

  it('allows keyboard-only input only while idle and shows it as keyboard, not listening', () => {
    render(<LiveVoicePanel />);
    const inputBtn = screen.getByTestId('live-input-mode-btn');
    expect(inputBtn.hasAttribute('disabled')).toBe(false);
    expect(inputBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(inputBtn);
    expect(liveModesMock.setInputMode).toHaveBeenCalledWith('keyboard');

    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    const activeBtn = screen.getByTestId('live-input-mode-btn');
    expect(activeBtn.hasAttribute('disabled')).toBe(true);
    fireEvent.click(activeBtn);
    expect(liveModesMock.setInputMode).toHaveBeenCalledTimes(1);
  });

  it('does not label keyboard-only listening as listening', () => {
    liveModesMock.state.inputMode = 'keyboard';
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screen.getByTestId('live-input-mode-btn').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('live-state-label').textContent).toBe('Только клавиатура');
    expect(screen.queryByText('Слушаю...')).toBeNull();
    expect(vi.mocked(LiveVoice.micLevel)).not.toHaveBeenCalled();
  });

  it('shows an explicit paused state with a resume action on the panel', async () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveStatus({
        state: 'paused',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screen.getByTestId('live-state-label').textContent).toBe('Пауза');
    expect(screen.getByTestId('live-paused-banner')).toBeTruthy();
    fireEvent.click(screen.getByTestId('live-resume-btn'));
    await waitFor(() => expect(LiveVoice.resume).toHaveBeenCalledTimes(1));
  });

  it('shows liveModes errors and rejected mode changes visibly', async () => {
    liveModesMock.state.error = 'modes save failed';
    const { unmount } = render(<LiveVoicePanel />);
    expect(screen.getByTestId('live-modes-error').textContent).toContain('modes save failed');
    unmount();

    liveModesMock.state.error = null;
    liveModesMock.setReplyMode.mockRejectedValueOnce(new Error('ipc down'));
    render(<LiveVoicePanel />);
    fireEvent.click(screen.getByTestId('live-reply-mode-btn'));
    await waitFor(() => expect(screen.getByTestId('live-modes-error').textContent).toContain('ipc down'));
  });

  it('hot-swaps voice during an active Live session without calling stop or start', async () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });

    const voiceSelect = screen.getByTestId('live-voice-select') as HTMLSelectElement;
    fireEvent.change(voiceSelect, { target: { value: 'Kore' } });

    await waitFor(() => expect(LiveVoice.switchVoice).toHaveBeenCalledWith('Kore'));
    expect(LiveVoice.stop).not.toHaveBeenCalled();
    expect(LiveVoice.start).not.toHaveBeenCalled();
  });

  it('renders the hero Live Agent call button with bound hotkey badge when idle', async () => {
    const onToggleLive = vi.fn();
    render(<LiveVoicePanel onToggleLive={onToggleLive} />);
    const heroBtn = await screen.findByTestId('live-hero-call-btn');
    expect(heroBtn).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('live-hero-hotkey-badge').textContent).toBe('Alt+Space');
    });
    fireEvent.click(heroBtn);
    expect(onToggleLive).toHaveBeenCalledTimes(1);
  });

  it('never duplicates orb, state label, or audio visualizer in empty or active dialogue states', () => {
    render(<LiveVoicePanel onToggleLive={vi.fn()} />);

    // 1. Empty idle state -> exactly 1 orb, 1 state label, 1 visualizer
    expect(screen.getAllByTestId('agent-presence')).toHaveLength(1);
    expect(screen.getAllByTestId('live-state-label')).toHaveLength(1);
    expect(screen.getAllByTestId('live-audio-visualizer')).toHaveLength(1);
    expect(screen.queryByTestId('live-dialogue-orb-stage')).toBeNull();

    // 2. Empty live speaking state -> still exactly 1 orb, 1 state label, 1 visualizer
    act(() => {
      emitLiveStatus({
        state: 'speaking',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screen.getAllByTestId('agent-presence')).toHaveLength(1);
    expect(screen.getAllByTestId('live-state-label')).toHaveLength(1);
    expect(screen.getAllByTestId('live-audio-visualizer')).toHaveLength(1);
    expect(screen.queryByTestId('live-dialogue-orb-stage')).toBeNull();

    // 3. Active dialogue with turns -> moves cleanly to the single top header, zero overlay/duplication
    act(() => {
      emitLiveTranscript({
        id: 'turn-dup-check',
        role: 'model',
        text: 'Слушаю тебя. Какая задача',
        final: true,
        at: 200,
      });
    });
    expect(screen.getAllByTestId('agent-presence')).toHaveLength(1);
    expect(screen.getAllByTestId('live-state-label')).toHaveLength(1);
    expect(screen.getAllByTestId('live-audio-visualizer')).toHaveLength(1);
    expect(screen.queryByTestId('live-dialogue-orb-stage')).toBeNull();
    expect(screen.queryByTestId('live-dialogue-orb')).toBeNull();
  });

  it('shows real capture and control scope while live and updates with state', async () => {
    render(<LiveVoicePanel onTogglePcControl={vi.fn()} pcControlEnabled={false} />);
    const t = I18nService.t();
    expect(screen.queryByTestId('live-scope-strip')).toBeNull();

    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'continuous',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screen.getByTestId('live-scope-screen').textContent).toContain('Непрерывно');
    expect(screen.getByTestId('live-scope-pc').textContent).toContain(t.livePcControlDisabled);
    expect(screen.getByTestId('live-scope-mic').textContent).toContain(t.liveMicLiveLabel);
    expect(screen.getByTestId('live-scope-strip').textContent).not.toMatch(/приватн|безопасн/i);

    fireEvent.click(screen.getByTestId('live-mute-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('live-scope-mic').textContent).toContain(t.liveMicMutedLabel),
    );
  });

  it('requires explicit verification even after an action log reports success', () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveToolCall({ id: 'call-1', name: 'os_click_element', args: { target: 'Save' } });
    });
    const stream = screen.getByTestId('live-transcript-stream');
    const card = () => within(stream).getByTestId('live-inline-tool');
    expect(card().getAttribute('data-tool-status')).toBe('running');
    expect(card().getAttribute('data-tool-outcome')).toBe('running');

    act(() => {
      emitLiveToolDone({ id: 'call-1', ok: true });
    });
    expect(card().getAttribute('data-tool-status')).toBe('done');
    expect(card().getAttribute('data-tool-outcome')).toBe('unverified');
    expect(card().textContent).toContain('Без проверки');
    expect(card().textContent).not.toContain('Подтверждено');
    expect(within(card()).getByTestId('live-inline-tool-verification').textContent).toContain(
      'не проверен',
    );

    act(() => {
      emitLiveActionLog({
        id: 'call-1',
        atMs: 10,
        kind: 'gui',
        label: 'Клик по элементу',
        detail: 'Save',
        source: 'uia',
        durationMs: 20,
        ok: true,
      });
    });
    expect(card().getAttribute('data-tool-outcome')).toBe('unverified');
    act(() => emitLiveToolDone({ id: 'call-1', ok: true, verified: true }));
    expect(card().getAttribute('data-tool-outcome')).toBe('verified');
    expect(card().textContent).toContain('Подтверждено');
    expect(within(card()).getByTestId('live-inline-tool-verification').textContent).toContain(
      'подтверждён',
    );
  });

  it('does not present a read-only result as a verified desktop action', () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveToolCall({ id: 'read', name: 'os_ui_tree', args: {} });
      emitLiveToolDone({ id: 'read', ok: true, verified: false });
    });
    expect(screen.getByTestId('live-inline-tool').getAttribute('data-tool-outcome')).toBe('done');
    expect(screen.queryByTestId('live-inline-tool-verification')).toBeNull();
  });

  it('reports failed action-log outcomes as errors and completed jobs as unverified', () => {
    render(<LiveVoicePanel />);
    act(() => {
      emitLiveJob({ id: 'job-1', kind: 'shell', label: 'os_shell', status: 'completed', message: 'done' });
    });
    const stream = screen.getByTestId('live-transcript-stream');
    const jobCard = within(stream).getByTestId('live-inline-tool');
    expect(jobCard.getAttribute('data-tool-outcome')).toBe('unverified');

    act(() => {
      emitLiveActionLog({
        id: 'act-fail',
        atMs: 20,
        kind: 'gui',
        label: 'Клик по элементу',
        detail: 'focus_lost',
        source: 'uia',
        durationMs: 5,
        ok: false,
      });
    });
    const failed = within(stream)
      .getAllByTestId('live-inline-tool')
      .find((el) => el.getAttribute('data-tool-outcome') === 'error');
    expect(failed).toBeTruthy();
    expect(failed!.textContent).toContain('Ошибка');
    expect(failed!.textContent).not.toContain('Без проверки');
  });

  it('renders labeled stop and pause controls while live', () => {
    const toggle = vi.fn();
    render(<LiveVoicePanel onToggleLive={toggle} />);
    const t = I18nService.t();
    const toggleBtn = screen.getByTestId('live-hub-toggle-btn');
    expect(toggleBtn.textContent).toContain(t.liveHubStart);

    act(() => {
      emitLiveStatus({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(toggleBtn.textContent).toContain(t.liveStop);
    expect(toggleBtn.className).toContain('min-h-9');
    const pauseBtn = screen.getByTestId('live-pause-btn');
    expect(pauseBtn.textContent).toContain(t.livePause);
    expect(pauseBtn.className).toContain('min-h-9');

    act(() => {
      emitLiveStatus({
        state: 'paused',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: 100,
        error: null,
      });
    });
    expect(screen.getByTestId('live-pause-btn').textContent).toContain(t.liveResume);
  });
});
