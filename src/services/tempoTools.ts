// src/services/tempoTools.ts
// Unified A1–A4 direct TEMPO domain tool contract & verified executors.
// Delegates exclusively to canonical domain services (notes, alarms, timer,
// tasks, events, recordings, stats) — never creates parallel storage or mimics GUI clicks.

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { emitDataChanged } from './appEvents';
import {
  listNotes,
  createNoteDetailed,
  updateNote,
  deleteNote,
  noteByPath,
  NotePersistenceError,
} from './notes';
import {
  listAlarms,
  saveAlarm,
  deleteAlarm,
  toggleAlarm,
  computeLocalAlarmPreview,
  type Alarm,
  type AlarmRepeat,
} from './alarms';
import { applyAlarmDrafts } from './alarmIntents';
import {
  generateAlarmImage,
  getAlarmMedia,
  saveAlarmMediaFromUrl,
  setAlarmMedia,
} from './alarmMedia';
import { TimerService, MIN_MINUTES, MAX_MINUTES, type TimerMode } from './timer';
import { listRecordings, getRecording } from './recordings';
import { listSessions } from './sessionStore';
import { dayKey, totalFocusedSec, pomodoroCount, currentStreak } from './stats';
import type { AIActionPlan, ExecutionOutcome } from './aiCompiler';
import type { NoteItem } from '../types';

export const CANONICAL_NAVIGABLE_SCREENS = [
  'live',
  'dashboard',
  'alarms',
  'notes',
  'drawings',
  'recordings',
  'stats',
  'stt',
  'translate',
  'interview',
  'settings',
] as const;

export type NavigableScreenId = (typeof CANONICAL_NAVIGABLE_SCREENS)[number];

export interface TempoToolContractMeta {
  name: string;
  domain: 'notes' | 'alarms' | 'timer' | 'navigation' | 'recordings' | 'stats';
  mutating: boolean;
  requiresConfirmOnDestructive: boolean;
}

/** Single-source-of-truth contract table for direct TEMPO webview tools (A1). */
export const TEMPO_DIRECT_TOOL_CONTRACTS: readonly TempoToolContractMeta[] = [
  { name: 'tempo_notes_search', domain: 'notes', mutating: false, requiresConfirmOnDestructive: false },
  { name: 'tempo_notes_read', domain: 'notes', mutating: false, requiresConfirmOnDestructive: false },
  { name: 'tempo_notes_update', domain: 'notes', mutating: true, requiresConfirmOnDestructive: false },
  { name: 'tempo_notes_open', domain: 'notes', mutating: false, requiresConfirmOnDestructive: false },
  { name: 'tempo_notes_delete', domain: 'notes', mutating: true, requiresConfirmOnDestructive: true },
  { name: 'tempo_alarms_list', domain: 'alarms', mutating: false, requiresConfirmOnDestructive: false },
  { name: 'tempo_alarms_manage', domain: 'alarms', mutating: true, requiresConfirmOnDestructive: true },
  { name: 'tempo_timer', domain: 'timer', mutating: true, requiresConfirmOnDestructive: false },
  { name: 'tempo_navigate', domain: 'navigation', mutating: false, requiresConfirmOnDestructive: false },
  { name: 'tempo_recordings', domain: 'recordings', mutating: false, requiresConfirmOnDestructive: false },
  { name: 'tempo_stats', domain: 'stats', mutating: false, requiresConfirmOnDestructive: false },
] as const;

const DIRECT_TOOL_NAME_SET = new Set(TEMPO_DIRECT_TOOL_CONTRACTS.map((c) => c.name));

export function isDirectTempoTool(name: string): boolean {
  return DIRECT_TOOL_NAME_SET.has(name);
}

export interface DirectToolExecutionResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  explanation: string;
  outcome?: ExecutionOutcome;
}

export interface DirectToolHostCallbacks {
  confirm: (plan: AIActionPlan) => Promise<boolean>;
  getCurrentScreen: () => string | null;
  setCurrentScreen: (screen: string | null) => void;
}

