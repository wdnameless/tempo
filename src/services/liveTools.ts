// src/services/liveTools.ts
// Host for Gemini Live tool calls (tempo_command, tempo_context, os_* handling).

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './platform';
import { AICompilerService, type AIActionPlan, type ExecutionOutcome } from './aiCompiler';
import { AIGateway } from './aiGateway';
import { applyAlarmDrafts } from './alarmIntents';
import { listAlarms, computeLocalAlarmPreview } from './alarms';
import { emitDataChanged } from './appEvents';
import { createNoteDetailed, NotePersistenceError } from './notes';
import { executeDirectTempoTool, isDirectTempoTool } from './tempoTools';
import { getPref } from './settings';
import { DEFAULT_AI_SETTINGS } from './store';
import type { TimerSnapshot } from './timer';
import type { AISettings } from '../types';
import type { LiveToolCall } from './liveVoice';

export type { LiveToolCall };

export interface TempoContext {
  screen: string | null;
  timer: { running: boolean; remainingSec: number; label: string | null } | null;
  nextAlarm: { label: string; at: string } | null;
}

let currentScreen: string | null = null;

export function setCurrentScreen(screen: string | null): void {
  currentScreen = screen;
}

/** Handler for a webview-hosted dynamic tool: receives raw args, returns a JSON-able result. */
export type LiveToolHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

const dynamicHandlers = new Map<string, LiveToolHandler>();

interface ToolWirePayload {
  ok: boolean;
  result?: unknown;
  error?: string;
  stage?: string;
  persisted?: boolean | 'file_only';
  explanation: string;
  [key: string]: unknown;
}

const MAX_CALL_CACHE = 128;
const inFlightCallIds = new Set<string>();
const completedCallCache = new Map<string, ToolWirePayload>();

function cacheCompletedCall(id: string, payload: ToolWirePayload): void {
  if (!id) return;
  if (completedCallCache.has(id)) return;
  if (completedCallCache.size >= MAX_CALL_CACHE) {
    const oldest = completedCallCache.keys().next().value;
    if (oldest !== undefined) completedCallCache.delete(oldest);
  }
  completedCallCache.set(id, payload);
}

/** Clears the per-session call-id idempotency cache (on session reset or in tests). */
export function resetLiveToolCallCache(): void {
  inFlightCallIds.clear();
  completedCallCache.clear();
}

/** Registers a handler for a Slice D dynamic tool (paired with `live_tools_register`). */
export function registerLiveToolHandler(name: string, handler: LiveToolHandler): void {
  dynamicHandlers.set(name, handler);
}

/** Removes a dynamic tool handler; idempotent, unknown names are ignored. */
export function unregisterLiveToolHandler(name: string): void {
  dynamicHandlers.delete(name);
}
/** Application context: active screen, timer state, and nearest future alarm. */
export async function readTempoContext(): Promise<TempoContext> {
  const screen: string | null = currentScreen;

  let timer: TempoContext['timer'] = null;
  if (isTauri()) {
    try {
      // Wire shape is `TimerSnapshot` from services/timer.ts: snake_case keys, no
      // `label` field at all. Inventing a `label`/`remainingSec` pair here yields
      // `undefined` on every read, which the model then reports as "no timer".
      const raw = await invoke<TimerSnapshot>('timer_get_state');
      if (raw && typeof raw === 'object') {
        timer = {
          running: Boolean(raw.running),
          remainingSec: typeof raw.remaining_secs === 'number' ? raw.remaining_secs : 0,
          // The timer has phases, not labels. Reporting the phase is honest; a
          // user-authored label would have to come from somewhere that does not exist.
          label: typeof raw.phase === 'string' ? raw.phase : null,
        };
      }
    } catch {
      timer = null;
    }
  }

  let nextAlarm: TempoContext['nextAlarm'] = null;
  try {
    const alarms = await listAlarms();
    const now = new Date();
    let nearestTime = Infinity;

    for (const alarm of alarms) {
      if (!alarm.enabled) continue;
      // `AlarmPreview.next` holds ISO-8601 local strings, so compare parsed dates:
      // lexicographic order would break across month boundaries.
      const firstNext = computeLocalAlarmPreview(alarm, 1, now).next[0];
      if (!firstNext) continue;
      const firingTime = new Date(firstNext).getTime();
      if (firingTime > now.getTime() && firingTime < nearestTime) {
        nearestTime = firingTime;
        nextAlarm = { label: alarm.label || 'Будильник', at: firstNext.slice(11, 16) };
      }
    }
  } catch {
    nextAlarm = null;
  }

  return {
    screen,
    timer,
    nextAlarm,
  };
}

export interface LiveToolHostOptions {
  /** Prompt user confirmation and return approval decision. */
  confirm: (plan: AIActionPlan) => Promise<boolean>;
  /** UI callback after executing an action. */
  onOutcome?: (outcome: ExecutionOutcome) => void;
}

/**
 * Handles a single tool call from the live session and returns response via live_tool_result.
 */
