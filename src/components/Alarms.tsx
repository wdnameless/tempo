import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Plus,
  Trash2,
  Bell,
  Clock,
  Edit2,
  ChevronDown,
  Sparkles,
  Loader2,
} from 'lucide-react';
import type { ThemeColors, AlarmItem, AISettings, DynamicUIConfig } from '../types';
import { I18nService, type Translations } from '../services/i18n';
import {
  listAlarms,
  saveAlarm,
  deleteAlarm as apiDeleteAlarm,
  toggleAlarm as apiToggleAlarm,
  previewAlarms,
  type Alarm,
  type AlarmRepeat,
  type AlarmPreview,
  toAlarm,
} from '../services/alarms';
import {
  sortByNextRing,
  formatCountdown,
  resolveAlarmSound,
  DEFAULT_SOUND_PREF,
  SOUND_OVERRIDE_PREF,
} from '../services/alarmSound';

export {
  sortByNextRing,
  formatCountdown,
  resolveAlarmSound,
  DEFAULT_SOUND_PREF,
  SOUND_OVERRIDE_PREF,
};
import { onDataChanged } from '../services/appEvents';
import { Toggle } from './ui';
import { AlarmAudio } from './AlarmAudio';
import { AlarmEditorSheet } from './AlarmEditorSheet';
import { WinterCanvas } from './WinterCanvas';
import {
  generateAiAlarmSchedule,
  type GeneratedAlarmDraft,
} from '../services/alarmMedia';

/** Short weekday labels, indexed 0 = Sunday to match stored format */
export const WEEKDAY_LABELS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'] as const;

export interface AlarmsProps {
  theme?: ThemeColors;
  alarms?: AlarmItem[];
  aiSettings?: AISettings;
  onUpdateAlarms?: (alarms: AlarmItem[]) => void;
  onOpenAISettings?: () => void;
  dynamicUi?: DynamicUIConfig;
}

/** Formats the next firing date into human-readable Russian string */
export function formatNextFiring(nextIso: string | undefined, disabled: boolean, t: Translations): string {
  if (disabled) return t.alarmsDisabled;
  if (!nextIso) return t.alarmsNever;

  try {
    const d = new Date(nextIso);
    if (isNaN(d.getTime())) return nextIso;

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

    const isToday =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();

    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const isTomorrow =
      d.getFullYear() === tomorrow.getFullYear() &&
      d.getMonth() === tomorrow.getMonth() &&
      d.getDate() === tomorrow.getDate();

    const connector = t.alarmsToday === 'Today' ? 'at' : 'в';
    if (isToday) return `${t.alarmsToday} ${connector} ${timeStr}`;
    if (isTomorrow) return `${t.alarmsTomorrow} ${connector} ${timeStr}`;

    const dateStr = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
    return `${dateStr} ${connector} ${timeStr}`;
  } catch {
    return nextIso;
  }
}

/** Formats repeat mode and days/date/interval into a concise human-readable summary */
export function formatRepeatSummary(
  alarm: { repeat: string; days?: number[]; date?: string | null; intervalMinutes?: number | null },
  t: Translations,
): string {
  switch (alarm.repeat) {
    case 'once':
      return t.alarmsRepeatOnce;
    case 'daily':
      return t.alarmsRepeatDaily;
    case 'days': {
      const days = alarm.days ?? [];
      if (days.length === 0) return t.alarmsRepeatDays;
      if (days.length === 7) return t.alarmsRepeatDaily;
      const sorted = [...days].sort((a, b) => a - b);
      if (sorted.length === 5 && sorted.every((d, i) => d === i + 1)) {
        return 'По будням';
      }
      if (sorted.length === 2 && sorted[0] === 0 && sorted[1] === 6) {
        return 'По выходным';
      }
      return sorted.map((d) => WEEKDAY_LABELS[d] || String(d)).join(', ');
    }
    case 'date':
      return alarm.date || t.alarmsRepeatDate;
    case 'interval':
      return `${t.alarmsIntervalEvery} ${alarm.intervalMinutes || 60} ${t.alarmsIntervalMinutes}`;
    default:
      return alarm.repeat;
  }
}

