import { describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian';
import { PomodoroClock } from '../src/pomodoro';
import {
  TempoWidget,
  clampWidgetSize,
  WIDGET_MIN_SIZE,
  WIDGET_MAX_SIZE,
  WIDGET_DEFAULT_SIZE,
  type WidgetTrainingInfo,
} from '../src/widget';
import type { PomodoroPreset } from '../src/settings';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MockHTMLElement } from './obsidianMock';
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

describe('clampWidgetSize and sizing logic', () => {
  it('clamps below minimum width and height', () => {
    const size = clampWidgetSize({ width: 50, height: 50 });
    expect(size).toEqual(WIDGET_MIN_SIZE);
    expect(size.width).toBe(180);
    expect(size.height).toBe(260);
  });

  it('clamps above maximum width and height', () => {
    const size = clampWidgetSize({ width: 1000, height: 900 });
    expect(size).toEqual(WIDGET_MAX_SIZE);
    expect(size.width).toBe(640);
    expect(size.height).toBe(480);
  });

  it('passes a valid size through untouched', () => {
    const size = clampWidgetSize({ width: 300, height: 270 });
    expect(size).toEqual({ width: 300, height: 270 });
  });

  it('handles empty or missing size using default values', () => {
    expect(clampWidgetSize(null)).toEqual(WIDGET_DEFAULT_SIZE);
    expect(clampWidgetSize(undefined)).toEqual(WIDGET_DEFAULT_SIZE);
    expect(clampWidgetSize({})).toEqual(WIDGET_DEFAULT_SIZE);
  });

  it('clamps 0 or negative numbers without producing a broken widget', () => {
    const size = clampWidgetSize({ width: 0, height: -100 });
    expect(size.width).toBe(WIDGET_MIN_SIZE.width);
    expect(size.height).toBe(WIDGET_MIN_SIZE.height);
  });

  it('applySize writes the clamped size onto the container styles', () => {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const widget = new TempoWidget(app, clock, { onToggleAlarms: vi.fn() });

    widget.applySize({ width: 350, height: 270 });
    const container = widget.getContainerEl();
    expect(container.style.width).toBe('350px');
    expect(container.style.height).toBe('270px');
    expect(widget.getSize()).toEqual({ width: 350, height: 270 });

    widget.applySize({ width: -50, height: 0 });
    expect(container.style.width).toBe('180px');
    expect(container.style.height).toBe('260px');
    expect(widget.getSize()).toEqual(WIDGET_MIN_SIZE);
  });
});

