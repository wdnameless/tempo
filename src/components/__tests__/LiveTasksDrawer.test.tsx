import React, { useEffect, useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LiveTasksDrawer, LIVE_TASK_CONFIRM_SETTLED_EVENT } from '../LiveTasksDrawer';
import type { AgentTaskRecord } from '../../services/liveTasks';

const hookMock = vi.hoisted(() => ({
  state: {
    tasks: [] as AgentTaskRecord[],
    mirror: false,
    error: null as string | null,
  },
  setMirror: vi.fn(),
  approveLiveTask: vi.fn(async () => {}),
  cancelLiveTask: vi.fn(async () => {}),
  rollbackLiveTask: vi.fn(async () => {}),
  clearFinishedLiveTasks: vi.fn(async () => {}),
}));

vi.mock('../../services/liveTasks', () => ({
  useLiveTasks: () => ({
    tasks: hookMock.state.tasks,
    mirror: hookMock.state.mirror,
    error: hookMock.state.error,
    setMirror: hookMock.setMirror,
  }),
  approveLiveTask: hookMock.approveLiveTask,
  cancelLiveTask: hookMock.cancelLiveTask,
  rollbackLiveTask: hookMock.rollbackLiveTask,
  clearFinishedLiveTasks: hookMock.clearFinishedLiveTasks,
}));

function makeTask(overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id: 't1',
    dependsOn: [],
    kind: 'shell',
    title: 'Задача',
    status: 'running',
    requiresApproval: false,
    rollbackAvailable: false,
    cancellable: false,
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_100,
    logs: [],
    ...overrides,
  };
}

/** Minimal confirm-card stand-in: stays until its confirmId settles. */
const ConfirmHarness: React.FC<{ confirmIds: string[] }> = ({ confirmIds }) => {
  const [settled, setSettled] = useState<string[]>([]);
  useEffect(() => {
    const onSettled = (e: Event) => {
      const detail = (e as CustomEvent<{ confirmId: string }>).detail;
      if (detail?.confirmId) setSettled((prev) => [...prev, detail.confirmId]);
    };
    window.addEventListener(LIVE_TASK_CONFIRM_SETTLED_EVENT, onSettled);
    return () => window.removeEventListener(LIVE_TASK_CONFIRM_SETTLED_EVENT, onSettled);
  }, []);
  return (
    <div>
      {confirmIds
        .filter((cid) => !settled.includes(cid))
        .map((cid) => (
          <div key={cid} data-testid={`confirm-card-${cid}`}>
            Карточка {cid}
          </div>
        ))}
    </div>
  );
};