function toAlarmItem(alarm: Alarm): AlarmItem {
  return {
    id: alarm.id,
    title: alarm.label,
    label: alarm.label,
    time: alarm.time,
    repeat: alarm.repeat,
    days: alarm.days,
    date: alarm.date || undefined,
    intervalMinutes: alarm.intervalMinutes || undefined,
    windowStart: alarm.windowStart || undefined,
    windowEnd: alarm.windowEnd || undefined,
    enabled: alarm.enabled,
    sound: alarm.sound,
    voicePrompt: alarm.voicePrompt || undefined,
    note: alarm.note || undefined,
    ...(alarm.scheduleId ? { scheduleId: alarm.scheduleId } : {}),
  };
}

export const Alarms: React.FC<AlarmsProps> = ({
  theme,
  alarms: propsAlarms,
  onUpdateAlarms,
  dynamicUi,
}) => {
  const t = I18nService.t();
  const [isAllExpanded, setIsAllExpanded] = useState(false);
  const [showAiScheduler, setShowAiScheduler] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiDrafts, setAiDrafts] = useState<GeneratedAlarmDraft[]>([]);

  // Internal alarms state
  const [localAlarms, setLocalAlarms] = useState<Alarm[]>([]);
  const effectiveAlarms: Alarm[] = useMemo(() => {
    if (propsAlarms && propsAlarms.length > 0) {
      return propsAlarms.map(toAlarm);
    }
    return localAlarms;
  }, [propsAlarms, localAlarms]);

  // Next firing previews
  const [previews, setPreviews] = useState<Record<string, AlarmPreview>>({});

  // Clock
  const [currentTime, setCurrentTime] = useState('');

  // Modal sheet state
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const [selectedAlarm, setSelectedAlarm] = useState<Alarm | null>(null);

  // Collapsible AI schedule intake state

  const fetchPreviews = useCallback(async (list: Alarm[]) => {
    try {
      const p = await previewAlarms(list);
      const map: Record<string, AlarmPreview> = {};
      for (const item of p) {
        map[item.id] = item;
      }
      setPreviews(map);
    } catch (e) {
      console.warn('Failed to load alarm previews:', e);
    }
  }, []);

  const refreshAlarms = useCallback(async () => {
    try {
      const dbList = await listAlarms();
      setLocalAlarms(dbList);
      void fetchPreviews(dbList);
      if (onUpdateAlarms) {
        onUpdateAlarms(dbList.map(toAlarmItem));
      }
    } catch (e) {
      console.warn('Failed to refresh alarms:', e);
    }
  }, [fetchPreviews, onUpdateAlarms]);

  const handleGenerateAiSchedule = async () => {
    if (!aiPrompt.trim() || aiGenerating) return;
    setAiGenerating(true);
    try {
      const drafts = await generateAiAlarmSchedule(aiPrompt);
      setAiDrafts(drafts);
    } finally {
      setAiGenerating(false);
    }
  };

  const handleApplyAiDrafts = async () => {
    if (aiDrafts.length === 0) return;
    const created: Alarm[] = aiDrafts.map((d, idx) => ({
      id: `alarm_ai_${Date.now()}_${idx}`,
      label: d.label,
      time: d.time,
      repeat: d.repeat,
      days: d.days,
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'default',
      voicePrompt: null,
      note: d.note,
    }));
    const merged = [...effectiveAlarms, ...created];
    setLocalAlarms(merged);
    onUpdateAlarms?.(merged.map(toAlarmItem));
    for (const item of created) {
      await saveAlarm(item);
    }
    void fetchPreviews(merged);
    setAiDrafts([]);
    setAiPrompt('');
    setShowAiScheduler(false);
  };

  // Initial load
  useEffect(() => {
    let active = true;
    const indexPreviews = (list: AlarmPreview[]) => {
      const map: Record<string, AlarmPreview> = {};
      for (const item of list) map[item.id] = item;
      return map;
    };

    const load = propsAlarms
      ? previewAlarms(propsAlarms.map(toAlarm)).then((list) => {
          if (active) setPreviews(indexPreviews(list));
        })
      : listAlarms().then((dbList) => {
          if (!active) return;
          setLocalAlarms(dbList);
          onUpdateAlarms?.(dbList.map(toAlarmItem));
          return previewAlarms(dbList).then((list) => {
            if (active) setPreviews(indexPreviews(list));
          });
        });

    void load.catch((e) => console.warn('Failed to load alarms:', e));
    return () => {
      active = false;
    };
  }, [propsAlarms, onUpdateAlarms]);

  // Subscribe to data changes
  useEffect(() => {
    const unsubscribe = onDataChanged((table) => {
      if (table === 'alarms') {
        void refreshAlarms();
      }
    });
    return unsubscribe;
  }, [refreshAlarms]);

  // Display clock
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setCurrentTime(
        `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
      );
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, []);

  const handleOpenCreate = () => {
    setSelectedAlarm(null);
    setIsSheetOpen(true);
  };

  const handleOpenEdit = (alarm: Alarm) => {
    setSelectedAlarm(alarm);
    setIsSheetOpen(true);
  };

  const handleCloseSheet = () => {
    setIsSheetOpen(false);
    setSelectedAlarm(null);
  };

  const handleSaveAlarm = async (alarmData: Alarm) => {
    const isEdit = effectiveAlarms.some((a) => a.id === alarmData.id);
    const updatedList = isEdit
      ? effectiveAlarms.map((a) => (a.id === alarmData.id ? alarmData : a))
      : [alarmData, ...effectiveAlarms];

    setLocalAlarms(updatedList);
    onUpdateAlarms?.(updatedList.map(toAlarmItem));

    await saveAlarm(alarmData);
    void fetchPreviews(updatedList);
  };

  const createQuickAlarm = async (labelVal: string, timeVal: string, repeatVal: AlarmRepeat) => {
    const alarmData: Alarm = {
      id: `alarm_${Date.now()}`,
      label: labelVal,
      time: timeVal,
      repeat: repeatVal,
      days: [],
      date: null,
      intervalMinutes: null,
      windowStart: null,
      windowEnd: null,
      enabled: true,
      sound: 'gentle',
      note: null,
    };
    const updatedList = [alarmData, ...effectiveAlarms];
    setLocalAlarms(updatedList);
    onUpdateAlarms?.(updatedList.map(toAlarmItem));
    await saveAlarm(alarmData);
    void fetchPreviews(updatedList);
  };

  const handleQuickIn30 = () => {
    const d = new Date(Date.now() + 30 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    void createQuickAlarm(t.alarmsQuickIn30, timeStr, 'once');
  };

  const handleQuickTomorrow8 = () => {
    void createQuickAlarm(t.alarmsQuickTomorrow8, '08:00', 'once');
  };

  const handleQuickDaily730 = () => {
    void createQuickAlarm(t.alarmsQuickDaily730, '07:30', 'daily');
  };

  const handleToggle = async (id: string, currentEnabled: boolean) => {
    const updated = effectiveAlarms.map((a) =>
      a.id === id ? { ...a, enabled: !currentEnabled } : a,
    );
    setLocalAlarms(updated);
    onUpdateAlarms?.(updated.map(toAlarmItem));
    await apiToggleAlarm(id, !currentEnabled);
    void fetchPreviews(updated);
  };

  const handleDelete = async (id: string) => {
    const updated = effectiveAlarms.filter((a) => a.id !== id);
    setLocalAlarms(updated);
    onUpdateAlarms?.(updated.map(toAlarmItem));
    await apiDeleteAlarm(id);
    void fetchPreviews(updated);
  };

  const isDerived = (a: Alarm | AlarmItem) => Boolean(a.scheduleId);

  return (
    <div
      className="relative w-full h-full overflow-hidden bg-black select-none text-white flex flex-col"
      data-testid="alarms-view-root"
      style={{
        color: theme?.text || '#ffffff',
      }}
    >
      {/* Ambient canvas — space only: the alarm list is the subject here, and
          the hourglass reads as the Pomodoro timer (user asked it removed). */}
      <WinterCanvas
        className="absolute inset-0 pointer-events-none"
        showHourglass={false}
      />

      {/* Floating Canvas UI Container */}
      <div className="relative z-10 flex flex-col h-full max-w-4xl w-full mx-auto p-4 sm:p-6 gap-3 sm:gap-4 overflow-hidden">
        {/* 1. Header Bar: Compact floating bar */}
        <header className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl shadow-lg transition-colors hover:border-white/20">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-[var(--accent)] shrink-0">
              <Bell size={16} />
            </div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight text-white">
                {t.alarmsTitle}
              </h2>
              <span className="text-[11px] px-2 py-0.5 rounded-full font-mono font-medium bg-white/10 border border-white/10 text-white/70">
                {effectiveAlarms.length}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {dynamicUi?.layout?.showCurrentTimeBadge !== false && (
              <div
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-mono font-medium border border-white/10 bg-white/5 text-white/70"
                title="Текущее время"
              >
                <Clock size={13} className="text-white/50" />
                <span>{currentTime || '--:--'}</span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowAiScheduler((v) => !v)}
              data-testid="alarms-ai-schedule-btn"
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                showAiScheduler
                  ? 'border-[var(--accent)] bg-[var(--accent)]/20 text-white'
                  : 'border-white/15 bg-white/5 text-white/80 hover:text-white hover:bg-white/10'
              }`}
            >
              <Sparkles size={13} className="text-[var(--accent)]" />
              <span>ИИ-расписание</span>
            </button>

            <button
              type="button"
              onClick={handleOpenCreate}
              data-testid="new-alarm-btn"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--bg)] shadow-sm hover:opacity-90 active:scale-95 transition-all cursor-pointer select-none"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--bg, #000)',
              }}
              title={t.alarmsNew}
              aria-label={t.alarmsNew}
            >
              <Plus size={14} />
              <span>{t.alarmsNew}</span>
            </button>
          </div>
        </header>

        {/* AI Schedule Generator Panel */}
        {showAiScheduler && (
          <div
            data-testid="alarms-ai-schedule-panel"
            className="shrink-0 p-4 rounded-2xl border border-white/15 bg-black/55 backdrop-blur-xl space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Sparkles size={14} className="text-[var(--accent)]" />
                <span>Создать расписание будильников по описанию задач</span>
              </div>
            </div>
            <textarea
              data-testid="alarms-ai-prompt-input"
              rows={2}
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              placeholder="Например: 08:00 зарядка каждый день, 10:30 стендап по будням, 14:00 проверка PR, 18:00 подведение итогов..."
              className="w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white placeholder-white/40 focus:outline-none focus:border-[var(--accent)] resize-none"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-white/50">
                Нейросеть разобьёт задачи на будильники с временем и пошаговыми инструкциями.
              </span>
              <button
                type="button"
                data-testid="alarms-ai-generate-btn"
                disabled={!aiPrompt.trim() || aiGenerating}
                onClick={() => void handleGenerateAiSchedule()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--bg)] disabled:opacity-40 cursor-pointer shrink-0"
              >
                {aiGenerating ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                <span>Сгенерировать</span>
              </button>
            </div>
            {aiDrafts.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-white/10">
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {aiDrafts.map((d, idx) => (
                    <div
                      key={`${d.time}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="font-mono font-bold text-[var(--accent)]">{d.time}</span>
                        <span className="font-medium text-white truncate">{d.label}</span>
                      </div>
                      <span className="text-[10px] text-white/50 font-mono shrink-0">{d.repeat}</span>
                    </div>
                  ))}
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="alarms-ai-apply-btn"
                    onClick={() => void handleApplyAiDrafts()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-emerald-500 text-black hover:bg-emerald-400 cursor-pointer"
                  >
                    <Plus size={13} />
                    <span>Добавить все ({aiDrafts.length})</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 2. Utility Row: Quick Presets + Sound */}
        <div className="shrink-0 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Quick Presets (chips) */}
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={handleQuickIn30}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-black/40 hover:bg-white/10 border border-white/10 hover:border-white/20 text-white/80 hover:text-white backdrop-blur-xl transition-all cursor-pointer shadow-sm"
                data-testid="quick-alarm-in-30"
              >
                <Clock size={12} className="text-[var(--accent)]" />
                <span>{t.alarmsQuickIn30}</span>
              </button>
              <button
                type="button"
                onClick={handleQuickTomorrow8}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-black/40 hover:bg-white/10 border border-white/10 hover:border-white/20 text-white/80 hover:text-white backdrop-blur-xl transition-all cursor-pointer shadow-sm"
                data-testid="quick-alarm-tomorrow-8"
              >
                <Bell size={12} className="text-[var(--accent)]" />
                <span>{t.alarmsQuickTomorrow8}</span>
              </button>
              <button
                type="button"
                onClick={handleQuickDaily730}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-black/40 hover:bg-white/10 border border-white/10 hover:border-white/20 text-white/80 hover:text-white backdrop-blur-xl transition-all cursor-pointer shadow-sm"
                data-testid="quick-alarm-daily-730"
              >
                <Plus size={12} className="text-[var(--accent)]" />
                <span>{t.alarmsQuickDaily730}</span>
              </button>
            </div>
          </div>

          {/* Sound settings row: compact */}
          <AlarmAudio />
        </div>

        {/* 3. Alarm List: HERO SURFACE with generous vertical rhythm, scrolls independently */}
        <div
          data-testid="alarms-hero-list"
          className="flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col gap-3"
        >
          {effectiveAlarms.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-8">
              <div className="max-w-md w-full rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-8 flex flex-col items-center text-center shadow-xl">
                <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center text-[var(--accent)] mb-4 shadow-inner">
                  <Bell size={24} />
                </div>
                <h3 className="text-base font-semibold text-white mb-1.5">
                  {t.alarmsEmpty}
                </h3>
                <p className="text-xs text-white/50 mb-6 max-w-xs leading-relaxed">
                  {t.assistantPrompt}
                </p>
                <button
                  type="button"
                  onClick={handleOpenCreate}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[var(--bg)] shadow-md hover:opacity-90 active:scale-95 transition-all cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--bg, #000)',
                  }}
                >
                  <Plus size={14} />
                  <span>{t.alarmsNew}</span>
                </button>
              </div>
            </div>
          ) : (
            (() => {
              const sortedAlarms = sortByNextRing(effectiveAlarms, previews);
              const enabledAlarms = sortedAlarms.filter((a) => a.enabled);
              const disabledAlarms = sortedAlarms.filter((a) => !a.enabled);
              const UPCOMING_LIMIT = 5;

              const upcomingAlarms = enabledAlarms.length > 0 ? enabledAlarms.slice(0, UPCOMING_LIMIT) : [];
              const remainingAlarms = enabledAlarms.length > 0
                ? [...enabledAlarms.slice(UPCOMING_LIMIT), ...disabledAlarms]
                : sortedAlarms;

              const renderAlarmRow = (alarm: Alarm) => {
                const derived = isDerived(alarm);
                const preview = previews[alarm.id];
                const nowMs = Date.now();
                const nextIso = preview?.next?.find((iso) => {
                  const t = new Date(iso).getTime();
                  return !isNaN(t) && t >= nowMs - 30_000;
                }) ?? preview?.next?.[0];

                const nextHuman = formatNextFiring(nextIso, !alarm.enabled, t);
                const countdown = alarm.enabled ? formatCountdown(nextIso, new Date(), t) : '';
                const repeatSummary = formatRepeatSummary(alarm, t);

                // Hero time is next ring (never past); fallback to configured time
                let heroTime = alarm.time;
                if (alarm.enabled && nextIso) {
                  const nextDate = new Date(nextIso);
                  const isPast = !isNaN(nextDate.getTime()) && nextDate.getTime() < nowMs - 30_000;
                  if (!isNaN(nextDate.getTime()) && !isPast) {
                    const pad = (n: number) => String(n).padStart(2, '0');
                    heroTime = `${pad(nextDate.getHours())}:${pad(nextDate.getMinutes())}`;
                  }
                }

                return (
                  <div
                    key={alarm.id}
                    className={`group relative rounded-2xl border border-white/10 bg-black/40 backdrop-blur-xl p-4 sm:p-5 flex items-center justify-between gap-4 shadow-lg transition-all hover:border-white/20 hover:bg-black/50 ${
                      alarm.enabled ? 'opacity-100' : 'opacity-50'
                    }`}
                    data-testid={`alarm-row-${alarm.id}`}
                  >
                    {/* Left: Big prominent hero time + label + repeat + countdown */}
                    <button
                      type="button"
                      disabled={derived}
                      aria-label={`Редактировать будильник ${alarm.label}, ${alarm.time}`}
                      className={`flex flex-col sm:flex-row sm:items-baseline gap-2 sm:gap-6 min-w-0 flex-1 text-left bg-transparent border-0 p-0 ${
                        !derived ? 'cursor-pointer' : 'cursor-default'
                      }`}
                      onClick={() => !derived && handleOpenEdit(alarm)}
                    >
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span
                          className="font-mono text-3xl sm:text-4xl font-bold tracking-tight text-white tabular-nums"
                          aria-label={`Время будильника ${alarm.label}`}
                        >
                          {heroTime}
                        </span>
                        {derived && (
                          <span
                            className="text-[10px] px-2 py-0.5 rounded-full border border-white/15 bg-white/5 text-white/50 shrink-0 font-medium"
                            title="Из программы"
                          >
                            Программа
                          </span>
                        )}
                      </div>

                      <div className="flex flex-col min-w-0 justify-center">
                        <span
                          title={alarm.label}
                          className={`text-sm sm:text-base font-semibold line-clamp-2 break-words text-white/90 ${
                            !derived ? 'group-hover:text-white transition-colors' : ''
                          }`}
                        >
                          {alarm.label}
                        </span>
                        <div className="flex items-center gap-2 text-xs text-white/50 flex-wrap mt-0.5">
                          <span>{repeatSummary}</span>
                          {alarm.enabled && heroTime !== alarm.time && (
                            <>
                              <span className="opacity-30">•</span>
                              <span className="text-white/40">старт {alarm.time}</span>
                            </>
                          )}
                          {nextHuman && (
                            <>
                              <span className="opacity-30">•</span>
                              <span
                                style={{
                                  color: alarm.enabled ? 'var(--accent)' : 'rgba(255,255,255,0.4)',
                                }}
                              >
                                {nextHuman}
                              </span>
                            </>
                          )}
                          {countdown && (
                            <>
                              <span className="opacity-30">•</span>
                              <span
                                className="font-medium"
                                style={{
                                  color: alarm.enabled ? 'var(--accent)' : 'rgba(255,255,255,0.4)',
                                }}
                                data-testid={`alarm-countdown-${alarm.id}`}
                              >
                                {countdown}
                              </span>
                            </>
                          )}
                        </div>
                        {/* Note in full (no ellipsis truncation) */}
                        {Boolean(alarm.note && alarm.note.trim()) && (
                          <div
                            className="mt-1 text-xs text-white/70 font-normal leading-relaxed break-words whitespace-normal"
                            title={alarm.note || undefined}
                            data-testid={`alarm-note-${alarm.id}`}
                          >
                            {alarm.note}
                          </div>
                        )}
                      </div>
                    </button>

                    {/* Right actions: Toggle + Edit + Delete */}
                    <div className="flex items-center gap-2 shrink-0">
                      <div
                        title={
                          derived
                            ? 'Включается вместе с программой'
                            : alarm.enabled
                              ? 'Выключить будильник'
                              : 'Включить будильник'
                        }
                        className={derived ? 'cursor-not-allowed opacity-40' : ''}
                        data-testid={`alarm-toggle-wrap-${alarm.id}`}
                      >
                        <Toggle
                          checked={alarm.enabled}
                          onChange={() => handleToggle(alarm.id, alarm.enabled)}
                          disabled={derived}
                        />
                      </div>

                      <button
                        type="button"
                        disabled={derived}
                        onClick={() => handleOpenEdit(alarm)}
                        title={derived ? 'Редактируется в шаге программы' : 'Редактировать будильник'}
                        aria-label={`Редактировать ${alarm.label}`}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/15 text-white/60 hover:text-white transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed border border-white/5 hover:border-white/10"
                      >
                        <Edit2 size={14} />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDelete(alarm.id)}
                        title="Удалить"
                        aria-label={`Удалить ${alarm.label}`}
                        className="p-2 rounded-xl bg-white/5 hover:bg-red-500/20 text-white/50 hover:text-red-400 transition-colors cursor-pointer border border-white/5 hover:border-red-500/20"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              };

              return (
                <div className="space-y-4">
                  {/* 1. Ближайшие (Upcoming) Group */}
                  <div className="space-y-3" data-testid="alarms-upcoming-section">
                    <div className="flex items-center justify-between px-1">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-white/60">
                        {t.alarmsSectionUpcoming}
                      </h4>
                      <span className="text-[11px] font-mono text-white/40">
                        {upcomingAlarms.length}
                      </span>
                    </div>

                    {upcomingAlarms.length === 0 ? (
                      <div
                        className="rounded-2xl border border-dashed border-white/10 bg-white/5 p-4 text-center text-xs text-white/40 italic"
                        data-testid="upcoming-empty-notice"
                      >
                        {t.alarmsEmpty}
                      </div>
                    ) : (
                      upcomingAlarms.map(renderAlarmRow)
                    )}
                  </div>

                  {/* 2. Все будильники (N) Collapsible Group */}
                  {remainingAlarms.length > 0 && (
                    <div className="space-y-3 pt-2" data-testid="alarms-remaining-section">
                      <button
                        type="button"
                        onClick={() => setIsAllExpanded((prev) => !prev)}
                        data-testid="toggle-remaining-alarms"
                        aria-expanded={isAllExpanded}
                        className="flex items-center justify-between w-full px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 transition-colors cursor-pointer text-left"
                      >
                        <span className="text-xs font-semibold uppercase tracking-wider text-white/70">
                          {t.alarmsSectionAll} ({remainingAlarms.length})
                        </span>
                        <ChevronDown
                          size={14}
                          className={`text-white/50 transition-transform duration-200 ${
                            isAllExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {isAllExpanded && (
                        <div className="space-y-3 pt-1" data-testid="alarms-remaining-list">
                          {remainingAlarms.map(renderAlarmRow)}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })())}
        </div>
      </div>

      {/* Modal sheet for create / edit */}
      {isSheetOpen && (
        <AlarmEditorSheet
          key={selectedAlarm?.id || 'new'}
          isOpen={isSheetOpen}
          alarm={selectedAlarm}
          onClose={handleCloseSheet}
          onSave={handleSaveAlarm}
          onDelete={handleDelete}
          theme={theme}
        />
      )}
    </div>
  );
};
