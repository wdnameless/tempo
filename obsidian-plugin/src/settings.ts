import type { App, Plugin } from 'obsidian';
import { Modal, Notice, PluginSettingTab, Setting, TFile } from 'obsidian';
import type { SetupAlarm } from './model';
import { BUILTIN_SOUND_PROFILES, toVaultRelativePath, vaultBasePathOf } from './model';
import type { PomodoroSavedState } from './pomodoro';
import { t, resolveLanguage, type I18nStrings } from './i18n';
import type { Melody, MelodyNote } from './sounds';
import { SoundPlayer } from './sounds';
import type { StatsData } from './stats';
import { EMPTY_STATS, normalizeStats } from './stats';
import { StatsView } from './statsView';

export interface CustomSounds {
  melodies: Record<string, Melody>; // id → мелодия
  filePath: string | null; // последний выбранный файл (для быстрого выбора)
}

export const DEFAULT_CUSTOM_SOUNDS: CustomSounds = {
  melodies: {},
  filePath: null,
};

export function normalizeCustomSounds(raw?: Partial<CustomSounds> | null): CustomSounds {
  if (!raw || typeof raw !== 'object') {
    return { melodies: {}, filePath: null };
  }
  return {
    melodies: raw.melodies && typeof raw.melodies === 'object' ? raw.melodies : {},
    filePath: typeof raw.filePath === 'string' ? raw.filePath : null,
  };
}

export type SettingsTabId = 'timings' | 'audio' | 'journal' | 'stats' | 'customSounds';

export interface UiPrefs {
  settingsTab?: SettingsTabId;
  collapsedGroups?: string[];
  /** Size chosen by dragging the widget; absent means the default size. */
  widgetSize?: { width: number; height: number };
}

export interface TempoCompanionSettings {
  focusMin: number;
  shortRestMin: number;
  longRestMin: number;
  longBreakEvery: number;
  autoStart: boolean;

  defaultAlarmSound: string;
  alarmVolume: number;

  journalFolder: string;
  journalEnabled: boolean;

  alarms: SetupAlarm[];
  lastClosedAt: number;
  lastImportedAt: string | null;
  lastImportedCount: number;

  pomodoroState?: PomodoroSavedState;

  stats: StatsData;
  customSounds: CustomSounds;
  ui?: UiPrefs;
  scheduleEnabled?: boolean;
}

export const DEFAULT_SETTINGS: TempoCompanionSettings = {
  focusMin: 50,
  shortRestMin: 10,
  longRestMin: 20,
  longBreakEvery: 4,
  autoStart: false,

  defaultAlarmSound: 'beep',
  alarmVolume: 0.15,

  journalFolder: 'Journal/Tempo',
  journalEnabled: true,

  alarms: [],
  lastClosedAt: 0,
  lastImportedAt: null,
  lastImportedCount: 0,

  stats: EMPTY_STATS,
  customSounds: {
    melodies: {},
    filePath: null,
  },
  ui: {
    settingsTab: 'timings',
    collapsedGroups: [],
  },
  scheduleEnabled: true,
};

/**
 * Repairs the persisted UI preferences.
 *
 * Every field is carried through explicitly and unknown ones are preserved by spreading
 * the input first: an earlier version rebuilt this object from a fixed pair of fields, so
 * any other preference (the widget size) vanished on the next load and the user's chosen
 * size was lost at every restart.
 */
export function normalizeUiPrefs(raw?: Partial<UiPrefs> | null): UiPrefs {
  const result: UiPrefs = {
    settingsTab: raw?.settingsTab || 'timings',
    collapsedGroups: Array.isArray(raw?.collapsedGroups) ? [...raw.collapsedGroups] : [],
  };
  // Only a size with both numbers is accepted: spreading the input through would let a
  // half-written `{ width }` reach the widget and produce a broken one.
  const size = raw?.widgetSize;
  if (
    size &&
    typeof size.width === 'number' &&
    typeof size.height === 'number'
  ) {
    result.widgetSize = { width: size.width, height: size.height };
  }
  return result;
}

