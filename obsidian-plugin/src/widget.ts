import { setIcon, type App } from 'obsidian';
import type { PomodoroClock, PomodoroSnapshot } from './pomodoro';
import type { PomodoroPreset } from './settings';
import { t } from './i18n';
import { getRingAndHourglassState } from './progressRing';

export interface WidgetCallbacks {
  onToggleAlarms: () => void;
  onOpenStats?: () => void;
  /** Открыть настройки плагина сразу. */
  onOpenSettings?: () => void;
  /** Переключить всё расписание; состояние читается через getScheduleEnabled. */
  onToggleSchedule?: () => Promise<void> | void;
  /** Текущее состояние расписания, чтобы кнопка показывала верное направление. */
  getScheduleEnabled?: () => boolean;
  /** Применить помодоро-пресет. Реализация пишет те же поля, что ручная правка. */
  onApplyPreset?: (preset: PomodoroPreset) => Promise<void> | void;
  /** Пресеты для отрисовки кнопок; отсутствие — кнопок нет. */
  getPresets?: () => PomodoroPreset[];
}

export interface WidgetSize {
  width: number;
  height: number;
}

export const WIDGET_MIN_SIZE: WidgetSize = { width: 180, height: 260 };
export const WIDGET_MAX_SIZE: WidgetSize = { width: 640, height: 480 };
export const WIDGET_DEFAULT_SIZE: WidgetSize = { width: 280, height: 260 };

export function clampWidgetSize(size?: Partial<WidgetSize> | null): WidgetSize {
  const rawWidth = typeof size?.width === 'number' && !isNaN(size.width) ? size.width : WIDGET_DEFAULT_SIZE.width;
  const rawHeight = typeof size?.height === 'number' && !isNaN(size.height) ? size.height : WIDGET_DEFAULT_SIZE.height;
  const width = Math.min(WIDGET_MAX_SIZE.width, Math.max(WIDGET_MIN_SIZE.width, Math.round(rawWidth)));
  const height = Math.min(WIDGET_MAX_SIZE.height, Math.max(WIDGET_MIN_SIZE.height, Math.round(rawHeight)));
  return { width, height };
}

export interface WidgetTrainingInfo {
  /** Ближайшая тренировка сегодня; null если на сегодня всё закрыто. */
  next: { time: string; label: string } | null;
  done: number;
  total: number;
}

const RESIZE_HANDLES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type ResizeHandle = (typeof RESIZE_HANDLES)[number];
interface DomSvgParent {
  createSvg?: (tag: string, opts?: { cls?: string; attr?: Record<string, string> }) => SVGElement;
  createEl?: (tag: string, opts?: { cls?: string; attr?: Record<string, string> }) => HTMLElement;
}

function appendSvgNode(
  parent: DomSvgParent,
  tag: string,
  opts?: { cls?: string; attr?: Record<string, string> },
): SVGElement {
  // `createSvg` puts `cls` straight into classList.add, which rejects a token containing a
  // space — and every call site here passes more than one class. So the element is created
  // with exactly one class and the rest are added one at a time, which is also what
  // Obsidian's own DOM helpers do.
  const classes = (opts?.cls || '').split(/\s+/).filter(Boolean);
  const [first, ...rest] = classes;
  const createOpts = { ...opts, cls: first };

  let el: SVGElement;
  if (typeof parent.createSvg === 'function') {
    el = parent.createSvg(tag, createOpts);
  } else if (typeof parent.createEl === 'function') {
    // SAFETY: Obsidian/DOM createEl returns Element compatible with SVGElement when tag is an SVG tag
    el = parent.createEl(tag, createOpts) as unknown as SVGElement;
  } else {
    throw new Error('Container does not support creating elements');
  }

  for (const cls of rest) {
    // Obsidian's own elements have classList; the test double exposes addClass instead, so
    // SAFETY: Obsidian elements have classList; mock elements have addClass.
    const withList = el as unknown as { classList?: { add(c: string): void }; addClass?: (...c: string[]) => void };
    if (withList.classList) withList.classList.add(cls);
    else if (typeof withList.addClass === 'function') withList.addClass(cls);
  }
  return el;
}

