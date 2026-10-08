import { App, Modal } from 'obsidian';
import type { SetupAlarm } from './model';
import {
  draftsToAlarms,
  parseLocalAlarms,
  type IntakeDraft,
  type IntakePlan,
} from './aiIntake';
import { t } from './i18n';

export interface IntakeCallbacks {
  parseWithModel: (text: string) => Promise<IntakePlan>;
  onCreate: (alarms: SetupAlarm[]) => Promise<number>;
  hasKey: () => boolean;
}

export class IntakeModal extends Modal {
  private inputText = '';
  private drafts: IntakeDraft[] | null = null;
  private isCompiling = false;
  private isApplying = false;
  private error: string | null = null;

  constructor(
    app: App,
    private cb: IntakeCallbacks,
    private defaultSound: string,
  ) {
    super(app);
  }

  onOpen(): void {
    const { modalEl, contentEl } = this;
    modalEl.addClass('tempo-intake-modal');
    contentEl.empty();
    contentEl.addClass('tempo-intake-content');

    if (!modalEl.querySelector('.modal-close-button')) {
      const closeBtn = modalEl.createDiv({ cls: 'modal-close-button' });
      closeBtn.onclick = () => {
        this.close();
      };
    }

    this.render();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const strings = t();

    const headerEl = contentEl.createDiv({ cls: 'tempo-intake-header' });
    headerEl.createEl('h2', { text: strings.intakeModalTitle });

    if (!this.cb.hasKey()) {
      headerEl.createDiv({
        cls: 'tempo-intake-badge tempo-badge-offline',
        text: strings.intakeOfflineBadge,
      });
    }

    if (this.error) {
      const errEl = contentEl.createDiv({ cls: 'tempo-intake-error' });
      errEl.createSpan({ text: this.error });
    }

    const inputWrap = contentEl.createDiv({ cls: 'tempo-intake-input-wrap' });
    const textarea = inputWrap.createEl('textarea', {
      cls: 'tempo-intake-textarea',
      placeholder: strings.intakeTextPlaceholder,
    });
    textarea.value = this.inputText;
    textarea.disabled = this.isCompiling || this.isApplying || (this.drafts !== null && this.drafts.length > 0);
    textarea.oninput = () => {
      this.inputText = textarea.value;
    };

    if (this.drafts === null || this.drafts.length === 0) {
      const actionsEl = contentEl.createDiv({ cls: 'tempo-intake-actions' });

      const parseBtn = actionsEl.createEl('button', {
        cls: 'tempo-btn tempo-btn-primary tempo-intake-parse-btn',
        text: this.isCompiling ? strings.intakeParsing : strings.intakeParseBtn,
      });
      parseBtn.disabled = this.isCompiling;
      parseBtn.onclick = async () => {
        await this.handleParse();
      };

      const cancelBtn = actionsEl.createEl('button', {
        cls: 'tempo-btn',
        text: strings.cancelBtn,
      });
      cancelBtn.onclick = () => {
        this.close();
      };
      return;
    }

    const previewSection = contentEl.createDiv({ cls: 'tempo-intake-preview-section' });
    previewSection.createEl('h3', {
      cls: 'tempo-intake-preview-title',
      text: strings.intakePreviewHeader(this.drafts.length),
    });

    const listEl = previewSection.createDiv({ cls: 'tempo-intake-preview-list' });
    for (let i = 0; i < this.drafts.length; i++) {
      const draft = this.drafts[i];
      const cardEl = listEl.createDiv({ cls: 'tempo-intake-draft-card' });

      const topRow = cardEl.createDiv({ cls: 'tempo-intake-draft-row' });

      const timeInput = topRow.createEl('input', {
        cls: 'tempo-intake-draft-time',
        placeholder: 'HH:MM',
      });
      timeInput.value = draft.time;
      timeInput.onchange = () => {
        draft.time = timeInput.value.trim();
      };

      const labelInput = topRow.createEl('input', {
        cls: 'tempo-intake-draft-label',
        placeholder: 'Alarm',
      });
      labelInput.value = draft.label;
      labelInput.onchange = () => {
        draft.label = labelInput.value.trim();
      };

      const delBtn = topRow.createEl('button', {
        cls: 'tempo-btn tempo-intake-draft-delete',
        text: strings.intakeDeleteDraft,
      });
      delBtn.onclick = () => {
        if (this.drafts) {
          this.drafts.splice(i, 1);
          if (this.drafts.length === 0) {
            this.drafts = null;
          }
          this.render();
        }
      };

      const metaRow = cardEl.createDiv({ cls: 'tempo-intake-draft-meta' });
      let repeatDesc: string = strings.repeatOnce;
      if (draft.repeat === 'daily') {
        repeatDesc = strings.repeatDaily;
      } else if (draft.repeat === 'days') {
        const dayNames = [strings.sun, strings.mon, strings.tue, strings.wed, strings.thu, strings.fri, strings.sat];
        const activeDays = draft.days.map((d) => dayNames[d] ?? String(d)).join(', ');
        repeatDesc = `${strings.repeatDays}: ${activeDays || '—'}`;
      } else if (draft.repeat === 'interval') {
        const step = draft.intervalMinutes || 60;
        const wStart = draft.windowStart || '09:00';
        const wEnd = draft.windowEnd || '21:00';
        repeatDesc = `${strings.repeatInterval} (${step} мин, ${wStart}–${wEnd})`;
      } else if (draft.repeat === 'date') {
        repeatDesc = `${strings.repeatDate}: ${draft.date || '—'}`;
      }
      metaRow.createSpan({ cls: 'tempo-intake-draft-repeat', text: repeatDesc });
    }

    const previewActions = contentEl.createDiv({ cls: 'tempo-intake-actions' });
    const createBtn = previewActions.createEl('button', {
      cls: 'tempo-btn tempo-btn-primary tempo-intake-create-btn',
      text: strings.intakeCreateBtn(this.drafts.length),
    });
    createBtn.disabled = this.isApplying;
    createBtn.onclick = async () => {
      await this.handleCreate();
    };

    const cancelPreviewBtn = previewActions.createEl('button', {
      cls: 'tempo-btn tempo-intake-cancel-btn',
      text: strings.intakeCancelBtn,
    });
    cancelPreviewBtn.onclick = () => {
      this.drafts = null;
      this.error = null;
      this.render();
    };
  }