export function normalizeSettings(
  loaded?: Partial<TempoCompanionSettings> | null,
): TempoCompanionSettings {
  const merged = Object.assign({}, DEFAULT_SETTINGS, loaded);
  merged.stats = normalizeStats(merged.stats);
  merged.customSounds = normalizeCustomSounds(merged.customSounds);
  merged.ui = normalizeUiPrefs(merged.ui);
  merged.scheduleEnabled = typeof loaded?.scheduleEnabled === 'boolean' ? loaded.scheduleEnabled : true;
  return merged;
}

export interface TempoPluginAccess {
  settings: TempoCompanionSettings;
  saveSettings(): Promise<void>;
  triggerImport(): Promise<void>;
  triggerExport(): Promise<void>;
  onSettingsChanged?(): void;
  onCreateAlarm?(): void;
  onOpenStats?(): void;
  onExport?(): Promise<void> | void;
  onImport?(): Promise<void> | void;
}

export function describeCycle(
  focus: number,
  short: number,
  long: number,
  every: number,
  locale: 'ru' | 'en' = 'ru',
): string {
  if (locale === 'en') {
    return `focus ${focus} → rest ${short}, long ${long} after every ${every}`;
  }
  return `фокус ${focus} → отдых ${short}, длинный ${long} после ${every}-го`;
}

export class MelodyEditorModal extends Modal {
  private name: string;
  private cadence: number;
  private notes: MelodyNote[];
  private player = new SoundPlayer();

  constructor(
    app: App,
    private existingMelody: Melody | null,
    private onSave: (melody: Melody) => Promise<void> | void,
  ) {
    super(app);
    this.name = existingMelody?.name || '';
    this.cadence = existingMelody?.cadence || 3.0;
    this.notes = existingMelody?.notes
      ? existingMelody.notes.map((n) => ({ ...n }))
      : [
          { freq: 440, durationSecs: 0.3 },
          { freq: 660, durationSecs: 0.3 },
        ];
  }

  onOpen(): void {
    const { modalEl } = this;
    modalEl.addClass('tempo-sound-modal');
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const strings = t();

    contentEl.createEl('h3', {
      text: this.existingMelody ? strings.soundMelodyName : strings.soundMelodyNew,
    });

    new Setting(contentEl).setName(strings.soundMelodyName).addText((text) =>
      text
        .setPlaceholder('My Melody')
        .setValue(this.name)
        .onChange((val) => {
          this.name = val.trim();
        }),
    );

    new Setting(contentEl)
      .setName(strings.soundCadence)
      .setDesc('0.5 – 30.0 сек')
      .addText((text) =>
        text
          .setPlaceholder('3.0')
          .setValue(String(this.cadence))
          .onChange((val) => {
            const num = parseFloat(val);
            if (!Number.isNaN(num) && num >= 0.5 && num <= 30) {
              this.cadence = num;
            }
          }),
      );

    const notesHeader = contentEl.createDiv({ cls: 'tempo-sound-notes-header' });
    notesHeader.createEl('h4', { text: strings.soundNoteCount(this.notes.length) });

    const notesContainer = contentEl.createDiv({ cls: 'tempo-sound-notes-container' });
    this.notes.forEach((note, idx) => {
      const row = notesContainer.createDiv({ cls: 'tempo-sound-note-row' });

      const freqInput = row.createEl('input', {
        type: 'number',
        cls: 'tempo-sound-note-input',
        value: String(note.freq),
      });
      freqInput.placeholder = strings.soundFreq;
      freqInput.onchange = () => {
        const val = parseFloat(freqInput.value);
        if (!Number.isNaN(val)) {
          note.freq = Math.max(40, Math.min(8000, val));
        }
      };

      const durInput = row.createEl('input', {
        type: 'number',
        cls: 'tempo-sound-note-input',
        value: String(note.durationSecs),
      });
      durInput.placeholder = strings.soundDuration;
      durInput.step = '0.05';
      durInput.onchange = () => {
        const val = parseFloat(durInput.value);
        if (!Number.isNaN(val)) {
          note.durationSecs = Math.max(0.05, Math.min(5, val));
        }
      };

      const delBtn = row.createEl('button', {
        text: '✕',
        cls: 'tempo-btn',
      });
      delBtn.onclick = () => {
        this.notes.splice(idx, 1);
        this.render();
      };
    });

    const addBtn = contentEl.createEl('button', {
      text: strings.soundAddNote,
      cls: 'tempo-btn',
    });
    addBtn.onclick = () => {
      this.notes.push({ freq: 523.25, durationSecs: 0.3 });
      this.render();
    };

    const actions = contentEl.createDiv({ cls: 'tempo-sound-modal-buttons' });

    let isPreviewing = false;
    const previewBtn = actions.createEl('button', {
      text: strings.soundPreview,
      cls: 'tempo-btn',
    });
    previewBtn.onclick = async () => {
      if (isPreviewing) {
        this.player.stop();
        isPreviewing = false;
        previewBtn.setText(strings.soundPreview);
      } else {
        if (this.notes.length === 0) {
          new Notice(strings.soundNoNotes);
          return;
        }
        isPreviewing = true;
        previewBtn.setText(strings.soundStopPreview);
        const melody: Melody = {
          id: this.existingMelody?.id || 'temp',
          name: this.name || 'Preview',
          notes: this.notes,
          cadence: this.cadence,
        };
        await this.player.playSource({ kind: 'melody', melody }, 0.5);
      }
    };

    const saveBtn = actions.createEl('button', {
      text: strings.confirmBtn,
      cls: 'tempo-btn tempo-btn-primary',
    });
    saveBtn.onclick = async () => {
      if (this.notes.length === 0) {
        new Notice(strings.soundNoNotes);
        return;
      }
      this.player.stop();
      const id = this.existingMelody?.id || `m_${Date.now()}`;
      const melody: Melody = {
        id,
        name: this.name.trim() || `Melody ${id.slice(-4)}`,
        notes: this.notes,
        cadence: this.cadence,
      };
      await this.onSave(melody);
      this.close();
    };

    const cancelBtn = actions.createEl('button', {
      text: strings.cancelBtn,
      cls: 'tempo-btn',
    });
    cancelBtn.onclick = () => {
      this.player.stop();
      this.close();
    };
  }