export async function handleLiveToolCall(call: LiveToolCall, opts: LiveToolHostOptions): Promise<void> {
  // Backend-handled actions (`os_*`, `web_*`, `mcp_*`, `fs_*`, `git_*`, etc.) are
  // executed by Rust directly; `live://tool` carries `backendHandled: true` solely
  // so HUD / overlays can display real-time tool activity icons.
  if (call.name.startsWith('os_') || call.backendHandled === true) {
    return;
  }

  // Idempotency guard (A0): a redelivered call.id while in-flight is ignored,
  // and a redelivered call.id after completion replays the exact cached result
  // without re-running side effects (never creates duplicate notes/alarms).
  if (call.id && inFlightCallIds.has(call.id)) {
    return;
  }
  if (call.id && completedCallCache.has(call.id)) {
    const cached = completedCallCache.get(call.id)!;
    try {
      await invoke('live_tool_result', { id: call.id, result: cached });
    } catch {
      // Ignore outside desktop runtime
    }
    return;
  }

  if (call.id) inFlightCallIds.add(call.id);

  let answered = false;
  const sendResult = async (payload: ToolWirePayload) => {
    if (answered) return;
    answered = true;
    if (call.id) {
      cacheCompletedCall(call.id, payload);
    }
    try {
      await invoke('live_tool_result', {
        id: call.id,
        result: payload,
      });
    } catch {
      // In test environments or browser dev, ignore invoke failures
    }
  };

  try {
    if (call.name === 'tempo_context') {
      const ctx = await readTempoContext();
      await sendResult({
        ok: true,
        ...ctx,
        explanation: 'Контекст приложения получен.',
      });
      return;
    }

    if (isDirectTempoTool(call.name)) {
      const outcome = await executeDirectTempoTool(call.name, call.args ?? {}, {
        confirm: opts.confirm,
        getCurrentScreen: () => currentScreen,
        setCurrentScreen,
      });
      await sendResult({
        ok: outcome.ok,
        ...(outcome.result !== undefined ? { result: outcome.result } : {}),
        ...(outcome.error ? { error: outcome.error } : {}),
        explanation: outcome.explanation,
      });
      if (outcome.outcome) {
        opts.onOutcome?.(outcome.outcome);
      }
      return;
    }

    const commandText = call.name === 'tempo_command' && typeof call.args?.command === 'string'
      ? call.args.command.trim() : '';
    const dictation = commandText.match(/^(?:пожалуйста[,\s]+)?(?:(?:запиши|записать|добавь|сохрани)\s+в\s+(?:заметки|ноутсы|ноутс|notes)|(?:создай|создать|добавь)\s+заметку|create\s+(?:a\s+)?note|(?:save|add|write)\s+(?:to|in)\s+notes)(?=$|[\s:,.!—–])\s*[:,.!—–]?\s*/iu);
    if (call.name === 'tempo_create_note' || dictation) {
      const body = dictation ? commandText.slice(dictation[0].length) : call.args?.body;
      const title = dictation ? undefined : call.args?.title;
      if (typeof body !== 'string' || !body.trim() || (title !== undefined && typeof title !== 'string')) {
        await sendResult({ ok: false, error: 'invalid_note', explanation: 'Что записать в заметки?' });
        return;
      }
      const heading = title?.trim() || 'Голосовая заметка';
      const safeTitle = Array.from(heading.split(/\r?\n/, 1)[0]).slice(0, 64).join('');
      try {
        const detailed = await createNoteDetailed({ title: safeTitle, body });
        const note = detailed.note;
        if (!note?.id) {
          await sendResult({
            ok: false,
            error: 'note_save_failed',
            stage: 'unknown',
            explanation: 'Не удалось подтвердить сохранение заметки. Проверьте раздел «Заметки».',
          });
          return;
        }
        emitDataChanged('notes', [note.id]);
        const explanation =
          detailed.indexStatus === 'stale'
            ? `Заметка «${note.title}» сохранена, но поиск/ссылки не обновились.`
            : `Заметка «${note.title}» сохранена.`;
        const resultObj: Record<string, unknown> = { id: note.id, title: note.title };
        if (detailed.indexStatus === 'stale') {
          resultObj.indexStatus = 'stale';
          resultObj.warnings = detailed.warnings;
        }
        await sendResult({
          ok: true,
          result: resultObj,
          explanation,
        });
        opts.onOutcome?.({
          action: 'create_note',
          explanation,
          createdNote: note,
        });
      } catch (err: unknown) {
        if (err instanceof NotePersistenceError && err.stage === 'db' && err.fileWritten) {
          await sendResult({
            ok: false,
            error: 'note_save_partial',
            stage: 'db',
            persisted: 'file_only',
            result: { id: err.noteId, path: err.filePath },
            explanation: `Файл заметки создан (${err.filePath ?? ''}), но запись в базу не подтверждена. Проверьте раздел «Заметки» перед повтором.`,
          });
          return;
        }
        await sendResult({
          ok: false,
          error: 'note_save_failed',
          stage: err instanceof NotePersistenceError ? err.stage : 'file',
          persisted: false,
          explanation: 'Не удалось подтвердить сохранение заметки. Проверьте раздел «Заметки».',
        });
      }
      return;
    }

    if (call.name === 'tempo_command') {
      const command = typeof call.args?.command === 'string' ? call.args.command : '';
      if (!command.trim()) {
        await sendResult({
          ok: false,
          error: 'unrecognised',
          explanation: 'Команда не распознана: пустой ввод.',
        });
        return;
      }

      let plan: AIActionPlan | null = null;
      try {
        const local = AICompilerService.compileLocalIntent(command);
        if (local && local.action !== 'noop') {
          plan = local;
        }
      } catch {
        plan = null;
      }

      if (!plan) {
        let hasKey = false;
        try {
          hasKey = await AIGateway.hasKey();
        } catch {
          hasKey = false;
        }

        if (hasKey) {
          try {
            // The copilot's endpoint/model come from the same prefs the drawer reads,
            // and the defaults must be the canonical ones: a hand-written
            // `https://api.openai.com/v1` here would send a user who configured
            // OpenRouter to a provider they never chose.
            const aiSettings: AISettings = {
              apiKey: '',
              baseUrl: getPref<string>('tempo_ai_base_url', DEFAULT_AI_SETTINGS.baseUrl),
              model: getPref<string>('tempo_ai_model', DEFAULT_AI_SETTINGS.model),
            };
            const remote = await AICompilerService.compileIntent(command, aiSettings);
            if (remote && remote.action !== 'noop') {
              plan = remote;
            }
          } catch {
            plan = null;
          }
        }
      }

      if (!plan) {
        await sendResult({
          ok: false,
          error: 'unrecognised',
          explanation: 'Команда не распознана.',
        });
        return;
      }

      if (plan.action === 'create_alarms') {
        try {
          const created = await applyAlarmDrafts(plan.alarms ?? []);
          const times = created.map((a) => a.time);
          const explanation = plan.explanation || `Создан будильник на ${times.join(', ')}.`;
          opts.onOutcome?.({
            action: 'create_alarms',
            explanation,
            // SAFETY: Map Alarm to AlarmDraft by converting null note to undefined
            alarms: created.map((a) => ({ ...a, note: a.note ?? undefined })),
          });
          await sendResult({
            ok: true,
            result: { times, created: times },
            explanation,
          });
        } catch (err: unknown) {
          await sendResult({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            explanation: 'Не удалось создать будильники.',
          });
        }
        return;
      }

      if (plan.confirmClass === 'danger') {
        let approved = false;
        try {
          approved = await opts.confirm(plan);
        } catch {
          approved = false;
        }
        if (!approved) {
          await sendResult({
            ok: false,
            error: 'declined',
            explanation: 'Действие отменено пользователем.',
          });
          return;
        }
      }

      try {
        const outcome = await AICompilerService.executeAction(plan);
        opts.onOutcome?.(outcome);
        await sendResult({
          ok: !outcome.error,
          ...(outcome.error ? { error: outcome.error } : { result: outcome }),
          explanation: outcome.explanation,
        });
      } catch (err: unknown) {
        await sendResult({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          explanation: 'Ошибка выполнения действия.',
        });
      }
      return;
    }

    // Slice D dynamic tools: a registered handler answers before the
    // `unrecognised` fallback. Without this the whole register/unregister
    // surface is dead — the model calls a registered tool and the host
    // immediately errors.
    const dynamic = dynamicHandlers.get(call.name);
    if (dynamic) {
      try {
        const result = await dynamic(call.args ?? {});
        await sendResult({
          ok: true,
          result,
          explanation: `Инструмент «${call.name}» выполнен.`,
        });
      } catch (err: unknown) {
        await sendResult({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          explanation: `Ошибка инструмента «${call.name}».`,
        });
      }
      return;
    }

    await sendResult({
      ok: false,
      error: 'unrecognised',
      explanation: `Неизвестный инструмент «${call.name}».`,
    });
  } catch (err: unknown) {
    await sendResult({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      explanation: 'Внутренняя ошибка обработки инструмента.',
    });
  } finally {
    if (call.id) inFlightCallIds.delete(call.id);
  }
}

/**
 * Subscribes to live://tool and handles calls. Returns unlisten function.
 */
export function installLiveToolHost(opts: LiveToolHostOptions): () => void {
  let active = true;
  let unlistenFn: (() => void) | null = null;

  if (isTauri()) {
    void listen<LiveToolCall>('live://tool', async (event) => {
      if (!active) return;
      await handleLiveToolCall(event.payload, opts);
    }).then((unlisten) => {
      if (!active) {
        unlisten();
      } else {
        unlistenFn = unlisten;
      }
    });
  }

  return () => {
    active = false;
    if (unlistenFn) {
      unlistenFn();
      unlistenFn = null;
    }
  };
}
