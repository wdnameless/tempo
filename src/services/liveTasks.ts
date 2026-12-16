// IPC client + subscription store for the Rust Live task ledger (`task_ledger.rs`).
//
// One module-level subscription serves every `useLiveTasks()` caller and lives
// for the app's lifetime, so tasks keep updating (and keep mirroring) while the
// drawer is closed or unmounted. The Tauri listener is attached BEFORE the
// initial `live_tasks_list` fetch; events that land during that fetch are
// buffered and replayed on top of the list, so no update is lost to the race
// and no stale list snapshot can overwrite a fresher event.

import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './platform';
import { getPref, setPref, subscribePrefs } from './settings';
import { createList, createTask, listLists, listTasks, updateTask } from './tasks';

export type AgentTaskKind =
  | 'hermes'
  | 'paseo'
  | 'mcp'
  | 'shell'
  | 'fs'
  | 'git'
  | 'self_config'
  | 'subagent'
  | 'plan';

export type AgentTaskStatus =
  | 'pending_approval'
  | 'blocked'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'rolled_back';

export interface TaskLogEntry {
  atMs: number;
  level: string;
  message: string;
}

/** Mirror of Rust `AgentTaskRecord` (camelCase; kind/status stay snake_case). */
export interface AgentTaskRecord {
  id: string;
  parentId?: string;
  dependsOn: string[];
  kind: AgentTaskKind;
  title: string;
  toolName?: string;
  detail?: string;
  status: AgentTaskStatus;
  requiresApproval: boolean;
  confirmId?: string;
  checkpointId?: string;
  rollbackAvailable: boolean;
  cancellable: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  logs: TaskLogEntry[];
}

const PREF_MIRROR = 'tempo_live_tasks_mirror';
const AGENT_LIST_NAME = 'Агент';

interface LiveTasksState {
  tasks: AgentTaskRecord[];
  hasLedger: boolean;
  mirror: boolean;
  error: string | null;
}

let state: LiveTasksState = { tasks: [], hasLedger: false, mirror: false, error: null };
const listeners = new Set<() => void>();

function setState(patch: Partial<LiveTasksState>): void {
  state = { ...state, ...patch };
  for (const cb of listeners) cb();
}


/** Coerce an IPC payload into a record; null when it cannot be one. */
function normalize(raw: unknown): AgentTaskRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  return {
    ...(r as unknown as AgentTaskRecord),
    id: r.id,
    dependsOn: Array.isArray(r.dependsOn) ? (r.dependsOn as string[]) : [],
    kind: (typeof r.kind === 'string' ? r.kind : 'shell') as AgentTaskKind,
    title: typeof r.title === 'string' && r.title ? r.title : r.id,
    status: (typeof r.status === 'string' ? r.status : 'running') as AgentTaskStatus,
    requiresApproval: r.requiresApproval === true,
    rollbackAvailable: r.rollbackAvailable === true,
    cancellable: r.cancellable === true,
    createdAtMs: typeof r.createdAtMs === 'number' ? r.createdAtMs : 0,
    updatedAtMs: typeof r.updatedAtMs === 'number' ? r.updatedAtMs : 0,
    logs: Array.isArray(r.logs) ? (r.logs as TaskLogEntry[]) : [],
  };
}

/** Replace-in-place upsert; a strictly older event never regresses a task. */
function upsert(tasks: AgentTaskRecord[], rec: AgentTaskRecord): AgentTaskRecord[] {
  const i = tasks.findIndex((t) => t.id === rec.id);
  if (i === -1) return [...tasks, rec];
  if (rec.updatedAtMs < tasks[i].updatedAtMs) return tasks;
  const next = tasks.slice();
  next[i] = rec;
  return next;
}

// --- live subscription -------------------------------------------------------

let started = false;
let initialLoaded = false;
let buffered: AgentTaskRecord[] = [];

function applyRecord(rec: AgentTaskRecord): void {
  const tasks = upsert(state.tasks, rec);
  if (tasks === state.tasks) return;
  setState({ tasks });
  if (state.mirror) enqueueMirror(rec);
}

function onEvent(raw: unknown): void {
  if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).__cleared === true) {
    buffered = [];
    setState({ tasks: [] });
    return;
  }
  const rec = normalize(raw);
  if (!rec) return;
  if (!initialLoaded) {
    buffered.push(rec);
    return;
  }
  applyRecord(rec);
}

