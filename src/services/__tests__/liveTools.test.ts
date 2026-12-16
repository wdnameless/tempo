// src/services/__tests__/liveTools.test.ts

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as coreApi from '@tauri-apps/api/core';
import * as eventApi from '@tauri-apps/api/event';
import {
  handleLiveToolCall,
  installLiveToolHost,
  readTempoContext,
  setCurrentScreen,
  registerLiveToolHandler,
  unregisterLiveToolHandler,
  type LiveToolCall,
} from '../liveTools';
import { AICompilerService } from '../aiCompiler';
import { AIGateway } from '../aiGateway';
import { applyAlarmDrafts } from '../alarmIntents';
import { listAlarms, computeLocalAlarmPreview, type Alarm } from '../alarms';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}));

vi.mock('../platform', () => ({
  isTauri: vi.fn(() => true),
}));

vi.mock('../aiGateway', () => ({
  AIGateway: {
    hasKey: vi.fn(async () => false),
  },
}));

vi.mock('../alarmIntents', () => ({
  applyAlarmDrafts: vi.fn(async (drafts: Array<{ label?: string; time: string; repeat: string }>) =>
    drafts.map((d, idx) => ({
      ...d,
      id: `created_alarm_${idx}`,
      enabled: true,
      sound: 'gentle',
    })),
  ),
}));

vi.mock('../alarms', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    listAlarms: vi.fn(async () => []),
    computeLocalAlarmPreview: vi.fn(),
  };
});

interface InvokeRecord {
  cmd: string;
  args: unknown;
}

interface ToolResultArgs {
  id: string;
  result: Record<string, unknown>;
}

function isToolResultArgs(args: unknown): args is ToolResultArgs {
  return typeof args === 'object' && args !== null && 'id' in args && 'result' in args;
}

