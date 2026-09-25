import type { App } from 'obsidian';
import type { PomodoroClock, PomodoroSnapshot } from './pomodoro';
import { t } from './i18n';

export interface WidgetCallbacks {
  onToggleAlarms: () => void;
  onOpenStats?: () => void;
}
export interface WidgetTrainingInfo {
  /** Ближайшая тренировка сегодня; null если на сегодня всё закрыто. */
  next: { time: string; label: string } | null;
  done: number;
  total: number;
}

export class TempoWidget {
  private containerEl: HTMLElement;
  private timeEl!: HTMLElement;
  private phaseEl!: HTMLElement;
  private cycleEl!: HTMLElement;
  private trainingEl!: HTMLElement;
  private todayEl!: HTMLElement;
  private startPauseBtn!: HTMLButtonElement;
  private trainingInfo: WidgetTrainingInfo | null = null;
  private unsubscribeClock?: () => void;
  private isMounted = false;

  constructor(
    private app: App,
    private clock: PomodoroClock,
    private callbacks: WidgetCallbacks,
  ) {
    this.containerEl = createDiv({ cls: 'tempo-widget' });
    this.buildUI();
  }

  private buildUI(): void {
    const strings = t();

    // Drag handle / Header
    const headerEl = this.containerEl.createDiv({ cls: 'tempo-widget-header' });
    this.phaseEl = headerEl.createSpan({ cls: 'tempo-widget-phase', text: strings.phaseFocus });
    this.cycleEl = headerEl.createSpan({ cls: 'tempo-widget-cycle', text: '1/4' });

    // Time display
    this.timeEl = this.containerEl.createDiv({ cls: 'tempo-widget-time', text: '50:00' });
    // Training line (R12)
    this.trainingEl = this.containerEl.createDiv({ cls: 'tempo-widget-training' });
    this.trainingEl.style.display = 'none';


    // Footer with stats & controls
    const metaEl = this.containerEl.createDiv({ cls: 'tempo-widget-meta' });
    this.todayEl = metaEl.createSpan({ cls: 'tempo-widget-today', text: strings.completedToday(0) });

    const controlsEl = this.containerEl.createDiv({ cls: 'tempo-widget-controls' });

    // Start / Pause button
    this.startPauseBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-btn-primary tempo-start-pause-btn',
      text: strings.start,
    });
    this.startPauseBtn.onclick = () => {
      const snap = this.clock.snapshot();
      if (snap.running) {
        this.clock.pause();
      } else {
        this.clock.start();
      }
    };

    // Skip button
    const skipBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-skip-btn',
      text: strings.skip,
    });
    skipBtn.onclick = () => {
      this.clock.skip();
    };

    // Reset button
    const resetBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-reset-btn',
      text: strings.reset,
    });
    resetBtn.onclick = () => {
      this.clock.reset();
    };

    // Alarms button
    const alarmsBtn = controlsEl.createEl('button', {
      cls: 'tempo-btn tempo-alarms-btn',
      text: strings.alarmsList,
    });
    alarmsBtn.onclick = () => {
      this.callbacks.onToggleAlarms();
    };

    // Stats button (optional)
    if (this.callbacks.onOpenStats) {
      const statsBtn = controlsEl.createEl('button', {
        cls: 'tempo-btn tempo-widget-stats-btn',
        text: strings.statsTitle,
      });
      statsBtn.onclick = () => {
        this.callbacks.onOpenStats?.();
      };
    }

    // Update with current snapshot
    this.update(this.clock.snapshot());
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

    this.startPauseBtn.setText(snap.running ? strings.pause : strings.start);
    if (snap.running) {
      this.containerEl.addClass('is-running');
    } else {
      this.containerEl.removeClass('is-running');
    }
  }
  /** Вызывается из main.ts: данные считает summariseDay, виджет только рисует. */
  setTrainingInfo(info: WidgetTrainingInfo): void {
    this.trainingInfo = info;
    this.renderTraining();
  }

  private renderTraining(): void {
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