export class TempoWidget {
  private containerEl: HTMLElement;
  private timeEl!: HTMLElement;
  private phaseEl!: HTMLElement;
  private cycleEl!: HTMLElement;
  private trainingEl!: HTMLElement;
  private todayEl!: HTMLElement;
  private startPauseBtn!: HTMLButtonElement;
  private scheduleBtn?: HTMLButtonElement;
  private trainingInfo: WidgetTrainingInfo | null = null;
  private ringWrapEl!: HTMLElement;
  private ringSvg!: SVGElement;
  private ringFillEl!: SVGElement;
  private hourglassEl!: HTMLElement;
  private hourglassSandTop!: SVGElement;
  private hourglassSandBottom!: SVGElement;
  private hourglassTrickle!: SVGElement;
  private unsubscribeClock?: () => void;
  private isMounted = false;
  private currentSize: WidgetSize = { ...WIDGET_DEFAULT_SIZE };
  private scheduleEnabled = true;
  public onResizeEnd?: (size: WidgetSize) => void;
  constructor(
    private app: App,
    private clock: PomodoroClock,
    private callbacks: WidgetCallbacks,
  ) {
    this.containerEl = createDiv({ cls: 'tempo-widget' });
    this.applySize(WIDGET_DEFAULT_SIZE);
    this.buildUI();
  }