describe('TempoWidget resizing handles and onResizeEnd', () => {
  function makeMouseEvent(type: string, opts: { button?: number; clientX?: number; clientY?: number } = {}): Event {
    // SAFETY: Node vitest mock environment simulates mouse events without jsdom/browser constructors
    return {
      type,
      button: opts.button ?? 0,
      clientX: opts.clientX ?? 0,
      clientY: opts.clientY ?? 0,
      preventDefault: () => {},
      stopPropagation: () => {},
    } as unknown as Event;
  }

  function createWidgetWithCallbacks() {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const onResizeEnd = vi.fn();
    const widget = new TempoWidget(app, clock, { onToggleAlarms: vi.fn() });
    widget.onResizeEnd = onResizeEnd;
    return { widget, onResizeEnd };
  }

  it('renders all eight resize handles with accessible labels', () => {
    const { widget } = createWidgetWithCallbacks();
    const container = widget.getContainerEl();
    const expectedHandles = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

    for (const h of expectedHandles) {
      const handleEl = container.querySelector(`.tempo-widget-resize-${h}`);
      expect(handleEl).not.toBeNull();
      expect(handleEl?.getAttribute('aria-label')).toBeTruthy();
      expect(handleEl?.getAttribute('title')).toBeTruthy();
    }
  });

  it('fires onResizeEnd on mouseup only, never on mousemove', () => {
    const { widget, onResizeEnd } = createWidgetWithCallbacks();
    widget.applySize({ width: 240, height: 260 });
    const container = widget.getContainerEl();
    const seHandle = container.querySelector('.tempo-widget-resize-se');
    expect(seHandle).not.toBeNull();

    // 1. Mousedown on SE handle
    seHandle?.dispatchEvent(makeMouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100 }));
    expect(onResizeEnd).not.toHaveBeenCalled();

    // 2. Mousemove adjusts size without calling onResizeEnd
    window.dispatchEvent(makeMouseEvent('mousemove', { clientX: 150, clientY: 120 }));
    expect(onResizeEnd).not.toHaveBeenCalled();
    expect(widget.getSize()).toEqual({ width: 290, height: 280 });

    // 3. Mouseup completes drag and fires onResizeEnd once with final size
    window.dispatchEvent(makeMouseEvent('mouseup'));
    expect(onResizeEnd).toHaveBeenCalledTimes(1);
    expect(onResizeEnd).toHaveBeenCalledWith({ width: 290, height: 280 });
  });

  it('stops at bounds when dragging beyond minimum or maximum', () => {
    const { widget, onResizeEnd } = createWidgetWithCallbacks();
    widget.applySize({ width: 200, height: 260 });
    const container = widget.getContainerEl();
    const nwHandle = container.querySelector('.tempo-widget-resize-nw');

    // Dragging NW handle far to the right and down shrinks widget beyond minimum
    nwHandle?.dispatchEvent(makeMouseEvent('mousedown', { button: 0, clientX: 100, clientY: 100 }));
    window.dispatchEvent(makeMouseEvent('mousemove', { clientX: 500, clientY: 500 }));
    window.dispatchEvent(makeMouseEvent('mouseup'));

    expect(onResizeEnd).toHaveBeenCalledWith(WIDGET_MIN_SIZE);
    expect(widget.getSize()).toEqual(WIDGET_MIN_SIZE);
  });
});

