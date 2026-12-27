import React, { useState, useEffect, useMemo } from 'react';
import {
  Clock,
  Sparkles,
  BarChart3,
  Bell,
  Flame,
} from 'lucide-react';
import { listSessions, type StoredSession } from '../services/sessionStore';
import {
  dayKey,
  focusByDay,
  focusByWeek,
  heatmap,
  pomodoroCount,
  currentStreak,
  longestStreak,
  taskProgress,
  formatFocus,
  summarizeAlarmMetrics,
  type DayBucket,
} from '../services/stats';
import { listTasks } from '../services/tasks';
import { alarmStats, type AlarmStats } from '../services/alarmEvents';
import { I18nService } from '../services/i18n';
import { onDataChanged } from '../services/appEvents';
import { Card, ScreenHeader, EmptyState } from './ui';
import type { TaskItem } from '../types';
import { WinterCanvas } from './WinterCanvas';
import { WinterBottomPlayer } from './WinterBottomPlayer';
import { BillingSection } from './BillingSection';
export interface StatsViewProps {
  tasks?: TaskItem[];
  alarmStatsProp?: AlarmStats;
}

export const StatsView: React.FC<StatsViewProps> = ({ tasks: tasksProp, alarmStatsProp }) => {
  const [, setLangTick] = useState(0);
  useEffect(() => I18nService.subscribe(() => setLangTick((prev) => prev + 1)), []);
  const t = I18nService.t();
  const locale = I18nService.getLang() === 'ru' ? 'ru-RU' : 'en-US';
  const [period, setPeriod] = useState<'day' | 'week'>('day');
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>(tasksProp ?? []);
  const [alarmData, setAlarmData] = useState<AlarmStats | null>(alarmStatsProp ?? null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const [loadedSessions, loadedTasks, loadedAlarmStats] = await Promise.all([
          listSessions(),
          tasksProp ? Promise.resolve(tasksProp) : listTasks(),
          alarmStatsProp ? Promise.resolve(alarmStatsProp) : alarmStats().catch(() => null),
        ]);
        if (active) {
          setSessions(loadedSessions);
          setTasks(loadedTasks);
          setAlarmData(loadedAlarmStats ?? null);
          setLoading(false);
        }
      } catch (err) {
        console.error('Failed to load stats:', err);
        if (active) setLoading(false);
      }
    };
    void load();

    const unsub = onDataChanged((table) => {
      if (table === 'tasks' || table === 'events' || table === 'lists' || table === 'alarms') {
        void load();
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [tasksProp, alarmStatsProp]);

  // Derived metrics
  const dayMap = useMemo(() => focusByDay(sessions), [sessions]);
  const weekMap = useMemo(() => focusByWeek(sessions), [sessions]);
  const heatmapBuckets = useMemo(() => heatmap(sessions, 12), [sessions]);
  const pomodoros = useMemo(() => pomodoroCount(sessions), [sessions]);
  const streakCurrent = useMemo(() => currentStreak(sessions), [sessions]);
  const streakLongest = useMemo(() => longestStreak(sessions), [sessions]);
  const { done: completedCount, total: totalCount } = useMemo(() => taskProgress(tasks), [tasks]);
  const rate = totalCount > 0 ? completedCount / totalCount : 0;
  const alarmSummary = useMemo(() => summarizeAlarmMetrics(alarmData), [alarmData]);

  // 14 days trailing buckets for daily chart
  const dayBuckets = useMemo<DayBucket[]>(() => {
    const buckets: DayBucket[] = [];
    const now = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const key = dayKey(d);
      buckets.push({
        date: key,
        seconds: dayMap[key] || 0,
      });
    }
    return buckets;
  }, [dayMap]);

  // 12 weeks trailing buckets for weekly chart
  const weekBuckets = useMemo<DayBucket[]>(() => {
    const buckets: DayBucket[] = [];
    const now = new Date();
    // Monday of current week
    const currentMon = new Date(now);
    const day = currentMon.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    currentMon.setDate(currentMon.getDate() + diff);

    for (let i = 11; i >= 0; i--) {
      const wDate = new Date(currentMon);
      wDate.setDate(currentMon.getDate() - i * 7);
      const year = wDate.getFullYear();
      const month = String(wDate.getMonth() + 1).padStart(2, '0');
      const d = String(wDate.getDate()).padStart(2, '0');
      const key = `${year}-${month}-${d}`;
      buckets.push({
        date: key,
        seconds: weekMap[key] || 0,
      });
    }
    return buckets;
  }, [weekMap]);


  const currentBuckets = period === 'day' ? dayBuckets : weekBuckets;
  const totalPeriodSeconds = currentBuckets.reduce((acc, b) => acc + b.seconds, 0);

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-sm text-[var(--text-muted)] bg-[var(--bg)]">
        <Clock className="w-5 h-5 animate-spin mr-2 text-[var(--accent)]" />
        <span>{t.statsLoading}</span>
      </div>
    );
  }

  // Empty state: app nobody has used yet must say what will appear and why
  if (sessions.length === 0 && tasks.length === 0 && alarmSummary.isEmpty) {
    return (
      <div
        data-testid="stats-empty-state"
        className="relative flex-1 h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-none"
      >
        <div className="w-full h-full overflow-y-auto px-6 py-6 md:px-8 space-y-6 relative z-10 select-none no-scrollbar pb-24">
          <div className="max-w-3xl mx-auto">
            <EmptyState
              icon={<BarChart3 className="w-8 h-8 text-[var(--text-faint)]" />}
              title={t.statsEmptyTitle}
              description={t.statsEmptyBody}
              action={
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] px-3 py-1.5 rounded-full bg-[var(--elevated)] border border-[var(--border)]">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>{t.statsEmptyHint}</span>
                </div>
              }
            />
          </div>
          {/* Billing & Timesheet Section (R03, R04, R05) */}
          <div data-testid="stats-billing-section" className="w-full">
            <BillingSection />
          </div>
        </div>
        <WinterBottomPlayer />
      </div>
    );
  }

  const maxBucketSec = Math.max(1, ...currentBuckets.map((b) => b.seconds));
  const todayKey = dayKey(new Date());
  const chartItems = currentBuckets.map((b) => {
    const parts = b.date.split('-').map(Number);
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    const isCurrent = period === 'day' ? b.date === todayKey : false;
    const label =
      period === 'day'
        ? d.toLocaleDateString(locale, { weekday: 'narrow' })
        : `${parts[1]}/${parts[2]}`;
    const subLabel = period === 'day' ? String(d.getDate()) : '';
    return {
      key: b.date,
      label,
      subLabel,
      seconds: b.seconds,
      isCurrent,
    };
  });

  return (
    <div className="relative flex-1 h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-none">
      {/* Subtle ambient background */}
      <div className="opacity-25 pointer-events-none">
        <WinterCanvas className="absolute inset-0" />
      </div>

      {/* Full-Width Responsive Statistics & Billing Workspace */}
      <div className="w-full h-full overflow-y-auto px-6 py-6 md:px-8 space-y-5 relative z-10 select-none no-scrollbar pb-24">
        {/* Header Title */}
        <ScreenHeader
          title={
            <div className="flex items-center gap-2">
              <BarChart3 size={18} style={{ color: 'var(--accent)' }} />
              <span>{t.statsTitle}</span>
            </div>
          }
          action={
            <div
              role="radiogroup"
              aria-label={period === 'day' ? t.statsPeriodDay : t.statsPeriodWeek}
              className="inline-flex p-1 rounded-[var(--radius-control)] items-center gap-1 bg-[var(--surface)] border border-[var(--border)]"
            >
              <button
                type="button"
                role="radio"
                aria-checked={period === 'day'}
                data-testid="toggle-period-day"
                onClick={() => setPeriod('day')}
                className={`h-8 px-3 text-xs font-medium rounded-[6px] transition-colors duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                  period === 'day'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                {t.statsPeriodDay}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={period === 'week'}
                data-testid="toggle-period-week"
                onClick={() => setPeriod('week')}
                className={`h-8 px-3 text-xs font-medium rounded-[6px] transition-colors duration-150 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                  period === 'week'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                {t.statsPeriodWeek}
              </button>
            </div>
          }
          className="pb-1"
        />

        {/* Top KPI Summary Strip — Stretched Full Width */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Card variant="surface" padding="md" className="flex items-center justify-between relative overflow-hidden">
            <div className="space-y-1 z-10">
              <div className="text-xs font-medium text-[var(--text-muted)]">{t.statsCurrentStreak}</div>
              <div className="flex items-baseline gap-1.5">
                <span
                  data-testid="current-streak"
                  className="text-3xl font-bold text-[var(--text)] tracking-tight leading-none"
                >
                  {streakCurrent}
                </span>
                <span className="text-xs text-[var(--text-muted)]">{t.statsDays}</span>
              </div>
              <div className="text-[11px] text-[var(--text-faint)]">
                {t.statsLongest.replace('{n}', String(streakLongest))}
              </div>
            </div>
            <Flame size={22} className="text-[var(--accent)] opacity-80 shrink-0" />
          </Card>

          <Card variant="surface" padding="md" className="space-y-1">
            <div data-testid="period-focus-label" className="text-xs font-medium text-[var(--text-muted)]">
              {period === 'day' ? t.statsFocusDays : t.statsFocusWeeks}
            </div>
            <div
              data-testid="period-focus-total"
              className="text-3xl font-bold text-[var(--text)] tracking-tight leading-none"
            >
              {formatFocus(totalPeriodSeconds)}
            </div>
            <div className="text-[11px] text-[var(--text-faint)]">
              {locale.startsWith('ru')
                ? (period === 'day' ? 'Суммарно за 14 дн.' : 'Суммарно за 12 нед.')
                : (period === 'day' ? '14-day total' : '12-week total')}
            </div>
          </Card>

          <Card variant="surface" padding="md" className="space-y-1">
            <div className="text-xs font-medium text-[var(--text-muted)]">{t.statsPomodoros || 'Pomodoro'}</div>
            <div
              data-testid="pomodoro-count"
              className="text-3xl font-bold text-[var(--text)] tracking-tight leading-none"
            >
              {pomodoros}
            </div>
            <div className="text-[11px] text-[var(--text-faint)]">
              {locale.startsWith('ru') ? 'Завершённые циклы' : 'Completed sessions'}
            </div>
          </Card>

          <Card variant="surface" padding="md" className="space-y-1">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              {locale.startsWith('ru') ? 'Выполнение задач' : 'Task completion'}
            </div>
            <div
              data-testid="task-completion-rate"
              className="text-3xl font-bold text-[var(--accent)] tracking-tight leading-none"
            >
              {Math.round(rate * 100)}%
            </div>
            <div className="text-[11px] text-[var(--text-faint)]">
              {completedCount} / {totalCount}
            </div>
          </Card>
        </div>

        {/* Full-Width Activity Row: Heatmap + Focus Bar Chart */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Card 1: Focus Activity Heatmap */}
          <Card variant="surface" padding="md" className="xl:col-span-5 flex flex-col justify-between space-y-4">
            <div className="flex items-center justify-between text-xs font-semibold text-[var(--text)]">
              <span>{t.statsFocusActivity}</span>
              <div className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-[2px] bg-[var(--text)] opacity-15" />
                <span className="w-2 h-2 rounded-[2px] bg-[var(--text)] opacity-35" />
                <span className="w-2 h-2 rounded-[2px] bg-[var(--text)] opacity-60" />
                <span className="w-2 h-2 rounded-[2px] bg-[var(--text)] opacity-80" />
                <span className="w-2 h-2 rounded-[2px] bg-[var(--text)]" />
              </div>
            </div>

            <div
              data-testid="heatmap-grid"
              role="img"
              aria-label={t.statsFocusActivity}
              className="grid grid-rows-7 grid-flow-col gap-2 w-full py-2"
            >
              {heatmapBuckets.map((b) => (
                <div
                  key={b.date}
                  data-testid="heatmap-cell"
                  data-active={b.seconds > 0 ? 'true' : 'false'}
                  data-seconds={String(b.seconds)}
                  role="img"
                  aria-label={`${b.date}: ${formatFocus(b.seconds)}`}
                  title={`${b.date}: ${formatFocus(b.seconds)}`}
                  className="w-full aspect-square max-h-6 rounded-[3px] transition-transform hover:scale-110"
                  style={{
                    backgroundColor: b.seconds > 0 ? 'var(--accent)' : 'var(--elevated)',
                    opacity: b.seconds === 0 ? 0.35 : Math.max(0.4, Math.min(1.0, b.seconds / 7200)),
                  }}
                />
              ))}
            </div>
          </Card>

          {/* Card 3: Focused Time Bar Chart */}
          <Card variant="surface" padding="md" className="xl:col-span-7 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between text-xs font-semibold text-[var(--text)]">
              <span>{t.statsFocusedTime}</span>
              <span className="text-[10px] font-mono tracking-widest text-[var(--text-faint)] uppercase" data-testid="chart-period-subtitle">
                {period === 'day' ? t.statsLast14Days : t.statsLast12Weeks}
              </span>
            </div>

            <div
              role="group"
              aria-label={t.statsFocusedTime}
              className="h-44 flex items-end justify-between gap-2 px-1 pt-2"
              data-testid="chart-bars"
            >
              {chartItems.map((d) => {
                const heightPct = d.seconds > 0 ? Math.max(8, (d.seconds / maxBucketSec) * 100) : 4;
                return (
                  <div key={d.key} className="flex-1 flex flex-col items-center h-full justify-end group">
                    <div
                      role="img"
                      aria-label={`${d.key}: ${formatFocus(d.seconds)}`}
                      className={`w-full max-w-[36px] rounded-t-md transition-all duration-300 ${
                        d.isCurrent
                          ? 'bg-[var(--accent)]'
                          : d.seconds > 0
                          ? 'bg-[var(--accent)] opacity-65 hover:opacity-95'
                          : 'bg-[var(--elevated)]'
                      }`}
                      style={{ height: `${heightPct}%` }}
                      title={`${d.key}: ${formatFocus(d.seconds)}`}
                    />
                  </div>
                );
              })}
            </div>

            <div
              className="grid gap-1 pt-2 border-t border-[var(--border)] text-center"
              style={{
                gridTemplateColumns: `repeat(${chartItems.length}, minmax(0, 1fr))`,
              }}
            >
              {chartItems.map((d) => (
                <div key={d.key} className="flex flex-col items-center py-1">
                  <span className="text-[10px] text-[var(--text-faint)] font-medium truncate">{d.label}</span>
                  {d.subLabel ? (
                    <span className={`text-[10px] font-bold mt-0.5 ${d.isCurrent ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}`}>
                      {d.subLabel}
                    </span>
                  ) : null}
                  {d.isCurrent ? (
                    <div className="w-3 h-[2px] bg-[var(--accent)] rounded-full mt-1" />
                  ) : (
                    <div className="w-3 h-[2px] mt-1" />
                  )}
                </div>
              ))}
            </div>
          </Card>
        </div>

        {/* Full-Width Bottom Row: Billing & Timesheet (wide) + Alarms & Habits */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <div data-testid="stats-billing-section" className="xl:col-span-8">
            <BillingSection />
          </div>

        <div
          data-testid="alarms-stats-card"
          className="xl:col-span-4"
        >
          <Card variant="surface" padding="md" className="space-y-3 h-full">
              <div className="flex items-center justify-between text-xs font-semibold text-[var(--text)]">
                <div className="flex items-center gap-1.5">
                  <Bell size={13} style={{ color: 'var(--accent)' }} />
                  <span>{locale.startsWith('ru') ? 'Будильники и привычки' : 'Alarms & Habits'}</span>
                </div>
                {!alarmSummary.isEmpty && (
                  <span
                    data-testid="alarm-stat-completion"
                    className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-[6px] bg-[var(--accent-soft)] text-[var(--text)]"
                  >
                    {alarmSummary.completionPercentage}%
                  </span>
                )}
              </div>

              {alarmSummary.isEmpty ? (
                <div data-testid="alarms-empty-state" className="py-5 text-center space-y-1">
                  <p className="text-xs text-[var(--text-muted)]">
                    {locale.startsWith('ru') ? 'Будильники пока не звонили' : 'No alarms fired yet'}
                  </p>
                  <p className="text-[10px] text-[var(--text-faint)]">
                    {locale.startsWith('ru')
                      ? 'Здесь появятся статистика выполнения, серия дней и частые сигналы'
                      : 'Completion rate, streak, and top alarms will appear here'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                    <div className="p-2.5 rounded-[8px] bg-[var(--elevated)] border border-[var(--border)]">
                      <span className="text-[10px] text-[var(--text-faint)] block">
                        {locale.startsWith('ru') ? 'Сработало' : 'Fired'}
                      </span>
                      <span data-testid="alarm-stat-fired" className="text-base font-bold font-mono text-[var(--text)]">
                        {alarmSummary.fired}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-[8px] bg-[var(--elevated)] border border-[var(--border)]">
                      <span className="text-[10px] text-[var(--text-faint)] block">
                        {locale.startsWith('ru') ? 'Сделано' : 'Done'}
                      </span>
                      <span data-testid="alarm-stat-done" className="text-base font-bold font-mono text-[var(--accent)]">
                        {alarmSummary.done}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-[8px] bg-[var(--elevated)] border border-[var(--border)]">
                      <span className="text-[10px] text-[var(--text-faint)] block">
                        {locale.startsWith('ru') ? 'Пропущено' : 'Missed'}
                      </span>
                      <span data-testid="alarm-stat-missed" className="text-base font-bold font-mono text-[var(--text-muted)]">
                        {alarmSummary.missed}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between px-3 py-2 rounded-[8px] bg-[var(--elevated)] border border-[var(--border)]">
                    <div className="flex items-center gap-1.5">
                      <Flame size={13} style={{ color: 'var(--accent)' }} />
                      <span className="text-xs text-[var(--text-muted)]">
                        {locale.startsWith('ru') ? 'Серия дней' : 'Day streak'}
                      </span>
                    </div>
                    <span data-testid="alarm-stat-streak" className="text-xs font-mono font-bold text-[var(--text)]">
                      {alarmSummary.streakDays} {locale.startsWith('ru') ? 'дн.' : 'd'}
                    </span>
                  </div>

                  {alarmSummary.topAlarms.length > 0 && (
                    <div className="space-y-1.5 pt-1" data-testid="top-alarms-list">
                      <span className="text-[10px] font-mono tracking-wider uppercase text-[var(--text-faint)]">
                        {locale.startsWith('ru') ? 'Частые будильники' : 'Top Alarms'}
                      </span>
                      <div className="space-y-1">
                        {alarmSummary.topAlarms.map((item) => (
                          <div
                            key={item.alarmId}
                            data-testid="top-alarm-item"
                            className="flex items-center justify-between text-xs min-h-8 py-1 px-2 rounded-[6px] hover:bg-[var(--surface-hover)] transition-colors"
                          >
                            <span className="truncate max-w-[200px] text-[var(--text)] font-medium">
                              {item.label}
                            </span>
                            <span className="text-[10px] font-mono text-[var(--text-muted)] shrink-0">
                              {item.done} / {item.fired}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>

      <WinterBottomPlayer />
    </div>
  );
};
