import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('../platform', () => ({
  isTauri: () => true,
}));

const notesStore = new Map<
  string,
  { id: string; title: string; body: string; path: string; pinned?: boolean; updatedAt: string; createdAt: string; tags: string[]; backlinks: string[] }
>();
const alarmsStore = new Map<string, any>();

vi.mock('../notes', () => {
  class NotePersistenceError extends Error {
    readonly stage: 'file' | 'db';
    readonly fileWritten: boolean;
    readonly noteId: string;
    readonly filePath: string;
    constructor(opts: { stage: 'file' | 'db'; message: string; fileWritten: boolean; noteId: string; filePath: string }) {
      super(opts.message);
      this.stage = opts.stage;
      this.fileWritten = opts.fileWritten;
      this.noteId = opts.noteId;
      this.filePath = opts.filePath;
    }
  }
  return {
    NotePersistenceError,
    listNotes: vi.fn(async () => Array.from(notesStore.values())),
    noteByPath: vi.fn(async (p: string) => Array.from(notesStore.values()).find((n) => n.path === p) ?? null),
    createNoteDetailed: vi.fn(async (input: { title: string; body: string; path?: string }) => {
      const id = `note-${notesStore.size + 1}`;
      const note = {
        id,
        title: input.title,
        body: input.body,
        path: input.path ?? `${id}.md`,
        updatedAt: '2026-12-22T10:00:00Z',
        createdAt: '2026-12-22T10:00:00Z',
        tags: [],
        backlinks: [],
      };
      notesStore.set(id, note);
      return { note, indexStatus: 'ok' as const, warnings: [] };
    }),
    updateNote: vi.fn(async (id: string, patch: { title?: string; body?: string }) => {
      const existing = notesStore.get(id);
      if (!existing) throw new Error('Note not found');
      const next = {
        ...existing,
        title: patch.title ?? existing.title,
        body: patch.body ?? existing.body,
        updatedAt: '2026-12-22T11:00:00Z',
      };
      notesStore.set(id, next);
      return next;
    }),
    deleteNote: vi.fn(async (id: string) => {
      notesStore.delete(id);
    }),
  };
});

vi.mock('../alarms', () => ({
  listAlarms: vi.fn(async () => Array.from(alarmsStore.values())),
  saveAlarm: vi.fn(async (alarm: any) => {
    alarmsStore.set(alarm.id, alarm);
    return alarm;
  }),
  deleteAlarm: vi.fn(async (id: string) => {
    alarmsStore.delete(id);
  }),
  toggleAlarm: vi.fn(async (id: string, enabled: boolean) => {
    const cur = alarmsStore.get(id);
    if (!cur) throw new Error('Alarm not found');
    const next = { ...cur, enabled };
    alarmsStore.set(id, next);
    return next;
  }),
  computeLocalAlarmPreview: vi.fn((alarm: any) => ({
    valid: true,
    next: alarm.enabled ? [`2026-12-23T${alarm.time}:00`] : [],
  })),
}));

vi.mock('../alarmIntents', () => ({
  applyAlarmDrafts: vi.fn(async (drafts: any[]) => {
    const created: any[] = [];
    for (const d of drafts) {
      const alarm = {
        id: `alarm-${alarmsStore.size + 1}`,
        time: d.time,
        label: d.label || 'Будильник',
        repeat: d.repeat || 'once',
        days: d.days || [],
        date: d.date ?? null,
        enabled: true,
      };
      alarmsStore.set(alarm.id, alarm);
      created.push(alarm);
    }
    return created;
  }),
}));

