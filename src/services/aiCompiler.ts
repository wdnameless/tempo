import { AISettings, TaskItem, NoteItem, ListItem } from '../types';
import { asString, isRecord } from '../types/guards';
import { AIGateway } from './aiGateway';
import { listTasks, createTask, listLists, createList, updateTask, deleteTask, deleteList, moveTask, type UpdateTaskPatch } from './tasks';
import { listNotes, createNote, deleteNote, updateNote } from './notes';
import { buildDay, dayKey } from './day';
import { listRecordings, saveRecording, deleteRecording } from './recordings';
import { emitDataChanged } from './appEvents';
import { I18nService } from './i18n';
import { listAlarms, saveAlarm, deleteAlarm, toggleAlarm, type Alarm, type AlarmRepeat } from './alarms';
import { listEvents, createLocalEvent, updateLocalEvent, deleteEvent } from './events';
import { googleCalendarStatus, disconnectGoogleCalendar } from './integrations';
import { ensureDailyNote } from './vault';
import { recordAlarmEvent } from './alarmEvents';
import { listSessions } from './sessionStore';
import {
  listTimeEntries,
  listClients,
  listProjects,
  addClient,
  deleteClient,
  addProject,
  updateProject,
  deleteProject,
  addTimeEntry,
  updateTimeEntry,
  deleteTimeEntry,
  markInvoiced,
  invoiceFromWeek,

} from './billing';
import { getSetting, setSetting, SETTINGS_ALLOW_LIST, getPref, setPref } from './settings';
import { TimerService } from './timer';
import { startFocusAudio, stopFocusAudio, type FocusSoundId } from './focusAudio';
import { startRecording, stopRecording } from './recorder';
import { transcribeRecording } from './transcribe';
import { downloadModel, deleteModel } from './stt';
import { translateText } from './translate';
import { createPreset, deletePreset } from './translatePresets';
import { addTranslateRule } from './translateRules';
import { exportSetupToFile } from './setupExport';
import { StoreService } from './store';


const kbDocsRaw = import.meta.glob<string>(
  '../../docs/assistant/{ru,en}/*.md',
  { query: '?raw', import: 'default', eager: true }
);
export type { ChatMessage } from '../types';

export interface TaskDraft {
  title: string;
  dueDate?: string | null;
  listName?: string | null;
  priority?: number;
}

export interface ListDraft {
  name: string;
  color?: string | null;
}

export interface NoteDraft {
  title: string;
  body: string;
}

export interface DayPlanDraft {
  tasks: Array<{
    title: string;
    dueDate?: string | null;
    startAt?: string | null;
    plannedMinutes?: number | null;
  }>;
}

export interface AlarmDraft {
  label: string;
  time: string; // "HH:MM"
  repeat: AlarmRepeat;
  days?: number[];
  date?: string | null;
  intervalMinutes?: number | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  sound?: string;
  note?: string;
}

export type AlarmPlanItem = AlarmDraft;

// Interfaces.md §1: Action confirmation classes
export type ActionConfirmClass = 'safe' | 'danger';

export interface BaseActionPlan {
  thought?: string;
  confirmClass?: ActionConfirmClass;
  explanation: string;
  reply?: string;
  task?: TaskDraft;
  list?: ListDraft;
  note?: NoteDraft;
  plan?: DayPlanDraft;
  alarms?: AlarmDraft[];
  answer?: string;
  key?: string;
  value?: unknown;
}

// Discriminated union of ALL actions matching interfaces.md §1
export type AIActionPlan =
  // Alarms & Planning
  | (BaseActionPlan & { action: 'create_alarms'; alarms?: AlarmDraft[] })
  | (BaseActionPlan & { action: 'update_alarm'; alarmId: string; time?: string; label?: string; enabled?: boolean; note?: string })
  | (BaseActionPlan & { action: 'delete_alarms'; alarmIds: string[] })
  | (BaseActionPlan & { action: 'toggle_alarm'; alarmId: string; enabled: boolean })
  | (BaseActionPlan & { action: 'snooze_alarm'; alarmId: string; minutes?: number })
  | (BaseActionPlan & { action: 'build_plan'; plan?: DayPlanDraft })

  // Tasks & Lists
  | (BaseActionPlan & { action: 'create_task'; title?: string; listId?: string; dueDate?: string; priority?: number; task?: TaskDraft })
  | (BaseActionPlan & { action: 'update_task'; taskId: string; title?: string; dueDate?: string; priority?: number })
  | (BaseActionPlan & { action: 'complete_task'; taskId: string })
  | (BaseActionPlan & { action: 'uncomplete_task'; taskId: string })
  | (BaseActionPlan & { action: 'delete_task'; taskId: string })
  | (BaseActionPlan & { action: 'move_task'; taskId: string; targetListId: string })
  | (BaseActionPlan & { action: 'search_tasks'; query: string; listId?: string; done?: boolean })
  | (BaseActionPlan & { action: 'create_list'; name: string; color?: string; list?: ListDraft })
  | (BaseActionPlan & { action: 'delete_list'; listId: string })

  // Notes & Vault
  | (BaseActionPlan & { action: 'create_note'; title: string; content?: string; body?: string; tags?: string[]; note?: NoteDraft })
  | (BaseActionPlan & { action: 'update_note'; noteId: string; title?: string; content?: string; body?: string })
  | (BaseActionPlan & { action: 'delete_note'; noteId: string })
  | (BaseActionPlan & { action: 'open_daily_note'; date?: string })
  | (BaseActionPlan & { action: 'search_notes'; query: string })

  // Events & Calendar
  | (BaseActionPlan & { action: 'create_event'; title: string; startTime: string; endTime?: string; date: string })
  | (BaseActionPlan & { action: 'update_event'; eventId: string; title?: string; startTime?: string; endTime?: string })
  | (BaseActionPlan & { action: 'delete_event'; eventId: string })
  | (BaseActionPlan & { action: 'get_calendar_status' })
  | (BaseActionPlan & { action: 'connect_gcal' })
  | (BaseActionPlan & { action: 'disconnect_gcal' })

  // Timer & Focus
  | (BaseActionPlan & { action: 'start_timer'; durationSeconds: number; label?: string })
  | (BaseActionPlan & { action: 'pause_timer' })
  | (BaseActionPlan & { action: 'reset_timer' })
  | (BaseActionPlan & { action: 'start_stopwatch'; label?: string })
  | (BaseActionPlan & { action: 'stop_stopwatch' })
  | (BaseActionPlan & { action: 'start_pomodoro'; workMinutes?: number; breakMinutes?: number })
  | (BaseActionPlan & { action: 'switch_focus_sound'; sound: 'rain' | 'waves' | 'forest' | 'white_noise' | 'none' })

  // Media, STT & Transcribe
  | (BaseActionPlan & { action: 'start_recording'; mode: 'audio' | 'screen' })
  | (BaseActionPlan & { action: 'stop_recording' })
  | (BaseActionPlan & { action: 'transcribe_recording'; recordingId: string; model?: string })
  | (BaseActionPlan & { action: 'delete_recording'; recordingId: string })
  | (BaseActionPlan & { action: 'download_stt_model'; modelId: string })
  | (BaseActionPlan & { action: 'delete_stt_model'; modelId: string })

  // Translation
  | (BaseActionPlan & { action: 'translate_text'; text: string; targetLang: string; preset?: string })
  | (BaseActionPlan & { action: 'save_translate_preset'; name: string; tone: string; targetLang: string })
  | (BaseActionPlan & { action: 'save_glossary_entry'; sourceTerm: string; targetTerm: string; langPair: string })
  | (BaseActionPlan & { action: 'delete_translate_preset'; presetId: string })

  // Billing
  | (BaseActionPlan & { action: 'create_client'; name: string; email?: string; currency?: string })
  | (BaseActionPlan & { action: 'create_project'; clientId: string; name: string; hourlyRate?: number })
  | (BaseActionPlan & { action: 'update_project'; projectId: string; name?: string; hourlyRate?: number })
  | (BaseActionPlan & { action: 'delete_project'; projectId: string })
  | (BaseActionPlan & { action: 'create_time_entry'; projectId: string; durationMinutes: number; description?: string })
  | (BaseActionPlan & { action: 'update_time_entry'; entryId: string; durationMinutes?: number; description?: string })
  | (BaseActionPlan & { action: 'delete_time_entry'; entryId: string })
  | (BaseActionPlan & { action: 'generate_invoice'; clientId: string; entryIds: string[] })
  | (BaseActionPlan & { action: 'delete_client'; clientId: string })
  | (BaseActionPlan & { action: 'delete_invoice'; invoiceId: string })

  // Backup & Navigation
  | (BaseActionPlan & { action: 'create_backup' })
  | (BaseActionPlan & { action: 'list_backups' })
  | (BaseActionPlan & { action: 'restore_backup'; backupId: string })
  | (BaseActionPlan & { action: 'export_setup' })
  | (BaseActionPlan & { action: 'navigate_to_screen'; screenId: ScreenId })

  // Settings
  | (BaseActionPlan & { action: 'get_setting'; key: string })
  | (BaseActionPlan & { action: 'set_setting'; key: string; value: unknown })

  // Conversational
  | (BaseActionPlan & { action: 'answer'; text?: string; answer?: string })
  | (BaseActionPlan & { action: 'noop' });

export const DANGER_ACTIONS: Record<string, true> = {
  delete_alarms: true,
  delete_task: true,
  delete_list: true,
  delete_note: true,
  delete_event: true,
  disconnect_gcal: true,
  delete_recording: true,
  delete_stt_model: true,
  delete_translate_preset: true,
  delete_project: true,
  delete_time_entry: true,
  delete_client: true,
  restore_backup: true,
};

export function getActionConfirmClass(action: string): ActionConfirmClass {
  return DANGER_ACTIONS[action] ? 'danger' : 'safe';
}

export const BASE_ACTIONS: Record<string, true> = {
  create_task: true,
  create_list: true,
  create_note: true,
  build_plan: true,
  create_alarms: true,
  delete_alarms: true,
  delete_task: true,
  complete_task: true,
  delete_note: true,
  toggle_alarm: true,
  answer: true,
  noop: true,
};

export const ZERO_ARG_ACTIONS: Record<string, true> = {
  get_calendar_status: true,
  connect_gcal: true,
  disconnect_gcal: true,
  pause_timer: true,
  reset_timer: true,
  stop_stopwatch: true,
  stop_recording: true,
  create_backup: true,
  list_backups: true,
  export_setup: true,
  noop: true,
};

export const SINGLE_ID_ACTIONS: Record<string, string> = {
  complete_task: 'taskId',
  uncomplete_task: 'taskId',
  delete_task: 'taskId',
  delete_list: 'listId',
  delete_note: 'noteId',
  delete_event: 'eventId',
  delete_recording: 'recordingId',
  download_stt_model: 'modelId',
  delete_stt_model: 'modelId',
  delete_translate_preset: 'presetId',
  delete_project: 'projectId',
  delete_time_entry: 'entryId',
  delete_client: 'clientId',
  restore_backup: 'backupId',
  navigate_to_screen: 'screenId',
  get_setting: 'key',
};

// Every executable action. Unknown/hallucinated action names fall back to noop in parseActionJson.
export const KNOWN_ACTIONS: Record<string, true> = {
  create_alarms: true,
  update_alarm: true,
  delete_alarms: true,
  toggle_alarm: true,
  snooze_alarm: true,
  create_task: true,
  update_task: true,
  complete_task: true,
  uncomplete_task: true,
  delete_task: true,
  move_task: true,
  search_tasks: true,
  create_list: true,
  delete_list: true,
  create_note: true,
  update_note: true,
  delete_note: true,
  open_daily_note: true,
  search_notes: true,
  create_event: true,
  update_event: true,
  delete_event: true,
  get_calendar_status: true,
  connect_gcal: true,
  disconnect_gcal: true,
  start_timer: true,
  pause_timer: true,
  reset_timer: true,
  start_stopwatch: true,
  stop_stopwatch: true,
  start_pomodoro: true,
  switch_focus_sound: true,
  start_recording: true,
  stop_recording: true,
  transcribe_recording: true,
  delete_recording: true,
  download_stt_model: true,
  delete_stt_model: true,
  translate_text: true,
  save_translate_preset: true,
  save_glossary_entry: true,
  delete_translate_preset: true,
  create_client: true,
  create_project: true,
  update_project: true,
  delete_project: true,
  create_time_entry: true,
  update_time_entry: true,
  delete_time_entry: true,
  generate_invoice: true,
  delete_client: true,
  create_backup: true,
  list_backups: true,
  restore_backup: true,
  export_setup: true,
  navigate_to_screen: true,
  get_setting: true,
  set_setting: true,
  answer: true,
  noop: true,
 };
// Feature-flag ASSISTANT_FULL_TOOLS (default on). When off, only the 12 base actions are allowed.
export let ASSISTANT_FULL_TOOLS = true;

export function setAssistantFullTools(enabled: boolean): void {
  ASSISTANT_FULL_TOOLS = enabled;
}

export function isAssistantFullToolsEnabled(): boolean {
  return ASSISTANT_FULL_TOOLS;
}