describe('TempoWidget controls icon buttons, settings, and schedule toggle', () => {
  it('every icon button has a non-empty aria-label and title', () => {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const widget = new TempoWidget(app, clock, {
      onToggleAlarms: vi.fn(),
      onOpenStats: vi.fn(),
      onOpenSettings: vi.fn(),
      onToggleSchedule: vi.fn(),
    });

    const container = widget.getContainerEl();
    const buttons = container.querySelectorAll('.tempo-widget-icon-btn');
    // start/pause, skip, reset, alarms, stats, settings, schedule = 7 buttons
    expect(buttons.length).toBe(7);

    for (let i = 0; i < buttons.length; i++) {
      const btn = buttons[i];
      const ariaLabel = btn.getAttribute('aria-label');
      const title = btn.getAttribute('title');
      expect(ariaLabel).toBeTruthy();
      expect(title).toBeTruthy();
      expect(ariaLabel?.trim().length).toBeGreaterThan(0);
      expect(title?.trim().length).toBeGreaterThan(0);
    }
  });

  it('opens plugin settings when settings button is pressed', () => {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const onOpenSettings = vi.fn();
    const widget = new TempoWidget(app, clock, {
      onToggleAlarms: vi.fn(),
      onOpenSettings,
    });

    const container = widget.getContainerEl();
    const settingsBtn = container.querySelector('.tempo-widget-settings-btn') as MockHTMLElement | null;
    expect(settingsBtn).not.toBeNull();
    settingsBtn?.onclick?.();
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('toggles schedule when schedule button is pressed', async () => {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const onToggleSchedule = vi.fn();
    const widget = new TempoWidget(app, clock, {
      onToggleAlarms: vi.fn(),
      onToggleSchedule,
    });

    const container = widget.getContainerEl();
    const scheduleBtn = container.querySelector('.tempo-widget-schedule-btn') as MockHTMLElement | null;
    expect(scheduleBtn).not.toBeNull();
    await scheduleBtn?.onclick?.();
    expect(onToggleSchedule).toHaveBeenCalledTimes(1);
  });

  it('with schedule off the training line reads schedule off and with it on returns to training text', () => {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const widget = new TempoWidget(app, clock, { onToggleAlarms: vi.fn() });
    const strings = t();

    // Set training info initially
    widget.setTrainingInfo({
      next: { time: '16:00', label: 'Растяжка' },
      done: 3,
      total: 6,
    });

    const container = widget.getContainerEl();
    const trainingEl = container.querySelector('.tempo-widget-training');
    expect(trainingEl?.getText()).toContain('16:00');
    expect(trainingEl?.getText()).toContain('Растяжка');

    // Turn schedule OFF
    widget.setScheduleEnabled(false);
    expect(trainingEl?.getText()).toContain(strings.scheduleOff);

    // Schedule button tooltip indicates turning schedule back ON
    const scheduleBtn = container.querySelector('.tempo-widget-schedule-btn');
    expect(scheduleBtn?.getAttribute('aria-label')).toBe(strings.widgetBtnScheduleOn);

    // Turn schedule back ON
    widget.setScheduleEnabled(true);
    expect(trainingEl?.getText()).toContain('16:00');
    expect(trainingEl?.getText()).toContain('Растяжка');
    expect(scheduleBtn?.getAttribute('aria-label')).toBe(strings.widgetBtnScheduleOff);
  });
});

describe('TempoWidget controls reflow fix (R01, R06)', () => {
  it('asserts the controls row has flex-wrap: wrap and buttons have min-width: 0', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf-8');

    // Controls row MUST wrap
    const controlsMatch = css.match(/\.tempo-widget-controls\s*\{([^}]+)\}/);
    expect(controlsMatch).not.toBeNull();
    expect(controlsMatch![1]).toMatch(/flex-wrap:\s*wrap/);

    // Buttons inside controls MUST allow shrinking (min-width: 0)
    const btnMatch = css.match(/\.tempo-widget-controls\s+\.tempo-btn\s*\{([^}]+)\}/);
    expect(btnMatch).not.toBeNull();
    expect(btnMatch![1]).toMatch(/min-width:\s*0/);

    // Hard max-width: 240px ceiling MUST be removed from .tempo-widget so resizing works
    const widgetMatch = css.match(/\.tempo-widget\s*\{([^}]+)\}/);
    expect(widgetMatch).not.toBeNull();
    expect(widgetMatch![1]).not.toMatch(/max-width:\s*240px/);
  });

  it('at WIDGET_DEFAULT_SIZE the body does not scroll (scrollHeight <= clientHeight) and every button is within frame', () => {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const widget = new TempoWidget(app, clock, { onToggleAlarms: vi.fn(), onOpenStats: vi.fn(), onOpenSettings: vi.fn(), onToggleSchedule: vi.fn() });
    widget.applySize(WIDGET_DEFAULT_SIZE);

    const container = widget.getContainerEl();
    const body = container.querySelector('.tempo-widget-body') as HTMLElement | null;
    expect(body).not.toBeNull();
    expect(body?.scrollHeight).toBeLessThanOrEqual(body?.clientHeight ?? 0);

    const frameRect = container.getBoundingClientRect();
    const buttons = container.querySelectorAll('.tempo-widget-icon-btn');
    for (let i = 0; i < buttons.length; i++) {
      const btnRect = (buttons[i] as HTMLElement).getBoundingClientRect();
      expect(btnRect.bottom).toBeLessThanOrEqual(frameRect.bottom);
    }
  });

  it('at WIDGET_MIN_SIZE every button is within frame without scrolling the body (body.scrollTop === 0)', () => {
    const app = new App();
    const clock = new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });
    const presets: PomodoroPreset[] = [
      { id: 'classic25', focus: 25, short: 5, long: 15, every: 4 },
      { id: 'deep50', focus: 50, short: 10, long: 20, every: 4 },
      { id: 'short15', focus: 15, short: 3, long: 10, every: 4 },
      { id: 'sprint45', focus: 45, short: 15, long: 30, every: 3 },
    ];
    const widget = new TempoWidget(app, clock, {
      onToggleAlarms: vi.fn(),
      onOpenStats: vi.fn(),
      onOpenSettings: vi.fn(),
      onToggleSchedule: vi.fn(),
      getPresets: () => presets,
    });
    widget.applySize(WIDGET_MIN_SIZE);

    const container = widget.getContainerEl();
    const body = container.querySelector('.tempo-widget-body') as HTMLElement | null;
    expect(body).not.toBeNull();
    expect(body?.scrollTop).toBe(0);
    expect(body?.scrollHeight).toBeLessThanOrEqual(body?.clientHeight ?? 0);

    const frameRect = container.getBoundingClientRect();
    const iconButtons = Array.from(container.querySelectorAll('.tempo-widget-icon-btn'));
    const presetButtons = Array.from(container.querySelectorAll('.tempo-widget-preset-btn'));
    const allButtons = [...iconButtons, ...presetButtons];
    expect(allButtons.length).toBe(11);
    for (let i = 0; i < allButtons.length; i++) {
      const btnRect = (allButtons[i] as HTMLElement).getBoundingClientRect();
      expect(btnRect.bottom).toBeLessThanOrEqual(frameRect.bottom);
    }
  });
});