vi.mock('../recordings', () => ({
  listRecordings: vi.fn(async () => [
    {
      id: 'rec-1',
      title: 'Standup',
      kind: 'audio',
      duration_sec: 120,
      updated_at: '2026-12-22T09:00:00Z',
      file_path: 'recordings/rec-1.wav',
      transcript: 'We agreed to ship A1-A4.',
      transcript_status: 'done',
    },
  ]),
  getRecording: vi.fn(async (id: string) =>
    id === 'rec-1'
      ? {
          id: 'rec-1',
          title: 'Standup',
          kind: 'audio',
          duration_sec: 120,
          updated_at: '2026-12-22T09:00:00Z',
          file_path: 'recordings/rec-1.wav',
          transcript: 'We agreed to ship A1-A4.',
          transcript_status: 'done',
        }
      : null,
  ),
}));

vi.mock('../sessionStore', () => ({
  listSessions: vi.fn(async () => [
    {
      id: 'sess-1',
      kind: 'pomodoro',
      mode: 'focus',
      started_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
      duration_sec: 1500,
      completed: true,
      task_id: null,
    },
  ]),
}));

import {
  TEMPO_DIRECT_TOOL_CONTRACTS,
  CANONICAL_NAVIGABLE_SCREENS,
  isDirectTempoTool,
  executeDirectTempoTool,
} from '../tempoTools';
import { onDataChanged } from '../appEvents';
import { resetSettingsCacheForTesting } from '../settings';
import {
  syncNow,
  loadBackgroundSyncConfig,
  saveBackgroundSyncConfig,
  startBackgroundSyncLoop,
} from '../sync';