  private async handleParse(): Promise<void> {
    const trimmed = this.inputText.trim();
    if (!trimmed) {
      this.error = t().intakeEmptyInput;
      this.render();
      return;
    }

    this.isCompiling = true;
    this.error = null;
    this.drafts = null;
    this.render();

    try {
      if (this.cb.hasKey()) {
        const plan = await this.cb.parseWithModel(trimmed);
        if (plan.ok) {
          if (plan.drafts.length === 0) {
            this.error = plan.explanation || t().intakeNoAlarmsFound;
          } else {
            this.drafts = plan.drafts;
          }
        } else {
          this.error = plan.error;
        }
      } else {
        const local = parseLocalAlarms(trimmed);
        if (local.length > 0) {
          this.drafts = local;
        } else {
          this.error = t().intakeNoAlarmsFound;
        }
      }
    } catch (err: unknown) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.isCompiling = false;
      this.render();
    }
  }

  private async handleCreate(): Promise<void> {
    if (!this.drafts || this.drafts.length === 0) return;

    const alarms = draftsToAlarms(this.drafts, this.defaultSound);
    if (alarms.length === 0) {
      this.error = t().intakeNoValidAlarms;
      this.render();
      return;
    }

    this.isApplying = true;
    this.error = null;
    this.render();

    try {
      await this.cb.onCreate(alarms);
      this.close();
    } catch (err: unknown) {
      this.error = err instanceof Error ? err.message : String(err);
      this.isApplying = false;
      this.render();
    }
  }
}
