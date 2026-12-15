import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { AgentTaskRecord } from '../liveTasks';

const mockInvoke = vi.fn();
const mockListen = vi.fn();
let eventHandler: ((event: { payload: unknown }) => void) | null = null;
const unlistenFn = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));
vi.mock('../platform', () => ({
  isTauri: () => true,
}));

// In-memory stand-in for the SQLite commands the real tasks/settings services
// issue, so mirroring is exercised through the actual To-Do store code.
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let genCounter: number;
let liveList: () => unknown;
let clearFinishedResult: AgentTaskRecord[];

function rec(patch: Partial<AgentTaskRecord> & { id: string }): AgentTaskRecord {
  return {
    kind: 'shell',
    title: `Задача ${patch.id}`,
    status: 'running',
    dependsOn: [],
    requiresApproval: false,
    rollbackAvailable: false,
    cancellable: true,
    createdAtMs: 100,
    updatedAtMs: 100,
    logs: [],
    ...patch,
  };
}

function dbRows(table: string): Row[] {
  return tables[table] ?? [];
}

beforeEach(() => {
  vi.resetModules();
  mockInvoke.mockReset();
  mockListen.mockReset();
  unlistenFn.mockClear();
  eventHandler = null;
  tables = { tasks: [], lists: [] };
  genCounter = 0;
  clearFinishedResult = [];
  liveList = () => [];

  mockListen.mockImplementation(async (_name: string, handler: (e: { payload: unknown }) => void) => {
    eventHandler = handler;
    return unlistenFn;
  });

  mockInvoke.mockImplementation(async (cmd: string, args?: Row) => {
    switch (cmd) {
      case 'live_tasks_list':
        return liveList();
      case 'live_tasks_clear_finished':
        return clearFinishedResult;
      case 'live_task_approve':
      case 'live_task_cancel':
      case 'live_task_rollback':
        return undefined;
      case 'db_list':
        return dbRows(args!.table as string).map((r) => ({ ...r }));
      case 'db_insert': {
        const row: Row = {
          ...(args!.row as Row),
          id: (args!.row as Row).id ?? `gen-${++genCounter}`,
          updated_at: new Date().toISOString(),
          deleted_at: null,
        };
        (tables[args!.table as string] ??= []).push(row);
        return { ...row };
      }
      case 'db_get': {
        const row = dbRows(args!.table as string).find((r) => r.id === args!.id);
        return row ? { ...row } : null;
      }
      case 'db_update': {
        const row = dbRows(args!.table as string).find((r) => r.id === args!.id);
        if (!row) throw new Error(`no row ${String(args!.id)}`);
        Object.assign(row, args!.patch, { updated_at: new Date().toISOString() });
        return { ...row };
      }
      case 'db_reindex':
        return 1;
      default:
        return undefined;
    }
  });
});

