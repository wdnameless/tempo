// src/services/liveTools.ts
// Host for Gemini Live tool calls (tempo_command, tempo_context, os_* handling).

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from './platform';
import { AICompilerService, type AIActionPlan, type ExecutionOutcome } from './aiCompiler';
import { AIGateway } from './aiGateway';
import { applyAlarmDrafts } from './alarmIntents';
import { listAlarms, computeLocalAlarmPreview } from './alarms';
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

/** Registers a handler for a Slice D dynamic tool (paired with `live_tools_register`). */
export function registerLiveToolHandler(name: string, handler: LiveToolHandler): void {
  dynamicHandlers.set(name, handler);
}

/** Removes a dynamic tool handler; idempotent, unknown names are ignored. */
export function unregisterLiveToolHandler(name: string): void {
  dynamicHandlers.delete(name);
}
/** Full application context: active screen, timer state, and nearest future alarm. */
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

  let answered = false;
  const sendResult = async (payload: { ok: boolean; result?: unknown; error?: string; explanation: string }) => {
    if (answered) return;
    answered = true;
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
