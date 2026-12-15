import { repo, type EntityMeta } from './db';
import { taskFromRow, taskToRow, type TaskRow } from './store';
import { reindex } from './search';
import { dayKey } from './stats';
import { upsertLinks, backlinksOf, linksOf, type LinkRef } from './linking';
import { emitDataChanged } from './appEvents';
import type { TaskItem, ListItem } from '../types';

export type TaskSortMode = 'manual' | 'due' | 'priority';
export type SortMode = TaskSortMode;

export interface ListRow extends EntityMeta {
  name: string;
  color: string | null;
  position: number | null;
}

export interface CreateTaskInput {
  /** Stable caller-chosen id (e.g. a mirror row); generated when omitted. */
  id?: string;
  title: string;
  note?: string;
  listId?: string | null;
  parentId?: string | null;
  priority?: number;
  dueDate?: string | null;
  startAt?: string | null;
  plannedMinutes?: number | null;
  position?: number;
}

export interface UpdateTaskPatch {
  title?: string;
  note?: string;
  done?: boolean;
  listId?: string | null;
  parentId?: string | null;
  priority?: number;
  dueDate?: string | null;
  startAt?: string | null;
  plannedMinutes?: number | null;
  position?: number;
  completedAt?: string | null;
}

export interface MoveTaskOptions {
  listId?: string | null;
  dueDate?: string | null;
  startAt?: string | null;
}

export interface MoveListItemToTaskPatch {
  title?: string;
  note?: string;
  parentId?: string | null;
  priority?: number;
  dueDate?: string | null;
  startAt?: string | null;
  plannedMinutes?: number | null;
  position?: number;
}
const taskRepo = repo<TaskRow>('tasks');
const listRepo = repo<ListRow>('lists');

function listFromRow(row: ListRow): ListItem {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    position: typeof row.position === 'number' ? row.position : 0,
    createdAt: row.updated_at,
  };
}

/**
 * Returns all active tasks mapped to TaskItem.
 */
export async function listTasks(): Promise<TaskItem[]> {
  const rows = await taskRepo.all();
  return rows.map(taskFromRow);
}

/**
 * Creates a new task.
 * Position defaults to max(position) + 1 within the same parent and list scope.
 */
export async function createTask(input: CreateTaskInput): Promise<TaskItem> {
  const all = await listTasks();
  const targetParent = input.parentId ?? null;
  const targetList = input.listId ?? null;

  let assignedPosition = input.position;
  if (assignedPosition === undefined) {
    const siblings = all.filter(
      (t) => (t.parentId ?? null) === targetParent && (t.listId ?? null) === targetList,
    );
    const maxPos = siblings.reduce((max, t) => Math.max(max, t.position ?? 0), -1);
    assignedPosition = maxPos + 1;
  }

  const rowData: Omit<TaskRow, keyof EntityMeta> & { id?: string } = {
    ...(input.id ? { id: input.id } : {}),
    title: input.title,
    note: input.note ?? null,
    status: 'open',
    list_id: targetList,
    parent_id: targetParent,
    priority: input.priority ?? 0,
    due_date: input.dueDate ?? null,
    start_at: input.startAt ?? null,
    planned_minutes: input.plannedMinutes ?? null,
    completed_at: null,
    position: assignedPosition,
  };

  const inserted = await taskRepo.insert(rowData);
  await reindex('task');
  const created = taskFromRow(inserted);
  emitDataChanged('tasks', [created.id]);
  return created;
}

/**
 * Updates a task by id with patch fields.
 * If `done` is set, `completedAt` and status are updated accordingly.
 */
export async function updateTask(id: string, patch: UpdateTaskPatch): Promise<TaskItem> {
  const current = await taskRepo.byId(id);
  if (!current) {
    throw new Error(`Task not found: ${id}`);
  }

  const currentItem = taskFromRow(current);
  const updatedItem: TaskItem = {
    ...currentItem,
    ...patch,
  };

  if (patch.done !== undefined) {
    if (patch.done) {
      updatedItem.done = true;
      updatedItem.completedAt = patch.completedAt ?? new Date().toISOString();
    } else {
      updatedItem.done = false;
      updatedItem.completedAt = null;
    }
  }

  // Rescheduling to another day drops the stale start time. `buildDay` includes a
  // task either by its due date or by the day its start time falls on, so leaving
  // one behind would show the same task on two days at once — the ghost the day
  // view cannot explain. An explicit `startAt` in the same patch always wins.
  if (patch.dueDate !== undefined && patch.startAt === undefined && currentItem.startAt) {
    const startDay = currentItem.startAt.includes('T')
      ? currentItem.startAt.slice(0, 10)
      : dayKey(new Date(currentItem.startAt));
    if (startDay !== patch.dueDate) {
      updatedItem.startAt = null;
    }
  }

  const patchRow = taskToRow(updatedItem);
  // `update` takes the columns without the key: the id is the argument, and a
  // row carrying it back would be a second source of truth for which task this is.
  delete patchRow.id;

  const updated = await taskRepo.update(id, patchRow);
  await reindex('task');
  emitDataChanged('tasks', [id]);
  return taskFromRow(updated);
}

/**
 * Toggles done status of a task.
 */