async function load() {
  return import('../liveTasks');
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function fire(payload: AgentTaskRecord): void {
  act(() => {
    eventHandler!({ payload });
  });
}

describe('liveTasks subscription', () => {
  it('initial list race: events arriving before live_tasks_list resolves win, nothing duplicates', async () => {
    const listGate = Promise.withResolvers<AgentTaskRecord[]>();
    liveList = () => listGate.promise;
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();
    expect(eventHandler).not.toBeNull();

    fire(rec({ id: 't1', status: 'completed', updatedAtMs: 200 }));
    fire(rec({ id: 't3', status: 'running', updatedAtMs: 150 }));

    await act(async () => {
      listGate.resolve([rec({ id: 't1', status: 'running', updatedAtMs: 100 }), rec({ id: 't2' })]);
      await Promise.resolve();
    });

    expect(result.current.tasks.map((t) => t.id)).toEqual(['t1', 't2', 't3']);
    expect(result.current.tasks[0].status).toBe('completed');
    expect(result.current.error).toBeNull();
  });

  it('applies live updates in place and ignores stale (older updatedAtMs) events', async () => {
    liveList = () => [rec({ id: 't1', updatedAtMs: 100 })];
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();

    fire(rec({ id: 't1', status: 'blocked', updatedAtMs: 300 }));
    expect(result.current.tasks).toHaveLength(1);
    expect(result.current.tasks[0].status).toBe('blocked');

    fire(rec({ id: 't1', status: 'failed', updatedAtMs: 200 }));
    expect(result.current.tasks[0].status).toBe('blocked');

    fire(rec({ id: 't1', status: 'completed', updatedAtMs: 400 }));
    expect(result.current.tasks).toHaveLength(1);
    expect(result.current.tasks[0].status).toBe('completed');
  });

  it('one shared Tauri listener for many hooks; unmounting one keeps updates flowing', async () => {
    liveList = () => [rec({ id: 't1' })];
    const { useLiveTasks } = await load();
    const a = renderHook(useLiveTasks);
    const b = renderHook(useLiveTasks);
    await flush();

    expect(mockListen).toHaveBeenCalledTimes(1);
    expect(mockListen).toHaveBeenCalledWith('live://task-updated', expect.any(Function));

    a.unmount();
    fire(rec({ id: 't1', status: 'cancelled', updatedAtMs: 500 }));
    expect(b.result.current.tasks[0].status).toBe('cancelled');
  });

  it('older backend without live_tasks_list: no ledger error, jobs fallback stays available (hasLedger false)', async () => {
    liveList = () => {
      throw new Error('Command live_tasks_list not found');
    };
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();

    // A later event proves the initial load finished (initialLoaded) and is applied.
    await vi.waitFor(() => expect(eventHandler).not.toBeNull());
    fire(rec({ id: 't1', status: 'running', updatedAtMs: 500 }));
    await vi.waitFor(() => expect(result.current.tasks).toHaveLength(1));
    expect(result.current.error).toBeNull();
    expect(result.current.hasLedger).toBe(false);
  });

  it('unrelated initial-list errors are preserved, not swallowed as missing command', async () => {
    liveList = () => {
      throw new Error('database is locked');
    };
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();

    await vi.waitFor(() => expect(result.current.error).toContain('database is locked'));
    expect(result.current.hasLedger).toBe(false);
    expect(result.current.tasks).toEqual([]);
  });

  it('actions call IPC with {taskId} only, and clearFinished applies the returned records', async () => {
    liveList = () => [rec({ id: 't1' }), rec({ id: 't2' })];
    clearFinishedResult = [rec({ id: 't2', status: 'running', updatedAtMs: 900 })];
    const { useLiveTasks, approveLiveTask, cancelLiveTask, rollbackLiveTask, clearFinishedLiveTasks } =
      await load();
    const { result } = renderHook(useLiveTasks);
    await flush();

    await act(async () => {
      await approveLiveTask('t1');
      await cancelLiveTask('t1');
      await rollbackLiveTask('t1');
    });
    expect(mockInvoke).toHaveBeenCalledWith('live_task_approve', { taskId: 't1' });
    expect(mockInvoke).toHaveBeenCalledWith('live_task_cancel', { taskId: 't1' });
    expect(mockInvoke).toHaveBeenCalledWith('live_task_rollback', { taskId: 't1' });

    await act(async () => {
      await clearFinishedLiveTasks();
    });
    expect(result.current.tasks.map((t) => t.id)).toEqual(['t2']);
  });
});

describe('liveTasks mirror into the Агент list', () => {
  const secret = rec({
    id: 't1',
    title: 'Собрать отчёт',
    status: 'running',
    detail: 'deploy --token=hunter2',
    toolName: 'run_shell',
    checkpointId: 'chk-1',
    logs: [{ atMs: 1, level: 'info', message: 'token=hunter2' }],
  });

  it('opt-in mirrors once per task, follows status, and never copies detail/logs/tool', async () => {
    liveList = () => [secret];
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();
    expect(dbRows('tasks')).toHaveLength(0);

    act(() => result.current.setMirror(true));
    await vi.waitFor(() => expect(dbRows('tasks')).toHaveLength(1));

    const [mirrored] = dbRows('tasks');
    expect(mirrored.id).toBe('live-task-t1');
    expect(mirrored.title).toBe('Собрать отчёт');
    expect(String(mirrored.note)).toContain('running');
    const agentList = dbRows('lists').find((l) => l.name === 'Агент');
    expect(agentList).toBeDefined();
    expect(mirrored.list_id).toBe(agentList!.id);
    const serialized = JSON.stringify(mirrored);
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain('chk-1');
    expect(serialized).not.toContain('run_shell');

    fire({ ...secret, status: 'completed', updatedAtMs: 200 });
    fire({ ...secret, status: 'completed', updatedAtMs: 200 });
    await vi.waitFor(() => {
      expect(dbRows('tasks')).toHaveLength(1);
      expect(dbRows('tasks')[0].status).toBe('done');
      expect(String(dbRows('tasks')[0].note)).toContain('completed');
    });
  });

  it('opt-out stops mirroring and deletes nothing already mirrored', async () => {
    liveList = () => [secret];
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();

    fire({ ...secret, status: 'blocked', updatedAtMs: 200 });
    await flush();
    expect(dbRows('tasks')).toHaveLength(0);
    expect(dbRows('lists')).toHaveLength(0);

    act(() => result.current.setMirror(true));
    await vi.waitFor(() => expect(dbRows('tasks')).toHaveLength(1));

    act(() => result.current.setMirror(false));
    expect(result.current.mirror).toBe(false);
    fire({ ...secret, status: 'completed', updatedAtMs: 300 });
    await flush();

    expect(dbRows('tasks')).toHaveLength(1);
    expect(String(dbRows('tasks')[0].note)).toContain('blocked');
  });

  it('does not clobber a title the user edited on the mirrored task', async () => {
    liveList = () => [secret];
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();
    act(() => result.current.setMirror(true));
    await vi.waitFor(() => expect(dbRows('tasks')).toHaveLength(1));

    dbRows('tasks')[0].title = 'Моя правка';
    fire({ ...secret, title: 'Другое название', status: 'completed', updatedAtMs: 200 });
    await vi.waitFor(() => expect(dbRows('tasks')[0].status).toBe('done'));

    expect(dbRows('tasks')[0].title).toBe('Моя правка');
    expect(dbRows('tasks')).toHaveLength(1);
  });
});