describe('TempoWidget progress ring and hourglass (R08–R13)', () => {

  function createWidget() {
    const app = new App();
    const clock = new PomodoroClock({
      focusMin: 25,
      shortRestMin: 5,
      longRestMin: 15,
      longBreakEvery: 4,
      autoStart: false,
    });
    const widget = new TempoWidget(app, clock, {
      onToggleAlarms: vi.fn(),
      onOpenStats: vi.fn(),
      onOpenSettings: vi.fn(),
      onToggleSchedule: vi.fn(),
    });
    return { widget, clock };
  }

  it('creates SVG elements with split classes, never one spaced token', () => {
    // Obsidian's `createSvg` feeds `cls` to classList.add, which throws on any token with a
    // space. Passing 'a b' crashed the widget's constructor and took the whole plugin with it,
    // while every test stayed green because the mock accepted the spaced string. The mock now
    // throws too, so this fails the moment a call site passes more than one class again.
    const { widget } = createWidget();
    expect(() => widget.applySize({ width: 280, height: 240 })).not.toThrow();

    const ring = widget.getRingEl().querySelector('svg');
    expect(ring).not.toBeNull();
    expect(ring!.className).toContain('tempo-widget-ring');
    expect(ring!.className).toContain('tempo-widget-ring-focus');
    expect(widget.getHourglassEl().querySelector('svg')).not.toBeNull();
  });


  it('proves the ring and hourglass elements exist in the widget', () => {
    const { widget } = createWidget();
    const container = widget.getContainerEl();

    const ringWrap = container.querySelector('.tempo-widget-ring-wrap');
    expect(ringWrap).not.toBeNull();

    const ringSvg = container.querySelector('.tempo-widget-ring');
    expect(ringSvg).not.toBeNull();

    const hourglass = container.querySelector('.tempo-widget-hourglass');
    expect(hourglass).not.toBeNull();

    const hourglassSvg = container.querySelector('.tempo-widget-hourglass-svg');
    expect(hourglassSvg).not.toBeNull();
  });

  it('updates ring progress and hourglass sand level when snapshot changes', () => {
    const { widget } = createWidget();
    const container = widget.getContainerEl();
    const ringWrap = container.querySelector('.tempo-widget-ring-wrap');
    const hourglass = container.querySelector('.tempo-widget-hourglass');

    // 1. Initial snapshot: 25 min remaining of 25 min (focus, idle)
    widget.update({
      phase: 'focus',
      running: false,
      remainingSeconds: 1500,
      totalSeconds: 1500,
      cycleIndex: 1,
      completedToday: 0,
      phaseEndsAt: null,
    });
    expect(ringWrap?.getAttribute('data-progress')).toBe('0');
    expect(hourglass?.getAttribute('data-sand-level')).toBe('1');
    expect(hourglass?.getAttribute('data-idle')).toBe('true');

    // 2. 10 minutes remaining of 25 min (running focus phase) -> 60% progress, 40% sand
    widget.update({
      phase: 'focus',
      running: true,
      remainingSeconds: 600,
      totalSeconds: 1500,
      cycleIndex: 1,
      completedToday: 0,
      phaseEndsAt: Date.now() + 600000,
    });
    expect(ringWrap?.getAttribute('data-progress')).toBe('0.6');
    expect(hourglass?.getAttribute('data-sand-level')).toBe('0.4');
    expect(hourglass?.getAttribute('data-idle')).toBe('false');
    expect(hourglass?.getAttribute('data-flowing')).toBe('true');
  });

  it('does not change ring or hourglass when snapshot does not change (frozen on pause)', () => {
    const { widget } = createWidget();
    const container = widget.getContainerEl();
    const ringWrap = container.querySelector('.tempo-widget-ring-wrap');
    const hourglass = container.querySelector('.tempo-widget-hourglass');

    const pausedSnap = {
      phase: 'focus' as const,
      running: false,
      remainingSeconds: 600,
      totalSeconds: 1500,
      cycleIndex: 1,
      completedToday: 0,
      phaseEndsAt: null,
    };

    widget.update(pausedSnap);
    const progress1 = ringWrap?.getAttribute('data-progress');
    const sand1 = hourglass?.getAttribute('data-sand-level');
    const flowing1 = hourglass?.getAttribute('data-flowing');

    // Re-feeding identical snapshot must produce identical values without drift
    widget.update(pausedSnap);
    const progress2 = ringWrap?.getAttribute('data-progress');
    const sand2 = hourglass?.getAttribute('data-sand-level');
    const flowing2 = hourglass?.getAttribute('data-flowing');

    expect(progress1).toBe('0.6');
    expect(progress1).toBe(progress2);
    expect(sand1).toBe('0.4');
    expect(sand1).toBe(sand2);
    expect(flowing1).toBe('false');
    expect(flowing2).toBe('false');
  });

  it('distinguishes focus, shortRest, and longRest on the ring', () => {
    const { widget } = createWidget();
    const container = widget.getContainerEl();
    const ringSvg = container.querySelector('.tempo-widget-ring');

    widget.update({
      phase: 'focus',
      running: true,
      remainingSeconds: 600,
      totalSeconds: 1500,
      cycleIndex: 1,
      completedToday: 0,
      phaseEndsAt: null,
    });
    expect(ringSvg?.hasClass('tempo-widget-ring-focus')).toBe(true);
    expect(ringSvg?.hasClass('tempo-widget-ring-short-rest')).toBe(false);

    widget.update({
      phase: 'shortRest',
      running: true,
      remainingSeconds: 200,
      totalSeconds: 300,
      cycleIndex: 1,
      completedToday: 0,
      phaseEndsAt: null,
    });
    expect(ringSvg?.hasClass('tempo-widget-ring-short-rest')).toBe(true);
    expect(ringSvg?.hasClass('tempo-widget-ring-focus')).toBe(false);

    widget.update({
      phase: 'longRest',
      running: true,
      remainingSeconds: 600,
      totalSeconds: 900,
      cycleIndex: 4,
      completedToday: 4,
      phaseEndsAt: null,
    });
    expect(ringSvg?.hasClass('tempo-widget-ring-long-rest')).toBe(true);
    expect(ringSvg?.hasClass('tempo-widget-ring-short-rest')).toBe(false);
  });

  it('turns the hourglass over when phase changes from focus to rest', () => {
    const { widget } = createWidget();
    const container = widget.getContainerEl();
    const hourglass = container.querySelector('.tempo-widget-hourglass');

    // Focus phase: not flipped
    widget.update({
      phase: 'focus',
      running: true,
      remainingSeconds: 1000,
      totalSeconds: 1500,
      cycleIndex: 1,
      completedToday: 0,
      phaseEndsAt: null,
    });
    expect(hourglass?.hasClass('is-flipped')).toBe(false);
    expect(hourglass?.getAttribute('data-flipped')).toBe('false');

    // Short rest phase: flipped!
    widget.update({
      phase: 'shortRest',
      running: true,
      remainingSeconds: 300,
      totalSeconds: 300,
      cycleIndex: 1,
      completedToday: 0,
      phaseEndsAt: null,
    });
    expect(hourglass?.hasClass('is-flipped')).toBe(true);
    expect(hourglass?.getAttribute('data-flipped')).toBe('true');

    // Return to focus: right side up
    widget.update({
      phase: 'focus',
      running: true,
      remainingSeconds: 1500,
      totalSeconds: 1500,
      cycleIndex: 2,
      completedToday: 0,
      phaseEndsAt: null,
    });
    expect(hourglass?.hasClass('is-flipped')).toBe(false);
    expect(hourglass?.getAttribute('data-flipped')).toBe('false');
  });

  it('preserves geometry invariants with ring and hourglass at MIN and DEFAULT size', () => {
    const { widget } = createWidget();
    const container = widget.getContainerEl();
    const body = container.querySelector('.tempo-widget-body') as HTMLElement | null;

    // At WIDGET_DEFAULT_SIZE (280x240)
    widget.applySize(WIDGET_DEFAULT_SIZE);
    expect(body?.scrollHeight).toBeLessThanOrEqual(body?.clientHeight ?? 0);

    // At WIDGET_MIN_SIZE (180x235)
    widget.applySize(WIDGET_MIN_SIZE);
    expect(body?.scrollTop).toBe(0);
    expect(body?.scrollHeight).toBeLessThanOrEqual(body?.clientHeight ?? 0);
  });
});

