import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { LiveHud, TOOL_ICON_HOLD_MS } from '../LiveHud';

const invokeMock = vi.fn();
const listeners = new Map<string, (ev: { payload: unknown }) => void>();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, cb: (ev: { payload: unknown }) => void) => {
    listeners.set(eventName, cb);
    return () => {
      listeners.delete(eventName);
    };
  }),
}));

describe('LiveHud', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listeners.clear();
    const modes = { replyMode: 'voice', inputMode: 'micAndText', controlMode: 'drive', revision: 1 };
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'live_start') {
        return { state: 'listening' };
      }
      if (cmd === 'live_modes_get') {
        return modes;
      }
      if (cmd === 'live_modes_set') {
        modes.revision += 1;
        return { ...modes, ...(args ?? {}) };
      }
      if (cmd === 'live_hud_transcripts' || cmd === 'live_tasks_list') {
        return [];
      }
      return { state: 'idle' };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders monochrome Skydive widget without chat drawer or expand arrows, and never stops Live on mic click', async () => {
    render(<LiveHud />);
    expect(screen.getByTestId('live-hud-compact')).toBeTruthy();
    expect(screen.getByTestId('live-hud-pill')).toBeTruthy();
    expect(screen.queryByTestId('live-hud-feed')).toBeNull();
    expect(screen.queryByTestId('live-hud-collapse-btn')).toBeNull();
    expect(screen.queryByTestId('live-hud-open-main-btn')).toBeNull();

    await waitFor(() => expect(listeners.has('live://state')).toBe(true));

    // When idle, clicking the mic orb starts Live
    fireEvent.click(screen.getByTestId('live-hud-orb'));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('live_start'));

    invokeMock.mockClear();
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('recording');

    // When active, clicking the mic orb must NEVER stop Live
    fireEvent.click(screen.getByTestId('live-hud-orb'));
    expect(invokeMock).not.toHaveBeenCalledWith('live_stop');

    // Dedicated monochrome stop button stops Live
    fireEvent.click(screen.getByTestId('live-hud-stop-btn'));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('live_stop'));
  });

  it('shows and holds dynamic icons for alarm, mcp, gui, and web tools', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://tool')).toBe(true));

    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
    });

    vi.useFakeTimers();

    // Instant alarm command via tempo_command must set `tool:alarm` and hold it after tool-done
    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-alarm', name: 'tempo_command', args: { command: 'поставь будильник на 08:00' } },
      });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:alarm');
    expect(screen.getByTestId('live-hud-status-btn').textContent).toContain('Будильник');

    act(() => {
      listeners.get('live://tool-done')?.({ payload: { id: 'call-alarm', ok: true } });
    });
    // Still visible while within hold window
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:alarm');

    // Released after TOOL_ICON_HOLD_MS
    act(() => {
      vi.advanceTimersByTime(TOOL_ICON_HOLD_MS + 25);
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('recording');

    // MCP tool icon
    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-mcp', name: 'mcp__obsidian__search', args: { query: 'roadmap' }, backendHandled: true },
      });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:mcp');

    // GUI cursor tool icon
    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-gui', name: 'os_fill_field', args: { target: 'Email', text: 'a@b.com' }, backendHandled: true },
      });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:gui');

    // Web search tool icon
    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-web', name: 'web_search', args: { query: 'rust' }, backendHandled: true },
      });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:web');
  });

  it('deduplicates streaming transcript chunks into single bordered caption below pill', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://transcript')).toBe(true));

    expect(screen.queryByTestId('live-hud-caption')).toBeNull();

    act(() => {
      listeners.get('live://transcript')?.({
        payload: { id: 'turn-abc:0', role: 'model', text: 'Я здесь — говорите', final: false, at: 1000 },
      });
      listeners.get('live://transcript')?.({
        payload: { id: 'turn-abc:1', role: 'model', text: 'Я здесь — говорите как обычно', final: false, at: 1100 },
      });
      listeners.get('live://transcript')?.({
        payload: {
          id: 'turn-abc:final',
          role: 'model',
          text: 'Я здесь — говорите как обычно',
          final: true,
          at: 1200,
        },
      });
    });

    const captions = screen.getAllByTestId('live-hud-caption');
    expect(captions).toHaveLength(1);
    expect(captions[0].textContent).toBe('Я здесь — говорите как обычно');
  });

  it('supports right-click context menu (fullscreen chat, clear subtitles, close) and Escape close', async () => {
    render(<LiveHud />);
    const root = screen.getByTestId('live-hud-root');
    await waitFor(() => expect(listeners.has('live://transcript')).toBe(true));

    act(() => {
      listeners.get('live://transcript')?.({
        payload: { id: 't1:final', role: 'model', text: 'Ответ модели', final: true, at: 2000 },
      });
    });
    expect(screen.getByTestId('live-hud-caption')).toBeTruthy();

    fireEvent.contextMenu(root, { clientX: 80, clientY: 60 });
    expect(screen.getByTestId('live-hud-context-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('live-hud-ctx-open-main'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('focus_main_window', { tab: 'live', maximize: true });
    });

    fireEvent.contextMenu(root, { clientX: 80, clientY: 60 });
    fireEvent.click(screen.getByTestId('live-hud-ctx-clear'));
    expect(screen.queryByTestId('live-hud-caption')).toBeNull();

    fireEvent.contextMenu(root, { clientX: 80, clientY: 60 });
    fireEvent.click(screen.getByTestId('live-hud-ctx-close'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_toggle_hud', { open: false });
    });

    invokeMock.mockClear();
    fireEvent.keyDown(root, { key: 'Escape' });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_toggle_hud', { open: false });
    });
  });

  it('hydrates recent transcripts on mount and renders multi-line Skydive black caption bubble', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_hud_transcripts') {
        return [
          { id: 't-1:final', role: 'model', text: 'Я здесь — говорите как обычно', final: true, at: 1000 },
          {
            id: 't-2:final',
            role: 'model',
            text: 'Autopapa предложил из-за 16 тыс. авто и связи с рынком Рустави',
            final: true,
            at: 2000,
          },
        ];
      }
      return { state: 'listening' };
    });

    render(<LiveHud />);

    const caption = await screen.findByTestId('live-hud-caption');
    expect(caption.textContent).toContain('Я здесь — говорите как обычно');
    expect(caption.textContent).toContain('Autopapa предложил из-за 16 тыс. авто');
    expect(caption.style.background).toBe('rgb(0, 0, 0)');
    expect(caption.style.borderStyle).toBe('none');
    expect(screen.getByTestId('live-hud-pill').style.borderStyle).toBe('none');
  });

  it('auto-resizes native HUD window height between compact (112), caption (188+), and context menu (248)', async () => {
    render(<LiveHud />);
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_hud_resize', { height: 112 });
    });
    expect(listeners.has('live://transcript')).toBe(true);

    act(() => {
      listeners.get('live://transcript')?.({
        payload: { id: 'cap-1:final', role: 'model', text: 'Короткий ответ', final: true, at: 3000 },
      });
    });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_hud_resize', { height: 188 });
    });

    const root = screen.getByTestId('live-hud-root');
    fireEvent.contextMenu(root, { clientX: 80, clientY: 60 });
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_hud_resize', { height: 248 });
    });

    fireEvent.click(screen.getByTestId('live-hud-ctx-clear'));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('live_hud_clear_transcripts');
      expect(invokeMock).toHaveBeenLastCalledWith('live_hud_resize', { height: 112 });
    });
  });

  it('toggles voice replies from the HUD speaker control without touching the microphone', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://modes')).toBe(true));
    await waitFor(() => expect(screen.getByTestId('live-hud-reply-mode-btn').getAttribute('aria-pressed')).toBe('true'));
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
    });

    const speaker = screen.getByTestId('live-hud-reply-mode-btn');
    fireEvent.click(speaker);

    await waitFor(() => expect(screen.getByTestId('live-hud-reply-mode-btn').getAttribute('aria-pressed')).toBe('false'));
    expect(invokeMock).toHaveBeenCalledWith('live_modes_set', { replyMode: 'captions' });
    expect(screen.getByTestId('live-hud-reply-mode-btn').getAttribute('aria-label')).toBe('Озвучка выключена · ответы на экране');
    expect(invokeMock).not.toHaveBeenCalledWith('live_set_mic_muted', { muted: true });

    // Mic mute remains an independent control in the context menu.
    fireEvent.contextMenu(screen.getByTestId('live-hud-root'), { clientX: 80, clientY: 60 });
    fireEvent.click(screen.getByTestId('live-hud-ctx-mute'));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('live_set_mic_muted', { muted: true }));
  });

  it('shows an explicit resume action while paused and reports paused status', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_start') return { state: 'paused' };
      if (cmd === 'live_hud_transcripts' || cmd === 'live_tasks_list') return [];
      return { state: 'paused' };
    });
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://state')).toBe(true));
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'paused' } });
    });
    expect(screen.queryByTestId('live-hud-pause-btn')).toBeNull();
    expect(screen.getByTestId('live-hud-status-btn').textContent).toBe('Пауза');
    fireEvent.click(screen.getByTestId('live-hud-resume-btn'));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('live_resume'));
  });

  it('tracks live background tasks and jobs without losing icon when fast tools finish', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_hud_transcripts') return [];
      if (cmd === 'live_tasks_list') {
        return [
          {
            id: 'bg-1',
            kind: 'fs',
            title: 'Поиск логов Paseo',
            status: 'running',
          },
        ];
      }
      return { state: 'listening' };
    });

    render(<LiveHud />);

    // Hydrated background task immediately updates orb icon & pill headline
    await waitFor(() => {
      expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:read');
      expect(screen.getByTestId('live-hud-status-btn').textContent).toContain('Поиск логов Paseo');
    });

    // A short synchronous tool runs and finishes; background task must stay visible afterwards
    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-fast', name: 'web_search', args: { query: 'getpaseo/paseo' } },
      });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:web');

    act(() => {
      listeners.get('live://tool-done')?.({ payload: { id: 'call-fast', ok: true } });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:read');
    expect(screen.getByTestId('live-hud-status-btn').textContent).toContain('Поиск логов Paseo');

    // Second background job via live://job updates icon and shows (+1) badge
    act(() => {
      listeners.get('live://job')?.({
        payload: { id: 'job-paseo', kind: 'paseo', status: 'running', label: 'Агент Paseo' },
      });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('tool:agent');
    expect(screen.getByTestId('live-hud-status-btn').textContent).toContain('(+1)');

    // Completing both returns to listening microphone icon
    act(() => {
      listeners.get('live://job')?.({ payload: { id: 'job-paseo', kind: 'paseo', status: 'completed' } });
      listeners.get('live://task-updated')?.({ payload: { id: 'bg-1', kind: 'fs', title: 'Поиск логов Paseo', status: 'completed' } });
    });
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('recording');
  });

  it('shows inline confirm in the orb and resolves approve, reject, and alternatives', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://confirm')).toBe(true));

    act(() => {
      listeners.get('live://confirm')?.({
        payload: {
          id: 'confirm-1',
          kind: 'shell',
          command: 'rm -rf build',
          category: 'destructive',
          reason: 'Typing a risky command needs confirmation before it runs.',
          describe: 'rm -rf build',
          alternatives: ['reobserve', 'point', 'clarify'],
        },
      });
    });
    expect(screen.getByTestId('live-hud-confirm').textContent).toContain('rm -rf build');
    fireEvent.click(screen.getByTestId('live-hud-confirm-yes'));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('live_confirm', { id: 'confirm-1', approved: true }),
    );
    expect(screen.queryByTestId('live-hud-confirm')).toBeNull();

    invokeMock.mockClear();
    act(() => {
      listeners.get('live://confirm')?.({
        payload: { id: 'confirm-2', kind: 'destructive', describe: 'Delete file' },
      });
    });
    fireEvent.click(screen.getByTestId('live-hud-confirm-reobserve'));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('live_confirm', { id: 'confirm-2', approved: false }),
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('live_send_text', {
        text: expect.stringContaining('Сохрани все прежние ограничения пользователя'),
      }),
    );
  });

  it('resolves the inline confirm with Y/N keys', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://confirm')).toBe(true));
    act(() => {
      listeners.get('live://confirm')?.({ payload: { id: 'key-confirm', kind: 'shell', command: 'shutdown' } });
    });
    fireEvent.keyDown(screen.getByTestId('live-hud-root'), { key: 'y' });
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('live_confirm', { id: 'key-confirm', approved: true }),
    );
  });

  it('clears in-flight tempo_switch_voice immediately when live://voice-switched arrives', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://voice-switched')).toBe(true));

    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
      listeners.get('live://tool')?.({
        payload: { id: 'call-voice', name: 'tempo_switch_voice', args: { voice: 'Aoede' } },
      });
    });
    expect(screen.getByTestId('live-hud-status-btn').textContent).toContain('Aoede');

    // Even if tool-done is delayed or skipped on hot-swap, live://voice-switched clears the stuck pill immediately
    act(() => {
      listeners.get('live://voice-switched')?.({ payload: { voice: 'Aoede', prevVoice: 'Puck' } });
    });
    expect(screen.getByTestId('live-hud-status-btn').textContent).not.toContain('Aoede');
    expect(screen.getByTestId('live-hud-orb').getAttribute('data-state-icon')).toBe('recording');
  });

  it('does not mark an unrelated running tool done when voice switches', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://voice-switched')).toBe(true));
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
      listeners.get('live://tool')?.({ payload: { id: 'shell-1', name: 'os_shell', args: { command: 'npm run dev' } } });
      listeners.get('live://job')?.({ payload: { id: 'shell-1', kind: 'shell', status: 'running', message: 'pid 42' } });
    });
    act(() => {
      listeners.get('live://voice-switched')?.({ payload: { voice: 'Aoede', prevVoice: 'Puck' } });
    });
    expect(screen.getByTestId('live-hud-activity')?.getAttribute('data-status')).toBe('running');
    expect(screen.getByTestId('live-hud-activity-output')?.textContent).toContain('pid 42');
  });

  it('counts one server once across tool, ledger and process progress events', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://job')).toBe(true));
    act(() => {
      const id = 'server-a';
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
      listeners.get('live://tool')?.({ payload: { id, name: 'os_server', args: { action: 'start_server', project: 'demo', port: 4000 } } });
      listeners.get('live://task-updated')?.({ payload: { id, status: 'running', kind: 'shell' } });
      listeners.get('live://job')?.({ payload: { id, status: 'running', kind: 'shell', message: 'HTTP' } });
    });
    const text = screen.getByTestId('live-hud-status-btn').textContent;
    expect(text).toContain('localhost:4000');
    expect(text).not.toContain('(+1)');
    fireEvent.click(screen.getByTestId('live-hud-pause-btn'));
    expect(invokeMock).toHaveBeenCalledWith('live_pause');
  });

  it('merges live://job message progress into the matching tool row, ticks elapsed, and keeps the terminal tail', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://job')).toBe(true));
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
    });
    vi.useFakeTimers();

    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-shell', name: 'os_shell', args: { command: 'npm test' } },
      });
    });
    expect(screen.getByTestId('live-hud-activity')).toBeTruthy();
    expect(screen.getByTestId('live-hud-activity-label').textContent).toContain('npm test');
    expect(screen.getByTestId('live-hud-activity-elapsed').textContent).toBe('0:00');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('live-hud-activity-elapsed').textContent).toBe('0:01');

    act(() => {
      listeners.get('live://job')?.({
        payload: {
          id: 'call-shell',
          kind: 'shell',
          label: 'os_shell',
          status: 'running',
          message: 'строка 1\nстрока 2',
        },
      });
    });
    expect(screen.getAllByTestId('live-hud-activity-current')).toHaveLength(1);
    expect(screen.getByTestId('live-hud-activity-output').textContent).toContain('строка 2');
    expect(screen.queryAllByTestId('live-hud-activity-row')).toHaveLength(0);

    act(() => {
      listeners.get('live://tool-done')?.({ payload: { id: 'call-shell', ok: true } });
    });
    expect(screen.getByTestId('live-hud-activity').getAttribute('data-status')).toBe('done');
    expect(screen.getByTestId('live-hud-activity-output').textContent).toContain('строка 2');

    act(() => {
      listeners.get('live://job')?.({
        payload: {
          id: 'call-shell',
          kind: 'shell',
          label: 'os_shell',
          status: 'failed',
          message: 'exit 1: boom tail',
        },
      });
    });
    expect(screen.getByTestId('live-hud-activity').getAttribute('data-status')).toBe('error');
    expect(screen.getByTestId('live-hud-activity-output').textContent).toContain('boom tail');
    expect(screen.getAllByTestId('live-hud-activity-current')).toHaveLength(1);
  });

  it('keeps one row per job, retains terminal results as history, and is visible when a ledger exists without captions', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://job')).toBe(true));
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
    });

    act(() => {
      listeners.get('live://job')?.({
        payload: { id: 'run-1', kind: 'hermes', label: 'Hermes: поиск', status: 'running', message: 'Планирование…' },
      });
      listeners.get('live://job')?.({
        payload: { id: 'run-1', kind: 'hermes', label: 'Hermes: поиск', status: 'running', message: 'Шаг 2' },
      });
    });
    expect(screen.queryByTestId('live-hud-caption')).toBeNull();
    expect(screen.getAllByTestId('live-hud-activity-current')).toHaveLength(1);
    expect(screen.getByTestId('live-hud-activity-steps').textContent).toContain('Событий: 2');
    expect(screen.getByTestId('live-hud-activity-output').textContent).toContain('Шаг 2');

    act(() => {
      listeners.get('live://job')?.({
        payload: { id: 'run-1', kind: 'hermes', label: 'Hermes: поиск', status: 'completed', message: 'готово' },
      });
    });
    expect(screen.getByTestId('live-hud-activity').getAttribute('data-status')).toBe('done');

    act(() => {
      listeners.get('live://job')?.({
        payload: { id: 'run-2', kind: 'paseo', label: 'OMP', status: 'running' },
      });
    });
    expect(screen.getByTestId('live-hud-activity').getAttribute('data-status')).toBe('running');
    let rows = screen.getAllByTestId('live-hud-activity-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('data-status')).toBe('done');
    expect(rows[0].textContent).toContain('готово');

    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'idle' } });
    });
    expect(screen.getByTestId('live-hud-activity').getAttribute('data-status')).toBe('cancelled');
    rows = screen.getAllByTestId('live-hud-activity-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('data-status')).toBe('done');
  });

  it('correlates action-log by state and explicit id, never by a time window', async () => {
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://action-log')).toBe(true));
    act(() => {
      listeners.get('live://state')?.({ payload: { state: 'listening' } });
    });

    act(() => {
      listeners.get('live://tool')?.({
        payload: { id: 'call-click', name: 'os_click_element', args: { target: 'OK' } },
      });
      listeners.get('live://action-log')?.({
        payload: {
          id: 'call-click',
          atMs: Date.now(),
          kind: 'gui',
          label: 'Клик по элементу',
          detail: 'OK via uia',
          source: 'uia',
          durationMs: 42,
          ok: true,
        },
      });
    });
    expect(screen.getAllByTestId('live-hud-activity-current')).toHaveLength(1);
    expect(screen.getByTestId('live-hud-activity-output').textContent).toContain('OK via uia');

    act(() => {
      listeners.get('live://tool-done')?.({ payload: { id: 'call-click', ok: true } });
      listeners.get('live://action-log')?.({
        payload: {
          id: 'act-late',
          atMs: Date.now(),
          kind: 'gui',
          label: 'Клик по элементу',
          detail: 'OK',
          source: 'uia',
          durationMs: 42,
          ok: true,
        },
      });
      listeners.get('live://action-log')?.({
        payload: {
          id: 'act-late',
          atMs: Date.now(),
          kind: 'gui',
          label: 'Клик по элементу',
          detail: 'OK',
          source: 'uia',
          durationMs: 42,
          ok: true,
        },
      });
    });
    expect(screen.getAllByTestId('live-hud-activity-current')).toHaveLength(1);
    expect(screen.getByTestId('live-hud-activity-label').textContent).toContain('Клик по элементу');
    expect(screen.getByTestId('live-hud-activity-output').textContent).toContain('OK');
    const rows = screen.getAllByTestId('live-hud-activity-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('OK');
  });

  it('surfaces hydrated running tasks from the task ledger and folds task updates into the same row', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'live_tasks_list') {
        return [
          {
            id: 'run-9',
            kind: 'shell',
            title: 'npm run build',
            status: 'running',
            updatedAtMs: Date.now() - 3000,
          },
        ];
      }
      return { state: 'listening' };
    });
    render(<LiveHud />);
    await waitFor(() => expect(listeners.has('live://task-updated')).toBe(true));
    await waitFor(() => {
      expect(screen.getByTestId('live-hud-activity-label').textContent).toContain('npm run build');
    });

    act(() => {
      listeners.get('live://task-updated')?.({
        payload: {
          id: 'run-9',
          kind: 'shell',
          title: 'npm run build',
          status: 'completed',
          logs: [{ atMs: Date.now(), level: 'info', message: 'build ok tail' }],
        },
      });
    });
    expect(screen.getAllByTestId('live-hud-activity-current')).toHaveLength(1);
    expect(screen.getByTestId('live-hud-activity').getAttribute('data-status')).toBe('done');
    expect(screen.getByTestId('live-hud-activity-output').textContent).toContain('build ok tail');
  });
});
