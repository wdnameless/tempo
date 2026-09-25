import { App, Modal } from 'obsidian';
import type { StatsData } from './stats';
import { summarise, formatMinutes, pluralSessions, normalizeStats } from './stats';
import { t, resolveLanguage } from './i18n';

export interface StatsViewOptions {
  stats: StatsData;
  locale?: 'ru' | 'en';
}

export class StatsView extends Modal {
  constructor(
    app: App,
    private options: StatsViewOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass('tempo-stats-modal');
    contentEl.empty();
    contentEl.addClass('tempo-stats-content');

    const strings = t();
    const locale = this.options.locale || resolveLanguage();
    const stats = normalizeStats(this.options.stats);
    const now = new Date();

    const today = summarise(stats, now, 1);
    const week = summarise(stats, now, 7);
    const month = summarise(stats, now, 30);

    // Header
    const headerEl = contentEl.createDiv({ cls: 'tempo-stats-header' });
    headerEl.createEl('h2', { text: strings.statsTitle });

    // Streak card
    const streakCard = contentEl.createDiv({ cls: 'tempo-stats-streak-card' });
    streakCard.createDiv({
      cls: 'tempo-stats-streak-val',
      text: String(today.streak),
    });
    const streakInfo = streakCard.createDiv({ cls: 'tempo-stats-streak-info' });
    streakInfo.createDiv({
      cls: 'tempo-stats-streak-label',
      text: strings.statsStreak,
    });
    streakInfo.createEl('small', {
      cls: 'tempo-stats-streak-sub',
      text: strings.statsDaysUnit(today.streak),
    });

    // 3 Cards Grid: Today, 7 days, 30 days
    const gridEl = contentEl.createDiv({ cls: 'tempo-stats-grid' });

    const periods = [
      { title: strings.statsToday, summary: today },
      { title: strings.stats7, summary: week },
      { title: strings.stats30, summary: month },
    ];

    for (const p of periods) {
      const card = gridEl.createDiv({ cls: 'tempo-stats-card' });
      card.createDiv({ cls: 'tempo-stats-card-title', text: p.title });

      // Sessions metric
      const sMetric = card.createDiv({ cls: 'tempo-stats-metric' });
      sMetric.createDiv({
        cls: 'tempo-stats-metric-val',
        text: pluralSessions(p.summary.sessions, locale),
      });
      sMetric.createDiv({ cls: 'tempo-stats-metric-label', text: strings.statsSessions });

      // Minutes metric
      const mMetric = card.createDiv({ cls: 'tempo-stats-metric' });
      mMetric.createDiv({
        cls: 'tempo-stats-metric-val',
        text: formatMinutes(p.summary.minutes, locale),
      });
      mMetric.createDiv({ cls: 'tempo-stats-metric-label', text: strings.statsMinutes });

      // Done metric
      const dMetric = card.createDiv({ cls: 'tempo-stats-metric' });
      dMetric.createDiv({
        cls: 'tempo-stats-metric-val',
        text: String(p.summary.done),
      });
      dMetric.createDiv({ cls: 'tempo-stats-metric-label', text: strings.statsDone });
    }

    // Per-day strip (last 7 days)
    const stripContainer = contentEl.createDiv({ cls: 'tempo-stats-strip-container' });
    stripContainer.createDiv({
      cls: 'tempo-stats-strip-title',
      text: `${strings.stats7} (${strings.statsMinutes})`,
    });

    const stripEl = stripContainer.createDiv({ cls: 'tempo-stats-strip' });
    const maxMinutes = Math.max(1, ...week.perDay.map((d) => d.minutes));

    for (const day of week.perDay) {
      const dayCol = stripEl.createDiv({ cls: 'tempo-stats-day' });
      dayCol.title = `${day.date}: ${formatMinutes(day.minutes, locale)}, ${day.done} ${strings.statsDone}`;

      const barHeightPct = Math.round((day.minutes / maxMinutes) * 100);
      const bar = dayCol.createDiv({
        cls: `tempo-stats-day-bar${day.minutes === 0 ? ' is-empty' : ''}`,
      });
      bar.style.height = `${Math.max(6, barHeightPct)}%`;

      const shortDate = day.date.slice(5);
      dayCol.createDiv({ cls: 'tempo-stats-day-label', text: shortDate });
    }

    // Per-alarm breakdown (last 7 days)
    const sevenDayKeys = week.perDay.map((d) => d.date);
    const daySet = new Set(sevenDayKeys);

    interface Alarm7DayStat {
      id: string;
      label: string;
      count: number;
      activeDays: Set<string>;
    }

    const alarmStatsMap = new Map<string, Alarm7DayStat>();
    for (const record of stats.done) {
      const dayKey = record.at.slice(0, 10);
      if (!daySet.has(dayKey)) continue;

      const key = record.id || record.label;
      const existing = alarmStatsMap.get(key);
      if (existing) {
        existing.count += 1;
        existing.activeDays.add(dayKey);
        if (record.label) existing.label = record.label;
      } else {
        alarmStatsMap.set(key, {
          id: record.id,
          label: record.label || record.id,
          count: 1,
          activeDays: new Set([dayKey]),
        });
      }
    }

    const alarmStats = Array.from(alarmStatsMap.values()).sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label),
    );

    const byAlarmContainer = contentEl.createDiv({ cls: 'tempo-stats-byalarm-section' });
    byAlarmContainer.createDiv({
      cls: 'tempo-stats-byalarm-title',
      text: strings.statsByAlarmTitle,
    });

    if (alarmStats.length === 0) {
      byAlarmContainer.createDiv({
        cls: 'tempo-stats-byalarm-empty',
        text: strings.statsByAlarmEmpty,
      });
    } else {
      const listEl = byAlarmContainer.createDiv({ cls: 'tempo-stats-byalarm-list' });
      for (const item of alarmStats) {
        const row = listEl.createDiv({ cls: 'tempo-stats-byalarm-row' });
        const info = row.createDiv({ cls: 'tempo-stats-byalarm-info' });
        info.createDiv({ cls: 'tempo-stats-byalarm-label', text: item.label });
        info.createDiv({ cls: 'tempo-stats-byalarm-count', text: String(item.count) });

        const dotsContainer = row.createDiv({ cls: 'tempo-stats-byalarm-dots' });
        for (const dayKey of sevenDayKeys) {
          const isDone = item.activeDays.has(dayKey);
          const dot = dotsContainer.createDiv({
            cls: `tempo-stats-byalarm-dot${isDone ? ' is-done' : ''}`,
          });
          dot.title = `${dayKey}: ${isDone ? strings.statsDone : '—'}`;
        }
      }
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
