import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import App from '../../App';
import { StoreService } from '../../services/store';
import { I18nService } from '../../services/i18n';
import { LiveVoice } from '../../services/liveVoice';
import { AIGateway } from '../../services/aiGateway';

vi.mock('../../services/sound', () => ({
  soundService: {
    playCountdownTick: vi.fn(),
    speak: vi.fn(),
    playBeep: vi.fn(),
  },
}));


vi.mock('../../services/shortcuts', () => ({
  installShortcutLayer: vi.fn(() => () => {}),
  registerShortcut: vi.fn(),
  listShortcuts: vi.fn(() => []),
  subscribeShortcuts: vi.fn(() => () => {}),
  formatKeyToken: (key: string) => key,
}));

vi.mock('../../services/update', () => ({
  currentVersion: vi.fn(() => Promise.resolve('0.18.2')),
  detectPortable: vi.fn(() => Promise.resolve(false)),
  checkForUpdate: vi.fn(() => Promise.resolve(null)),
  installUpdate: vi.fn(() => Promise.resolve(undefined)),
}));

// The shell calls a few commands on boot; the media prune is one of them, and a
// blanket `undefined` would make it look like a failure in every test.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string) =>
    Promise.resolve(cmd === 'asset_usage' ? { total: 0, by_kind: {} } : undefined),
  convertFileSrc: (p: string) => p,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock('../../services/liveVoice', () => ({
  isLiveDesktop: vi.fn(() => true),
  LiveVoice: {
    subscribeConfirm: vi.fn(() => () => {}),
    confirm: vi.fn(async () => {}),
    subscribe: vi.fn(() => () => {}),
    subscribeTranscript: vi.fn(() => () => {}),
    subscribeCursor: vi.fn(() => () => {}),
    subscribeJobs: vi.fn(() => () => {}),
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
    armOs: vi.fn(async () => ({ state: 'listening' })),
    setVolume: vi.fn(async () => {}),
    listModels: vi.fn(async () => [
      { id: 'gemini-3.1-flash-live-preview', displayName: 'Gemini 3.1 Flash Live' },
    ]),
    setMicMuted: vi.fn(async (m: boolean) => m),
    micLevel: vi.fn(async () => 0),
    agentLevel: vi.fn(async () => 0),
    cancelJob: vi.fn(async () => {}),
  },
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    startDragging: vi.fn(),
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setSize: vi.fn(),
  }),
}));

/**
 * The shell's own contract: a sidebar that names merged sections, a collapse that
 * survives a reload, sub-tabs for multi-screen sections, and window events.
 */
