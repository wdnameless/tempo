import { SyncError } from '../../services/sync';
import type * as SyncServiceModule from '../../services/sync';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SettingsView } from '../SettingsView';
import { I18nService } from '../../services/i18n';
import * as rolloverModule from '../../services/rollover';
import { loadLiveSettings, saveLiveSettings } from '../../services/liveSettings';

const mockLoadGeneralSettings = vi.fn().mockReturnValue({
  timerMode: 'pomodoro',
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  longBreakEvery: 4,
  endSound: 'chime',
  background: 'default',
  accent: 'amber',
  timezone: 'UTC',
  rolloverHour: 3,
  mediaLimitBytes: 1024 * 1024 * 1024,
  soundProfile: 'neon',
  uiClicks: true,
  countdownTicks: true,
  clickVolume: 0.5,
  dashboardWidgets: true,
  alarmVolume: 0.8,
  alarmEnabled: true,
});

const mockSaveGeneralSettings = vi.fn().mockResolvedValue(undefined);
const mockMigrateLegacyPreferences = vi.fn().mockResolvedValue([]);

vi.mock('../../services/generalSettings', () => ({
  loadGeneralSettings: () => mockLoadGeneralSettings(),
  saveGeneralSettings: (patch: Record<string, unknown>) => mockSaveGeneralSettings(patch),
  migrateLegacyPreferences: () => mockMigrateLegacyPreferences(),
}));

const { mockSpeechConfig, mockLoadSpeechSettings, mockSaveSpeechSettings } = vi.hoisted(() => {
  const cfg = {
    enabled: false,
    activation: 'hold_or_toggle',
    hotkey: 'CommandOrControl+Shift+Space',
    cancelHotkey: 'Escape',
    holdThresholdMs: 300,
    engine: 'local',
    modelId: 'whisper-tiny',
    device: null,
    channel: null,
    vadBackend: 'earshot',
    vadEnergyThreshold: 0.015,
    language: null,
    translateToEnglish: false,
    customWords: [],
    removeFillerWords: false,
    pasteMethod: 'ctrl_v',
    clipboardBehavior: 'restore',
    pasteDelayMs: 60,
    pasteDelayAfterMs: 60,
    appendSpace: false,
    autoSubmit: false,
    feedbackEnabled: false,
    feedbackVolume: 0.5,
    soundTheme: 'default',
    historyEnabled: true,
    historyLimit: 100,
    retentionDays: 30,
    postprocessEnabled: false,
    postprocessPrompt: '',
    overlayEnabled: true,
    onboarded: true,
  };
  return {
    mockSpeechConfig: cfg,
    mockLoadSpeechSettings: vi.fn().mockReturnValue({ ...cfg }),
    mockSaveSpeechSettings: vi.fn().mockResolvedValue(cfg),
  };
});

vi.mock('../../services/speechSettings', () => ({
  loadSpeechConfig: () => mockLoadSpeechSettings(),
  loadSpeechSettings: () => mockLoadSpeechSettings(),
  saveSpeechConfig: (patch: Record<string, unknown>) => mockSaveSpeechSettings(patch),
  saveSpeechSettings: (patch: Record<string, unknown>) => mockSaveSpeechSettings(patch),
  subscribeSpeechConfig: vi.fn().mockReturnValue(() => {}),
  subscribeSpeechSettings: vi.fn().mockReturnValue(() => {}),
  DEFAULT_SPEECH_CONFIG: mockSpeechConfig,
}));

vi.mock('../../services/stt', () => ({
  listModels: vi.fn().mockResolvedValue([
    { id: 'whisper-tiny', name: 'Whisper Tiny', bytes: 75000000, installed: true, wer: 12 },
  ]),
  downloadModel: vi.fn().mockResolvedValue(undefined),
  cancelDownload: vi.fn().mockResolvedValue(undefined),
  downloadProgress: vi.fn().mockResolvedValue([]),
  deleteModel: vi.fn().mockResolvedValue(undefined),
  rescanModels: vi.fn().mockResolvedValue([]),
  importModel: vi.fn().mockResolvedValue({ id: 'custom', name: 'Custom', bytes: 1000, installed: true }),
  modelsDir: vi.fn().mockResolvedValue('C:\\models'),
  openModelsDir: vi.fn().mockResolvedValue(undefined),
  freeDiskSpace: vi.fn().mockResolvedValue(1000000000),
  setEngine: vi.fn().mockResolvedValue(undefined),
  getEngine: vi.fn().mockResolvedValue({ engine: 'local', model_id: 'whisper-tiny', available: true }),
  sttErrorKey: (code: string) => `sttError${code}`,
  inputDevices: vi.fn().mockResolvedValue([
    { name: 'Default Microphone', isDefault: true, channels: 2 },
  ]),
  inputChannels: vi.fn().mockResolvedValue(2),
  outputDevices: vi.fn().mockResolvedValue(['Default Speakers']),
  playTestSound: vi.fn().mockResolvedValue(undefined),
  micLevel: vi.fn().mockResolvedValue(0.42),
  historyList: vi.fn().mockResolvedValue([]),
  historyDelete: vi.fn().mockResolvedValue(undefined),
  historySetSaved: vi.fn().mockResolvedValue(undefined),
  historyRetry: vi.fn().mockResolvedValue({ text: 'test' }),
  historyClear: vi.fn().mockResolvedValue(undefined),
  postprocessText: vi.fn().mockResolvedValue('polished text'),
  validateHotkey: vi.fn().mockResolvedValue(undefined),
  suspendShortcuts: vi.fn().mockResolvedValue(undefined),
  resumeShortcuts: vi.fn().mockResolvedValue(undefined),
  startDictation: vi.fn().mockResolvedValue(undefined),
  stopDictation: vi.fn().mockResolvedValue({ text: '', duration_ms: 0, engine: 'local' }),
  cancelDictation: vi.fn().mockResolvedValue(undefined),
  dictationState: vi.fn().mockResolvedValue({ recording: false, level: 0, since: null }),
  transcribeFile: vi.fn().mockResolvedValue({ text: '' }),
}));

