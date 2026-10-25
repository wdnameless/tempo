// src/services/alarmIntents.ts
// Converts AI alarm drafts into persistent Alarm rows and synchronizes with scheduler.

import { applyAlarms, type Alarm } from './alarms';
import type { AlarmDraft } from './aiCompiler';

/** AlarmDraft → Alarm[] → SQLite + scheduler. Single write path for alarms from plans. */
export async function applyAlarmDrafts(drafts: AlarmDraft[]): Promise<Alarm[]> {
  if (!drafts || drafts.length === 0) {
    return [];
  }

  const alarmsToCreate: Alarm[] = drafts.map((draft, idx) => {
    const finalLabel = (draft.label || 'Будильник').slice(0, 60);
    const combinedNote = draft.note ?? null;
    return {
      id:
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `alarm_${Date.now()}_${idx}`,
      label: finalLabel,
      time: draft.time,
      repeat: draft.repeat,
      days: draft.days || [],
      date: draft.date ?? null,
      intervalMinutes: draft.intervalMinutes ?? null,
      windowStart: draft.windowStart ?? null,
      windowEnd: draft.windowEnd ?? null,
      enabled: true,
      sound: draft.sound || 'gentle',
      voicePrompt: draft.voicePrompt ?? combinedNote ?? null,
      note: combinedNote,
    };
  });

  return applyAlarms(alarmsToCreate);
}
