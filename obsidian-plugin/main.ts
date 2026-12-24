import { App, FuzzySuggestModal, Modal, Notice, Plugin, TFile } from 'obsidian';
import type { SetupAlarm, SetupDocument } from './src/model';
import { toVaultRelativePath, vaultBasePathOf } from './src/model';
import { RingEngine } from './src/ringEngine';
import { SoundPlayer } from './src/sounds';
import { PomodoroClock } from './src/pomodoro';
import { RingModal } from './src/ringView';
import { TempoWidget } from './src/widget';
import { AlarmsPanelModal } from './src/alarmsPanel';
import { JournalManager, type VaultAdapter } from './src/journal';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  POMODORO_PRESETS,
  applyPomodoroPreset,
  type PomodoroPreset,
  type TempoCompanionSettings,
  type TempoPluginAccess,
  TempoSettingTab,
} from './src/settings';
import { exportSetupToFile, pickAndReadJsonFile, processSetupJson } from './src/importExport';
import { nextRing } from './src/scheduler';
import { EditorModal, updateAlarms } from './src/editor';
import { StatsView } from './src/statsView';
import { recordDone, recordSession, pruneStats, unrecordDone } from './src/stats';
import { summariseDay, localDayKey, type DayPart } from './src/progress';
import { t } from './src/i18n';
import { IntakeModal } from './src/intakeModal';
import { INTAKE_SYSTEM_PROMPT, parseModelJson } from './src/aiIntake';
import { requestModelJson } from './src/aiClient';
import { completeWithJournal } from './src/completion';
import {
  LiveBridge,
  generateLiveBridgeToken,
  normalizeLiveBridgeConfig,
  taskCommandCandidates,
  removeBridgeDescriptor,
  writeBridgeDescriptor,
  type LiveBridgeConfig,
  type BridgeCommand,
} from './src/liveBridge';

class ConfirmReplaceModal extends Modal {

