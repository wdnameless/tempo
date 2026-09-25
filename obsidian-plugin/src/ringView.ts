import { App, Modal } from 'obsidian';
import type { SetupAlarm } from './model';
import { SoundPlayer } from './sounds';
import { t } from './i18n';

export interface RingViewOptions {
  onDone: (alarm: SetupAlarm) => Promise<void> | void;
  onDismiss?: () => void;
  soundPlayer: SoundPlayer;
  volume: number;
  defaultSound: string;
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

    // Start playing alarm audio immediately
    this.options.soundPlayer.play(
      this.alarm.sound,
      this.options.volume,
      this.options.defaultSound,
    );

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