export function startLiveTasks(): void {
  if (started) return;
  started = true;

  // The pref cache may still be cold at first import; sync now and stay synced.
  const persistedMirror = getPref<boolean>(PREF_MIRROR, false);
  if (persistedMirror !== state.mirror) setState({ mirror: persistedMirror });
  subscribePrefs((key, value) => {
    if (key === PREF_MIRROR && typeof value === 'boolean' && value !== state.mirror) {
      setState({ mirror: value });
    }
  });

  if (!isTauri()) return;

  void (async () => {
    try {
      await listen<AgentTaskRecord>('live://task-updated', (e) => onEvent(e.payload));
    } catch (err) {
      setState({ error: err instanceof Error ? err.message : String(err) });
    }
    try {
      const raw = await invoke<unknown>('live_tasks_list');
      let tasks: AgentTaskRecord[] = [];
      for (const item of Array.isArray(raw) ? raw : []) {
        const rec = normalize(item);
        if (rec) tasks = upsert(tasks, rec);
      }
      // Replay whatever arrived while the list was in flight, in order.
      const replay = buffered;
      buffered = [];
      initialLoaded = true;
      for (const rec of replay) tasks = upsert(tasks, rec);
      setState({ tasks, hasLedger: true });
      if (state.mirror) for (const rec of tasks) enqueueMirror(rec);
    } catch (err) {
      initialLoaded = true;
      const replay = buffered;
      buffered = [];
      for (const rec of replay) applyRecord(rec);
      if (!/command\s+[`'"]?live_tasks_list[`'"]?\s+not found/i.test(String(err))) {
        setState({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  })();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  startLiveTasks();
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): LiveTasksState {
  return state;
}

// --- mirror into the dedicated `Агент` To-Do list ---------------------------
//
// Mirroring lives in the store, not in any component, so it runs with the
// drawer closed. Each agent task maps to exactly one To-Do task with the
// deterministic id `live-task-<id>`: replays, restarts and rapid status
// flapping upsert the same row instead of duplicating it. Only the title and a
// `kind · status` note cross over — `detail`, logs, tool names and checkpoint
// ids (the fields that can carry commands/secrets) never reach the To-Do store.
// Turning the mirror off stops future updates but deletes nothing.


interface MirroredSnapshot {
  title: string;
  note: string;
  done: boolean;
}
// Last values THIS mirror wrote, per mirrored id. A field the user edited by
// hand (current value differs from what we last wrote) is left alone.
const mirroredWritten = new Map<string, MirroredSnapshot>();

let mirrorChain: Promise<void> = Promise.resolve();

function enqueueMirror(rec: AgentTaskRecord): void {
  mirrorChain = mirrorChain
    .then(() => mirrorOne(rec))
    .catch((err) => setState({ error: `Не удалось обновить список «Агент»: ${String(err)}` }));
}

async function mirrorOne(rec: AgentTaskRecord): Promise<void> {
  if (!getPref<boolean>(PREF_MIRROR, false)) return;

  const lists = await listLists();
  const agentList = lists.find((l) => l.name === AGENT_LIST_NAME) ?? (await createList(AGENT_LIST_NAME));
  const mirrorId = `live-task-${rec.id}`;
  const note = `${rec.kind} · ${rec.status}`;
  const done = rec.status === 'completed';

  const existing = (await listTasks()).find((t) => t.id === mirrorId);
  if (!existing) {
    const created = await createTask({ id: mirrorId, title: rec.title, note, listId: agentList.id });
    mirroredWritten.set(mirrorId, { title: created.title, note: created.note ?? note, done: created.done });
    if (created.done !== done) {
      const updated = await updateTask(created.id, { done });
      mirroredWritten.set(mirrorId, { title: updated.title, note: updated.note ?? note, done: updated.done });
    }
    return;
  }

  const prev = mirroredWritten.get(mirrorId);
  const patch: { title?: string; note?: string; done?: boolean } = {};
  if (prev && existing.title === prev.title && existing.title !== rec.title) patch.title = rec.title;
  if ((!prev || (existing.note ?? '') === prev.note) && existing.note !== note) patch.note = note;
  if ((!prev || existing.done === prev.done) && existing.done !== done) patch.done = done;
  if (Object.keys(patch).length) await updateTask(existing.id, patch);
  mirroredWritten.set(mirrorId, {
    title: patch.title ?? prev?.title ?? rec.title,
    note: patch.note ?? prev?.note ?? note,
    done: patch.done ?? prev?.done ?? done,
  });
}

// --- actions -----------------------------------------------------------------

async function applyInvokeResult(result: unknown): Promise<void> {
  if (Array.isArray(result)) {
    const tasks: AgentTaskRecord[] = [];
    for (const item of result) {
      const rec = normalize(item);
      if (rec) tasks.push(rec);
    }
    setState({ tasks });
    return;
  }
  const rec = normalize(result);
  if (rec) applyRecord(rec);
}

export async function approveLiveTask(id: string): Promise<void> {
  startLiveTasks();
  await applyInvokeResult(await invoke<unknown>('live_task_approve', { taskId: id }));
}

export async function cancelLiveTask(id: string): Promise<void> {
  startLiveTasks();
  await applyInvokeResult(await invoke<unknown>('live_task_cancel', { taskId: id }));
}

export async function rollbackLiveTask(id: string): Promise<void> {
  startLiveTasks();
  await applyInvokeResult(await invoke<unknown>('live_task_rollback', { taskId: id }));
}

/** Clears all tracked tasks in the backend and empties the UI list. */
export async function clearFinishedLiveTasks(): Promise<void> {
  startLiveTasks();
  if (!isTauri()) {
    setState({ tasks: [] });
    return;
  }
  const result = await invoke<unknown>('live_tasks_clear_finished');
  if (Array.isArray(result)) {
    await applyInvokeResult(result);
  } else {
    setState({ tasks: [] });
  }
}

// --- hook --------------------------------------------------------------------

export function useLiveTasks() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { ...snapshot, setMirror };
}

function setMirror(enabled: boolean): void {
  startLiveTasks();
  setState({ mirror: enabled });
  void setPref(PREF_MIRROR, enabled)
    .then(() => {
      // Opt-in backfills tasks that already exist; opt-out keeps what is
      // already mirrored (no user data is deleted from under them).
      if (enabled) for (const rec of state.tasks) enqueueMirror(rec);
    })
    .catch(() => {});
}