  onClose(): void {
    this.player.stop();
    this.contentEl.empty();
  }
}

export class TempoSettingTab extends PluginSettingTab {
  private soundPlayer = new SoundPlayer();

  constructor(
    app: App,
    private plugin: TempoPluginAccess,
  ) {
    // SAFETY: plugin implements Plugin at runtime when instantiated in main.ts
    super(app, plugin as unknown as Plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const strings = t();

    this.plugin.settings.stats = normalizeStats(this.plugin.settings.stats);
    this.plugin.settings.customSounds = normalizeCustomSounds(this.plugin.settings.customSounds);

    containerEl.createEl('h2', { text: strings.settingsTitle });

    // Actions row visible on every tab
    const actionsEl = containerEl.createDiv({ cls: 'tempo-set-actions' });

    const createAlarmBtn = actionsEl.createEl('button', {
      cls: 'tempo-btn tempo-set-action-btn tempo-set-create-btn',
      text: strings.setActionCreate,
    });
    createAlarmBtn.onclick = () => {
      this.plugin.onCreateAlarm?.();
    };

    const openStatsBtn = actionsEl.createEl('button', {
      cls: 'tempo-btn tempo-set-action-btn tempo-set-stats-btn',
      text: strings.setActionStats,
    });
    openStatsBtn.onclick = () => {
      if (this.plugin.onOpenStats) {
        this.plugin.onOpenStats();
      } else {
        new StatsView(this.app, {
          stats: this.plugin.settings.stats,
          locale: resolveLanguage(),
        }).open();
      }
    };

    const exportBtn = actionsEl.createEl('button', {
      cls: 'tempo-btn tempo-set-action-btn tempo-set-export-btn',
      text: strings.setActionExport,
    });
    exportBtn.onclick = async () => {
      if (this.plugin.onExport) {
        await this.plugin.onExport();
      } else {
        await this.plugin.triggerExport();
      }
    };

    const importBtn = actionsEl.createEl('button', {
      cls: 'tempo-btn tempo-set-action-btn tempo-set-import-btn',
      text: strings.setActionImport,
    });
    importBtn.onclick = async () => {
      if (this.plugin.onImport) {
        await this.plugin.onImport();
      } else {
        await this.plugin.triggerImport();
      }
      this.display();
    };

    const importInfo = this.plugin.settings.lastImportedAt
      ? strings.lastImport(
          this.plugin.settings.lastImportedAt,
          this.plugin.settings.lastImportedCount,
        )
      : strings.neverImported;

    actionsEl.createDiv({
      cls: 'tempo-settings-last-import',
      text: importInfo,
    });

    // Tabs navigation strip
    const tabsEl = containerEl.createDiv({ cls: 'tempo-set-tabs' });
    const tabList: { id: SettingsTabId; label: string }[] = [
      { id: 'timings', label: strings.setTabTimings },
      { id: 'audio', label: strings.setTabAudio },
      { id: 'journal', label: strings.setTabJournal },
      { id: 'stats', label: strings.setTabStats },
      { id: 'customSounds', label: strings.setTabCustomSounds },
    ];

    const activeTab: SettingsTabId = this.plugin.settings.ui?.settingsTab || 'timings';

    for (const tab of tabList) {
      const tabBtn = tabsEl.createEl('button', {
        cls: `tempo-set-tab-btn tempo-set-tab-${tab.id}${activeTab === tab.id ? ' is-active' : ''}`,
        text: tab.label,
      });
      tabBtn.onclick = async () => {
        this.plugin.settings.ui = this.plugin.settings.ui || {};
        this.plugin.settings.ui.settingsTab = tab.id;
        await this.plugin.saveSettings();
        this.display();
      };
    }

    // Active tab content container
    const tabContentEl = containerEl.createDiv({ cls: 'tempo-set-tab-content' });
    switch (activeTab) {
      case 'timings':
        this.renderTimings(tabContentEl, strings);
        break;
      case 'audio':
        this.renderAudio(tabContentEl, strings);
        break;
      case 'journal':
        this.renderJournal(tabContentEl, strings);
        break;
      case 'stats':
        this.renderStats(tabContentEl, strings);
        break;
      case 'customSounds':
        this.renderCustomSounds(tabContentEl, strings);
        break;
      default:
        this.renderTimings(tabContentEl, strings);
        break;
    }
  }

  private renderTimings(containerEl: HTMLElement, strings: I18nStrings): void {
    containerEl.createEl('h3', { text: strings.secTimings });

    const hintEl = containerEl.createDiv({ cls: 'tempo-set-hint' });
    const updateHint = () => {
      hintEl.setText(
        describeCycle(
          this.plugin.settings.focusMin,
          this.plugin.settings.shortRestMin,
          this.plugin.settings.longRestMin,
          this.plugin.settings.longBreakEvery,
          resolveLanguage(),
        ),
      );
    };
    updateHint();

    new Setting(containerEl)
      .setName(strings.focusMin)
      .setDesc('10 – 120 мин')
      .addText((text) =>
        text
          .setPlaceholder('50')
          .setValue(String(this.plugin.settings.focusMin))
          .onChange(async (val) => {
            const num = Number(val);
            if (!Number.isNaN(num) && num >= 10 && num <= 120) {
              this.plugin.settings.focusMin = num;
              updateHint();
              await this.plugin.saveSettings();
              this.plugin.onSettingsChanged?.();
            }
          }),
      );

    new Setting(containerEl)
      .setName(strings.shortRestMin)
      .setDesc('1 – 30 мин')
      .addText((text) =>
        text
          .setPlaceholder('10')
          .setValue(String(this.plugin.settings.shortRestMin))
          .onChange(async (val) => {
            const num = Number(val);
            if (!Number.isNaN(num) && num >= 1 && num <= 30) {
              this.plugin.settings.shortRestMin = num;
              updateHint();
              await this.plugin.saveSettings();
              this.plugin.onSettingsChanged?.();
            }
          }),
      );

    new Setting(containerEl)
      .setName(strings.longRestMin)
      .setDesc('5 – 60 мин')
      .addText((text) =>
        text
          .setPlaceholder('20')
          .setValue(String(this.plugin.settings.longRestMin))
          .onChange(async (val) => {
            const num = Number(val);
            if (!Number.isNaN(num) && num >= 5 && num <= 60) {
              this.plugin.settings.longRestMin = num;
              updateHint();
              await this.plugin.saveSettings();
              this.plugin.onSettingsChanged?.();
            }
          }),
      );

    new Setting(containerEl)
      .setName(strings.longBreakEvery)
      .setDesc('1 – 12 циклов')
      .addText((text) =>
        text
          .setPlaceholder('4')
          .setValue(String(this.plugin.settings.longBreakEvery))
          .onChange(async (val) => {
            const num = Number(val);
            if (!Number.isNaN(num) && num >= 1 && num <= 12) {
              this.plugin.settings.longBreakEvery = num;
              updateHint();
              await this.plugin.saveSettings();
              this.plugin.onSettingsChanged?.();
            }
          }),
      );

    new Setting(containerEl).setName(strings.autoStart).addToggle((toggle) =>
      toggle.setValue(this.plugin.settings.autoStart).onChange(async (val) => {
        this.plugin.settings.autoStart = val;
        await this.plugin.saveSettings();
        this.plugin.onSettingsChanged?.();
      }),
    );
  }

  private renderAudio(containerEl: HTMLElement, strings: I18nStrings): void {
    containerEl.createEl('h3', { text: strings.secAudio });

    new Setting(containerEl).setName(strings.defaultSound).addDropdown((dropdown) => {
      for (const p of BUILTIN_SOUND_PROFILES) {
        dropdown.addOption(p, p);
      }
      dropdown.setValue(this.plugin.settings.defaultAlarmSound);
      dropdown.onChange(async (val) => {
        this.plugin.settings.defaultAlarmSound = val;
        await this.plugin.saveSettings();
      });
    });

    new Setting(containerEl)
      .setName(strings.alarmVolume)
      .setDesc('0 – 100%')
      .addSlider((slider) =>
        slider
          .setLimits(0, 100, 5)
          .setValue(Math.round(this.plugin.settings.alarmVolume * 100))
          .onChange(async (val) => {
            this.plugin.settings.alarmVolume = val / 100;
            await this.plugin.saveSettings();
          }),
      );
  }

  private renderJournal(containerEl: HTMLElement, strings: I18nStrings): void {
    containerEl.createEl('h3', { text: strings.secJournal });

    new Setting(containerEl).setName(strings.journalEnabled).addToggle((toggle) =>
      toggle.setValue(this.plugin.settings.journalEnabled).onChange(async (val) => {
        this.plugin.settings.journalEnabled = val;
        await this.plugin.saveSettings();
      }),
    );

    new Setting(containerEl)
      .setName(strings.journalFolder)
      .setDesc(strings.journalFolderDesc)
      .addText((text) =>
        text
          .setPlaceholder('Journal/Tempo')
          .setValue(this.plugin.settings.journalFolder)
          .onChange(async (val) => {
            this.plugin.settings.journalFolder = val.trim() || 'Journal/Tempo';
            await this.plugin.saveSettings();
          }),
      );
  }

  private renderStats(containerEl: HTMLElement, strings: I18nStrings): void {
    containerEl.createEl('h3', { text: strings.statsTitle });

    new Setting(containerEl).setName(strings.statsOpen).addButton((btn) =>
      btn
        .setButtonText(strings.statsOpen)
        .setCta()
        .onClick(() => {
          new StatsView(this.app, {
            stats: this.plugin.settings.stats,
            locale: resolveLanguage(),
          }).open();
        }),
    );

    new Setting(containerEl)
      .setName(strings.statsRetention)
      .setDesc(strings.statsRetentionDesc)
      .addText((text) =>
        text
          .setPlaceholder('400')
          .setValue(String(this.plugin.settings.stats.retentionDays || 400))
          .onChange(async (val) => {
            const num = parseInt(val, 10);
            if (!Number.isNaN(num) && num > 0) {
              this.plugin.settings.stats.retentionDays = num;
              await this.plugin.saveSettings();
            }
          }),
      );
  }

  private renderCustomSounds(containerEl: HTMLElement, strings: I18nStrings): void {
    containerEl.createEl('h3', { text: strings.soundSecCustom });

    new Setting(containerEl)
      .setName(strings.soundVaultFile)
      .setDesc(strings.soundVaultFileDesc)
      .addText((text) =>
        text
          .setPlaceholder('audio/alarm.mp3')
          .setValue(this.plugin.settings.customSounds.filePath || '')
          .onChange(async (val) => {
            const normalised = toVaultRelativePath(val, vaultBasePathOf(this.app.vault.adapter)) || null;
            this.plugin.settings.customSounds.filePath = normalised;
            await this.plugin.saveSettings();
          }),
      )
      .addButton((btn) => {
        let isPlaying = false;
        btn.setButtonText(strings.soundPreview).onClick(async () => {
          if (isPlaying) {
            this.soundPlayer.stop();
            isPlaying = false;
            btn.setButtonText(strings.soundPreview);
          } else {
            const filePath = (this.plugin.settings.customSounds.filePath || '').trim();
            if (!filePath) {
              new Notice(strings.soundFileMissing);
              return;
            }
            const resolved = toVaultRelativePath(filePath, vaultBasePathOf(this.app.vault.adapter));
            const file = resolved ? this.app.vault.getAbstractFileByPath(resolved) : null;
            if (!(file instanceof TFile)) {
              new Notice(strings.soundFileMissingHint(filePath));
              return;
            }
            try {
              const data = await this.app.vault.readBinary(file);
              const ext = file.extension || 'mp3';
              isPlaying = true;
              btn.setButtonText(strings.soundStopPreview);
              await this.soundPlayer.playSource(
                { kind: 'file', data, ext },
                this.plugin.settings.alarmVolume,
              );
            } catch (err) {
              new Notice(`${strings.soundFileMissing}: ${String(err)}`);
            }
          }
        });
      });

    const melodies = Object.values(this.plugin.settings.customSounds.melodies || {});
    if (melodies.length > 0) {
      const listEl = containerEl.createDiv({ cls: 'tempo-sound-list' });
      for (const m of melodies) {
        const itemEl = listEl.createDiv({ cls: 'tempo-sound-item' });
        const info = itemEl.createDiv({ cls: 'tempo-sound-item-info' });
        info.createDiv({ cls: 'tempo-sound-item-name', text: m.name });
        info.createDiv({
          cls: 'tempo-sound-item-meta',
          text: `${strings.soundNoteCount(m.notes.length)} · ${m.cadence}s`,
        });

        const actions = itemEl.createDiv({ cls: 'tempo-sound-item-actions' });
        let isMelodyPlaying = false;
        const playBtn = actions.createEl('button', {
          text: strings.soundPreview,
          cls: 'tempo-btn',
        });
        playBtn.onclick = async () => {
          if (isMelodyPlaying) {
            this.soundPlayer.stop();
            isMelodyPlaying = false;
            playBtn.setText(strings.soundPreview);
          } else {
            isMelodyPlaying = true;
            playBtn.setText(strings.soundStopPreview);
            await this.soundPlayer.playSource(
              { kind: 'melody', melody: m },
              this.plugin.settings.alarmVolume,
            );
          }
        };

        const delBtn = actions.createEl('button', {
          text: strings.soundDeleteMelody,
          cls: 'tempo-btn',
        });
        delBtn.onclick = async () => {
          this.soundPlayer.stop();
          delete this.plugin.settings.customSounds.melodies[m.id];
          await this.plugin.saveSettings();
          this.display();
        };
      }
    }

    new Setting(containerEl).setName(strings.soundMelodyNew).addButton((btn) =>
      btn.setButtonText(strings.soundMelodyNew).onClick(() => {
        new MelodyEditorModal(this.app, null, async (newMelody) => {
          this.plugin.settings.customSounds.melodies[newMelody.id] = newMelody;
          await this.plugin.saveSettings();
          this.display();
        }).open();
      }),
    );
  }
}