  private buildUI(): void {
    const strings = t();

    // 8 Resize handles
    for (const handle of RESIZE_HANDLES) {
      const handleEl = this.containerEl.createDiv({
        cls: `tempo-widget-resize-handle tempo-widget-resize-${handle}`,
      });
      const handleLabel = strings.widgetResizeHandle(handle);
      handleEl.setAttribute('aria-label', handleLabel);
      handleEl.setAttribute('title', handleLabel);
      this.setupResizeHandle(handleEl, handle);
    }

    // Scrollable widget body
    const bodyEl = this.containerEl.createDiv({ cls: 'tempo-widget-body' });

    // Drag handle / Header
    const headerEl = bodyEl.createDiv({ cls: 'tempo-widget-header' });
    this.phaseEl = headerEl.createSpan({ cls: 'tempo-widget-phase', text: strings.phaseFocus });
    this.cycleEl = headerEl.createSpan({ cls: 'tempo-widget-cycle', text: '1/4' });

    // Time display
    // Timer display row with Hourglass, Ring and Time digits
    const timeRowEl = bodyEl.createDiv({ cls: 'tempo-widget-ring-row' });

    // 1. Hourglass
    this.hourglassEl = timeRowEl.createDiv({ cls: 'tempo-widget-hourglass' });
    this.hourglassEl.setAttribute('aria-label', strings.widgetHourglassLabel);
    this.buildHourglassSvg();

    // 2. Progress Ring
    this.ringWrapEl = timeRowEl.createDiv({ cls: 'tempo-widget-ring-wrap' });
    this.ringWrapEl.setAttribute('aria-label', strings.widgetRingLabel);
    this.buildRingSvg();

    // 3. Time display digits
    this.timeEl = timeRowEl.createDiv({ cls: 'tempo-widget-time', text: '50:00' });

    // Presets row (R04–R07)
    const presets = this.callbacks.getPresets?.();
    if (presets && presets.length > 0) {
      const presetsEl = bodyEl.createDiv({ cls: 'tempo-widget-presets' });
      presetsEl.setAttribute('aria-label', strings.widgetPresetsLabel);
      for (const preset of presets) {
        const label = `${preset.focus}/${preset.short}`;
        const btn = presetsEl.createEl('button', {
          cls: 'tempo-btn tempo-widget-preset-btn',
          text: label,
        });
        btn.setAttribute('aria-label', strings.widgetPresetsAria(preset.focus, preset.short));
        btn.setAttribute('title', label);
        btn.onclick = () => {
          void this.callbacks.onApplyPreset?.(preset);
        };
      }
    }
    // Training line (R12)
    this.trainingEl = bodyEl.createDiv({ cls: 'tempo-widget-training' });
    this.trainingEl.style.display = 'none';

    // Footer with stats & controls
    const metaEl = bodyEl.createDiv({ cls: 'tempo-widget-meta' });
    this.todayEl = metaEl.createSpan({ cls: 'tempo-widget-today', text: strings.completedToday(0) });

    const controlsEl = bodyEl.createDiv({ cls: 'tempo-widget-controls' });

    // 1. Start / Pause button
    this.startPauseBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-btn-primary tempo-widget-icon-btn tempo-start-pause-btn',
    });
    this.setIconButton(this.startPauseBtn, 'play', strings.widgetBtnStart);
    this.startPauseBtn.onclick = () => {
      const snap = this.clock.snapshot();
      if (snap.running) {
        this.clock.pause();
      } else {
        this.clock.start();
      }
    };

    // 2. Skip button
    const skipBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-widget-icon-btn tempo-skip-btn',
    });
    this.setIconButton(skipBtn, 'fast-forward', strings.widgetBtnSkip);
    skipBtn.onclick = () => {
      this.clock.skip();
    };

    // 3. Reset button
    const resetBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-widget-icon-btn tempo-reset-btn',
    });
    this.setIconButton(resetBtn, 'rotate-ccw', strings.widgetBtnReset);
    resetBtn.onclick = () => {
      this.clock.reset();
    };

    // 4. Alarms button
    const alarmsBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-widget-icon-btn tempo-alarms-btn',
    });
    this.setIconButton(alarmsBtn, 'alarm-clock', strings.widgetBtnAlarms);
    alarmsBtn.onclick = () => {
      this.callbacks.onToggleAlarms();
    };

    // 5. Stats button (optional)
    if (this.callbacks.onOpenStats) {
      const statsBtn = controlsEl.createEl('button', {
        cls: 'tempo-btn tempo-widget-icon-btn tempo-widget-stats-btn',
      });
      this.setIconButton(statsBtn, 'bar-chart-2', strings.widgetBtnStats);
      statsBtn.onclick = () => {
        this.callbacks.onOpenStats?.();
      };
    }

    // 6. Settings button
    const settingsBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-widget-icon-btn tempo-widget-settings-btn',
    });
    this.setIconButton(settingsBtn, 'settings', strings.widgetBtnSettings);
    settingsBtn.onclick = () => {
      this.callbacks.onOpenSettings?.();
    };

    // 7. Schedule switch button
    this.scheduleBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-widget-icon-btn tempo-widget-schedule-btn',
    });
    this.refreshScheduleButton();
    this.scheduleBtn.onclick = async () => {
      if (this.callbacks.onToggleSchedule) {
        await this.callbacks.onToggleSchedule();
      } else {
        this.setScheduleEnabled(!this.isScheduleEnabled());
      }
      this.refreshScheduleButton();
    };

    // Update with current snapshot
    this.update(this.clock.snapshot());
  }

  private buildHourglassSvg(): void {
    const svg = appendSvgNode(this.hourglassEl as DomSvgParent, 'svg', {
      cls: 'tempo-widget-hourglass-svg',
      attr: { viewBox: '0 0 24 32' },
    });

    // Caps & Pillars
    appendSvgNode(svg as DomSvgParent, 'rect', { cls: 'tempo-widget-hourglass-frame', attr: { x: '2', y: '2', width: '20', height: '2', rx: '1' } });
    appendSvgNode(svg as DomSvgParent, 'rect', { cls: 'tempo-widget-hourglass-frame', attr: { x: '2', y: '28', width: '20', height: '2', rx: '1' } });
    appendSvgNode(svg as DomSvgParent, 'line', { cls: 'tempo-widget-hourglass-frame', attr: { x1: '3', y1: '3', x2: '3', y2: '29' } });
    appendSvgNode(svg as DomSvgParent, 'line', { cls: 'tempo-widget-hourglass-frame', attr: { x1: '21', y1: '3', x2: '21', y2: '29' } });

    // Outer glass body
    appendSvgNode(svg as DomSvgParent, 'path', {
      cls: 'tempo-widget-hourglass-glass',
      attr: { d: 'M 4 4 Q 4 13, 11 16 Q 4 19, 4 28 L 20 28 Q 20 19, 13 16 Q 20 13, 20 4 Z' },
    });

    // Top chamber sand
    this.hourglassSandTop = appendSvgNode(svg as DomSvgParent, 'rect', {
      cls: 'tempo-widget-hourglass-sand-top',
      attr: { x: '5', y: '5', width: '14', height: '10', rx: '1' },
    });

    // Trickle stream (falling sand)
    this.hourglassTrickle = appendSvgNode(svg as DomSvgParent, 'line', {
      cls: 'tempo-widget-hourglass-trickle',
      attr: { x1: '12', y1: '15', x2: '12', y2: '26' },
    });

    // Bottom chamber sand
    this.hourglassSandBottom = appendSvgNode(svg as DomSvgParent, 'rect', {
      cls: 'tempo-widget-hourglass-sand-bottom',
      attr: { x: '5', y: '27', width: '14', height: '0', rx: '1' },
    });
  }

  private buildRingSvg(): void {
    const svg = appendSvgNode(this.ringWrapEl as DomSvgParent, 'svg', {
      cls: 'tempo-widget-ring tempo-widget-ring-focus',
      attr: { viewBox: '0 0 36 36' },
    });
    this.ringSvg = svg;

    appendSvgNode(svg as DomSvgParent, 'circle', {
      cls: 'tempo-widget-ring-bg',
      attr: { cx: '18', cy: '18', r: '14', fill: 'none' },
    });

    this.ringFillEl = appendSvgNode(svg as DomSvgParent, 'circle', {
      cls: 'tempo-widget-ring-fill',
      attr: {
        cx: '18',
        cy: '18',
        r: '14',
        fill: 'none',
        'stroke-dasharray': '87.96',
        'stroke-dashoffset': '87.96',
      },
    });
  }

  getRingEl(): HTMLElement {
    return this.ringWrapEl;
  }

  getHourglassEl(): HTMLElement {
    return this.hourglassEl;
  }

  getTimeEl(): HTMLElement {
    return this.timeEl;
  }


  private setupResizeHandle(el: HTMLElement, handle: ResizeHandle): void {
    el.addEventListener('mousedown', (e: unknown) => {
      const mouseEv = e as MouseEvent;
      if (mouseEv.button !== undefined && mouseEv.button !== 0) return;
      mouseEv.preventDefault?.();
      mouseEv.stopPropagation?.();

      const startX = mouseEv.clientX ?? 0;
      const startY = mouseEv.clientY ?? 0;
      const startSize = this.getSize();

      const onMouseMove = (ev: unknown) => {
        const moveEv = ev as MouseEvent;
        moveEv.preventDefault?.();
        const curX = moveEv.clientX ?? startX;
        const curY = moveEv.clientY ?? startY;
        const deltaX = curX - startX;
        const deltaY = curY - startY;

        let targetWidth = startSize.width;
        let targetHeight = startSize.height;

        if (handle === 'w' || handle === 'nw' || handle === 'sw') {
          targetWidth = startSize.width - deltaX;
        } else if (handle === 'e' || handle === 'ne' || handle === 'se') {
          targetWidth = startSize.width + deltaX;
        }

        if (handle === 'n' || handle === 'nw' || handle === 'ne') {
          targetHeight = startSize.height - deltaY;
        } else if (handle === 's' || handle === 'sw' || handle === 'se') {
          targetHeight = startSize.height + deltaY;
        }

        const clamped = clampWidgetSize({ width: targetWidth, height: targetHeight });
        this.applySize(clamped);
      };

      const onMouseUp = () => {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        this.onResizeEnd?.(this.getSize());
      };

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    });
  }

  private setIconButton(btn: HTMLButtonElement, iconId: string, label: string): void {
    btn.empty();
    setIcon(btn, iconId);
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.title = label;
  }

  applySize(size?: WidgetSize | null): void {
    const clamped = clampWidgetSize(size);
    this.currentSize = clamped;
    this.containerEl.style.width = `${clamped.width}px`;
    this.containerEl.style.height = `${clamped.height}px`;
  }

  getSize(): WidgetSize {
    return { ...this.currentSize };
  }

  setScheduleEnabled(enabled: boolean): void {
    this.scheduleEnabled = enabled;
    this.renderTraining();
    this.refreshScheduleButton();
  }

  private isScheduleEnabled(): boolean {
    if (this.callbacks.getScheduleEnabled) {
      return this.callbacks.getScheduleEnabled();
    }
    return this.scheduleEnabled;
  }

  refreshScheduleButton(): void {
    if (!this.scheduleBtn) return;
    const strings = t();
    const enabled = this.isScheduleEnabled();
    if (enabled) {
      this.setIconButton(this.scheduleBtn, 'bell-off', strings.widgetBtnScheduleOff);
      this.scheduleBtn.removeClass('is-off');
    } else {
      this.setIconButton(this.scheduleBtn, 'bell', strings.widgetBtnScheduleOn);
      this.scheduleBtn.addClass('is-off');
    }
  }

  update(snap: PomodoroSnapshot): void {
    const strings = t();

    // Format remaining time MM:SS
    const minutes = Math.floor(snap.remainingSeconds / 60);
    const seconds = snap.remainingSeconds % 60;
    const timeFormatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    this.timeEl.setText(timeFormatted);

    // Phase text
    let phaseText: string = strings.phaseFocus;
    if (snap.phase === 'shortRest') phaseText = strings.phaseShortRest;
    if (snap.phase === 'longRest') phaseText = strings.phaseLongRest;
    this.phaseEl.setText(phaseText);

    this.cycleEl.setText(strings.cycleCounter(snap.cycleIndex, this.clock.getConfig().longBreakEvery));
    this.todayEl.setText(strings.completedToday(snap.completedToday));

    if (snap.running) {
      this.setIconButton(this.startPauseBtn, 'pause', strings.widgetBtnPause);
      this.containerEl.addClass('is-running');
    } else {
      this.setIconButton(this.startPauseBtn, 'play', strings.widgetBtnStart);
      this.containerEl.removeClass('is-running');
    }

    // Update Ring & Hourglass from snapshot
    const visual = getRingAndHourglassState(snap, 14);

    if (this.ringSvg) {
      this.ringSvg.removeClass('tempo-widget-ring-focus', 'tempo-widget-ring-short-rest', 'tempo-widget-ring-long-rest');
      this.ringSvg.addClass(visual.phaseClass);
    }
    if (this.ringFillEl) {
      this.ringFillEl.setAttribute('stroke-dashoffset', String(visual.ringDashOffset));
      this.ringFillEl.setAttribute('stroke-dasharray', String(visual.ringCircumference));
    }
    if (this.ringWrapEl) {
      this.ringWrapEl.setAttribute('data-progress', String(visual.progressFraction));
      this.ringWrapEl.setAttribute('data-phase', snap.phase);
      this.ringWrapEl.setAttribute('title', strings.ringProgress(Math.round(visual.progressFraction * 100)));
    }

    if (this.hourglassEl) {
      if (visual.isFlipped) {
        this.hourglassEl.addClass('is-flipped');
      } else {
        this.hourglassEl.removeClass('is-flipped');
      }
      this.hourglassEl.setAttribute('data-sand-level', String(visual.sandLevel));
      this.hourglassEl.setAttribute('data-idle', String(visual.isIdle));
      this.hourglassEl.setAttribute('data-flipped', String(visual.isFlipped));
      this.hourglassEl.setAttribute('data-flowing', String(visual.isFlowing));
      this.hourglassEl.setAttribute('title', strings.hourglassPhaseDesc(phaseText));
    }

    if (this.hourglassSandTop) {
      const topHeight = Math.max(0, Math.round(visual.sandLevel * 10 * 100) / 100);
      const topY = Math.round((5 + (10 - topHeight)) * 100) / 100;
      this.hourglassSandTop.setAttribute('y', String(topY));
      this.hourglassSandTop.setAttribute('height', String(topHeight));
    }

    if (this.hourglassSandBottom) {
      const bottomHeight = Math.max(0, Math.round((1 - visual.sandLevel) * 10 * 100) / 100);
      const bottomY = Math.round((27 - bottomHeight) * 100) / 100;
      this.hourglassSandBottom.setAttribute('y', String(bottomY));
      this.hourglassSandBottom.setAttribute('height', String(bottomHeight));
    }

    if (this.hourglassTrickle) {
      this.hourglassTrickle.style.display = visual.isFlowing ? '' : 'none';
      this.hourglassTrickle.setAttribute('visibility', visual.isFlowing ? 'visible' : 'hidden');
    }
  }
  /** Вызывается из main.ts: данные считает summariseDay, виджет только рисует. */
  setTrainingInfo(info: WidgetTrainingInfo): void {
    this.trainingInfo = info;
    this.renderTraining();
  }

  private renderTraining(): void {
    if (!this.isScheduleEnabled()) {
      this.trainingEl.style.display = '';
      this.trainingEl.empty();
      const strings = t();
      const text = strings.scheduleOff;
      this.trainingEl.createSpan({
        cls: 'tempo-widget-training-schedule-off',
        text,
      });
      return;
    }

    if (!this.trainingInfo) {
      this.trainingEl.style.display = 'none';
      this.trainingEl.empty();
      return;
    }

    this.trainingEl.style.display = '';
    this.trainingEl.empty();
    const strings = t();

    if (this.trainingInfo.next) {
      const nextEl = this.trainingEl.createSpan({ cls: 'tempo-widget-training-next' });
      nextEl.createSpan({ cls: 'tempo-widget-training-time', text: this.trainingInfo.next.time });
      nextEl.createSpan({ cls: 'tempo-widget-training-label', text: ' ' + this.trainingInfo.next.label });
      this.trainingEl.createSpan({
        cls: 'tempo-widget-training-progress',
        text: ' · ' + strings.widgetDoneCount(this.trainingInfo.done, this.trainingInfo.total),
      });
    } else {
      this.trainingEl.createSpan({
        cls: 'tempo-widget-training-empty',
        text: strings.widgetAllDoneToday,
      });
    }
  }


  mount(targetParent?: HTMLElement): void {
    if (this.isMounted) return;

    const parent = targetParent || this.app.workspace.containerEl || document.body;
    parent.appendChild(this.containerEl);
    this.isMounted = true;

    this.unsubscribeClock = this.clock.onTick((snap) => {
      this.update(snap);
    });

    this.update(this.clock.snapshot());
  }

  unmount(): void {
    if (!this.isMounted) return;

    if (this.unsubscribeClock) {
      this.unsubscribeClock();
      this.unsubscribeClock = undefined;
    }

    if (this.containerEl.parentElement) {
      this.containerEl.parentElement.removeChild(this.containerEl);
    }

    this.isMounted = false;
  }

  toggleVisibility(): boolean {
    if (this.containerEl.style.display === 'none') {
      this.containerEl.style.display = '';
      return true;
    }
    this.containerEl.style.display = 'none';
    return false;
  }

  show(): void {
    this.containerEl.style.display = '';
  }

  hide(): void {
    this.containerEl.style.display = 'none';
  }

  isVisible(): boolean {
    return this.isMounted && this.containerEl.style.display !== 'none';
  }

  getContainerEl(): HTMLElement {
    return this.containerEl;
  }
}