describe('liveTools service', () => {
  let invokeCalls: InvokeRecord[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    invokeCalls = [];
    setCurrentScreen(null);
    // Dynamic handlers persist module-wide: a leaked registration would make
    // the fallback test pass for the wrong reason (or fail spuriously).
    unregisterLiveToolHandler('notes_search');
    unregisterLiveToolHandler('boom_tool');

    vi.mocked(coreApi.invoke).mockImplementation(async (cmd, args) => {
      invokeCalls.push({ cmd, args });
      if (cmd === 'timer_get_state') {
        return {
          running: true,
          remaining_secs: 600,
          phase: 'focus',
        };
      }
      return undefined;
    });
  });

  it('safe tempo_command never calls confirm', async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    const onOutcome = vi.fn();

    vi.spyOn(AICompilerService, 'executeAction').mockResolvedValueOnce({
      action: 'create_task',
      explanation: 'Задача «купить молоко» добавлена.',
    });

    const call: LiveToolCall = {
      id: 'call_safe_1',
      name: 'tempo_command',
      args: { command: 'создай задачу купить молоко' },
    };

    await handleLiveToolCall(call, { confirm, onOutcome });

    expect(confirm).not.toHaveBeenCalled();
    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'call_safe_1',
      result: expect.objectContaining({
        ok: true,
        explanation: 'Задача «купить молоко» добавлена.',
      }),
    });
    expect(onOutcome).toHaveBeenCalledTimes(1);
  });

  it('delete_alarms calls confirm and returns declined when refused', async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    const onOutcome = vi.fn();
    const executeSpy = vi.spyOn(AICompilerService, 'executeAction');

    const call: LiveToolCall = {
      id: 'call_danger_1',
      name: 'tempo_command',
      args: { command: 'удали все будильники' },
    };

    await handleLiveToolCall(call, { confirm, onOutcome });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'delete_alarms',
        confirmClass: 'danger',
      }),
    );
    expect(executeSpy).not.toHaveBeenCalled();

    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'call_danger_1',
      result: expect.objectContaining({
        ok: false,
        error: 'declined',
      }),
    });
    expect(onOutcome).not.toHaveBeenCalled();
  });

  it('unknown text returns an honest failure', async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    vi.mocked(AIGateway.hasKey).mockResolvedValueOnce(false);

    const call: LiveToolCall = {
      id: 'call_unknown_1',
      name: 'tempo_command',
      args: { command: 'qwerty xyz 98765' },
    };

    await handleLiveToolCall(call, { confirm });

    expect(confirm).not.toHaveBeenCalled();
    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'call_unknown_1',
      result: expect.objectContaining({
        ok: false,
        error: 'unrecognised',
      }),
    });
  });

  it('tempo_context with a dead timer returns timer: null', async () => {
    vi.mocked(coreApi.invoke).mockImplementation(async (cmd, args) => {
      invokeCalls.push({ cmd, args });
      if (cmd === 'timer_get_state') {
        throw new Error('Dead backend timer process');
      }
      return undefined;
    });

    const call: LiveToolCall = {
      id: 'call_ctx_1',
      name: 'tempo_context',
      args: {},
    };

    await handleLiveToolCall(call, { confirm: vi.fn() });

    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'call_ctx_1',
      result: expect.objectContaining({
        ok: true,
        timer: null,
      }),
    });
  });

  it('every tool call produces exactly one live_tool_result invocation', async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    vi.spyOn(AICompilerService, 'executeAction').mockResolvedValue({
      action: 'create_task',
      explanation: 'Готово',
    });

    const calls: LiveToolCall[] = [
      { id: 'batch_1', name: 'tempo_context', args: {} },
      { id: 'batch_2', name: 'tempo_command', args: { command: 'создай задачу помыть посуду' } },
      { id: 'batch_3', name: 'tempo_command', args: { command: 'удали все будильники' } },
      { id: 'batch_4', name: 'tempo_command', args: { command: 'абракадабра нераспознано' } },
      { id: 'batch_5', name: 'tempo_command', args: { command: 'поставь будильник на 08:00' } },
    ];

    for (const call of calls) {
      await handleLiveToolCall(call, { confirm });
    }

    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(5);

    const answeredIds: string[] = [];
    for (const r of results) {
      if (isToolResultArgs(r.args)) {
        answeredIds.push(r.args.id);
      }
    }
    expect(answeredIds).toEqual(['batch_1', 'batch_2', 'batch_3', 'batch_4', 'batch_5']);
  });

  it('create_alarms uses applyAlarmDrafts and reports written times', async () => {
    const confirm = vi.fn().mockResolvedValue(true);

    const call: LiveToolCall = {
      id: 'call_alarm_1',
      name: 'tempo_command',
      args: { command: 'поставь будильник на 07:30' },
    };

    await handleLiveToolCall(call, { confirm });
    expect(applyAlarmDrafts).toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();

    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'call_alarm_1',
      result: expect.objectContaining({
        ok: true,
        result: expect.objectContaining({
          times: expect.arrayContaining(['07:30']),
        }),
      }),
    });
  });

  it('os_* actions are ignored by the webview host (answered by Rust)', async () => {
    const confirm = vi.fn();

    const osCalls: LiveToolCall[] = [
      { id: 'os_1', name: 'os_launch_app', args: { name: 'calc' } },
      { id: 'os_2', name: 'os_focus_window', args: { title: 'Terminal' } },
      { id: 'os_3', name: 'os_type_text', args: { text: 'hello' } },
    ];

    for (const call of osCalls) {
      await handleLiveToolCall(call, { confirm });
    }

    expect(confirm).not.toHaveBeenCalled();
    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(0);
  });

  it('readTempoContext reports screen from setCurrentScreen and nearest alarm', async () => {
    setCurrentScreen('dashboard');

    const fakeAlarm: Alarm = {
      id: 'alarm_test_1',
      label: 'Утренний подъем',
      time: '07:00',
      repeat: 'daily',
      days: [1, 2, 3, 4, 5],
      enabled: true,
      sound: 'gentle',
    };

    vi.mocked(listAlarms).mockResolvedValueOnce([fakeAlarm]);
    // Дата срабатывания — всегда завтра в 07:00 относительно Date.now():
    // захардкоженный '2026-10-26' ушёл в прошлое и фильтр `firingTime > now`
    // в readTempoContext начал возвращать null (date-бомба).
    const future = new Date(Date.now() + 24 * 3600 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const nextStr = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}T07:00:00`;
    vi.mocked(computeLocalAlarmPreview).mockReturnValueOnce({
      id: 'alarm_test_1',
      next: [nextStr],
      disabled: false,
    });

    const ctx = await readTempoContext();

    expect(ctx.screen).toBe('dashboard');
    expect(ctx.nextAlarm).toEqual({
      label: 'Утренний подъем',
      at: '07:00',
    });
    expect(ctx.timer).toEqual({
      running: true,
      remainingSec: 600,
      label: 'focus',
    });
  });

  it('installLiveToolHost registers live://tool and unsubscribes cleanly', async () => {
    let capturedHandler: ((e: { payload: LiveToolCall }) => Promise<void> | void) | null = null;
    const unlistenMock = vi.fn();

    vi.mocked(eventApi.listen).mockImplementation(async (eventName, handler) => {
      if (eventName === 'live://tool') {
        capturedHandler = handler as (e: { payload: LiveToolCall }) => Promise<void> | void;
      }
      return unlistenMock;
    });

    const confirm = vi.fn().mockResolvedValue(true);
    const unsub = installLiveToolHost({ confirm });

    // Wait microtask for listen promise
    await Promise.resolve();

    expect(capturedHandler).toBeDefined();

    // Trigger tool call via event
    await capturedHandler!({
      payload: { id: 'evt_1', name: 'tempo_context', args: {} },
    });
    const resultsBefore = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(resultsBefore.length).toBe(1);

    // Unsubscribe
    unsub();
    expect(unlistenMock).toHaveBeenCalledTimes(1);

    // After unsubscribe, further events are ignored
    await capturedHandler!({
      payload: { id: 'evt_2', name: 'tempo_context', args: {} },
    });

    const resultsAfter = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(resultsAfter.length).toBe(1);
  });

  it('dynamic handler answers before the unrecognised fallback', async () => {
    registerLiveToolHandler('notes_search', async (args) => ({ hits: [args['q']] }));
    const confirm = vi.fn();
    await handleLiveToolCall(
      { id: 'dyn_1', name: 'notes_search', args: { q: 'rent' } },
      { confirm },
    );
    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'dyn_1',
      result: expect.objectContaining({ ok: true, result: { hits: ['rent'] } }),
    });
    unregisterLiveToolHandler('notes_search');
  });

  it('unregistered dynamic tool falls back to unrecognised', async () => {
    const confirm = vi.fn();
    await handleLiveToolCall(
      { id: 'dyn_2', name: 'notes_search', args: {} },
      { confirm },
    );
    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'dyn_2',
      result: expect.objectContaining({ ok: false, error: 'unrecognised' }),
    });
  });

  it('throwing dynamic handler reports error, not crash', async () => {
    registerLiveToolHandler('boom_tool', async () => {
      throw new Error('kaput');
    });
    const confirm = vi.fn();
    await handleLiveToolCall({ id: 'dyn_3', name: 'boom_tool', args: {} }, { confirm });
    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(1);
    expect(results[0].args).toEqual({
      id: 'dyn_3',
      result: expect.objectContaining({ ok: false, error: 'kaput' }),
    });
    unregisterLiveToolHandler('boom_tool');
  });

  it('ignores backendHandled live://tool notifications without replying', async () => {
    const confirm = vi.fn();
    await handleLiveToolCall(
      { id: 'be_1', name: 'web_search', args: { query: 'test' }, backendHandled: true },
      { confirm },
    );
    await handleLiveToolCall(
      { id: 'be_2', name: 'mcp__obsidian__search', args: { query: 'note' }, backendHandled: true },
      { confirm },
    );
    expect(confirm).not.toHaveBeenCalled();
    const results = invokeCalls.filter((c) => c.cmd === 'live_tool_result');
    expect(results).toHaveLength(0);
  });
});
