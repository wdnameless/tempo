import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LiveHubView } from '../LiveHubView';
import { LiveVoice, type LiveStatus } from '../../services/liveVoice';
import { I18nService } from '../../services/i18n';
import { resetSettingsCacheForTesting } from '../../services/settings';
import { clearAllLiveSessions } from '../../services/liveSessions';
import { loadLiveSettings } from '../../services/liveSettings';

vi.mock('../../services/liveTools', () => ({
  setCurrentScreen: vi.fn(),
}));

const statusListeners = new Set<(s: LiveStatus) => void>();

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
    start: vi.fn(async () => {
      const next: LiveStatus = {
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: null,
        error: null,
      };
      statusListeners.forEach((cb) => cb(next));
      return next;
    }),
    stop: vi.fn(async () => {
      const next: LiveStatus = {
        state: 'idle',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: null,
        error: null,
      };
      statusListeners.forEach((cb) => cb(next));
      return next;
    }),
    setVision: vi.fn(async () => ({ state: 'listening' })),
    armOs: vi.fn(async (armed: boolean) => ({ state: 'listening', osArmed: armed })),
    setVolume: vi.fn(async () => {}),
    listModels: vi.fn(async () => [
      { id: 'gemini-3.1-flash-live-preview', displayName: 'Gemini 3.1 Flash Live' },
    ]),
    setMicMuted: vi.fn(async (muted: boolean) => muted),
    sendText: vi.fn(async () => {}),
    micLevel: vi.fn(async () => 0),
    agentLevel: vi.fn(async () => 0),
    subscribe: vi.fn((cb: (s: LiveStatus) => void) => {
      statusListeners.add(cb);
      return () => {
        statusListeners.delete(cb);
      };
    }),
    subscribeTranscript: vi.fn(() => () => {}),
    subscribeCursor: vi.fn(() => () => {}),
    subscribeJobs: vi.fn(() => () => {}),
    subscribeHudVisibility: vi.fn(() => () => {}),
    toggleHud: vi.fn(async () => true),
    cancelJob: vi.fn(async () => {}),
  },
}));

