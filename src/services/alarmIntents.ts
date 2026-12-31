// src/services/alarmIntents.ts
// Converts AI alarm drafts into persistent Alarm rows, attaches optional
// generated/remote media, and synchronizes with the scheduler.

import { applyAlarms, type Alarm } from './alarms';
import {
  generateAlarmImage,
  saveAlarmMediaFromUrl,
  setAlarmMedia,
} from './alarmMedia';
import type { AlarmDraft } from './aiCompiler';

/** AlarmDraft → Alarm[] → SQLite + optional media + scheduler. Single write path for alarms from plans. */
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

  const persisted = await applyAlarms(alarmsToCreate);

  // Attach generated or remote media when requested (never fails alarm creation).
  const mediaTasks: Promise<unknown>[] = [];
  for (let i = 0; i < persisted.length; i++) {
    const alarm = persisted[i];
    const draft = drafts[i];
    if (!alarm || !draft) continue;
    const imagePrompt = draft.imagePrompt?.trim();
    const mediaUrl = draft.mediaUrl?.trim();
    if (imagePrompt) {
      mediaTasks.push(
        generateAlarmImage(imagePrompt, alarm.label)
          .then((att) => setAlarmMedia(alarm.id, att))
          .catch(() => {
            if (mediaUrl) {
              return saveAlarmMediaFromUrl(mediaUrl, alarm.label)
                .then((att) => setAlarmMedia(alarm.id, att))
                .catch(() => {});
            }
          }),
      );
    } else if (mediaUrl) {
      mediaTasks.push(
        saveAlarmMediaFromUrl(mediaUrl, alarm.label)
          .then((att) => setAlarmMedia(alarm.id, att))
          .catch(() => {}),
      );
    }
  }
  if (mediaTasks.length > 0) {
    await Promise.allSettled(mediaTasks);
  }

  return persisted;
}
