import { App, Modal } from 'obsidian';
import type { SetupAlarm } from './model';
import { describeRepeat, nextRing } from './scheduler';
import { t } from './i18n';

export interface AlarmsPanelOptions {
  onToggleAlarm: (id: string, enabled: boolean) => Promise<void> | void;
  onDeleteAlarm?: (id: string) => Promise<void> | void;
  onImportClick?: () => void;
  onCreateClick?: () => void;
  onEditClick?: (alarm: SetupAlarm) => void;
  onSnoozeRequest?: (id: string, minutes: number) => Promise<void> | void;
  onStatsClick?: () => void;
  getSnoozedUntil?: (id: string) => number | null | undefined;
  getAlarms?: () => SetupAlarm[];
}
export class AlarmsPanelModal extends Modal {
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private listContainerEl!: HTMLElement;
  private localSnoozeMap: Map<string, number> = new Map();
  private openSnoozeAlarmId: string | null = null;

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

    const headerActions = headerEl.createDiv({ cls: 'tempo-alarms-header-actions' });

    if (this.options.onCreateClick) {
      const createBtn = headerActions.createEl('button', {
        cls: 'tempo-btn tempo-btn-primary tempo-alarm-create-btn',
        text: strings.edCreateBtn,
      });
      createBtn.onclick = () => {
        this.options.onCreateClick?.();
      };
    }

    if (this.options.onStatsClick) {
      const statsBtn = headerActions.createEl('button', {
        cls: 'tempo-btn tempo-stats-quick-btn',
        text: strings.statsTitle,
      });
      statsBtn.onclick = () => {
        this.options.onStatsClick?.();
      };
    }

    if (this.options.onImportClick) {
      const importBtn = headerActions.createEl('button', {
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
    this.refreshTimer = setInterval(() => {
      this.renderList();
    }, 1000);
  }

  setAlarms(alarms: SetupAlarm[]): void {
    this.alarms = alarms;
    this.renderList();
  }

  refresh(): void {
    this.renderList();
  }

  private renderList(): void {
    if (this.options.getAlarms) {
      this.alarms = this.options.getAlarms();
    }
    const strings = t();
    this.listContainerEl.empty();
    const now = new Date();
    const nowMs = now.getTime();

    // Calculate next occurrence for each alarm and sort
    const items = this.alarms.map((alarm) => {
      const snoozedMs =
        this.options.getSnoozedUntil?.(alarm.id) ?? this.localSnoozeMap.get(alarm.id);
      const isSnoozed =
        alarm.enabled &&
        snoozedMs !== undefined &&
        snoozedMs !== null &&
        snoozedMs > nowMs;
      const nextMs = isSnoozed ? snoozedMs : nextRing(alarm, now);
      return { alarm, nextMs, isSnoozed, snoozedMs };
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
      const { alarm, nextMs, isSnoozed, snoozedMs } = item;
      const rowEl = this.listContainerEl.createDiv({
        cls: `tempo-alarm-row ${alarm.enabled ? '' : 'is-disabled'} ${isSnoozed ? 'is-snoozed' : ''}`,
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
      if (alarm.enabled) {
        if (isSnoozed && snoozedMs) {
          const diffMs = Math.max(0, snoozedMs - nowMs);
          const diffMin = Math.ceil(diffMs / 60000);
          countdownText = strings.snoozeCountdown(diffMin);
          subtextEl.createSpan({
            cls: 'tempo-alarm-countdown tempo-alarm-snoozed',
            text: ` • ${countdownText}`,
          });
        } else if (nextMs !== null) {
          const diffMs = Math.max(0, nextMs - nowMs);
          const diffMin = Math.floor(diffMs / 60000);
          const hours = Math.floor(diffMin / 60);
          const mins = diffMin % 60;

          if (hours > 0) {
            countdownText = strings.inHoursAndMinutes(hours, mins);
          } else {
            countdownText = strings.inMinutes(mins);
          }
          subtextEl.createSpan({ cls: 'tempo-alarm-countdown', text: ` • ${countdownText}` });
        } else {
          subtextEl.createSpan({ cls: 'tempo-alarm-countdown', text: ` • ${countdownText}` });
        }
      } else {
        subtextEl.createSpan({ cls: 'tempo-alarm-countdown', text: ` • ${countdownText}` });
      }

      // Right column: toggle & actions
      const actionsCol = rowEl.createDiv({ cls: 'tempo-alarm-actions-col' });

      // Edit button
      if (this.options.onEditClick) {
        const editBtn = actionsCol.createEl('button', {
          cls: 'tempo-btn tempo-alarm-edit-btn',
          text: strings.edEditBtn,
        });
        editBtn.title = strings.edTitleEdit;
        editBtn.onclick = () => {
          this.options.onEditClick?.(alarm);
        };
      }

      // Snooze button & menu
      if (alarm.enabled && this.options.onSnoozeRequest) {
        if (this.openSnoozeAlarmId === alarm.id) {
          const snoozeMenu = actionsCol.createDiv({ cls: 'tempo-snooze-menu' });
          const presets = [5, 10, 15, 30];
          for (const mins of presets) {
            const presetBtn = snoozeMenu.createEl('button', {
              cls: 'tempo-btn tempo-snooze-btn tempo-snooze-preset-btn',
              text: `+${mins}`,
            });
            presetBtn.onclick = async () => {
              this.openSnoozeAlarmId = null;
              const until = Date.now() + mins * 60 * 1000;
              this.localSnoozeMap.set(alarm.id, until);
              await this.options.onSnoozeRequest?.(alarm.id, mins);
              this.renderList();
            };
          }
        } else {
          const snoozeBtn = actionsCol.createEl('button', {
            cls: 'tempo-btn tempo-alarm-snooze-btn',
            text: strings.snoozeBtn,
          });
          snoozeBtn.title = strings.snoozeFromList;
          snoozeBtn.onclick = () => {
            this.openSnoozeAlarmId = alarm.id;
            this.renderList();
          };
        }
      }

      const toggleContainer = actionsCol.createDiv({ cls: 'tempo-alarm-toggle-container' });
      const toggleCheckbox = toggleContainer.createEl('input', {
        type: 'checkbox',
        cls: 'tempo-alarm-toggle',
      });
      toggleCheckbox.checked = alarm.enabled;
      toggleCheckbox.onchange = async () => {
        alarm.enabled = toggleCheckbox.checked;
        if (!alarm.enabled) {
          this.localSnoozeMap.delete(alarm.id);
        }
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
          this.localSnoozeMap.delete(alarm.id);
          await this.options.onDeleteAlarm?.(alarm.id);
          this.renderList();
        };
      }
    }
  }

  onClose(): void {
    if (this.refreshTimer !== null) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.contentEl.empty();
  }
}