function asTrimmedString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function snippet(text: string, maxChars = 180): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars)}…` : clean;
}

async function resolveUniqueNote(
  idArg: string,
  titleArg: string,
): Promise<
  | { status: 'found'; note: NoteItem }
  | { status: 'not_found' }
  | { status: 'ambiguous'; candidates: Array<{ id: string; title: string; updatedAt: string }> }
> {
  const all = await listNotes();
  if (idArg) {
    const byId = all.find((n) => n.id === idArg || n.path === idArg);
    return byId ? { status: 'found', note: byId } : { status: 'not_found' };
  }
  if (!titleArg) return { status: 'not_found' };
  const needle = titleArg.toLowerCase();
  const exact = all.filter((n) => n.title.trim().toLowerCase() === needle);
  if (exact.length === 1) return { status: 'found', note: exact[0] };
  if (exact.length > 1) {
    return {
      status: 'ambiguous',
      candidates: exact.slice(0, 8).map((n) => ({ id: n.id, title: n.title, updatedAt: n.updatedAt })),
    };
  }
  const partial = all.filter(
    (n) => n.title.toLowerCase().includes(needle) || n.body.toLowerCase().includes(needle),
  );
  if (partial.length === 1) return { status: 'found', note: partial[0] };
  if (partial.length > 1) {
    return {
      status: 'ambiguous',
      candidates: partial.slice(0, 8).map((n) => ({ id: n.id, title: n.title, updatedAt: n.updatedAt })),
    };
  }
  return { status: 'not_found' };
}

function alarmSchedule(args: Record<string, unknown>, previous?: Alarm) {
  const repeat = args.repeat === undefined ? previous?.repeat ?? 'once' : asTrimmedString(args.repeat);
  if (!['once', 'daily', 'days', 'date', 'interval'].includes(repeat)) return null;
  const days = args.days ?? previous?.days ?? [];
  const date = args.date === undefined ? previous?.date : asTrimmedString(args.date);
  const intervalMinutes = args.intervalMinutes ?? previous?.intervalMinutes;
  if (repeat === 'days' && (!Array.isArray(days) || !days.length ||
      days.some((day) => !Number.isInteger(day) || day < 0 || day > 6))) return null;
  if (repeat === 'date' && (!date || !/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) return null;
  if (repeat === 'interval' && (typeof intervalMinutes !== 'number' ||
      !Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440)) return null;
  return {
    repeat: repeat as AlarmRepeat,
    days: repeat === 'days' && Array.isArray(days) ? days : [],
    date: repeat === 'date' ? date : null,
    intervalMinutes: repeat === 'interval' && typeof intervalMinutes === 'number' ? intervalMinutes : null,
  };
}

const SUMMARY_WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'] as const;

function formatAlarmSummary(alarm: Alarm, now: Date) {
  const preview = computeLocalAlarmPreview(alarm, 1, now);
  const media = getAlarmMedia(alarm.id);
  const daysLabel =
    alarm.repeat === 'days' && alarm.days.length > 0
      ? [...alarm.days]
          .sort((a, b) => a - b)
          .map((d) => SUMMARY_WEEKDAYS[d] ?? String(d))
          .join(', ')
      : alarm.repeat;
  return {
    id: alarm.id,
    label: alarm.label,
    time: alarm.time,
    repeat: alarm.repeat,
    days: alarm.days,
    daysLabel,
    date: alarm.date ?? null,
    enabled: alarm.enabled,
    note: alarm.note ? snippet(alarm.note, 200) : null,
    hasMedia: Boolean(media?.src),
    ...(media?.name ? { mediaName: media.name } : {}),
    nextFire: preview.next[0] ?? null,
  };
}

/**
 * Executes a registered A2–A4 direct TEMPO tool with strict input validation,
 * confirmation gates on destructive/bulk writes, and post-write read-back verification.
 */
export async function executeDirectTempoTool(
  name: string,
  args: Record<string, unknown>,
  callbacks: DirectToolHostCallbacks,
): Promise<DirectToolExecutionResult> {
  // ---------------- A2: NOTES ----------------
  if (name === 'tempo_notes_search') {
    const query = asTrimmedString(args.query).toLowerCase();
    const limit = clampInt(args.limit, 10, 1, 15);
    const all = await listNotes();
    const filtered = query
      ? all.filter(
          (n) => n.title.toLowerCase().includes(query) || n.body.toLowerCase().includes(query),
        )
      : all;
    const items = filtered.slice(0, limit).map((n) => ({
      id: n.id,
      title: n.title || 'Без названия',
      updatedAt: n.updatedAt,
      pinned: Boolean(n.pinned),
      snippet: snippet(n.body, 140),
    }));
    return {
      ok: true,
      result: { count: filtered.length, returned: items.length, notes: items },
      explanation:
        items.length === 0
          ? query
            ? `По запросу «${args.query}» заметки не найдены.`
            : 'Заметок пока нет.'
          : `Найдено заметок: ${filtered.length} (показано ${items.length}).`,
    };
  }

  if (name === 'tempo_notes_read') {
    const idArg = asTrimmedString(args.id);
    const titleArg = asTrimmedString(args.title);
    if (!idArg && !titleArg) {
      return { ok: false, error: 'missing_target', explanation: 'Укажите id или название заметки для чтения.' };
    }
    const found = await resolveUniqueNote(idArg, titleArg);
    if (found.status === 'not_found') {
      return { ok: false, error: 'note_not_found', explanation: 'Заметка не найдена.' };
    }
    if (found.status === 'ambiguous') {
      return {
        ok: false,
        error: 'ambiguous_title',
        result: { candidates: found.candidates },
        explanation: `Найдено несколько заметок (${found.candidates.length}). Уточните, какую именно открыть.`,
      };
    }
    const note = found.note;
    const bodyBounded = note.body.length > 4000 ? `${note.body.slice(0, 4000)}…` : note.body;
    return {
      ok: true,
      result: {
        id: note.id,
        title: note.title,
        body: bodyBounded,
        truncated: note.body.length > 4000,
        updatedAt: note.updatedAt,
      },
      explanation: `Заметка «${note.title || note.id}» прочитана.`,
    };
  }

  if (name === 'tempo_notes_update') {
    const mode = asTrimmedString(args.mode) || 'append';
    const body = typeof args.body === 'string' ? args.body : '';
    const newTitle = asTrimmedString(args.newTitle);
    const idArg = asTrimmedString(args.id);
    const titleArg = asTrimmedString(args.title);

    if (mode === 'daily') {
      if (!body.trim()) {
        return { ok: false, error: 'invalid_note', explanation: 'Укажите текст для ежедневной заметки.' };
      }
      const todayKey = dayKey(new Date());
      const dailyPath = `${todayKey}.md`;
      const existing = await noteByPath(dailyPath);
      if (existing) {
        const nextBody = existing.body ? `${existing.body}\n\n${body}` : body;
        const updated = await updateNote(existing.id, { body: nextBody, plainText: true });
        emitDataChanged('notes', [updated.id]);
        const verified = (await listNotes()).find((n) => n.id === updated.id);
        return {
          ok: Boolean(verified),
          result: { id: updated.id, title: updated.title, verified: Boolean(verified), mode: 'daily_append' },
          explanation: `Добавлено в ежедневную заметку «${updated.title || todayKey}».`,
        };
      }
      try {
        const created = await createNoteDetailed({ title: todayKey, body, path: dailyPath });
        emitDataChanged('notes', [created.note.id]);
        return {
          ok: true,
          result: {
            id: created.note.id,
            title: created.note.title,
            indexStatus: created.indexStatus,
            mode: 'daily_create',
          },
          explanation: `Создана ежедневная заметка «${todayKey}».`,
        };
      } catch (err) {
        if (err instanceof NotePersistenceError && err.stage === 'db' && err.fileWritten) {
          return {
            ok: false,
            error: 'note_save_partial',
            result: { id: err.noteId, path: err.filePath },
            explanation: 'Файл ежедневной заметки создан, но запись в базу не подтверждена.',
          };
        }
        return { ok: false, error: 'note_save_failed', explanation: 'Не удалось сохранить ежедневную заметку.' };
      }
    }

    if (!idArg && !titleArg) {
      return { ok: false, error: 'missing_target', explanation: 'Укажите id или название заметки для изменения.' };
    }
    if (!body && !newTitle) {
      return { ok: false, error: 'invalid_patch', explanation: 'Нечего обновлять: передайте body или newTitle.' };
    }
    const found = await resolveUniqueNote(idArg, titleArg);
    if (found.status === 'not_found') {
      return { ok: false, error: 'note_not_found', explanation: 'Заметка не найдена.' };
    }
    if (found.status === 'ambiguous') {
      return {
        ok: false,
        error: 'ambiguous_title',
        result: { candidates: found.candidates },
        explanation: `Найдено несколько заметок (${found.candidates.length}). Уточните название или ID.`,
      };
    }
    const target = found.note;
    const nextBody =
      mode === 'replace'
        ? body
        : body
          ? target.body
            ? `${target.body}\n\n${body}`
            : body
          : target.body;
    const updated = await updateNote(target.id, {
      ...(newTitle ? { title: newTitle } : {}),
      ...(body ? { body: nextBody } : {}),
      plainText: true,
    });
    emitDataChanged('notes', [updated.id]);
    const readBack = (await listNotes()).find((n) => n.id === updated.id);
    const verified = Boolean(readBack && (!body || readBack.body.includes(body.trim())));
    return {
      ok: verified,
      ...(verified ? {} : { error: 'verification_failed' }),
      result: { id: updated.id, title: updated.title, verified },
      explanation: verified
        ? `Заметка «${updated.title}» обновлена.`
        : 'Обновление заметки не подтверждено повторным чтением.',
    };
  }

  if (name === 'tempo_notes_open') {
    const idArg = asTrimmedString(args.id);
    const titleArg = asTrimmedString(args.title);
    const found = await resolveUniqueNote(idArg, titleArg);
    if (found.status === 'not_found') {
      return { ok: false, error: 'note_not_found', explanation: 'Заметка не найдена.' };
    }
    if (found.status === 'ambiguous') {
      return {
        ok: false,
        error: 'ambiguous_title',
        result: { candidates: found.candidates },
        explanation: `Найдено несколько заметок (${found.candidates.length}). Уточните, какую открыть.`,
      };
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: 'notes' }));
      window.dispatchEvent(
        new CustomEvent('tempo:reveal', { detail: { kind: 'note', id: found.note.id } }),
      );
    }
    callbacks.setCurrentScreen('notes');
    return {
      ok: true,
      result: { id: found.note.id, title: found.note.title, screen: 'notes' },
      explanation: `Открыта заметка «${found.note.title}».`,
    };
  }

  if (name === 'tempo_notes_delete') {
    const idArg = asTrimmedString(args.id);
    const titleArg = asTrimmedString(args.title);
    const found = await resolveUniqueNote(idArg, titleArg);
    if (found.status === 'not_found') {
      return { ok: false, error: 'note_not_found', explanation: 'Заметка для удаления не найдена.' };
    }
    if (found.status === 'ambiguous') {
      return {
        ok: false,
        error: 'ambiguous_title',
        result: { candidates: found.candidates },
        explanation: `Найдено несколько заметок (${found.candidates.length}). Уточните, какую удалить.`,
      };
    }
    const target = found.note;
    const approved = await callbacks.confirm({
      action: 'delete_note',
      confirmClass: 'danger',
      noteId: target.id,
      explanation: `Удалить заметку «${target.title || target.id}» (ID: ${target.id})?`,
    });
    if (!approved) {
      return { ok: false, error: 'declined', explanation: 'Удаление заметки отменено пользователем.' };
    }
    await deleteNote(target.id);
    emitDataChanged('notes', [target.id]);
    const stillExists = (await listNotes()).some((n) => n.id === target.id);
    return {
      ok: !stillExists,
      ...(stillExists ? { error: 'delete_not_verified' } : {}),
      result: { id: target.id, title: target.title, deleted: !stillExists },
      explanation: !stillExists
        ? `Заметка «${target.title}» удалена.`
        : 'Удаление заметки не подтверждено.',
    };
  }

  // ---------------- A2: ALARMS ----------------
  if (name === 'tempo_alarms_list') {
    const enabledOnly = args.enabledOnly === true;
    const now = new Date();
    const all = await listAlarms();
    const list = (enabledOnly ? all.filter((a) => a.enabled) : all).map((a) => formatAlarmSummary(a, now));
    return {
      ok: true,
      result: { count: list.length, alarms: list },
      explanation: list.length === 0 ? 'Будильников нет.' : `Найдено будильников: ${list.length}.`,
    };
  }

  if (name === 'tempo_alarms_manage') {
    const action = asTrimmedString(args.action);
    const idArg = asTrimmedString(args.id);
    const time = asTrimmedString(args.time);
    if ((action === 'create' || action === 'reschedule' || args.time !== undefined) &&
        !/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(time)) {
      return { ok: false, error: 'invalid_time', explanation: 'Некорректное время (00:00–23:59).' };
    }
    const timeArg = time && time.padStart(5, '0');
    const labelArg = asTrimmedString(args.label);
    const noteArg = typeof args.note === 'string' ? args.note.trim() : undefined;
    const imagePromptArg = asTrimmedString(args.imagePrompt);
    const mediaUrlArg = asTrimmedString(args.mediaUrl);
    const allFlag = args.all === true;
    const now = new Date();

    if (action === 'create_batch' || action === 'replace_batch') {
      const rawItems = Array.isArray(args.alarms) ? args.alarms : [];
      if (rawItems.length === 0) {
        return { ok: false, error: 'empty_batch', explanation: 'Передайте список будильников в параметре alarms.' };
      }
      const drafts: Array<{
        time: string;
        label: string;
        note?: string;
        imagePrompt?: string;
        mediaUrl?: string;
        repeat: AlarmRepeat;
        days: number[];
        date?: string | null;
        intervalMinutes?: number | null;
      }> = [];
      for (const raw of rawItems.slice(0, 20)) {
        if (!raw || typeof raw !== 'object') continue;
        const rec = raw as Record<string, unknown>;
        const itemTime = asTrimmedString(rec.time);
        if (!/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(itemTime)) continue;
        const schedule = alarmSchedule(rec);
        if (!schedule) continue;
        const itemLabel = asTrimmedString(rec.label) || 'Будильник';
        const itemNote = typeof rec.note === 'string' && rec.note.trim() ? rec.note.trim() : undefined;
        const itemImagePrompt = asTrimmedString(rec.imagePrompt) || undefined;
        const itemMediaUrl = asTrimmedString(rec.mediaUrl) || undefined;
        drafts.push({
          time: itemTime.padStart(5, '0'),
          label: itemLabel,
          ...(itemNote ? { note: itemNote } : {}),
          ...(itemImagePrompt ? { imagePrompt: itemImagePrompt } : {}),
          ...(itemMediaUrl ? { mediaUrl: itemMediaUrl } : {}),
          ...schedule,
        });
      }
      if (drafts.length === 0) {
        return { ok: false, error: 'invalid_batch', explanation: 'Ни один будильник в списке не прошёл проверку времени/расписания.' };
      }

      // Optional clean replacement: remove explicitly listed old duplicate/stale IDs first.
      const deleteIds = Array.isArray(args.deleteIds)
        ? args.deleteIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      let deletedCount = 0;
      if (deleteIds.length > 0) {
        for (const delId of deleteIds) {
          try {
            await deleteAlarm(delId);
            deletedCount += 1;
          } catch {
            // ignore already-deleted IDs
          }
        }
      }

      // Idempotent upsert: update matching existing alarms in place instead of spawning duplicates.
      const currentExisting = await listAlarms();
      const normLabel = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
      const toCreate: typeof drafts = [];
      const updatedAlarms: Alarm[] = [];
      const matchedIds = new Set<string>();

      for (const d of drafts) {
        const match = currentExisting.find(
          (ex) =>
            !matchedIds.has(ex.id) &&
            (normLabel(ex.label) === normLabel(d.label) ||
              (ex.time === d.time &&
                ex.repeat === d.repeat &&
                [...ex.days].sort().join(',') === [...d.days].sort().join(','))),
        );
        if (match) {
          matchedIds.add(match.id);
          const nextAlarm: Alarm = {
            ...match,
            time: d.time,
            label: d.label,
            ...(d.note !== undefined ? { note: d.note } : {}),
            repeat: d.repeat,
            days: d.days,
            date: d.date ?? null,
            intervalMinutes: d.intervalMinutes ?? null,
            enabled: true,
          };
          await saveAlarm(nextAlarm);
          if (d.mediaUrl) {
            try {
              const saved = await saveAlarmMediaFromUrl(d.mediaUrl, nextAlarm.label);
              await setAlarmMedia(match.id, saved);
            } catch {
              // ignore media error
            }
          } else if (d.imagePrompt) {
            try {
              const generated = await generateAlarmImage(d.imagePrompt, nextAlarm.label);
              await setAlarmMedia(match.id, generated);
            } catch {
              // ignore media error
            }
          }
          updatedAlarms.push(nextAlarm);
        } else {
          toCreate.push(d);
        }
      }

      const created = toCreate.length > 0 ? await applyAlarmDrafts(toCreate) : [];
      emitDataChanged('alarms');
      const stored = await listAlarms();
      const affectedIds = [...updatedAlarms.map((a) => a.id), ...created.map((c) => c.id)];
      const verified = affectedIds
        .map((id) => stored.find((a) => a.id === id))
        .filter((a): a is Alarm => Boolean(a));
      if (verified.length === 0) {
        return { ok: false, error: 'alarm_create_failed', explanation: 'Не удалось обновить/создать будильники.' };
      }
      const summaries = verified.map((a) => formatAlarmSummary(a, now));
      return {
        ok: true,
        result: {
          count: summaries.length,
          created: created.length,
          updated: updatedAlarms.length,
          deleted: deletedCount,
          alarms: summaries,
        },
        explanation: `Готово: обновлено ${updatedAlarms.length}, создано ${created.length}${deletedCount > 0 ? `, удалено старых ${deletedCount}` : ''} (${summaries.map((s) => `${s.time} ${s.label}`).join(', ')}).`,
      };
    }

    if (action === 'create') {
      const schedule = alarmSchedule(args);
      if (!schedule) return { ok: false, error: 'invalid_schedule', explanation: 'Проверьте повторение, дни, интервал или дату будильника.' };
      const created = await applyAlarmDrafts([
        {
          time: timeArg,
          label: labelArg || 'Будильник',
          ...(noteArg ? { note: noteArg } : {}),
          ...(imagePromptArg ? { imagePrompt: imagePromptArg } : {}),
          ...(mediaUrlArg ? { mediaUrl: mediaUrlArg } : {}),
          ...schedule,
        },
      ]);
      const first = created[0] && (await listAlarms()).find((alarm) => alarm.id === created[0].id);
      if (!first || first.time !== timeArg || first.repeat !== schedule.repeat) {
        return { ok: false, error: 'alarm_create_failed', explanation: 'Не удалось создать будильник.' };
      }
      const summary = formatAlarmSummary(first, now);
      return {
        ok: true,
        result: { alarm: summary },
        explanation: `Будильник «${summary.label}» установлен на ${summary.time}.`,
      };
    }

    const existing = await listAlarms();

    if (action === 'snooze') {
      const minutes = clampInt(args.snoozeMinutes, 10, 1, 120);
      const target = idArg ? existing.find((a) => a.id === idArg) : existing.find((a) => a.enabled);
      if (!target) {
        return { ok: false, error: 'alarm_not_found', explanation: 'Активный будильник для отсрочки не найден.' };
      }
      if (isTauri()) {
        await invoke('snooze_alarm', { id: target.id, minutes });
      }
      return {
        ok: true,
        result: { id: target.id, label: target.label, snoozeMinutes: minutes },
        explanation: `Будильник «${target.label}» отложен на ${minutes} мин.`,
      };
    }

    if (allFlag && (action === 'delete' || action === 'toggle')) {
      const targetList = existing;
      if (targetList.length === 0) {
        return { ok: true, result: { affected: 0 }, explanation: 'Нет будильников для изменения.' };
      }
      const verb = action === 'delete' ? 'Удалить ВСЕ' : args.enabled === false ? 'Отключить ВСЕ' : 'Включить ВСЕ';
      const approved = await callbacks.confirm(
        action === 'delete'
          ? {
              action: 'delete_alarms',
              confirmClass: 'danger',
              alarmIds: targetList.map((a) => a.id),
              explanation: `${verb} будильники (${targetList.length} шт.): ${targetList.map((a) => `${a.time} ${a.label}`).join(', ')}?`,
            }
          : {
              action: 'toggle_alarm',
              confirmClass: 'danger',
              alarmId: targetList[0].id,
              enabled: args.enabled !== false,
              explanation: `${verb} будильники (${targetList.length} шт.): ${targetList.map((a) => `${a.time} ${a.label}`).join(', ')}?`,
            },
      );
      if (!approved) {
        return { ok: false, error: 'declined', explanation: 'Массовое изменение будильников отменено.' };
      }
      for (const a of targetList) {
        if (action === 'delete') {
          await deleteAlarm(a.id);
        } else {
          await toggleAlarm(a.id, args.enabled !== false);
        }
      }
      return {
        ok: true,
        result: { affected: targetList.length, action },
        explanation: `Обновлено будильников: ${targetList.length}.`,
      };
    }

    const matches = idArg
      ? existing.filter((a) => a.id === idArg)
      : existing.filter(
          (a) =>
            (timeArg && a.time === timeArg) ||
            (labelArg && a.label.toLowerCase().includes(labelArg.toLowerCase())),
        );
    if (matches.length === 0) {
      return { ok: false, error: 'alarm_not_found', explanation: 'Будильник не найден.' };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        error: 'ambiguous_alarm',
        result: { candidates: matches.map((a) => formatAlarmSummary(a, now)) },
        explanation: `Найдено несколько будильников (${matches.length}). Уточните время или ID.`,
      };
    }
    const target = matches[0];

    if (action === 'delete') {
      const approved = await callbacks.confirm({
        action: 'delete_alarms',
        confirmClass: 'danger',
        alarmIds: [target.id],
        explanation: `Удалить будильник «${target.label}» на ${target.time} (ID: ${target.id})?`,
      });
      if (!approved) {
        return { ok: false, error: 'declined', explanation: 'Удаление будильника отменено.' };
      }
      await deleteAlarm(target.id);
      const verifiedGone = !(await listAlarms()).some((a) => a.id === target.id);
      return {
        ok: verifiedGone,
        result: { id: target.id, deleted: verifiedGone },
        explanation: verifiedGone ? `Будильник «${target.label}» (${target.time}) удалён.` : 'Удаление не подтверждено.',
      };
    }

    if (action === 'toggle') {
      const nextEnabled = typeof args.enabled === 'boolean' ? args.enabled : !target.enabled;
      await toggleAlarm(target.id, nextEnabled);
      const after = (await listAlarms()).find((a) => a.id === target.id);
      return {
        ok: Boolean(after && after.enabled === nextEnabled),
        result: { alarm: after ? formatAlarmSummary(after, now) : null },
        explanation: `Будильник «${target.label}» (${target.time}) ${nextEnabled ? 'включён' : 'выключен'}.`,
      };
    }

    if (action === 'update' || action === 'reschedule') {
      const schedule = alarmSchedule(args, target);
      if (!schedule) return { ok: false, error: 'invalid_schedule', explanation: 'Проверьте повторение, дни, интервал или дату будильника.' };
      const nextTime = timeArg || target.time;
      const nextAlarm: Alarm = {
        ...target,
        time: nextTime,
        ...(labelArg ? { label: labelArg } : {}),
        ...(noteArg !== undefined ? { note: noteArg || null } : {}),
        ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
        ...schedule,
      };
      await saveAlarm(nextAlarm);
      if (mediaUrlArg) {
        try {
          const saved = await saveAlarmMediaFromUrl(mediaUrlArg, nextAlarm.label);
          await setAlarmMedia(target.id, saved);
          emitDataChanged('alarms', [target.id]);
        } catch {
          // ignore
        }
      } else if (imagePromptArg) {
        try {
          const generated = await generateAlarmImage(imagePromptArg, nextAlarm.label);
          await setAlarmMedia(target.id, generated);
          emitDataChanged('alarms', [target.id]);
        } catch {
          // media generation failure must not revert alarm update
        }
      }
      const after = (await listAlarms()).find((a) => a.id === target.id);
      return {
        ok: Boolean(after && after.time === nextTime && after.label === nextAlarm.label &&
          after.enabled === nextAlarm.enabled && after.repeat === schedule.repeat &&
          after.days.join() === schedule.days.join() && (after.date ?? null) === (schedule.date ?? null) &&
          (after.intervalMinutes ?? null) === schedule.intervalMinutes),
        result: { alarm: after ? formatAlarmSummary(after, now) : null },
        explanation: `Будильник «${nextAlarm.label}» обновлён (${nextAlarm.time}).`,
      };
    }

    return { ok: false, error: 'unsupported_action', explanation: `Неизвестное действие будильника: ${action}.` };
  }

  // ---------------- A2: TIMER / POMODORO ----------------
  if (name === 'tempo_timer') {
    const action = asTrimmedString(args.action) || 'status';
    const rawMode = asTrimmedString(args.mode).toLowerCase();
    if (rawMode && rawMode !== 'pomodoro' && rawMode !== 'stopwatch') {
      return {
        ok: false,
        error: 'unsupported_timer_mode',
        explanation:
          'Таймер TEMPO поддерживает только режимы «pomodoro» и «stopwatch» (отдельного обратного отсчёта нет).',
      };
    }

    const mode = action === 'start' || action === 'set_mode' ? rawMode as TimerMode | '' : '';
    const minutes = action === 'start' || action === 'set_duration' ? args.minutes : undefined;
    if (action === 'set_mode' && !mode) {
      return { ok: false, error: 'unsupported_timer_mode', explanation: 'Укажите режим таймера.' };
    }
    if ((action === 'set_duration' || minutes !== undefined) &&
        (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < MIN_MINUTES ||
         minutes > MAX_MINUTES || mode === 'stopwatch')) {
      return { ok: false, error: 'duration_out_of_range', explanation: `Длительность Pomodoro должна быть от ${MIN_MINUTES} до ${MAX_MINUTES} минут.` };
    }
    const before = await TimerService.getState();
    if (mode && before.mode !== mode) {
      if (before.phase !== 'focus') {
        return { ok: false, error: 'timer_on_break', explanation: 'Сначала завершите перерыв.' };
      }
      await TimerService.setMode(mode);
    }
    if (typeof minutes === 'number') {
      const current = mode && before.mode !== mode ? await TimerService.getState() : before;
      if (current.mode !== 'pomodoro' || current.running || current.phase !== 'focus') {
        return { ok: false, error: 'timer_busy', explanation: 'Для изменения длительности приостановите фокус-сессию Pomodoro.' };
      }
      await TimerService.setDuration(minutes);
    }
    switch (action) {
      case 'status':
      case 'set_mode':
      case 'set_duration':
        break;
      case 'start':
      case 'resume':
        await TimerService.start();
        break;
      case 'pause':
        await TimerService.pause();
        break;
      case 'reset':
        await TimerService.reset();
        break;
      case 'skip_phase':
        await TimerService.skipPhase();
        break;
      default:
        return { ok: false, error: 'unsupported_action', explanation: `Неизвестное действие таймера: ${action}.` };
    }

    const snap = action === 'status' ? before : await TimerService.getState();
    if ((mode && snap.mode !== mode) ||
        (typeof minutes === 'number' && snap.total_secs !== minutes * 60) ||
        (action === 'skip_phase' && snap.phase === before.phase) ||
        ((action === 'start' || action === 'resume') && !snap.running) ||
        ((action === 'pause' || action === 'reset') && snap.running)) {
      return { ok: false, error: 'timer_state_unchanged', explanation: 'Таймер не подтвердил изменение.' };
    }
    return {
      ok: true,
      result: {
        running: snap.running,
        mode: snap.mode,
        phase: snap.phase,
        remainingSec: snap.remaining_secs,
        totalSec: snap.total_secs,
        elapsedSec: snap.elapsed_secs,
      },
      explanation: snap.running
        ? `Таймер (${snap.mode}/${snap.phase}) запущен, осталось ${Math.ceil(snap.remaining_secs / 60)} мин.`
        : `Таймер (${snap.mode}/${snap.phase}) на паузе/остановлен.`,
    };
  }

  // ---------------- A3: NAVIGATION ----------------
  if (name === 'tempo_navigate') {
    const rawScreen = asTrimmedString(args.screen).toLowerCase();
    const screenAlias: Record<string, NavigableScreenId> = {
      notes: 'notes',
      заметки: 'notes',
      ноутсы: 'notes',
      alarms: 'alarms',
      будильники: 'alarms',
      dashboard: 'dashboard',
      pomodoro: 'dashboard',
      timer: 'dashboard',
      таймер: 'dashboard',
      помодоро: 'dashboard',
      drawings: 'drawings',
      рисунки: 'drawings',
      recordings: 'recordings',
      записи: 'recordings',
      stats: 'stats',
      статистика: 'stats',
      stt: 'stt',
      translate: 'translate',
      переводчик: 'translate',
      interview: 'interview',
      интервью: 'interview',
      settings: 'settings',
      настройки: 'settings',
      live: 'live',
      ai: 'live',
    };
    const resolved = screenAlias[rawScreen] ?? (CANONICAL_NAVIGABLE_SCREENS.includes(rawScreen as NavigableScreenId) ? (rawScreen as NavigableScreenId) : null);
    if (!resolved) {
      return {
        ok: false,
        error: 'screen_unavailable',
        result: { availableScreens: CANONICAL_NAVIGABLE_SCREENS },
        explanation: `Экран «${rawScreen}» недоступен в текущей версии TEMPO (доступны: ${CANONICAL_NAVIGABLE_SCREENS.join(', ')}).`,
      };
    }
    const entityId = asTrimmedString(args.entityId);
    const entityKind = asTrimmedString(args.entityKind);
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: resolved }));
      if (entityId && entityKind) {
        window.dispatchEvent(
          new CustomEvent('tempo:reveal', { detail: { kind: entityKind, id: entityId } }),
        );
      }
    }
    callbacks.setCurrentScreen(resolved);
    return {
      ok: true,
      result: { screen: resolved, entityId: entityId || null, currentScreen: callbacks.getCurrentScreen() },
      explanation: `Открыт экран «${resolved}».`,
    };
  }

  // ---------------- A4: RECORDINGS (READ-ONLY — NEVER COVERT RECORDING) ----------------
  if (name === 'tempo_recordings') {
    const action = asTrimmedString(args.action) || 'list';
    const limit = clampInt(args.limit, 10, 1, 20);
    if (action === 'get') {
      const idArg = asTrimmedString(args.id);
      if (!idArg) return { ok: false, error: 'missing_id', explanation: 'Укажите ID записи.' };
      const rec = await getRecording(idArg);
      if (!rec) return { ok: false, error: 'recording_not_found', explanation: 'Запись не найдена.' };
      return {
        ok: true,
        result: {
          id: rec.id,
          title: rec.title,
          durationSec: rec.duration_sec,
          transcriptStatus: rec.transcript_status,
          transcriptPreview: rec.transcript ? snippet(rec.transcript, 1200) : null,
        },
        explanation: `Запись «${rec.title}» получена.`,
      };
    }
    if (action === 'list') {
      const query = asTrimmedString(args.query).toLowerCase();
      const all = await listRecordings();
      const filtered = query
        ? all.filter(
            (r) =>
              r.title.toLowerCase().includes(query) ||
              (r.transcript ?? '').toLowerCase().includes(query),
          )
        : all;
      const items = filtered.slice(0, limit).map((r) => ({
        id: r.id,
        title: r.title,
        durationSec: r.duration_sec,
        updatedAt: r.updated_at,
        hasTranscript: Boolean(r.transcript),
      }));
      return {
        ok: true,
        result: { count: filtered.length, recordings: items },
        explanation: items.length === 0 ? 'Записей не найдено.' : `Найдено записей: ${filtered.length}.`,
      };
    }
    return {
      ok: false,
      error: 'recording_start_not_allowed_silently',
      explanation: 'Скрытый запуск записи запрещён; для начала записи используйте явную кнопку в разделе «Записи».',
    };
  }

  // ---------------- A4: REAL PERIOD STATS ----------------
  if (name === 'tempo_stats') {
    const days = clampInt(args.days, 7, 1, 90);
    const cutoff = Date.now() - days * 86_400_000;
    const allSessions = await listSessions();
    const periodSessions = allSessions.filter((s) => Date.parse(s.started_at) >= cutoff);
    const focusSec = totalFocusedSec(periodSessions);
    const pomodoros = pomodoroCount(periodSessions);
    const streak = currentStreak(allSessions);
    return {
      ok: true,
      result: {
        days,
        focusMinutes: Math.round(focusSec / 60),
        pomodoros,
        streakDays: streak,
      },
      explanation: `За ${days} дн.: фокус ${Math.round(focusSec / 60)} мин (${pomodoros} помодоро), серия ${streak} дн.`,
    };
  }

  return { ok: false, error: 'unrecognised', explanation: `Неизвестный инструмент «${name}».` };
}
