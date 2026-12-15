import React, { useEffect, useRef, useState } from 'react';
import {
  Blocks,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileSearch,
  GitBranch,
  Puzzle,
  RotateCcw,
  SlidersHorizontal,
  Terminal,
  Trash2,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import {
  useLiveTasks,
  approveLiveTask,
  cancelLiveTask,
  rollbackLiveTask,
  clearFinishedLiveTasks,
  type AgentTaskRecord,
  type AgentTaskStatus,
} from '../services/liveTasks';

export interface LiveTasksDrawerProps {
  tasks?: AgentTaskRecord[];
  mirror?: boolean;
  onMirrorChange?: (enabled: boolean) => void;
  error?: string | null;
}

/** Dispatched when a task leaves `pending_approval`, so a matching confirm
 *  card (same `confirmId`) can dismiss itself; unrelated cards stay. */
export const LIVE_TASK_CONFIRM_SETTLED_EVENT = 'live-task-confirm-settled';

const KIND_LABELS: Record<string, string> = {
  hermes: 'Hermes',
  paseo: 'OMP / Paseo',
  mcp: 'MCP',
  shell: 'Shell',
  fs: 'Файловая операция',
  git: 'Git',
  self_config: 'Конфигурация',
  subagent: 'Субагент',
  plan: 'План',
};

const STATUS_LABELS: Record<string, string> = {
  pending_approval: 'Ожидает подтверждения',
  blocked: 'Заблокирована',
  running: 'Выполняется',
  completed: 'Завершена',
  failed: 'Ошибка',
  cancelled: 'Отменена',
  rolled_back: 'Изменения отменены',
};

const TERMINAL_STATUSES: Record<string, true> = {
  completed: true,
  failed: true,
  cancelled: true,
  rolled_back: true,
};

function formatLogTime(atMs: number): string {
  try {
    return new Date(atMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function StatusIcon({ status }: { status: AgentTaskStatus }) {
  if (status === 'completed') {
    return (
      <span
        data-icon="completed"
        aria-hidden="true"
        className="w-4 h-4 rounded-full border border-emerald-500/70 bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0"
      >
        <Check className="w-2.5 h-2.5" strokeWidth={3} />
      </span>
    );
  }
  if (status === 'running') {
    return (
      <span
        data-icon="running"
        aria-hidden="true"
        className="w-3.5 h-3.5 mx-px rounded-full border border-blue-500 flex items-center justify-center after:w-1 after:h-1 after:rounded-full after:bg-blue-500 shrink-0"
      />
    );
  }
  if (status === 'pending_approval') {
    return (
      <span
        data-icon="pending"
        aria-hidden="true"
        className="w-2.5 h-2.5 mx-0.5 rounded-full border-2 border-amber-500 shrink-0"
      />
    );
  }
  return (
    <span
      data-icon={status === 'failed' ? 'failed' : 'upcoming'}
      aria-hidden="true"
      className={`w-2.5 h-2.5 mx-0.5 rounded-full border shrink-0 ${
        status === 'failed' ? 'border-[var(--danger)] bg-[var(--danger)]/20' : 'border-[var(--text-muted)]/60'
      }`}
    />
  );
}

const KIND_ICONS = {
  shell: Terminal,
  fs: FileSearch,
  git: GitBranch,
  hermes: Bot,
  subagent: Bot,
  mcp: Blocks,
  paseo: Users,
  plan: ClipboardList,
  self_config: SlidersHorizontal,
} as const;

/** Activity icon per task kind: what the agent is doing right now. */
function KindIcon({ kind, toolName }: { kind: string; toolName?: string }) {
  const isSkill = toolName === 'tempo_skill_run';
  const Icon = isSkill ? Puzzle : KIND_ICONS[kind as keyof typeof KIND_ICONS] ?? Wrench;
  return (
    <span
      data-testid="live-task-kind-icon"
      data-icon={isSkill ? 'skill' : kind}
      aria-hidden="true"
      className="text-[var(--text-muted)] shrink-0"
    >
      <Icon className="w-3.5 h-3.5" />
    </span>
  );
}

const iconBtn =
  'flex items-center justify-center w-5 h-5 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)] transition-colors cursor-pointer disabled:opacity-50 shrink-0';

export const LiveTasksDrawer: React.FC<LiveTasksDrawerProps> = (props) => {
  const hook = useLiveTasks();
  const tasks = props.tasks ?? hook.tasks;
  const error = props.error !== undefined ? props.error : hook.error;

  const [collapsed, setCollapsed] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Confirm-card sync via status changes: a task that was awaiting approval
  // and no longer is (approved/cancelled here or via its confirm card) has
  // its confirm settled — notify by confirmId so only the matching card goes.
  const prevTasksRef = useRef<Map<string, AgentTaskRecord>>(new Map());
  useEffect(() => {
    const prev = prevTasksRef.current;
    const next = new Map(tasks.map((t) => [t.id, t]));
    for (const [id, old] of prev) {
      if (old.status !== 'pending_approval') continue;
      const now = next.get(id);
      if (now && now.status === 'pending_approval') continue;
      const confirmId = old.confirmId ?? now?.confirmId;
      if (confirmId) {
        window.dispatchEvent(
          new CustomEvent(LIVE_TASK_CONFIRM_SETTLED_EVENT, {
            detail: { taskId: id, confirmId, status: now?.status ?? 'cancelled' },
          }),
        );
      }
    }
    prevTasksRef.current = next;
  }, [tasks]);

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  // Empty list stays hidden (parent falls back to jobs there); an error or a
  // failed action still surfaces instead of being swallowed.
  if (tasks.length === 0 && !error && !actionError) return null;

  const titleById = new Map(tasks.map((t) => [t.id, t.title]));
  const nameOf = (id: string) => titleById.get(id) ?? id;
  const hasFinished = tasks.some((t) => TERMINAL_STATUSES[t.status]);
  let completedCount = 0;
  let subagentCount = 0;
  for (const task of tasks) {
    if (task.status === 'completed') completedCount++;
    if (task.kind === 'subagent') subagentCount++;
  }

  const runningTask = tasks.find((t) => t.status === 'running' || t.status === 'pending_approval');

  return (
    <div
      data-testid="live-tasks-drawer"
      data-collapsed={collapsed ? 'true' : 'false'}
      className="px-2 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
    >
      {/* Collapsible header bar */}
      {tasks.length > 0 && (
        <div className="flex items-center gap-1.5 px-1 py-0.5">
          <button
            type="button"
            data-testid="live-tasks-collapse-toggle"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-1.5 min-w-0 flex-1 text-left rounded-md py-0.5 hover:bg-[var(--elevated)]/50 transition-colors cursor-pointer"
          >
            <span className="text-[var(--text-muted)] shrink-0">
              {collapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </span>
            <span
              data-testid="live-tasks-progress"
              className="px-1.5 py-0.5 rounded-md bg-[var(--elevated)] text-[10px] font-mono text-[var(--text-muted)] shrink-0"
              title="Завершено"
              aria-label={`Завершено задач: ${completedCount} из ${tasks.length}`}
            >
              Задачи {completedCount}/{tasks.length}
            </span>
            {subagentCount > 0 && (
              <span
                data-testid="live-tasks-subagent-count"
                className="px-1.5 py-0.5 rounded-md bg-[var(--elevated)] text-[10px] font-mono text-[var(--text-muted)] shrink-0"
                title="Субагенты"
              >
                Субагенты: {subagentCount}
              </span>
            )}
            {collapsed && runningTask && (
              <span className="text-[11px] text-[var(--text-muted)] truncate ml-1">
                · {runningTask.title}
              </span>
            )}
          </button>

          {hasFinished && (
            <button
              type="button"
              data-testid="live-tasks-clear-finished"
              disabled={busy !== null}
              title="Очистить завершённые"
              aria-label="Очистить завершённые"
              onClick={(e) => {
                e.stopPropagation();
                void runAction('clear', clearFinishedLiveTasks);
              }}
              className="flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            >
              <Trash2 className="w-3 h-3" />
              Очистить
            </button>
          )}
        </div>
      )}

      {error && (
        <p data-testid="live-tasks-error" role="alert" className="text-[11px] text-[var(--danger)] pb-1 px-1">
          {error}
        </p>
      )}
      {actionError && (
        <p data-testid="live-task-action-error" role="alert" className="text-[11px] text-[var(--danger)] pb-1 px-1">
          {actionError}
        </p>
      )}

      {tasks.length > 0 && !collapsed && (
        <ul className="max-h-[min(28vh,13rem)] overflow-y-auto overscroll-contain space-y-px pt-1">
            {tasks.map((task) => {
              const statusLabel = STATUS_LABELS[task.status] ?? task.status;
              const kindLabel = KIND_LABELS[task.kind] ?? task.kind;
              const expanded = expandedId === task.id;
              const isPending = task.status === 'pending_approval';
              const isCompleted = task.status === 'completed';
              const isMuted = task.status === 'blocked' || task.status === 'cancelled' || task.status === 'rolled_back';
              return (
                <li key={task.id} data-testid={`live-task-${task.id}`} data-status={task.status}>
                  <div className="flex items-center gap-2 h-[30px] px-1 rounded-md hover:bg-[var(--elevated)]/40">
                    <StatusIcon status={task.status} />
                    <KindIcon kind={task.kind} toolName={task.toolName} />
                    <span
                      className={`flex-1 min-w-0 truncate text-xs ${
                        isCompleted
                          ? 'line-through text-[var(--text-muted)]'
                          : task.status === 'running' || isPending
                            ? 'font-medium text-[var(--text)]'
                            : isMuted
                              ? 'text-[var(--text-muted)]'
                              : 'text-[var(--text)]'
                      }`}
                    >
                      {task.title}
                    </span>
                    <span data-testid={`live-task-status-${task.id}`} className="sr-only">
                      {statusLabel}
                    </span>
                    {isPending && (
                      <button
                        type="button"
                        data-testid={`live-task-approve-${task.id}`}
                        disabled={busy !== null}
                        aria-label={`Подтвердить: ${task.title}`}
                        title="Подтвердить"
                        onClick={() => void runAction(`approve:${task.id}`, () => approveLiveTask(task.id))}
                        className="flex items-center gap-1 px-1.5 h-5 rounded-md text-[11px] font-medium bg-[var(--accent)] text-[var(--accent-fg,#fff)] transition-opacity cursor-pointer disabled:opacity-50 shrink-0"
                      >
                        <Check className="w-3 h-3" strokeWidth={3} />
                        Подтвердить
                      </button>
                    )}
                    {task.cancellable && (
                      <button
                        type="button"
                        data-testid={`live-task-cancel-${task.id}`}
                        disabled={busy !== null}
                        aria-label={`Отменить: ${task.title}`}
                        title="Отменить"
                        onClick={() => void runAction(`cancel:${task.id}`, () => cancelLiveTask(task.id))}
                        className={`${iconBtn} hover:text-[var(--danger)]`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid={`live-task-details-${task.id}`}
                      aria-expanded={expanded}
                      aria-label={expanded ? `Скрыть подробности: ${task.title}` : `Подробности: ${task.title}`}
                      title={expanded ? 'Скрыть' : 'Подробности'}
                      onClick={() => setExpandedId(expanded ? null : task.id)}
                      className={iconBtn}
                    >
                      {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {expanded && (
                    <div data-testid={`live-task-detail-${task.id}`} className="pl-7 pr-1 pb-1.5 pt-0.5 space-y-1">
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {kindLabel} · {statusLabel}
                        {task.toolName && task.title !== task.toolName && (
                          <span className="font-mono"> · {task.toolName}</span>
                        )}
                      </p>
                      {(task.dependsOn?.length ?? 0) > 0 && (
                        <p className="text-[11px] text-[var(--text-muted)] break-words">
                          После: {task.dependsOn.map(nameOf).join(', ')}
                        </p>
                      )}
                      {task.detail && (
                        <p className="text-[11px] text-[var(--text)] break-words whitespace-pre-wrap">{task.detail}</p>
                      )}
                      {task.checkpointId && (
                        <p className="text-[11px] text-[var(--text-muted)]">Чекпоинт: {task.checkpointId}</p>
                      )}
                      {(task.logs?.length ?? 0) > 0 ? (
                        <ul className="space-y-0.5">
                          {task.logs.map((log, i) => (
                            <li key={i} className="text-[11px] text-[var(--text-muted)] break-words">
                              <span className="font-mono opacity-70">{formatLogTime(log.atMs)}</span>{' '}
                              <span className={log.level === 'error' ? 'text-[var(--danger)]' : undefined}>
                                {log.message}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-[11px] text-[var(--text-muted)]">Журнал пуст</p>
                      )}
                      {task.rollbackAvailable && (
                        <button
                          type="button"
                          data-testid={`live-task-rollback-${task.id}`}
                          disabled={busy !== null}
                          onClick={() => void runAction(`rollback:${task.id}`, () => rollbackLiveTask(task.id))}
                          className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Откатить
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
        </ul>
      )}
    </div>
  );
};