describe('TempoWidget pomodoro presets row (R04–R07, R09)', () => {
  const dummyClock = () =>
    new PomodoroClock({ focusMin: 25, shortRestMin: 5, longRestMin: 15, longBreakEvery: 4, autoStart: false });

  it('renders no presets row when getPresets is not provided', () => {
    const app = new App();
    const widget = new TempoWidget(app, dummyClock(), { onToggleAlarms: vi.fn() });
    const presetsEl = widget.getContainerEl().querySelector('.tempo-widget-presets');
    expect(presetsEl).toBeNull();
  });

  it('renders no presets row when getPresets returns an empty array', () => {
    const app = new App();
    const widget = new TempoWidget(app, dummyClock(), {
      onToggleAlarms: vi.fn(),
      getPresets: () => [],
    });
    const presetsEl = widget.getContainerEl().querySelector('.tempo-widget-presets');
    expect(presetsEl).toBeNull();
  });

  it('renders buttons from given presets with numeric labels (e.g. 25/5)', () => {
    const app = new App();
    const presets: PomodoroPreset[] = [
      { id: 'classic25', focus: 25, short: 5, long: 15, every: 4 },
      { id: 'deep50', focus: 50, short: 10, long: 20, every: 4 },
      { id: 'short15', focus: 15, short: 3, long: 10, every: 4 },
    ];
    const widget = new TempoWidget(app, dummyClock(), {
      onToggleAlarms: vi.fn(),
      getPresets: () => presets,
    });

    const container = widget.getContainerEl();
    const presetsEl = container.querySelector('.tempo-widget-presets');
    expect(presetsEl).not.toBeNull();

    const buttons = container.querySelectorAll('.tempo-widget-preset-btn');
    expect(buttons.length).toBe(3);
    expect(buttons[0].textContent).toBe('25/5');
    expect(buttons[1].textContent).toBe('50/10');
    expect(buttons[2].textContent).toBe('15/3');
  });

  it('renders exactly custom presets passed, failing if list were hardcoded', () => {
    const app = new App();
    const customPresets: PomodoroPreset[] = [
      { id: 'custom-42-7', focus: 42, short: 7, long: 14, every: 3 },
      { id: 'custom-13-2', focus: 13, short: 2, long: 5, every: 2 },
    ];
    const widget = new TempoWidget(app, dummyClock(), {
      onToggleAlarms: vi.fn(),
      getPresets: () => customPresets,
    });

    const buttons = widget.getContainerEl().querySelectorAll('.tempo-widget-preset-btn');
    expect(buttons.length).toBe(2);
    expect(buttons[0].textContent).toBe('42/7');
    expect(buttons[1].textContent).toBe('13/2');
  });

  it('calls onApplyPreset with the exact preset object when a preset button is clicked', () => {
    const app = new App();
    const onApplyPreset = vi.fn();
    const preset1: PomodoroPreset = { id: 'p1', focus: 25, short: 5, long: 15, every: 4 };
    const preset2: PomodoroPreset = { id: 'p2', focus: 50, short: 10, long: 20, every: 4 };

    const widget = new TempoWidget(app, dummyClock(), {
      onToggleAlarms: vi.fn(),
      getPresets: () => [preset1, preset2],
      onApplyPreset,
    });

    const buttons = widget.getContainerEl().querySelectorAll('.tempo-widget-preset-btn');
    const btn0 = buttons[0] as unknown as MockHTMLElement;
    btn0.onclick?.();
    expect(onApplyPreset).toHaveBeenCalledTimes(1);
    expect(onApplyPreset).toHaveBeenCalledWith(preset1);

    const btn1 = buttons[1] as unknown as MockHTMLElement;
    btn1.onclick?.();
    expect(onApplyPreset).toHaveBeenCalledTimes(2);
    expect(onApplyPreset).toHaveBeenCalledWith(preset2);
  });

  it('preserves geometry invariants at MIN (180x260), DEFAULT (280x260), and 340x260 with presets row present', () => {
    const app = new App();
    const presets: PomodoroPreset[] = [
      { id: 'classic25', focus: 25, short: 5, long: 15, every: 4 },
      { id: 'deep50', focus: 50, short: 10, long: 20, every: 4 },
      { id: 'short15', focus: 15, short: 3, long: 10, every: 4 },
      { id: 'sprint45', focus: 45, short: 15, long: 30, every: 3 },
    ];
    const widget = new TempoWidget(app, dummyClock(), {
      onToggleAlarms: vi.fn(),
      onOpenStats: vi.fn(),
      onOpenSettings: vi.fn(),
      onToggleSchedule: vi.fn(),
      getPresets: () => presets,
      onApplyPreset: vi.fn(),
    });

    const container = widget.getContainerEl();
    const body = container.querySelector('.tempo-widget-body') as HTMLElement | null;
    expect(body).not.toBeNull();

    // Check all buttons (both icon buttons and preset buttons)
    const checkButtonsInsideFrame = () => {
      const frameRect = container.getBoundingClientRect();
      const iconButtons = Array.from(container.querySelectorAll('.tempo-widget-icon-btn'));
      const presetButtons = Array.from(container.querySelectorAll('.tempo-widget-preset-btn'));
      const allButtons = [...iconButtons, ...presetButtons];
      expect(allButtons.length).toBeGreaterThan(0);
      for (let i = 0; i < allButtons.length; i++) {
        const btnRect = (allButtons[i] as HTMLElement).getBoundingClientRect();
        expect(btnRect.bottom).toBeLessThanOrEqual(frameRect.bottom);
      }
    };

    // 1. At WIDGET_MIN_SIZE (180x235)
    widget.applySize(WIDGET_MIN_SIZE);
    expect(body?.scrollTop).toBe(0);
    expect(body?.scrollHeight).toBeLessThanOrEqual(body?.clientHeight ?? 0);
    checkButtonsInsideFrame();

    // 2. At WIDGET_DEFAULT_SIZE (280x240)
    widget.applySize(WIDGET_DEFAULT_SIZE);
    expect(body?.scrollHeight).toBeLessThanOrEqual(body?.clientHeight ?? 0);
    checkButtonsInsideFrame();

    // 3. At custom size 340x260
    widget.applySize({ width: 340, height: 260 });
    expect(body?.scrollHeight).toBeLessThanOrEqual(body?.clientHeight ?? 0);
    checkButtonsInsideFrame();
  });

  it('uses theme variables and responsive wrapping in .tempo-widget-presets CSS', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../styles.css'), 'utf-8');

    // Presets container MUST wrap and use flex
    const presetsMatch = css.match(/\.tempo-widget-presets\s*\{([^}]+)\}/);
    expect(presetsMatch).not.toBeNull();
    expect(presetsMatch![1]).toMatch(/flex-wrap:\s*wrap/);
    expect(presetsMatch![1]).toMatch(/display:\s*flex/);

    // Preset buttons MUST allow shrinking and use theme variables
    const btnMatch = css.match(/\.tempo-widget-preset-btn\s*\{([^}]+)\}/);
    expect(btnMatch).not.toBeNull();
    expect(btnMatch![1]).toMatch(/min-width:\s*0/);
    expect(btnMatch![1]).toMatch(/var\(--/);
  });
});