describe('LiveTasksDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hookMock.state.tasks = [];
    hookMock.state.mirror = false;
    hookMock.state.error = null;
  });

  it('renders tasks with Russian statuses including blocked and pending approval', () => {
    hookMock.state.tasks = [
      makeTask({ id: 'a', title: 'Сборка', status: 'running' }),
      makeTask({ id: 'b', title: 'Тесты', status: 'blocked', dependsOn: ['a'] }),
      makeTask({ id: 'c', title: 'Публикация', status: 'pending_approval', confirmId: 'conf-1' }),
    ];
    render(<LiveTasksDrawer />);

    expect(screen.getByTestId('live-task-status-a').textContent).toBe('Выполняется');
    expect(screen.getByTestId('live-task-status-b').textContent).toBe('Заблокирована');
    expect(screen.getByTestId('live-task-status-c').textContent).toBe('Ожидает подтверждения');
    expect(screen.getByTestId('live-task-a').textContent).toContain('Сборка');
  });

  it('shows an activity icon per task kind and a skill icon for skill runs', () => {
    hookMock.state.tasks = [
      makeTask({ id: 'a', kind: 'shell', toolName: 'os_shell' }),
      makeTask({ id: 'b', kind: 'mcp', toolName: 'mcp__obsidian__search' }),
      makeTask({ id: 'c', kind: 'self_config', toolName: 'tempo_skill_run' }),
      makeTask({ id: 'd', kind: 'hermes', toolName: 'hermes_dispatch' }),
    ];
    render(<LiveTasksDrawer />);
    const icons = screen.getAllByTestId('live-task-kind-icon');
    expect(icons.map((el) => el.getAttribute('data-icon'))).toEqual(['shell', 'mcp', 'skill', 'hermes']);
  });

  it('shows dependencies by task names in expanded details, not ids', () => {
    hookMock.state.tasks = [
      makeTask({ id: 'a', title: 'Сборка проекта', status: 'completed' }),
      makeTask({ id: 'b', title: 'Запуск тестов', status: 'blocked', dependsOn: ['a'] }),
      makeTask({ id: 'c', title: 'Публикация', status: 'blocked', dependsOn: ['b', 'missing-id'] }),
    ];
    render(<LiveTasksDrawer />);

    expect(screen.queryByTestId('live-task-edge-b')).toBeNull();
    expect(screen.getByTestId('live-task-b').textContent).not.toContain('После:');

    fireEvent.click(screen.getByTestId('live-task-details-b'));
    expect(screen.getByTestId('live-task-detail-b').textContent).toContain('После: Сборка проекта');

    fireEvent.click(screen.getByTestId('live-task-details-c'));
    const detailC = screen.getByTestId('live-task-detail-c').textContent ?? '';
    expect(detailC).toContain('Запуск тестов');
    expect(detailC).toContain('missing-id');
  });

  it('renders compact rows: completed strikethrough, active dot, upcoming circle, and real-count chips', () => {
    hookMock.state.tasks = [
      makeTask({ id: 'done', title: 'Готово', status: 'completed' }),
      makeTask({ id: 'run', title: 'Работает', status: 'running', kind: 'subagent' }),
      makeTask({ id: 'next', title: 'Далее', status: 'blocked' }),
    ];
    render(<LiveTasksDrawer />);

    const doneTitle = screen.getByTestId('live-task-done').querySelector('span.flex-1');
    expect(doneTitle?.className).toContain('line-through');
    expect(screen.getByTestId('live-task-done').querySelector('[data-icon="completed"]')).toBeTruthy();
    expect(screen.getByTestId('live-task-run').querySelector('[data-icon="running"]')).toBeTruthy();
    expect(screen.getByTestId('live-task-next').querySelector('[data-icon="upcoming"]')).toBeTruthy();

    expect(screen.getByTestId('live-tasks-progress').textContent).toContain('1/3');
    expect(screen.getByTestId('live-tasks-subagent-count').textContent).toContain('1');
  });

  it('hides the subagent chip when there are no subagents and hides an empty list entirely', () => {
    hookMock.state.tasks = [makeTask({ id: 'run', status: 'running' })];
    const { unmount } = render(<LiveTasksDrawer />);
    expect(screen.queryByTestId('live-tasks-subagent-count')).toBeNull();
    unmount();

    hookMock.state.tasks = [];
    const { container } = render(<LiveTasksDrawer />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('live-tasks-drawer')).toBeNull();
  });

  it('approves only pending tasks and calls the service with the task id', async () => {
    hookMock.state.tasks = [
      makeTask({ id: 'p', title: 'Ожидающая', status: 'pending_approval', requiresApproval: true }),
      makeTask({ id: 'r', title: 'Работает', status: 'running' }),
    ];
    render(<LiveTasksDrawer />);

    expect(screen.getByTestId('live-task-approve-p')).toBeTruthy();
    expect(screen.queryByTestId('live-task-approve-r')).toBeNull();

    fireEvent.click(screen.getByTestId('live-task-approve-p'));
    expect(await screen.findByTestId('live-task-status-p')).toBeTruthy();
    expect(hookMock.approveLiveTask).toHaveBeenCalledWith('p');
    expect(hookMock.approveLiveTask).toHaveBeenCalledTimes(1);
  });

  it('shows approve errors instead of swallowing them', async () => {
    hookMock.approveLiveTask.mockRejectedValueOnce(new Error('unknown_task'));
    hookMock.state.tasks = [
      makeTask({ id: 'p', title: 'Ожидающая', status: 'pending_approval', requiresApproval: true }),
    ];
    render(<LiveTasksDrawer />);

    fireEvent.click(screen.getByTestId('live-task-approve-p'));
    const alert = await screen.findByTestId('live-task-action-error');
    expect(alert.textContent).toContain('unknown_task');
    expect(screen.getByTestId('live-task-status-p').textContent).toBe('Ожидает подтверждения');
  });

  it('cancels only cancellable tasks and rolls back only when available', async () => {
    hookMock.state.tasks = [
      makeTask({ id: 'x', title: 'Отменяемая', status: 'running', cancellable: true, rollbackAvailable: true }),
      makeTask({ id: 'y', title: 'Неотменяемая', status: 'completed' }),
    ];
    render(<LiveTasksDrawer />);

    expect(screen.getByTestId('live-task-cancel-x')).toBeTruthy();
    expect(screen.queryByTestId('live-task-rollback-x')).toBeNull();
    expect(screen.queryByTestId('live-task-cancel-y')).toBeNull();
    expect(screen.queryByTestId('live-task-rollback-y')).toBeNull();

    fireEvent.click(screen.getByTestId('live-task-cancel-x'));
    await act(async () => {});
    expect(hookMock.cancelLiveTask).toHaveBeenCalledWith('x');
    expect(screen.queryByTestId('live-task-rollback-x')).toBeNull();
    fireEvent.click(screen.getByTestId('live-task-details-x'));
    expect((screen.getByTestId('live-task-rollback-x') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('live-task-rollback-x'));
    await act(async () => {});
    expect(hookMock.rollbackLiveTask).toHaveBeenCalledWith('x');
  });

  it('expands detail and logs for a task', () => {
    hookMock.state.tasks = [
      makeTask({
        id: 'd',
        title: 'С файлами',
        kind: 'fs',
        toolName: 'fs_write',
        detail: 'Запись в файл отчёта',
        checkpointId: 'chk-7',
        rollbackAvailable: true,
        logs: [
          { atMs: 1_700_000_000_000, level: 'info', message: 'Начало записи' },
          { atMs: 1_700_000_001_000, level: 'error', message: 'Предупреждение места' },
        ],
      }),
    ];
    render(<LiveTasksDrawer />);

    const toggle = screen.getByTestId('live-task-details-d');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('live-task-detail-d')).toBeNull();

    fireEvent.click(toggle);
    const detail = screen.getByTestId('live-task-detail-d');
    expect(detail.textContent).toContain('Запись в файл отчёта');
    expect(detail.textContent).toContain('Чекпоинт: chk-7');
    expect(detail.textContent).toContain('Начало записи');
    expect(detail.textContent).toContain('Предупреждение места');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('renders hook errors without an empty-state panel', () => {
    hookMock.state.error = 'live_tasks_list failed';
    render(<LiveTasksDrawer />);
    expect(screen.getByTestId('live-tasks-error').textContent).toContain('live_tasks_list failed');
    expect(screen.queryByTestId('live-tasks-empty')).toBeNull();
  });

  it('omits mirror checkbox, collapses/expands the task list, and clears finished tasks', async () => {
    hookMock.state.tasks = [makeTask({ id: 'done', status: 'completed' })];
    render(<LiveTasksDrawer />);

    expect(screen.queryByTestId('live-tasks-mirror-toggle')).toBeNull();
    expect(screen.getByTestId('live-task-done')).toBeTruthy();

    const collapseToggle = screen.getByTestId('live-tasks-collapse-toggle');
    fireEvent.click(collapseToggle);
    expect(collapseToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('live-task-done')).toBeNull();

    fireEvent.click(collapseToggle);
    expect(collapseToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('live-task-done')).toBeTruthy();

    fireEvent.click(screen.getByTestId('live-tasks-clear-finished'));
    expect(await screen.findByTestId('live-task-done')).toBeTruthy();
    expect(hookMock.clearFinishedLiveTasks).toHaveBeenCalledTimes(1);
  });

  it('shows clear button even for active tasks and completely hides drawer when cleared', async () => {
    hookMock.state.tasks = [makeTask({ id: 'run', status: 'running' })];
    const { rerender } = render(<LiveTasksDrawer />);
    const clearBtn = screen.getByTestId('live-tasks-clear-finished');
    expect(clearBtn).toBeTruthy();

    fireEvent.click(clearBtn);
    await act(async () => {});
    expect(hookMock.clearFinishedLiveTasks).toHaveBeenCalledTimes(1);

    hookMock.state.tasks = [];
    rerender(<LiveTasksDrawer />);
    expect(screen.queryByTestId('live-tasks-drawer')).toBeNull();
  });

  it('dismisses only the matching confirm card when a task leaves pending approval', () => {
    const pending = [
      makeTask({ id: 't1', title: 'Опасная', status: 'pending_approval', requiresApproval: true, confirmId: 'conf-1' }),
      makeTask({ id: 't2', title: 'Вторая опасная', status: 'pending_approval', requiresApproval: true, confirmId: 'conf-2' }),
    ];
    const { rerender } = render(
      <>
        <ConfirmHarness confirmIds={['conf-1', 'conf-2']} />
        <LiveTasksDrawer tasks={pending} />
      </>,
    );
    expect(screen.getByTestId('confirm-card-conf-1')).toBeTruthy();
    expect(screen.getByTestId('confirm-card-conf-2')).toBeTruthy();

    const approved = pending.map((t) => (t.id === 't1' ? { ...t, status: 'running' as const } : t));
    act(() => {
      rerender(
        <>
          <ConfirmHarness confirmIds={['conf-1', 'conf-2']} />
          <LiveTasksDrawer tasks={approved} />
        </>,
      );
    });

    expect(screen.getByTestId('live-task-status-t1').textContent).toBe('Выполняется');
    expect(screen.queryByTestId('confirm-card-conf-1')).toBeNull();
    expect(screen.getByTestId('confirm-card-conf-2')).toBeTruthy();
  });

  it('settles the confirm when a pending task disappears via cancellation elsewhere', () => {
    const pending = [
      makeTask({ id: 't1', title: 'Опасная', status: 'pending_approval', requiresApproval: true, confirmId: 'conf-9' }),
    ];
    const { rerender } = render(
      <>
        <ConfirmHarness confirmIds={['conf-9']} />
        <LiveTasksDrawer tasks={pending} />
      </>,
    );
    expect(screen.getByTestId('confirm-card-conf-9')).toBeTruthy();

    act(() => {
      rerender(
        <>
          <ConfirmHarness confirmIds={['conf-9']} />
          <LiveTasksDrawer tasks={[]} />
        </>,
      );
    });
    expect(screen.queryByTestId('confirm-card-conf-9')).toBeNull();
  });
});