// Interfaces.md §2: Universal ConfirmPreview contract
export interface ConfirmPreviewProps {
  actionPlan: AIActionPlan;
  title: string;
  description: string;
  impactDetails?: Array<{ label: string; value: string }>;
  isDestructive: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}


export interface ExecutionOutcome {
  action: AIActionPlan['action'];
  explanation: string;
  createdTasks?: TaskItem[];
  createdList?: ListItem;
  createdNote?: NoteItem;
  alarms?: Array<AlarmPlanItem | AlarmDraft>;
  answer?: string;
  error?: string;
  value?: unknown;
  expected?: string;
  example?: unknown;
}

// Interfaces.md §4: Knowledge Base Topic Router (R07, R12)
export type KBSectorId =
  | 'alarms'
  | 'tasks_lists'
  | 'notes_vault'
  | 'pomodoro_focus'
  | 'recordings_stt'
  | 'translator'
  | 'billing'
  | 'calendar_events'
  | 'settings_backup';

export interface KBSectionMeta {
  id: KBSectorId;
  fileName: string;
  keywords: string[];
  title: { ru: string; en: string };
}

export const KB_SECTIONS: KBSectionMeta[] = [
  {
    id: 'alarms',
    fileName: '01_alarms.md',
    keywords: ['будильник', 'будильники', 'расписани', 'snooze', 'отложить', 'alarm', 'alarms', 'интервал', 'звонок', 'сигнал'],
    title: { ru: 'Будильники и расписания', en: 'Alarms and Schedules' },
  },
  {
    id: 'tasks_lists',
    fileName: '02_tasks_lists.md',
    keywords: ['задач', 'список', 'списки', 'подзадач', 'приоритет', 'task', 'tasks', 'subtask', 'list', 'lists', 'priority', 'чекбокс'],
    title: { ru: 'Задачи и списки', en: 'Tasks and Lists' },
  },
  {
    id: 'notes_vault',
    fileName: '03_notes_vault.md',
    keywords: ['заметк', 'vault', 'markdown', 'вики-ссылк', 'wiki-link', 'wikilink', 'связать две заметки', 'связать заметки', 'обратн', 'backlink', 'ежедневн', 'дневник', 'note', 'notes', '[[', 'хранилищ'],
    title: { ru: 'Заметки и локальный Vault', en: 'Notes and Local Vault' },
  },
  {
    id: 'pomodoro_focus',
    fileName: '04_pomodoro_focus.md',
    keywords: ['помодоро', 'pomodoro', 'таймер', 'timer', 'секундомер', 'stopwatch', 'режим фокуса', 'фокус', 'focus', 'перерыв', 'фонов', 'ambient', 'белый шум', 'коричневый шум', 'дождь'],
    title: { ru: 'Помодоро и режим фокуса', en: 'Pomodoro and Focus Mode' },
  },
  {
    id: 'recordings_stt',
    fileName: '05_recordings_stt.md',
    keywords: ['whisper', 'stt', 'диктовк', 'транскриб', 'распознаван', 'голос', 'запись звука', 'запись экрана', 'микрофон', 'модел', 'оффлайн', 'без интернета', 'push-to-talk', 'recording', 'transcribe', 'dictation', 'speech'],
    title: { ru: 'Запись и распознавание речи (STT)', en: 'Recordings and Speech-to-Text (STT)' },
  },
  {
    id: 'translator',
    fileName: '06_translator.md',
    keywords: ['перевод', 'переводчик', 'ocr', 'пресет', 'глоссари', 'тональност', 'translate', 'translator', 'glossary', 'preset', 'экранный'],
    title: { ru: 'Переводчик и экранный OCR', en: 'Translator and Screen OCR' },
  },
  {
    id: 'billing',
    fileName: '07_billing.md',
    keywords: ['биллинг', 'счёт', 'счет', 'инвойс', 'invoice', 'клиент', 'ставк', 'табель', 'timesheet', 'billable', 'lemon squeezy', 'оплат', 'billing', 'client', 'rate_cents', 'учет времени', 'учёт времени'],
    title: { ru: 'Биллинг и учёт времени', en: 'Billing and Time Tracking' },
  },
  {
    id: 'calendar_events',
    fileName: '08_calendar_events.md',
    keywords: ['календар', 'google calendar', 'gcal', 'событи', 'сетк', 'allday', 'весь день', 'calendar', 'event', 'events'],
    title: { ru: 'Календарь и события', en: 'Calendar and Events' },
  },
  {
    id: 'settings_backup',
    fileName: '09_settings_backup.md',
    keywords: ['настройк', 'бэкап', 'резервн', 'экспорт', 'тема', 'тему', 'акцент', 'горяч', 'клавиш', 'хотке', 'shortcut', 'api-ключ', 'ключ openai', 'ключ ии', 'вставить ключ', 'api key', 'красная зона', 'red zone', 'папку данных', 'data folder', 'sync', 'синхронизац', 'rollover', 'backup', 'settings', 'export setup'],
    title: { ru: 'Настройки, бэкап и Красная зона', en: 'Settings, Backup, and Red Zone' },
  },
];

function getDocContent(lang: 'ru' | 'en', fileName: string): string {
  for (const [key, value] of Object.entries(kbDocsRaw)) {
    if (key.includes(`/${lang}/`) && key.endsWith(fileName)) {
      return value;
    }
  }
  return '';
}

const KB_DOCS_RU: Record<KBSectorId, string> = Object.fromEntries(
  KB_SECTIONS.map((s) => [s.id, getDocContent('ru', s.fileName)])
) as Record<KBSectorId, string>;

const KB_DOCS_EN: Record<KBSectorId, string> = Object.fromEntries(
  KB_SECTIONS.map((s) => [s.id, getDocContent('en', s.fileName)])
) as Record<KBSectorId, string>;

const KB_TRUNCATE_MARKER = '\n... [TRUNCATED]';
const KB_MAX_CHARS = 2048;


