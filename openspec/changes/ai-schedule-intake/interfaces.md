# Interfaces — ai-schedule-intake

## New modules (owner: fixer)

```ts
// src/aiIntake.ts — pure, no obsidian imports (кроме типов)
export interface IntakeDraft {
  label: string; time: string; // HH:MM
  repeat: AlarmRepeat; days: number[];
  date: string | null; intervalMinutes: number | null;
  windowStart: string | null; windowEnd: string | null;
  note: string | null;
}
export function parseLocalAlarms(prompt: string): IntakeDraft[];
export function parseIntervalSegment(text: string): IntakeDraft | null;
export type IntakePlan =
  | { ok: true; drafts: IntakeDraft[]; explanation: string }
  | { ok: false; error: string };
export function parseModelJson(raw: string): IntakePlan;
export function draftsToAlarms(drafts: IntakeDraft[], defaultSound: string): SetupAlarm[];
export const INTAKE_SYSTEM_PROMPT: string;

// src/aiClient.ts — thin transport over injected request fn
export interface ModelRequest { baseUrl: string; model: string; apiKey: string; system: string; user: string }
export type RequestFn = (req: ModelRequest) => Promise<string>; // raw completion text
export async function requestModelJson(req: ModelRequest, fn?: RequestFn): Promise<string>;
// production RequestFn in main.ts: obsidian requestUrl POST {baseUrl}/chat/completions,
// { model, messages: [system, user], response_format: { type: 'json_object' }, temperature: 0 }

// src/intakeModal.ts
export interface IntakeCallbacks {
  parseWithModel: (text: string) => Promise<IntakePlan>;
  onCreate: (alarms: SetupAlarm[]) => Promise<number>;
  hasKey: () => boolean;
}
export class IntakeModal extends Modal {
  constructor(app: App, cb: IntakeCallbacks, defaultSound: string);
}
```

## Touched seams (owner: fixer, reviewer: parent)

- `main.ts`: `openIntake()`, команда `tempo-ai-intake`, `onIntakeClick` в
  `openAlarmsPanel()`; `parseWithModel` собирает `ai`-настройки и зовёт
  `requestModelJson` + `parseModelJson`; `onCreate` — append + один `saveSettings()`.
- `settings.ts` / `PluginSettings`: `ai: { apiKey: string; baseUrl: string; model: string }`
  с дефолтами `('', 'https://openrouter.ai/api/v1', 'gpt-4o-mini')`; normalize при загрузке.
- `i18n.ts`: строки секции AI + модалки (ru/en), именование `ai*` / `intake*`.

## Contracts

- R04: модалка держит черновики локально; `settings.alarms` трогает только `onCreate`.
- Валидация: только `validateAlarmDraft`; модель/парсер невалидное время не пропускают
  (`isValidHHMM`, fallback `08:00` запрещён — ошибка вместо выдумки).
