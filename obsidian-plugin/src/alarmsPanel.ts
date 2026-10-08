import { App, Modal } from 'obsidian';
import type { SetupAlarm } from './model';
import { describeRepeat, nextRing } from './scheduler';
import { t } from './i18n';
import { describeSound, type Melody } from './sounds';
import {
  type AlarmToday,
  dayPartOf,
  type DayPart,
  localDayKey,
  summariseDay,
} from './progress';

export interface AlarmsPanelOptions {
  onToggleAlarm: (id: string, enabled: boolean) => Promise<void> | void;
  onDeleteAlarm?: (id: string) => Promise<void> | void;
  onImportClick?: () => void;
  onCreateClick?: () => void;
  onIntakeClick?: () => void;
  onEditClick?: (alarm: SetupAlarm) => void;
  onSnoozeRequest?: (id: string, minutes: number) => Promise<void> | void;
  onStatsClick?: () => void;
  getSnoozedUntil?: (id: string) => number | null | undefined;
  getAlarms?: () => SetupAlarm[];
  /** Переключатель всего расписания в шапке панели. */
  scheduleEnabled?: boolean;
  onToggleSchedule?: () => Promise<void> | void;

  /** Отметить «сделано» из строки. Пишет статистику и журнал теми же функциями, что экран звонка. */
  onMarkDone?: (alarm: SetupAlarm, at: Date) => Promise<void> | void;
  /** Снять отметку за сегодня. */
  onUnmarkDone?: (alarm: SetupAlarm, at: Date) => Promise<void> | void;
  /** Записи отметок для статусов строк: () => settings.stats.done */
  getDoneRecords?: () => { at: string; id: string }[];
  /** Состояние свёрнутых групп: сохраняется в settings.ui.collapsedGroups. */
  getCollapsedGroups?: () => string[];
  onToggleGroup?: (group: DayPart) => Promise<void> | void;
  /** Мелодии для подписи звука будильника в строке. */
  melodies?: Record<string, { name?: string }>;
  getMelodies?: () => Record<string, { name?: string }>;
}

/** Подпись звука для строки: имя профиля, имя мелодии или имя файла. */
export function describeAlarmSound(
  sound: string,
  melodies: Record<string, { name?: string }> = {},
): string {
  const strings = t();
  const resolved = describeSound(sound, {
    melodies: melodies as Record<string, Melody>,
    defaultSound: 'beep',
  });
  if (resolved.kind === 'melody') {
    const name = melodies?.[resolved.ref]?.name?.trim() || resolved.ref;
    return `♪ ${strings.soundGroupMelodies}: ${name}`;
  }
  if (resolved.kind === 'file') {
    return `📁 ${strings.soundGroupFiles}: ${resolved.ref}`;
  }
  return `🔔 ${strings.soundGroupProfiles}: ${resolved.ref}`;
}

function sortByAtTodayOrTime(a: AlarmToday, b: AlarmToday): number {
  if (a.alarm.enabled && !b.alarm.enabled) return -1;
  if (!a.alarm.enabled && b.alarm.enabled) return 1;
  const tA = a.atToday ?? 0;
  const tB = b.atToday ?? 0;
  if (tA !== tB) return tA - tB;
  return a.alarm.time.localeCompare(b.alarm.time);
}

export class AlarmsPanelModal extends Modal {
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private listContainerEl!: HTMLElement;
  private localSnoozeMap: Map<string, number> = new Map();
  private openSnoozeAlarmId: string | null = null;
  private localCollapsedGroups: Set<string> = new Set();
  private expandedNoteAlarmIds: Set<string> = new Set();
  private scheduleToggleBtn: HTMLElement | null = null;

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
    this.titleEl.setText(strings.alarmsPanelTitle);

    if (!modalEl.querySelector('.modal-close-button')) {
      const closeBtn = modalEl.createDiv({ cls: 'modal-close-button' });
      closeBtn.onclick = () => {
        this.close();
      };
    }

    const headerEl = contentEl.createDiv({ cls: 'tempo-alarms-header' });
    headerEl.createEl('h2', { text: strings.alarmsPanelTitle });

    const headerActions = headerEl.createDiv({ cls: 'tempo-alarms-header-actions' });

