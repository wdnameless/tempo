import type { App, Plugin } from 'obsidian';
import { Modal, Notice, PluginSettingTab, Setting, TFile } from 'obsidian';
import type { SetupAlarm } from './model';
import {
  BUILTIN_SOUND_PROFILES,
  type BuiltinSoundProfile,
  isBuiltinSound,
  isFileRef,
  isMelodyRef,
  melodyRefId,
  toVaultRelativePath,
  vaultBasePathOf,
} from './model';
import { buildSoundOptions } from './editor';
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

export type SettingsTabId = 'timings' | 'audio' | 'journal' | 'stats';

export interface AISettings {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export const DEFAULT_AI_SETTINGS: AISettings = {
  apiKey: '',
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'gpt-4o-mini',
};

export function normalizeAiSettings(raw?: Partial<AISettings> | null): AISettings {
  return {
    apiKey: typeof raw?.apiKey === 'string' ? raw.apiKey : DEFAULT_AI_SETTINGS.apiKey,
    baseUrl: typeof raw?.baseUrl === 'string' && raw.baseUrl.trim() ? raw.baseUrl.trim() : DEFAULT_AI_SETTINGS.baseUrl,
    model: typeof raw?.model === 'string' && raw.model.trim() ? raw.model.trim() : DEFAULT_AI_SETTINGS.model,
  };
}

export interface PomodoroPreset {
  id: string;
  focus: number;
  short: number;
  long: number;
  every: number;
}

export const POMODORO_PRESETS: PomodoroPreset[] = [
  { id: 'classic25', focus: 25, short: 5, long: 15, every: 4 },
  { id: 'deep50', focus: 50, short: 10, long: 20, every: 4 },
  { id: 'short15', focus: 15, short: 3, long: 10, every: 4 },
  { id: 'sprint45', focus: 45, short: 15, long: 30, every: 3 },
];

export function applyPomodoroPreset(
  settings: TempoCompanionSettings,
  preset: PomodoroPreset,
): void {
  settings.focusMin = preset.focus;
  settings.shortRestMin = preset.short;
  settings.longRestMin = preset.long;
  settings.longBreakEvery = preset.every;
}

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
  ai: AISettings;
  lastRung?: Record<string, string>;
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
  ai: DEFAULT_AI_SETTINGS,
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
  const rawTab = (raw as { settingsTab?: string } | null | undefined)?.settingsTab;
  let settingsTab: SettingsTabId = 'timings';
  if (rawTab === 'customSounds' || rawTab === 'audio') {
    settingsTab = 'audio';
  } else if (rawTab === 'journal' || rawTab === 'stats' || rawTab === 'timings') {
    settingsTab = rawTab;
  }
  const result: UiPrefs = {
    settingsTab,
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
  merged.ai = normalizeAiSettings(loaded?.ai);
  if (
    loaded?.lastRung &&
    typeof loaded.lastRung === 'object' &&
    !Array.isArray(loaded.lastRung) &&
    Object.prototype.toString.call(loaded.lastRung) === '[object Object]'
  ) {
    const cleaned: Record<string, string> = {};
    let count = 0;
    for (const [k, v] of Object.entries(loaded.lastRung)) {
      if (typeof v === 'string') {
        cleaned[k] = v;
        count++;
        if (count >= 500) break;
      }
    }
    merged.lastRung = cleaned;
  } else {
    delete merged.lastRung;
  }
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
  /** Audio files in the vault, so the sound lists can offer them. */
  audioFilesInVault?(): string[];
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

/** Подпись выбранного звука по умолчанию + причина, если он неиграбелен. */
export function describeDefaultSound(
  sound: string,
  melodies: Record<string, { name?: string; id?: string }>,
  vaultFiles?: string[] | { vaultFiles?: string[] },
): { label: string; kind: 'default' | 'profile' | 'melody' | 'file'; warning?: string } {
  const strings = t();
  const raw = (sound || '').trim();

  if (!raw || raw === 'default') {
    return {
      label: strings.soundGroupDefault,
      kind: 'default',
    };
  }

  if (isBuiltinSound(raw) || BUILTIN_SOUND_PROFILES.includes(raw.toLowerCase() as BuiltinSoundProfile)) {
    return {
      label: raw,
      kind: 'profile',
    };
  }

  if (isMelodyRef(raw) || (melodies && raw in melodies)) {
    const id = melodyRefId(raw) ?? raw;
    const melody = melodies ? melodies[id] : undefined;
    if (melody) {
      return {
        label: melody.name?.trim() || id,
        kind: 'melody',
      };
    }
    return {
      label: id,
      kind: 'melody',
      warning: strings.defaultSoundMelodyMissing(id),
    };
  }

  if (isFileRef(raw)) {
    const list = Array.isArray(vaultFiles)
      ? vaultFiles
      : vaultFiles && Array.isArray(vaultFiles.vaultFiles)
        ? vaultFiles.vaultFiles
        : [];

    const norm = toVaultRelativePath(raw);
    const exists = list.some((f) => {
      const normF = toVaultRelativePath(f);
      return f === raw || normF === norm || f.toLowerCase() === raw.toLowerCase();
    });

    return {
      label: raw,
      kind: 'file',
      warning: exists ? undefined : strings.defaultSoundMissing(raw),
    };
  }

  return {
    label: raw,
    kind: 'profile',
  };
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
    this.plugin.settings.ui = normalizeUiPrefs(this.plugin.settings.ui);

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
    ];

    const activeTab: SettingsTabId = this.plugin.settings.ui.settingsTab || 'timings';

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

    const presetsEl = containerEl.createDiv({ cls: 'tempo-set-presets' });
    presetsEl.createSpan({ cls: 'tempo-set-presets-label', text: strings.pomoPresets });
    const presetListEl = presetsEl.createDiv({ cls: 'tempo-set-preset-list' });

    type TimingFieldKey = 'focusMin' | 'shortRestMin' | 'longRestMin' | 'longBreakEvery';
    const inputSetters: Partial<Record<TimingFieldKey, (v: string) => void>> = {};

    const presetBtns: { preset: PomodoroPreset; btn: HTMLElement }[] = [];
    const syncPresetButtons = () => {
      for (const { preset, btn } of presetBtns) {
        const matches =
          this.plugin.settings.focusMin === preset.focus &&
          this.plugin.settings.shortRestMin === preset.short &&
          this.plugin.settings.longRestMin === preset.long &&
          this.plugin.settings.longBreakEvery === preset.every;
        if (matches) {
          btn.addClass('is-active');
        } else {
          btn.removeClass('is-active');
        }
      }
    };

    for (const preset of POMODORO_PRESETS) {
      const label = `${preset.focus}/${preset.short}/${preset.long} (×${preset.every})`;
      const btn = presetListEl.createEl('button', {
        cls: `tempo-btn tempo-set-preset-btn tempo-set-preset-${preset.id}`,
        text: label,
      });
      btn.setAttribute('data-preset-id', preset.id);
      presetBtns.push({ preset, btn });
      btn.onclick = async () => {
        applyPomodoroPreset(this.plugin.settings, preset);
        inputSetters.focusMin?.(String(this.plugin.settings.focusMin));
        inputSetters.shortRestMin?.(String(this.plugin.settings.shortRestMin));
        inputSetters.longRestMin?.(String(this.plugin.settings.longRestMin));
        inputSetters.longBreakEvery?.(String(this.plugin.settings.longBreakEvery));
        updateHint();
        syncPresetButtons();
        await this.plugin.saveSettings();
        this.plugin.onSettingsChanged?.();
      };
    }
    syncPresetButtons();

    const timingSpecs: {
      key: TimingFieldKey;
      name: string;
      desc: string;
      placeholder: string;
      min: number;
      max: number;
    }[] = [
      { key: 'focusMin', name: strings.focusMin, desc: '10 – 120 мин', placeholder: '50', min: 10, max: 120 },
      { key: 'shortRestMin', name: strings.shortRestMin, desc: '1 – 30 мин', placeholder: '10', min: 1, max: 30 },
      { key: 'longRestMin', name: strings.longRestMin, desc: '5 – 60 мин', placeholder: '20', min: 5, max: 60 },
      { key: 'longBreakEvery', name: strings.longBreakEvery, desc: '1 – 12 циклов', placeholder: '4', min: 1, max: 12 },
    ];

    for (const spec of timingSpecs) {
      new Setting(containerEl)
        .setName(spec.name)
        .setDesc(spec.desc)
        .addText((text) => {
          inputSetters[spec.key] = (v) => text.setValue(v);
          text
            .setPlaceholder(spec.placeholder)
            .setValue(String(this.plugin.settings[spec.key]))
            .onChange(async (val) => {
              const num = Number(val);
              if (!Number.isNaN(num) && num >= spec.min && num <= spec.max) {
                this.plugin.settings[spec.key] = num;
                updateHint();
                syncPresetButtons();
                await this.plugin.saveSettings();
                this.plugin.onSettingsChanged?.();
              }
            });
        });
    }

    new Setting(containerEl).setName(strings.autoStart).addToggle((toggle) =>
      toggle.setValue(this.plugin.settings.autoStart).onChange(async (val) => {
        this.plugin.settings.autoStart = val;
        await this.plugin.saveSettings();
        this.plugin.onSettingsChanged?.();
      }),
    );

    this.renderAi(containerEl, strings);
  }
  private getVaultFiles(): string[] {
    // Declared on the access interface above, so this needs no cast: the plugin provides it
    // and a settings tab built against a stub simply gets the vault fallback below.
    if (typeof this.plugin.audioFilesInVault === 'function') {
      return this.plugin.audioFilesInVault();
    }
    const vault = this.app?.vault;
    if (vault && typeof vault.getFiles === 'function') {
      return vault.getFiles().map((f) => f.path).filter((p) => /\.(mp3|wav|ogg|m4a|3gp|flac)$/i.test(p));
    }
    return [];
  }

