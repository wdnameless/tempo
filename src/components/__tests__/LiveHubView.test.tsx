import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LiveHubView } from '../LiveHubView';
import { LiveVoice, type LiveStatus } from '../../services/liveVoice';
import { I18nService } from '../../services/i18n';
import { resetSettingsCacheForTesting } from '../../services/settings';
import { clearAllLiveSessions, loadLiveSessions } from '../../services/liveSessions';
import { requestHudSession } from '../../services/hudSession';

vi.mock('../../services/liveTools', () => ({
  setCurrentScreen: vi.fn(),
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
    start: vi.fn(async () => ({
      state: 'listening',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: false,
      sinceMs: null,
      error: null,
    })),
    stop: vi.fn(async () => ({
      state: 'idle',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'off',
      osArmed: false,
      awaitingArm: false,
      sinceMs: null,
      error: null,
    })),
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
    subscribe: vi.fn(() => () => {}),
    subscribeTranscript: vi.fn(() => () => {}),
    subscribeCursor: vi.fn(() => () => {}),
    subscribeJobs: vi.fn(() => () => {}),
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

  it('renders hub with idle pill and settings shortcut, without bottom guides', () => {
    const onOpenSettings = vi.fn();
    render(<LiveHubView onOpenSettings={onOpenSettings}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    const t = I18nService.t();
    expect(screen.getByTestId('live-hub-view')).toBeDefined();
    expect(screen.getByTestId('live-hub-toggle-btn').textContent).toContain(t.liveHubStart);
    expect(screen.getByTestId('live-hub-status-pill').textContent).toContain(t.liveStateIdle);
    expect(screen.queryByTestId('live-hub-guides')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t.liveHubSettings) }));
    expect(onOpenSettings).toHaveBeenCalled();
  });

  it('starts and stops Live from the hub toggle', async () => {
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    const t = I18nService.t();
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() => expect(LiveVoice.start).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('live-hub-status-pill').textContent).toContain(t.liveStateListening),
    );
    expect(screen.queryByTestId('live-hub-guides')).toBeNull();

    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() => expect(LiveVoice.stop).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByTestId('live-hub-status-pill').textContent).toContain(t.liveStateIdle),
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
    await waitFor(() => expect(LiveVoice.armOs).toHaveBeenCalledWith(false));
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

  it('toggles full PC control (persisted + arms OS & vision when active)', async () => {
    render(<LiveHubView onOpenSettings={vi.fn()}>Chat</LiveHubView>);
    fireEvent.click(screen.getByTestId('assistant-tab-live'));
    const pcBtn = screen.getByTestId('live-hub-pc-control-btn');
    expect(pcBtn.getAttribute('aria-pressed')).toBe('false');

    // Start live first, then grant full PC control in one click
    fireEvent.click(screen.getByTestId('live-hub-toggle-btn'));
    await waitFor(() => expect(LiveVoice.start).toHaveBeenCalled());

    vi.mocked(LiveVoice.setVision).mockResolvedValueOnce({
      state: 'listening',
      model: 'gemini-3.1-flash-live-preview',
      vision: 'continuous',
      osArmed: true,
      awaitingArm: false,
      sinceMs: null,
      error: null,
    } as never);

    fireEvent.click(pcBtn);
    await waitFor(() => expect(LiveVoice.armOs).toHaveBeenCalledWith(true));
    await waitFor(() => expect(LiveVoice.setVision).toHaveBeenCalledWith('continuous'));
    await waitFor(() => expect(pcBtn.getAttribute('aria-pressed')).toBe('true'));
  });

  it('resumes only the selected chat from a background HUD and shares its final replies', async () => {
    const messages = [
      { id: 'a', sender: 'user' as const, text: 'мой проект', timestamp: new Date().toISOString(), sessionId: 'default' },
      { id: 'b', sender: 'user' as const, text: 'чужой проект', timestamp: new Date().toISOString(), sessionId: 'other' },
    ];
    const hub = (visible: boolean) => (
      <LiveHubView visible={visible} messages={messages} onOpenSettings={vi.fn()}>
        {({ conversation }) => <div data-testid="history">{conversation.turns.map(t => t.text).join('|')}</div>}
      </LiveHubView>
    );
    const { rerender } = render(hub(false));
    await act(async () => { await requestHudSession({ action: 'start' }); });
    const ctx = vi.mocked(LiveVoice.start).mock.calls[0][0];
    expect(ctx).toContain('мой проект');
    expect(ctx).not.toContain('чужой проект');
    await act(async () => { await requestHudSession({ action: 'send', text: 'продолжай' }); });
    const receive = vi.mocked(LiveVoice.subscribeTranscript).mock.calls[0][0];
    await act(async () => {
      receive({ role: 'model', id: '1', text: 'черновик', final: false, at: Date.now() });
      receive({ role: 'model', id: '1', text: 'готово', final: true, at: Date.now() });
      receive({ role: 'model', id: '1', text: 'готово', final: true, at: Date.now() });
    });
    expect(loadLiveSessions()[0].turns.map(t => t.text)).toEqual(['продолжай', 'готово']);
    rerender(hub(true));
    expect(screen.getAllByTestId('live-turn-text').map(el => el.textContent)).toEqual(['мой проект', 'продолжай', 'готово']);
    fireEvent.click(screen.getByTestId('assistant-tab-chat'));
    await waitFor(() => expect(screen.queryByTestId('live-voice-panel')).toBeNull());
    expect(screen.getByTestId('history').textContent).toBe('мой проект|продолжай|готово');
  });

  it('keeps sessions rail collapsed by default and opens, creates, and deletes sessions on demand', async () => {
    render(<LiveHubView messages={[{ id: 'a', text: 'Первый чат', sender: 'user', timestamp: new Date().toISOString() }]} onOpenSettings={vi.fn()}>Chat</LiveHubView>);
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
});
