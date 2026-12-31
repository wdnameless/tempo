import { AISettings, TaskItem, NoteItem, ListItem } from '../types';
import { asString, isRecord } from '../types/guards';
import { AIGateway, type ChatMessage as ModelMessage } from './aiGateway';
import { listTasks, createTask, listLists, createList, updateTask, deleteTask, deleteList, moveTask, type UpdateTaskPatch } from './tasks';
import { listNotes, createNote, deleteNote, updateNote } from './notes';
import { buildDay, dayKey } from './day';
import { listRecordings, saveRecording, deleteRecording } from './recordings';
import { emitDataChanged } from './appEvents';
import { I18nService } from './i18n';
import { listAlarms, saveAlarm, deleteAlarm, toggleAlarm, type Alarm, type AlarmRepeat, extractLabelAndNote } from './alarms';
import { currentStreak, longestStreak, pomodoroCount, computeStatsDigest, computeWeekCompare, type StatsDigest, type WeekCompareResult } from './stats';

import { listEvents, createLocalEvent, updateLocalEvent, deleteEvent } from './events';
import { ensureDailyNote } from './vault';
import { recordAlarmEvent, getAlarmHistory, alarmStats, type AlarmEvent } from './alarmEvents';
import { listSessions } from './sessionStore';
import { buildHistoryDigest, type DayFocusAggregate } from './aiHistory';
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
import { StoreService } from './store';
import { buildUserRulesPromptBlock } from './userRules';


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
  voicePrompt?: string | null;
  note?: string;
  imagePrompt?: string | null;
  mediaUrl?: string | null;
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
  triggers?: Array<'low-adherence' | 'miss-streak' | 'wow-drop' | 'snooze-habit' | 'dead-hour' | string>;
}

export interface LocalAlarmStatsInput {
  fired?: number;
  done?: number;
  missed?: number;
  snoozed?: number;
  completionRate?: number;
  completionPct?: number;
  streakDays?: number;
  perAlarm?: Array<{
    alarmId?: string;
    label: string;
    fired?: number;
    done?: number;
    adherencePct?: number;
    trend?: 'up' | 'flat' | 'down';
    missStreak?: number;
  }>;
  missedByWeekday?: number[];
  missedByHour?: number[];
  worstWeekday?: number;
  worstHour?: number;
}

export interface LocalStatsInput {
  currentStreak?: number;
  longestStreak?: number;
  pomodoroCount?: number;
  alarmStats?: LocalAlarmStatsInput | null;
  weekCompare?: WeekCompareResult | null;
  alarmCompletionPct?: number;
  alarmDone?: number;
  alarmMissed?: number;
  alarmSnoozed?: number;
  perAlarm?: LocalAlarmStatsInput['perAlarm'];
  missedByHour?: number[];
  completionPctDelta?: number;
}

// Discriminated union of ALL actions matching interfaces.md §1
export type AIActionPlan =
  // Alarms & Planning
  | (BaseActionPlan & { action: 'create_alarms'; alarms?: AlarmDraft[] })
  | (BaseActionPlan & {
      action: 'update_alarm';
      alarmId: string;
      time?: string;
      label?: string;
      enabled?: boolean;
      note?: string;
      days?: number[];
      repeat?: AlarmRepeat;
      intervalMinutes?: number | null;
      sound?: string;
      voicePrompt?: string | null;
    })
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

  // Stats & Analytics (interfaces.md §3)
  | (BaseActionPlan & { action: 'get_stats_digest'; period?: 'week' | 'month' })
  | (BaseActionPlan & { action: 'get_alarm_history'; alarmId?: string; limit?: number })
  | (BaseActionPlan & { action: 'query_focus'; days?: number })
  | (BaseActionPlan & { action: 'get_miss_patterns'; days?: 7 | 14 | 30 | number; now?: Date })
  | (BaseActionPlan & { action: 'get_week_compare'; now?: Date })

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
  build_plan: true,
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
  get_stats_digest: true,
  get_alarm_history: true,
  query_focus: true,
  get_miss_patterns: true,
  get_week_compare: true,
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
  statsDigest?: StatsDigest;
  alarmHistory?: AlarmEvent[];
  focusData?: {
    totalSec: number;
    byDay: DayFocusAggregate[];
    byHour: number[];
    streaks: { current: number; longest: number };
  };
  missPatterns?: {
    missedByWeekday: number[];
    missedByHour: number[];
    worstWeekday: number;
    worstHour: number;
    perAlarm: Array<{
      alarmId: string;
      label: string;
      adherencePct: number;
      trend: 'up' | 'flat' | 'down';
      missStreak: number;
    }>;
  };
  weekCompare?: WeekCompareResult;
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