    this.scheduleToggleBtn = headerActions.createEl('button', {
      cls: 'tempo-btn tempo-alarms-schedule-toggle',
    });
    this.updateScheduleToggleButton();
    this.scheduleToggleBtn.onclick = async () => {
      const next = !(this.options.scheduleEnabled !== false);
      this.options.scheduleEnabled = next;
      this.updateScheduleToggleButton();
      if (this.options.onToggleSchedule) {
        await this.options.onToggleSchedule();
      }
    };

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
    if (this.options.onIntakeClick) {
      const intakeBtn = headerActions.createEl('button', {
        cls: 'tempo-btn tempo-intake-quick-btn',
        text: strings.intakeBtn,
      });
      intakeBtn.onclick = () => {
        this.close();
        this.options.onIntakeClick?.();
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
  setScheduleEnabled(enabled: boolean): void {
    this.options.scheduleEnabled = enabled;
    this.updateScheduleToggleButton();
  }

  private updateScheduleToggleButton(): void {
    if (!this.scheduleToggleBtn) return;
    const strings = t();
    const isEnabled = this.options.scheduleEnabled !== false;
    this.scheduleToggleBtn.className = `tempo-btn tempo-alarms-schedule-toggle ${isEnabled ? 'is-enabled' : 'is-disabled'}`;
    this.scheduleToggleBtn.setText(isEnabled ? strings.scheduleOn : strings.scheduleOff);
    this.scheduleToggleBtn.title = strings.scheduleToggleTitle;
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

    const doneRecords = this.options.getDoneRecords?.() ?? [];
    const dayProgress = summariseDay(
      this.alarms,
      doneRecords,
      now,
      (id) => this.options.getSnoozedUntil?.(id) ?? this.localSnoozeMap.get(id) ?? null,
    );

    // Progress header line: «сделано N из M» and remaining count
    const progressEl = this.listContainerEl.createDiv({ cls: 'tempo-day-progress' });
    progressEl.createSpan({
      cls: 'tempo-day-progress-text',
      text: strings.todayProgress(dayProgress.done, dayProgress.total),
    });
    progressEl.createSpan({
      cls: 'tempo-day-progress-remaining',
      text: strings.todayRemaining(dayProgress.remaining),
    });

    if (dayProgress.byAlarm.length === 0) {
      this.listContainerEl.createDiv({
        cls: 'tempo-alarms-empty',
        text: strings.noAlarms,
      });
      return;
    }

    // Partition:
    // 1. Ahead alarms today (atToday !== null && not passed)
    // 2. Passed alarms today (atToday !== null && passed)
    // 3. The rest (atToday === null: not due today)
    const aheadToday: AlarmToday[] = [];
    const passedToday: AlarmToday[] = [];
    const restAlarms: AlarmToday[] = [];

    for (const item of dayProgress.byAlarm) {
      if (item.atToday !== null) {
        if (item.status === 'passed') {
          passedToday.push(item);
        } else if (item.status === 'done' && item.atToday < nowMs) {
          passedToday.push(item);
        } else {
          aheadToday.push(item);
        }
      } else {
        restAlarms.push(item);
      }
    }

    // Sort ahead by atToday or time
    aheadToday.sort(sortByAtTodayOrTime);
    passedToday.sort(sortByAtTodayOrTime);

    // Render ahead alarms
    for (const item of aheadToday) {
      this.renderAlarmRow(this.listContainerEl, item, now);
    }

    // Render passed alarms
    for (const item of passedToday) {
      this.renderAlarmRow(this.listContainerEl, item, now);
    }

    // Render the rest grouped morning/day/evening/night
    if (restAlarms.length > 0) {
      const dayPartOrder: DayPart[] = ['morning', 'day', 'evening', 'night'];
      const grouped: Record<DayPart, AlarmToday[]> = {
        morning: [],
        day: [],
        evening: [],
        night: [],
      };

      for (const item of restAlarms) {
        const part = dayPartOf(item.alarm.time);
        grouped[part].push(item);
      }

      const collapsedList = this.options.getCollapsedGroups?.() ?? Array.from(this.localCollapsedGroups);

      for (const part of dayPartOrder) {
        const groupItems = grouped[part];
        if (groupItems.length === 0) continue;

        const isCollapsed = collapsedList.includes(part);
        const groupEl = this.listContainerEl.createDiv({
          cls: `tempo-day-group ${isCollapsed ? 'is-collapsed' : ''}`,
        });

        const headerEl = groupEl.createDiv({ cls: 'tempo-day-group-header' });
        const titleEl = headerEl.createDiv({ cls: 'tempo-day-group-title' });
        titleEl.createSpan({ text: isCollapsed ? '▶ ' : '▼ ' });

        let partTitle: string = strings.dayPartMorning;
        if (part === 'day') partTitle = strings.dayPartDay;
        else if (part === 'evening') partTitle = strings.dayPartEvening;
        else if (part === 'night') partTitle = strings.dayPartNight;
        titleEl.createSpan({ text: partTitle });
        headerEl.createSpan({ cls: 'tempo-day-group-count', text: String(groupItems.length) });

        headerEl.onclick = async () => {
          if (this.localCollapsedGroups.has(part)) {
            this.localCollapsedGroups.delete(part);
          } else {
            this.localCollapsedGroups.add(part);
          }
          await this.options.onToggleGroup?.(part);
          this.renderList();
        };

        const contentDiv = groupEl.createDiv({ cls: 'tempo-day-group-content' });
        groupItems.sort((a, b) => a.alarm.time.localeCompare(b.alarm.time));
        for (const item of groupItems) {
          this.renderAlarmRow(contentDiv, item, now);
        }
      }
    }
  }

  private renderAlarmRow(
    containerEl: HTMLElement,
    item: AlarmToday,
    now: Date,
  ): void {
    const strings = t();
    const { alarm, status, snoozedUntil } = item;
    const nowMs = now.getTime();
    const isSnoozed = alarm.enabled && snoozedUntil !== null && snoozedUntil > nowMs;
    const nextMs = isSnoozed ? snoozedUntil : nextRing(alarm, now);

    const rowEl = containerEl.createDiv({
      cls: `tempo-alarm-row ${alarm.enabled ? '' : 'is-disabled'} ${isSnoozed ? 'is-snoozed' : ''}`,
    });

    // Left column: time
    const timeCol = rowEl.createDiv({ cls: 'tempo-alarm-time-col' });
    timeCol.createDiv({ cls: 'tempo-alarm-time', text: alarm.time });

    // Middle column: info
    const infoCol = rowEl.createDiv({ cls: 'tempo-alarm-info-col' });

    const labelRow = infoCol.createDiv({ cls: 'tempo-alarm-label-row' });
    labelRow.createDiv({ cls: 'tempo-alarm-label', text: alarm.label });

    // Today's status badge
    let statusText: string = strings.statusWaiting;
    if (status === 'done') statusText = strings.statusDone;
    else if (status === 'passed') statusText = strings.statusPassed;
    else if (status === 'disabled') statusText = strings.statusDisabled;

    labelRow.createSpan({
      cls: `tempo-alarm-status tempo-alarm-status-${status}`,
      text: statusText,
    });

    // Subtext: repeat + countdown
    const subtextEl = infoCol.createDiv({ cls: 'tempo-alarm-subtext' });
    const repeatDesc = describeRepeat(alarm);
    subtextEl.createSpan({ cls: 'tempo-alarm-repeat', text: repeatDesc });

    let countdownText: string = strings.alarmDisabled;
    if (alarm.enabled) {
      if (isSnoozed && snoozedUntil) {
        const diffMs = Math.max(0, snoozedUntil - nowMs);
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

    const melodies = this.options.getMelodies?.() ?? this.options.melodies ?? {};
    const soundDesc = describeAlarmSound(alarm.sound, melodies);
    subtextEl.createSpan({
      cls: 'tempo-alarm-sound',
      text: ` • ${soundDesc}`,
    });

    // Exercise note text: at least two lines by default, expandable in place
    if (alarm.note && alarm.note.trim().length > 0) {
      const isExpanded = this.expandedNoteAlarmIds.has(alarm.id);
      const noteEl = infoCol.createDiv({
        cls: `tempo-alarm-note ${isExpanded ? 'is-expanded' : ''}`,
      });
      noteEl.createDiv({ cls: 'tempo-alarm-note-text', text: alarm.note });

      if (alarm.note.length > 80 || alarm.note.includes('\n')) {
        const toggleBtn = noteEl.createEl('button', {
          cls: 'tempo-alarm-note-toggle',
          text: isExpanded ? 'Свернуть' : 'Развернуть',
        });
        toggleBtn.onclick = (e) => {
          e.stopPropagation();
          if (isExpanded) {
            this.expandedNoteAlarmIds.delete(alarm.id);
          } else {
            this.expandedNoteAlarmIds.add(alarm.id);
          }
          this.renderList();
        };
      }
    }

    // Right column: actions
    const actionsCol = rowEl.createDiv({ cls: 'tempo-alarm-actions-col' });

    // Done / Unmark button
    const isDone = status === 'done';
    const doneBtn = actionsCol.createEl('button', {
      cls: `tempo-btn tempo-alarm-done-btn ${isDone ? 'is-done' : ''}`,
      text: isDone ? strings.markUndone : strings.markDone,
    });
    doneBtn.onclick = async () => {
      if (isDone) {
        await this.options.onUnmarkDone?.(alarm, new Date());
      } else {
        // Guard against duplicate marking on the same day
        const doneRecs = this.options.getDoneRecords?.() ?? [];
        const todayK = localDayKey(new Date());
        const alreadyDone = doneRecs.some(
          (r) => r.id === alarm.id && (r.at.startsWith(todayK) || localDayKey(new Date(r.at)) === todayK),
        );
        if (!alreadyDone) {
          await this.options.onMarkDone?.(alarm, new Date());
        }
      }
      this.renderList();
    };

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

    // Toggle switch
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

    // Delete button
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

  onClose(): void {
    if (this.refreshTimer !== null) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.contentEl.empty();
  }
}
