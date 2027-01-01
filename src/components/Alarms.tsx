import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Plus,
  Trash2,
  Bell,
  Clock,
  Edit2,
  ChevronDown,
  Volume2,
  CalendarDays,
  List,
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
  getAlarmMedia,
  resolveAlarmMediaSrc,
} from '../services/alarmMedia';

/** Short weekday labels, indexed 0 = Sunday to match stored format */
export const WEEKDAY_LABELS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'] as const;

const WEEK_ORDER: Array<{ day: number; short: string; full: string }> = [
  { day: 1, short: 'Пн', full: 'Понедельник' },
  { day: 2, short: 'Вт', full: 'Вторник' },
  { day: 3, short: 'Ср', full: 'Среда' },
  { day: 4, short: 'Чт', full: 'Четверг' },
  { day: 5, short: 'Пт', full: 'Пятница' },
  { day: 6, short: 'Сб', full: 'Суббота' },
  { day: 0, short: 'Вс', full: 'Воскресенье' },
];

type AlarmsViewMode = 'list' | 'by-day';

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
  const [showSoundDrawer, setShowSoundDrawer] = useState(false);
  const [viewMode, setViewMode] = useState<AlarmsViewMode>(() => {
    try {
      const saved = window.localStorage.getItem('tempo_alarms_view_mode');
      return saved === 'by-day' ? 'by-day' : 'list';
    } catch {
      return 'list';
    }
  });
  const [selectedDayFilter, setSelectedDayFilter] = useState<number | 'all'>('all');

  const handleSetViewMode = (mode: AlarmsViewMode) => {
    setViewMode(mode);
    try {
      window.localStorage.setItem('tempo_alarms_view_mode', mode);
    } catch {
      // ignore storage errors
    }
  };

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
      className="relative w-full h-full overflow-hidden bg-[var(--bg)] select-none text-[var(--text)] flex flex-col"
      data-testid="alarms-view-root"
      style={{
        color: theme?.text || 'var(--text)',
      }}
    >
      {/* Ambient canvas — space only: the alarm list is the subject here, and
          the hourglass reads as the Pomodoro timer (user asked it removed). */}
      <WinterCanvas
        className="absolute inset-0 pointer-events-none"
        showHourglass={false}
      />

      {/* Minimalist Canvas UI Container */}
      <div className="relative z-10 flex flex-col h-full max-w-3xl w-full mx-auto px-5 py-5 gap-4 overflow-hidden">
        {/* 1. Minimalist Header */}
        <header className="shrink-0 flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold tracking-tight text-[var(--text)]">
              {t.alarmsTitle}
            </h2>
            <span className="text-xs font-mono text-[var(--text-faint)]">
              {effectiveAlarms.length}
            </span>
            {dynamicUi?.layout?.showCurrentTimeBadge !== false && (
              <span
                className="text-xs font-mono text-[var(--text-muted)] pl-2 border-l border-[var(--border-subtle)] tabular-nums"
                title="Текущее время"
              >
                {currentTime || '--:--'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <div
              role="tablist"
              aria-label="Режим отображения будильников"
              className="inline-flex h-8 items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'list'}
                data-testid="alarms-view-list-btn"
                onClick={() => handleSetViewMode('list')}
                className={`inline-flex h-7 items-center gap-1.5 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-[var(--elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <List size={12} />
                <span>Список</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'by-day'}
                data-testid="alarms-view-by-day-btn"
                onClick={() => handleSetViewMode('by-day')}
                className={`inline-flex h-7 items-center gap-1.5 px-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  viewMode === 'by-day'
                    ? 'bg-[var(--elevated)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <CalendarDays size={12} />
                <span>По дням</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowSoundDrawer((v) => !v)}
              data-testid="alarms-sound-toggle-btn"
              aria-expanded={showSoundDrawer}
              title={t.alarmsSound}
              className={`inline-flex h-8 items-center gap-1.5 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                showSoundDrawer
                  ? 'border-[var(--border-strong)] bg-[var(--surface-active)] text-[var(--text)]'
                  : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)]'
              }`}
            >
              <Volume2 size={13} />
              <span className="hidden sm:inline">{t.alarmsSound}</span>
            </button>

            <button
              type="button"
              onClick={handleOpenCreate}
              data-testid="new-alarm-btn"
              className="inline-flex h-8 items-center gap-1.5 px-3 rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 active:scale-95 transition-all cursor-pointer select-none"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
              title={t.alarmsNew}
              aria-label={t.alarmsNew}
            >
              <Plus size={14} />
              <span>{t.alarmsNew}</span>
            </button>
          </div>
        </header>

        {/* Collapsible Default Sound Settings */}
        {showSoundDrawer && (
          <div className="shrink-0">
            <AlarmAudio />
          </div>
        )}

        {/* 2. Quiet Quick Presets (shown only in List view to keep By-Day schedule clean) */}
        {viewMode === 'list' && (
        <div className="shrink-0 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleQuickIn30}
            className="inline-flex h-7 items-center gap-1.5 px-2.5 rounded-lg text-[11px] font-medium bg-[var(--surface)]/70 hover:bg-[var(--surface-hover)] border border-[var(--border-subtle)] hover:border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
            data-testid="quick-alarm-in-30"
          >
            <Clock size={11} className="text-[var(--accent)]" />
            <span>{t.alarmsQuickIn30}</span>
          </button>
          <button
            type="button"
            onClick={handleQuickTomorrow8}
            className="inline-flex h-7 items-center gap-1.5 px-2.5 rounded-lg text-[11px] font-medium bg-[var(--surface)]/70 hover:bg-[var(--surface-hover)] border border-[var(--border-subtle)] hover:border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
            data-testid="quick-alarm-tomorrow-8"
          >
            <Bell size={11} className="text-[var(--accent)]" />
            <span>{t.alarmsQuickTomorrow8}</span>
          </button>
          <button
            type="button"
            onClick={handleQuickDaily730}
            className="inline-flex h-7 items-center gap-1.5 px-2.5 rounded-lg text-[11px] font-medium bg-[var(--surface)]/70 hover:bg-[var(--surface-hover)] border border-[var(--border-subtle)] hover:border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer"
            data-testid="quick-alarm-daily-730"
          >
            <Plus size={11} className="text-[var(--accent)]" />
            <span>{t.alarmsQuickDaily730}</span>
          </button>
        </div>
        )}

        {/* 3. Alarm List: HERO SURFACE with generous vertical rhythm, scrolls independently */}
        <div
          data-testid="alarms-hero-list"
          className="flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col gap-3"
        >
          {effectiveAlarms.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-8">
              <div className="max-w-md w-full rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-8 flex flex-col items-center text-center">
                <div className="w-12 h-12 rounded-2xl bg-[var(--surface-hover)] border border-[var(--border)] flex items-center justify-center text-[var(--accent)] mb-4 shadow-inner">
                  <Bell size={24} />
                </div>
                <h3 className="text-base font-semibold text-[var(--text)] mb-1.5">
                  {t.alarmsEmpty}
                </h3>
                <p className="text-xs text-[var(--text-muted)] mb-6 max-w-xs leading-relaxed">
                  {I18nService.getLang() === 'ru'
                    ? 'Выберите быстрый вариант выше или задайте время и повторение.'
                    : 'Choose a shortcut above or set a time and repeat schedule.'}
                </p>
                <button
                  type="button"
                  onClick={handleOpenCreate}
                    className="inline-flex h-9 items-center gap-2 px-4 rounded-[var(--radius-control)] text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 active:scale-95 transition-all cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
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

                const alarmMedia = getAlarmMedia(alarm.id);

                return (
                  <div
                    key={alarm.id}
                    className={`group relative rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)]/80 px-4 py-3.5 flex items-center justify-between gap-4 transition-colors hover:border-[var(--border)] hover:bg-[var(--surface)] ${
                      alarm.enabled ? 'opacity-100' : 'opacity-45'
                    }`}
                    data-testid={`alarm-row-${alarm.id}`}
                  >
                    {/* Left: Big prominent hero time + optional thumbnail + label + note */}
                    <button
                      type="button"
                      disabled={derived}
                      aria-label={`Редактировать будильник ${alarm.label}, ${alarm.time}`}
                      className={`flex items-center gap-4 min-w-0 flex-1 text-left bg-transparent border-0 p-0 rounded-lg ${
                        !derived ? 'cursor-pointer focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]' : 'cursor-default'
                      }`}
                      onClick={() => !derived && handleOpenEdit(alarm)}
                    >
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className="font-mono text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text)] tabular-nums"
                          aria-label={`Время будильника ${alarm.label}`}
                        >
                          {heroTime}
                        </span>
                        {derived && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded-full border border-[var(--border)] bg-[var(--surface-hover)] text-[var(--text-muted)] shrink-0 font-medium"
                            title="Из программы"
                          >
                            Программа
                          </span>
                        )}
                      </div>

                      {alarmMedia && alarmMedia.kind !== 'video' && (
                        <img
                          src={resolveAlarmMediaSrc(alarmMedia.src)}
                          alt={alarm.label}
                          className="w-10 h-10 rounded-lg object-cover border border-[var(--border)] shrink-0 bg-black/30"
                        />
                      )}

                      <div className="flex flex-col min-w-0 justify-center">
                        <span
                          title={alarm.label}
                          className={`text-sm sm:text-base font-semibold line-clamp-2 break-words text-[var(--text)] ${
                            !derived ? 'group-hover:text-[var(--text)] transition-colors' : ''
                          }`}
                        >
                          {alarm.label}
                        </span>
                        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] flex-wrap mt-0.5">
                          <span>{repeatSummary}</span>
                          {alarm.enabled && heroTime !== alarm.time && (
                            <>
                              <span className="opacity-30">•</span>
                              <span className="text-[var(--text-faint)]">старт {alarm.time}</span>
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
                            className="mt-1 text-xs text-[var(--text-secondary)] font-normal leading-relaxed break-words whitespace-normal"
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
                        className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-muted)] hover:text-[var(--text)] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed border border-[var(--border)] hover:border-[var(--border-strong)]"
                      >
                        <Edit2 size={14} />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDelete(alarm.id)}
                        title="Удалить"
                        aria-label={`Удалить ${alarm.label}`}
                        className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-control)] bg-[var(--surface)] hover:bg-[var(--danger-soft)] text-[var(--text-muted)] hover:text-[var(--danger-text)] transition-colors cursor-pointer border border-[var(--border)] hover:border-[var(--danger-border)]"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              };

              if (viewMode === 'by-day') {
                const byTime = (a: Alarm, b: Alarm) => a.time.localeCompare(b.time);
                const alarmsForDay = (dayIdx: number) =>
                  effectiveAlarms
                    .filter((a) => {
                      if (a.repeat === 'daily' || a.repeat === 'interval') return true;
                      if (a.repeat === 'days') return (a.days ?? []).includes(dayIdx);
                      if (a.repeat === 'date' && a.date) {
                        const d = new Date(`${a.date}T00:00:00`);
                        return !isNaN(d.getTime()) && d.getDay() === dayIdx;
                      }
                      return false;
                    })
                    .sort(byTime);

                const dailyAlarms = effectiveAlarms
                  .filter((a) => a.repeat === 'daily' || a.repeat === 'interval')
                  .sort(byTime);
                const onceAlarms = effectiveAlarms
                  .filter((a) => a.repeat === 'once' || a.repeat === 'date')
                  .sort(byTime);

                const dayBuckets = WEEK_ORDER.map((w) => {
                  const specific = effectiveAlarms
                    .filter((a) => a.repeat === 'days' && (a.days ?? []).includes(w.day))
                    .sort(byTime);
                  const allForDay = alarmsForDay(w.day);
                  return { ...w, specific, allForDay };
                });

                const todayDow = new Date().getDay();

                return (
                  <div className="space-y-4" data-testid="alarms-by-day-view">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedDayFilter('all')}
                        className={`h-7 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          selectedDayFilter === 'all'
                            ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--surface)]/70 text-[var(--text-muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        Все дни ({effectiveAlarms.length})
                      </button>
                      {dayBuckets.map((b) => (
                        <button
                          key={b.day}
                          type="button"
                          onClick={() => setSelectedDayFilter(b.day)}
                          className={`h-7 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                            selectedDayFilter === b.day
                              ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]'
                              : b.day === todayDow
                                ? 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)]'
                                : 'border-[var(--border-subtle)] bg-[var(--surface)]/70 text-[var(--text-muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {b.short}
                          {b.allForDay.length > 0 && (
                            <span className="ml-1 font-mono text-[10px] opacity-70">{b.allForDay.length}</span>
                          )}
                        </button>
                      ))}
                    </div>

                    {selectedDayFilter === 'all' ? (
                      <div className="space-y-5">
                        {dailyAlarms.length > 0 && (
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between px-1">
                              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Ежедневно
                              </h4>
                              <span className="text-[11px] font-mono text-[var(--text-faint)]">
                                {dailyAlarms.length}
                              </span>
                            </div>
                            {dailyAlarms.map(renderAlarmRow)}
                          </div>
                        )}

                        {dayBuckets
                          .filter((b) => b.specific.length > 0)
                          .map((b) => (
                            <div key={b.day} className="space-y-2.5">
                              <div className="flex items-center justify-between px-1">
                                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-2">
                                  <span>{b.full}</span>
                                  {b.day === todayDow && (
                                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] normal-case">
                                      Сегодня
                                    </span>
                                  )}
                                </h4>
                                <span className="text-[11px] font-mono text-[var(--text-faint)]">
                                  {b.specific.length}
                                </span>
                              </div>
                              {b.specific.map(renderAlarmRow)}
                            </div>
                          ))}

                        {onceAlarms.length > 0 && (
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between px-1">
                              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Разовые и по дате
                              </h4>
                              <span className="text-[11px] font-mono text-[var(--text-faint)]">
                                {onceAlarms.length}
                              </span>
                            </div>
                            {onceAlarms.map(renderAlarmRow)}
                          </div>
                        )}
                      </div>
                    ) : (
                      (() => {
                        const activeBucket = dayBuckets.find((b) => b.day === selectedDayFilter);
                        const list = activeBucket?.allForDay ?? [];
                        return (
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between px-1">
                              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                {activeBucket?.full}
                              </h4>
                              <span className="text-[11px] font-mono text-[var(--text-faint)]">
                                {list.length}
                              </span>
                            </div>
                            {list.length === 0 ? (
                              <div className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-hover)] p-6 text-center text-xs text-[var(--text-faint)]">
                                На этот день будильников нет
                              </div>
                            ) : (
                              list.map(renderAlarmRow)
                            )}
                          </div>
                        );
                      })()
                    )}
                  </div>
                );
              }

              return (
                <div className="space-y-4">
                  {/* 1. Ближайшие (Upcoming) Group */}
                  <div className="space-y-3" data-testid="alarms-upcoming-section">
                    <div className="flex items-center justify-between px-1">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        {t.alarmsSectionUpcoming}
                      </h4>
                      <span className="text-[11px] font-mono text-[var(--text-faint)]">
                        {upcomingAlarms.length}
                      </span>
                    </div>

                    {upcomingAlarms.length === 0 ? (
                      <div
                        className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-hover)] p-4 text-center text-xs text-[var(--text-faint)] italic"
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
                        className="flex h-9 items-center justify-between w-full px-3 rounded-[var(--radius-control)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] border border-[var(--border)] hover:border-[var(--border-strong)] transition-colors cursor-pointer text-left"
                      >
                        <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          {t.alarmsSectionAll} ({remainingAlarms.length})
                        </span>
                        <ChevronDown
                          size={14}
                          className={`text-[var(--text-muted)] transition-transform duration-200 ${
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