export const SYSTEM_PROMPT = `Ты — встроенный персональный ассистент приложения Tempo. Твоя задача: анализировать запрос пользователя и возвращать строго структурированное действие в формате JSON.

Ты умеешь:
1. Создавать будильники и расписания: действие "create_alarms" со списком alarms: AlarmDraft[]. Схема AlarmDraft: { label: string, time: "HH:MM", repeat: "once"|"daily"|"days"|"date"|"interval", days?: number[], note?: string, imagePrompt?: string, mediaUrl?: string, intervalMinutes?: number, windowStart?: string, windowEnd?: string }. Правило: в label только короткое название (первое предложение/до 60 символов), описания упражнений — в note, не в label. Если пользователь просит прикрепить или сгенерировать картинку (или создаёт программу тренировок/привычек) — заполняй imagePrompt (короткое описание иллюстрации на английском) или mediaUrl (например, обложку видео). Также умеешь обновлять будильники: действие "update_alarm" ({ alarmId: string, label?: string, time?: string, enabled?: boolean, note?: string, days?: number[], repeat?: "once"|"daily"|"days"|"date"|"interval", intervalMinutes?: number, sound?: string, voicePrompt?: string }) (дни недели: 0=воскресенье, 1=понедельник..6=суббота) — если просят настроить дни, повтор, звук или описание тренировок к будильнику, используй update_alarm.
2. Управлять задачами и списками: "create_task", "build_plan", "update_task", "complete_task", "uncomplete_task", "delete_task", "move_task", "search_tasks", "create_list", "delete_list".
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
13. Внешние ссылки и видео (YouTube и др.): если в сообщении присутствует блок «[Содержимое по ссылке]» — используй извлечённое название, описание, упражнения, таймкоды, субтитры и обложку напрямую, чтобы составить программу тренировок/план, будильники с note и imagePrompt/mediaUrl или заметку. Если блок содержимого отсутствует (оффлайн или закрытая страница) — НЕ выдумывай содержимое: вежливо попроси прислать текст/описание, пообещав обработать его мгновенно, и верни действие "answer".
14. Программа тренировок и советы тренера (Trainer use case): при запросе составить программу тренировок (в том числе по видео) предложи действие "create_alarms" со списком будильников под тренировочные дни (дни недели: 0=воскресенье..6=суббота), с кратким label (≤60 символов), подробным комплексом упражнений в note и voicePrompt, и imagePrompt для генерации картинки к будильнику.
15. Чтение статистики и анти-галлюцинация (interfaces.md §3, §4):
- "get_stats_digest" ({ period?: "week"|"month" }) — возвращает сводную статистику ({ alarmCompletionPct, alarmDone, alarmMissed, alarmSnoozed, currentStreak, longestStreak, focusSecByDay, peakHour, pomodoroCount }).
- "get_alarm_history" ({ alarmId?: string, limit?: number }) — возвращает историю событий будильников newest-first.
- "query_focus" ({ days?: number }) — возвращает фокус за дни ({ totalSec, byDay, byHour, streaks }).
- "get_miss_patterns" ({ days?: 7|14|30 }) — возвращает распределение пропусков по дням недели (missedByWeekday[7], 0=вс) и часам (missedByHour[24]), худший день/час (worstWeekday, worstHour) и тренды по будильникам (perAlarm: [{ alarmId, label, adherencePct, trend: 'up'|'flat'|'down', missStreak }]).
- "get_week_compare" ({}) — возвращает сравнение текущих 7 дней с прошлыми 7 днями ({ completionPctDelta, focusSecDelta, missedDelta, insufficientData }).
- Анти-галлюцинация (строго): совет обязан ссылаться ТОЛЬКО на реальные числа из statsDigest и alarmHistory (или результатов вызова действий статистики).
- Нет данных / история пуста: если нет выполненных будильников или фокус-сессий (все счетчики 0), отвечай «пока мало данных» (или «недостаточно данных») для анализа и рекомендаций вместо выдуманных цифр. Категорически запрещено выдумывать любые цифры, проценты или сессии.
16. Замороженные триггеры рекомендаций и разборов (interfaces.md §4, R03, R05i):
При анализе данных, разборе пропусков или формировании персональных рекомендаций проверяй 5 замороженных триггеров:
  1. low-adherence (приоритет 1): completionPct < 70% за 7д (например, alarmCompletionPct в statsDigest или completionRate в alarmStats).
  2. miss-streak (приоритет 2): missStreak ≥ 3 по одному будильнику (в perAlarm).
  3. wow-drop (приоритет 3): completionPctDelta ≤ -20pp (сравнение недели к неделе get_week_compare).
  4. snooze-habit (приоритет 4): snoozed > done за 7д (alarmSnoozed > alarmDone).
  5. dead-hour (приоритет 5): >50% пропусков в одном конкретном часе (из missedByHour в get_miss_patterns).
Правила формирования разбора:
- Один разбор включает максимум ТОП-2 сработавших триггера строго по приоритету (1 > 2 > 3 > 4 > 5).
- Каждый сработавший триггер обязан цитировать свои числа из контекста (точный процент выполнения, серия пропусков, дельта в п.п., число откладываний vs выполнений, пропуски в конкретном часе).
- Если ни один триггер не сработал (все метрики в норме): разбор обязан содержать фразу «всё в норме» и приводить ровно 1 поддерживающую цифру из контекста (например, процент выполнения), без выдумок и без ложных предупреждений.
- Анти-галлюцинация stage 1: числа в ответе обязаны строго присутствовать в предоставленном контексте (числа ∈ контексту). Категорически запрещено выдумывать любые цифры, проценты или сессии.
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

  const rawSegments = contentBody.split(/[\n;]+/).map((s) => s.trim()).filter((s) => s.length > 0);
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
        ...(note ? { note, voicePrompt: note } : {}),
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
        ...(note ? { note, voicePrompt: note } : {}),
      };
    });
  }

  if (/трениров/i.test(lower) && /(?:программ|план|составь|комплекс)/i.test(lower)) {
    const rawDays = extractWeekdaysFromText(prompt);
    const targetDays = rawDays.length > 0 ? rawDays : [1, 3, 5]; // Mon, Wed, Fri (0=Sun)
    return targetDays.map((dayNum) => {
      let workoutLabel = 'Тренировка';
      let exerciseNote = 'Разминка 10 мин, базовые упражнения 4x10, растяжка 10 мин';
      if (dayNum === 1) {
        workoutLabel = 'Тренировка: ноги и кор';
        exerciseNote = 'Разминка 10 мин, приседания 4x12, выпады 3x10, планка 3x45 сек, растяжка';
      } else if (dayNum === 3) {
        workoutLabel = 'Тренировка: грудь и руки';
        exerciseNote = 'Разминка 10 мин, отжимания 4x12, обратные отжимания 3x15, планка 2 мин, заминка';
      } else if (dayNum === 5) {
        workoutLabel = 'Тренировка: спина и кардио';
        exerciseNote = 'Разминка 10 мин, подтягивания 4x8, гиперэкстензия 3x15, кардио 20 мин, заминка';
      }
      return {
        label: workoutLabel,
        time: '08:00',
        repeat: 'days' as AlarmRepeat,
        days: [dayNum],
        note: exerciseNote,
        voicePrompt: exerciseNote,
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
          const rawLabel = asString(a.label, asString(a.title, 'Будильник'));
          const rawNote = typeof a.note === 'string' ? a.note : undefined;
          const rawVoice = typeof a.voicePrompt === 'string'
            ? a.voicePrompt
            : typeof a.voice_prompt === 'string'
              ? a.voice_prompt
              : undefined;

          const { label: extractedLabel, note: extraNote } = extractLabelAndNote(rawLabel);
          const finalLabel = (extractedLabel || rawLabel).slice(0, 60);
          const finalNote = rawNote
            ? (extraNote && !rawNote.includes(extraNote) ? `${rawNote}\n${extraNote}` : rawNote)
            : (extraNote || undefined);
          const finalVoicePrompt = rawVoice ?? finalNote ?? undefined;

          const rawImagePrompt =
            typeof a.imagePrompt === 'string' && a.imagePrompt.trim()
              ? a.imagePrompt.trim()
              : typeof a.image_prompt === 'string' && a.image_prompt.trim()
                ? a.image_prompt.trim()
                : undefined;
          const rawMediaUrl =
            typeof a.mediaUrl === 'string' && a.mediaUrl.trim()
              ? a.mediaUrl.trim()
              : typeof a.media_url === 'string' && a.media_url.trim()
                ? a.media_url.trim()
                : undefined;

          return {
            label: finalLabel,
            time: effectiveTime,
            repeat,
            days,
            date: typeof a.date === 'string' && a.date ? a.date : null,
            intervalMinutes,
            windowStart,
            windowEnd,
            sound: typeof a.sound === 'string' ? a.sound : undefined,
            note: finalNote,
            voicePrompt: finalVoicePrompt,
            ...(rawImagePrompt ? { imagePrompt: rawImagePrompt } : {}),
            ...(rawMediaUrl ? { mediaUrl: rawMediaUrl } : {}),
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
      // SAFETY: `ZERO_ARG_ACTIONS` lists exactly the actions whose plan type
      // carries no fields beyond the base ones, so a spread of `baseFields` plus
      // a narrowed `action` is a valid member of the union.
      return {
        ...baseFields,
        action,
      } as unknown as AIActionPlan;
    }

    const singleIdField = SINGLE_ID_ACTIONS[action];
    if (singleIdField) {
      const snakeField = singleIdField.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      const val = asString(parsed[singleIdField], asString(parsed[snakeField], ''));
      // SAFETY: `SINGLE_ID_ACTIONS` maps only actions whose plan type adds one
      // string id, and `singleIdField` is the key that type declares.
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
      case 'update_alarm': {
        const rawRepeat = parsed.repeat !== undefined ? asString(parsed.repeat, '') : undefined;
        const validRepeat: AlarmRepeat | undefined =
          rawRepeat && ['once', 'daily', 'days', 'date', 'interval'].includes(rawRepeat)
            ? (rawRepeat as AlarmRepeat)
            : undefined;

        let validDays: number[] | undefined = undefined;
        if (Array.isArray(parsed.days)) {
          validDays = parsed.days
            .map(Number)
            .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
        }

        let parsedInterval: number | null | undefined = undefined;
        if (parsed.intervalMinutes !== undefined || parsed.interval_minutes !== undefined) {
          const rawVal = parsed.intervalMinutes !== undefined ? parsed.intervalMinutes : parsed.interval_minutes;
          const num = typeof rawVal === 'number'
            ? rawVal
            : typeof rawVal === 'string'
              ? parseInt(rawVal, 10)
              : NaN;
          parsedInterval = Number.isFinite(num) ? num : null;
        }

        const validSound = typeof parsed.sound === 'string' ? parsed.sound : undefined;
        const rawVoice = parsed.voicePrompt !== undefined ? parsed.voicePrompt : parsed.voice_prompt;
        const validVoicePrompt = typeof rawVoice === 'string'
          ? rawVoice
          : rawVoice === null
            ? null
            : undefined;

        return {
          ...baseFields,
          action: 'update_alarm',
          alarmId: asString(parsed.alarmId, asString(parsed.alarm_id, '')),
          time: typeof parsed.time === 'string' ? parsed.time : undefined,
          label: typeof parsed.label === 'string' ? parsed.label : undefined,
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : undefined,
          note: typeof parsed.note === 'string' ? parsed.note : undefined,
          ...(validDays !== undefined ? { days: validDays } : {}),
          ...(validRepeat !== undefined ? { repeat: validRepeat } : {}),
          ...(parsedInterval !== undefined ? { intervalMinutes: parsedInterval } : {}),
          ...(validSound !== undefined ? { sound: validSound } : {}),
          ...(validVoicePrompt !== undefined ? { voicePrompt: validVoicePrompt } : {}),
        } as AIActionPlan;
      }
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
      case 'build_plan': {
        const rawTasks = isRecord(parsed.plan) && Array.isArray(parsed.plan.tasks)
          ? parsed.plan.tasks
          : Array.isArray(parsed.tasks)
            ? parsed.tasks
            : undefined;
        return {
          ...baseFields,
          action: 'build_plan',
          plan: rawTasks
            ? {
                tasks: (rawTasks as unknown[]).filter(isRecord).map((t) => ({
                  title: asString(t.title, 'Пункт плана'),
                  dueDate: typeof t.dueDate === 'string' ? t.dueDate : undefined,
                  startAt: typeof t.startAt === 'string' ? t.startAt : undefined,
                  plannedMinutes: typeof t.plannedMinutes === 'number' ? t.plannedMinutes : undefined,
                })),
              }
            : undefined,
        };
      }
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
      case 'get_stats_digest': {
        const rawPeriod = asString(parsed.period, 'week');
        const period: 'week' | 'month' = rawPeriod === 'month' ? 'month' : 'week';
        return {
          ...baseFields,
          action: 'get_stats_digest',
          period,
        };
      }
      case 'get_alarm_history': {
        const alarmId =
          typeof parsed.alarmId === 'string' && parsed.alarmId
            ? parsed.alarmId
            : typeof parsed.alarm_id === 'string' && parsed.alarm_id
              ? parsed.alarm_id
              : undefined;
        const rawLimit = parsed.limit ?? parsed.count;
        const limit =
          typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
            ? rawLimit
            : typeof rawLimit === 'string' && Number.isFinite(parseInt(rawLimit, 10)) && parseInt(rawLimit, 10) > 0
              ? parseInt(rawLimit, 10)
              : undefined;
        return {
          ...baseFields,
          action: 'get_alarm_history',
          ...(alarmId ? { alarmId } : {}),
          ...(limit !== undefined ? { limit } : {}),
        };
      }
      case 'query_focus': {
        const rawDays = parsed.days ?? parsed.rangeDays ?? parsed.range_days;
        const days =
          typeof rawDays === 'number' && Number.isFinite(rawDays) && rawDays > 0
            ? rawDays
            : typeof rawDays === 'string' && Number.isFinite(parseInt(rawDays, 10)) && parseInt(rawDays, 10) > 0
              ? parseInt(rawDays, 10)
              : 7;
        return {
          ...baseFields,
          action: 'query_focus',
          days,
        };
      }
      case 'get_miss_patterns': {
        const rawDays = parsed.days ?? parsed.rangeDays ?? parsed.range_days;
        const parsedNum = typeof rawDays === 'number' ? rawDays : typeof rawDays === 'string' ? parseInt(rawDays, 10) : 7;
        const days: 7 | 14 | 30 = parsedNum === 14 ? 14 : parsedNum === 30 ? 30 : 7;
        return {
          ...baseFields,
          action: 'get_miss_patterns',
          days,
        };
      }
      case 'get_week_compare': {
        return {
          ...baseFields,
          action: 'get_week_compare',
        };
      }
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
      weeklyAlarmStatsRaw,
      alarmEventsHistoryRaw,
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
      alarmStats(7, now).catch(() => ({
        fired: 0,
        done: 0,
        missed: 0,
        snoozed: 0,
        completionRate: 0,
        streakDays: 0,
        perAlarm: [],
      })),
      getAlarmHistory({ limit: 50 }).catch(() => []),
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
          days: Array.isArray(a.days) ? a.days : [],
          enabled: a.enabled,
          sound: a.sound || 'gentle',
          voicePrompt: a.voicePrompt ?? null,
          intervalMinutes: a.intervalMinutes ?? null,
          date: a.date ?? null,
          windowStart: a.windowStart ?? null,
          windowEnd: a.windowEnd ?? null,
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
    const totalDurationSec = sessionsRaw.reduce((sum, s) => sum + (s.duration_sec || 0), 0);
    const completedCount = sessionsRaw.filter((s) => s.completed).length;
    const sortedDesc = [...sessionsRaw].sort((a, b) => (b.started_at || '').localeCompare(a.started_at || ''));
    const recentSessions = sortedDesc.slice(0, 20);
    const recent = recentSessions.map((s) => ({
      id: s.id,
      kind: s.kind,
      started_at: s.started_at,
      duration_sec: s.duration_sec,
      completed: s.completed,
    }));
    const timerSessions = {
      total: sessionsRaw.length,
      aggregates: {
        totalDurationSec,
        completedCount,
        pomodoroCount: pomodoroCount(sessionsRaw),
        currentStreak: currentStreak(sessionsRaw, 1, now),
        longestStreak: longestStreak(sessionsRaw, 1),
      },
      recent,
      items: recent,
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

    // 11. Stats digest (interfaces.md §3)
    const statsDigest = computeStatsDigest({
      sessions: sessionsRaw,
      alarmStats: weeklyAlarmStatsRaw,
      period: 'week',
      now,
    });

    // 12. Alarm history cap: ≤50 (newest-first) and per-alarm aggregates (interfaces.md §3)
    const alarmHistoryTruncated = alarmEventsHistoryRaw.length > 50;
    const alarmHistoryCapped = alarmEventsHistoryRaw.slice(0, 50);
    const alarmHistory = {
      total: alarmEventsHistoryRaw.length,
      returned: alarmHistoryCapped.length,
      truncated: alarmHistoryTruncated,
      perAlarm: weeklyAlarmStatsRaw.perAlarm || [],
      items: alarmHistoryCapped,
      events: alarmHistoryCapped,
    };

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
      statsDigest,
      alarmHistory,
    };
  }

  /**
   * Compiles user intent using remote LLM or deterministic local parser.
   */
  public static async compileIntent(
    prompt: string,
    settings: AISettings,
    now: Date = new Date(),
    history?: readonly ModelMessage[],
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

        const userRulesBlock = buildUserRulesPromptBlock();
        let system = `${SYSTEM_PROMPT}${userRulesBlock ? `\n\n${userRulesBlock}` : ''}\n\nТекущие активные данные приложения:\n${contextInfo}`;
        if (kbSection) {
          system += `\n\nСправочный раздел базы знаний:\n${kbSection}`;
        }

        const response = await AIGateway.generateCompletion(system, trimmed, settings, history);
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
    const sessions = await listSessions().catch(() => []);
    const prevWeekNow = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 23, 59, 59, 999);
    const [weeklyAlarmStats, prevAlarmStats] = await Promise.all([
      alarmStats(7, now).catch(() => null),
      alarmStats(7, prevWeekNow).catch(() => null),
    ]);
    const compareResult = computeWeekCompare({
      sessions,
      curAlarmStats: weeklyAlarmStats,
      prevAlarmStats,
      now,
    });
    const localStats: LocalStatsInput = {
      currentStreak: currentStreak(sessions, 1, now),
      longestStreak: longestStreak(sessions, 1),
      pomodoroCount: pomodoroCount(sessions),
      alarmStats: weeklyAlarmStats,
      weekCompare: compareResult,
    };
    return this.compileLocalIntent(trimmed, now, activeAlarms.map((a) => a.id), localStats);
  }

  /**
   * Deterministic local fallback for common actions without an API key.
   */
  public static compileLocalIntent(
    prompt: string,
    now: Date = new Date(),
    allAlarmIds?: string[],
    stats?: LocalStatsInput,
  ): AIActionPlan {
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

    // Deterministic navigation fallback ("открой панель STT", "перейди в заметки", "open settings", ...)
    // NOTE: JS `\b` only works on ASCII, so use `(?:^|\s)...(?:\s|$)` for Cyrillic verbs.
    if (/(?:^|\s)(?:открой|открыть|перейди|перейти|переключи(?:сь)?|покажи|зайди|open|show|go\s+to|switch\s+to)(?:\s|$)/i.test(lower)) {
      const navRules: Array<{ screenId: ScreenId; pattern: RegExp; label: string }> = [
        { screenId: 'stt', pattern: /(?:\bstt\b|стт|диктовк|распознаван|панел[ьи]\s+речи|\bspeech\b|voice\s+to\s+text)/i, label: 'STT / Диктовка' },
        { screenId: 'live', pattern: /(?:\blive\b|лайв|голосов(?:ой|ого)\s+оператор|live-?оператор)/i, label: 'Live' },
        { screenId: 'settings', pattern: /(?:настройк|параметр|\bsettings?\b)/i, label: 'Настройки' },
        { screenId: 'alarms', pattern: /(?:будильник|\balarms?\b)/i, label: 'Будильники' },
        { screenId: 'notes', pattern: /(?:заметк|\bnotes?\b)/i, label: 'Заметки' },
        { screenId: 'drawings', pattern: /(?:рисунк|холст|\bdrawings?\b|\bcanvas\b)/i, label: 'Рисунки' },
        { screenId: 'recordings', pattern: /(?:запис[ией]|\brecordings?\b)/i, label: 'Записи' },
        { screenId: 'stats', pattern: /(?:статистик|аналитик|\bstats?\b)/i, label: 'Статистика' },
        { screenId: 'translate', pattern: /(?:переводчик|\btranslat(?:e|or)\b)/i, label: 'Переводчик' },
        { screenId: 'interview', pattern: /(?:интервью|собеседован|\binterview\b)/i, label: 'Интервью' },
        { screenId: 'dashboard', pattern: /(?:дашборд|главн(?:ый|ую|ая)|таймер|помодоро|\bdashboard\b|\btimer\b|\bpomodoro\b)/i, label: 'Дашборд' },
      ];
      for (const rule of navRules) {
        if (rule.pattern.test(lower)) {
          return {
            action: 'navigate_to_screen',
            confirmClass: 'safe',
            screenId: rule.screenId,
            explanation: `Открываю «${rule.label}».`,
          };
        }
      }
    }

    // Query about stats / workout advice / streak (TrainerFlow) / triggers / advice
    if (
      lower.includes('совет') ||
      lower.includes('статистик') ||
      lower.includes('стрик') ||
      lower.includes('streak') ||
      lower.includes('advice') ||
      lower.includes('прогресс') ||
      lower.includes('выполнени') ||
      lower.includes('анализ') ||
      lower.includes('разбор') ||
      lower.includes('триггер') ||
      lower.includes('рекомендац')
    ) {
      const curStreak = stats?.currentStreak ?? 0;
      const longStreak = stats?.longestStreak ?? 0;
      const pomCount = stats?.pomodoroCount ?? 0;
      const hasSessionData = curStreak > 0 || longStreak > 0 || pomCount > 0;

      const rawAlarm = stats?.alarmStats;
      const fired = rawAlarm?.fired ?? 0;
      const done = rawAlarm?.done ?? stats?.alarmDone ?? 0;
      const missed = rawAlarm?.missed ?? stats?.alarmMissed ?? 0;
      const snoozed = rawAlarm?.snoozed ?? stats?.alarmSnoozed ?? 0;
      const perAlarm = rawAlarm?.perAlarm ?? stats?.perAlarm ?? [];
      const missedByHour = rawAlarm?.missedByHour ?? stats?.missedByHour;
      const weekCompare = stats?.weekCompare;
      const completionPctDelta = weekCompare?.completionPctDelta ?? stats?.completionPctDelta;

      const hasAlarmData =
        fired > 0 ||
        done > 0 ||
        missed > 0 ||
        snoozed > 0 ||
        perAlarm.some((a) => (a.fired ?? 0) > 0 || (a.done ?? 0) > 0 || (a.missStreak ?? 0) > 0) ||
        Boolean(weekCompare && !weekCompare.insufficientData);

      const hasData = hasSessionData || hasAlarmData;
      if (!hasData) {
        const text = 'Пока недостаточно данных для анализа статистики. Выполните несколько сессий или будильников, чтобы получить персональные рекомендации.';
        return {
          action: 'answer',
          confirmClass: 'safe',
          explanation: text,
          answer: text,
        };
      }

      if (!hasAlarmData && hasSessionData) {
        const text = `Ваша статистика: текущий стрик — ${curStreak} дн., лучший стрик — ${longStreak} дн., выполнено сессий — ${pomCount}. Рекомендую продолжать в том же духе и не пропускать запланированные тренировки.`;
        return {
          action: 'answer',
          confirmClass: 'safe',
          explanation: text,
          answer: text,
        };
      }

      let completionPct = stats?.alarmCompletionPct;
      if (typeof completionPct !== 'number') {
        if (typeof rawAlarm?.completionPct === 'number') {
          completionPct = rawAlarm.completionPct;
        } else if (typeof rawAlarm?.completionRate === 'number') {
          completionPct = Math.round(rawAlarm.completionRate * 100);
        } else if (fired > 0) {
          completionPct = Math.round((done / fired) * 100);
        } else if (done + missed + snoozed > 0) {
          completionPct = Math.round((done / (done + missed + snoozed)) * 100);
        } else {
          completionPct = 0;
        }
      }

      interface TriggerCandidate {
        id: 'low-adherence' | 'miss-streak' | 'wow-drop' | 'snooze-habit' | 'dead-hour';
        priority: 1 | 2 | 3 | 4 | 5;
        text: string;
      }
      const triggered: TriggerCandidate[] = [];

      // 1. low-adherence (p1): completionPct < 70% za 7d
      if (completionPct < 70) {
        triggered.push({
          id: 'low-adherence',
          priority: 1,
          text: `Низкая дисциплина: выполнение ${completionPct}%.`,
        });
      }

      // 2. miss-streak (p2): missStreak >= 3 po odnomu budilniku
      let maxStreakAlarm: { label: string; missStreak: number } | null = null;
      for (const a of perAlarm) {
        const streak = a.missStreak ?? 0;
        if (streak >= 3) {
          if (!maxStreakAlarm || streak > maxStreakAlarm.missStreak) {
            maxStreakAlarm = { label: a.label, missStreak: streak };
          }
        }
      }
      if (maxStreakAlarm) {
        triggered.push({
          id: 'miss-streak',
          priority: 2,
          text: `Серия пропусков: «${maxStreakAlarm.label}» пропущен ${maxStreakAlarm.missStreak} раз подряд.`,
        });
      }

      // 3. wow-drop (p3): completionPctDelta <= -20pp
      const isWowInsufficient = weekCompare?.insufficientData === true;
      if (!isWowInsufficient && typeof completionPctDelta === 'number' && completionPctDelta <= -20) {
        triggered.push({
          id: 'wow-drop',
          priority: 3,
          text: `Спад к прошлой неделе: выполнение упало на ${Math.abs(completionPctDelta)} п.п.`,
        });
      }

      // 4. snooze-habit (p4): snoozed > done za 7d
      if (snoozed > done) {
        triggered.push({
          id: 'snooze-habit',
          priority: 4,
          text: `Привычка откладывать: отложено ${snoozed} при ${done} выполненных.`,
        });
      }

      // 5. dead-hour (p5): >50% propuskov v odnom chase
      if (Array.isArray(missedByHour) && missedByHour.length === 24) {
        const totalMissesInHours = missedByHour.reduce((sum, count) => sum + count, 0);
        if (totalMissesInHours > 0) {
          let deadHour: number | null = null;
          let deadHourMisses = 0;
          for (let h = 0; h < 24; h++) {
            const count = missedByHour[h];
            if (count / totalMissesInHours > 0.5) {
              deadHour = h;
              deadHourMisses = count;
              break;
            }
          }
          if (deadHour !== null) {
            triggered.push({
              id: 'dead-hour',
              priority: 5,
              text: `Проблемный час: в ${deadHour} ч зафиксировано ${deadHourMisses} из ${totalMissesInHours} пропусков.`,
            });
          }
        }
      }

      // Rules:
      // - One разбор = top-2 triggers by priority
      // - Every trigger cites its numbers
      // - None -> «всё в норме» + 1 figure
      if (triggered.length > 0) {
        triggered.sort((a, b) => a.priority - b.priority);
        const top2 = triggered.slice(0, 2);
        const text = top2.map((t) => t.text).join(' ');
        return {
          action: 'answer',
          confirmClass: 'safe',
          explanation: text,
          answer: text,
          triggers: top2.map((t) => t.id),
        };
      }

      const text = `Всё в норме: выполнение составляет ${completionPct}%.`;
      return {
        action: 'answer',
        confirmClass: 'safe',
        explanation: text,
        answer: text,
        triggers: [],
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
        const resolvedRepeat = actionPlan.repeat !== undefined
          ? actionPlan.repeat
          : actionPlan.days && actionPlan.days.length > 0
            ? 'days'
            : existing?.repeat;

        const target: Alarm = existing
          ? {
              ...existing,
              ...(actionPlan.time !== undefined ? { time: actionPlan.time } : {}),
              ...(actionPlan.label !== undefined ? { label: actionPlan.label } : {}),
              ...(actionPlan.enabled !== undefined ? { enabled: actionPlan.enabled } : {}),
              ...(actionPlan.note !== undefined ? { note: actionPlan.note } : {}),
              ...(actionPlan.days !== undefined ? { days: actionPlan.days } : {}),
              ...(resolvedRepeat !== undefined ? { repeat: resolvedRepeat } : {}),
              ...(actionPlan.intervalMinutes !== undefined ? { intervalMinutes: actionPlan.intervalMinutes } : {}),
              ...(actionPlan.sound !== undefined ? { sound: actionPlan.sound } : {}),
              ...(actionPlan.voicePrompt !== undefined ? { voicePrompt: actionPlan.voicePrompt } : {}),
            }
          : {
              id: actionPlan.alarmId,
              label: actionPlan.label || 'Будильник',
              time: actionPlan.time || '08:00',
              repeat: actionPlan.repeat || (actionPlan.days && actionPlan.days.length > 0 ? 'days' : 'once'),
              enabled: actionPlan.enabled ?? true,
              days: actionPlan.days || [],
              sound: actionPlan.sound || 'gentle',
              voicePrompt: actionPlan.voicePrompt ?? null,
              intervalMinutes: actionPlan.intervalMinutes ?? null,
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

      if (actionPlan.action === 'get_calendar_status' || actionPlan.action === 'connect_gcal' || actionPlan.action === 'disconnect_gcal') {
        return {
          action: actionPlan.action,
          explanation: 'Интеграция с Google Календарём удалена из Tempo.',
          answer: 'Интеграция с Google Календарём удалена из Tempo.',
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
        return {
          action: 'export_setup',
          explanation: 'Экспорт Obsidian Companion удалён из Tempo.',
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

      if (actionPlan.action === 'get_stats_digest') {
        const period: 'week' | 'month' = actionPlan.period === 'month' ? 'month' : 'week';
        const rangeDays = period === 'month' ? 30 : 7;
        const now = 'now' in actionPlan && actionPlan.now instanceof Date ? actionPlan.now : new Date();
        const [sessions, aStats] = await Promise.all([
          listSessions().catch(() => []),
          alarmStats(rangeDays, now).catch(() => ({
            fired: 0,
            done: 0,
            missed: 0,
            snoozed: 0,
            completionRate: 0,
            streakDays: 0,
            perAlarm: [],
          })),
        ]);
        const digest = computeStatsDigest({
          sessions,
          alarmStats: aStats,
          period,
          now,
        });
        const explanation = `Сводка за ${period === 'month' ? 'месяц' : 'неделю'}: выполнение будильников ${digest.alarmCompletionPct}%, серия ${digest.currentStreak} дн.`;
        return {
          action: 'get_stats_digest',
          explanation,
          statsDigest: digest,
          value: digest,
        };
      }

      if (actionPlan.action === 'get_alarm_history') {
        const events = await getAlarmHistory({
          alarmId: actionPlan.alarmId,
          limit: actionPlan.limit,
        });
        const explanation = events.length > 0
          ? `Найдено ${events.length} событий будильников (новейшие первыми).`
          : 'История событий будильников пуста.';
        return {
          action: 'get_alarm_history',
          explanation,
          alarmHistory: events,
          value: events,
        };
      }

      if (actionPlan.action === 'query_focus') {
        const days = actionPlan.days && actionPlan.days > 0 ? actionPlan.days : 7;
        const now = 'now' in actionPlan && actionPlan.now instanceof Date ? actionPlan.now : new Date();
        const sessions = await listSessions().catch(() => []);
        const digest = buildHistoryDigest(sessions, days, now);
        const totalSec = digest.totals.focusedSec;
        const byDay = digest.days;
        const byHour = digest.hourHistogram;
        const streaks = {
          current: currentStreak(sessions, 1, now),
          longest: longestStreak(sessions, 1),
        };
        const focusData = {
          totalSec,
          byDay,
          byHour,
          streaks,
        };
        const explanation = `Фокус за ${days} дн.: всего ${Math.round(totalSec / 60)} мин, серия ${streaks.current} дн.`;
        return {
          action: 'query_focus',
          explanation,
          focusData,
          value: focusData,
        };
      }
      if (actionPlan.action === 'get_miss_patterns') {
        const days = actionPlan.days && actionPlan.days > 0 ? actionPlan.days : 7;
        const now = 'now' in actionPlan && actionPlan.now instanceof Date ? actionPlan.now : new Date();
        const aStats = await alarmStats(days, now).catch(() => ({
          fired: 0,
          done: 0,
          missed: 0,
          snoozed: 0,
          completionRate: 0,
          streakDays: 0,
          perAlarm: [],
          missedByWeekday: [0, 0, 0, 0, 0, 0, 0],
          missedByHour: Array(24).fill(0),
          worstWeekday: 0,
          worstHour: 0,
        }));
        const patterns = {
          missedByWeekday: aStats.missedByWeekday,
          missedByHour: aStats.missedByHour,
          worstWeekday: aStats.worstWeekday,
          worstHour: aStats.worstHour,
          perAlarm: aStats.perAlarm.map((p) => ({
            alarmId: p.alarmId,
            label: p.label,
            adherencePct: p.adherencePct,
            trend: p.trend,
            missStreak: p.missStreak,
          })),
        };
        const explanation = `Паттерны пропусков за ${days} дн.: худший день недели ${patterns.worstWeekday}, худший час ${patterns.worstHour}:00.`;
        return {
          action: 'get_miss_patterns',
          explanation,
          missPatterns: patterns,
          value: patterns,
        };
      }

      if (actionPlan.action === 'get_week_compare') {
        const now = 'now' in actionPlan && actionPlan.now instanceof Date ? actionPlan.now : new Date();
        const prevWeekNow = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7, 23, 59, 59, 999);
        const [sessions, curAlarm, prevAlarm] = await Promise.all([
          listSessions().catch(() => []),
          alarmStats(7, now).catch(() => ({
            fired: 0,
            done: 0,
            missed: 0,
            snoozed: 0,
            completionRate: 0,
            streakDays: 0,
            perAlarm: [],
          })),
          alarmStats(7, prevWeekNow).catch(() => ({
            fired: 0,
            done: 0,
            missed: 0,
            snoozed: 0,
            completionRate: 0,
            streakDays: 0,
            perAlarm: [],
          })),
        ]);
        const compareResult = computeWeekCompare({
          sessions,
          curAlarmStats: curAlarm,
          prevAlarmStats: prevAlarm,
          now,
        });
        const explanation = compareResult.insufficientData
          ? 'Недостаточно данных за прошлую неделю для сравнения.'
          : `Сравнение с прошлой неделей: выполнение ${compareResult.completionPctDelta! >= 0 ? '+' : ''}${compareResult.completionPctDelta} п.п., фокус ${compareResult.focusSecDelta! >= 0 ? '+' : ''}${Math.round(compareResult.focusSecDelta! / 60)} мин, пропуски ${compareResult.missedDelta! >= 0 ? '+' : ''}${compareResult.missedDelta}.`;
        return {
          action: 'get_week_compare',
          explanation,
          weekCompare: compareResult,
          value: compareResult,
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
