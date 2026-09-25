# Interfaces — alarms-overhaul

## Slice A — alarm history (owner: @fixer, zone: `src-tauri/src/storage/*`, `src/services/alarmEvents.ts`, its tests)

New table (idempotent: created for existing DBs, never dropped):
```
alarm_events(
  id TEXT PRIMARY KEY,
  alarm_id TEXT NOT NULL,        -- alarms.id, no FK cascade: history outlives the alarm
  label TEXT NOT NULL,           -- snapshot at ring time; the alarm may be renamed or deleted
  kind TEXT NOT NULL,            -- 'fired' | 'snoozed' | 'missed' | 'done'
  fired_at TEXT NOT NULL,        -- ISO-8601, the moment of the event
  updated_at TEXT NOT NULL,
  deleted_at TEXT
)
```
Service surface (consumer side = Slice C and StatsView):
```ts
// src/services/alarmEvents.ts
export type AlarmEventKind = 'fired' | 'snoozed' | 'missed' | 'done';
export interface AlarmEvent { id: string; alarmId: string; label: string; kind: AlarmEventKind; firedAt: string; }
export interface AlarmStats {
  fired: number; done: number; missed: number; snoozed: number;
  completionRate: number;        // done / max(1, fired) clamped to 0..1
  streakDays: number;            // consecutive days with ≥1 'done'
  perAlarm: Array<{ alarmId: string; label: string; fired: number; done: number }>;
}
export function recordAlarmEvent(alarmId: string, label: string, kind: AlarmEventKind): Promise<void>;
export function alarmStats(rangeDays?: number): Promise<AlarmStats>;
```
Rules: `missed` is recorded **once per alarm per day** (idempotent on open), `fired` once per ring (the app may reopen mid-ring — dedupe on `alarm_id + fired_at` minute). No scheduler change: the events are recorded from the existing listeners.

## Slice B — list, hero time, description, sound (owner: @designer, zone: `src/components/Alarms.tsx`, `AlarmEditorSheet.tsx`, `AlarmAudio.tsx`, `src/services/alarmSound.ts` (new), their tests)

```ts
// next-ring first, stable
export function sortByNextRing(alarms: Alarm[], previews: Record<string, AlarmPreview>): Alarm[];
export function formatCountdown(nextIso: string | undefined, now: Date, t: Translations): string; // «через 2 ч 15 мин», «сейчас»
// one resolution point for every ring path
export function resolveAlarmSound(alarm: Pick<Alarm,'id'|'sound'>): string; // per-alarm override else default
export const DEFAULT_SOUND_PREF = 'tempo_alarm_sound_default';
export const SOUND_OVERRIDE_PREF = (alarmId: string) => `tempo_alarm_sound_override_${alarmId}`;
```
Ownership: `Alarms.tsx` groups rows (nearest group + collapsed rest) and renders `note` in full; the sheet marks a sound as override vs default; `AlarmCenter` and the Rust payload take sound via `resolveAlarmSound`. The per-alarm `sound` column stays (it is the override).

## Slice C — ringing action + statistics (owner: @designer, zone: `src/components/AlarmCenter.tsx`, `StatsView.tsx`, `src/services/stats.ts`, their tests)
- Ringing screen gains «Сделал» next to snooze/stop → `recordAlarmEvent(id, label, 'done')`.
- StatsView gains an alarm block fed by `alarmStats()`; `stats.ts` stays the pure-metrics module (no DB access there).

## Integration (orchestrator → @fixer)
Applying the user's schedule is a data operation through `src/services/alarms.ts` (`applyAlarms`) with `note` carrying the exercise text. Nothing goes through the chat: the user asked for the schedule to be active, not proposed.