export function defaultKBSectionResolver(prompt: string): string | null {
  const trimmed = (prompt || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  // Direct imperative action commands without help/question markers do not inject KB docs
  const hasHelpCue = /(?:^|[\s,;:«"'(])(?:как|где|что|почему|зачем|можно\s+ли|подскажи|объясни|расскажи|справка|помощь|инструкци|руководств|how|where|what|why|can\s+i|help|guide|manual|explain)(?=$|[\s,;:?»"')]|[а-яёa-z]*)|\?/i.test(
    lower,
  );
  const isDirectActionCommand =
    /^(?:пожалуйста,?\s*)?(?:создай|добавь|удали|заверши|выполни|отметь|поставь|запусти|останови|переключи)\s+(?:задачу|список|будильник|заметку|событие|таймер|секундомер|запись)(?=$|[\s,;:!?.»"'])/i.test(
      lower,
    );
  if (isDirectActionCommand && !hasHelpCue) {
    return null;
  }

  let bestSection: KBSectorId | null = null;
  let bestScore = 0;

  for (const section of KB_SECTIONS) {
    let score = 0;
    for (const kw of section.keywords) {
      if (lower.includes(kw.toLowerCase())) {
        score += kw.includes(' ') ? 2 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestSection = section.id;
    }
  }

  if (!bestSection || bestScore === 0) {
    return null;
  }

  const lang = I18nService.getLang();
  const rawDoc = lang === 'en' ? KB_DOCS_EN[bestSection] : KB_DOCS_RU[bestSection];
  if (!rawDoc) return null;
  return rawDoc.length > KB_MAX_CHARS
    ? rawDoc.slice(0, KB_MAX_CHARS - KB_TRUNCATE_MARKER.length) + KB_TRUNCATE_MARKER
    : rawDoc;
}

export type KBSectionResolver = (prompt: string) => Promise<string | null> | (string | null);
let kbResolver: KBSectionResolver | null = defaultKBSectionResolver;

export function registerKBSectionResolver(resolver: KBSectionResolver | null): void {
  kbResolver = resolver;
}

export async function resolveKBSection(prompt: string): Promise<string | null> {
  if (!kbResolver) return null;
  try {
    const text = await kbResolver(prompt);
    if (!text) return null;
    return text.length > KB_MAX_CHARS
      ? text.slice(0, KB_MAX_CHARS - KB_TRUNCATE_MARKER.length) + KB_TRUNCATE_MARKER
      : text;
  } catch {
    return null;
  }
}

export const VALID_SCREEN_IDS = [
  'dashboard',
  'day',
  'calendar',
  'alarms',
  'tasks',
  'lists',
  'notes',
  'drawings',
  'recordings',
  'stats',
  'stt',
  'translate',
  'settings',
] as const;

export type ScreenId = (typeof VALID_SCREEN_IDS)[number];

export interface BackupEntry {
  id: string;
  createdAt: string;
  data: string;
}

const PREF_ASSISTANT_BACKUPS = 'tempo_assistant_backups';
const inMemoryBackups: Record<string, BackupEntry> = {};

export function getRegisteredBackups(): BackupEntry[] {
  const stored = getPref<BackupEntry[]>(PREF_ASSISTANT_BACKUPS, []);
  const merged: Record<string, BackupEntry> = {};
  if (Array.isArray(stored)) {
    for (const item of stored) {
      if (item && typeof item.id === 'string' && typeof item.data === 'string') {
        merged[item.id] = item;
      }
    }
  }
  for (const [id, entry] of Object.entries(inMemoryBackups)) {
    merged[id] = entry;
  }
  return Object.values(merged);
}

export function isRawFilesystemPath(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return true;
  if (/[\\/]/.test(trimmed)) return true;
  if (/^[a-zA-Z]:/.test(trimmed)) return true;
  if (trimmed.includes('..')) return true;
  if (/\.(?:json|db|sqlite|bak|zip|tar|gz)$/i.test(trimmed)) return true;
  return false;
}

const SYSTEM_PROMPT = `Ты — встроенный персональный ассистент приложения Tempo. Твоя задача: анализировать запрос пользователя и возвращать строго структурированное действие в формате JSON.

Ты умеешь:
1. Создавать будильники и расписания: действие "create_alarms" со списком alarms: AlarmDraft[]. Схема AlarmDraft: { label: string, time: "HH:MM", repeat: "once"|"daily"|"days"|"date"|"interval", days?: number[], note?: string, intervalMinutes?: number, windowStart?: string, windowEnd?: string }. Правило: в label только короткое название (первое предложение/до 60 символов), описания упражнений — в note, не в label. Также умеешь обновлять будильники: действие "update_alarm" ({ alarmId: string, label?: string, time?: string, enabled?: boolean, note?: string }) — если просят поставить, изменить или добавить описание тренировок к будильнику, используй update_alarm с note.
2. Управлять задачами и списками: "create_task", "update_task", "complete_task", "uncomplete_task", "delete_task", "move_task", "search_tasks", "create_list", "delete_list".
3. Работать с заметками: "create_note", "update_note", "delete_note", "open_daily_note", "search_notes".
4. Календарь и события: "create_event", "update_event", "delete_event", "get_calendar_status", "connect_gcal", "disconnect_gcal".
5. Таймер и фокус: "start_timer", "pause_timer", "reset_timer", "start_stopwatch", "stop_stopwatch", "start_pomodoro", "switch_focus_sound".
6. Запись и речь: "start_recording", "stop_recording", "transcribe_recording", "delete_recording", "download_stt_model", "delete_stt_model".
7. Перевод: "translate_text", "save_translate_preset", "save_glossary_entry", "delete_translate_preset".
8. Биллинг: "create_client", "create_project", "update_project", "delete_project", "create_time_entry", "update_time_entry", "delete_time_entry", "generate_invoice", "delete_client". Счета удалять нельзя (immutable exports) — отказывай через "answer".
9. Бэкапы и навигация: "create_backup", "list_backups", "restore_backup", "export_setup", "navigate_to_screen".
10. Настройки: "get_setting", "set_setting" (только из allow-list).
11. Разговорные ответы: "answer", "noop".
12. Справка по системе (R07): если пользователь спрашивает, как работает функция, где находятся настройки, горячие клавиши или параметры Красной зоны (API-ключи, пути данных, sync), используй «Справочный раздел базы знаний» и возвращай действие "answer" с точным пошаговым объяснением.
13. Внешние ссылки и видео (YouTube и др.): у тебя НЕТ доступа в интернет и ты НЕ МОЖЕШЬ открывать ссылки, смотреть видео или читать страницы. Если пользователь присылает ссылку и просит проанализировать содержимое — НЕ выдумывай содержимое, НЕ говори «у меня нет доступа» сухим отказом: вежливо объясни ограничение одним предложением и сразу попроси прислать текст/транскрипт/описание, пообещав обработать его мгновенно (сохранить в будильник, задачу или заметку). Возвращай действие "answer".

Важно: возвращай РОВНО ОДНО действие за один ответ. Если просьба содержит несколько шагов, выполни первый и предложи следующий шаг в reply.
`;

const WEEKDAY_MAP: Record<string, number> = {
  вс: 0,
  воскресенье: 0,
  sun: 0,
  sunday: 0,
  пн: 1,
  понедельник: 1,
  mon: 1,
  monday: 1,
  вт: 2,
  вторник: 2,
  tue: 2,
  tuesday: 2,
  ср: 3,
  среда: 3,
  среду: 3,
  wed: 3,
  wednesday: 3,
  чт: 4,
  четверг: 4,
  thu: 4,
  thursday: 4,
  пт: 5,
  пятница: 5,
  пятницу: 5,
  fri: 5,
  friday: 5,
  сб: 6,
  суббота: 6,
  субботу: 6,
  sat: 6,
  saturday: 6,
};

function extractWeekdaysFromText(text: string): number[] {
  const lower = text.toLowerCase();
  if (lower.includes('каждый день') || lower.includes('ежедневно') || lower.includes('daily')) {
    return [0, 1, 2, 3, 4, 5, 6];
  }
  if (lower.includes('по будням') || lower.includes('в будни') || lower.includes('weekdays')) {
    return [1, 2, 3, 4, 5];
  }
  if (lower.includes('по выходным') || lower.includes('в выходные') || lower.includes('weekends')) {
    return [0, 6];
  }
  const days = new Set<number>();
  for (const [name, dayNum] of Object.entries(WEEKDAY_MAP)) {
    const regex = new RegExp(`(?:^|[\\s,;:«"'(])${name}(?:$|[\\s,;:»"')])`, 'i');
    if (regex.test(lower)) {
      days.add(dayNum);
    }
  }
  return Array.from(days).sort((a, b) => a - b);
}

export function parseIntervalSegment(text: string): AlarmDraft | null {
  let step: number | null = null;

  const halfHourMatch = text.match(/(?:каждые\s+)?(?:полчаса|пол-часа)|every\s+half\s+hour/i);
  if (halfHourMatch) {
    step = 30;
  }

  if (step === null) {
    const singleMatch = text.match(/(?:каждый|каждую|every)\s+(час|минуту|минут|hour|minute)(?=$|\s|[^\wа-яё])/i);
    if (singleMatch) {
      const unit = singleMatch[1].toLowerCase();
      step = /^(?:час|hour)$/i.test(unit) ? 60 : 1;
    }
  }

  if (step === null) {
    const numMatch = text.match(
      /(?:каждые|every)\s+(\d+)\s*(часов|часа|час|минуты|минут|мин|minutes?|hours?|ч|h|m)(?=$|\s|[^\wа-яё])/i,
    );
    if (numMatch) {
      const rawVal = parseInt(numMatch[1], 10);
      const isHours = /^(?:ч|час|часа|часов|hours?|h)$/i.test(numMatch[2]);
      step = isHours ? rawVal * 60 : rawVal;
    }
  }

  if (step === null) {
    return null;
  }

  let windowStart = '09:00';
  let windowEnd = '21:00';

  const windowMatch = text.match(
    /(?:с|from)\s*([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:до|to|по|until|-)\s*([01]?\d|2[0-3])(?::([0-5]\d))?/i,
  );
  if (windowMatch) {
    const startH = windowMatch[1].padStart(2, '0');
    const startM = windowMatch[2] ? windowMatch[2].padStart(2, '0') : '00';
    const endH = windowMatch[3].padStart(2, '0');
    const endM = windowMatch[4] ? windowMatch[4].padStart(2, '0') : '00';
    windowStart = `${startH}:${startM}`;
    windowEnd = `${endH}:${endM}`;
  }

  let label = text
    .replace(/(?:каждые\s+)?(?:полчаса|пол-часа)|every\s+half\s+hour/gi, '')
    .replace(/(?:каждый|каждую|every)\s+(?:час|минуту|минут|hour|minute)(?=$|\s|[^\wа-яё])/gi, '')
    .replace(/(?:каждые|every)\s+\d+\s*(?:часов|часа|час|минуты|минут|мин|minutes?|hours?|ч|h|m)(?=$|\s|[^\wа-яё])/gi, '')
    .replace(/(?:с|from)\s*[01]?\d(?::[0-5]\d)?\s*(?:до|to|по|until|-)\s*[01]?\d(?::[0-5]\d)?/gi, '')
    .replace(/[,\-;:]/g, ' ')
    .trim();

  label = label.replace(/^(?:напоминание|напоминай|будильник|remind|reminder)\s*:?/i, '').trim();
  label = label.replace(/^(?:чтобы|чтоб|to)\s+/i, '').trim();
  if (!label) label = 'Напоминание';
  label = label.charAt(0).toUpperCase() + label.slice(1);

  return {
    label,
    time: windowStart,
    repeat: 'interval',
    intervalMinutes: step,
    windowStart,
    windowEnd,
  };
}
export function extractLabelAndNote(text: string): { label: string; note?: string } {
  const cleaned = text
    .replace(/^[\s,;:\-—–]+/g, '')
    .replace(/[\s,;:\-—–]+$/g, '')
    .trim();

  if (!cleaned) {
    return { label: '' };
  }

  // 1. Try finding delimiter within first 60 chars:
  // Sentence ending (. ! ? followed by space/newline), colon (: followed by space/newline), or dash (— / - with spaces)
  const delimiterMatch =
    cleaned.match(/^([^\n\r.!?:\-—–]+(?:[.!?]+(?:\s+|\n+)|:\s+|\s+[-—–]\s+|\n+))([\s\S]+)$/) ||
    cleaned.match(/^([^.!?\n]+[.!?])(?:\s+|\n+)([\s\S]+)$/);
  if (delimiterMatch) {
    const rawLabel = delimiterMatch[1]
      .replace(/[.!?:\-—–\s]+$/g, '')
      .replace(/^[\s,;:\-—–]+/g, '')
      .trim();
    const rest = delimiterMatch[2].trim();
    if (rawLabel.length > 0 && rawLabel.length <= 60 && rest.length > 0) {
      const label = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
      return { label, note: rest };
    }
  }

  // 2. Short text (<= 60 chars) without remaining text
  if (cleaned.length <= 60) {
    const rawLabel = cleaned.replace(/[.!?:\-—–\s]+$/g, '').trim();
    const label = rawLabel ? rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1) : '';
    return { label };
  }

  // 3. Text exceeds 60 characters: cut at word boundary <= 60 chars, rest goes into note
  let cut = cleaned.slice(0, 61).lastIndexOf(' ');
  if (cut < 15) {
    cut = 60;
  }
  const rawLabel = cleaned.slice(0, cut).replace(/[.!?:\-—–\s]+$/g, '').trim();
  const rest = cleaned.slice(cut).replace(/^[\s,;:\-—–]+/g, '').trim();
  const label = rawLabel ? rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1) : '';

  return {
    label: label || 'Будильник',
    note: rest || undefined,
  };
}

export function parseLocalAlarms(prompt: string, now: Date = new Date()): AlarmDraft[] {
  void now;
  const lower = prompt.toLowerCase();

  // 1. Specific date format: e.g. "поставь будильник на 2026-09-25 09:00 экзамен"
  const dateMatch = prompt.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (dateMatch) {
    const timeMatch = prompt.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/);
    const time = timeMatch ? timeMatch[0].padStart(5, '0') : '09:00';
    const rawText = prompt
      .replace(dateMatch[0], '')
      .replace(/\b([01]?\d|2[0-3]):[0-5]\d\b/, '')
      .replace(/^(?:пожалуйста,?\s*)?(?:поставь|создай|добавь)?\s*(?:будильник|напоминание|alarm)?\s*(?:на|в)?\s*:?/i, '')
      .trim();
    const { label, note } = extractLabelAndNote(rawText);
    const effectiveLabel = label || 'Будильник';

    return [
      {
        label: effectiveLabel,
        time,
        repeat: 'date',
        date: dateMatch[1],
        days: [],
        ...(note ? { note } : {}),
      },
    ];
  }

  // 2. Multi-line or comma-separated schedule / workout
  // Split prefix header only on colon that is NOT inside a time like HH:MM
  const colonIndex = prompt.search(/:(?!\d)/);
  let prefixHeader = '';
  let contentBody = prompt;
  if (colonIndex !== -1) {
    prefixHeader = prompt.slice(0, colonIndex);
    contentBody = prompt.slice(colonIndex + 1);
  }

  const rawSegments = contentBody.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
  const segments: string[] = [];
  for (const rawSeg of rawSegments) {
    if (rawSeg.includes(',')) {
      const sub = rawSeg.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
      const hasMultipleCues =
        sub.filter(
          (s) =>
            /\b([01]?\d|2[0-3]):[0-5]\d\b/.test(s) ||
            /кажд|every|hour|час|мин/i.test(s) ||
            extractWeekdaysFromText(s).length > 0,
        ).length >= 2;
      if (hasMultipleCues) {
        segments.push(...sub);
        continue;
      }
    }
    segments.push(rawSeg);
  }

  const promptDays = extractWeekdaysFromText(prompt);
  const alarms: AlarmDraft[] = [];
  let pendingDays: number[] = extractWeekdaysFromText(prefixHeader);

  for (const seg of segments) {
    const intervalDraft = parseIntervalSegment(seg);
    if (intervalDraft) {
      alarms.push(intervalDraft);
      continue;
    }

    const timeMatches = seg.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g);
    if (!timeMatches || timeMatches.length === 0) {
      const foundDays = extractWeekdaysFromText(seg);
      if (foundDays.length > 0) {
        pendingDays = Array.from(new Set([...pendingDays, ...foundDays])).sort((a, b) => a - b);
      }
      continue;
    }

    const segDays = extractWeekdaysFromText(seg);
    let effectiveDays: number[];
    if (segDays.length > 0 && pendingDays.length > 0) {
      effectiveDays = Array.from(new Set([...pendingDays, ...segDays])).sort((a, b) => a - b);
      pendingDays = effectiveDays;
    } else if (segDays.length > 0) {
      effectiveDays = segDays;
    } else if (pendingDays.length > 0) {
      effectiveDays = pendingDays;
    } else {
      effectiveDays = promptDays;
    }

    for (const rawTime of timeMatches) {
      const time = rawTime.padStart(5, '0');
      let text = seg
        .replace(rawTime, '')
        .replace(/(?:^|[\s,;:«"'(])(?:понедельник|пн|вторник|вт|среда|среду|ср|четверг|чт|пятница|пятницу|пт|суббота|субботу|сб|воскресенье|вс)(?=$|[\s,;:»"')])/gi, '')
        .trim();
      text = text.replace(/^(?:в|на|во|at)\s+/i, '').trim();
      text = text
        .replace(
          /^(?:пожалуйста,?\s*)?(?:поставь|создай|добавь)?\s*(?:будильник|будильники|тренировка|тренировку|тренировки|тренирова|тренирови)?\s*:?/i,
          '',
        )
        .trim();
      text = text.replace(/^(?:в|на|во|at)\s+/i, '').trim();

      const { label, note } = extractLabelAndNote(text);
      const effectiveLabel = label || (/трениров/i.test(prompt) ? 'Тренировка' : 'Будильник');

      let repeat: AlarmRepeat = 'once';
      if (effectiveDays.length === 7 || /каждый день|ежедневно/i.test(seg) || /каждый день|ежедневно/i.test(prompt)) {
        repeat = 'daily';
      } else if (effectiveDays.length > 0) {
        repeat = 'days';
      }

      alarms.push({
        label: effectiveLabel,
        time,
        repeat,
        days: effectiveDays,
        ...(note ? { note } : {}),
      });
    }
  }

  if (alarms.length > 0) {
    return alarms;
  }

  const standaloneInterval = parseIntervalSegment(prompt);
  if (standaloneInterval) {
    return [standaloneInterval];
  }

  const anyTimes = prompt.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g);
  if (anyTimes && anyTimes.length > 0) {
    const days = extractWeekdaysFromText(prompt);
    return anyTimes.map((t) => {
      const time = t.padStart(5, '0');
      let text = prompt
        .replace(/\b([01]?\d|2[0-3]):[0-5]\d\b/g, '')
        .replace(/(?:^|[\s,;:«"'(])(?:понедельник|пн|вторник|вт|среда|среду|ср|четверг|чт|пятница|пятницу|пт|суббота|субботу|сб|воскресенье|вс)(?=$|[\s,;:»"')])/gi, '')
        .trim();
      text = text
        .replace(/^(?:пожалуйста,?\s*)?(?:поставь|создай|добавь)?\s*(?:будильник|напоминание|alarm)?\s*:?/i, '')
        .trim();
      text = text.replace(/^(?:в|на|во|at)\s+/i, '').trim();
      const { label, note } = extractLabelAndNote(text);
      const effectiveLabel = label || (/трениров/i.test(prompt) ? 'Тренировка' : 'Будильник');

      return {
        label: effectiveLabel,
        time,
        repeat: (days.length > 0 ? 'days' : 'once') as AlarmRepeat,
        days,
        ...(note ? { note } : {}),
      };
    });
  }

  if (/трениров|будильник/i.test(lower)) {
    const days = extractWeekdaysFromText(prompt);
    return [
      {
        label: /трениров/i.test(lower) ? 'Тренировка' : 'Будильник',
        time: '08:00',
        repeat: (days.length > 0 ? 'days' : 'once') as AlarmRepeat,
        days,
      },
    ];
  }

  return [];
}

/**
 * Extracts the primary action object and any following action for multi-action proposals.
 */
function pickFirstTwo(items: unknown[]): { first: Record<string, unknown>; nextAction?: Record<string, unknown> } | null {
  const valid = items.filter(isRecord);
  return valid.length > 0 ? { first: valid[0], nextAction: valid.length > 1 ? valid[1] : undefined } : null;
}

function extractActions(raw: string): { first: Record<string, unknown>; nextAction?: Record<string, unknown> } | null {
  let clean = raw.trim();
  if (clean.startsWith('```')) {
    clean = clean.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  try {
    const parsed: unknown = JSON.parse(clean);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const res = pickFirstTwo(parsed);
      if (res) return res;
    }
    if (isRecord(parsed)) {
      if (Array.isArray(parsed.actions) && parsed.actions.length > 0) {
        const res = pickFirstTwo(parsed.actions);
        if (res) return res;
      }
      return { first: parsed };
    }
  } catch {
    // Continue to regex extractor below
  }

  // Fallback for multiple JSON objects concatenated
  const matches: Record<string, unknown>[] = [];
  let depth = 0;
  let startIdx = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') {
        if (depth === 0) startIdx = i;
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0 && startIdx !== -1) {
          const slice = clean.slice(startIdx, i + 1);
          try {
            const obj: unknown = JSON.parse(slice);
            if (isRecord(obj)) matches.push(obj);
          } catch {
            // ignore malformed slice
          }
          startIdx = -1;
        }
      }
    }
  }

  if (matches.length > 0) {
    return { first: matches[0], nextAction: matches.length > 1 ? matches[1] : undefined };
  }

  return null;
}

function formatNextActionSuggestion(next: Record<string, unknown>): string {
  const act = asString(next.action, '');
  if (!act) return 'Следующим шагом могу выполнить следующее действие. Подтвердите, когда будете готовы.';
  let target = '';
  if (typeof next.title === 'string') target = ` «${next.title}»`;
  else if (typeof next.name === 'string') target = ` «${next.name}»`;
  else if (typeof next.query === 'string') target = ` «${next.query}»`;
  else if (typeof next.key === 'string') target = ` «${next.key}»`;
  else if (typeof next.sound === 'string') target = ` «${next.sound}»`;
  return `Следующим шагом могу выполнить: ${act}${target}. Подтвердите, когда будете готовы.`;
}

export class AICompilerService {
  /**
   * Safe parser for LLM responses. Extracts EXACTLY ONE action.
   * Multi-action JSON → returns the first action + reply proposing the next step.
   * Feature-flag ASSISTANT_FULL_TOOLS: if false, only 12 base actions are permitted.
   */
  public static parseActionJson(raw: string): AIActionPlan {
    const extracted = extractActions(raw);
    if (!extracted) {
      return {
        action: 'noop',
        confirmClass: 'safe',
        explanation: 'Модель вернула некорректный ответ (ошибка формата). Чат остаётся доступен.',
      };
    }

    const { first: parsed, nextAction } = extracted;

    const parsedAlarms = Array.isArray(parsed.alarms)
      ? (parsed.alarms as unknown[]).filter(isRecord).map((a) => {
          const timeRaw = asString(a.time, '08:00');
          const timeMatch = timeRaw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
          const time = timeMatch ? `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}` : '08:00';
          const repeatRaw = asString(a.repeat, 'once');
          const repeat: AlarmRepeat = (['once', 'daily', 'days', 'date', 'interval'].includes(repeatRaw)
            ? repeatRaw
            : 'once') as AlarmRepeat;
          const days = Array.isArray(a.days)
            ? a.days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
            : [];
          const windowStart = typeof a.windowStart === 'string'
            ? a.windowStart
            : typeof a.window_start === 'string'
              ? a.window_start
              : null;
          const windowEnd = typeof a.windowEnd === 'string'
            ? a.windowEnd
            : typeof a.window_end === 'string'
              ? a.window_end
              : null;
          let intervalMinutes: number | null = null;
          if (typeof a.intervalMinutes === 'number' && Number.isFinite(a.intervalMinutes)) {
            intervalMinutes = a.intervalMinutes;
          } else if (typeof a.interval_minutes === 'number' && Number.isFinite(a.interval_minutes)) {
            intervalMinutes = a.interval_minutes;
          } else if (typeof a.intervalMinutes === 'string') {
            const parsedMin = parseInt(a.intervalMinutes, 10);
            if (Number.isFinite(parsedMin)) intervalMinutes = parsedMin;
          } else if (repeat === 'interval') {
            intervalMinutes = 60;
          }
          const effectiveTime = time === '08:00' && windowStart ? windowStart : time;
          return {
            label: asString(a.label, asString(a.title, 'Будильник')),
            time: effectiveTime,
            repeat,
            days,
            date: typeof a.date === 'string' && a.date ? a.date : null,
            intervalMinutes,
            windowStart,
            windowEnd,
            sound: typeof a.sound === 'string' ? a.sound : undefined,
            note: typeof a.note === 'string' ? a.note : undefined,
          };
        })
      : undefined;

    const hasAlarms = Boolean(parsedAlarms && parsedAlarms.length > 0);
    const rawAction = asString(parsed.action, '');

    // Check feature-flag rollback: when ASSISTANT_FULL_TOOLS is off, only 12 base actions are permitted
    if (!ASSISTANT_FULL_TOOLS && rawAction && !BASE_ACTIONS[rawAction] && !hasAlarms) {
      return {
        action: 'noop',
        confirmClass: 'safe',
        explanation: `Действие «${rawAction}» отключено feature-флагом ASSISTANT_FULL_TOOLS.`,
      };
    }

    const action = hasAlarms || rawAction === 'create_alarms'
      ? 'create_alarms'
      : rawAction || 'noop';

    // Unknown/hallucinated action names fall back to noop, never echo — except
    // deliberate refusals (removed actions with immutable semantics), which answer.
    if (!KNOWN_ACTIONS[action]) {
      if (rawAction === 'delete_invoice') {
        const text =
          'Счета удалить нельзя: это неизменяемые выгрузки (immutable exports) плюс отметки invoice_ref на записях времени. Могу показать счёт или снять отметку оплаты с записей.';
        return { action: 'answer', confirmClass: 'safe', explanation: text, answer: text };
      }
      return {
        action: 'noop',
        confirmClass: 'safe',
        explanation: asString(parsed.explanation, `Неизвестное действие «${rawAction}» отклонено.`),
      };
    }

    const confirmClass: ActionConfirmClass = getActionConfirmClass(action);

    const defaultExplanation = hasAlarms
      ? 'Предлагаю настроить будильники'
      : rawAction === 'create_alarms'
        ? 'Будильники не созданы: список пуст.'
        : 'Готово';

    let explanation = asString(
      parsed.explanation,
      asString(parsed.reply, asString(parsed.answer, defaultExplanation)),
    );

    let reply = typeof parsed.reply === 'string' ? parsed.reply : undefined;

    // Multi-action: append next-step suggestion to reply and explanation
    if (nextAction) {
      const nextSuggestion = formatNextActionSuggestion(nextAction);
      reply = reply ? `${reply}\n${nextSuggestion}` : nextSuggestion;
      if (!explanation.includes(nextSuggestion)) {
        explanation = `${explanation} ${nextSuggestion}`;
      }
    }

    // Helper extractors
    const taskObj = isRecord(parsed.task) ? parsed.task : undefined;
    const taskTitle = asString(parsed.title, taskObj ? asString(taskObj.title, 'Новая задача') : 'Новая задача');
    const taskDueDate = typeof parsed.dueDate === 'string' ? parsed.dueDate : taskObj && typeof taskObj.dueDate === 'string' ? taskObj.dueDate : undefined;
    const taskListId = typeof parsed.listId === 'string' ? parsed.listId : typeof parsed.targetListId === 'string' ? parsed.targetListId : undefined;
    const taskListName = taskObj && typeof taskObj.listName === 'string' ? taskObj.listName : undefined;
    const taskPriority = typeof parsed.priority === 'number' ? parsed.priority : taskObj && typeof taskObj.priority === 'number' ? taskObj.priority : undefined;

    const listObj = isRecord(parsed.list) ? parsed.list : undefined;
    const listName = asString(parsed.name, listObj ? asString(listObj.name, 'Новый список') : 'Новый список');
    const listColor = typeof parsed.color === 'string' ? parsed.color : listObj && typeof listObj.color === 'string' ? listObj.color : undefined;

    const noteObj = isRecord(parsed.note) ? parsed.note : undefined;
    const noteTitle = asString(parsed.title, noteObj ? asString(noteObj.title, 'Заметка') : 'Заметка');
    const noteBody = asString(parsed.content, asString(parsed.body, noteObj ? asString(noteObj.body, '') : ''));

    const rawAlarmIds = Array.isArray(parsed.alarmIds)
      ? parsed.alarmIds
      : Array.isArray(parsed.alarm_ids)
        ? parsed.alarm_ids
        : typeof parsed.alarmId === 'string'
          ? [parsed.alarmId]
          : typeof parsed.alarm_id === 'string'
            ? [parsed.alarm_id]
            : undefined;
    const alarmIds = rawAlarmIds
      ? (rawAlarmIds as unknown[]).filter((x): x is string => typeof x === 'string' && x.length > 0)
      : [];

    const baseFields = {
      thought: typeof parsed.thought === 'string' ? parsed.thought : undefined,
      explanation,
      reply,
      confirmClass,
    };

    if (ZERO_ARG_ACTIONS[action]) {
      return {
        ...baseFields,
        action,
      } as unknown as AIActionPlan;
    }

    const singleIdField = SINGLE_ID_ACTIONS[action];
    if (singleIdField) {
      const snakeField = singleIdField.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      const val = asString(parsed[singleIdField], asString(parsed[snakeField], ''));
      return {
        ...baseFields,
        action,
        [singleIdField]: val,
      } as unknown as AIActionPlan;
    }

    switch (action) {
      case 'create_alarms':
        return {
          ...baseFields,
          action: 'create_alarms',
          alarms: parsedAlarms || [],
        };
      case 'update_alarm':
        return {
          ...baseFields,
          action: 'update_alarm',
          alarmId: asString(parsed.alarmId, asString(parsed.alarm_id, '')),
          time: typeof parsed.time === 'string' ? parsed.time : undefined,
          label: typeof parsed.label === 'string' ? parsed.label : undefined,
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : undefined,
          note: typeof parsed.note === 'string' ? parsed.note : undefined,
        } as AIActionPlan;
      case 'delete_alarms':
        return {
          ...baseFields,
          action: 'delete_alarms',
          alarmIds,
        };
      case 'toggle_alarm':
        return {
          ...baseFields,
          action: 'toggle_alarm',
          alarmId: asString(parsed.alarmId, asString(parsed.alarm_id, '')),
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
        };
      case 'snooze_alarm':
        return {
          ...baseFields,
          action: 'snooze_alarm',
          alarmId: asString(parsed.alarmId, asString(parsed.alarm_id, '')),
          minutes: typeof parsed.minutes === 'number' ? parsed.minutes : typeof parsed.minutes === 'string' ? parseInt(parsed.minutes, 10) : undefined,
        };
      case 'build_plan':
        return {
          ...baseFields,
          action: 'build_plan',
          plan: isRecord(parsed.plan) && Array.isArray(parsed.plan.tasks)
            ? {
                tasks: (parsed.plan.tasks as unknown[]).filter(isRecord).map((t) => ({
                  title: asString(t.title, 'Пункт плана'),
                  dueDate: typeof t.dueDate === 'string' ? t.dueDate : undefined,
                  startAt: typeof t.startAt === 'string' ? t.startAt : undefined,
                  plannedMinutes: typeof t.plannedMinutes === 'number' ? t.plannedMinutes : undefined,
                })),
              }
            : undefined,
        };
      case 'create_task':
        return {
          ...baseFields,
          action: 'create_task',
          title: taskTitle,
          listId: taskListId,
          dueDate: taskDueDate,
          priority: taskPriority,
          task: {
            title: taskTitle,
            dueDate: taskDueDate,
            listName: taskListName,
            priority: taskPriority,
          },
        };
      case 'update_task':
        return {
          ...baseFields,
          action: 'update_task',
          taskId: asString(parsed.taskId, asString(parsed.task_id, '')),
          title: typeof parsed.title === 'string' ? parsed.title : undefined,
          dueDate: typeof parsed.dueDate === 'string' ? parsed.dueDate : undefined,
          priority: typeof parsed.priority === 'number' ? parsed.priority : undefined,
        };
      case 'move_task':
        return {
          ...baseFields,
          action: 'move_task',
          taskId: asString(parsed.taskId, asString(parsed.task_id, '')),
          targetListId: asString(parsed.targetListId, asString(parsed.target_list_id, asString(parsed.listId, asString(parsed.list_id, '')))),
        };
      case 'search_tasks':
        return {
          ...baseFields,
          action: 'search_tasks',
          query: asString(parsed.query, asString(parsed.q, '')),
          listId: typeof parsed.listId === 'string' ? parsed.listId : typeof parsed.list_id === 'string' ? parsed.list_id : undefined,
          done: typeof parsed.done === 'boolean' ? parsed.done : undefined,
        };
      case 'create_list':
        return {
          ...baseFields,
          action: 'create_list',
          name: listName,
          color: listColor,
          list: { name: listName, color: listColor },
        };
      case 'create_note':
        return {
          ...baseFields,
          action: 'create_note',
          title: noteTitle,
          content: noteBody,
          body: noteBody,
          tags: Array.isArray(parsed.tags) ? (parsed.tags as string[]) : undefined,
          note: { title: noteTitle, body: noteBody },
        };
      case 'update_note':
        return {
          ...baseFields,
          action: 'update_note',
          noteId: asString(parsed.noteId, asString(parsed.note_id, '')),
          title: typeof parsed.title === 'string' ? parsed.title : undefined,
          content: typeof parsed.content === 'string' ? parsed.content : undefined,
          body: typeof parsed.body === 'string' ? parsed.body : undefined,
        };
      case 'open_daily_note':
        return {
          ...baseFields,
          action: 'open_daily_note',
          date: typeof parsed.date === 'string' ? parsed.date : undefined,
        };
      case 'search_notes':
        return {
          ...baseFields,
          action: 'search_notes',
          query: asString(parsed.query, asString(parsed.q, '')),
        };
      case 'create_event':
        return {
          ...baseFields,
          action: 'create_event',
          title: asString(parsed.title, 'Событие'),
          startTime: asString(parsed.startTime, asString(parsed.start_time, '09:00')),
          endTime: typeof parsed.endTime === 'string' ? parsed.endTime : typeof parsed.end_time === 'string' ? parsed.end_time : undefined,
          date: asString(parsed.date, ''),
        };
      case 'update_event':
        return {
          ...baseFields,
          action: 'update_event',
          eventId: asString(parsed.eventId, asString(parsed.event_id, '')),
          title: typeof parsed.title === 'string' ? parsed.title : undefined,
          startTime: typeof parsed.startTime === 'string' ? parsed.startTime : typeof parsed.start_time === 'string' ? parsed.start_time : undefined,
          endTime: typeof parsed.endTime === 'string' ? parsed.endTime : typeof parsed.end_time === 'string' ? parsed.end_time : undefined,
        };
      case 'start_timer':
        return {
          ...baseFields,
          action: 'start_timer',
          durationSeconds: typeof parsed.durationSeconds === 'number' ? parsed.durationSeconds : Number(parsed.duration_seconds) || 1500,
          label: typeof parsed.label === 'string' ? parsed.label : undefined,
        };
      case 'start_stopwatch':
        return {
          ...baseFields,
          action: 'start_stopwatch',
          label: typeof parsed.label === 'string' ? parsed.label : undefined,
        };
      case 'start_pomodoro':
        return {
          ...baseFields,
          action: 'start_pomodoro',
          workMinutes:
            typeof parsed.workMinutes === 'number'
              ? parsed.workMinutes
              : typeof parsed.work_minutes === 'number'
                ? parsed.work_minutes
                : undefined,
          breakMinutes:
            typeof parsed.breakMinutes === 'number'
              ? parsed.breakMinutes
              : typeof parsed.break_minutes === 'number'
                ? parsed.break_minutes
                : undefined,
        };
      case 'switch_focus_sound':
        return {
          ...baseFields,
          action: 'switch_focus_sound',
          sound: (['rain', 'waves', 'forest', 'white_noise', 'none'].includes(asString(parsed.sound, ''))
            ? parsed.sound
            : 'none') as 'rain' | 'waves' | 'forest' | 'white_noise' | 'none',
        };
      case 'start_recording':
        return {
          ...baseFields,
          action: 'start_recording',
          mode: parsed.mode === 'screen' ? 'screen' : 'audio',
        };
      case 'transcribe_recording':
        return {
          ...baseFields,
          action: 'transcribe_recording',
          recordingId: asString(parsed.recordingId, ''),
          model: typeof parsed.model === 'string' ? parsed.model : undefined,
        };
      case 'translate_text':
        return {
          ...baseFields,
          action: 'translate_text',
          text: asString(parsed.text, ''),
          targetLang: asString(parsed.targetLang, asString(parsed.target_lang, 'en')),
          preset: typeof parsed.preset === 'string' ? parsed.preset : undefined,
        };
      case 'save_translate_preset':
        return {
          ...baseFields,
          action: 'save_translate_preset',
          name: asString(parsed.name, ''),
          tone: asString(parsed.tone, 'neutral'),
          targetLang: asString(parsed.targetLang, 'en'),
        };
      case 'save_glossary_entry':
        return {
          ...baseFields,
          action: 'save_glossary_entry',
          sourceTerm: asString(parsed.sourceTerm, ''),
          targetTerm: asString(parsed.targetTerm, ''),
          langPair: asString(parsed.langPair, 'en-ru'),
        };
      case 'create_client':
        return {
          ...baseFields,
          action: 'create_client',
          name: asString(parsed.name, ''),
          email: typeof parsed.email === 'string' ? parsed.email : undefined,
          currency: typeof parsed.currency === 'string' ? parsed.currency : undefined,
        };
      case 'create_project':
        return {
          ...baseFields,
          action: 'create_project',
          clientId: asString(parsed.clientId, ''),
          name: asString(parsed.name, ''),
          hourlyRate: typeof parsed.hourlyRate === 'number' ? parsed.hourlyRate : undefined,
        };
      case 'update_project':
        return {
          ...baseFields,
          action: 'update_project',
          projectId: asString(parsed.projectId, ''),
          name: typeof parsed.name === 'string' ? parsed.name : undefined,
          hourlyRate: typeof parsed.hourlyRate === 'number' ? parsed.hourlyRate : undefined,
        };
      case 'create_time_entry':
        return {
          ...baseFields,
          action: 'create_time_entry',
          projectId: asString(parsed.projectId, ''),
          durationMinutes: typeof parsed.durationMinutes === 'number' ? parsed.durationMinutes : 60,
          description: typeof parsed.description === 'string' ? parsed.description : undefined,
        };
      case 'update_time_entry':
        return {
          ...baseFields,
          action: 'update_time_entry',
          entryId: asString(parsed.entryId, ''),
          durationMinutes: typeof parsed.durationMinutes === 'number' ? parsed.durationMinutes : undefined,
          description: typeof parsed.description === 'string' ? parsed.description : undefined,
        };
      case 'generate_invoice':
        return {
          ...baseFields,
          action: 'generate_invoice',
          clientId: asString(parsed.clientId, ''),
          entryIds: Array.isArray(parsed.entryIds) ? (parsed.entryIds as string[]) : [],
        };
      case 'set_setting':
        return {
          ...baseFields,
          action: 'set_setting',
          key: asString(parsed.key, ''),
          value: parsed.value,
        };
      case 'answer':
        return {
          ...baseFields,
          action: 'answer',
          text: typeof parsed.text === 'string' ? parsed.text : typeof parsed.answer === 'string' ? parsed.answer : undefined,
          answer: typeof parsed.answer === 'string' ? parsed.answer : typeof parsed.text === 'string' ? parsed.text : undefined,
        };
      case 'noop':
      default:
        return {
          ...baseFields,
          action: 'noop',
        };
    }
  }

  /**
   * Builds the comprehensive cross-domain context (R12).
   * Caps: alarms ≤200, tasks ≤500, notes ≤200 (bodies >2KB truncated), recordings ≤100 (transcripts truncated).
   * Every truncation is explicitly marked.
   */
  public static async buildDomainContext(options?: { now?: Date; prompt?: string }): Promise<Record<string, unknown>> {
    const now = options?.now || new Date();
    const [
      alarmsRaw,
      tasksRaw,
      listsRaw,
      notesRaw,
      recordingsRaw,
      eventsRaw,
      sessionsRaw,
      timeEntriesRaw,
      clientsRaw,
      projectsRaw,
    ] = await Promise.all([
      listAlarms().catch(() => []),
      listTasks().catch(() => []),
      listLists().catch(() => []),
      listNotes().catch(() => []),
      listRecordings().catch(() => []),
      listEvents().catch(() => []),
      listSessions().catch(() => []),
      listTimeEntries().catch(() => []),
      listClients().catch(() => []),
      listProjects().catch(() => []),
    ]);

    const todayStr = dayKey(now);

    // 1. Alarms cap: ≤200
    const alarmsTruncated = alarmsRaw.length > 200;
    const alarmsCapped = alarmsTruncated ? alarmsRaw.slice(0, 200) : alarmsRaw;
    const alarms = {
      total: alarmsRaw.length,
      returned: alarmsCapped.length,
      truncated: alarmsTruncated,
      items: alarmsCapped.map((a) => {
        const rawNote = a.note ?? null;
        const noteTruncated = typeof rawNote === 'string' && rawNote.length > 500;
        const note = rawNote
          ? noteTruncated
            ? rawNote.slice(0, 500) + '\n... [TRUNCATED]'
            : rawNote
          : null;
        return {
          id: a.id,
          label: a.label,
          time: a.time,
          repeat: a.repeat,
          enabled: a.enabled,
          note,
          ...(noteTruncated ? { noteTruncated: true } : {}),
        };
      }),
    };

    // 2. Tasks cap: ≤500
    const tasksTruncated = tasksRaw.length > 500;
    const tasksCapped = tasksTruncated ? tasksRaw.slice(0, 500) : tasksRaw;
    const tasks = {
      total: tasksRaw.length,
      returned: tasksCapped.length,
      truncated: tasksTruncated,
      items: tasksCapped.map((t) => ({
        id: t.id,
        title: t.title,
        dueDate: t.dueDate,
        done: t.done,
      })),
    };

    // 3. Lists
    const lists = {
      total: listsRaw.length,
      items: listsRaw.map((l) => ({ id: l.id, name: l.name })),
    };

    // 4. Notes cap: ≤200, bodies > 2KB (2048 chars) truncated
    const notesTruncated = notesRaw.length > 200;
    const notesCapped = notesTruncated ? notesRaw.slice(0, 200) : notesRaw;
    const notes = {
      total: notesRaw.length,
      returned: notesCapped.length,
      truncated: notesTruncated,
      items: notesCapped.map((n) => {
        const body = n.body ?? '';
        const bodyTruncated = body.length > 2000;
        return {
          id: n.id,
          title: n.title,
          body: bodyTruncated ? body.slice(0, 2000) + '\n... [TRUNCATED]' : body,
          truncated: bodyTruncated,
        };
      }),
    };

    // 5. Recordings cap: ≤100, transcripts > 1024 chars truncated
    const recordingsTruncated = recordingsRaw.length > 100;
    const recordingsCapped = recordingsTruncated ? recordingsRaw.slice(0, 100) : recordingsRaw;
    const recordings = {
      total: recordingsRaw.length,
      returned: recordingsCapped.length,
      truncated: recordingsTruncated,
      items: recordingsCapped.map((r) => {
        const transcript = r.transcript || '';
        const transcriptTruncated = transcript.length > 1024;
        return {
          id: r.id,
          title: r.title,
          transcript: transcriptTruncated ? transcript.slice(0, 1024) + '\n... [TRUNCATED]' : (r.transcript || null),
          hasTranscript: Boolean(r.transcript && r.transcript.trim().length > 0),
          truncated: transcriptTruncated,
        };
      }),
    };

    // 6. Events
    const events = {
      total: eventsRaw.length,
      items: eventsRaw.slice(0, 100).map((e) => ({
        id: e.id,
        title: e.title,
        startAt: e.startAt,
        endAt: e.endAt,
        allDay: e.allDay,
      })),
    };

    // 7. Timer sessions
    const timerSessions = {
      total: sessionsRaw.length,
      items: sessionsRaw.slice(0, 50).map((s) => ({
        id: s.id,
        started_at: s.started_at,
        duration_sec: s.duration_sec,
        completed: s.completed,
      })),
    };
    // 8. Invoices & Billing
    const unbilled = timeEntriesRaw.filter((e) => !e.invoice_ref);
    const billing = {
      unbilledCount: unbilled.length,
      clientsCount: clientsRaw.length,
      projectsCount: projectsRaw.length,
    };

    // 9. Allowlisted settings
    const allowlistedSettings: Record<string, unknown> = {};
    for (const key of SETTINGS_ALLOW_LIST) {
      allowlistedSettings[key] = getPref(key, null);
    }

    // 10. Day schedule items
    const daySchedule = buildDay({
      date: now,
      tasks: tasksRaw,
      events: eventsRaw,
    });
    const dayScheduleItems = daySchedule.map((i) => ({ title: i.title, startMin: i.startMin, done: i.done }));

    return {
      today: todayStr,
      alarms,
      tasks,
      lists,
      notes,
      recordings,
      events,
      timerSessions,
      billing,
      allowlistedSettings,
      dayScheduleItems,
    };
  }

  /**
   * Compiles user intent using remote LLM or deterministic local parser.
   */
  public static async compileIntent(
    prompt: string,
    settings: AISettings,
    now: Date = new Date(),
  ): Promise<AIActionPlan> {
    const trimmed = prompt.trim();
    if (!trimmed) {
      return { action: 'noop', confirmClass: 'safe', explanation: 'Пустой запрос.' };
    }

    const hasKey = Boolean(settings.apiKey && settings.apiKey.trim().length > 0) || (await AIGateway.hasKey());
    if (hasKey) {
      try {
        const contextData = await this.buildDomainContext({ now, prompt: trimmed });
        const contextInfo = JSON.stringify(contextData);

        // KB-hook: fetch relevant thematic section (≤2KB)
        const kbSection = await resolveKBSection(trimmed);

        let system = `${SYSTEM_PROMPT}\n\nТекущие активные данные приложения:\n${contextInfo}`;
        if (kbSection) {
          system += `\n\nСправочный раздел базы знаний:\n${kbSection}`;
        }

        const response = await AIGateway.generateCompletion(system, trimmed, settings);
        return this.parseActionJson(response);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const lowerMsg = msg.toLowerCase();
        if (
          lowerMsg.includes('401') ||
          lowerMsg.includes('unauthorized') ||
          lowerMsg.includes('incorrect api key') ||
          lowerMsg.includes('invalid api key')
        ) {
          return {
            action: 'noop',
            confirmClass: 'safe',
            explanation: 'Проверьте API-ключ в Settings → ключ отклонён провайдером.',
          };
        }
        return {
          action: 'noop',
          confirmClass: 'safe',
          explanation: `Ошибка обращения к ИИ: ${msg}. Попробуйте позже или используйте локальные команды.`,
        };
      }
    }

    // Offline deterministic keyword parser
    const activeAlarms = await listAlarms().catch(() => []);
    return this.compileLocalIntent(trimmed, now, activeAlarms.map((a) => a.id));
  }

  /**
   * Deterministic local fallback for common actions without an API key.
   */
  public static compileLocalIntent(prompt: string, now: Date = new Date(), allAlarmIds?: string[]): AIActionPlan {
    const lower = prompt.toLowerCase();
    const todayStr = dayKey(now);

    // Delete alarms keyword fallback
    if (
      /(?:удали(?:ть)?|delete|clear)\s+(?:все\s+|all\s+)?будильник/i.test(lower) ||
      /^(?:удали|удалить)\s+будильники?$/i.test(lower)
    ) {
      return {
        action: 'delete_alarms',
        confirmClass: 'danger',
        explanation: 'Подтвердите удаление будильников.',
        alarmIds: allAlarmIds || [],
      };
    }

    // Alarms / schedule / workout:
    const isExplicitTaskIntent =
      lower.startsWith('создай задачу') ||
      lower.startsWith('добавь задачу') ||
      lower.startsWith('новая задача') ||
      lower.startsWith('задача:') ||
      lower.startsWith('задачи:');

    const isAlarmOrWorkoutIntent =
      lower.includes('будильник') ||
      lower.includes('трениров') ||
      lower.includes('расписани') ||
      lower.includes('график') ||
      lower.includes('каждые') ||
      lower.includes('каждый час') ||
      lower.includes('каждую') ||
      lower.includes('every ') ||
      lower.includes('every') ||
      lower.includes('alarm') ||
      lower.includes('workout') ||
      lower.includes('schedule') ||
      /\b([01]?\d|2[0-3]):[0-5]\d\b/.test(prompt);

    if (!isExplicitTaskIntent && (isAlarmOrWorkoutIntent || lower.includes(':'))) {
      const alarms = parseLocalAlarms(prompt, now);
      if (alarms.length > 0) {
        const noun = alarms.length === 1 ? 'будильник' : alarms.length < 5 ? 'будильника' : 'будильников';
        return {
          action: 'create_alarms',
          confirmClass: 'safe',
          explanation: `Найдено ${alarms.length} ${noun} для настройки.`,
          reply: `Найдено ${alarms.length} ${noun} для настройки.`,
          alarms,
        };
      }
    }

    // Day plan: "распланируй день: ...", "распланируй утро: ..."
    if (lower.includes('распланируй') || lower.includes('составь план') || lower.startsWith('план:')) {
      const parts = prompt.split(/[:;]/);
      let itemsString = parts.length > 1 ? parts.slice(1).join(',') : prompt;
      if (parts.length === 1) {
        itemsString = prompt.replace(/^(?:распланируй\s+(?:день|утро|вечер|сегодня)?|составь\s+план(?:\s+на\s+день)?)/i, '');
      }
      const rawItems = itemsString
        .split(/,|\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      const planTasks = (rawItems.length > 0 ? rawItems : ['Дело 1', 'Дело 2']).map((title) => ({
        title,
        dueDate: todayStr,
      }));

      return {
        action: 'build_plan',
        confirmClass: 'safe',
        explanation: `План составлен: ${planTasks.length} задач на сегодня.`,
        plan: { tasks: planTasks },
      };
    }

    // Create task
    if (
      lower.includes('создай задачу') ||
      lower.includes('добавь задачу') ||
      lower.includes('create task') ||
      lower.includes('add task') ||
      lower.startsWith('задача:')
    ) {
      let title = prompt
        .replace(/^(?:пожалуйста,?\s*)?(?:создай|добавь)\s+задачу\s*:?/i, '')
        .replace(/^(?:please,?\s*)?(?:create|add)\s+task\s*:?/i, '')
        .replace(/^задача\s*:\s*/i, '')
        .trim();

      let targetDueDate: string | undefined = undefined;

      // NOTE: \b breaks on Cyrillic — use (^|\s)...(\s|$) guards instead.
      if (/(?:^|\s)(?:на\s+)?послезавтра(?:\s|$)/i.test(title)) {
        title = title.replace(/(?:^|\s+)(?:на\s+)?послезавтра(?:\s+|$)/gi, ' ').trim();
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
        targetDueDate = dayKey(d);
      } else if (/(?:^|\s)(?:(?:на\s+)?завтра|tomorrow)(?:\s|$)/i.test(title)) {
        title = title.replace(/(?:^|\s+)(?:(?:на\s+)?завтра|tomorrow)(?:\s+|$)/gi, ' ').trim();
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        targetDueDate = dayKey(d);
      } else if (/(?:^|\s)(?:(?:на\s+)?сегодня|today)(?:\s|$)/i.test(title)) {
        title = title.replace(/(?:^|\s+)(?:(?:на\s+)?сегодня|today)(?:\s+|$)/gi, ' ').trim();
        targetDueDate = todayStr;
      }

      if (!title) title = 'Новая задача';

      return {
        action: 'create_task',
        confirmClass: 'safe',
        explanation: `Создана задача «${title}».`,
        title,
        dueDate: targetDueDate,
        task: {
          title,
          dueDate: targetDueDate,
        },
      };
    }

    // Create list
    if (lower.includes('создай список') || lower.includes('новый список') || lower.startsWith('список:')) {
      const name = prompt
        .replace(/^(?:пожалуйста,?\s*)?(?:создай|новый)\s+список\s*:?/i, '')
        .replace(/^список\s*:\s*/i, '')
        .trim();
      return {
        action: 'create_list',
        confirmClass: 'safe',
        explanation: `Создан список «${name || 'Новый список'}».`,
        name: name || 'Новый список',
        list: { name: name || 'Новый список' },
      };
    }

    // Create note
    if (lower.includes('создай заметку') || lower.includes('добавь заметку') || lower.startsWith('заметка:')) {
      const content = prompt
        .replace(/^(?:пожалуйста,?\s*)?(?:создай|добавь)\s+заметку\s*:?/i, '')
        .replace(/^заметка\s*:\s*/i, '')
        .trim();
      const lines = content.split('\n');
      const title = lines[0]?.trim() || 'Новая заметка';
      const body = lines.slice(1).join('\n').trim();
      return {
        action: 'create_note',
        confirmClass: 'safe',
        explanation: `Создана заметка «${title}».`,
        title,
        content: body,
        body,
        note: { title, body },
      };
    }

    // Query about recordings
    if (
      lower.includes('что я говорил') ||
      lower.includes('на встрече') ||
      lower.includes('в записи') ||
      lower.includes('мои записи') ||
      lower.includes('какие записи')
    ) {
      return {
        action: 'answer',
        confirmClass: 'safe',
        explanation: 'Запрос информации по записям и транскриптам.',
      };
    }

    // Query about tasks
    if (
      lower.includes('какие задачи') ||
      lower.includes('что на сегодня') ||
      lower.includes('план на сегодня') ||
      lower.includes('список задач')
    ) {
      return {
        action: 'answer',
        confirmClass: 'safe',
        explanation: 'Запрос информации по задачам.',
      };
    }

    const t = I18nService.t();
    return {
      action: 'noop',
      confirmClass: 'safe',
      explanation: t.unrecognizedCommand || 'Команда не распознана.',
    };
  }

  /**
   * Single dispatch execution point (interfaces.md §4).
   * Executes verified actions against underlying storage/services.
   */
  public static async executeAction(actionPlan: AIActionPlan): Promise<ExecutionOutcome> {
    try {
      if (actionPlan.action === 'create_task') {
        const title = actionPlan.title || actionPlan.task?.title || 'Новая задача';
        const dueDate = actionPlan.dueDate ?? actionPlan.task?.dueDate ?? null;
        const priority = actionPlan.priority ?? actionPlan.task?.priority ?? 0;
        let targetListId = actionPlan.listId ?? null;

        if (!targetListId && actionPlan.task?.listName) {
          const activeLists = await listLists();
          const match = activeLists.find(
            (l) => l.name.toLowerCase() === actionPlan.task!.listName!.toLowerCase(),
          );
          if (match) targetListId = match.id;
        }

        const created = await createTask({
          title,
          dueDate,
          listId: targetListId,
          priority,
        });
        emitDataChanged('tasks', [created.id]);
        return {
          action: 'create_task',
          explanation: actionPlan.explanation || `Задача «${created.title}» добавлена.`,
          createdTasks: [created],
        };
      }

      if (actionPlan.action === 'create_list') {
        const name = actionPlan.name || actionPlan.list?.name || 'Новый список';
        const color = actionPlan.color ?? actionPlan.list?.color ?? null;
        const created = await createList(name, color);
        emitDataChanged('lists', [created.id]);
        return {
          action: 'create_list',
          explanation: actionPlan.explanation || `Список «${created.name}» создан.`,
          createdList: created,
        };
      }

      if (actionPlan.action === 'create_note') {
        const title = actionPlan.title || actionPlan.note?.title || 'Заметка';
        const body = actionPlan.body || actionPlan.content || actionPlan.note?.body || '';
        const created = await createNote({ title, body });
        emitDataChanged('notes', [created.id]);
        return {
          action: 'create_note',
          explanation: actionPlan.explanation || `Заметка «${created.title}» сохранена.`,
          createdNote: created,
        };
      }

      if (actionPlan.action === 'build_plan' && actionPlan.plan) {
        const createdTasks: TaskItem[] = [];
        for (const item of actionPlan.plan.tasks) {
          const created = await createTask({
            title: item.title,
            dueDate: item.dueDate ?? null,
            startAt: item.startAt ?? null,
            plannedMinutes: item.plannedMinutes ?? null,
          });
          createdTasks.push(created);
        }
        emitDataChanged('tasks', createdTasks.map((t) => t.id));
        return {
          action: 'build_plan',
          explanation: actionPlan.explanation || `План дня создан (${createdTasks.length} задач).`,
          createdTasks,
        };
      }

      if (actionPlan.action === 'create_alarms') {
        if (!actionPlan.alarms || actionPlan.alarms.length === 0) {
          return {
            action: 'noop',
            explanation:
              actionPlan.explanation && actionPlan.explanation !== 'Готово'
                ? actionPlan.explanation
                : 'Будильники не созданы: список пуст.',
          };
        }
        return {
          action: 'create_alarms',
          explanation: actionPlan.explanation || actionPlan.reply || 'Предпросмотр будильников готов к подтверждению.',
          alarms: actionPlan.alarms,
        };
      }

      if (actionPlan.action === 'complete_task') {
        await updateTask(actionPlan.taskId, { done: true });
        emitDataChanged('tasks', [actionPlan.taskId]);
        return {
          action: 'complete_task',
          explanation: actionPlan.explanation || 'Задача выполнена.',
        };
      }

      if (actionPlan.action === 'uncomplete_task') {
        await updateTask(actionPlan.taskId, { done: false });
        emitDataChanged('tasks', [actionPlan.taskId]);
        return {
          action: 'uncomplete_task',
          explanation: actionPlan.explanation || 'Задача возвращена в работу.',
        };
      }

      if (actionPlan.action === 'delete_task') {
        await deleteTask(actionPlan.taskId);
        emitDataChanged('tasks', [actionPlan.taskId]);
        return {
          action: 'delete_task',
          explanation: actionPlan.explanation || 'Задача удалена.',
        };
      }

      if (actionPlan.action === 'delete_list') {
        await deleteList(actionPlan.listId);
        emitDataChanged('lists', [actionPlan.listId]);
        return {
          action: 'delete_list',
          explanation: actionPlan.explanation || 'Список удален.',
        };
      }

      if (actionPlan.action === 'delete_note') {
        await deleteNote(actionPlan.noteId);
        emitDataChanged('notes', [actionPlan.noteId]);
        return {
          action: 'delete_note',
          explanation: actionPlan.explanation || 'Заметка удалена.',
        };
      }

      if (actionPlan.action === 'delete_alarms') {
        const ids = actionPlan.alarmIds || [];
        for (const id of ids) {
          await deleteAlarm(id);
        }
        emitDataChanged('alarms', ids);
        return {
          action: 'delete_alarms',
          explanation: actionPlan.explanation || `Удалено ${ids.length} будильников.`,
        };
      }

      if (actionPlan.action === 'toggle_alarm') {
        await toggleAlarm(actionPlan.alarmId, actionPlan.enabled);
        emitDataChanged('alarms', [actionPlan.alarmId]);
        return {
          action: 'toggle_alarm',
          explanation: actionPlan.explanation || (actionPlan.enabled ? 'Будильник включен.' : 'Будильник выключен.'),
        };
      }

      if (actionPlan.action === 'delete_event') {
        await deleteEvent(actionPlan.eventId).catch(() => {});
        emitDataChanged('events', [actionPlan.eventId]);
        return {
          action: 'delete_event',
          explanation: actionPlan.explanation || 'Событие удалено.',
        };
      }
      if (actionPlan.action === 'update_alarm') {
        const allAlarms = await listAlarms();
        const existing = allAlarms.find((a) => a.id === actionPlan.alarmId);
        const target: Alarm = existing
          ? {
              ...existing,
              ...(actionPlan.time !== undefined ? { time: actionPlan.time } : {}),
              ...(actionPlan.label !== undefined ? { label: actionPlan.label } : {}),
              ...(actionPlan.enabled !== undefined ? { enabled: actionPlan.enabled } : {}),
              ...(actionPlan.note !== undefined ? { note: actionPlan.note } : {}),
            }
          : {
              id: actionPlan.alarmId,
              label: actionPlan.label || 'Будильник',
              time: actionPlan.time || '08:00',
              repeat: 'once',
              enabled: actionPlan.enabled ?? true,
              days: [],
              sound: 'gentle',
              note: actionPlan.note ?? null,
            };
        await saveAlarm(target);
        emitDataChanged('alarms', [actionPlan.alarmId]);
        return {
          action: 'update_alarm',
          explanation: actionPlan.explanation || `Будильник «${target.label}» обновлен.`,
        };
      }

      if (actionPlan.action === 'snooze_alarm') {
        const minutes = actionPlan.minutes ?? 10;
        const allAlarms = await listAlarms();
        const existing = allAlarms.find((a) => a.id === actionPlan.alarmId);
        const label = existing ? existing.label : 'Будильник';
        await recordAlarmEvent(actionPlan.alarmId, label, 'snoozed').catch(() => {});
        emitDataChanged('alarms', [actionPlan.alarmId]);
        return {
          action: 'snooze_alarm',
          explanation: actionPlan.explanation || `Будильник «${label}» отложен на ${minutes} мин.`,
        };
      }

      if (actionPlan.action === 'update_task') {
        const patch: UpdateTaskPatch = {};
        if (actionPlan.title !== undefined) patch.title = actionPlan.title;
        if (actionPlan.dueDate !== undefined) patch.dueDate = actionPlan.dueDate;
        if (actionPlan.priority !== undefined) patch.priority = actionPlan.priority;
        const updated = await updateTask(actionPlan.taskId, patch);
        emitDataChanged('tasks', [actionPlan.taskId]);
        return {
          action: 'update_task',
          explanation: actionPlan.explanation || `Задача «${updated.title}» обновлена.`,
        };
      }

      if (actionPlan.action === 'move_task') {
        let targetListId = actionPlan.targetListId;
        const activeLists = await listLists().catch(() => []);
        const match = activeLists.find(
          (l) => l.id === targetListId || l.name.toLowerCase() === targetListId.toLowerCase(),
        );
        if (match) targetListId = match.id;
        const moved = await moveTask(actionPlan.taskId, { listId: targetListId });
        emitDataChanged('tasks', [actionPlan.taskId]);
        return {
          action: 'move_task',
          explanation: actionPlan.explanation || `Задача «${moved.title}» перемещена.`,
        };
      }

      if (actionPlan.action === 'search_tasks') {
        const allTasks = await listTasks();
        const q = (actionPlan.query || '').toLowerCase().trim();
        const matches = allTasks.filter((t) => {
          if (q && !t.title.toLowerCase().includes(q)) return false;
          if (actionPlan.listId && t.listId !== actionPlan.listId) return false;
          if (actionPlan.done !== undefined && t.done !== actionPlan.done) return false;
          return true;
        });
        emitDataChanged('tasks', matches.map((m) => m.id));
        const summary =
          matches.length > 0
            ? `Найдено задач (${matches.length}):\n` + matches.slice(0, 5).map((t) => `• ${t.title}`).join('\n')
            : `По запросу «${actionPlan.query}» задач не найдено.`;
        return {
          action: 'search_tasks',
          explanation: summary,
          answer: summary,
          createdTasks: matches,
        };
      }

      if (actionPlan.action === 'update_note') {
        const patch: { title?: string; body?: string } = {};
        if (actionPlan.title !== undefined) patch.title = actionPlan.title;
        const body = actionPlan.body !== undefined ? actionPlan.body : actionPlan.content;
        if (body !== undefined) patch.body = body;
        const updated = await updateNote(actionPlan.noteId, patch);
        emitDataChanged('notes', [actionPlan.noteId]);
        return {
          action: 'update_note',
          explanation: actionPlan.explanation || `Заметка «${updated.title}» обновлена.`,
          createdNote: updated,
        };
      }

      if (actionPlan.action === 'search_notes') {
        const allNotes = await listNotes();
        const q = (actionPlan.query || '').toLowerCase().trim();
        const matches = allNotes.filter((n) => {
          if (!q) return true;
          return n.title.toLowerCase().includes(q) || (n.body && n.body.toLowerCase().includes(q));
        });
        emitDataChanged('notes', matches.map((m) => m.id));
        const summary =
          matches.length > 0
            ? `Найдено заметок (${matches.length}):\n` + matches.slice(0, 5).map((n) => `• ${n.title}`).join('\n')
            : `По запросу «${actionPlan.query}» заметок не найдено.`;
        return {
          action: 'search_notes',
          explanation: summary,
          answer: summary,
        };
      }

      if (actionPlan.action === 'open_daily_note') {
        const targetDate = actionPlan.date || new Date().toISOString();
        const relPath = await ensureDailyNote(targetDate);
        emitDataChanged('notes', [relPath]);
        return {
          action: 'open_daily_note',
          explanation: actionPlan.explanation || `Открыта ежедневная заметка: ${relPath}`,
          answer: relPath,
        };
      }

      if (actionPlan.action === 'create_event') {
        const datePart = actionPlan.date || dayKey(new Date());
        let startAt = actionPlan.startTime;
        if (!startAt.includes('T')) {
          const timeClean = startAt.length === 5 ? startAt : startAt.padStart(5, '0');
          startAt = `${datePart}T${timeClean}:00`;
        }
        let endAt = actionPlan.endTime;
        if (endAt && !endAt.includes('T')) {
          const timeClean = endAt.length === 5 ? endAt : endAt.padStart(5, '0');
          endAt = `${datePart}T${timeClean}:00`;
        } else if (!endAt) {
          const d = new Date(startAt);
          if (!isNaN(d.getTime())) {
            const endD = new Date(d.getTime() + 60 * 60 * 1000);
            endAt = endD.toISOString();
          } else {
            endAt = startAt;
          }
        }
        const created = await createLocalEvent({
          title: actionPlan.title || 'Событие',
          startAt,
          endAt,
        });
        emitDataChanged('events', [created.id]);
        return {
          action: 'create_event',
          explanation: actionPlan.explanation || `Событие «${created.title}» добавлено в календарь.`,
        };
      }

      if (actionPlan.action === 'update_event') {
        const patch: { title?: string; startAt?: string; endAt?: string } = {};
        if (actionPlan.title !== undefined) patch.title = actionPlan.title;
        if (actionPlan.startTime !== undefined) patch.startAt = actionPlan.startTime;
        if (actionPlan.endTime !== undefined) patch.endAt = actionPlan.endTime;
        const updated = await updateLocalEvent(actionPlan.eventId, patch);
        emitDataChanged('events', [actionPlan.eventId]);
        return {
          action: 'update_event',
          explanation: actionPlan.explanation || `Событие «${updated.title}» обновлено.`,
        };
      }

      if (actionPlan.action === 'get_calendar_status') {
        const status = await googleCalendarStatus();
        const expl = status.connected
          ? 'Google Календарь подключен.'
          : 'Google Календарь не подключен.';
        emitDataChanged('events', []);
        return {
          action: 'get_calendar_status',
          explanation: expl,
          value: status,
          answer: expl,
        };
      }

      if (actionPlan.action === 'connect_gcal') {
        emitDataChanged('events', []);
        return {
          action: 'connect_gcal',
          explanation: 'Переход в Настройки → Интеграции для подключения Google Календаря.',
        };
      }

      if (actionPlan.action === 'disconnect_gcal') {
        await disconnectGoogleCalendar();
        emitDataChanged('events', []);
        return {
          action: 'disconnect_gcal',
          explanation: actionPlan.explanation || 'Google Календарь отключен.',
        };
      }

      // ==========================================
      // Wave 2 Domain 1: Timer & Focus (R01)
      // ==========================================
      if (actionPlan.action === 'start_timer') {
        const durationSec = actionPlan.durationSeconds > 0 ? actionPlan.durationSeconds : 1500;
        const minutes = Math.max(1, Math.round(durationSec / 60));
        await TimerService.setMode('pomodoro');
        await TimerService.setDuration(minutes);
        await TimerService.start();
        return {
          action: 'start_timer',
          explanation:
            actionPlan.explanation ||
            `Таймер${actionPlan.label ? ` «${actionPlan.label}»` : ''} запущен на ${minutes} мин.`,
          value: { durationSeconds: durationSec, label: actionPlan.label },
        };
      }

      if (actionPlan.action === 'pause_timer') {
        await TimerService.pause();
        return {
          action: 'pause_timer',
          explanation: actionPlan.explanation || 'Таймер поставлен на паузу.',
        };
      }

      if (actionPlan.action === 'reset_timer') {
        await TimerService.reset();
        return {
          action: 'reset_timer',
          explanation: actionPlan.explanation || 'Таймер сброшен.',
        };
      }

      if (actionPlan.action === 'start_stopwatch') {
        await TimerService.setMode('stopwatch');
        await TimerService.start();
        return {
          action: 'start_stopwatch',
          explanation:
            actionPlan.explanation ||
            `Секундомер${actionPlan.label ? ` «${actionPlan.label}»` : ''} запущен.`,
          value: { label: actionPlan.label },
        };
      }

      if (actionPlan.action === 'stop_stopwatch') {
        await TimerService.pause();
        return {
          action: 'stop_stopwatch',
          explanation: actionPlan.explanation || 'Секундомер остановлен.',
        };
      }

      if (actionPlan.action === 'start_pomodoro') {
        const workMin = actionPlan.workMinutes ?? 25;
        const breakMin = actionPlan.breakMinutes ?? 5;
        await TimerService.setMode('pomodoro');
        await TimerService.setPomodoroSettings(workMin, breakMin, 15, false);
        await TimerService.setDuration(workMin);
        await TimerService.start();
        return {
          action: 'start_pomodoro',
          explanation:
            actionPlan.explanation ||
            `Сессия Помодоро (${workMin} мин фокус / ${breakMin} мин перерыв) запущена.`,
          value: { workMinutes: workMin, breakMinutes: breakMin },
        };
      }

      if (actionPlan.action === 'switch_focus_sound') {
        const soundMap: Record<string, FocusSoundId> = {
          none: 'none',
          rain: 'rain',
          white_noise: 'white',
          white: 'white',
          waves: 'brown',
          brown: 'brown',
          forest: 'cafe',
          cafe: 'cafe',
        };
        const mappedSound: FocusSoundId = soundMap[actionPlan.sound] ?? 'none';
        if (mappedSound === 'none') {
          stopFocusAudio();
          startFocusAudio('none');
        } else {
          startFocusAudio(mappedSound);
        }
        return {
          action: 'switch_focus_sound',
          explanation:
            actionPlan.explanation ||
            (mappedSound === 'none'
              ? 'Фоновый звук отключен.'
              : `Фоновый звук переключен на «${actionPlan.sound}».`),
          value: mappedSound,
        };
      }

      // ==========================================
      // Wave 2 Domain 2: Recordings, STT & Transcribe (R01, R04, R09)
      // ==========================================
      if (actionPlan.action === 'start_recording') {
        const kind = actionPlan.mode === 'screen' ? 'screen' : 'audio';
        const started = await startRecording({ kind });
        return {
          action: 'start_recording',
          explanation:
            actionPlan.explanation ||
            (kind === 'screen' ? 'Запись экрана запущена.' : 'Запись звука запущена.'),
          value: started,
        };
      }

      if (actionPlan.action === 'stop_recording') {
        const result = await stopRecording();
        const saved = await saveRecording(result, 'audio').catch(() => null);
        emitDataChanged('recordings', saved ? [saved.id] : []);
        return {
          action: 'stop_recording',
          explanation: actionPlan.explanation || 'Запись остановлена и сохранена.',
          value: saved ?? result,
        };
      }

      if (actionPlan.action === 'transcribe_recording') {
        const res = await transcribeRecording(actionPlan.recordingId);
        emitDataChanged('recordings', [actionPlan.recordingId]);
        return {
          action: 'transcribe_recording',
          explanation: actionPlan.explanation || `Транскрибация завершена: ${res.text}`,
          answer: res.text,
          value: res,
        };
      }

      if (actionPlan.action === 'delete_recording') {
        await deleteRecording(actionPlan.recordingId);
        emitDataChanged('recordings', [actionPlan.recordingId]);
        return {
          action: 'delete_recording',
          explanation: actionPlan.explanation || `Запись «${actionPlan.recordingId}» удалена.`,
        };
      }

      if (actionPlan.action === 'download_stt_model') {
        await downloadModel(actionPlan.modelId);
        return {
          action: 'download_stt_model',
          explanation: actionPlan.explanation || `Скачивание модели «${actionPlan.modelId}» запущено.`,
          value: actionPlan.modelId,
        };
      }

      if (actionPlan.action === 'delete_stt_model') {
        await deleteModel(actionPlan.modelId);
        return {
          action: 'delete_stt_model',
          explanation: actionPlan.explanation || `Модель «${actionPlan.modelId}» удалена.`,
        };
      }

      // ==========================================
      // Wave 2 Domain 3: Translation (R01, R04)
      // ==========================================
      if (actionPlan.action === 'translate_text') {
        const res = await translateText(actionPlan.text, {
          source: 'auto',
          target: actionPlan.targetLang || 'en',
        });
        return {
          action: 'translate_text',
          explanation: res.translated_text,
          answer: res.translated_text,
          value: res,
        };
      }

      if (actionPlan.action === 'save_translate_preset') {
        const created = await createPreset({
          name: actionPlan.name || 'Custom Preset',
          base_url: '',
          model: actionPlan.tone || 'neutral',
          is_primary: false,
        });
        return {
          action: 'save_translate_preset',
          explanation: actionPlan.explanation || `Пресет перевода «${created.name}» сохранен.`,
          value: created,
        };
      }

      if (actionPlan.action === 'save_glossary_entry') {
        const rule = await addTranslateRule({
          find: actionPlan.sourceTerm,
          replace: actionPlan.targetTerm,
          enabled: true,
        });
        return {
          action: 'save_glossary_entry',
          explanation:
            actionPlan.explanation ||
            `Правило глоссария «${actionPlan.sourceTerm}» → «${actionPlan.targetTerm}» (${actionPlan.langPair}) сохранено.`,
          value: rule,
        };
      }

      if (actionPlan.action === 'delete_translate_preset') {
        await deletePreset(actionPlan.presetId);
        return {
          action: 'delete_translate_preset',
          explanation: actionPlan.explanation || `Пресет перевода «${actionPlan.presetId}» удален.`,
        };
      }

      // ==========================================
      // Wave 2 Domain 4: Billing (R01, R04, R10)
      // ==========================================
      if (actionPlan.action === 'create_client') {
        const client = await addClient({
          name: actionPlan.name || 'Новый клиент',
          email: actionPlan.email,
          note: actionPlan.currency ? `Currency: ${actionPlan.currency}` : undefined,
        });
        return {
          action: 'create_client',
          explanation: actionPlan.explanation || `Клиент «${client.name}» создан.`,
          value: client,
        };
      }

      if (actionPlan.action === 'create_project') {
        const rateCents = Math.max(0, Math.round((actionPlan.hourlyRate ?? 0) * 100));
        const project = await addProject({
          name: actionPlan.name || 'Новый проект',
          clientId: actionPlan.clientId || null,
          rateCents,
          currency: 'EUR',
        });
        return {
          action: 'create_project',
          explanation: actionPlan.explanation || `Проект «${project.name}» создан.`,
          value: project,
        };
      }

      if (actionPlan.action === 'update_project') {
        const patch: { name?: string; rateCents?: number } = {};
        if (actionPlan.name !== undefined) patch.name = actionPlan.name;
        if (actionPlan.hourlyRate !== undefined) {
          patch.rateCents = Math.max(0, Math.round(actionPlan.hourlyRate * 100));
        }
        const updated = await updateProject(actionPlan.projectId, patch);
        return {
          action: 'update_project',
          explanation: actionPlan.explanation || `Проект «${updated.name}» обновлен.`,
          value: updated,
        };
      }

      if (actionPlan.action === 'delete_project') {
        await deleteProject(actionPlan.projectId);
        return {
          action: 'delete_project',
          explanation: actionPlan.explanation || `Проект «${actionPlan.projectId}» удален.`,
        };
      }

      if (actionPlan.action === 'create_time_entry') {
        const seconds = Math.max(0, Math.round((actionPlan.durationMinutes || 0) * 60));
        const endMs = Date.now();
        const startMs = endMs - seconds * 1000;
        const entryId = await addTimeEntry({
          projectId: actionPlan.projectId,
          startedAt: new Date(startMs).toISOString(),
          endedAt: new Date(endMs).toISOString(),
          seconds,
          note: actionPlan.description,
          billable: true,
        });
        return {
          action: 'create_time_entry',
          explanation:
            actionPlan.explanation || `Запись времени (${actionPlan.durationMinutes} мин) добавлена.`,
          value: entryId,
        };
      }

      if (actionPlan.action === 'update_time_entry') {
        const patch: { seconds?: number; note?: string } = {};
        if (actionPlan.durationMinutes !== undefined) {
          patch.seconds = Math.max(0, Math.round(actionPlan.durationMinutes * 60));
        }
        if (actionPlan.description !== undefined) {
          patch.note = actionPlan.description;
        }
        await updateTimeEntry(actionPlan.entryId, patch);
        return {
          action: 'update_time_entry',
          explanation: actionPlan.explanation || `Запись времени «${actionPlan.entryId}» обновлена.`,
        };
      }

      if (actionPlan.action === 'delete_time_entry') {
        await deleteTimeEntry(actionPlan.entryId);
        return {
          action: 'delete_time_entry',
          explanation: actionPlan.explanation || `Запись времени «${actionPlan.entryId}» удалена.`,
        };
      }

      if (actionPlan.action === 'generate_invoice') {
        const draft = await invoiceFromWeek(
          { startISO: '1970-01-01T00:00:00.000Z', endISO: '2099-12-31T23:59:59.999Z' },
          { lang: I18nService.getLang() },
        );
        const invoiceRef = draft.invoiceRef || `INV-${Date.now()}`;
        if (Array.isArray(actionPlan.entryIds) && actionPlan.entryIds.length > 0) {
          await markInvoiced(actionPlan.entryIds, invoiceRef);
        }
        return {
          action: 'generate_invoice',
          explanation: actionPlan.explanation || `Счет ${invoiceRef} сформирован.`,
          answer: invoiceRef,
          value: { ...draft, invoiceRef },
        };
      }

      if (actionPlan.action === 'delete_client') {
        await deleteClient(actionPlan.clientId);
        return {
          action: 'delete_client',
          explanation: actionPlan.explanation || `Клиент «${actionPlan.clientId}» удален.`,
        };
      }


      // ==========================================
      // Wave 2 Domain 5: Backup & Export (R01, R04, R08)
      // ==========================================
      if (actionPlan.action === 'create_backup') {
        const data = await StoreService.exportJson();
        const backupId = `backup-${Date.now()}`;
        const entry: BackupEntry = {
          id: backupId,
          createdAt: new Date().toISOString(),
          data,
        };
        inMemoryBackups[entry.id] = entry;
        await setPref(PREF_ASSISTANT_BACKUPS, getRegisteredBackups());
        return {
          action: 'create_backup',
          explanation: actionPlan.explanation || `Резервная копия создана: ${backupId}`,
          answer: backupId,
          value: entry,
        };
      }

      if (actionPlan.action === 'list_backups') {
        const backups = getRegisteredBackups();
        const summary =
          backups.length > 0
            ? `Доступные резервные копии (${backups.length}): ${backups.map((b) => b.id).join(', ')}`
            : 'Резервных копий не найдено.';
        return {
          action: 'list_backups',
          explanation: summary,
          answer: summary,
          value: backups,
        };
      }

      if (actionPlan.action === 'restore_backup') {
        const rawId = (actionPlan.backupId || '').trim();
        if (isRawFilesystemPath(rawId)) {
          return {
            action: 'restore_backup',
            explanation:
              'Отклонено: передан сырой путь к файлу. Для восстановления разрешен только идентификатор backupId из list_backups.',
            error: 'Raw filesystem path is forbidden; use a backupId from list_backups.',
          };
        }
        const backups = getRegisteredBackups();
        const found = backups.find((b) => b.id === rawId);
        if (!found) {
          return {
            action: 'restore_backup',
            explanation: `Отклонено: резервная копия с идентификатором «${rawId}» не найдена в list_backups.`,
            error: `Backup '${rawId}' not found in list_backups.`,
          };
        }
        await StoreService.importJson(found.data);
        return {
          action: 'restore_backup',
          explanation: actionPlan.explanation || `Данные успешно восстановлены из резервной копии «${rawId}».`,
          value: rawId,
        };
      }

      if (actionPlan.action === 'export_setup') {
        const path = await exportSetupToFile();
        return {
          action: 'export_setup',
          explanation: path
            ? `Конфигурация экспортирована в файл: ${path}`
            : actionPlan.explanation || 'Экспорт конфигурации завершен.',
          answer: path ?? undefined,
          value: path,
        };
      }

      // ==========================================
      // Wave 2 Domain 6: Navigation & Shell (R01)
      // ==========================================
      if (actionPlan.action === 'navigate_to_screen') {
        const target = (actionPlan.screenId || '').trim().toLowerCase();
        if (!(VALID_SCREEN_IDS as readonly string[]).includes(target)) {
          return {
            action: 'navigate_to_screen',
            explanation: `Неизвестный экран «${actionPlan.screenId}». Доступные экраны: ${VALID_SCREEN_IDS.join(', ')}.`,
            error: `Invalid screenId: ${actionPlan.screenId}`,
            expected: VALID_SCREEN_IDS.join(' | '),
          };
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('tempo:navigate', { detail: target }));
        }
        return {
          action: 'navigate_to_screen',
          explanation: actionPlan.explanation || `Переход на экран «${target}».`,
          value: target,
        };
      }


      if (actionPlan.action === 'get_setting') {
        const res = await getSetting(actionPlan.key);
        if (res.success) {
          const valStr = JSON.stringify(res.value);
          return {
            action: 'get_setting',
            explanation: `Значение настройки «${actionPlan.key}»: ${valStr}`,
            answer: valStr,
            value: res.value,
          };
        } else {
          return {
            action: 'get_setting',
            explanation: res.error || `Не удалось прочитать настройку «${actionPlan.key}»`,
            error: res.error,
          };
        }
      }

      if (actionPlan.action === 'set_setting') {
        const res = await setSetting(actionPlan.key, actionPlan.value);
        if (res.success) {
          return {
            action: 'set_setting',
            explanation: `Настройка «${actionPlan.key}» успешно изменена на ${JSON.stringify(actionPlan.value)}.`,
          };
        } else {
          return {
            action: 'set_setting',
            explanation: res.error || `Не удалось изменить настройку «${actionPlan.key}»`,
            error: res.error,
            expected: res.expected,
            example: res.example,
          };
        }
      }

      if (actionPlan.action === 'answer') {
        const text = actionPlan.text || actionPlan.answer || actionPlan.explanation;
        if (text) {
          return {
            action: 'answer',
            explanation: text,
            answer: text,
          };
        }
        const activeTasks = await listTasks();
        const openTasks = activeTasks.filter((t) => !t.done);
        const replyText = openTasks.length > 0
          ? `У вас ${openTasks.length} открытых задач:\n` + openTasks.slice(0, 5).map((t) => `• ${t.title}`).join('\n')
          : 'На сегодня нет открытых задач.';
        return {
          action: 'answer',
          explanation: replyText,
          answer: replyText,
        };
      }

      // Executor-level mirror of the parser refusal: a delete_invoice payload reaching
      // executeAction directly (bypassing parse) MUST still refuse, never no-op.
      if ((actionPlan.action as string) === 'delete_invoice') {
        const text =
          'Счета удалить нельзя: это неизменяемые выгрузки (immutable exports) плюс отметки invoice_ref на записях времени. Могу показать счёт или снять отметку оплаты с записей.';
        return { action: 'answer', explanation: text, answer: text };
      }

      return {
        action: actionPlan.action,
        explanation: actionPlan.explanation || 'Действие выполнено.',
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        action: actionPlan.action,
        explanation: `Ошибка выполнения действия: ${msg}`,
        error: msg,
      };
    }
  }
}
