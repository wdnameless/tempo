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
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