export async function toggleTask(id: string): Promise<TaskItem> {
  const current = await taskRepo.byId(id);
  if (!current) {
    throw new Error(`Task not found: ${id}`);
  }
  const item = taskFromRow(current);
  return updateTask(id, { done: !item.done });
}

/**
 * Deletes a task by id.
 * Deleting a parent MUST delete its subtasks (soft delete each) — an orphaned subtask
 * is invisible in every view and would leak forever.
 */
export async function deleteTask(id: string): Promise<void> {
  const all = await listTasks();
  const subtasks = subtasksOf(all, id);

  for (const sub of subtasks) {
    await taskRepo.remove(sub.id);
  }
  await taskRepo.remove(id);
  await reindex('task');

  const idsToDelete = [id, ...subtasks.map((s) => s.id)];

  for (const tid of idsToDelete) {
    try {
      await upsertLinks({ kind: 'task', id: tid }, []);
    } catch {
      // ignore
    }
  }

  for (const tid of idsToDelete) {
    try {
      const backlinks = await backlinksOf('task', tid);
      if (Array.isArray(backlinks)) {
        for (const bl of backlinks) {
          const outgoing = await linksOf(bl.kind, bl.id);
          const remaining = outgoing.filter((l) => !(l.kind === 'task' && idsToDelete.includes(l.id)));
          await upsertLinks({ kind: bl.kind as LinkRef['kind'], id: bl.id }, remaining);
        }
      }
    } catch {
      // ignore
    }
  }

  emitDataChanged('tasks', idsToDelete);
}

/**
 * Moves a task to a list, due date, or start timestamp.
 */
export async function moveTask(id: string, options: MoveTaskOptions): Promise<TaskItem> {
  const patch: UpdateTaskPatch = {};
  if (options.listId !== undefined) {
    patch.listId = options.listId;
  }
  if (options.dueDate !== undefined) {
    patch.dueDate = options.dueDate;
  }
  if (options.startAt !== undefined) {
    patch.startAt = options.startAt;
  }
  return updateTask(id, patch);
}

/**
 * Returns immediate subtasks of the given parent task id.
 */
export function subtasksOf(tasks: TaskItem[], parentId: string): TaskItem[] {
  return tasks.filter((t) => t.parentId === parentId);
}

/**
 * Sorts tasks according to the chosen mode.
 * - `manual`: by `position` ascending.
 * - `due`: by `dueDate` ascending, undated tasks last.
 * - `priority`: highest priority first (3 -> 0), then by `dueDate` ascending (undated last).
 */
export function sortTasks(tasks: TaskItem[], mode: TaskSortMode): TaskItem[] {
  const copy = [...tasks];
  switch (mode) {
    case 'manual':
      return copy.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    case 'due':
      return copy.sort((a, b) => {
        if (!a.dueDate && !b.dueDate) return (a.position ?? 0) - (b.position ?? 0);
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        return (a.position ?? 0) - (b.position ?? 0);
      });
    case 'priority':
      return copy.sort((a, b) => {
        const pA = a.priority ?? 0;
        const pB = b.priority ?? 0;
        if (pA !== pB) return pB - pA;
        if (!a.dueDate && !b.dueDate) return (a.position ?? 0) - (b.position ?? 0);
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return a.dueDate.localeCompare(b.dueDate);
      });
    default:
      return copy;
  }
}

/**
 * Returns all lists.
 */
export async function listLists(): Promise<ListItem[]> {
  const rows = await listRepo.all();
  return rows.map(listFromRow).sort((a, b) => a.position - b.position);
}

/**
 * Creates a new list with the given name.
 */
export async function createList(name: string, color?: string | null): Promise<ListItem> {
  const existing = await listLists();
  const maxPos = existing.reduce((max, l) => Math.max(max, l.position), -1);

  const rowData: Omit<ListRow, keyof EntityMeta> = {
    name,
    color: color ?? null,
    position: maxPos + 1,
  };

  const inserted = await listRepo.insert(rowData);
  await reindex('list');
  const list = listFromRow(inserted);
  emitDataChanged('lists', [list.id]);
  return list;
}

/**
 * Renames an existing list.
 */
export async function renameList(id: string, name: string): Promise<ListItem> {
  const updated = await listRepo.update(id, { name });
  await reindex('list');
  emitDataChanged('lists', [id]);
  return listFromRow(updated);
}

/**
 * Deletes a list by id.
 * Deleting a list MUST NOT delete its items silently: it clears their `list_id` so
 * they survive as ordinary tasks.
 */
export async function deleteList(id: string): Promise<void> {
  const allTasks = await listTasks();
  const itemsInList = allTasks.filter((t) => t.listId === id);

  for (const item of itemsInList) {
    await taskRepo.update(item.id, { list_id: null });
  }

  await listRepo.remove(id);
  await reindex('list');
  await reindex('task');
  emitDataChanged('lists', [id]);
  emitDataChanged('tasks', itemsInList.map((i) => i.id));
}

/**
 * Moves an item out of a list into ordinary tasks (R08 "перенос пункта в задачу").
 * Clears listId and applies additional task fields provided by the caller.
 */
export async function moveListItemToTask(
  itemId: string,
  patch?: MoveListItemToTaskPatch,
): Promise<TaskItem> {
  const updated = await updateTask(itemId, {
    ...(patch ?? {}),
    listId: null,
  });
  emitDataChanged('lists');
  return updated;
}
