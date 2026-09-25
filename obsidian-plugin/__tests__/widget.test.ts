import { describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian';
import { PomodoroClock } from '../src/pomodoro';
import { TempoWidget, type WidgetTrainingInfo } from '../src/widget';
import { StatsView } from '../src/statsView';
import { EMPTY_STATS, type StatsData } from '../src/stats';
import { t } from '../src/i18n';

describe('TempoWidget training line', () => {
  function createWidget(callbacks = { onToggleAlarms: vi.fn(), onOpenStats: vi.fn() }) {
    const app = new App();
    const clock = new PomodoroClock({
      focusMin: 25,
      shortRestMin: 5,
      longRestMin: 15,
      longBreakEvery: 4,
      autoStart: false,
    });
    const widget = new TempoWidget(app, clock, callbacks);
    return { widget, clock, callbacks };
  }

  it('renders nothing extra when setTrainingInfo was never called', () => {
    const { widget } = createWidget();
    const container = widget.getContainerEl();
    const trainingEl = container.querySelector('.tempo-widget-training');
    expect(trainingEl).not.toBeNull();
    expect((trainingEl as HTMLElement).style.display).toBe('none');
    expect(trainingEl?.textContent?.trim()).toBe('');
  });

  it('renders the training line for given info', () => {
    const { widget } = createWidget();
    const info: WidgetTrainingInfo = {
      next: { time: '14:30', label: 'Сеты на стуле' },
      done: 2,
      total: 5,
    };
    widget.setTrainingInfo(info);

    const container = widget.getContainerEl();
    const trainingEl = container.querySelector('.tempo-widget-training');
    expect(trainingEl).not.toBeNull();
    expect((trainingEl as HTMLElement).style.display).not.toBe('none');

    const timeEl = trainingEl?.querySelector('.tempo-widget-training-time');
    expect(timeEl?.getText()).toBe('14:30');

    const labelEl = trainingEl?.querySelector('.tempo-widget-training-label');
    expect(labelEl?.getText()).toContain('Сеты на стуле');

    const progressEl = trainingEl?.querySelector('.tempo-widget-training-progress');
    expect(progressEl?.getText()).toContain('2');
    expect(progressEl?.getText()).toContain('5');
  });

  it('renders the all-done state when next is null', () => {
    const { widget } = createWidget();
    const info: WidgetTrainingInfo = {
      next: null,
      done: 6,
      total: 6,
    };
    widget.setTrainingInfo(info);

    const container = widget.getContainerEl();
    const trainingEl = container.querySelector('.tempo-widget-training');
    expect(trainingEl).not.toBeNull();
    expect((trainingEl as HTMLElement).style.display).not.toBe('none');

    const emptyEl = trainingEl?.querySelector('.tempo-widget-training-empty');
    expect(emptyEl).not.toBeNull();
    expect(emptyEl?.getText()).toBe(t().widgetAllDoneToday);
  });
});

describe('StatsView 7-day per-alarm breakdown', () => {
  it('renders empty state when nothing was marked in the 7 days', () => {
    const app = new App();
    const view = new StatsView(app, {
      stats: EMPTY_STATS,
      locale: 'ru',
    });

    view.onOpen();

    const section = view.contentEl.querySelector('.tempo-stats-byalarm-section');
    expect(section).not.toBeNull();

    const title = section?.querySelector('.tempo-stats-byalarm-title');
    expect(title?.getText()).toBe(t().statsByAlarmTitle);

    const empty = section?.querySelector('.tempo-stats-byalarm-empty');
    expect(empty).not.toBeNull();
    expect(empty?.getText()).toBe(t().statsByAlarmEmpty);

    const rows = section?.querySelectorAll('.tempo-stats-byalarm-row');
    expect(rows?.length || 0).toBe(0);
  });

  it('lists each marked alarm with count and 7 day dots', () => {
    const app = new App();
    const today = new Date();
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const d = String(today.getDate()).padStart(2, '0');
    const todayIso = `${y}-${m}-${d}T10:00:00`;

    // 2 days ago
    const twoDaysAgo = new Date(today);
    twoDaysAgo.setDate(today.getDate() - 2);
    const y2 = twoDaysAgo.getFullYear();
    const m2 = String(twoDaysAgo.getMonth() + 1).padStart(2, '0');
    const d2 = String(twoDaysAgo.getDate()).padStart(2, '0');
    const twoDaysAgoIso = `${y2}-${m2}-${d2}T12:00:00`;

    const stats: StatsData = {
      ...EMPTY_STATS,
      done: [
        { id: 'alarm-1', label: 'Сеты на стуле', at: todayIso },
        { id: 'alarm-1', label: 'Сеты на стуле', at: twoDaysAgoIso },
        { id: 'alarm-2', label: 'Прогулка', at: todayIso },
      ],
    };

    const view = new StatsView(app, {
      stats,
      locale: 'ru',
    });

    view.onOpen();

    const section = view.contentEl.querySelector('.tempo-stats-byalarm-section');
    expect(section).not.toBeNull();

    const empty = section?.querySelector('.tempo-stats-byalarm-empty');
    expect(empty).toBeNull();

    const rows = section?.querySelectorAll('.tempo-stats-byalarm-row') || [];
    expect(rows.length).toBe(2);

    // alarm-1 has count 2
    const firstRow = rows[0];
    const label1 = firstRow.querySelector('.tempo-stats-byalarm-label');
    expect(label1?.getText()).toBe('Сеты на стуле');
    const count1 = firstRow.querySelector('.tempo-stats-byalarm-count');
    expect(count1?.getText()).toBe('2');

    // 7 dots per row
    const dots1 = firstRow.querySelectorAll('.tempo-stats-byalarm-dot');
    expect(dots1.length).toBe(7);
    const activeDots1 = firstRow.querySelectorAll('.is-done');
    expect(activeDots1.length).toBe(2);

    // alarm-2 has count 1
    const secondRow = rows[1];
    const label2 = secondRow.querySelector('.tempo-stats-byalarm-label');
    expect(label2?.getText()).toBe('Прогулка');
    const count2 = secondRow.querySelector('.tempo-stats-byalarm-count');
    expect(count2?.getText()).toBe('1');
    const activeDots2 = secondRow.querySelectorAll('.is-done');
    expect(activeDots2.length).toBe(1);
  });
});