describe('A1–A4 direct TEMPO tools and C1 sync UI refresh', () => {
  let screen: string | null = 'live';
  let confirmResult = true;
  const confirmSpy = vi.fn(async () => confirmResult);

  const callbacks = {
    confirm: confirmSpy,
    getCurrentScreen: () => screen,
    setCurrentScreen: (next: string | null) => {
      screen = next;
    },
  };

  let timerState = {
    total_secs: 1500,
    remaining_secs: 1500,
    elapsed_secs: 0,
    running: false,
    mode: 'pomodoro' as 'pomodoro' | 'stopwatch',
    phase: 'focus' as const,
    pomodoro_index: 1,
    completed_today: 0,
    focus_min: 25,
    short_rest_min: 5,
    long_rest_min: 15,
    auto_start: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetSettingsCacheForTesting();
    notesStore.clear();
    alarmsStore.clear();
    screen = 'live';
    confirmResult = true;
    timerState = {
      total_secs: 1500,
      remaining_secs: 1500,
      elapsed_secs: 0,
      running: false,
      mode: 'pomodoro',
      phase: 'focus',
      pomodoro_index: 1,
      completed_today: 0,
      focus_min: 25,
      short_rest_min: 5,
      long_rest_min: 15,
      auto_start: false,
    };
    mockInvoke.mockImplementation(async (cmd: string, args?: any) => {
      switch (cmd) {
        case 'timer_get_state':
          return { ...timerState };
        case 'timer_set_mode':
          timerState.mode = args?.mode ?? 'pomodoro';
          return undefined;
        case 'timer_set_duration':
          timerState.total_secs = args?.secs ?? 1500;
          timerState.remaining_secs = timerState.total_secs;
          return undefined;
        case 'timer_start':
          timerState.running = true;
          return undefined;
        case 'timer_pause':
          timerState.running = false;
          return undefined;
        case 'timer_reset':
          timerState.running = false;
          timerState.remaining_secs = timerState.total_secs;
          timerState.elapsed_secs = 0;
          return undefined;
        default:
          return undefined;
      }
    });
  });

  it('A1: contract table exposes all 11 direct TEMPO tools (no Tasks/Calendar)', () => {
    expect(TEMPO_DIRECT_TOOL_CONTRACTS.length).toBe(11);
    for (const c of TEMPO_DIRECT_TOOL_CONTRACTS) {
      expect(isDirectTempoTool(c.name)).toBe(true);
    }
    expect(isDirectTempoTool('tempo_tasks')).toBe(false);
    expect(isDirectTempoTool('tempo_calendar')).toBe(false);
    expect(CANONICAL_NAVIGABLE_SCREENS).toContain('notes');
    expect(CANONICAL_NAVIGABLE_SCREENS).not.toContain('calendar');
    expect(CANONICAL_NAVIGABLE_SCREENS).not.toContain('tasks');
  });

  it('A2 Notes: search, read disambiguation, update with read-back, daily note, and confirmed delete', async () => {
    notesStore.set('n1', {
      id: 'n1',
      title: 'Meeting',
      body: 'Agenda 1',
      path: 'meeting-1.md',
      updatedAt: '2026-12-22T08:00:00Z',
      createdAt: '2026-12-22T08:00:00Z',
      tags: [],
      backlinks: [],
    });
    notesStore.set('n2', {
      id: 'n2',
      title: 'Meeting',
      body: 'Agenda 2',
      path: 'meeting-2.md',
      updatedAt: '2026-12-22T09:00:00Z',
      createdAt: '2026-12-22T09:00:00Z',
      tags: [],
      backlinks: [],
    });

    // Search returns bounded list
    const search = await executeDirectTempoTool('tempo_notes_search', { query: 'meeting', limit: 5 }, callbacks);
    expect(search.ok).toBe(true);
    expect((search.result as any).count).toBe(2);

    // Duplicate title returns ambiguous_title candidates instead of silently picking one
    const amb = await executeDirectTempoTool('tempo_notes_read', { title: 'Meeting' }, callbacks);
    expect(amb.ok).toBe(false);
    expect(amb.error).toBe('ambiguous_title');
    expect((amb.result as any).candidates.length).toBe(2);

    // Reading by explicit id succeeds
    const exact = await executeDirectTempoTool('tempo_notes_read', { id: 'n1' }, callbacks);
    expect(exact.ok).toBe(true);
    expect((exact.result as any).body).toBe('Agenda 1');

    // Append updates and verifies via read-back
    const upd = await executeDirectTempoTool(
      'tempo_notes_update',
      { id: 'n1', mode: 'append', body: 'Action item' },
      callbacks,
    );
    expect(upd.ok).toBe(true);
    expect(notesStore.get('n1')?.body).toContain('Action item');

    // Daily note creates/updates today's daily file
    const daily = await executeDirectTempoTool(
      'tempo_notes_update',
      { mode: 'daily', body: 'Daily log entry' },
      callbacks,
    );
    expect(daily.ok).toBe(true);

    // Delete requires confirmation — declining preserves the note
    confirmResult = false;
    const declined = await executeDirectTempoTool('tempo_notes_delete', { id: 'n2' }, callbacks);
    expect(declined.ok).toBe(false);
    expect(declined.error).toBe('declined');
    expect(notesStore.has('n2')).toBe(true);

    // Approving confirmation deletes and verifies removal
    confirmResult = true;
    const deleted = await executeDirectTempoTool('tempo_notes_delete', { id: 'n2' }, callbacks);
    expect(deleted.ok).toBe(true);
    expect(notesStore.has('n2')).toBe(false);
  });

  it('A2 Alarms: create, list, toggle, reschedule, snooze, and confirm on bulk/delete', async () => {
    const created = await executeDirectTempoTool(
      'tempo_alarms_manage',
      { action: 'create', time: '07:30', label: 'Подъём', repeat: 'daily' },
      callbacks,
    );
    expect(created.ok).toBe(true);

    const listed = await executeDirectTempoTool('tempo_alarms_list', {}, callbacks);
    expect(listed.ok).toBe(true);
    const id = (listed.result as any).alarms[0].id;

    const toggled = await executeDirectTempoTool(
      'tempo_alarms_manage',
      { action: 'toggle', id, enabled: false },
      callbacks,
    );
    expect(toggled.ok).toBe(true);
    expect(alarmsStore.get(id).enabled).toBe(false);

    const resched = await executeDirectTempoTool(
      'tempo_alarms_manage',
      { action: 'reschedule', id, time: '08:15' },
      callbacks,
    );
    expect(resched.ok).toBe(true);
    expect(alarmsStore.get(id).time).toBe('08:15');

    // Snooze invokes scheduler snooze_alarm IPC
    mockInvoke.mockResolvedValueOnce(undefined);
    const snoozed = await executeDirectTempoTool(
      'tempo_alarms_manage',
      { action: 'snooze', id, snoozeMinutes: 10 },
      callbacks,
    );
    expect(snoozed.ok).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith('snooze_alarm', { id, minutes: 10 });

    // Bulk toggle requires confirmation
    confirmResult = false;
    const bulkDeclined = await executeDirectTempoTool(
      'tempo_alarms_manage',
      { action: 'toggle', all: true, enabled: false },
      callbacks,
    );
    expect(bulkDeclined.ok).toBe(false);
    expect(confirmSpy).toHaveBeenCalled();
  });

  it('rejects invalid alarm schedules without changing the saved alarm', async () => {
    const run = (args: Record<string, unknown>) => executeDirectTempoTool('tempo_alarms_manage', args, callbacks);
    await run({ action: 'create', time: '7:05' });
    const [id] = alarmsStore.keys();
    for (const patch of [
      { time: '99:10' }, { repeat: 'weekly' }, { repeat: 'days', days: [7] },
      { repeat: 'date', date: '2027-02-29' }, { repeat: 'interval', intervalMinutes: -3 },
    ]) {
      expect((await run({ action: 'update', id, ...patch })).ok).toBe(false);
    }
    expect(alarmsStore.get(id)).toMatchObject({ time: '07:05', repeat: 'once' });
    expect((await run({ action: 'reschedule', id, time: '8:10', repeat: 'days', days: [1, 3] })).ok).toBe(true);
    expect(alarmsStore.get(id)).toMatchObject({ time: '08:10', repeat: 'days', days: [1, 3] });
  });

  it('never changes the timer on read or rejected input', async () => {
    const run = (args: Record<string, unknown>) => executeDirectTempoTool('tempo_timer', args, callbacks);
    expect((await run({ action: 'status', mode: 'stopwatch', minutes: 45 })).ok).toBe(true);
    expect((await run({ action: 'unknown', mode: 'stopwatch' })).ok).toBe(false);
    expect((await run({ action: 'start', mode: 'stopwatch', minutes: 1 })).ok).toBe(false);
    expect((await run({ action: 'set_duration' })).ok).toBe(false);
    expect(timerState).toMatchObject({ running: false, mode: 'pomodoro', total_secs: 1500 });
    expect(mockInvoke.mock.calls.every(([cmd]) => cmd === 'timer_get_state')).toBe(true);
  });

  it('does not claim a phase change when the timer ignored the command', async () => {
    const result = await executeDirectTempoTool('tempo_timer', { action: 'skip_phase' }, callbacks);
    expect(result).toMatchObject({ ok: false, error: 'timer_state_unchanged' });
  });

  it('A2 Timer: controls pomodoro/stopwatch and honestly rejects unsupported countdown mode', async () => {
    const unsupported = await executeDirectTempoTool(
      'tempo_timer',
      { action: 'set_mode', mode: 'countdown' },
      callbacks,
    );
    expect(unsupported.ok).toBe(false);
    expect(unsupported.error).toBe('unsupported_timer_mode');

    const dur = await executeDirectTempoTool('tempo_timer', { action: 'set_duration', minutes: 35 }, callbacks);
    expect(dur.ok).toBe(true);
    expect((dur.result as any).totalSec).toBe(35 * 60);

    const started = await executeDirectTempoTool('tempo_timer', { action: 'start' }, callbacks);
    expect(started.ok).toBe(true);
    expect((started.result as any).running).toBe(true);

    const paused = await executeDirectTempoTool('tempo_timer', { action: 'pause' }, callbacks);
    expect(paused.ok).toBe(true);
    expect((paused.result as any).running).toBe(false);
  });

  it('A3 Navigation: allows canonical screens and rejects removed calendar/tasks screens', async () => {
    const navNotes = await executeDirectTempoTool('tempo_navigate', { screen: 'notes' }, callbacks);
    expect(navNotes.ok).toBe(true);
    expect(screen).toBe('notes');

    const navCalendar = await executeDirectTempoTool('tempo_navigate', { screen: 'calendar' }, callbacks);
    expect(navCalendar.ok).toBe(false);
    expect(navCalendar.error).toBe('screen_unavailable');

    const navTasks = await executeDirectTempoTool('tempo_navigate', { screen: 'tasks' }, callbacks);
    expect(navTasks.ok).toBe(false);
    expect(navTasks.error).toBe('screen_unavailable');
  });

  it('A4 Recordings (read-only) & Real Period Stats', async () => {
    const recs = await executeDirectTempoTool('tempo_recordings', { action: 'list' }, callbacks);
    expect(recs.ok).toBe(true);
    expect((recs.result as any).recordings.length).toBe(1);

    const covertStart = await executeDirectTempoTool('tempo_recordings', { action: 'start' }, callbacks);
    expect(covertStart.ok).toBe(false);
    expect(covertStart.error).toBe('recording_start_not_allowed_silently');

    const stats = await executeDirectTempoTool('tempo_stats', { days: 7 }, callbacks);
    expect(stats.ok).toBe(true);
    expect((stats.result as any).focusMinutes).toBe(25);
    expect((stats.result as any).pomodoros).toBe(1);
  });

  it('C1: syncNow emits live data-changed refresh events and deduplicates concurrent calls', async () => {
    const refreshed: string[] = [];
    const unsub = onDataChanged((table) => refreshed.push(table));

    let resolveSync!: (v: any) => void;
    mockInvoke.mockImplementationOnce(
      () => new Promise((r) => { resolveSync = r; }),
    );
    const p1 = syncNow();
    const p2 = syncNow();
    resolveSync({ sent: 0, received: 2, applied: 2, conflicts: 0, media_copied: 0 });
    const [out1, out2] = await Promise.all([p1, p2]);
    expect(out1.applied).toBe(2);
    expect(out2.applied).toBe(2);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(refreshed).toContain('notes');
    expect(refreshed).toContain('alarms');
    expect(refreshed).toContain('drawings');
    expect(refreshed).toContain('recordings');

    // When applied === 0, no redundant refresh events should fire
    refreshed.length = 0;
    mockInvoke.mockResolvedValueOnce({ sent: 0, received: 0, applied: 0, conflicts: 0, media_copied: 0 });
    await syncNow();
    expect(refreshed.length).toBe(0);

    unsub();
  });

  it('Background Sync: opt-in default false, clamps interval, runs on schedule and refreshes live', async () => {
    expect(loadBackgroundSyncConfig()).toEqual({ enabled: false, intervalSec: 60 });

    const saved = await saveBackgroundSyncConfig({ enabled: true, intervalSec: 5 });
    expect(saved).toEqual({ enabled: true, intervalSec: 15 }); // clamped to min 15s

    vi.useFakeTimers();
    try {
      const outcomes: number[] = [];
      mockInvoke.mockImplementation(async (cmd: string) => {
        if (cmd === 'sync_status') {
          return { device_id: 'd1', transport: 'folder', folder: 'D:/sync', last_sync: null, pending: 0, media: false };
        }
        if (cmd === 'sync_now') {
          return { sent: 0, received: 1, applied: 1, conflicts: 0, media_copied: 0 };
        }
        return undefined;
      });

      const stop = startBackgroundSyncLoop({
        onOutcome: (o) => outcomes.push(o.applied),
      });

      await vi.advanceTimersByTimeAsync(15_000);
      expect(outcomes).toEqual([1]);

      stop();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(outcomes).toEqual([1]); // no further ticks after stop()
    } finally {
      vi.useRealTimers();
    }
  });
});
