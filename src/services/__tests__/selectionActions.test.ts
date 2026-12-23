import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SELECTION_CONFIG,
  isGlobalHotkeysEnabled,
  loadSelectionConfig,
  saveSelectionConfig,
  selectionBindings,
  shouldRegisterSelectionHotkeys,
  syncSelectionConfig,
  validateSelectionConfig,
  type SelectionConfig,
} from '../selectionActions';
import { resetSettingsCacheForTesting, setPref } from '../settings';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let mockTauri = true;
vi.mock('../platform', () => ({
  isTauri: () => mockTauri,
}));

function enabledConfig(overrides: Partial<SelectionConfig> = {}): SelectionConfig {
  return {
    ...DEFAULT_SELECTION_CONFIG,
    enabled: true,
    prompts: [
      { id: 'fix', label: 'Fix grammar', prompt: 'Fix grammar. Keep meaning.', hotkey: 'Ctrl+Alt+P' },
    ],
    translateHotkey: 'Ctrl+Alt+T',
    upperHotkey: 'Ctrl+Alt+U',
    lowerHotkey: 'Ctrl+Alt+L',
    ...overrides,
  };
}

describe('selectionActions service', () => {
  beforeEach(() => {
    mockTauri = true;
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    resetSettingsCacheForTesting();
  });

  it('defaults to opt-in off with no hotkeys and nothing to register', () => {
    expect(DEFAULT_SELECTION_CONFIG.enabled).toBe(false);
    expect(selectionBindings(DEFAULT_SELECTION_CONFIG)).toEqual([]);
    expect(shouldRegisterSelectionHotkeys(DEFAULT_SELECTION_CONFIG, true)).toBe(false);
    expect(loadSelectionConfig().enabled).toBe(false);
  });

  it('registers only when enabled, kill switch on, and at least one hotkey set', () => {
    const config = enabledConfig();
    expect(shouldRegisterSelectionHotkeys(config, true)).toBe(true);
    expect(shouldRegisterSelectionHotkeys(config, false)).toBe(false);
    expect(shouldRegisterSelectionHotkeys({ ...config, enabled: false }, true)).toBe(false);
    expect(
      shouldRegisterSelectionHotkeys(
        enabledConfig({ prompts: [], translateHotkey: '', upperHotkey: '', lowerHotkey: '' }),
        true,
      ),
    ).toBe(false);
  });

  it('reads the global hotkeys kill switch pref', async () => {
    expect(isGlobalHotkeysEnabled()).toBe(true);
    await setPref('tempo_global_hotkeys_enabled', false);
    expect(isGlobalHotkeysEnabled()).toBe(false);
    await setPref('tempo_global_hotkeys_enabled', true);
    expect(isGlobalHotkeysEnabled()).toBe(true);
  });

  it('rejects bare hotkeys, duplicate hotkeys, duplicate ids and empty prompts', () => {
    expect(validateSelectionConfig(enabledConfig({ upperHotkey: 'U' }))).toContain('needs a modifier');
    expect(validateSelectionConfig(enabledConfig({ translateHotkey: 'ctrl+alt+p' }))).toContain(
      'assigned to both',
    );
    const duplicateIds = enabledConfig({
      prompts: [
        { id: 'fix', label: 'A', prompt: 'Do A', hotkey: '' },
        { id: 'fix', label: 'B', prompt: 'Do B', hotkey: '' },
      ],
    });
    expect(validateSelectionConfig(duplicateIds)).toContain('Duplicate prompt id');
    const emptyPrompt = enabledConfig({
      prompts: [{ id: 'fix', label: 'A', prompt: '   ', hotkey: '' }],
    });
    expect(validateSelectionConfig(emptyPrompt)).toContain('must not be empty');
    expect(validateSelectionConfig(enabledConfig({ translateTarget: 'auto' }))).toContain('cannot be auto');
    expect(validateSelectionConfig(enabledConfig())).toBeNull();
  });

  it('round-trips config through prefs with normalization', async () => {
    const saved = await saveSelectionConfig(
      enabledConfig({ translateHotkey: ' Ctrl+Alt+T ', upperHotkey: '  ' }),
    );
    expect(saved.translateHotkey).toBe('Ctrl+Alt+T');
    expect(saved.upperHotkey).toBe('');
    expect(loadSelectionConfig()).toEqual(saved);
  });

  it('syncs config to the backend command when in Tauri', async () => {
    invokeMock.mockResolvedValueOnce(enabledConfig());
    const config = enabledConfig();
    await syncSelectionConfig(config);
    expect(invokeMock).toHaveBeenCalledWith('selection_set_config', { config });
  });

});