describe('LiveHubView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSettingsCacheForTesting();
    clearAllLiveSessions();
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

  it('renders hub without duplicate status pill, opens Live settings on gear click, and provides pop-out widget toggle', async () => {
    const onOpenSettings = vi.fn();
    render(<LiveHubView onOpenSettings={onOpenSettings}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    const t = I18nService.t();
    expect(screen.getByTestId('live-hub-view')).toBeDefined();
    expect(screen.getByTestId('live-hub-toggle-btn').textContent).toContain(t.liveHubStart);
    expect(screen.queryByTestId('live-hub-status-pill')).toBeNull();
    const detachBtn = screen.getByTestId('live-hud-toggle-btn');
    expect(detachBtn.textContent).toContain(t.liveHudToggle);
    expect(detachBtn.textContent).not.toMatch(/skydive/i);
    expect(screen.queryByTestId('live-hub-guides')).toBeNull();

    fireEvent.click(detachBtn);
    await waitFor(() => expect(LiveVoice.toggleHud).toHaveBeenCalledOnce());
    await waitFor(() => expect(detachBtn.getAttribute('aria-pressed')).toBe('true'));

    fireEvent.click(screen.getByTestId('live-header-settings-btn'));
    expect(onOpenSettings).toHaveBeenCalledWith('voice');
  });

  it('starts and stops Live from the hub toggle with single status indicator in LiveVoicePanel', async () => {
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    const t = I18nService.t();
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() => expect(LiveVoice.start).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('live-state-label').textContent).toContain(t.liveStateListening),
    );
    expect(screen.queryByTestId('live-hub-guides')).toBeNull();

    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() => expect(LiveVoice.stop).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('live-state-label').textContent).toContain(t.liveStateIdle),
    );
  });

  it('waits for one pending start before switching back to text and closing the microphone', async () => {
    const start = Promise.withResolvers<LiveStatus>();
    vi.mocked(LiveVoice.start).mockReturnValueOnce(start.promise);
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    fireEvent.click(screen.getByTestId('assistant-tab-chat'));
    expect(LiveVoice.start).toHaveBeenCalledOnce();
    expect(LiveVoice.stop).not.toHaveBeenCalled();
    start.resolve({ ...LiveVoice.status()!, state: 'listening' });
    await waitFor(() => expect(LiveVoice.stop).toHaveBeenCalledOnce());
    expect(screen.getByTestId('assistant-tab-chat').getAttribute('aria-selected')).toBe('true');
  });

  it('can revoke PC control when screen sharing has been turned off', async () => {
    vi.mocked(LiveVoice.status).mockReturnValueOnce({ ...LiveVoice.status()!, state: 'listening', osArmed: true, vision: 'off' });
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    const control = screen.getByTestId('live-hub-pc-control-btn');
    expect(control.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(control);
    await waitFor(() => expect(control.getAttribute('aria-pressed')).toBe('false'));
    expect(loadLiveSettings().autoApprove).toBe(false);
    expect(LiveVoice.setVision).not.toHaveBeenCalledWith('continuous');
  });

  it('surfaces a start error and retries from the panel', async () => {
    vi.mocked(LiveVoice.start)
      .mockRejectedValueOnce(new Error('boom-start'))
      .mockResolvedValueOnce({
        state: 'listening',
        model: 'gemini-3.1-flash-live-preview',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: null,
        error: null,
      } as never);
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() => expect(screen.getByTestId('live-start-error').textContent).toContain('boom-start'));

    fireEvent.click(screen.getByTestId('live-start-retry-btn'));
    await waitFor(() => expect(vi.mocked(LiveVoice.start).mock.calls.length).toBe(2));
    await waitFor(() => expect(screen.queryByTestId('live-start-error')).toBeNull());
  });

  it('grants full control without sharing the screen', async () => {
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    const pcBtn = screen.getByTestId('live-hub-pc-control-btn');
    expect(pcBtn.getAttribute('aria-pressed')).toBe('false');

    // Start live first, then grant full PC control in one click
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() => expect(LiveVoice.start).toHaveBeenCalled());

    fireEvent.click(pcBtn);
    await waitFor(() => expect(pcBtn.getAttribute('aria-pressed')).toBe('true'));
    expect(loadLiveSettings()).toMatchObject({ accessLevel: 'full', autoApprove: true });
    expect(LiveVoice.setVision).not.toHaveBeenCalled();
  });

  it('keeps sessions rail collapsed by default and opens, creates, and deletes sessions on demand', async () => {
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    // Minimalist Claude Desktop layout: collapsed by default so chat has full focus
    expect(screen.queryByTestId('live-sessions-sidebar')).toBeNull();

    // Open sessions rail
    fireEvent.click(screen.getByTestId('live-sessions-toggle-btn'));
    expect(screen.getByTestId('live-sessions-sidebar')).toBeTruthy();

    // Create a second session
    fireEvent.click(screen.getByTestId('live-session-new-btn'));
    await waitFor(() => {
      const items = screen.getAllByTestId(/^live-session-item-/);
      expect(items.length).toBeGreaterThanOrEqual(2);
    });

    const itemsBefore = screen.getAllByTestId(/^live-session-item-/);
    const firstId = itemsBefore[0].getAttribute('data-testid')!.replace('live-session-item-', '');
    fireEvent.click(screen.getByTestId(`live-session-delete-${firstId}`));
    await waitFor(() => {
      expect(screen.getAllByTestId(/^live-session-item-/).length).toBe(itemsBefore.length - 1);
    });

    // Collapse the sidebar again
    fireEvent.click(screen.getByTestId('live-sessions-toggle-btn'));
    expect(screen.queryByTestId('live-sessions-sidebar')).toBeNull();
  });

  it('marks the Chat tab busy while switching an active Live session back to text', async () => {
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('live-state-label').textContent).toContain(
        I18nService.t().liveStateListening,
      ),
    );

    const tablist = screen.getByRole('tablist');
    const chatTab = screen.getByTestId('assistant-tab-chat');
    expect(tablist.getAttribute('aria-busy')).toBe('false');
    expect(chatTab.getAttribute('title')).toContain('Live');

    const stop = Promise.withResolvers<LiveStatus>();
    vi.mocked(LiveVoice.stop).mockReturnValueOnce(stop.promise);
    fireEvent.click(chatTab);
    await waitFor(() => {
      expect(tablist.getAttribute('aria-busy')).toBe('true');
      expect(chatTab.hasAttribute('disabled')).toBe(true);
    });
    expect(chatTab.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByTestId('assistant-tab-live').getAttribute('aria-selected')).toBe('true');

    stop.resolve({ ...(LiveVoice.status() as LiveStatus), state: 'idle' });
    await waitFor(() => expect(chatTab.getAttribute('aria-selected')).toBe('true'));
    expect(tablist.getAttribute('aria-busy')).toBe('false');
    expect(chatTab.hasAttribute('disabled')).toBe(false);
  });
});
