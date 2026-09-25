import { App, Modal, Notice } from 'obsidian';
import {
  BUILTIN_SOUND_PROFILES,
  isFileRef,
  toVaultRelativePath,
  vaultBasePathOf,
  type AlarmDraft,
  type AlarmRepeat,
  type SetupAlarm,
  validateAlarmDraft,
} from './model';
import type { Melody, SoundPlayer } from './sounds';
import { nextRing } from './scheduler';
import { resolveLanguage, t } from './i18n';

export interface EditorModalOptions {
  alarm?: SetupAlarm;
  melodies?: Record<string, Melody>;
  defaultSound?: string;
  volume?: number;
  customSounds?: {
    melodies?: Record<string, Melody>;
    filePath?: string | null;
  };
  previewPlayer?: SoundPlayer;
  readFile?: (path: string) => Promise<ArrayBuffer | null>;
  onSaved?: (alarm: SetupAlarm) => Promise<void> | void;
}

export function createDefaultDraft(): AlarmDraft {
  return {
    label: '',
    time: '09:00',
    repeat: 'daily',
    days: [],
    date: null,
    intervalMinutes: null,
    windowStart: null,
    windowEnd: null,
    note: null,
    sound: 'default',
    enabled: true,
  };
}

export function alarmToDraft(alarm: SetupAlarm): AlarmDraft {
  return {
    label: alarm.label,
    time: alarm.time,
    repeat: alarm.repeat,
    days: [...alarm.days],
    date: alarm.date,
    intervalMinutes: alarm.intervalMinutes,
    windowStart: alarm.windowStart,
    windowEnd: alarm.windowEnd,
    note: alarm.note,
    sound: alarm.sound,
    enabled: alarm.enabled,
  };
}

export function updateAlarms(alarms: SetupAlarm[], saved: SetupAlarm): SetupAlarm[] {
  const idx = alarms.findIndex((a) => a.id === saved.id);
  if (idx >= 0) {
    const next = [...alarms];
    next[idx] = saved;
    return next;
  }
  return [...alarms, saved];
}

