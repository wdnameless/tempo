import type { App, Plugin } from 'obsidian';
import { PluginSettingTab, Setting } from 'obsidian';
import type { SetupAlarm } from './model';
import { BUILTIN_SOUND_PROFILES } from './model';
import type { PomodoroSavedState } from './pomodoro';
import { t } from './i18n';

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
};

export interface TempoPluginAccess {
  settings: TempoCompanionSettings;
  saveSettings(): Promise<void>;
  triggerImport(): Promise<void>;
  triggerExport(): Promise<void>;
  onSettingsChanged?(): void;
}

export class TempoSettingTab extends PluginSettingTab {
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

    containerEl.createEl('h2', { text: strings.settingsTitle });

    // Section: Pomodoro Timings
    containerEl.createEl('h3', { text: strings.secTimings });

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
              await this.plugin.saveSettings();
              this.plugin.onSettingsChanged?.();
            }
          }),
      );

    new Setting(containerEl)
      .setName(strings.autoStart)
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.autoStart)
          .onChange(async (val) => {
            this.plugin.settings.autoStart = val;
            await this.plugin.saveSettings();
            this.plugin.onSettingsChanged?.();
          }),
      );

    // Section: Audio
    containerEl.createEl('h3', { text: strings.secAudio });

    new Setting(containerEl)
      .setName(strings.defaultSound)
      .addDropdown((dropdown) => {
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

    // Section: Journal
    containerEl.createEl('h3', { text: strings.secJournal });

    new Setting(containerEl)
      .setName(strings.journalEnabled)
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.journalEnabled)
          .onChange(async (val) => {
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

    // Section: Sync & Data
    containerEl.createEl('h3', { text: strings.secSync });

    new Setting(containerEl)
      .setName(strings.importBtn)
      .setDesc(strings.importDesc)
      .addButton((btn) =>
        btn
          .setButtonText(strings.importBtn)
          .setCta()
          .onClick(async () => {
            await this.plugin.triggerImport();
            this.display(); // re-render to update last import status
          }),
      );

    new Setting(containerEl)
      .setName(strings.exportBtn)
      .addButton((btn) =>
        btn
          .setButtonText(strings.exportBtn)
          .onClick(async () => {
            await this.plugin.triggerExport();
          }),
      );

    const importInfo = this.plugin.settings.lastImportedAt
      ? strings.lastImport(
          this.plugin.settings.lastImportedAt,
          this.plugin.settings.lastImportedCount,
        )
      : strings.neverImported;

    containerEl.createDiv({
      cls: 'tempo-settings-last-import',
      text: importInfo,
    });
  }
}
