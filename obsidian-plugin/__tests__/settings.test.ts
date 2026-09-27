import { describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian';
import type { MockHTMLElement } from './obsidianMock';
import {
  applyPomodoroPreset,
  describeCycle,
  describeDefaultSound,
  DEFAULT_SETTINGS,
  normalizeSettings,
  normalizeUiPrefs,
  POMODORO_PRESETS,
  TempoSettingTab,
  type TempoPluginAccess,
} from '../src/settings';
import { buildSoundOptions } from '../src/editor';
import { t } from '../src/i18n';

describe('describeCycle', () => {
  it('renders the numbers it is given in ru locale', () => {
    const text = describeCycle(25, 5, 20, 4, 'ru');
    expect(text).toContain('25');
    expect(text).toContain('5');
    expect(text).toContain('20');
    expect(text).toContain('4');
    expect(text).toContain('фокус 25');
    expect(text).toContain('отдых 5');
  });

  it('renders the numbers it is given in en locale', () => {
    const text = describeCycle(50, 10, 30, 3, 'en');
    expect(text).toContain('50');
    expect(text).toContain('10');
    expect(text).toContain('30');
    expect(text).toContain('3');
    expect(text).toContain('focus 50');
    expect(text).toContain('rest 10');
  });

  it('changes when the input numbers change', () => {
    const first = describeCycle(25, 5, 15, 4, 'ru');
    const second = describeCycle(45, 10, 25, 2, 'ru');
    expect(first).not.toEqual(second);
    expect(first).toContain('25');
    expect(second).toContain('45');
    expect(second).toContain('2');
  });
});

describe('describeDefaultSound', () => {
  const melodies: Record<string, { id?: string; name?: string }> = {
    morning: { id: 'morning', name: 'Morning Chime' },
    synth: { id: 'synth', name: 'synth' },
  };
  const vaultFiles = ['audio/alarm.mp3', 'tracks/wake.wav'];

  it('resolves built-in profiles without warning', () => {
    const res = describeDefaultSound('chime', melodies, vaultFiles);
    expect(res).toEqual({ label: 'chime', kind: 'profile', warning: undefined });
  });

  it('keeps pre-change beep value unaffected without warning', () => {
    const res = describeDefaultSound('beep', melodies, vaultFiles);
    expect(res).toEqual({ label: 'beep', kind: 'profile', warning: undefined });
  });

  it('resolves default keyword to default kind', () => {
    const res = describeDefaultSound('default', melodies, vaultFiles);
    expect(res.kind).toBe('default');
    expect(res.warning).toBeUndefined();
  });

  it('resolves configured melody and uses melody name when available', () => {
    const res1 = describeDefaultSound('melody:morning', melodies, vaultFiles);
    expect(res1).toEqual({ label: 'Morning Chime', kind: 'melody', warning: undefined });

    const res2 = describeDefaultSound('melody:synth', melodies, vaultFiles);
    expect(res2).toEqual({ label: 'synth', kind: 'melody', warning: undefined });
  });

  it('returns a warning for a melody id that no longer exists', () => {
    const res = describeDefaultSound('melody:deleted', melodies, vaultFiles);
    expect(res.kind).toBe('melody');
    expect(res.label).toBe('deleted');
    expect(res.warning).toBeDefined();
    expect(res.warning).toContain('deleted');
  });

  it('resolves a vault audio file when it exists in vault', () => {
    const res = describeDefaultSound('audio/alarm.mp3', melodies, vaultFiles);
    expect(res).toEqual({ label: 'audio/alarm.mp3', kind: 'file', warning: undefined });
  });

  it('returns a warning for a missing audio file not in vault', () => {
    const res = describeDefaultSound('audio/missing.mp3', melodies, vaultFiles);
    expect(res.kind).toBe('file');
    expect(res.label).toBe('audio/missing.mp3');
    expect(res.warning).toBeDefined();
    expect(res.warning).toContain('audio/missing.mp3');
  });
});

describe('normalizeSettings ui preference', () => {
  it('defaults ui when missing', () => {
    const normalized = normalizeSettings({});
    expect(normalized.ui).toBeDefined();
    expect(normalized.ui?.settingsTab).toBe('timings');
    expect(normalized.ui?.collapsedGroups).toEqual([]);
  });

  it('preserves existing ui tab and groups', () => {
    const normalized = normalizeSettings({
      ui: {
        settingsTab: 'audio',
        collapsedGroups: ['morning'],
      },
    });
    expect(normalized.ui?.settingsTab).toBe('audio');
    expect(normalized.ui?.collapsedGroups).toEqual(['morning']);
  });
});

describe('TempoSettingTab', () => {
  function createMockPlugin(): {
    plugin: TempoPluginAccess;
    saveSettings: ReturnType<typeof vi.fn>;
    triggerImport: ReturnType<typeof vi.fn>;
    triggerExport: ReturnType<typeof vi.fn>;
    onSettingsChanged: ReturnType<typeof vi.fn>;
    onCreateAlarm: ReturnType<typeof vi.fn>;
    onOpenStats: ReturnType<typeof vi.fn>;
    onExport: ReturnType<typeof vi.fn>;
    onImport: ReturnType<typeof vi.fn>;
  } {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const triggerImport = vi.fn().mockResolvedValue(undefined);
    const triggerExport = vi.fn().mockResolvedValue(undefined);
    const onSettingsChanged = vi.fn();
    const onCreateAlarm = vi.fn();
    const onOpenStats = vi.fn();
    const onExport = vi.fn().mockResolvedValue(undefined);
    const onImport = vi.fn().mockResolvedValue(undefined);

    const plugin: TempoPluginAccess = {
      settings: normalizeSettings(JSON.parse(JSON.stringify(DEFAULT_SETTINGS))),
      saveSettings,
      triggerImport,
      triggerExport,
      onSettingsChanged,
      onCreateAlarm,
      onOpenStats,
      onExport,
      onImport,
    };

    return {
      plugin,
      saveSettings,
      triggerImport,
      triggerExport,
      onSettingsChanged,
      onCreateAlarm,
      onOpenStats,
      onExport,
      onImport,
    };
  }

  it('renders actions and tab strip, with default tab being timings', () => {
    const app = new App();
    const mock = createMockPlugin();
    const tab = new TempoSettingTab(app, mock.plugin);

    tab.display();

    const actions = tab.containerEl.querySelector('.tempo-set-actions');
    expect(actions).not.toBeNull();
    const actionBtns = actions?.querySelectorAll('.tempo-set-action-btn');
    expect(actionBtns?.length).toBe(4);

    const tabsStrip = tab.containerEl.querySelector('.tempo-set-tabs');
    expect(tabsStrip).not.toBeNull();
    const tabBtns = tabsStrip?.querySelectorAll('.tempo-set-tab-btn');
    expect(tabBtns?.length).toBe(4);
    expect(tabsStrip?.querySelector('.tempo-set-tab-customSounds')).toBeNull();

    // Default tab is timings: timings header is present
    const content = tab.containerEl.querySelector('.tempo-set-tab-content');
    expect(content).not.toBeNull();
    const h3 = content?.querySelector('h3');
    expect(h3?.getText()).toBe(t().secTimings);

    // Hint is rendered
    const hint = content?.querySelector('.tempo-set-hint');
    expect(hint).not.toBeNull();
    expect(hint?.getText()).toContain('50');
  });

  it('switching tabs shows only that group and writes chosen tab to settings.ui.settingsTab', async () => {
    const app = new App();
    const mock = createMockPlugin();
    const tab = new TempoSettingTab(app, mock.plugin);

    tab.display();

    // Click Audio tab button
    const audioBtn = tab.containerEl.querySelector('.tempo-set-tab-audio');
    expect(audioBtn).not.toBeNull();
    await (audioBtn as unknown as MockHTMLElement)?.onclick?.();

    expect(mock.plugin.settings.ui?.settingsTab).toBe('audio');
    expect(mock.saveSettings).toHaveBeenCalled();

    // Content now shows Audio header AND Custom Sounds section + melody controls on the same tab
    const content = tab.containerEl.querySelector('.tempo-set-tab-content') as unknown as MockHTMLElement | null;
    const headings = content?.querySelectorAll('h3').map((h) => h.getText()) ?? [];
    expect(headings).toContain(t().secAudio);
    expect(headings).toContain(t().soundSecCustom);
    // Switching to Journal tab
    const journalBtn = tab.containerEl.querySelector('.tempo-set-tab-journal');
    expect(journalBtn).not.toBeNull();
    await (journalBtn as unknown as MockHTMLElement)?.onclick?.();

    expect(mock.plugin.settings.ui?.settingsTab).toBe('journal');
    const journalH3 = tab.containerEl.querySelector('.tempo-set-tab-content h3');
    expect(journalH3?.getText()).toBe(t().secJournal);

    // Switching to Statistics tab
    const statsBtn = tab.containerEl.querySelector('.tempo-set-tab-stats');
    expect(statsBtn).not.toBeNull();
    await (statsBtn as unknown as MockHTMLElement)?.onclick?.();

    expect(mock.plugin.settings.ui?.settingsTab).toBe('stats');
    const statsH3 = tab.containerEl.querySelector('.tempo-set-tab-content h3');
    expect(statsH3?.getText()).toBe(t().statsTitle);

  });

  it('restores the remembered tab on next display()', () => {
    const app = new App();
    const mock = createMockPlugin();
    mock.plugin.settings.ui = { settingsTab: 'stats', collapsedGroups: [] };

    const tab = new TempoSettingTab(app, mock.plugin);
    tab.display();

    const statsBtn = tab.containerEl.querySelector('.tempo-set-tab-stats');
    expect(statsBtn?.hasClass('is-active')).toBe(true);

    const h3 = tab.containerEl.querySelector('.tempo-set-tab-content h3');
    expect(h3?.getText()).toBe(t().statsTitle);
  });

  it('triggers action button callbacks', async () => {
    const app = new App();
    const mock = createMockPlugin();
    const tab = new TempoSettingTab(app, mock.plugin);

    tab.display();

    const createBtn = tab.containerEl.querySelector('.tempo-set-create-btn');
    (createBtn as unknown as MockHTMLElement)?.onclick?.();
    expect(mock.onCreateAlarm).toHaveBeenCalledTimes(1);

    const statsBtn = tab.containerEl.querySelector('.tempo-set-stats-btn');
    (statsBtn as unknown as MockHTMLElement)?.onclick?.();
    expect(mock.onOpenStats).toHaveBeenCalledTimes(1);

    const exportBtn = tab.containerEl.querySelector('.tempo-set-export-btn');
    (exportBtn as unknown as MockHTMLElement)?.onclick?.();
    expect(mock.onExport).toHaveBeenCalledTimes(1);

    const importBtn = tab.containerEl.querySelector('.tempo-set-import-btn');
    (importBtn as unknown as MockHTMLElement)?.onclick?.();
    expect(mock.onImport).toHaveBeenCalledTimes(1);
  });
  it('renders profile picker, vault file control, and melody editor controls on the Audio tab', () => {
    const app = new App();
    const mock = createMockPlugin();
    mock.plugin.settings.ui = { settingsTab: 'audio', collapsedGroups: [] };
    mock.plugin.settings.customSounds = {
      filePath: '0. Files/tick.mp3',
      melodies: {
        m1: {
          id: 'm1',
          name: 'Morning Tune',
          cadence: 2.5,
          notes: [{ freq: 440, durationSecs: 0.3 }],
        },
      },
    };

    const tab = new TempoSettingTab(app, mock.plugin);
    tab.display();

    const content = tab.containerEl.querySelector('.tempo-set-tab-content') as unknown as MockHTMLElement | null;
    expect(content).not.toBeNull();

    const settingNames = content?.querySelectorAll('.setting-item-name').map((el) => el.getText()) ?? [];
    expect(settingNames).toContain(t().defaultSound);
    expect(settingNames).toContain(t().soundVaultFile);
    expect(settingNames).toContain(t().soundMelodyNew);

    const melodyItems = content?.querySelectorAll('.tempo-sound-item') ?? [];
    expect(melodyItems.length).toBe(1);
    expect(melodyItems[0].querySelector('.tempo-sound-item-name')?.getText()).toBe('Morning Tune');
  });

  it('normalises a stored customSounds tab to audio and opens Audio on display()', () => {
    const normalized = normalizeUiPrefs({ settingsTab: 'customSounds' as never });
    expect(normalized.settingsTab).toBe('audio');

    const app = new App();
    const mock = createMockPlugin();
    mock.plugin.settings.ui = { settingsTab: 'customSounds' as never, collapsedGroups: [] };

    const tab = new TempoSettingTab(app, mock.plugin);
    tab.display();

    expect(mock.plugin.settings.ui?.settingsTab).toBe('audio');
    const rootEl = tab.containerEl as unknown as MockHTMLElement;
    const audioBtn = rootEl.querySelector('.tempo-set-tab-audio');
    expect(audioBtn?.hasClass('is-active')).toBe(true);
    const headings = rootEl.querySelectorAll('.tempo-set-tab-content h3').map((h) => h.getText());
    expect(headings).toContain(t().secAudio);
    expect(headings).toContain(t().soundSecCustom);
  });

  it('applies a pomodoro preset and keeps a subsequent manual edit to a single field', async () => {
    expect(POMODORO_PRESETS.length).toBeGreaterThanOrEqual(3);

    const app = new App();
    const mock = createMockPlugin();
    const tab = new TempoSettingTab(app, mock.plugin);
    tab.display();

    const content = tab.containerEl.querySelector('.tempo-set-tab-content') as unknown as MockHTMLElement | null;
    const hint = content?.querySelector('.tempo-set-hint');
    const classicBtn = content?.querySelector('.tempo-set-preset-classic25');
    expect(classicBtn).toBeTruthy();

    await classicBtn?.onclick?.();

    expect(mock.plugin.settings.focusMin).toBe(25);
    expect(mock.plugin.settings.shortRestMin).toBe(5);
    expect(mock.plugin.settings.longRestMin).toBe(15);
    expect(mock.plugin.settings.longBreakEvery).toBe(4);
    expect(hint?.getText()).toContain('25');
    expect(hint?.getText()).toContain('5');
    expect(mock.saveSettings).toHaveBeenCalled();
    expect(mock.onSettingsChanged).toHaveBeenCalled();

    // Manually edit only focusMin afterwards — other three preset numbers must stay intact
    const textInputs = content?.querySelectorAll('.setting-item-control input') ?? [];
    const focusInput = textInputs[0];
    expect(focusInput.value).toBe('25');
    focusInput.value = '35';
    await focusInput.onchange?.();

    expect(mock.plugin.settings.focusMin).toBe(35);
    expect(mock.plugin.settings.shortRestMin).toBe(5);
    expect(mock.plugin.settings.longRestMin).toBe(15);
    expect(mock.plugin.settings.longBreakEvery).toBe(4);
    expect(hint?.getText()).toContain('35');

    // Direct pure call check
    const shortPreset = POMODORO_PRESETS.find((p) => p.focus === 15)!;
    applyPomodoroPreset(mock.plugin.settings, shortPreset);
    expect(mock.plugin.settings.focusMin).toBe(15);
    expect(mock.plugin.settings.shortRestMin).toBe(3);
    expect(mock.plugin.settings.longRestMin).toBe(10);
    expect(mock.plugin.settings.longBreakEvery).toBe(4);
  });

  it('default sound options equal editor sound options for the same settings', () => {
    const app = new App();
    const mock = createMockPlugin();
    mock.plugin.settings.ui = { settingsTab: 'audio', collapsedGroups: [] };
    mock.plugin.settings.defaultAlarmSound = 'beep';
    mock.plugin.settings.customSounds = {
      filePath: '0. Files/custom-alarm.mp3',
      melodies: {
        wake: { id: 'wake', name: 'Wake Up Tune', cadence: 2, notes: [] },
      },
    };
    const vaultFiles = ['audio/other.mp3'];
    // SAFETY: test assigns audioFilesInVault mock to plugin instance
    (mock.plugin as unknown as { audioFilesInVault?: () => string[] }).audioFilesInVault = () => vaultFiles;

    const tab = new TempoSettingTab(app, mock.plugin);
    tab.display();

    const content = tab.containerEl.querySelector('.tempo-set-tab-content') as unknown as MockHTMLElement;
    const defaultSoundSetting = content.querySelectorAll('.setting-item').find((item) =>
      item.querySelector('.setting-item-name')?.getText() === t().defaultSound,
    );
    expect(defaultSoundSetting).toBeDefined();

    const selectEl = defaultSoundSetting?.querySelector('select') as unknown as MockHTMLElement;
    expect(selectEl).toBeDefined();

    const renderedValues = selectEl.querySelectorAll('option').map((o) => o.value);

    const expectedOptions = buildSoundOptions({
      defaultSound: 'beep',
      melodies: mock.plugin.settings.customSounds.melodies,
      configuredFile: '0. Files/custom-alarm.mp3',
      vaultFiles,
      current: 'beep',
    });
    const expectedValues = expectedOptions.map((o) => o.value);

    expect(renderedValues).toEqual(expectedValues);
    // Crucial requirement assertion: default list contains the configured file's path
    expect(renderedValues).toContain('0. Files/custom-alarm.mp3');
  });

  it('picking a file writes it to defaultAlarmSound and picking a melody writes melody:<id>', async () => {
    const app = new App();
    const mock = createMockPlugin();
    mock.plugin.settings.ui = { settingsTab: 'audio', collapsedGroups: [] };
    mock.plugin.settings.defaultAlarmSound = 'beep';
    mock.plugin.settings.customSounds = {
      filePath: '0. Files/custom.mp3',
      melodies: {
        chime: { id: 'chime', name: 'Soft Chime', cadence: 2, notes: [] },
      },
    };
    // SAFETY: test assigns audioFilesInVault mock to plugin instance
    (mock.plugin as unknown as { audioFilesInVault?: () => string[] }).audioFilesInVault = () => ['0. Files/custom.mp3'];
    const tab = new TempoSettingTab(app, mock.plugin);
    tab.display();

    const content = tab.containerEl.querySelector('.tempo-set-tab-content') as unknown as MockHTMLElement;
    const defaultSoundSetting = content.querySelectorAll('.setting-item').find((item) =>
      item.querySelector('.setting-item-name')?.getText() === t().defaultSound,
    );
    const selectEl = defaultSoundSetting?.querySelector('select') as unknown as MockHTMLElement;

    // Pick custom file
    selectEl.value = '0. Files/custom.mp3';
    selectEl.onchange?.();
    expect(mock.plugin.settings.defaultAlarmSound).toBe('0. Files/custom.mp3');
    expect(mock.saveSettings).toHaveBeenCalled();

    // Pick melody
    selectEl.value = 'melody:chime';
    selectEl.onchange?.();
    expect(mock.plugin.settings.defaultAlarmSound).toBe('melody:chime');
  });

  it('shows warning next to control when default sound cannot be played and clears when fixed', async () => {
    const app = new App();
    const mock = createMockPlugin();
    mock.plugin.settings.ui = { settingsTab: 'audio', collapsedGroups: [] };
    mock.plugin.settings.defaultAlarmSound = 'missing/track.mp3';
    mock.plugin.settings.customSounds = {
      filePath: null,
      melodies: {},
    };
    // SAFETY: test assigns audioFilesInVault mock to plugin instance
    (mock.plugin as unknown as { audioFilesInVault?: () => string[] }).audioFilesInVault = () => ['audio/valid.mp3'];

    const tab = new TempoSettingTab(app, mock.plugin);
    tab.display();

    const content = tab.containerEl.querySelector('.tempo-set-tab-content') as unknown as MockHTMLElement;
    const warningEl = content.querySelector('.tempo-set-defaultsound-warning') as unknown as MockHTMLElement;
    expect(warningEl).not.toBeNull();
    expect(warningEl.getText()).toContain('missing/track.mp3');
    expect(warningEl.style.display).not.toBe('none');

    // Switch to a valid sound
    const selectEl = content.querySelector('select') as unknown as MockHTMLElement;
    selectEl.value = 'beep';
    selectEl.onchange?.();

    expect(warningEl.getText()).toBe('');
    expect(warningEl.style.display).toBe('none');
  });
});

describe('normalizeUiPrefs keeps every preference (the lost widget size)', () => {
  it('carries the widget size through a load', () => {
    // Regression: rebuilding `ui` from a fixed pair of fields dropped `widgetSize`, so the
    // size the user dragged was lost at every restart.
    const restored = normalizeUiPrefs({
      settingsTab: 'audio',
      collapsedGroups: ['night'],
      widgetSize: { width: 340, height: 260 },
    });
    expect(restored.widgetSize).toEqual({ width: 340, height: 260 });
    expect(restored.settingsTab).toBe('audio');
    expect(restored.collapsedGroups).toEqual(['night']);
  });

  it('defaults the known fields and tolerates a missing or partial ui', () => {
    expect(normalizeUiPrefs(null)).toEqual({ settingsTab: 'timings', collapsedGroups: [] });
    expect(normalizeUiPrefs({}).settingsTab).toBe('timings');
    // A half-written size is dropped rather than producing a broken widget.
    expect(normalizeUiPrefs({ widgetSize: { width: 300 } as never }).widgetSize).toBeUndefined();
  });

  it('survives a full settings round trip with the size intact', () => {
    const loaded = normalizeSettings({
      ui: { widgetSize: { width: 300, height: 240 } },
      scheduleEnabled: false,
    });
    expect(loaded.ui?.widgetSize).toEqual({ width: 300, height: 240 });
    expect(loaded.scheduleEnabled).toBe(false);
  });
});