const RU_WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export class EditorModal extends Modal {
  private draft: AlarmDraft;

  private existingAlarm?: SetupAlarm;
  private repeatContainerEl!: HTMLElement;
  private previewEl!: HTMLElement;
  private errorEl!: HTMLElement;
  private previewBtnEl?: HTMLElement;
  private soundSelectEl?: HTMLSelectElement;
  private fileInputEl?: HTMLInputElement;
  private isPreviewing = false;
  private fieldInputs: Partial<Record<keyof AlarmDraft, HTMLElement>> = {};

  constructor(app: App, private options: EditorModalOptions = {}) {
    super(app);
    this.existingAlarm = options.alarm;
    this.draft = options.alarm ? alarmToDraft(options.alarm) : createDefaultDraft();
    this.seedDraftForRepeatKind(this.draft.repeat);
  }

  private seedDraftForRepeatKind(repeat: AlarmRepeat): void {
    if (repeat === 'interval') {
      if (this.draft.intervalMinutes === null || this.draft.intervalMinutes <= 0) {
        this.draft.intervalMinutes = 30;
      }
      if (!this.draft.windowStart) {
        this.draft.windowStart = '09:00';
      }
      if (!this.draft.windowEnd) {
        this.draft.windowEnd = '18:00';
      }
    } else if (repeat === 'date') {
      if (!this.draft.date) {
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        this.draft.date = `${y}-${m}-${day}`;
      }
    } else if (repeat === 'days') {
      if (!this.draft.days || this.draft.days.length === 0) {
        this.draft.days = [new Date().getDay()];
      }
    }
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass('tempo-ed-modal');
    contentEl.empty();

    const strings = t();

    const headerEl = contentEl.createDiv({ cls: 'tempo-ed-header' });
    headerEl.createEl('h2', {
      text: this.existingAlarm ? strings.edTitleEdit : strings.edTitleNew,
    });

    const formEl = contentEl.createDiv({ cls: 'tempo-ed-form' });

    // Label field
    const labelField = formEl.createDiv({ cls: 'tempo-ed-field' });
    labelField.createDiv({ cls: 'tempo-ed-label', text: strings.edLabel });
    const labelInput = labelField.createEl('input', {
      type: 'text',
      cls: 'tempo-ed-input',
      value: this.draft.label,
      placeholder: 'Alarm',
    });
    labelInput.oninput = () => {
      this.draft.label = labelInput.value;
      this.clearFieldError('label');
      this.updatePreview();
    };
    this.fieldInputs.label = labelInput;

    // Time field
    const timeField = formEl.createDiv({ cls: 'tempo-ed-field' });
    timeField.createDiv({ cls: 'tempo-ed-label', text: strings.edTime });
    const timeInput = timeField.createEl('input', {
      type: 'time',
      cls: 'tempo-ed-input',
      value: this.draft.time,
    });
    timeInput.oninput = () => {
      this.draft.time = timeInput.value;
      this.clearFieldError('time');
      this.updatePreview();
    };
    this.fieldInputs.time = timeInput;

    // Repeat select
    const repeatField = formEl.createDiv({ cls: 'tempo-ed-field' });
    repeatField.createDiv({ cls: 'tempo-ed-label', text: strings.edRepeat });
    const repeatSelect = repeatField.createEl('select', { cls: 'tempo-ed-input' });
    const repeatOptions: { value: AlarmRepeat; text: string }[] = [
      { value: 'once', text: strings.edRepeatOnce },
      { value: 'daily', text: strings.edRepeatDaily },
      { value: 'days', text: strings.edRepeatDays },
      { value: 'date', text: strings.edRepeatDate },
      { value: 'interval', text: strings.edRepeatInterval },
    ];
    for (const opt of repeatOptions) {
      const optionEl = repeatSelect.createEl('option', { value: opt.value, text: opt.text });
      if (opt.value === this.draft.repeat) {
        optionEl.selected = true;
      }
    }
    repeatSelect.onchange = () => {
      this.draft.repeat = repeatSelect.value as AlarmRepeat;
      this.seedDraftForRepeatKind(this.draft.repeat);
      this.clearAllErrors();
      this.renderRepeatSpecificFields();
      this.updatePreview();
    };
    this.fieldInputs.repeat = repeatSelect;

    // Container for repeat-specific fields (days / date / interval)
    this.repeatContainerEl = formEl.createDiv({ cls: 'tempo-ed-repeat-container' });
    this.renderRepeatSpecificFields();

    // Sound picker section
    const soundField = formEl.createDiv({ cls: 'tempo-ed-field' });
    soundField.createDiv({ cls: 'tempo-ed-label', text: strings.edSound });

    const soundRow = soundField.createDiv({ cls: 'tempo-ed-sound-row' });
    const soundSelect = soundRow.createEl('select', { cls: 'tempo-ed-input tempo-ed-sound-select' }) as HTMLSelectElement;
    this.soundSelectEl = soundSelect;

    this.rebuildSoundSelectOptions();

    soundSelect.onchange = () => {
      this.stopPreview();
      this.draft.sound = soundSelect.value;
      if (this.fileInputEl && !isFileRef(this.draft.sound)) {
        this.fileInputEl.value = '';
      }
      this.clearFieldError('sound');
    };
    this.fieldInputs.sound = soundSelect;

    // Preview button
    const previewBtn = soundRow.createEl('button', {
      type: 'button',
      cls: 'tempo-btn tempo-ed-preview-btn',
      text: strings.soundPreview,
    });
    this.previewBtnEl = previewBtn;
    previewBtn.onclick = async () => {
      await this.togglePreview();
    };

    // Vault audio file row (R06)
    const fileContainer = soundField.createDiv({ cls: 'tempo-ed-file-container' });
    fileContainer.createDiv({ cls: 'tempo-ed-label', text: strings.soundVaultFile });
    const fileRow = fileContainer.createDiv({ cls: 'tempo-ed-file-row' });

    const fileInput = fileRow.createEl('input', {
      type: 'text',
      cls: 'tempo-ed-input tempo-ed-file-input',
      placeholder: 'assets/audio.mp3',
      value: isFileRef(this.draft.sound) ? this.draft.sound : (this.options.customSounds?.filePath || ''),
    }) as HTMLInputElement;
    this.fileInputEl = fileInput;

    fileInput.oninput = () => {
      this.stopPreview();
      const entered = fileInput.value.trim();
      if (entered) {
        // Accept what the user pasted (often an absolute OS path) and keep the
        // vault-relative form, which is what the vault can resolve.
        const normalised = toVaultRelativePath(entered, vaultBasePathOf(this.app.vault.adapter));
        if (normalised !== entered) {
          fileInput.value = normalised;
        }
        this.draft.sound = normalised;
        this.syncSoundSelect();
      } else {
        this.draft.sound = soundSelect.value || 'default';
      }
      this.clearFieldError('sound');
    };

    // Populate vault audio file dropdown if available
    let vaultFiles: { path: string }[] = [];
    try {
      if (this.app?.vault && typeof this.app.vault.getFiles === 'function') {
        const AUDIO_EXTS = /\.(mp3|wav|ogg|m4a|3gp|flac)$/i;
        vaultFiles = this.app.vault.getFiles().filter((f: { path: string }) => AUDIO_EXTS.test(f.path));
      }
    } catch {
      // outside obsidian
    }

    if (vaultFiles.length > 0) {
      const fileSelect = fileRow.createEl('select', { cls: 'tempo-ed-input tempo-ed-file-select' }) as HTMLSelectElement;
      fileSelect.createEl('option', { value: '', text: '— Выбрать из хранилища —' });
      for (const vf of vaultFiles) {
        const opt = fileSelect.createEl('option', { value: vf.path, text: vf.path });
        if (this.draft.sound === vf.path) {
          opt.selected = true;
        }
      }
      fileSelect.onchange = () => {
        if (fileSelect.value) {
          this.stopPreview();
          fileInput.value = fileSelect.value;
          this.draft.sound = fileSelect.value;
          this.syncSoundSelect();
          this.clearFieldError('sound');
        }
      };
    }

    // Note field
    const noteField = formEl.createDiv({ cls: 'tempo-ed-field' });
    noteField.createDiv({ cls: 'tempo-ed-label', text: strings.edNote });
    const noteInput = noteField.createEl('textarea', {
      cls: 'tempo-ed-input',
      text: this.draft.note || '',
    });
    noteInput.rows = 2;
    noteInput.oninput = () => {
      this.draft.note = noteInput.value.trim() ? noteInput.value : null;
    };
    this.fieldInputs.note = noteInput;

    // Enabled checkbox
    const enabledField = formEl.createDiv({ cls: 'tempo-ed-field' });
    const enabledLabel = enabledField.createEl('label', { cls: 'tempo-alarm-toggle-container' });
    const enabledCheck = enabledLabel.createEl('input', {
      type: 'checkbox',
      cls: 'tempo-alarm-toggle',
    });
    enabledCheck.checked = this.draft.enabled;
    enabledCheck.onchange = () => {
      this.draft.enabled = enabledCheck.checked;
      this.updatePreview();
    };
    enabledLabel.createSpan({ text: ` ${strings.edEnabled}` });
    this.fieldInputs.enabled = enabledCheck;

    // Live preview
    this.previewEl = formEl.createDiv({ cls: 'tempo-ed-preview' });
    this.updatePreview();

    // Error message container
    this.errorEl = formEl.createDiv({ cls: 'tempo-ed-error-text' });

    // Buttons
    const actionsEl = formEl.createDiv({ cls: 'tempo-ed-actions' });

    const cancelBtn = actionsEl.createEl('button', {
      cls: 'tempo-btn',
      text: strings.edCancel,
    });
    cancelBtn.onclick = () => {
      this.close();
    };

    const saveBtn = actionsEl.createEl('button', {
      cls: 'tempo-btn tempo-btn-primary',
      text: strings.edSave,
    });
    saveBtn.onclick = async () => {
      await this.handleSave();
    };
  }

  private rebuildSoundSelectOptions(): void {
    if (!this.soundSelectEl) return;
    const soundSelect = this.soundSelectEl;
    soundSelect.empty();
    const strings = t();

    // 1. Default sound option
    const defOpt = soundSelect.createEl('option', {
      value: 'default',
      text: `${strings.edSoundDefault} (${this.options.defaultSound || 'beep'})`,
    });
    if (this.draft.sound === 'default') defOpt.selected = true;

    // 2. Builtin profiles
    for (const profile of BUILTIN_SOUND_PROFILES) {
      const opt = soundSelect.createEl('option', { value: profile, text: profile });
      if (this.draft.sound === profile) opt.selected = true;
    }

    // 3. Custom melodies
    const melodies = (this.options.melodies ?? this.options.customSounds?.melodies ?? {}) as Record<string, Melody>;
    for (const [id, m] of Object.entries(melodies)) {
      const ref = `melody:${id}`;
      const opt = soundSelect.createEl('option', {
        value: ref,
        text: `♪ ${m.name || id}`,
      });
      if (this.draft.sound === ref) opt.selected = true;
    }

    // 4. Custom file or existing custom reference
    const currentSound = this.draft.sound;
    const knownValues = new Set([
      'default',
      ...BUILTIN_SOUND_PROFILES,
      ...Object.keys(melodies).map((k) => `melody:${k}`),
    ]);
    if (currentSound && !knownValues.has(currentSound)) {
      const opt = soundSelect.createEl('option', {
        value: currentSound,
        text: `📁 ${currentSound}`,
      });
      opt.selected = true;
    }
  }

  private syncSoundSelect(): void {
    if (!this.soundSelectEl) return;
    this.rebuildSoundSelectOptions();
    this.soundSelectEl.value = this.draft.sound;
  }

  private async togglePreview(): Promise<void> {
    const strings = t();
    if (this.isPreviewing) {
      this.stopPreview();
      return;
    }

    if (!this.options.previewPlayer) return;

    this.isPreviewing = true;
    if (this.previewBtnEl) {
      this.previewBtnEl.setText(strings.soundStopPreview);
      this.previewBtnEl.addClass('is-playing');
    }

    const melodies = (this.options.melodies ?? this.options.customSounds?.melodies ?? {}) as Record<string, Melody>;

    try {
      const res = await this.options.previewPlayer.playAlarm(this.draft.sound, {
        volume: this.options.volume ?? 0.5,
        defaultSound: this.options.defaultSound ?? 'beep',
        melodies,
        readFile: this.options.readFile,
      });

      if (res.fallback && res.reason) {
        this.errorEl.setText(res.reason);
        try {
          new Notice(res.reason);
        } catch {
          // ignore outside obsidian
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.errorEl.setText(msg);
    }
  }

  private stopPreview(): void {
    if (this.options.previewPlayer) {
      try {
        this.options.previewPlayer.stop();
      } catch {
        // ignore
      }
    }
    this.isPreviewing = false;
    if (this.previewBtnEl) {
      this.previewBtnEl.setText(t().soundPreview);
      this.previewBtnEl.removeClass('is-playing');
    }
  }

  private renderRepeatSpecificFields(): void {
    this.repeatContainerEl.empty();
    const strings = t();
    const isRu = resolveLanguage() === 'ru';
    const dayNames = isRu ? RU_WEEKDAYS : EN_WEEKDAYS;

    if (this.draft.repeat === 'days') {
      const daysField = this.repeatContainerEl.createDiv({ cls: 'tempo-ed-field' });
      daysField.createDiv({ cls: 'tempo-ed-label', text: strings.edDays });
      const daysRow = daysField.createDiv({ cls: 'tempo-ed-days' });

      for (let day = 0; day <= 6; day++) {
        const isActive = this.draft.days.includes(day);
        const dayBtn = daysRow.createEl('button', {
          type: 'button',
          cls: `tempo-ed-day-btn ${isActive ? 'is-active' : ''}`,
          text: dayNames[day],
        });
        dayBtn.onclick = () => {
          if (this.draft.days.includes(day)) {
            this.draft.days = this.draft.days.filter((d) => d !== day);
            dayBtn.removeClass('is-active');
          } else {
            this.draft.days = [...this.draft.days, day].sort((a, b) => a - b);
            dayBtn.addClass('is-active');
          }
          this.clearFieldError('days');
          this.updatePreview();
        };
      }
      this.fieldInputs.days = daysRow;
    } else if (this.draft.repeat === 'date') {
      const dateField = this.repeatContainerEl.createDiv({ cls: 'tempo-ed-field' });
      dateField.createDiv({ cls: 'tempo-ed-label', text: strings.edDate });
      const dateInput = dateField.createEl('input', {
        type: 'date',
        cls: 'tempo-ed-input',
        value: this.draft.date || '',
      });
      dateInput.oninput = () => {
        this.draft.date = dateInput.value || null;
        this.clearFieldError('date');
        this.updatePreview();
      };
      this.fieldInputs.date = dateInput;
    } else if (this.draft.repeat === 'interval') {
      const intervalField = this.repeatContainerEl.createDiv({ cls: 'tempo-ed-field' });
      intervalField.createDiv({ cls: 'tempo-ed-label', text: strings.edInterval });
      const intervalInput = intervalField.createEl('input', {
        type: 'number',
        cls: 'tempo-ed-input',
        value: String(this.draft.intervalMinutes || 30),
      });
      intervalInput.min = '1';
      intervalInput.step = '1';
      intervalInput.oninput = () => {
        const val = Number.parseInt(intervalInput.value, 10);
        this.draft.intervalMinutes = Number.isInteger(val) ? val : null;
        this.clearFieldError('intervalMinutes');
        this.updatePreview();
      };
      this.fieldInputs.intervalMinutes = intervalInput;

      const windowField = this.repeatContainerEl.createDiv({ cls: 'tempo-ed-field' });
      windowField.createDiv({ cls: 'tempo-ed-label', text: strings.edWindow });
      const windowRow = windowField.createDiv({ cls: 'tempo-ed-window-row' });

      const startContainer = windowRow.createDiv({ cls: 'tempo-ed-window-item' });
      startContainer.createSpan({ text: strings.edWindowStart });
      const startInput = startContainer.createEl('input', {
        type: 'time',
        cls: 'tempo-ed-input',
        value: this.draft.windowStart || '09:00',
      });
      startInput.oninput = () => {
        this.draft.windowStart = startInput.value || null;
        this.clearFieldError('windowStart');
        this.updatePreview();
      };
      this.fieldInputs.windowStart = startInput;

      const endContainer = windowRow.createDiv({ cls: 'tempo-ed-window-item' });
      endContainer.createSpan({ text: strings.edWindowEnd });
      const endInput = endContainer.createEl('input', {
        type: 'time',
        cls: 'tempo-ed-input',
        value: this.draft.windowEnd || '18:00',
      });
      endInput.oninput = () => {
        this.draft.windowEnd = endInput.value || null;
        this.clearFieldError('windowEnd');
        this.updatePreview();
      };
      this.fieldInputs.windowEnd = endInput;
    }
  }

  private updatePreview(): void {
    const strings = t();
    if (!this.draft.enabled) {
      this.previewEl.setText(`${strings.edNextRing}: ${strings.edNextRingDisabled}`);
      return;
    }

    const val = validateAlarmDraft(this.draft, this.existingAlarm?.id);
    if (!val.ok) {
      this.previewEl.setText(`${strings.edNextRing}: —`);
      return;
    }

    const ringTime = nextRing(val.alarm, new Date());
    if (ringTime === null) {
      this.previewEl.setText(`${strings.edNextRing}: ${strings.edNextRingNever}`);
      return;
    }

    const date = new Date(ringTime);
    const timeFormatted = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    const dateFormatted = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const diffMs = Math.max(0, ringTime - Date.now());
    const diffMin = Math.floor(diffMs / 60000);
    const hours = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    const countdown = hours > 0 ? strings.inHoursAndMinutes(hours, mins) : strings.inMinutes(mins);

    this.previewEl.setText(`${strings.edNextRing}: ${dateFormatted} ${timeFormatted} (${countdown})`);
  }

  private clearFieldError(field: keyof AlarmDraft): void {
    const el = this.fieldInputs[field];
    if (el) {
      el.removeClass('is-invalid');
    }
    this.errorEl.setText('');
  }

  private clearAllErrors(): void {
    for (const el of Object.values(this.fieldInputs)) {
      if (el) {
        el.removeClass('is-invalid');
      }
    }
    this.errorEl.setText('');
  }

  private markFieldError(field: keyof AlarmDraft, error: string): void {
    this.clearAllErrors();
    const el = this.fieldInputs[field];
    if (el) {
      el.addClass('is-invalid');
      el.focus();
    }
    this.errorEl.setText(error);
  }

  private async handleSave(): Promise<void> {
    const res = validateAlarmDraft(this.draft, this.existingAlarm?.id);
    if (!res.ok) {
      this.markFieldError(res.field, res.error);
      return;
    }

    this.stopPreview();
    if (this.options.onSaved) {
      await this.options.onSaved(res.alarm);
    }
    this.close();
  }

  onClose(): void {
    this.stopPreview();
    this.contentEl.empty();
  }
}