  private createVaultFileReader(): (path: string) => Promise<ArrayBuffer | null> {
    return async (path: string) => {
      try {
        if (!this.app?.vault) return null;
        const norm = toVaultRelativePath(path, vaultBasePathOf(this.app.vault?.adapter));
        const file = norm ? this.app.vault.getAbstractFileByPath(norm) : null;
        if (!(file instanceof TFile)) return null;
        return await this.app.vault.readBinary(file);
      } catch {
        return null;
      }
    };
  }

  private renderAudio(containerEl: HTMLElement, strings: I18nStrings): void {
    containerEl.createEl('h3', { text: strings.secAudio });

    const melodies = (this.plugin.settings.customSounds?.melodies ?? {}) as Record<string, Melody>;
    const configuredFile = this.plugin.settings.customSounds?.filePath ?? null;
    const vaultFiles = this.getVaultFiles();
    const current = this.plugin.settings.defaultAlarmSound;

    const soundOptions = buildSoundOptions({
      defaultSound: this.plugin.settings.defaultAlarmSound || 'beep',
      melodies,
      configuredFile,
      vaultFiles,
      current,
    });

    const defaultSoundSetting = new Setting(containerEl).setName(strings.defaultSound);

    const warningEl = defaultSoundSetting.descEl.createDiv({
      cls: 'tempo-set-defaultsound-warning',
    });

    const updateWarning = (val: string) => {
      const desc = describeDefaultSound(val, melodies, vaultFiles);
      if (desc.warning) {
        warningEl.setText(`⚠ ${desc.warning}`);
        warningEl.style.display = 'block';
      } else {
        warningEl.setText('');
        warningEl.style.display = 'none';
      }
    };

    updateWarning(this.plugin.settings.defaultAlarmSound);

    defaultSoundSetting
      .addDropdown((dropdown) => {
        for (const opt of soundOptions) {
          dropdown.addOption(opt.value, opt.label);
        }
        dropdown.setValue(this.plugin.settings.defaultAlarmSound);
        dropdown.onChange(async (val) => {
          this.soundPlayer.stop();
          this.plugin.settings.defaultAlarmSound = val;
          updateWarning(val);
          await this.plugin.saveSettings();
        });
      })
      .addButton((btn) => {
        let isPlaying = false;
        btn.setButtonText(strings.soundPreview).onClick(async () => {
          if (isPlaying) {
            this.soundPlayer.stop();
            isPlaying = false;
            btn.setButtonText(strings.soundPreview);
          } else {
            isPlaying = true;
            btn.setButtonText(strings.soundStopPreview);
            try {
              const res = await this.soundPlayer.playAlarm(
                this.plugin.settings.defaultAlarmSound,
                {
                  volume: this.plugin.settings.alarmVolume,
                  defaultSound: 'beep',
                  melodies,
                  readFile: this.createVaultFileReader(),
                },
              );
              if (res.fallback && res.reason) {
                try {
                  new Notice(res.reason);
                } catch {
                  // outside obsidian
                }
              }
            } catch {
              // ignore preview playback errors
            }
          }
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

    this.renderCustomSounds(containerEl, strings);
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

  private renderAi(containerEl: HTMLElement, strings: I18nStrings): void {
    containerEl.createEl('h3', { text: strings.secAi });

    new Setting(containerEl)
      .setName(strings.aiApiKeyTitle)
      .setDesc(strings.aiApiKeyDesc)
      .addText((text) => {
        text
          .setPlaceholder(strings.aiApiKeyPlaceholder)
          .setValue(this.plugin.settings.ai.apiKey)
          .onChange(async (val) => {
            this.plugin.settings.ai.apiKey = val;
            await this.plugin.saveSettings();
          });
        text.inputEl.type = 'password';
      });

    new Setting(containerEl)
      .setName(strings.aiBaseUrlTitle)
      .setDesc(strings.aiBaseUrlDesc)
      .addText((text) => {
        text
          .setPlaceholder(DEFAULT_AI_SETTINGS.baseUrl)
          .setValue(this.plugin.settings.ai.baseUrl)
          .onChange(async (val) => {
            this.plugin.settings.ai.baseUrl = val.trim() || DEFAULT_AI_SETTINGS.baseUrl;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName(strings.aiModelTitle)
      .setDesc(strings.aiModelDesc)
      .addText((text) => {
        text
          .setPlaceholder(DEFAULT_AI_SETTINGS.model)
          .setValue(this.plugin.settings.ai.model)
          .onChange(async (val) => {
            this.plugin.settings.ai.model = val.trim() || DEFAULT_AI_SETTINGS.model;
            await this.plugin.saveSettings();
          });
      });
  }
}