const mockListShortcuts = vi.fn().mockReturnValue([
  {
    id: 'toggle-sidebar',
    name: 'Toggle Sidebar',
    defaultKey: 'Mod+B',
    currentKey: 'Mod+B',
    description: 'Show or hide sidebar',
    scope: 'global',
    action: () => {},
  },
  {
    id: 'quick-capture',
    name: 'Quick Capture',
    defaultKey: 'Mod+N',
    currentKey: 'Mod+N',
    description: 'Quick task entry',
    scope: 'global',
    action: () => {},
  },
  {
    id: 'start-timer',
    name: 'Start/Pause Timer',
    defaultKey: 'Space',
    currentKey: 'Space',
    description: 'Control current timer',
    scope: 'timer',
    action: () => {},
  },
]);

vi.mock('../../services/shortcuts', () => ({
  listShortcuts: () => mockListShortcuts(),
  formatShortcutKeys: (keys?: string[]) => (Array.isArray(keys) ? keys.join(' + ') : ''),
  updateShortcutKeys: vi.fn(),
  resetShortcutKeys: vi.fn(),
  isCustomShortcut: vi.fn(() => false),
  isMacPlatform: vi.fn(() => false),
}));

// AssetUsage and AssetPruneResult, exactly as interfaces §9 defines them: a mock
// with invented field names tests a screen that does not exist.
const mockAssetUsage = vi.fn().mockResolvedValue({
  total: 6291456, // 6 MB
  by_kind: { audio: 4194304, screen: 2097152 },
});
const mockAssetPrune = vi.fn().mockResolvedValue({ removed: 2, freed: 1048576 });

vi.mock('../../services/assets', () => ({
  assetUsage: () => mockAssetUsage(),
  assetPrune: (limit: number) => mockAssetPrune(limit),
  DEFAULT_MEDIA_LIMIT_BYTES: 1024 * 1024 * 1024,
}));

vi.mock('../../services/rollover', () => ({
  rolloverSettings: () => ({ rolloverHour: 3, timezone: 'UTC' }),
  setRolloverSettings: vi.fn().mockResolvedValue(undefined),
  localTimeZone: () => 'UTC',
}));

vi.mock('../../services/update', () => ({
  currentVersion: vi.fn().mockResolvedValue('0.13.0-custom-build'),
  checkForUpdate: vi.fn().mockResolvedValue({ available: false, version: '0.13.0-custom-build' }),
  detectPortable: vi.fn().mockResolvedValue(true),
  installUpdate: vi.fn().mockResolvedValue(undefined),
}));

const { mockAIGateway } = vi.hoisted(() => ({
  mockAIGateway: {
    hasKey: vi.fn().mockResolvedValue(true),
    setKey: vi.fn().mockResolvedValue(undefined),
    listModels: vi.fn().mockResolvedValue(['gpt-4o', 'claude-3-5-sonnet', 'deepseek-chat']),
    probeModels: vi.fn().mockResolvedValue([]),
  },
}));
vi.mock('../../services/aiGateway', async (importOriginal) => ({
  ...(await importOriginal()),
  AIGateway: mockAIGateway,
}));

const { mockAIProviders, mockSetAIProvider } = vi.hoisted(() => ({
  mockAIProviders: {
    profiles: [] as Array<{ id: string; name: string; baseUrl: string; model: string }>,
    active: undefined as { id: string; name: string; baseUrl: string; model: string } | undefined,
    error: '',
    loading: false,
  },
  mockSetAIProvider: vi.fn(),
}));
vi.mock('../../services/providers', () => ({
  useProviders: () => ({
    profiles: mockAIProviders.profiles,
    error: mockAIProviders.error,
    loading: mockAIProviders.loading,
  }),
  useAIProvider: () => mockAIProviders.active,
  setAIProvider: (id: string) => mockSetAIProvider(id),
  saveProvider: vi.fn(),
  deleteProvider: vi.fn(),
  listProviderModels: vi.fn().mockResolvedValue([]),
  getAIProvider: () => mockAIProviders.active,
}));
vi.mock('../ProviderEditor', () => ({
  ProviderEditor: () => <div data-testid="provider-editor" />,
}));

vi.mock('../../services/sound', () => ({
  soundService: {
    playCountdownTick: vi.fn(),
    playAlarm: vi.fn(),
    playBeep: vi.fn(),
  },
}));

