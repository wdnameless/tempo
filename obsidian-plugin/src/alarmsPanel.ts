import { App, Modal } from 'obsidian';
import type { SetupAlarm } from './model';
import { describeRepeat, nextRing } from './scheduler';
import { t } from './i18n';

export interface AlarmsPanelOptions {
  onToggleAlarm: (id: string, enabled: boolean) => Promise<void> | void;
  onDeleteAlarm?: (id: string) => Promise<void> | void;
  onImportClick?: () => void;
}

export class AlarmsPanelModal extends Modal {
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private listContainerEl!: HTMLElement;

  constructor(
    app: App,
    private alarms: SetupAlarm[],
    private options: AlarmsPanelOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass('tempo-alarms-modal');
    contentEl.empty();
    contentEl.addClass('tempo-alarms-content');

    const strings = t();

    const headerEl = contentEl.createDiv({ cls: 'tempo-alarms-header' });
    headerEl.createEl('h2', { text: strings.alarmsPanelTitle });

    if (this.options.onImportClick) {
      const importBtn = headerEl.createEl('button', {
        cls: 'tempo-btn tempo-import-quick-btn',
        text: strings.importBtn,
      });
      importBtn.onclick = () => {
        this.close();
        this.options.onImportClick?.();
      };
    }

    this.listContainerEl = contentEl.createDiv({ cls: 'tempo-alarms-list' });
    this.renderList();

    // Live countdown update every second
    this.refreshTimer = setInterval(() => {
      this.renderList();
    }, 1000);
  }

  private renderList(): void {
    const strings = t();
    this.listContainerEl.empty();

    const now = new Date();
    const nowMs = now.getTime();

    // Calculate next occurrence for each alarm and sort
    const items = this.alarms.map((alarm) => {
      const nextMs = nextRing(alarm, now);
      return { alarm, nextMs };
    });

    items.sort((a, b) => {
      if (a.alarm.enabled && !b.alarm.enabled) return -1;
      if (!a.alarm.enabled && b.alarm.enabled) return 1;
      if (a.nextMs !== null && b.nextMs !== null) return a.nextMs - b.nextMs;
      if (a.nextMs !== null) return -1;
      if (b.nextMs !== null) return 1;
      return a.alarm.time.localeCompare(b.alarm.time);
    });

    if (items.length === 0) {
      this.listContainerEl.createDiv({
        cls: 'tempo-alarms-empty',
        text: strings.noAlarms,
      });
      return;
    }

    for (const item of items) {
      const { alarm, nextMs } = item;
      const rowEl = this.listContainerEl.createDiv({
        cls: `tempo-alarm-row ${alarm.enabled ? '' : 'is-disabled'}`,
      });

      // Left column: time
      const timeCol = rowEl.createDiv({ cls: 'tempo-alarm-time-col' });
      timeCol.createDiv({ cls: 'tempo-alarm-time', text: alarm.time });

      // Middle column: info
      const infoCol = rowEl.createDiv({ cls: 'tempo-alarm-info-col' });
      infoCol.createDiv({ cls: 'tempo-alarm-label', text: alarm.label });

      const subtextEl = infoCol.createDiv({ cls: 'tempo-alarm-subtext' });
      const repeatDesc = describeRepeat(alarm);
      subtextEl.createSpan({ cls: 'tempo-alarm-repeat', text: repeatDesc });

      // Countdown
      let countdownText: string = strings.alarmDisabled;
      if (alarm.enabled && nextMs !== null) {
        const diffMs = Math.max(0, nextMs - nowMs);
        const diffMin = Math.floor(diffMs / 60000);
        const hours = Math.floor(diffMin / 60);
        const mins = diffMin % 60;

        if (hours > 0) {
          countdownText = strings.inHoursAndMinutes(hours, mins);
        } else {
          countdownText = strings.inMinutes(mins);
        }
      }
      subtextEl.createSpan({ cls: 'tempo-alarm-countdown', text: ` • ${countdownText}` });

      // Right column: toggle & actions
      const actionsCol = rowEl.createDiv({ cls: 'tempo-alarm-actions-col' });

      const toggleContainer = actionsCol.createDiv({ cls: 'tempo-alarm-toggle-container' });
      const toggleCheckbox = toggleContainer.createEl('input', {
        type: 'checkbox',
        cls: 'tempo-alarm-toggle',
      });
      toggleCheckbox.checked = alarm.enabled;
      toggleCheckbox.onchange = async () => {
        alarm.enabled = toggleCheckbox.checked;
        await this.options.onToggleAlarm(alarm.id, toggleCheckbox.checked);
        this.renderList();
      };

      if (this.options.onDeleteAlarm) {
        const deleteBtn = actionsCol.createEl('button', {
          cls: 'tempo-alarm-delete-btn',
          text: '✕',
        });
        deleteBtn.title = 'Удалить';
        deleteBtn.onclick = async () => {
          this.alarms = this.alarms.filter((a) => a.id !== alarm.id);
          await this.options.onDeleteAlarm?.(alarm.id);
          this.renderList();
        };
      }
    }
  }

  onClose(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.contentEl.empty();
  }
}
