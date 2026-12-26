import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LiveVoicePanel } from '../LiveVoicePanel';
import {
  LiveVoice,
  type LiveActionLogEvent,
  type LiveJob,
  type LiveStatus,
  type LiveToolCall,
  type LiveToolDoneEvent,
  type LiveTurn,
  type LiveTelemetrySnapshot,
} from '../../services/liveVoice';

vi.mock('../LiveModelPicker', () => ({
  LiveModelPicker: () => <div data-testid="mock-live-model-picker" />,
}));
vi.mock('../ReasoningModelPicker', () => ({
  ReasoningModelPicker: () => <div data-testid="mock-reasoning-picker" />,
}));
vi.mock('../LiveTasksDrawer', () => ({
  LiveTasksDrawer: () => null,
}));

describe('LiveVoicePanel inline tools & context window', () => {
  let onTranscript: ((t: LiveTurn) => void) | null = null;
  let onTool: ((c: LiveToolCall) => void) | null = null;
  let onToolDone: ((e: LiveToolDoneEvent) => void) | null = null;
  let onActionLog: ((e: LiveActionLogEvent) => void) | null = null;
  let onTelemetry: ((s: LiveTelemetrySnapshot) => void) | null = null;
  let onJob: ((j: LiveJob) => void) | null = null;
  let onStatus: ((s: LiveStatus) => void) | null = null;

  beforeEach(() => {
    onTranscript = null;
    onTool = null;
    onToolDone = null;
    onActionLog = null;
    onTelemetry = null;
    onJob = null;
    onStatus = null;
    localStorage.clear();

    vi.spyOn(LiveVoice, 'status').mockReturnValue({
      state: 'listening',
      model: 'gemini-4-live',
      vision: 'off',
      osArmed: true,
      awaitingArm: false,
      sinceMs: Date.now(),
      error: null,
    });
    vi.spyOn(LiveVoice, 'subscribe').mockImplementation((cb) => {
      onStatus = cb;
      return () => {};
    });
    vi.spyOn(LiveVoice, 'subscribeTranscript').mockImplementation((cb) => {
      onTranscript = cb;
      return () => {};
    });
    vi.spyOn(LiveVoice, 'subscribeTools').mockImplementation((cb) => {
      onTool = cb;
      return () => {};
    });
    vi.spyOn(LiveVoice, 'subscribeToolDone').mockImplementation((cb) => {
      onToolDone = cb;
      return () => {};
    });
    vi.spyOn(LiveVoice, 'subscribeActionLog').mockImplementation((cb) => {
      onActionLog = cb;
      return () => {};
    });
    vi.spyOn(LiveVoice, 'subscribeTelemetry').mockImplementation((cb) => {
      onTelemetry = cb;
      return () => {};
    });
    vi.spyOn(LiveVoice, 'subscribeCursor').mockReturnValue(() => {});
    vi.spyOn(LiveVoice, 'subscribeJobs').mockImplementation((cb) => {
      onJob = cb;
      return () => {};
    });
    vi.spyOn(LiveVoice, 'subscribeTakeover').mockReturnValue(() => {});
    vi.spyOn(LiveVoice, 'listMonitors').mockResolvedValue([]);
    vi.spyOn(LiveVoice, 'listModels').mockResolvedValue([
      { id: 'gemini-4-live', displayName: 'Gemini 4 Live', inputTokenLimit: 1_048_576 },
    ]);
    vi.spyOn(LiveVoice, 'telemetryGet').mockResolvedValue({
      framesSent: 0,
      framesSkippedDedup: 0,
      framesSkippedSpeechGate: 0,
      fastCommandsHit: 0,
      uiaHits: 0,
      ocrHits: 0,
      executorCalls: 0,
      memoryRecalls: 0,
      memoryRetains: 0,
      promptTokens: 235_000,
      responseTokens: 500,
      contextTokens: 235_000,
      peakContextTokens: 235_000,
      compressionCount: 0,
      contextWindowTokens: 1_048_576,
      estimatedSessionUsd: 0.01,
      estimatedSavedUsd: 0.02,
    });
    vi.spyOn(LiveVoice, 'setVolume').mockResolvedValue();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders tool calls inline inside chat history (never in top strip) and resolves gemini-4-live 1M window', async () => {
    render(<LiveVoicePanel />);

    // Top horizontal action ribbon must be gone
    expect(screen.queryByTestId('live-action-timeline')).toBeNull();

    // Feed a user turn, then a UIA/Message agent tool call + action log + done, then a model turn
    const t0 = Date.now();
    await act(async () => {
      onTranscript?.({ id: 'u1:final', role: 'user', text: 'Допиши пример в Message agent', final: true, at: t0 });
      onTool?.({
        id: 'call-1',
        name: 'os_fill_field',
        args: { target: 'Message agent...', text: 'Пример промптом' },
        backendHandled: true,
      });
      onActionLog?.({
        id: 'call-1',
        atMs: t0 + 150,
        kind: 'gui',
        label: 'Ввод в поле',
        detail: "'Message agent...' @ (450,910) via uia",
        source: 'uia',
        durationMs: 117,
        ok: true,
      });
      onToolDone?.({ id: 'call-1', ok: true });
      onTranscript?.({
        id: 'm1:final',
        role: 'model',
        text: 'Дописал пример в поле ввода.',
        final: true,
        at: t0 + 500,
      });
      onTelemetry?.({
        framesSent: 0,
        framesSkippedDedup: 0,
        framesSkippedSpeechGate: 0,
        fastCommandsHit: 0,
        uiaHits: 1,
        ocrHits: 0,
        executorCalls: 0,
        memoryRecalls: 0,
        memoryRetains: 0,
        promptTokens: 235_000,
        responseTokens: 500,
        contextTokens: 235_000,
        peakContextTokens: 235_000,
        compressionCount: 0,
        contextWindowTokens: 1_048_576,
        estimatedSessionUsd: 0.01,
        estimatedSavedUsd: 0.02,
      });
    });

    // Still no top strip!
    expect(screen.queryByTestId('live-action-timeline')).toBeNull();

    // Tool card lives INSIDE the chat transcript stream and merged cleanly (1 card, not duplicated!)
    const stream = screen.getByTestId('live-transcript-stream');
    const inlineTools = within(stream).getAllByTestId('live-inline-tool');
    expect(inlineTools).toHaveLength(1);
    expect(inlineTools[0].getAttribute('data-tool-status')).toBe('done');
    expect(inlineTools[0].textContent).toContain('UIA');
    expect(inlineTools[0].textContent).toContain('Message agent');
    expect(inlineTools[0].textContent).toContain('117ms');

    // Context meter accurately reflects 235k / 1.0M (~22%, normal), NOT bogus 100% 235k/128k!
    const meter = screen.getByTestId('live-context-meter');
    expect(meter.getAttribute('data-level')).toBe('normal');
    expect(screen.getByTestId('live-context-meter-percent').textContent).toBe('22%');
    expect(screen.getByTestId('live-context-meter-tokens').textContent).toBe('235k/1.0M');
  });

  it('merges live://job progress into the matching tool row by id, ticks elapsed, and keeps steps and terminal tail', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
    render(<LiveVoicePanel />);

    await act(async () => {
      onTool?.({ id: 'call-shell', name: 'os_shell', args: { command: 'dir' }, backendHandled: true });
      onJob?.({
        id: 'call-shell',
        kind: 'shell',
        label: 'os_shell',
        status: 'running',
        message: 'первая строка',
      });
    });

    const stream = screen.getByTestId('live-transcript-stream');
    expect(within(stream).getAllByTestId('live-inline-tool')).toHaveLength(1);
    expect(screen.getByTestId('live-inline-tool-progress').textContent).toContain('первая строка');
    expect(screen.getByTestId('live-inline-tool-elapsed').textContent).toBe('0:00');

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId('live-inline-tool-elapsed').textContent).toBe('0:02');

    await act(async () => {
      onJob?.({
        id: 'call-shell',
        kind: 'shell',
        label: 'os_shell',
        status: 'running',
        message: 'вторая строка',
      });
      onJob?.({
        id: 'call-shell',
        kind: 'shell',
        label: 'os_shell',
        status: 'failed',
        message: 'line1\nline2\nerror tail',
      });
      onToolDone?.({ id: 'call-shell', ok: false });
    });

    expect(within(stream).getAllByTestId('live-inline-tool')).toHaveLength(1);
    const card = within(stream).getByTestId('live-inline-tool');
    expect(card.getAttribute('data-tool-status')).toBe('error');
    expect(card.getAttribute('data-tool-source')).toBe('SHELL');
    expect(card.textContent).toContain('2.0s');

    fireEvent.click(within(card).getByRole('button'));
    expect(screen.getByTestId('live-inline-tool-steps').textContent).toContain('первая строка');
    expect(screen.getByTestId('live-inline-tool-steps').textContent).toContain('вторая строка');
    expect(screen.getByTestId('live-inline-tool-output').textContent).toContain('error tail');
  });

  it('shows job rows on their own id (Shell, not MCP) and retains completed jobs without duplicates', async () => {
    render(<LiveVoicePanel />);

    await act(async () => {
      onJob?.({
        id: 'sh-1',
        kind: 'shell',
        label: 'os_shell · npm test',
        status: 'running',
        message: 'collecting…',
      });
      onJob?.({
        id: 'sh-1',
        kind: 'shell',
        label: 'os_shell · npm test',
        status: 'completed',
        message: '12 passed\nlast line tail',
      });
    });

    const stream = screen.getByTestId('live-transcript-stream');
    const rows = within(stream).getAllByTestId('live-inline-tool');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('data-tool-status')).toBe('done');
    expect(rows[0].getAttribute('data-tool-source')).toBe('SHELL');
    expect(rows[0].textContent).toContain('os_shell · npm test');

    fireEvent.click(within(rows[0]).getByRole('button'));
    expect(screen.getByTestId('live-inline-tool-output').textContent).toContain('last line tail');
  });

  it('correlates action-log by state and id, never by a time window', async () => {
    render(<LiveVoicePanel />);
    const base = Date.now();

    await act(async () => {
      onTool?.({ id: 'call-uia', name: 'os_fill_field', args: { target: 'Email', text: 'a@b.c' }, backendHandled: true });
      onActionLog?.({
        id: 'call-uia',
        atMs: base,
        kind: 'gui',
        label: 'Ввод в поле',
        detail: 'Email via uia',
        source: 'uia',
        durationMs: 90,
        ok: true,
      });
    });
    let rows = within(screen.getByTestId('live-transcript-stream')).getAllByTestId('live-inline-tool');
    expect(rows).toHaveLength(1);

    await act(async () => {
      onToolDone?.({ id: 'call-uia', ok: true });
      onActionLog?.({
        id: 'act-late',
        atMs: base,
        kind: 'memory',
        label: 'Hindsight Retain',
        detail: 'saved fact',
        source: 'memory',
        durationMs: 15,
        ok: true,
      });
      onActionLog?.({
        id: 'act-late',
        atMs: base,
        kind: 'memory',
        label: 'Hindsight Retain',
        detail: 'saved fact',
        source: 'memory',
        durationMs: 15,
        ok: true,
      });
    });

    rows = within(screen.getByTestId('live-transcript-stream')).getAllByTestId('live-inline-tool');
    expect(rows).toHaveLength(2);
    const uia = rows.find((row) => row.getAttribute('data-tool-source') === 'UIA');
    const memory = rows.find((row) => row.getAttribute('data-tool-source') === 'MEMORY');
    expect(uia?.getAttribute('data-tool-status')).toBe('done');
    expect(uia?.textContent).toContain('90ms');
    expect(memory?.textContent).toContain('Hindsight Retain');
    expect(memory?.textContent).toContain('15ms');
  });

  it('marks running activity stopped when the session ends and keeps finished rows visible', async () => {
    render(<LiveVoicePanel />);

    await act(async () => {
      onJob?.({
        id: 'run-1',
        kind: 'hermes',
        label: 'Hermes: поиск',
        status: 'running',
        message: 'Планирование…',
      });
      onJob?.({
        id: 'run-2',
        kind: 'hermes',
        label: 'Hermes: сбор',
        status: 'completed',
        message: 'готово',
      });
    });

    const stream = screen.getByTestId('live-transcript-stream');
    expect(within(stream).getAllByTestId('live-inline-tool')).toHaveLength(2);

    await act(async () => {
      onStatus?.({
        state: 'idle',
        model: 'gemini-4-live',
        vision: 'off',
        osArmed: false,
        awaitingArm: false,
        sinceMs: null,
        error: null,
      });
    });

    const rows = within(stream).getAllByTestId('live-inline-tool');
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute('data-tool-status')).toBe('cancelled');
    expect(rows[1].getAttribute('data-tool-status')).toBe('done');
  });
});