describe('App Shell', () => {
  beforeEach(() => {
    cleanup();
    StoreService.resetCache();
    I18nService.setLang('ru');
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

  it('renders grouped all-feature sidebar by default, without tasks/calendar/day/lists', () => {
    render(<App />);
    const t = I18nService.t();
    for (const label of [t.navLive, t.navStt, t.navDashboard, t.navAlarms, t.navNotes, t.navDrawings, t.navRecordings, t.navStats, t.navInterview, t.tabSettings]) {
      expect(screen.getByRole('button', { name: label })).toBeDefined();
    }
    for (const label of [t.sidebarTasks, t.navTasks, t.navCalendar, t.navDay, t.navLists, t.navPlayer]) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
    expect(screen.getByTestId('live-hub-view')).toBeDefined();
  });

  it('ignores an older saved hidden-tools preference: all tools still visible', () => {
    // Pre-removal builds persisted hidden modules under this key; the shell
    // no longer reads it, so the tools must simply be there.
    StoreService.setPreference('tempo_sidebar_modules_v1', {
      calendar: false, notes: false, recordings: false, player: false,
      stats: false, translate: false, interview: false,
    });
    render(<App />);
    const t = I18nService.t();
    for (const label of [t.navNotes, t.navStats, t.navDrawings, t.navRecordings, t.navInterview]) {
      expect(screen.getByRole('button', { name: label })).toBeDefined();
    }
  });

  it('toggles sidebar and persists tempo_sidebar_collapsed', () => {
    render(<App />);
    const collapseBtn = screen.getByTestId('sidebar-collapse-button');
    expect(StoreService.getPreference('tempo_sidebar_collapsed', false)).toBe(false);

    fireEvent.click(collapseBtn);
    expect(StoreService.getPreference('tempo_sidebar_collapsed', false)).toBe(true);

    fireEvent.click(collapseBtn);
    expect(StoreService.getPreference('tempo_sidebar_collapsed', false)).toBe(false);
  });

  it('reads initial collapsed state from tempo_sidebar_collapsed: compact labelled icons, no visible labels', () => {
    StoreService.setPreference('tempo_sidebar_collapsed', true);
    render(<App />);
    const t = I18nService.t();
    for (const label of [t.navLive, t.navNotes, t.navStats]) {
      const btn = screen.getByRole('button', { name: label });
      expect(btn.getAttribute('title')).toBe(label);
      expect(btn.textContent?.trim()).toBe('');
    }
  });

  it('renders expanded sidebar with visible text labels by default', () => {
    StoreService.setPreference('tempo_sidebar_collapsed', false);
    render(<App />);
    const t = I18nService.t();
    for (const label of [t.navLive, t.navNotes, t.navStats]) {
      expect(screen.getByRole('button', { name: label }).textContent).toContain(label);
    }
  });

  /** Which screen the shell considers active, read the way a screen reader would. */
  const activeScreen = () => screen.getByRole('button', { current: 'page' }).getAttribute('aria-label');

  it('keeps emergency stop available outside Live until the session actually ends', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: I18nService.t().navAlarms }));
    const subscriptions = vi.mocked(LiveVoice.subscribe).mock.calls;
    const notify = subscriptions[subscriptions.length - 1][0];
    const current = LiveVoice.status();
    if (!current) throw new Error('Expected initial status');
    act(() => notify({ ...current, state: 'paused' }));
    const stop = screen.getByRole('button', { name: `${I18nService.t().liveStop} Live` });
    vi.mocked(LiveVoice.stop).mockRejectedValueOnce(new Error('offline'));
    await act(async () => { fireEvent.click(stop); });
    expect(screen.getByRole('alert').textContent).toMatch(/остановить|stop/i);
    await act(async () => { fireEvent.click(stop); });
    expect(LiveVoice.stop).toHaveBeenCalledTimes(2);
    act(() => notify({ ...current, state: 'idle' }));
    expect(stop.isConnected).toBe(false);
  });

  it('opens practice from Live without starting the mic before the user is ready', () => {
    render(<App />);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    fireEvent.click(screen.getByRole('button', { name: /Пробное интервью|Mock interview/ }));
    expect(screen.getByRole('heading', { name: /Пробное интервью|Mock interview/ })).toBeDefined();
    expect(LiveVoice.start).not.toHaveBeenCalled();
  });

  it('opens Interview from the main command palette without starting capture', () => {
    render(<App />);
    const t = I18nService.t();
    fireEvent.click(screen.getByRole('button', { name: t.paletteDialogLabel }));
    const input = screen.getByRole('combobox', { name: t.searchPlaceholder });
    fireEvent.change(input, { target: { value: t.navInterview } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(activeScreen()).toBe(t.navInterview);
    expect(screen.queryByTestId('command-palette-dialog')).toBeNull();
    expect(LiveVoice.start).not.toHaveBeenCalled();
  });

  it('navigates between sections from the sidebar', () => {
    render(<App />);
    const t = I18nService.t();
    expect(activeScreen()).toBe(t.navLive);

    fireEvent.click(screen.getByRole('button', { name: t.tabSettings }));
    expect(activeScreen()).toBe(t.tabSettings);

    fireEvent.click(screen.getByRole('button', { name: t.navNotes }));
    expect(activeScreen()).toBe(t.navNotes);

    fireEvent.click(screen.getByRole('button', { name: t.navStt }));
    expect(activeScreen()).toBe(t.navStt);
    expect(screen.getByTestId('speech-panel')).toBeDefined();
  });
  it('opens Alarms directly from its own sidebar entry', () => {
    render(<App />);
    const t = I18nService.t();
    fireEvent.click(screen.getByRole('button', { name: t.navAlarms }));
    expect(activeScreen()).toBe(t.navAlarms);
    expect(screen.getByText('Нет будильников')).toBeDefined();
  });

  it('opens the Alarms section when navigating to alarms from outside', () => {
    render(<App />);
    const t = I18nService.t();
    fireEvent.click(screen.getByRole('button', { name: t.tabSettings }));
    expect(activeScreen()).toBe(t.tabSettings);

    act(() => {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'alarms' }));
    });
    expect(activeScreen()).toBe(t.navAlarms);
    expect(screen.getByText('Нет будильников')).toBeDefined();
  });

  it('ignores tempo:navigate to removed screens (tasks/calendar/day/lists), data untouched', () => {
    render(<App />);
    const t = I18nService.t();
    for (const removed of ['tasks', 'calendar', 'day', 'lists', 'daily-planning']) {
      act(() => {
        window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: removed }));
      });
      expect(screen.getByRole('button', { current: 'page' }).getAttribute('aria-label')).toBe(t.navLive);
    }
  });

  it('does not render Tempo branding or version in sidebar', () => {
    render(<App />);
    const sidebar = screen.getByTestId('sidebar');
    expect(within(sidebar).queryByText('Tempo')).toBeNull();
    expect(within(sidebar).queryByText(/0\.18\.2/)).toBeNull();
  });

  it('requests the initial model list only from the configured provider', async () => {
    const url = 'https://configured.example/v1';
    await StoreService.setPreference('tempo_ai_base_url', url);
    const list = vi.spyOn(AIGateway, 'listModels').mockResolvedValue([]);
    try {
      render(<App />);
      expect(list).toHaveBeenCalledWith(url);
      expect(list.mock.calls.every(([base]) => base === url)).toBe(true);
    } finally {
      list.mockRestore();
    }
  });

  it('offers text and Live in AI without opening the microphone just to view Live', async () => {
    render(<App />);
    expect(activeScreen()).toBe('AI');
    expect(screen.queryByRole('button', { name: /Co-Pilot/i })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Чат' }).getAttribute('aria-selected')).toBe('true');
    const input = screen.getByPlaceholderText(I18nService.t().chatInputPlaceholder);
    fireEvent.change(input, { target: { value: 'черновик' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Live' }));
    expect(screen.getByTestId('live-chat-input')).toBeDefined();
    expect(LiveVoice.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Чат' }));
    expect(await screen.findByDisplayValue('черновик')).toBeDefined();
    expect(screen.queryByTestId('live-voice-panel')).toBeNull();
  });

  it('handles tempo:toggle-sidebar event on window', () => {
    render(<App />);
    expect(StoreService.getPreference('tempo_sidebar_collapsed', false)).toBe(false);

    act(() => {
      window.dispatchEvent(new CustomEvent('tempo:toggle-sidebar'));
    });
    expect(StoreService.getPreference('tempo_sidebar_collapsed', false)).toBe(true);
  });

  it('handles tempo:navigate event on window', () => {
    render(<App />);
    // The listener sets React state, so the dispatch has to be flushed inside
    // act() before the rendered DOM can be read.
    act(() => {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'settings' }));
    });
    expect(screen.getByRole('button', { current: 'page' }).getAttribute('aria-label')).toBe('Настройки');
  });

  it('does not render the old UpdateBanner even when an update is available', async () => {
    render(<App />);
    // Old banner had role="status" and text "Доступна версия"
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/Доступна версия/i)).toBeNull();
  });

  it('shows os-confirm-overlay when live://confirm arrives with drawer closed', async () => {
    const { LiveVoice } = await import('../../services/liveVoice');
    render(<App />);
    // Drawer is closed by default: the old drawer-mounted card would never appear.
    expect(screen.queryByTestId('os-confirm-overlay')).toBeNull();
    const cb = vi.mocked(LiveVoice.subscribeConfirm).mock.calls[0][0];
    act(() => {
      cb({ id: 'c1', kind: 'shell', command: 'rm -rf /' });
    });
    expect(screen.getByTestId('os-confirm-overlay')).toBeDefined();
    expect(screen.getByTestId('confirm-os-card')).toBeDefined();
  });

  it('removes only the task already decided in Live without sending a second decision', () => {
    render(<App />);
    const cb = vi.mocked(LiveVoice.subscribeConfirm).mock.calls[0][0];
    act(() => {
      cb({ id: 'tool', kind: 'shell', command: 'first' });
      cb({ id: 'other', kind: 'shell', command: 'second' });
      window.dispatchEvent(new CustomEvent('live-task-confirm-settled', { detail: { confirmId: 'tool' } }));
    });
    expect(screen.getByTestId('confirm-os-command').textContent).toContain('second');
    expect(LiveVoice.confirm).not.toHaveBeenCalled();
  });

  it('approve/decline buttons confirm and dismiss the overlay', async () => {
    const { LiveVoice } = await import('../../services/liveVoice');
    render(<App />);
    const cb = vi.mocked(LiveVoice.subscribeConfirm).mock.calls[0][0];
    act(() => {
      cb({ id: 'c2', kind: 'shell', command: 'ls' });
    });
    fireEvent.click(screen.getByTestId('confirm-os-approve-btn'));
    await Promise.resolve();
    expect(LiveVoice.confirm).toHaveBeenCalledWith('c2', true);
    expect(screen.queryByTestId('os-confirm-overlay')).toBeNull();
  });

  it('queues simultaneous os-confirms FIFO instead of overwriting the first', async () => {
    const { LiveVoice } = await import('../../services/liveVoice');
    render(<App />);
    const cb = vi.mocked(LiveVoice.subscribeConfirm).mock.calls[0][0];
    act(() => {
      cb({ id: 'q1', kind: 'shell', command: 'first' });
      cb({ id: 'q2', kind: 'shell', command: 'second' });
    });
    // Head of the queue is shown; the second request waits its turn.
    expect(screen.getByTestId('confirm-os-command').textContent).toContain('first');

    fireEvent.click(screen.getByTestId('confirm-os-approve-btn'));
    await Promise.resolve();
    expect(LiveVoice.confirm).toHaveBeenCalledWith('q1', true);
    expect(screen.getByTestId('confirm-os-command').textContent).toContain('second');

    fireEvent.click(screen.getByTestId('confirm-os-decline-btn'));
    await Promise.resolve();
    expect(LiveVoice.confirm).toHaveBeenCalledWith('q2', false);
    expect(screen.queryByTestId('os-confirm-overlay')).toBeNull();
  });

  it('drops queued os-confirms on idle without approving any of them', async () => {
    const { LiveVoice } = await import('../../services/liveVoice');
    render(<App />);
    const confirmCb = vi.mocked(LiveVoice.subscribeConfirm).mock.calls[0][0];
    act(() => {
      confirmCb({ id: 'i1', kind: 'shell', command: 'first' });
      confirmCb({ id: 'i2', kind: 'shell', command: 'second' });
    });
    expect(screen.getByTestId('os-confirm-overlay')).toBeDefined();

    // Every live-status subscriber (App queue + mounted card) sees idle.
    const statusCbs = vi.mocked(LiveVoice.subscribe).mock.calls.map((c) => c[0]);
    act(() => {
      for (const scb of statusCbs) scb({ state: 'idle' } as never);
    });
    expect(screen.queryByTestId('os-confirm-overlay')).toBeNull();
    expect(LiveVoice.confirm).not.toHaveBeenCalledWith(expect.anything(), true);
  });

  it('expires queued confirms 120 s after arrival, each declined exactly once', async () => {
    const { LiveVoice } = await import('../../services/liveVoice');
    vi.useFakeTimers();
    try {
      render(<App />);
      const cb = vi.mocked(LiveVoice.subscribeConfirm).mock.calls[0][0];
      act(() => {
        cb({ id: 'e1', kind: 'shell', command: 'first' });
        cb({ id: 'e2', kind: 'shell', command: 'second' });
      });
      expect(screen.getByTestId('confirm-os-command').textContent).toContain('first');

      // Both arrived at t=0: at t=120 s the head expires and the queued
      // second request is already stale, so it expires without showing.
      act(() => {
        vi.advanceTimersByTime(120_000);
      });
      // The replacement head's 0 ms expiry timer is armed by the effect
      // flushed after the first expiry, so step once more to fire it.
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(LiveVoice.confirm).toHaveBeenCalledWith('e1', false);
      expect(LiveVoice.confirm).toHaveBeenCalledWith('e2', false);
      expect(LiveVoice.confirm).not.toHaveBeenCalledWith(expect.anything(), true);
      expect(vi.mocked(LiveVoice.confirm).mock.calls.filter((c) => c[0] === 'e2')).toHaveLength(1);
      expect(screen.queryByTestId('os-confirm-overlay')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