const mockGetSyncStatus = vi.fn().mockResolvedValue({
  device_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  transport: 'folder',
  folder: '/shared/tempo-sync',
  last_sync: '2026-09-20T12:00:00Z',
  pending: 3,
  media: false,
});
const mockSetSyncTransport = vi.fn().mockResolvedValue(undefined);
const mockSetSyncMedia = vi.fn().mockResolvedValue(undefined);
const mockSyncNow = vi.fn().mockResolvedValue({
  sent: 2,
  received: 4,
  applied: 4,
  conflicts: 1,
  media_copied: 0,
});
const mockSyncPending = vi.fn().mockResolvedValue(3);

vi.mock('../../services/sync', async (importOriginal) => {
  const actual = await importOriginal<typeof SyncServiceModule>();
  return {
    ...actual,
    getSyncStatus: () => mockGetSyncStatus(),
    setSyncTransport: (kind: 'none' | 'folder', folder?: string | null) => mockSetSyncTransport(kind, folder),
    setSyncMedia: (enabled: boolean) => mockSetSyncMedia(enabled),
    syncNow: () => mockSyncNow(),
    syncPending: () => mockSyncPending(),
  };
});

describe('SettingsView Component', () => {
  const t = I18nService.t();
  beforeEach(() => {
    vi.clearAllMocks();
    mockAIProviders.profiles = [];
    mockAIProviders.active = undefined;
    mockAIProviders.error = '';
    mockAIProviders.loading = false;
    mockAIGateway.hasKey.mockResolvedValue(true);
    mockAIGateway.probeModels.mockResolvedValue([]);
  });

  it('renders all sections and each is reachable by its label', async () => {
    render(<SettingsView />);

    const generalTab = screen.getByRole('tab', { name: t.settingsGeneral });
    const integrationsTab = screen.getByRole('tab', { name: t.settingsIntegrationsTab });
    const shortcutsTab = screen.getByRole('tab', { name: t.settingsShortcutsTab });
    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });

    expect(generalTab).toBeDefined();
    expect(integrationsTab).toBeDefined();
    expect(shortcutsTab).toBeDefined();
    expect(aboutTab).toBeDefined();
    expect(screen.queryByRole('tab', { name: t.settingsSpeechToText })).toBeNull();

    // Check General content is shown initially
    expect(screen.getByRole('heading', { name: t.settingsTimerFocus })).toBeDefined();
    // Click Integrations tab
    fireEvent.click(integrationsTab);
    await waitFor(() => {
      expect(screen.getByTestId('extensions-section')).toBeDefined();
    });

    // Speech tab removed: STT lives in the sidebar, no stub section remains.
    expect(screen.queryByTestId('settings-speech-pointer')).toBeNull();

    // Click Shortcuts tab. The heading repeats the tab's words on purpose, so it
    // is asserted inside the panel rather than by text alone.
    fireEvent.click(shortcutsTab);
    await waitFor(() => {
      const panel = document.getElementById('section-shortcuts');
      expect(panel?.textContent).toContain(t.settingsShortcuts);
    });

    // Click About & Account tab
    fireEvent.click(aboutTab);
    await waitFor(() => {
      expect(screen.getByText(t.settingsAbout)).toBeDefined();
    });
  });

  it('has no sidebar-modules card: settings no longer hides tools', async () => {
    render(<SettingsView />);
    expect(screen.queryByTestId('settings-sidebar-modules')).toBeNull();
    expect(screen.queryByTestId('reset-sidebar-modules')).toBeNull();
    for (const id of ['calendar', 'notes', 'recordings', 'player', 'stats', 'translate', 'interview']) {
      expect(screen.queryByTestId(`toggle-module-${id}`)).toBeNull();
    }
  });

  it('calls migrateLegacyPreferences on mount', async () => {
    render(<SettingsView />);
    await waitFor(() => {
      expect(mockMigrateLegacyPreferences).toHaveBeenCalled();
    });
  });

  it('changing a toggle or input calls the saver with the new value', async () => {
    render(<SettingsView />);

    // In General section, find timer mode select or countdown ticks toggle
    const selectMode = screen.getByLabelText(t.settingsDefaultMode);
    fireEvent.change(selectMode, { target: { value: 'block' } });

    await waitFor(() => {
      expect(mockSaveGeneralSettings).toHaveBeenCalledWith(
        expect.objectContaining({ timerMode: 'block' })
      );
    });
    expect(mockSaveGeneralSettings).toHaveBeenCalled();
  });

  it('Shortcuts section renders one row per listShortcuts() entry', async () => {
    render(<SettingsView />);

    const shortcutsTab = screen.getByRole('tab', { name: t.settingsShortcutsTab });
    fireEvent.click(shortcutsTab);

    // We mocked 3 shortcuts: toggle-sidebar, quick-capture, start-timer
    expect(screen.getByTestId('shortcut-row-toggle-sidebar')).toBeDefined();
    expect(screen.getByTestId('shortcut-row-quick-capture')).toBeDefined();
    expect(screen.getByTestId('shortcut-row-start-timer')).toBeDefined();

    const rows = screen.getAllByTestId(/^shortcut-row-/);
    expect(rows).toHaveLength(3);
  });

  it('Integrations section renders Extensions and omits removed Google Calendar, Obsidian, and VK Music', async () => {
    render(<SettingsView />);

    const integrationsTab = screen.getByRole('tab', { name: t.settingsIntegrationsTab });
    fireEvent.click(integrationsTab);
    await waitFor(() => {
      expect(screen.getByTestId('extensions-section')).toBeDefined();
    });
    expect(screen.queryByText(/Google Calendar/i)).toBeNull();
    expect(screen.queryByText(/Obsidian Companion/i)).toBeNull();
    expect(screen.queryByText(/VK Music/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Connect Google/i })).toBeNull();
  });

  it('About section shows the version it was given rather than a literal', async () => {
    render(<SettingsView />);

    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });
    fireEvent.click(aboutTab);

    const versionElem = await screen.findByTestId('app-version');
    expect(versionElem.textContent).toContain('0.13.0-custom-build');
  });

  it('the media row shows the usage it was given', async () => {
    render(<SettingsView />);

    // 6291456 bytes is 6.0 MB
    await waitFor(() => {
      expect(screen.getByText(/Занято медиа: 6.0 MB/i)).toBeDefined();
    });
  });

  it('the sync block renders the device id and pending count', async () => {
    render(<SettingsView />);

    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });
    fireEvent.click(aboutTab);

    await waitFor(() => {
      expect(screen.getByText(/Device: a1b2c3d4/i)).toBeDefined();
      expect(screen.getByText(/Ожидает изменений: 3/i)).toBeDefined();
    });
  });

  it('choosing a folder calls the setter', async () => {
    render(<SettingsView />);

    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });
    fireEvent.click(aboutTab);

    await waitFor(() => {
      expect(screen.getByPlaceholderText(t.syncFolderPlaceholder)).toBeDefined();
    });

    const input = screen.getByPlaceholderText(t.syncFolderPlaceholder);
    fireEvent.change(input, { target: { value: '/custom/sync/path' } });

    const saveBtn = screen.getByRole('button', { name: /Сохранить путь/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(mockSetSyncTransport).toHaveBeenCalledWith('folder', '/custom/sync/path');
    });
  });

  it('"sync now" renders the outcome numbers and conflict resolution explanation', async () => {
    render(<SettingsView />);

    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });
    fireEvent.click(aboutTab);

    const syncBtn = await screen.findByRole('button', { name: /Синхронизировать сейчас/i });
    fireEvent.click(syncBtn);

    await waitFor(() => {
      expect(mockSyncNow).toHaveBeenCalled();
      expect(screen.getByText(/Отправлено: 2/i)).toBeDefined();
      expect(screen.getByText(/Получено: 4/i)).toBeDefined();
      expect(screen.getByText(/Применено: 4/i)).toBeDefined();
      expect(screen.getByText(/Медиа скопировано: 0/i)).toBeDefined();
      expect(screen.getByText(/1 изменение разрешено в пользу более поздней правки/i)).toBeDefined();
    });
  });

  it('a folder error shows its own message', async () => {
    mockSyncNow.mockRejectedValueOnce(
      new SyncError('FolderMissing', 'Sync folder does not exist or has been moved: /shared/tempo-sync')
    );

    render(<SettingsView />);

    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });
    fireEvent.click(aboutTab);

    const syncBtn = await screen.findByRole('button', { name: /Синхронизировать сейчас/i });
    fireEvent.click(syncBtn);

    await waitFor(() => {
      expect(screen.getByText(/Sync folder does not exist or has been moved/i)).toBeDefined();
    });
  });

  it('the Drive row offers no connect button', async () => {
    render(<SettingsView />);

    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });
    fireEvent.click(aboutTab);

    await waitFor(() => {
      expect(screen.getByText('Google Drive')).toBeDefined();
      expect(screen.getByText('Недоступно')).toBeDefined();
    });

    // Verify honest explanation is present
    expect(screen.getByText(t.syncDriveBlocked)).toBeDefined();
    // Must have NO Connect button for Drive
    expect(screen.queryByRole('button', { name: /Connect Google Drive/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Connect Drive/i })).toBeNull();
  });

  it('the media toggle warns before enabling', async () => {
    render(<SettingsView />);

    const aboutTab = screen.getByRole('tab', { name: t.settingsAboutTab });
    fireEvent.click(aboutTab);

    await waitFor(() => {
      expect(screen.getByText(t.syncMediaFiles)).toBeDefined();
    });

    const checkboxes = screen.getAllByRole('checkbox');
    const mediaCheckbox = checkboxes[checkboxes.length - 1] as HTMLInputElement;
    expect(mediaCheckbox.checked).toBe(false);
    // Toggling ON should show confirmation warning banner first
    fireEvent.click(mediaCheckbox);

    await waitFor(() => {
      expect(screen.getByText(t.syncConfirmMedia)).toBeDefined();
      expect(screen.getAllByText(/покинут это устройство/i).length).toBeGreaterThanOrEqual(1);
    });

    // Confirming enables it
    const confirmBtn = screen.getByRole('button', { name: t.syncEnableMedia });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockSetSyncMedia).toHaveBeenCalledWith(true);
    });
  });

  it('toggles task rollover enabled status', async () => {
    render(<SettingsView />);

    const toggle = screen.getByTestId('toggle-rollover-enabled');
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(rolloverModule.setRolloverSettings).toHaveBeenCalledWith({ enabled: true });
    });
  });

  it('the timezone, data-storage and accent controls are gone from Settings', () => {
    render(<SettingsView />);

    expect(screen.queryByTestId('accent-picker')).toBeNull();
    expect(screen.queryByTestId('slider-alarm-volume')).toBeNull();
    expect(screen.queryByTestId('toggle-alarm-enabled')).toBeNull();
    expect(screen.queryByLabelText(t.settingsTimeZone)).toBeNull();
  });

  it('shows the native default option and switches provider through setAIProvider', async () => {
    mockAIProviders.profiles = [
      { id: 'p1', name: 'Local', baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen' },
    ];
    render(<SettingsView aiSettings={{ apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' }} />);

    fireEvent.click(screen.getByRole('tab', { name: t.settingsAiTab }));

    const select = screen.getByTestId('ai-provider-select') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'p1']);
    expect(screen.getByTestId('provider-editor')).toBeDefined();

    fireEvent.change(select, { target: { value: 'p1' } });
    expect(mockSetAIProvider).toHaveBeenCalledWith('p1');
  });

  it('hides legacy credentials and model controls for a custom provider without touching them', async () => {
    const custom = { id: 'p1', name: 'Local', baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen' };
    mockAIProviders.profiles = [custom];
    mockAIProviders.active = custom;

    render(<SettingsView aiSettings={{ apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' }} />);
    fireEvent.click(screen.getByRole('tab', { name: t.settingsAiTab }));

    expect((screen.getByTestId('ai-provider-select') as HTMLSelectElement).value).toBe('p1');
    expect(screen.getByTestId('provider-editor')).toBeDefined();
    expect(screen.queryByLabelText(t.settingsApiKeyAria)).toBeNull();
    expect(screen.queryByTestId('fetch-models-button')).toBeNull();
    expect(screen.queryByTestId('ai-model-input')).toBeNull();
    expect(screen.queryByTestId('ai-sync-to-live-executor-btn')).toBeNull();
    expect(mockAIGateway.hasKey).not.toHaveBeenCalled();
    expect(mockAIGateway.setKey).not.toHaveBeenCalled();
  });

  it('the AI tab fetches and lists models and updates selection', async () => {
    const onUpdateAISettings = vi.fn();
    mockAIGateway.listModels.mockResolvedValue([
      'gpt-4o',
      'claude-3-5-sonnet',
      'deepseek-chat',
    ]);
    mockAIGateway.probeModels.mockResolvedValue([
      { id: 'gpt-4o', latencyMs: 350, samples: 2 },
      { id: 'claude-3-5-sonnet', latencyMs: 720, samples: 2 },
      { id: 'deepseek-chat', latencyMs: null, samples: 0, error: 'http_502' },
    ]);

    render(
      <SettingsView
        aiSettings={{
          apiKey: '',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-4o',
        }}
        onUpdateAISettings={onUpdateAISettings}
      />
    );

    // Switch to AI tab
    const aiTabBtn = screen.getByRole('tab', { name: t.settingsAiTab });
    fireEvent.click(aiTabBtn);

    // Fetch models action
    const fetchBtn = screen.getByTestId('fetch-models-button');
    fireEvent.click(fetchBtn);

    await waitFor(() => {
      expect(mockAIGateway.listModels).toHaveBeenCalledWith('https://api.openai.com/v1');
      expect(screen.getByTestId('ai-model-select')).toBeDefined();
    });

    await waitFor(() => {
      expect(mockAIGateway.probeModels).toHaveBeenCalledWith(
        'https://api.openai.com/v1',
        ['gpt-4o', 'claude-3-5-sonnet', 'deepseek-chat'],
        2,
      );
      expect(screen.getByTestId('ai-model-select').textContent).toContain('350 мс');
    });

    // Select model from dropdown
    const select = screen.getByTestId('ai-model-select');
    fireEvent.change(select, { target: { value: 'claude-3-5-sonnet' } });

    expect(onUpdateAISettings).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-3-5-sonnet',
      })
    );
  });

  it('renders vertical sidebar with every settings section and keeps ARIA wiring intact', () => {
    render(<SettingsView />);

    const tablist = screen.getByRole('tablist');
    expect(tablist.getAttribute('aria-orientation')).toBe('vertical');

    const tabs = screen.getAllByRole('tab');

    // Ordered list of the sections the sidebar must expose. Update it together
    // with SECTION_DEFS: a section that exists but is missing here is a tab the
    // user can never reach.
    const expectedSectionIds = [
      'section-general',
      'section-ai',
      'section-voice',
      'section-memory',
      'section-notes',
      'section-integrations',
      'section-shortcuts',
      'section-notifications',
      'section-about',
    ];
    expect(tabs).toHaveLength(expectedSectionIds.length);

    tabs.forEach((tab, idx) => {
      expect(tab.getAttribute('aria-controls')).toBe(expectedSectionIds[idx]);
    });

    // General is active initially
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('section-general')).not.toBeNull();
    expect(document.getElementById('section-general')?.getAttribute('role')).toBe('tabpanel');

    // Other tabs are not selected
    tabs.slice(1).forEach((tab) => {
      expect(tab.getAttribute('aria-selected')).toBe('false');
    });
  });

  it('clicking a section tab swaps the active pane and updates aria-selected', async () => {
    render(<SettingsView />);

    const aiTab = screen.getByRole('tab', { name: t.settingsAiTab });
    const generalTab = screen.getByRole('tab', { name: t.settingsGeneral });

    expect(generalTab.getAttribute('aria-selected')).toBe('true');
    expect(aiTab.getAttribute('aria-selected')).toBe('false');
    expect(document.getElementById('section-general')).not.toBeNull();
    expect(document.getElementById('section-ai')).toBeNull();

    fireEvent.click(aiTab);

    await waitFor(() => {
      expect(aiTab.getAttribute('aria-selected')).toBe('true');
      expect(generalTab.getAttribute('aria-selected')).toBe('false');
      expect(document.getElementById('section-ai')).not.toBeNull();
      expect(document.getElementById('section-ai')?.getAttribute('role')).toBe('tabpanel');
      expect(document.getElementById('section-general')).toBeNull();
    });
  });

  it('renders sub-items for General section and clicking a sub-item scrolls its block into view', async () => {
    render(<SettingsView />);

    // Sub-items for General section should be visible initially
    const timerSubItem = screen.getByTestId('settings-subitem-timer-focus');
    const rolloverSubItem = screen.getByTestId('settings-subitem-rollover');
    const mediaSubItem = screen.getByTestId('settings-subitem-media');

    expect(timerSubItem).toBeDefined();
    expect(rolloverSubItem).toBeDefined();
    expect(mediaSubItem).toBeDefined();

    expect(timerSubItem.textContent).toBe(t.settingsTimerFocus);
    expect(rolloverSubItem.textContent).toBe(t.settingsRollover);
    expect(mediaSubItem.textContent).toBe(t.settingsMedia);

    // Initial active sub-item is timer-focus
    expect(timerSubItem.getAttribute('aria-current')).toBe('true');

    // Target block elements exist in the DOM
    const rolloverBlock = document.getElementById('general-rollover');
    expect(rolloverBlock).not.toBeNull();

    const scrollSpy = vi.fn();
    rolloverBlock!.scrollIntoView = scrollSpy;

    // Click rollover sub-item
    fireEvent.click(rolloverSubItem);

    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(rolloverSubItem.getAttribute('aria-current')).toBe('true');
    expect(timerSubItem.getAttribute('aria-current')).toBeNull();

    // Now test media sub-item
    const mediaBlock = document.getElementById('general-media');
    expect(mediaBlock).not.toBeNull();

    const mediaScrollSpy = vi.fn();
    mediaBlock!.scrollIntoView = mediaScrollSpy;

    fireEvent.click(mediaSubItem);

    expect(mediaScrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(mediaSubItem.getAttribute('aria-current')).toBe('true');
    expect(rolloverSubItem.getAttribute('aria-current')).toBeNull();
  });

  it('hides General sub-items when navigating away to another section', async () => {
    render(<SettingsView />);

    expect(screen.queryByTestId('settings-subitem-timer-focus')).not.toBeNull();

    const shortcutsTab = screen.getByRole('tab', { name: t.settingsShortcutsTab });
    fireEvent.click(shortcutsTab);

    await waitFor(() => {
      expect(screen.queryByTestId('settings-subitem-timer-focus')).toBeNull();
      expect(screen.queryByTestId('settings-subitem-rollover')).toBeNull();
      expect(screen.queryByTestId('settings-subitem-media')).toBeNull();
    });
  });

  it('updates the active sub-item when the pane is scrolled to the bottom', async () => {
    const { container } = render(<SettingsView />);

    const scrollContainer = container.querySelector('.flex-1.overflow-y-auto');
    expect(scrollContainer).not.toBeNull();

    const mediaSubItem = screen.getByTestId('settings-subitem-media');
    const timerSubItem = screen.getByTestId('settings-subitem-timer-focus');

    expect(timerSubItem.getAttribute('aria-current')).toBe('true');
    expect(mediaSubItem.getAttribute('aria-current')).toBeNull();

    // Simulate scrolling near bottom of pane
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 600, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollTop', { value: 1400, configurable: true });

    fireEvent.scroll(scrollContainer!);

    await waitFor(() => {
      expect(mediaSubItem.getAttribute('aria-current')).toBe('true');
      expect(timerSubItem.getAttribute('aria-current')).toBeNull();
    });
  });

  it('voice tab offers the full prebuilt voice library plus a custom voice', async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole('tab', { name: t.settingsVoiceTab }));
    await waitFor(() => {
      expect(screen.getByTestId('voice-voice-select')).toBeTruthy();
    });
    const select = screen.getByTestId('voice-voice-select') as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => o.value);
    for (const voice of ['Zephyr', 'Autonoe', 'Enceladus', 'Puck', 'Kore']) {
      expect(options).toContain(voice);
    }
    expect(options.length).toBeGreaterThanOrEqual(30);
    fireEvent.change(screen.getByTestId('voice-voice-custom'), { target: { value: 'MyCustomVoice' } });
    await waitFor(() => {
      expect(loadLiveSettings().voice).toBe('MyCustomVoice');
    });
  });

  it('voice tab configures explicit MCP servers and shows no stale Live hotkey', async () => {
    render(<SettingsView />);

    fireEvent.click(screen.getByRole('tab', { name: t.settingsVoiceTab }));

    await waitFor(() => {
      expect(screen.getByTestId('voice-mcp-servers')).toBeTruthy();
    });
    expect(screen.queryByTestId('voice-hotkey-input')).toBeNull();
    // No inactive vision-default select; in-session controls are described.
    expect(screen.queryByTestId('voice-vision-select')).toBeNull();
    expect(screen.getByTestId('voice-vision-session-hint')).toBeTruthy();

    // Incomplete rows are rejected visibly, not silently dropped.
    fireEvent.click(screen.getByTestId('voice-mcp-add'));
    fireEvent.click(screen.getByTestId('voice-mcp-save'));
    expect(await screen.findByTestId('voice-mcp-error')).toBeTruthy();

    fireEvent.change(screen.getByTestId('voice-mcp-name-0'), { target: { value: 'fs' } });
    fireEvent.change(screen.getByTestId('voice-mcp-program-0'), { target: { value: 'node' } });
    // One arg per line: an arg containing spaces stays a single array entry.
    fireEvent.change(screen.getByTestId('voice-mcp-args-0'), {
      target: { value: 'server.js\n--root\nmy dir' },
    });
    // Env as KEY=VALUE lines; entries without '=' are ignored.
    fireEvent.change(screen.getByTestId('voice-mcp-env-0'), {
      target: { value: 'API_KEY=secret\nVERBOSE=1\nNOEQUALS' },
    });
    fireEvent.click(screen.getByTestId('voice-mcp-save'));

    expect(await screen.findByTestId('voice-mcp-saved')).toBeTruthy();
    expect(loadLiveSettings().mcpServers).toEqual([
      {
        name: 'fs',
        program: 'node',
        args: ['server.js', '--root', 'my dir'],
        env: { API_KEY: 'secret', VERBOSE: '1' },
      },
    ]);
    // Saved env round-trips back into the editor.
    expect((screen.getByTestId('voice-mcp-env-0') as HTMLTextAreaElement).value).toContain('API_KEY=secret');

    fireEvent.click(screen.getByTestId('voice-mcp-remove-0'));
    fireEvent.click(screen.getByTestId('voice-mcp-save'));
    expect(await screen.findByTestId('voice-mcp-saved')).toBeTruthy();
    expect(loadLiveSettings().mcpServers).toEqual([]);
  });

  it('voice tab manages persistent Live session memory and auto-cleanup settings', async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole('tab', { name: t.settingsVoiceTab }));

    await waitFor(() => {
      expect(screen.getByTestId('voice-session-memory-section')).toBeTruthy();
    });

    const saveToggle = screen.getByTestId('voice-save-sessions-toggle') as HTMLInputElement;
    expect(saveToggle.checked).toBe(true);
    fireEvent.click(saveToggle);
    await waitFor(() => expect(loadLiveSettings().saveSessions).toBe(false));

    const injectToggle = screen.getByTestId('voice-inject-context-toggle') as HTMLInputElement;
    expect(injectToggle.checked).toBe(true);
    fireEvent.click(injectToggle);
    await waitFor(() => expect(loadLiveSettings().injectPreviousContext).toBe(false));

    const cleanupSelect = screen.getByTestId('voice-cleanup-days-select') as HTMLSelectElement;
    fireEvent.change(cleanupSelect, { target: { value: '7' } });
    await waitFor(() => expect(loadLiveSettings().autoCleanupDays).toBe(7));
  });

  it('memory tab exposes Memory & Context settings, universal file import, and local_file provider', async () => {
    await saveLiveSettings({ saveSessions: true, injectPreviousContext: true, memoryProvider: 'none', hindsightEnabled: false });
    const { LiveVoice } = await import('../../services/liveVoice');
    const importSpy = vi.spyOn(LiveVoice, 'memoryImportAndTest').mockResolvedValue({
      ok: true,
      verified: true,
      provider: 'hindsight',
      source: 'C:\\Users\\test\\Documents\\hindsight.toml',
      baseUrl: 'https://memory.example.com',
      bankId: 'work-main',
      keyImported: true,
      hasKey: true,
      detail: 'Подключено и проверено: банк «work-main» (https://memory.example.com)',
    });

    render(<SettingsView />);
    fireEvent.click(screen.getByRole('tab', { name: t.settingsMemoryTab }));

    await waitFor(() => {
      expect(screen.getByTestId('settings-memory-section')).toBeTruthy();
    });
    expect(screen.getByTestId('memory-builtin-status-badge').textContent).toBe('On');
    expect(screen.getByTestId('memory-quick-connect-card')).toBeTruthy();

    // Universal config file import & verify
    fireEvent.change(screen.getByTestId('memory-import-path-input'), {
      target: { value: 'C:\\Users\\test\\Documents\\hindsight.toml' },
    });
    fireEvent.click(screen.getByTestId('memory-import-path-btn'));
    await waitFor(() => {
      expect(importSpy).toHaveBeenCalledWith('C:\\Users\\test\\Documents\\hindsight.toml');
      expect(screen.getByTestId('memory-import-result').textContent).toContain('work-main');
      expect(screen.getByTestId('memory-provider-status-badge').textContent).toBe('ready');
    });
    expect(loadLiveSettings().memoryProvider).toBe('hindsight');
    expect(loadLiveSettings().hindsightBankId).toBe('work-main');
    expect(loadLiveSettings().hindsightBaseUrl).toBe('https://memory.example.com');

    // Editing bank ID commits cleanly on blur (no per-keystroke focus-stealing IPC spam)
    const bankInput = screen.getByTestId('memory-hindsight-bank-input') as HTMLInputElement;
    fireEvent.focus(bankInput);
    fireEvent.change(bankInput, { target: { value: 'work-bank' } });
    fireEvent.blur(bankInput);
    await waitFor(() => expect(loadLiveSettings().hindsightBankId).toBe('work-bank'));

    // Switching to local_file provider
    const providerSelect = screen.getByTestId('memory-provider-select') as HTMLSelectElement;
    fireEvent.change(providerSelect, { target: { value: 'local_file' } });
    await waitFor(() => expect(screen.getByTestId('memory-local-file-settings')).toBeTruthy());
    expect(loadLiveSettings().memoryProvider).toBe('local_file');

    const localInput = screen.getByTestId('memory-local-file-path-input') as HTMLInputElement;
    fireEvent.focus(localInput);
    fireEvent.change(localInput, { target: { value: 'D:\\notes\\MEMORY.md' } });
    fireEvent.blur(localInput);
    await waitFor(() => expect(loadLiveSettings().localMemoryFilePath).toBe('D:\\notes\\MEMORY.md'));

    fireEvent.change(providerSelect, { target: { value: 'custom' } });
    await waitFor(() => expect(screen.getByTestId('memory-custom-settings')).toBeTruthy());
    expect(loadLiveSettings().memoryProvider).toBe('custom');

    importSpy.mockRestore();
  });

  it('shortcuts tab lets the user bind a global Live Agent invoke hotkey', async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole('tab', { name: t.settingsShortcutsTab }));

    await waitFor(() => {
      expect(screen.getByTestId('live-invoke-hotkey-card')).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId('live-invoke-preset-alt-space'));
    await waitFor(() => {
      expect(screen.getByTestId('live-invoke-hotkey-record-btn').textContent).toContain('Alt+Space');
    });
  });

  it('search jumps across sections to a nested option, opens its disclosure, and focuses the control', async () => {
    render(<SettingsView />);
    const search = screen.getByTestId('settings-search-input') as HTMLInputElement;

    fireEvent.change(search, { target: { value: 'CDP' } });

    const option = await screen.findByRole('option', { name: /CDP-порт/i });
    expect(option).toBeDefined();

    fireEvent.keyDown(search, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: t.settingsVoiceTab }).getAttribute('aria-selected')).toBe('true');
      expect(search.value).toBe('');
      expect(document.getElementById('section-voice')).not.toBeNull();
      expect(document.activeElement).toBe(document.querySelector('[data-testid="voice-cdp-port-input"]'));
    });
    expect((document.getElementById('voice-control-disclosure') as HTMLDetailsElement).open).toBe(true);
  });

  it('jumps to the prerequisite for a hidden URL without enabling memory', async () => {
    await saveLiveSettings({ hindsightEnabled: false });
    render(<SettingsView />);
    const search = screen.getByTestId('settings-search-input');
    fireEvent.change(search, { target: { value: 'hindsight url' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    const toggle = await screen.findByTestId('voice-hindsight-enabled-toggle') as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(toggle));
    expect(toggle.checked).toBe(false);
    expect(toggle.closest('details')?.open).toBe(true);
  });

  it('search supports keyboard result navigation, Escape reset, and a no-results reset action', async () => {
    render(<SettingsView />);
    const search = screen.getByTestId('settings-search-input') as HTMLInputElement;

    fireEvent.change(search, { target: { value: 'rollover' } });
    const options = await screen.findAllByRole('option');
    expect(options.length).toBeGreaterThan(1);
    expect(options[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(options[0].getAttribute('aria-selected')).toBe('false');

    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(options[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search.value).toBe('');
    expect(screen.getByRole('tablist')).toBeDefined();

    fireEvent.change(search, { target: { value: 'zzzz-no-such-setting' } });
    expect(await screen.findByText(/Ничего не найдено|Nothing found/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Сбросить поиск|Reset search/i }));
    expect(search.value).toBe('');
    expect(screen.getByRole('tablist')).toBeDefined();
  });

  it('reserves Ctrl+K for global commands, Ctrl+F for settings and arrows for tabs', async () => {
    render(<SettingsView />);

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(document.activeElement).not.toBe(screen.getByTestId('settings-search-input'));
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const search = screen.getByTestId('settings-search-input');
    expect(document.activeElement).toBe(search);

    const generalTab = screen.getByRole('tab', { name: t.settingsGeneral });
    generalTab.focus();
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowDown' });

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: t.settingsAiTab }).getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(document.getElementById('tab-ai'));
    });
  });

});
