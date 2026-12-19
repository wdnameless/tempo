import { act, render, screen, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LiveVoicePanel } from '../LiveVoicePanel';
import {
  LiveVoice,
  type LiveActionLogEvent,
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

  beforeEach(() => {
    onTranscript = null;
    onTool = null;
    onToolDone = null;
    onActionLog = null;
    onTelemetry = null;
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
    vi.spyOn(LiveVoice, 'subscribe').mockReturnValue(() => {});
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
    vi.spyOn(LiveVoice, 'subscribeJobs').mockReturnValue(() => {});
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
        id: 'act-1',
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
});
