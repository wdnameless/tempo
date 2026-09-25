import { App, Modal, Notice } from 'obsidian';
import type { SetupAlarm } from './model';
import { SoundPlayer, type Melody } from './sounds';
import { t } from './i18n';

export interface RingViewOptions {
  onDone: (alarm: SetupAlarm) => Promise<void> | void;
  onDismiss?: () => void;
  onSnooze?: (minutes: number) => void;
  soundPlayer: SoundPlayer;
  volume: number;
  defaultSound: string;
  /** User melodies available for `melody:<id>` references. */
  melodies?: Record<string, Melody>;
  /** Reads a vault audio file; null when it is absent. */
  readFile?: (path: string) => Promise<ArrayBuffer | null>;
}

export class RingModal extends Modal {
  private isMuted = false;
  private isHandled = false;

  constructor(
    app: App,
    private alarm: SetupAlarm,
    private options: RingViewOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    modalEl.addClass('tempo-ring-modal');

    // The player owns the three kinds of sound (built-in profile, user melody,
    // vault file) and resolves them from the stored string, so this view stays
    // unaware of them and only reports a fallback when one happens.
    void this.options.soundPlayer
      .playAlarm(this.alarm.sound, {
        volume: this.options.volume,
        defaultSound: this.options.defaultSound,
        melodies: this.options.melodies ?? {},
        readFile: this.options.readFile,
      })
      .then((result) => {
        if (result.fallback && result.reason) {
          new Notice(result.reason);
        }
      });

    const strings = t();

    contentEl.empty();
    contentEl.addClass('tempo-ring-content');

    // Header: Time & Label
    const headerEl = contentEl.createDiv({ cls: 'tempo-ring-header' });
    headerEl.createEl('div', { cls: 'tempo-ring-time', text: this.alarm.time });
    headerEl.createEl('h2', { cls: 'tempo-ring-label', text: this.alarm.label });

    // Note section: full text, never truncated
    const noteEl = contentEl.createDiv({ cls: 'tempo-ring-note' });
    if (this.alarm.note && this.alarm.note.trim()) {
      noteEl.createEl('div', { cls: 'tempo-ring-note-text', text: this.alarm.note });
    } else {
      noteEl.createEl('div', { cls: 'tempo-ring-note-empty', text: strings.noNote });
    }

    // Actions
    const actionsEl = contentEl.createDiv({ cls: 'tempo-ring-actions' });

    // Mute button
    const muteBtn = actionsEl.createEl('button', {
      cls: 'tempo-ring-mute-btn',
      text: strings.mute,
    });
    muteBtn.onclick = () => {
      this.isMuted = !this.isMuted;
      if (this.isMuted) {
        this.options.soundPlayer.stop();
        muteBtn.setText(strings.muted);
        muteBtn.addClass('is-muted');
      } else {
        this.options.soundPlayer.play(
          this.alarm.sound,
          this.options.volume,
          this.options.defaultSound,
        );
        muteBtn.setText(strings.mute);
        muteBtn.removeClass('is-muted');
      }
    };

    // Snooze presets (+5, +10, +15, +30) beside mute
    const snoozeGroup = actionsEl.createDiv({ cls: 'tempo-snooze-group' });
    const snoozePresets = [5, 10, 15, 30];
    for (const mins of snoozePresets) {
      const snoozeBtn = snoozeGroup.createEl('button', {
        cls: 'tempo-btn tempo-snooze-btn',
        text: `+${mins}`,
      });
      snoozeBtn.title = `${strings.snoozeBtn} +${mins}`;
      snoozeBtn.onclick = () => {
        this.options.soundPlayer.stop();
        this.isHandled = true;
        this.options.onSnooze?.(mins);
        this.close();
      };
    }

    // Done checkbox / button (records exactly one completion)
    const doneContainer = actionsEl.createDiv({ cls: 'tempo-ring-done-container' });
    const doneCheckbox = doneContainer.createEl('input', {
      type: 'checkbox',
      cls: 'tempo-ring-done-checkbox',
    });
    doneCheckbox.id = 'tempo-ring-done-check';
    const doneLabel = doneContainer.createEl('label', {
      cls: 'tempo-ring-done-label',
      text: strings.done,
    });
    doneLabel.htmlFor = 'tempo-ring-done-check';

    const triggerDone = async () => {
      if (this.isHandled) return;
      this.isHandled = true;
      this.options.soundPlayer.stop();
      try {
        await this.options.onDone(this.alarm);
      } finally {
        this.close();
      }
    };

    doneCheckbox.onchange = () => {
      if (doneCheckbox.checked) {
        triggerDone();
      }
    };

    // Also support Done button for quick touch / click
    const doneBtn = actionsEl.createEl('button', {
      cls: 'tempo-ring-done-btn mod-cta',
      text: strings.done,
    });
    doneBtn.onclick = () => {
      doneCheckbox.checked = true;
      triggerDone();
    };

    // Dismiss button
    const dismissBtn = actionsEl.createEl('button', {
      cls: 'tempo-ring-dismiss-btn',
      text: strings.dismiss,
    });
    dismissBtn.onclick = () => {
      this.options.soundPlayer.stop();
      if (this.options.onDismiss) {
        this.options.onDismiss();
      }
      this.close();
    };
  }

  onClose(): void {
    this.options.soundPlayer.stop();
    this.contentEl.empty();
  }
}