  constructor(
    app: App,
    private alarmsCount: number,
    private onConfirm: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    const strings = t();
    contentEl.empty();
    contentEl.addClass('tempo-confirm-modal');

    contentEl.createEl('h2', { text: strings.confirmImportTitle });
    contentEl.createEl('p', { text: strings.confirmImportMsg(this.alarmsCount) });

    const btnContainer = contentEl.createDiv({ cls: 'tempo-confirm-actions' });
    const cancelBtn = btnContainer.createEl('button', {
      cls: 'tempo-btn',
      text: strings.cancelBtn,
    });
    cancelBtn.onclick = () => {
      this.close();
    };

    const confirmBtn = btnContainer.createEl('button', {
      cls: 'tempo-btn tempo-btn-primary mod-warning',
      text: strings.confirmBtn,
    });
    confirmBtn.onclick = () => {
      this.close();
      this.onConfirm();
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export default class TempoCompanionPlugin extends Plugin implements TempoPluginAccess {
  settings: TempoCompanionSettings = DEFAULT_SETTINGS;
  soundPlayer!: SoundPlayer;
  clock!: PomodoroClock;
  ringEngine!: RingEngine;
  journalManager!: JournalManager;
  widget!: TempoWidget;
  /** The alarms panel while it is open, so the schedule switch can refresh it. */
  private openPanel: AlarmsPanelModal | null = null;
  private liveBridge: LiveBridge | null = null;
  private liveBridgeToken: string | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    // 1. Initialize sound player
    this.soundPlayer = new SoundPlayer();

    // 2. Initialize pomodoro clock
    this.clock = new PomodoroClock(this.getPomodoroConfig(), this.settings.pomodoroState);

    this.clock.onPhaseComplete(async (event) => {
      await this.recordSession(event.completedAt, event.durationMinutes);
      const soundId = this.settings.defaultAlarmSound;
      this.soundPlayer.play(soundId, this.settings.alarmVolume);
      new Notice(`${t().phaseFocus} завершен! Отдыхайте.`);
    });

    this.clock.onPhaseMissed((event) => {
      new Notice(`Пропущена фаза: ${event.phase}`);
    });

    // 3. Initialize Journal manager with Obsidian Vault adapter
    const adapter: VaultAdapter = {
      exists: async (path: string) => {
        return Boolean(this.app.vault.getAbstractFileByPath(path));
      },
      read: async (path: string) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) {
          return this.app.vault.read(file);
        }
        return '';
      },
      create: async (path: string, content: string) => {
        await this.app.vault.create(path, content);
      },
      modify: async (path: string, content: string) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) {
          await this.app.vault.modify(file, content);
        }
      },
      ensureFolder: async (folder: string) => {
        const clean = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!clean) return;
        const parts = clean.split('/');
        let cur = '';
        for (const p of parts) {
          cur = cur ? `${cur}/${p}` : p;
          if (!this.app.vault.getAbstractFileByPath(cur)) {
            try {
              await this.app.vault.createFolder(cur);
            } catch {
              // already exists
            }
          }
        }
      },
    };

    this.journalManager = new JournalManager(
      adapter,
      () => this.settings.journalFolder,
      (err, path) => {
        new Notice(`${t().journalWriteError(path)}: ${err.message}`);
      },
    );

    // 4. Initialize Ring engine
    this.ringEngine = new RingEngine(() => this.settings.alarms);

    this.ringEngine.onRing((alarm) => {
      const modal = new RingModal(this.app, alarm, {
        soundPlayer: this.soundPlayer,
        volume: this.settings.alarmVolume,
        defaultSound: this.settings.defaultAlarmSound,
        melodies: this.settings.customSounds.melodies,
        readFile: (path) => this.readVaultFile(path),
        onSnooze: (minutes) => this.ringEngine.snooze(alarm.id, minutes),
        onDone: async (a) => {
          await this.recordDone(new Date(), a);
        },
      });
      modal.open();
    });

    this.ringEngine.onMissed((missed) => {
      for (const info of missed) {
        new Notice(t().missedAlarmNotice(info.alarm.label, info.alarm.time));
      }
    });
    this.ringEngine.onConsumed(async () => {
      await this.saveSettings();
    });

    // Survives reload within the same minute: without this, a restart re-rings
    // daily/days alarms (once/date are saved by consumeIfOnceOrDate instead).
    this.ringEngine.hydrateLastRung(this.settings.lastRung);
    this.ringEngine.onLastRungChanged = (state) => {
      this.settings.lastRung = state;
      void this.saveSettings();
    };

    this.ringEngine.start(this.settings.lastClosedAt);

    // 5. Initialize Widget (mount deferred to layout ready)
    this.widget = new TempoWidget(this.app, this.clock, {
      onToggleAlarms: () => this.openAlarmsPanel(),
      onOpenStats: () => this.openStatistics(),
      onOpenSettings: () => this.openPluginSettings(),
      onToggleSchedule: () => this.toggleSchedule(),
      getScheduleEnabled: () => this.settings.scheduleEnabled !== false,
      getPresets: () => POMODORO_PRESETS,
      onApplyPreset: (preset) => this.applyPresetFromWidget(preset),
    });
    // The size is written when the drag ends, never during it.
    this.widget.onResizeEnd = (size) => {
      this.settings.ui = { ...this.settings.ui, widgetSize: size };
      void this.saveSettings();
    };

    // The training line is derived from the same progress function the panel uses.
    // This interval must be registered AFTER the widget exists: refreshTrainingInfo()
    // reads this.widget, and the first tick of an earlier registration would throw and
    // leave the plugin half-loaded (every modal refused to open afterwards).
    this.registerInterval(
      window.setInterval(() => {
        this.refreshTrainingInfo();
      }, 30_000),
    );

    // The engine refuses to ring while the schedule is off; the setting is the only
    // source of that fact, so it is pushed once here and on every toggle.
    this.ringEngine.setScheduleEnabled(this.settings.scheduleEnabled !== false);

    this.app.workspace.onLayoutReady(() => {
      this.widget.mount();
      this.widget.applySize(this.settings.ui?.widgetSize);
      this.widget.setScheduleEnabled(this.settings.scheduleEnabled !== false);
      // Fill the training line on the first paint rather than waiting for the interval.
      this.refreshTrainingInfo();
    });

    // 6. Ribbon icon
    const strings = t();
    this.addRibbonIcon('clock', strings.ribbonTooltip, () => {
      this.widget.toggleVisibility();
    });

    // 7. Commands
    this.addCommand({
      id: 'tempo-toggle-widget',
      name: strings.cmdToggleWidget,
      callback: () => this.widget.toggleVisibility(),
    });

    this.addCommand({
      id: 'tempo-start-pause-pomodoro',
      name: strings.cmdStartPausePomo,
      callback: () => {
        const snap = this.clock.snapshot();
        if (snap.running) this.clock.pause();
        else this.clock.start();
      },
    });

    this.addCommand({
      id: 'tempo-skip-pomodoro',
      name: strings.cmdSkipPomo,
      callback: () => this.clock.skip(),
    });

    this.addCommand({
      id: 'tempo-reset-pomodoro',
      name: strings.cmdResetPomo,
      callback: () => this.clock.reset(),
    });

    this.addCommand({
      id: 'tempo-next-alarm-info',
      name: strings.cmdNextAlarmInfo,
      callback: () => this.showNextAlarmInfo(),
    });

    this.addCommand({
      id: 'tempo-import-setup',
      name: strings.cmdImportSetup,
      callback: () => this.triggerImport(),
    });

    this.addCommand({
      id: 'tempo-export-setup',
      name: strings.cmdExportSetup,
      callback: () => this.triggerExport(),
    });

    this.addCommand({
      id: 'tempo-open-journal',
      name: strings.cmdOpenJournal,
      callback: () => this.openJournal(),
    });

    this.addCommand({
      id: 'tempo-open-alarms',
      name: strings.cmdOpenAlarms,
      callback: () => this.openAlarmsPanel(),
    });

    this.addCommand({
      id: 'tempo-create-alarm',
      name: strings.cmdCreateAlarm,
      callback: () => this.openAlarmEditor(),
    });

    this.addCommand({
      id: 'tempo-stats',
      name: strings.cmdStats,
      callback: () => this.openStatistics(),
    });

    this.addCommand({
      id: 'tempo-ai-intake',
      name: strings.cmdAiIntake,
      callback: () => this.openIntake(),
    });

    this.addCommand({
      id: 'tempo-enable-live-bridge',
      name: 'Enable local Tempo Live bridge',
      callback: () => {
        void this.enableLiveBridge();
      },
    });

    this.addCommand({
      id: 'tempo-choose-live-task-command',
      name: 'Choose the new task command for Tempo Live',
      callback: () => {
        const choices = [
          { id: '', name: 'Disallow task commands' },
          ...taskCommandCandidates(this.listCommands()),
        ];
        const choose = async (id: string) => {
          const { raw, config } = this.liveBridgeSettings();
          config.allowedNewTaskCommands = id ? [id] : [];
          this.persistLiveBridgeConfig(raw, config, config.enabled);
          await this.saveSettings();
          new Notice(id ? `Tempo Live: ${id}` : 'Tempo Live: task commands disabled');
        };
        class TaskPicker extends FuzzySuggestModal<(typeof choices)[number]> {
          getItems() { return choices; }
          getItemText(item: (typeof choices)[number]) { return `${item.name ?? ''} ${item.id}`; }
          onChooseItem(item: (typeof choices)[number]) { void choose(item.id); }
        }
        new TaskPicker(this.app).open();
      },
    });

    this.addCommand({
      id: 'tempo-disable-live-bridge',
      name: 'Disable local Tempo Live bridge',
      callback: () => {
        void this.disableLiveBridge();
      },
    });

    try {
      await this.startLiveBridge();
    } catch (error) {
      new Notice(`Tempo Live bridge: ${error instanceof Error ? error.message : String(error)}`);
    }

    // 8. Settings tab
    this.addSettingTab(new TempoSettingTab(this.app, this));

    // 9. Pomodoro clock 1-second driver
    this.registerInterval(
      window.setInterval(() => {
        this.clock.tick();
      }, 1000),
    );

    // 10. State persistence interval
    this.registerInterval(
      window.setInterval(() => {
        this.persistState();
      }, 10000),
    );
  }

  onunload(): void {
    this.ringEngine.stop();
    this.soundPlayer.stop();
    this.widget.unmount();
    void this.stopLiveBridge(true);

    this.settings.lastClosedAt = Date.now();
    this.settings.pomodoroState = this.clock.serialize();
    this.saveData(this.settings);
  }

  async loadSettings(): Promise<void> {
    // Shallow `Object.assign` is not enough any more: `stats` and `customSounds`
    // are nested, and a `data.json` written before they existed (or with a
    // partial one) would otherwise replace the default whole. normalizeSettings
    // repairs both shapes and is idempotent.
    const loaded = await this.loadData();
    this.settings = normalizeSettings(loaded);
  }

  async saveSettings(): Promise<void> {
    this.settings.lastClosedAt = Date.now();
    this.settings.pomodoroState = this.clock.serialize();
    await this.saveData(this.settings);
  }

  onSettingsChanged(): void {
    this.clock.updateConfig(this.getPomodoroConfig());
  }

  private getPomodoroConfig() {
    return {
      focusMin: this.settings.focusMin,
      shortRestMin: this.settings.shortRestMin,
      longRestMin: this.settings.longRestMin,
      longBreakEvery: this.settings.longBreakEvery,
      autoStart: this.settings.autoStart,
    };
  }

  private persistState(): void {
    this.settings.lastClosedAt = Date.now();
    this.settings.pomodoroState = this.clock.serialize();
    this.saveData(this.settings);
  }

  /** Every audio file in the vault, for the sound lists (editor and settings). */
  audioFilesInVault(): string[] {
    const AUDIO = /\.(mp3|wav|ogg|m4a|3gp|flac)$/i;
    return this.app.vault
      .getFiles()
      .map((f) => f.path)
      .filter((p) => AUDIO.test(p))
      .sort();
  }

  /** Reads a vault audio file, or null when it is missing — the caller falls back. */
  private async readVaultFile(path: string): Promise<ArrayBuffer | null> {
    // A path copied from the OS is absolute while Obsidian resolves against the vault
    // root, so the two are reconciled here. `getBasePath` exists only on the desktop
    // filesystem adapter (the plugin is desktop-only), hence the instanceof check.
    const clean = toVaultRelativePath(path, vaultBasePathOf(this.app.vault.adapter));
    if (!clean) return null;
    const file = this.app.vault.getAbstractFileByPath(clean);
    if (!(file instanceof TFile)) return null;
    try {
      return await this.app.vault.readBinary(file);
    } catch {
      return null;
    }
  }

  private async recordSession(at: Date, minutes: number): Promise<void> {
    const { stats, journalOk } = await completeWithJournal({
      stats: this.settings.stats,
      journalEnabled: this.settings.journalEnabled,
      writeJournal: () => this.journalManager.appendSession(minutes, at),
      recordStats: (s) => pruneStats(recordSession(s, at, minutes), new Date()),
    });
    this.settings.stats = stats;
    if (!journalOk) {
      new Notice(t().completionJournalFailed);
    }
    void this.saveSettings();
  }

  private async recordDone(at: Date, alarm: SetupAlarm): Promise<void> {
    const { stats, journalOk } = await completeWithJournal({
      stats: this.settings.stats,
      journalEnabled: this.settings.journalEnabled,
      writeJournal: () => this.journalManager.appendAlarmDone(alarm, at),
      recordStats: (s) => pruneStats(recordDone(s, at, alarm.id, alarm.label), new Date()),
    });
    this.settings.stats = stats;
    if (!journalOk) {
      new Notice(t().completionJournalFailed);
    }
    await this.saveSettings();
    this.refreshTrainingInfo();
  }

  /**
   * Marking from the alarm list. Delegates to the same writer as the ring screen, so
   * statistics and the journal cannot diverge between the two paths.
   */
  private async markDoneFromList(alarm: SetupAlarm, at: Date): Promise<void> {
    await this.recordDone(at, alarm);
  }

  /** Undoing a mark is scoped to (alarm, today) in both stores. */
  private async unmarkDoneFromList(alarm: SetupAlarm, at: Date): Promise<void> {
    const dayKey = localDayKey(at);
    this.settings.stats = unrecordDone(this.settings.stats, alarm.id, dayKey);
    if (this.settings.journalEnabled) {
      await this.journalManager.removeAlarmDone(alarm, dayKey, at);
    }
    await this.saveSettings();
    this.refreshTrainingInfo();
  }

  /** The widget shows today's training; the numbers come from the one progress function. */
  private refreshTrainingInfo(): void {
    const now = new Date();
    const progress = summariseDay(
      this.settings.alarms,
      this.settings.stats.done,
      now,
      (id) => this.ringEngine.snoozeTarget(id),
    );
    const next = progress.byAlarm.find((entry) => entry.status === 'waiting');
    this.widget.setTrainingInfo({
      next: next ? { time: next.alarm.time, label: next.alarm.label } : null,
      done: progress.done,
      total: progress.total,
    });
  }

  private listCommands(): BridgeCommand[] {
    const app = this.app;
    if (!('commands' in app) || !app.commands || typeof app.commands !== 'object') return [];
    const registry = app.commands;
    if (!('listCommands' in registry) || typeof registry.listCommands !== 'function') return [];
    return registry.listCommands();
  }

  private liveBridgeSettings(): { raw: Record<string, unknown>; config: LiveBridgeConfig } {
    const raw = this.settings as unknown as Record<string, unknown>;
    const normalized = normalizeLiveBridgeConfig(raw.liveBridge);
    if (raw.liveBridge && typeof raw.liveBridge === 'object') {
      raw.liveBridge = {
        enabled: normalized.enabled,
        port: normalized.port,
        allowedNewTaskCommands: normalized.allowedNewTaskCommands,
      };
    }
    if (!this.liveBridgeToken) this.liveBridgeToken = generateLiveBridgeToken();
    return { raw, config: { ...normalized, token: this.liveBridgeToken } };
  }

  private persistLiveBridgeConfig(
    raw: Record<string, unknown>,
    config: LiveBridgeConfig,
    enabled: boolean,
  ): void {
    raw.liveBridge = {
      enabled,
      port: config.port,
      allowedNewTaskCommands: config.allowedNewTaskCommands,
    };
  }

  private async enableLiveBridge(): Promise<void> {
    const { raw, config } = this.liveBridgeSettings();
    this.persistLiveBridgeConfig(raw, config, true);
    await this.saveSettings();
    try {
      await this.startLiveBridge();
      new Notice('Tempo Live bridge enabled on localhost');
    } catch (error) {
      this.persistLiveBridgeConfig(raw, config, false);
      await this.saveSettings();
      new Notice(`Tempo Live bridge failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async disableLiveBridge(): Promise<void> {
    const { raw, config } = this.liveBridgeSettings();
    this.persistLiveBridgeConfig(raw, config, false);
    await this.saveSettings();
    await this.stopLiveBridge(true);
    this.liveBridgeToken = null;
    new Notice('Tempo Live bridge disabled');
  }

  private async startLiveBridge(): Promise<void> {
    await this.stopLiveBridge(true);
    const { config } = this.liveBridgeSettings();
    if (!config.enabled) return;
    const vaultPath = vaultBasePathOf(this.app.vault.adapter);
    if (!vaultPath) throw new Error('vault_base_path_unavailable');
    const bridge = new LiveBridge(
      {
        vaultName: this.app.vault.getName(),
        pluginVersion: this.manifest.version,
        resolveNote: (path) => {
          const file = this.app.vault.getAbstractFileByPath(path);
          return file instanceof TFile ? { path: file.path } : null;
        },
        openNote: async (note) => {
          const file = this.app.vault.getAbstractFileByPath(note.path);
          if (!(file instanceof TFile)) throw new Error(`note_not_found: ${note.path}`);
          await this.app.workspace.getLeaf(false).openFile(file);
        },
        getActiveFile: () => this.app.workspace.getActiveFile() ?? null,
        listCommands: () => this.listCommands(),
        executeCommand: (id) => {
          const app = this.app;
          if (!('commands' in app) || !app.commands || typeof app.commands !== 'object') return false;
          const registry = app.commands;
          return 'executeCommandById' in registry && typeof registry.executeCommandById === 'function'
            && registry.executeCommandById(id) === true;
        },
      },
      () => this.liveBridgeSettings().config,
    );
    await bridge.start();
    try {
      await writeBridgeDescriptor(vaultPath, config, bridge.port, this.app.vault.getName());
    } catch (error) {
      await bridge.stop();
      throw error;
    }
    this.liveBridge = bridge;
  }

  private async stopLiveBridge(removeDescriptor: boolean): Promise<void> {
    const bridge = this.liveBridge;
    this.liveBridge = null;
    if (bridge) await bridge.stop().catch(() => undefined);
    if (!removeDescriptor) return;
    const vaultPath = vaultBasePathOf(this.app.vault.adapter);
    if (vaultPath) await removeBridgeDescriptor(vaultPath).catch(() => undefined);
  }

  /**
   * Applies a pomodoro preset from the widget. It writes the same fields and calls the same
   * update a manual edit does, so a preset cannot become a separate mode.
   */
  private async applyPresetFromWidget(preset: PomodoroPreset): Promise<void> {
    applyPomodoroPreset(this.settings, preset);
    await this.saveSettings();
    this.onSettingsChanged();
    this.refreshTrainingInfo();
    new Notice(t().widgetPresetApplied(preset.id));
  }

  /** Opens this plugin's settings directly, without the plugin list. */
  private openPluginSettings(): void {
    // `app.setting` exists at runtime but is absent from the public typings. Narrowed by
    // shape (`in` + `typeof`) instead of asserting a type: if Obsidian ever renames it, the
    // guard fails and nothing happens, rather than a cast making the call anyway.
    const app = this.app as unknown;
    if (!app || typeof app !== 'object' || !('setting' in app)) return;
    const setting = app.setting;
    if (typeof setting !== 'object' || setting === null) return;
    if (!('open' in setting) || typeof setting.open !== 'function') return;
    if (!('openTabById' in setting) || typeof setting.openTabById !== 'function') return;
    setting.open();
    setting.openTabById(this.manifest.id);
  }

  /** One switch for every alarm: nothing rings while it is off, and no alarm is edited. */
  private async toggleSchedule(): Promise<void> {
    const next = !(this.settings.scheduleEnabled !== false);
    this.settings.scheduleEnabled = next;
    this.ringEngine.setScheduleEnabled(next);
    await this.saveSettings();

    this.widget.setScheduleEnabled(next);
    this.widget.refreshScheduleButton();
    this.refreshTrainingInfo();

    const panel = this.openPanel;
    panel?.setScheduleEnabled(next);
    new Notice(next ? t().scheduleOn : t().scheduleOff);
  }

  onCreateAlarm(): void {
    this.openAlarmEditor();
  }

  onOpenStats(): void {
    this.openStatistics();
  }

  async onExport(): Promise<void> {
    await this.triggerExport();
  }

  async onImport(): Promise<void> {
    await this.triggerImport();
  }

  openStatistics(): void {
    new StatsView(this.app, { stats: this.settings.stats }).open();
  }

  openAlarmEditor(alarm?: SetupAlarm): void {
    const modal = new EditorModal(this.app, {
      alarm,
      melodies: this.settings.customSounds.melodies,
      defaultSound: this.settings.defaultAlarmSound,
      volume: this.settings.alarmVolume,
      configuredFile: this.settings.customSounds.filePath ?? null,
      vaultFiles: this.audioFilesInVault(),
      // The editor previews through the plugin's single player, so a preview and a
      // ring can never hold two AudioContexts at once.
      previewPlayer: this.soundPlayer,
      readFile: (path) => this.readVaultFile(path),
      onSaved: async (saved) => {
        this.settings.alarms = updateAlarms(this.settings.alarms, saved);
        await this.saveSettings();
        new Notice(t().edSaved);
      },
    });
    modal.open();
  }

  openAlarmsPanel(): void {
    const modal = new AlarmsPanelModal(this.app, this.settings.alarms, {
      scheduleEnabled: this.settings.scheduleEnabled !== false,
      onToggleSchedule: () => this.toggleSchedule(),
      getMelodies: () => this.settings.customSounds.melodies,
      onToggleAlarm: async (id, enabled) => {
        const found = this.settings.alarms.find((a) => a.id === id);
        if (found) {
          found.enabled = enabled;
          await this.saveSettings();
        }
      },
      onDeleteAlarm: async (id) => {
        this.settings.alarms = this.settings.alarms.filter((a) => a.id !== id);
        this.ringEngine.clearSnooze(id);
        await this.saveSettings();
      },
      onImportClick: () => {
        this.triggerImport();
      },
      onIntakeClick: () => this.openIntake(),
      onCreateClick: () => this.openAlarmEditor(),
      onEditClick: (alarm) => this.openAlarmEditor(alarm),
      onSnoozeRequest: (id, minutes) => {
        this.ringEngine.snooze(id, minutes);
        new Notice(t().snoozedNotice(minutes));
      },
      getSnoozedUntil: (id) => this.ringEngine.snoozeTarget(id),
      // The panel re-reads the live list instead of holding a snapshot, so an alarm
      // created or edited in the editor appears without closing and reopening it.
      getAlarms: () => this.settings.alarms,
      getDoneRecords: () => this.settings.stats.done,
      getCollapsedGroups: () => this.settings.ui?.collapsedGroups ?? [],
      onToggleGroup: async (group: DayPart) => {
        const current = this.settings.ui?.collapsedGroups ?? [];
        const next = current.includes(group)
          ? current.filter((g) => g !== group)
          : [...current, group];
        this.settings.ui = { ...this.settings.ui, collapsedGroups: next };
        await this.saveSettings();
      },
      onMarkDone: (alarm, at) => this.markDoneFromList(alarm, at),
      onUnmarkDone: (alarm, at) => this.unmarkDoneFromList(alarm, at),
      onStatsClick: () => this.openStatistics(),
    });
    // Held so toggling the schedule from the widget updates the open panel too.
    this.openPanel = modal;
    modal.open();
  }

  openIntake(): void {
    const modal = new IntakeModal(
      this.app,
      {
        hasKey: () => Boolean(this.settings.ai.apiKey && this.settings.ai.apiKey.trim().length > 0),
        parseWithModel: async (text: string) => {
          const raw = await requestModelJson({
            baseUrl: this.settings.ai.baseUrl,
            model: this.settings.ai.model,
            apiKey: this.settings.ai.apiKey,
            system: INTAKE_SYSTEM_PROMPT,
            user: text,
          });
          return parseModelJson(raw);
        },
        onCreate: async (alarms: SetupAlarm[]) => {
          this.settings.alarms = [...this.settings.alarms, ...alarms];
          await this.saveSettings();
          new Notice(t().intakeAlarmsCreated(alarms.length));
          this.openPanel?.setAlarms(this.settings.alarms);
          return alarms.length;
        },
      },
      this.settings.defaultAlarmSound,
    );
    modal.open();
  }

  private showNextAlarmInfo(): void {
    const now = new Date();
    const enabled = this.settings.alarms.filter((a) => a.enabled);
    if (enabled.length === 0) {
      new Notice('Нет активных будильников');
      return;
    }

    let earliestTime: number | null = null;
    let earliestAlarm: SetupAlarm | null = null;

    for (const a of enabled) {
      const ringTime = nextRing(a, now);
      if (ringTime !== null && (earliestTime === null || ringTime < earliestTime)) {
        earliestTime = ringTime;
        earliestAlarm = a;
      }
    }

    if (earliestAlarm && earliestTime !== null) {
      const diffMin = Math.max(0, Math.round((earliestTime - now.getTime()) / 60000));
      new Notice(`Следующий звонок: "${earliestAlarm.label}" в ${earliestAlarm.time} (через ${diffMin} мин)`);
    } else {
      new Notice('Нет запланированных звонков');
    }
  }

  async triggerImport(): Promise<void> {
    const strings = t();
    const content = await pickAndReadJsonFile();
    if (!content) return;

    const res = processSetupJson(content);
    if (!res.ok) {
      new Notice(strings.importFailed(res.error));
      return;
    }

    const { doc, report } = res;

    const applyImport = async () => {
      this.settings.alarms = doc.alarms;
      this.settings.focusMin = doc.pomodoro.focusMin;
      this.settings.shortRestMin = doc.pomodoro.shortRestMin;
      this.settings.longRestMin = doc.pomodoro.longRestMin;
      this.settings.longBreakEvery = doc.pomodoro.longBreakEvery;
      this.settings.autoStart = doc.pomodoro.autoStart;
      this.settings.alarmVolume = doc.pomodoro.alarmVolume;
      this.settings.defaultAlarmSound = doc.pomodoro.defaultAlarmSound;
      this.settings.lastImportedAt = new Date().toLocaleString();
      this.settings.lastImportedCount = doc.alarms.length;

      this.onSettingsChanged();
      await this.saveSettings();

      const skippedCount = report.skipped.length;
      new Notice(strings.importSuccess(report.imported, skippedCount));
    };

    if (this.settings.alarms.length > 0) {
      new ConfirmReplaceModal(this.app, this.settings.alarms.length, applyImport).open();
    } else {
      await applyImport();
    }
  }

  async triggerExport(): Promise<void> {
    const doc: SetupDocument = {
      format: 'tempo-setup',
      version: 1,
      exportedAt: new Date().toISOString(),
      app: { name: 'Tempo Companion (Obsidian)', version: this.manifest.version },
      pomodoro: {
        ...this.getPomodoroConfig(),
        endSound: null,
        ticks: { enabled: true, volume: 0.5 },
        alarmVolume: this.settings.alarmVolume,
        defaultAlarmSound: this.settings.defaultAlarmSound,
      },
      alarms: this.settings.alarms,
    };

    await exportSetupToFile(doc);
    new Notice(t().exportSuccess);
  }

  async openJournal(): Promise<void> {
    const now = new Date();
    const folder = this.settings.journalFolder;
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const path = folder ? `${folder}/${y}-${m}.md` : `${y}-${m}.md`;

    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf().openFile(file);
    } else {
      new Notice(`Файл журнала еще не создан: ${path}`);
    }
  }
}
