import { describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian';
import type { MockHTMLElement } from './obsidianMock';
import {
  describeCycle,
  DEFAULT_SETTINGS,
  normalizeSettings,
  normalizeUiPrefs,
  TempoSettingTab,
  type TempoPluginAccess,
} from '../src/settings';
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
    expect(tabBtns?.length).toBe(5);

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

    // Content now shows Audio header and does not show Timings header
    const content = tab.containerEl.querySelector('.tempo-set-tab-content');
    const h3 = content?.querySelector('h3');
    expect(h3?.getText()).toBe(t().secAudio);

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

    // Switching to Custom Sounds tab
    const customBtn = tab.containerEl.querySelector('.tempo-set-tab-customSounds');
    expect(customBtn).not.toBeNull();
    await (customBtn as unknown as MockHTMLElement)?.onclick?.();

    expect(mock.plugin.settings.ui?.settingsTab).toBe('customSounds');
    const customH3 = tab.containerEl.querySelector('.tempo-set-tab-content h3');
    expect(customH3?.getText()).toBe(t().soundSecCustom);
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
