import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import App from '../../App';
import { StoreService } from '../../services/store';
import { I18nService } from '../../services/i18n';
import { toggleSidebarModule } from '../../services/sidebarModules';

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

  it('renders a clean 5-item core sidebar by default', () => {
    render(<App />);
    const t = I18nService.t();
    for (const label of [t.navLive, t.navStt, t.sidebarAlarms, t.sidebarTasks, t.tabSettings]) {
      expect(screen.getByRole('button', { name: label })).toBeDefined();
    }
    // Optional modules are hidden until enabled in Settings.
    for (const label of [t.navCalendar, t.navNotes, t.navRecordings, t.navStats]) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
    expect(screen.getByTestId('live-hub-view')).toBeDefined();
  });

  it('reveals an optional module in the sidebar when toggled on', () => {
    render(<App />);
    const t = I18nService.t();
    expect(screen.queryByRole('button', { name: t.navCalendar })).toBeNull();
    act(() => {
      toggleSidebarModule('calendar', true);
    });
    expect(screen.getByRole('button', { name: t.navCalendar })).toBeDefined();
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

  it('reads initial collapsed state from tempo_sidebar_collapsed', () => {
    StoreService.setPreference('tempo_sidebar_collapsed', true);
    render(<App />);
    expect(screen.getByTestId('sidebar').className).toContain('w-12');
  });

  it('renders expanded sidebar width w-44 by default', () => {
    StoreService.setPreference('tempo_sidebar_collapsed', false);
    render(<App />);
    expect(screen.getByTestId('sidebar').className).toContain('w-44');
  });

  /** Which screen the shell considers active, read the way a screen reader would. */
  const activeScreen = () => screen.getByRole('button', { current: 'page' }).getAttribute('aria-label');

  it('navigates between sections from the sidebar', () => {
    render(<App />);
    const t = I18nService.t();
    expect(activeScreen()).toBe(t.navLive);

    fireEvent.click(screen.getByRole('button', { name: t.tabSettings }));
    expect(activeScreen()).toBe(t.tabSettings);

    fireEvent.click(screen.getByRole('button', { name: t.sidebarTasks }));
    expect(activeScreen()).toBe(t.sidebarTasks);

    fireEvent.click(screen.getByRole('button', { name: t.navStt }));
    expect(activeScreen()).toBe(t.navStt);
    expect(screen.getByTestId('speech-panel')).toBeDefined();
  });
  it('clicking a sidebar entry opens its first sub-tab', () => {
    render(<App />);
    const t = I18nService.t();
    // Navigate to settings first
    fireEvent.click(screen.getByRole('button', { name: t.tabSettings }));
    expect(activeScreen()).toBe(t.tabSettings);

    // Click 'Tasks' sidebar section (tabs: ['day', 'tasks', 'lists'])
    fireEvent.click(screen.getByRole('button', { name: t.sidebarTasks }));
    expect(activeScreen()).toBe(t.sidebarTasks);
    // First sub-tab ('День') is selected
    const tabs = screen.getByTestId('section-tabs');
    const dayRadio = within(tabs).getByRole('radio', { name: 'День' });
    expect(dayRadio.getAttribute('aria-checked')).toBe('true');
  });

  it('switching a sub-tab renders the other view', () => {
    render(<App />);
    const t = I18nService.t();
    fireEvent.click(screen.getByRole('button', { name: t.sidebarAlarms }));
    // In Pomodoro section, sub-tabs are [Помодоро, Будильники]
    const tabs = screen.getByTestId('section-tabs');
    const alarmsRadio = within(tabs).getByRole('radio', { name: 'Будильники' });
    expect(alarmsRadio.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(alarmsRadio);
    expect(alarmsRadio.getAttribute('aria-checked')).toBe('true');
    // Active sidebar section remains 'Будильники' (sidebarAlarms)
    expect(activeScreen()).toBe(t.sidebarAlarms);
    // Alarms view is rendered
    expect(screen.getByText('Нет будильников')).toBeDefined();

    // Switch back to Pomodoro sub-tab
    const pomodoroRadio = within(tabs).getByRole('radio', { name: 'Помодоро' });
    fireEvent.click(pomodoroRadio);
    expect(pomodoroRadio.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('Нет будильников')).toBeNull();
  });

  it('opens the Alarms section with Alarms sub-tab selected when navigating to alarms from outside', () => {
    render(<App />);
    const t = I18nService.t();
    // Navigate to settings first
    fireEvent.click(screen.getByRole('button', { name: t.tabSettings }));
    expect(activeScreen()).toBe(t.tabSettings);

    act(() => {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'alarms' }));
    });

    // Active sidebar entry should be 'Будильники' (the section owning alarms)
    expect(activeScreen()).toBe(t.sidebarAlarms);
    // Alarms sub-tab should be selected
    const tabs = screen.getByTestId('section-tabs');
    const alarmsRadio = within(tabs).getByRole('radio', { name: 'Будильники' });
    expect(alarmsRadio.getAttribute('aria-checked')).toBe('true');
  });

  it('does not render Tempo branding or version in sidebar', () => {
    render(<App />);
    const sidebar = screen.getByTestId('sidebar');
    expect(within(sidebar).queryByText('Tempo')).toBeNull();
    expect(within(sidebar).queryByText(/0\.18\.2/)).toBeNull();
  });

  it('does not render AI assistant in sidebar, but right-edge AI control opens drawer', () => {
    render(<App />);
    const sidebar = screen.getByTestId('sidebar');
    expect(within(sidebar).queryByRole('button', { name: /AI Ассистент/i })).toBeNull();
    expect(within(sidebar).queryByText('AI Ассистент')).toBeNull();

    // Drawer is closed initially
    expect(screen.queryByText('Tempo Assistant')).toBeNull();

    // Right-edge button opens the drawer
    const rightEdgeButton = screen.getByRole('button', { name: /Раскрыть AI Co-Pilot|AI/i });
    fireEvent.click(rightEdgeButton);
    expect(screen.getByText('Tempo Assistant')).toBeDefined();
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
