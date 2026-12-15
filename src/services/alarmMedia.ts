import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { isTauri } from './platform';
import { AIGateway } from './aiGateway';
import { getPref } from './settings';
import type { AlarmRepeat } from './alarms';

export type AlarmMediaKind = 'image' | 'gif' | 'video';

export interface AlarmMediaAttachment {
  src: string;
  kind: AlarmMediaKind;
  name?: string;
}

export interface GeneratedAlarmDraft {
  time: string;
  label: string;
  note: string;
  repeat: AlarmRepeat;
  days: number[];
}

const ALARM_MEDIA_KEY = 'tempo_alarm_media_v1';

export function detectMediaKind(pathOrUrl: string): AlarmMediaKind {
  const lower = pathOrUrl.trim().toLowerCase().split('?')[0];
  if (lower.endsWith('.gif')) return 'gif';
  if (
    lower.endsWith('.mp4') ||
    lower.endsWith('.webm') ||
    lower.endsWith('.mov') ||
    lower.endsWith('.mkv') ||
    lower.endsWith('.m4v')
  ) {
    return 'video';
  }
  return 'image';
}

export function resolveAlarmMediaSrc(src: string): string {
  const trimmed = src.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:')
  ) {
    return trimmed;
  }
  if (isTauri()) {
    return convertFileSrc(trimmed, 'tempo-media');
  }
  return trimmed;
}

function readAllMedia(): Record<string, AlarmMediaAttachment> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(ALARM_MEDIA_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, AlarmMediaAttachment>) : {};
  } catch {
    return {};
  }
}

export function isLocalAlarmMediaPath(src: string): boolean {
  return /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(src.trim());
}

function mediaPathKey(src: string): string {
  return src.trim().replace(/\\/g, '/').toLowerCase();
}

export function getAlarmMedia(alarmId: string): AlarmMediaAttachment | null {
  return readAllMedia()[alarmId] ?? null;
}

/** Persist the association first. Only the displaced file can become an orphan. */
export async function setAlarmMedia(
  alarmId: string,
  attachment: AlarmMediaAttachment | null,
): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    const all = readAllMedia();
    const previous = all[alarmId]?.src?.trim();
    if (attachment?.src.trim()) {
      all[alarmId] = attachment;
    } else {
      if (!all[alarmId]) return false;
      delete all[alarmId];
    }
    window.localStorage.setItem(ALARM_MEDIA_KEY, JSON.stringify(all));

    if (!previous || !isTauri() || !isLocalAlarmMediaPath(previous)) return false;
    const target = mediaPathKey(previous);
    if (Object.values(all).some((item) => mediaPathKey(item.src) === target)) return false;
    return await invoke<boolean>('delete_alarm_media_file', { path: previous });
  } catch {
    // Storage or file cleanup failure must not block scheduler synchronization.
    return false;
  }
}

export async function pickAlarmMediaFile(): Promise<AlarmMediaAttachment | null> {
  if (!isTauri()) return null;
  try {
    const selected = await invoke<{ name: string; path: string; mime: string } | null>('pick_alarm_media_file');
    if (!selected || !selected.path.trim()) return null;
    return {
      src: selected.path,
      kind: detectMediaKind(selected.path),
      name: selected.name || selected.path.split(/[/\\]/).pop() || selected.path,
    };
  } catch {
    return null;
  }
}

function normalizeTime(raw: string): string | null {
  const m = raw.trim().match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Deterministic local fallback parser for natural-language task schedules. */
export function parseScheduleLocally(prompt: string): GeneratedAlarmDraft[] {
  const chunks = prompt
    .split(/[\n;]+|,(?=\s*(?:\d{1,2}[:.]\d{2}|в\s+\d{1,2}))/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const out: GeneratedAlarmDraft[] = [];
  let fallbackHour = 9;

  for (const chunk of chunks) {
    const timeMatch = chunk.match(/(?:в\s*)?(\d{1,2})[:.](\d{2})/i) || chunk.match(/в\s*(\d{1,2})\s*(?:ч|час|утра|дня|вечера)?/i);
    let time = '';
    let label = chunk;
    if (timeMatch) {
      const hh = Number(timeMatch[1]);
      const mm = timeMatch[2] ? Number(timeMatch[2]) : 0;
      const norm = normalizeTime(`${hh}:${String(mm).padStart(2, '0')}`);
      if (norm) {
        time = norm;
        label = chunk.replace(timeMatch[0], '').replace(/^[\s\-–—:]+|[\s\-–—:]+$/g, '').trim();
      }
    }
    if (!time) {
      time = `${String(fallbackHour % 24).padStart(2, '0')}:00`;
      fallbackHour += 2;
    }
    if (!label) label = 'Запланированная задача';
    const daily = /каждый день|ежедневно|daily/i.test(chunk);
    const weekdays = /по будням|будни|weekdays/i.test(chunk);
    out.push({
      time,
      label: label.slice(0, 80),
      note: chunk,
      repeat: weekdays ? 'days' : daily ? 'daily' : 'once',
      days: weekdays ? [1, 2, 3, 4, 5] : [],
    });
  }

  return out;
}

/**
 * Uses the configured AI model (`AIGateway`) to turn a free-form task description
 * into structured Tempo alarms, falling back cleanly to local parsing when offline
 * or when no AI key is configured.
 */
export async function generateAiAlarmSchedule(prompt: string): Promise<GeneratedAlarmDraft[]> {
  const clean = prompt.trim();
  if (!clean) return [];

  try {
    const hasKey = await AIGateway.hasKey().catch(() => false);
    if (hasKey) {
      const baseUrl = getPref<string>('tempo_ai_base_url', 'https://api.openai.com/v1');
      const model = getPref<string>('tempo_ai_model', 'gpt-4o-mini');
      const text = await AIGateway.generateCompletion(
        'You convert a user task description into a JSON array of alarms. Return ONLY valid JSON array: [{"time":"HH:MM","label":"short title","note":"clear step-by-step instructions when alarm rings","repeat":"once|daily|days","days":[1,2,3,4,5]}]. Use 24h HH:MM.',
        clean,
        { baseUrl, model },
      );
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (Array.isArray(parsed)) {
          const valid: GeneratedAlarmDraft[] = [];
          for (const item of parsed) {
            if (!item || typeof item !== 'object') continue;
            const time = normalizeTime(String(item.time ?? ''));
            const label = String(item.label ?? '').trim();
            if (!time || !label) continue;
            const rep = item.repeat === 'daily' || item.repeat === 'days' ? item.repeat : 'once';
            const days = Array.isArray(item.days)
              ? item.days.filter((d: unknown): d is number => typeof d === 'number' && d >= 0 && d <= 6)
              : [];
            valid.push({
              time,
              label: label.slice(0, 80),
              note: String(item.note ?? label).trim(),
              repeat: rep,
              days: rep === 'days' ? (days.length > 0 ? days : [1, 2, 3, 4, 5]) : [],
            });
          }
          if (valid.length > 0) return valid;
        }
      }
    }
  } catch {
    // Graceful fallback to deterministic local schedule parser
  }

  return parseScheduleLocally(clean);
}
