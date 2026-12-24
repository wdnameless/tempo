import React, { useState, useEffect, useTransition, useRef, useCallback } from 'react';
import {
  Sparkles,
  Check,
  RefreshCw,
  Loader2,
  Sliders,
  HardDrive,
  Blocks,
  Keyboard,
  Info,
  ShieldAlert,
  Folder,
  FolderOpen,
  Package,
  RotateCcw,
  AlertTriangle,
  Mic,
  X,
  Bell,
  Plus,
  Zap,
  FileText,
  Brain,
} from 'lucide-react';
import { Toggle } from './ui/Toggle';
import { Slider } from './ui/Slider';
import { ExtensionsSection } from './ExtensionsSection';
import { UserRulesPanel } from './UserRulesPanel';
import { MemoryContextSettings } from './MemoryContextSettings';
import {
  loadNotificationSettings,
  saveNotificationSettings,
  type NotificationSettings,
} from '../services/notificationSettings';
import {
  formatShortcutKeys,
  updateShortcutKeys,
  resetShortcutKeys,
  isCustomShortcut,
  isMacPlatform,
  detectShortcutConflict,
} from '../services/shortcuts';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '../services/platform';
import { openPath } from '@tauri-apps/plugin-opener';
import { isEnabled as isAutostartEnabled, enable as enableAutostart, disable as disableAutostart } from '@tauri-apps/plugin-autostart';
import { ThemeColors, AISettings, DynamicUIConfig } from '../types';

/** The assistant's settings with the defaults filled in. */
const DEFAULT_AI_SETTINGS: AISettings = {
  apiKey: '',
  baseUrl: 'https://openrouter.ai/api/v1',
  model: 'google/gemini-2.0-flash-001',
};
import { type BlockSettings } from '../types/focus';
import { type AccentId } from '../constants/design';
import { rolloverSettings, setRolloverSettings } from '../services/rollover';
import { I18nService, type Translations } from '../services/i18n';
import { StoreService } from '../services/store';
import type { ScreenId } from '../App';
import { AIGateway, keyProviderHint } from '../services/aiGateway';
import { checkForUpdate, currentVersion, detectPortable, installUpdate, type UpdateInfo } from '../services/update';
import {
  loadGeneralSettings,
  saveGeneralSettings,
  migrateLegacyPreferences,
  type GeneralSettings,
} from '../services/generalSettings';
import {
  listModels,
  type ModelInfo,
} from '../services/stt';
import { listShortcuts, type ShortcutDef } from '../services/shortcuts';
import { assetUsage, assetPrune, DEFAULT_MEDIA_LIMIT_BYTES, type AssetUsage } from '../services/assets';
// Settings services
import {
  getSyncStatus,
  setSyncTransport,
  setSyncMedia,
  syncNow,
  loadBackgroundSyncConfig,
  saveBackgroundSyncConfig,
  SyncError,
  type SyncStatus,
  type SyncOutcome,
  type BackgroundSyncConfig,
} from '../services/sync';

import {
  loadLiveSettings,
  saveLiveSettings,
  subscribeLiveSettings,
  LIVE_VOICES,
  EXECUTOR_PRESETS,
  ESCALATION_PRESETS,
  AI_PROVIDER_PRESETS,
  type LiveSettings,
  type ExecutorProvider,
  type VoiceTransport,
} from '../services/liveSettings';
import {
  loadLiveSessions,
  pruneExpiredLiveSessionsNow,
  clearAllLiveSessions,
  subscribeLiveSessions,
} from '../services/liveSessions';
import { LiveVoice } from '../services/liveVoice';
import { findVoiceInCatalog, useLiveVoices } from '../services/liveCatalog';
import { LiveModelPicker } from './LiveModelPicker';
import { vaultRoot, setVaultRoot, pickVaultFolder, openVaultInExplorer } from '../services/vault';
import { reindexVault } from '../services/notes';
export interface SettingsViewProps {
  theme?: ThemeColors;
  accentKey?: AccentId;
  onSelectAccent?: (accent: AccentId) => void;
  aiSettings?: AISettings;
  onUpdateAISettings?: (settings: AISettings) => void;
  onUpdateUI?: (ui: DynamicUIConfig) => void;
  blockSettings?: BlockSettings;
  onBlockSettingsChange?: (next: BlockSettings) => void;
  alarmVolume?: number;
  alarmEnabled?: boolean;
  onAlarmAudioChange?: (vol: number, en: boolean) => void;
  onNavigate?: (tab: ScreenId) => void;
  initialSection?: SettingsSection;
  [key: string]: unknown;
}

export type SettingsSection = 'general' | 'ai' | 'voice' | 'memory' | 'notes' | 'integrations' | 'shortcuts' | 'notifications' | 'about';


/**
 * The sections exposed by SettingsView. The labels are resolved at render time:
 * this array lives outside the component, where there is no translation in scope.
 */
const SECTION_DEFS: Array<{ id: SettingsSection; labelKey: keyof Translations; icon: React.ReactNode }> = [
  { id: 'general', labelKey: 'settingsGeneral', icon: <Sliders className="w-4 h-4" /> },
  { id: 'ai', labelKey: 'settingsAiTab', icon: <Sparkles className="w-4 h-4" /> },
  { id: 'voice', labelKey: 'settingsVoiceTab', icon: <Mic className="w-4 h-4" /> },
  { id: 'memory', labelKey: 'settingsMemoryTab', icon: <Brain className="w-4 h-4" /> },
  { id: 'notes', labelKey: 'settingsNotesTab', icon: <FileText className="w-4 h-4" /> },
  { id: 'integrations', labelKey: 'settingsIntegrationsTab', icon: <Blocks className="w-4 h-4" /> },
  { id: 'shortcuts', labelKey: 'settingsShortcutsTab', icon: <Keyboard className="w-4 h-4" /> },
  { id: 'notifications', labelKey: 'settingsNotificationsTab', icon: <Bell className="w-4 h-4" /> },
  { id: 'about', labelKey: 'settingsAboutTab', icon: <Info className="w-4 h-4" /> },
];

interface SubItemDef {
  id: string;
  labelKey: keyof Translations;
  blockId: string;
}

const SECTION_SUB_ITEMS: Partial<Record<SettingsSection, SubItemDef[]>> = {
  general: [
    { id: 'timer-focus', labelKey: 'settingsTimerFocus', blockId: 'general-timer-focus' },
    { id: 'rollover', labelKey: 'settingsRollover', blockId: 'general-rollover' },
    { id: 'media', labelKey: 'settingsMedia', blockId: 'general-media' },
  ],
};

export const SettingsView: React.FC<SettingsViewProps> = (props) => {
  const {
    aiSettings,
    onUpdateAISettings,
    initialSection = 'general',
  } = props;
  const t = I18nService.t();
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection);
  const [activeSubItem, setActiveSubItem] = useState<string | null>(
    SECTION_SUB_ITEMS[initialSection]?.[0]?.id ?? null,
  );
  const prevInitialSectionRef = useRef(initialSection);
  useEffect(() => {
    if (initialSection !== prevInitialSectionRef.current) {
      prevInitialSectionRef.current = initialSection;
      setActiveSection(initialSection);
      setActiveSubItem(SECTION_SUB_ITEMS[initialSection]?.[0]?.id ?? null);
    }
  }, [initialSection]);
  const contentRef = useRef<HTMLDivElement>(null);
  const [, startTransition] = useTransition();

  const handleSelectSection = (secId: SettingsSection) => {
    startTransition(() => {
      setActiveSection(secId);
      const subs = SECTION_SUB_ITEMS[secId];
      if (subs && subs.length > 0) {
        setActiveSubItem(subs[0].id);
      } else {
        setActiveSubItem(null);
      }
    });
  };

  const handleSubItemClick = (sub: SubItemDef) => {
    setActiveSubItem(sub.id);
    const el = document.getElementById(sub.blockId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [activeSection]);

  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;

    const handleScroll = () => {
      const subItems = SECTION_SUB_ITEMS[activeSection];
      if (!subItems || subItems.length === 0) return;

      if (container.scrollTop + container.clientHeight >= container.scrollHeight - 10) {
        setActiveSubItem(subItems[subItems.length - 1].id);
        return;
      }

      const containerRect = container.getBoundingClientRect();
      let currentId = subItems[0].id;

      for (const item of subItems) {
        const el = document.getElementById(item.blockId);
        if (el) {
          const elRect = el.getBoundingClientRect();
          if (elRect.top - containerRect.top <= 80) {
            currentId = item.id;
          }
        }
      }
      setActiveSubItem(currentId);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', handleScroll);
    };
  }, [activeSection]);

  // General Settings state (loaded synchronously from cache)
  const [general, setGeneral] = useState<GeneralSettings>(() => loadGeneralSettings());
  const [notif, setNotif] = useState<NotificationSettings>(() => loadNotificationSettings());
  const [models, setModels] = useState<ModelInfo[]>([]);

  // Save feedback state
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saved' | 'error'>('idle');
  const [saveErrorMessage, setSaveErrorMessage] = useState<string | null>(null);

  // Asset usage & pruning
  const [mediaStats, setMediaStats] = useState<AssetUsage | null>(null);
  const [isPruning, setIsPruning] = useState<boolean>(false);

  // Notes storage (vault) path settings
  const [notesVaultPath, setNotesVaultPath] = useState<string>('');
  const [notesVaultSaving, setNotesVaultSaving] = useState<boolean>(false);
  const [notesVaultFeedback, setNotesVaultFeedback] = useState<string | null>(null);
  const [notesVaultError, setNotesVaultError] = useState<string | null>(null);

  useEffect(() => {
    if (activeSection !== 'notes') return;
    let alive = true;
    void vaultRoot()
      .then((p) => {
        if (alive) setNotesVaultPath(p || '');
      })
      .catch((err) => {
        if (alive) setNotesVaultError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [activeSection]);

  const handleBrowseNotesFolder = async () => {
    setNotesVaultError(null);
    setNotesVaultFeedback(null);
    try {
      const picked = await pickVaultFolder();
      if (picked) {
        setNotesVaultPath(picked);
      }
    } catch (err) {
      setNotesVaultError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveNotesVaultPath = async () => {
    const trimmed = notesVaultPath.trim();
    if (!trimmed || notesVaultSaving) return;
    setNotesVaultSaving(true);
    setNotesVaultError(null);
    setNotesVaultFeedback(null);
    try {
      const saved = await setVaultRoot(trimmed);
      setNotesVaultPath(saved);
      let indexedCount = 0;
      try {
        const res = await reindexVault();
        indexedCount = res.notes;
      } catch {
        // Reindex failure shouldn't hide the saved folder path
      }
      window.dispatchEvent(new CustomEvent('tempo:vault-changed', { detail: { path: saved } }));
      setNotesVaultFeedback(t.settingsNotesSaved.replace('{count}', String(indexedCount)));
      notifySaved();
    } catch (err) {
      setNotesVaultError(err instanceof Error ? err.message : String(err));
    } finally {
      setNotesVaultSaving(false);
    }
  };


  // Rollover enabled state
  const [rolloverEnabled, setRolloverEnabled] = useState<boolean>(() => {
    const s = rolloverSettings();
    return Boolean((s as { enabled?: boolean }).enabled);
  });

  const handleToggleRollover = async (enabled: boolean) => {
    setRolloverEnabled(enabled);
    try {
      await setRolloverSettings({ enabled });
      notifySaved();
    } catch {
      setSaveStatus('error');
    }
  };
  // Assistant key status
  const [keyStored, setKeyStored] = useState<boolean>(false);
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [isKeySaving, setIsKeySaving] = useState<boolean>(false);
  // AI Model list fetching state
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [isFetchingModels, setIsFetchingModels] = useState<boolean>(false);
  const [fetchModelsError, setFetchModelsError] = useState<string | null>(null);
  const [fetchModelsSuccess, setFetchModelsSuccess] = useState<boolean>(false);
  /** Spreading a partial prop would drop the fields the caller did not mention. */
  const ai = aiSettings ?? DEFAULT_AI_SETTINGS;

  // Live Voice Settings
  const [liveSettings, setLiveSettings] = useState<LiveSettings>(() => loadLiveSettings());
  const [liveInvokeHotkey, setLiveInvokeHotkey] = useState<string>('');
  const [recordingLiveInvokeHotkey, setRecordingLiveInvokeHotkey] = useState(false);
  const [liveInvokeHotkeyError, setLiveInvokeHotkeyError] = useState<string | null>(null);
  const [liveInvokeHotkeySaved, setLiveInvokeHotkeySaved] = useState(false);

  useEffect(() => {
    let active = true;
    if (typeof LiveVoice.getInvokeHotkey === 'function') {
      void LiveVoice.getInvokeHotkey()
        .then((hk) => {
          if (active && typeof hk === 'string') setLiveInvokeHotkey(hk);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  const applyLiveInvokeHotkey = useCallback(async (combo: string) => {
    setLiveInvokeHotkeyError(null);
    setLiveInvokeHotkeySaved(false);
    try {
      const saved =
        typeof LiveVoice.setInvokeHotkey === 'function'
          ? await LiveVoice.setInvokeHotkey(combo)
          : combo;
      setLiveInvokeHotkey(saved);
      setLiveInvokeHotkeySaved(true);
      window.setTimeout(() => setLiveInvokeHotkeySaved(false), 2000);
    } catch (err) {
      setLiveInvokeHotkeyError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (!recordingLiveInvokeHotkey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingLiveInvokeHotkey(false);
        return;
      }
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      const parts: string[] = [];
      if (e.ctrlKey || e.metaKey) parts.push('CommandOrControl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      const rawKey = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
      parts.push(rawKey);
      const combo = parts.join('+');
      setRecordingLiveInvokeHotkey(false);
      void applyLiveInvokeHotkey(combo);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingLiveInvokeHotkey, applyLiveInvokeHotkey]);
  const liveVoiceCatalog = useLiveVoices(liveSettings.model);
  const [liveSessionCount, setLiveSessionCount] = useState<number>(() => loadLiveSessions().length);

  useEffect(() => {
    return subscribeLiveSessions((list) => setLiveSessionCount(list.length));
  }, []);
  const [googleKeyInput, setGoogleKeyInput] = useState('');
  const [isSavingGoogleKey, setIsSavingGoogleKey] = useState(false);
  const [googleKeySaved, setGoogleKeySaved] = useState(false);
  const [isCheckingGoogleKey, setIsCheckingGoogleKey] = useState(false);
  const [googleKeyCheckResult, setGoogleKeyCheckResult] = useState<{ ok: boolean; code?: string | null } | null>(null);
  /** Bumped after a key save so the model picker refetches with the new key. */
  const [liveModelsRefreshKey, setLiveModelsRefreshKey] = useState(0);
  // Dedicated Executor Model settings state
  const [executorKeyInput, setExecutorKeyInput] = useState('');
  const [executorKeySaved, setExecutorKeySaved] = useState(false);
  const [isSavingExecutorKey, setIsSavingExecutorKey] = useState(false);
  const [executorModels, setExecutorModels] = useState<string[]>([]);
  const [isFetchingExecutorModels, setIsFetchingExecutorModels] = useState(false);
  const [executorModelsError, setExecutorModelsError] = useState<string | null>(null);
  // Hindsight persistent memory state
  const [hindsightKeyInput, setHindsightKeyInput] = useState('');
  const [hindsightKeySaved, setHindsightKeySaved] = useState(false);
  const [isSavingHindsightKey, setIsSavingHindsightKey] = useState(false);
  const [isTestingHindsight, setIsTestingHindsight] = useState(false);
  const [hindsightTestResult, setHindsightTestResult] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    let active = true;
    if (typeof LiveVoice.hasExecutorKey === 'function') {
      void LiveVoice.hasExecutorKey()
        .then((has) => {
          if (active) setExecutorKeySaved(has);
        })
        .catch(() => {});
    }
    if (typeof LiveVoice.hasHindsightKey === 'function') {
      void LiveVoice.hasHindsightKey()
        .then((has) => {
          if (active) setHindsightKeySaved(has);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);
  // MCP fleet draft: local until Save, then one validated `mcpServers` patch.
  // Args are edited one per line so an arg containing spaces survives intact.
  const [mcpDraft, setMcpDraft] = useState<
    { name: string; program: string; argsText: string; envText: string; cwd?: string; env?: Record<string, string>; readOnlyTools?: string[] }[]
  >(() =>
    loadLiveSettings().mcpServers.map((s) => ({
      name: s.name,
      program: s.program,
      argsText: s.args.join('\n'),
      envText: s.env ? Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join('\n') : '',
      ...(s.cwd ? { cwd: s.cwd } : {}),
      ...(s.env ? { env: s.env } : {}),
      ...(s.readOnlyTools ? { readOnlyTools: s.readOnlyTools } : {}),
    })),
  );
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpSaved, setMcpSaved] = useState(false);
  const [mcpImportingFile, setMcpImportingFile] = useState(false);
  const [mcpImportSummary, setMcpImportSummary] = useState<string | null>(null);
  const [mcpTestingName, setMcpTestingName] = useState<string | null>(null);
  const [mcpTestStatus, setMcpTestStatus] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [doctorRunning, setDoctorRunning] = useState(false);
  const [diagStatus, setDiagStatus] = useState<string | null>(null);
  const [doctorReport, setDoctorReport] = useState<{
    ok: boolean;
    problems: number;
    checks: Array<{ id: string; label: string; ok: boolean; detail: string }>;
  } | null>(null);
  const mcpSyncedSigRef = useRef<string>('');

  useEffect(() => {
    const unsub = subscribeLiveSettings((next) => {
      setLiveSettings(next);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    const sig = JSON.stringify(liveSettings.mcpServers);
    if (sig !== mcpSyncedSigRef.current) {
      mcpSyncedSigRef.current = sig;
      setMcpDraft(
        liveSettings.mcpServers.map((s) => ({
          name: s.name,
          program: s.program,
          argsText: s.args.join('\n'),
          envText: s.env ? Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join('\n') : '',
          ...(s.cwd ? { cwd: s.cwd } : {}),
          ...(s.env ? { env: s.env } : {}),
          ...(s.readOnlyTools ? { readOnlyTools: s.readOnlyTools } : {}),
        })),
      );
    }
  }, [liveSettings.mcpServers]);

  const handleSaveMcpServers = async () => {
    setMcpError(null);
    setMcpSaved(false);
    if (mcpDraft.some((r) => !r.name.trim() || !r.program.trim())) {
      setMcpError(t.settingsVoiceMcpError.replace('{error}', t.settingsVoiceMcpName + ' / ' + t.settingsVoiceMcpProgram));
      return;
    }
    try {
      const updated = await saveLiveSettings({
        mcpServers: mcpDraft.map((r) => {
          const env: Record<string, string> = {};
          for (const line of r.envText.split(/\r?\n/)) {
            const eq = line.indexOf('=');
            if (eq > 0) {
              const k = line.slice(0, eq).trim();
              if (k) env[k] = line.slice(eq + 1);
            }
          }
          return {
            name: r.name.trim(),
            program: r.program.trim(),
            args: r.argsText
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l.length > 0),
            ...(r.cwd ? { cwd: r.cwd } : {}),
            ...(Object.keys(env).length > 0 ? { env } : {}),
            ...(r.readOnlyTools ? { readOnlyTools: r.readOnlyTools } : {}),
          };
        }),
      });
      setLiveSettings(updated);
      setMcpSaved(true);
    } catch (err: unknown) {
      setMcpError(
        t.settingsVoiceMcpError.replace('{error}', err instanceof Error ? err.message : String(err)),
      );
    }
  };

  const handleImportMcpFile = async () => {
    if (
      mcpImportingFile ||
      typeof LiveVoice.pickMcpConfigFile !== 'function' ||
      typeof LiveVoice.importMcpConfigFile !== 'function'
    ) {
      return;
    }
    setMcpError(null);
    setMcpImportSummary(null);
    try {
      const picked = await LiveVoice.pickMcpConfigFile();
      if (!picked) return;
      setMcpImportingFile(true);
      const res = await LiveVoice.importMcpConfigFile(picked);
      const nextStatus: Record<string, { ok: boolean; text: string }> = {};
      for (const s of res.servers) {
        nextStatus[s.name] = s.ok
          ? { ok: true, text: `OK (${s.toolCount ?? 0} тулов, ${s.latencyMs ?? 0} мс)` }
          : { ok: false, text: s.error ?? 'error' };
      }
      setMcpTestStatus((prev) => ({ ...prev, ...nextStatus }));
      setMcpImportSummary(
        `Импортировано MCP-серверов: ${res.importedCount} (готово к работе: ${res.readyCount})`,
      );
      setLiveSettings(loadLiveSettings());
    } catch (err: unknown) {
      setMcpError(err instanceof Error ? err.message : String(err));
    } finally {
      setMcpImportingFile(false);
    }
  };

  const handleTestMcpServer = async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed || mcpTestingName || typeof LiveVoice.testMcpServer !== 'function') return;
    setMcpTestingName(trimmed);
    setMcpError(null);
    try {
      await handleSaveMcpServers();
      const res = await LiveVoice.testMcpServer(trimmed);
      setMcpTestStatus((prev) => ({
        ...prev,
        [trimmed]: res.ok
          ? { ok: true, text: `OK (${res.toolCount ?? 0} тулов, ${res.latencyMs ?? 0} мс)` }
          : { ok: false, text: res.error ?? 'failed' },
      }));
    } catch (err: unknown) {
      setMcpTestStatus((prev) => ({
        ...prev,
        [trimmed]: { ok: false, text: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setMcpTestingName(null);
    }
  };

  const handleRunLiveDoctor = async () => {
    if (doctorRunning || typeof LiveVoice.doctor !== 'function') return;
    setDoctorRunning(true);
    try {
      const report = await LiveVoice.doctor();
      setDoctorReport(report);
    } catch (err: unknown) {
      setDoctorReport({
        ok: false,
        problems: 1,
        checks: [
          {
            id: 'doctor',
            label: 'Live Doctor',
            ok: false,
            detail: err instanceof Error ? err.message : String(err),
          },
        ],
      });
    } finally {
      setDoctorRunning(false);
    }
  };

  const handleLiveModelChange = async (model: string) => {
    const updated = await saveLiveSettings({ model });
    setLiveSettings(updated);
  };

  const handleLiveVoiceChange = async (voice: string) => {
    const updated = await saveLiveSettings({ voice });
    setLiveSettings(updated);
  };

  // Free-form voice for names outside the prebuilt list (e.g. Gemini 4 voices).
  const [customVoice, setCustomVoice] = useState(() => {
    const current = loadLiveSettings().voice;
    return LIVE_VOICES.includes(current) ? '' : current;
  });

  const handleLiveAccessChange = async (accessLevel: LiveSettings['accessLevel']) => {
    const updated = await saveLiveSettings({ accessLevel });
    setLiveSettings(updated);
  };

  const handleLiveEndpointingChange = async (endpointingMs: number) => {
    const updated = await saveLiveSettings({ endpointingMs });
    setLiveSettings(updated);
  };

  const handleLiveInterruptionChange = async (interruptionMode: LiveSettings['interruptionMode']) => {
    const updated = await saveLiveSettings({ interruptionMode });
    setLiveSettings(updated);
  };

  const handleLiveLanguageChange = async (language: string) => {
    const updated = await saveLiveSettings({ language });
    setLiveSettings(updated);
  };

  const handleLivePatch = async (patch: Partial<LiveSettings>) => {
    const updated = await saveLiveSettings(patch);
    setLiveSettings(updated);
  };

  const handleSaveExecutorKey = async () => {
    if (isSavingExecutorKey) return;
    setIsSavingExecutorKey(true);
    try {
      await LiveVoice.setExecutorKey(executorKeyInput.trim());
      setExecutorKeySaved(executorKeyInput.trim().length > 0);
      setExecutorKeyInput('');
    } finally {
      setIsSavingExecutorKey(false);
    }
  };

  const handleFetchExecutorModels = async () => {
    if (isFetchingExecutorModels) return;
    setIsFetchingExecutorModels(true);
    setExecutorModelsError(null);
    try {
      const list = await LiveVoice.listExecutorModels(
        liveSettings.executorProvider,
        liveSettings.executorBaseUrl,
      );
      setExecutorModels(list);
    } catch (err: unknown) {
      setExecutorModelsError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsFetchingExecutorModels(false);
    }
  };

  const handleSaveHindsightKey = async () => {
    if (isSavingHindsightKey || typeof LiveVoice.setHindsightKey !== 'function') return;
    setIsSavingHindsightKey(true);
    try {
      await LiveVoice.setHindsightKey(hindsightKeyInput.trim());
      setHindsightKeySaved(hindsightKeyInput.trim().length > 0);
      setHindsightKeyInput('');
    } finally {
      setIsSavingHindsightKey(false);
    }
  };

  const handleTestHindsight = async () => {
    if (isTestingHindsight || typeof LiveVoice.hindsightTest !== 'function') return;
    setIsTestingHindsight(true);
    setHindsightTestResult(null);
    try {
      const stats = await LiveVoice.hindsightTest(
        liveSettings.hindsightBaseUrl,
        liveSettings.hindsightBankId,
      );
      setHindsightTestResult({
        ok: stats.ok,
        msg: stats.ok ? `OK · bank "${stats.bankId}"` : 'Unavailable',
      });
    } catch (err: unknown) {
      setHindsightTestResult({
        ok: false,
        msg: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsTestingHindsight(false);
    }
  };

  const handleSaveGoogleKey = async () => {
    if (!googleKeyInput.trim() || isSavingGoogleKey) return;
    setIsSavingGoogleKey(true);
    try {
      await LiveVoice.setKey(googleKeyInput.trim());
      setGoogleKeyInput('');
      setGoogleKeySaved(true);
      setGoogleKeyCheckResult(null);
      LiveVoice.invalidateLiveModels();
      setLiveModelsRefreshKey((n) => n + 1);
    } finally {
      setIsSavingGoogleKey(false);
    }
  };

  const handleCheckGoogleKey = async () => {
    if (isCheckingGoogleKey) return;
    setIsCheckingGoogleKey(true);
    try {
      const res = await LiveVoice.checkKey();
      setGoogleKeyCheckResult(res);
    } catch (err: unknown) {
      const code = err instanceof Error ? err.message : 'error';
      setGoogleKeyCheckResult({ ok: false, code });
    } finally {
      setIsCheckingGoogleKey(false);
    }
  };
  // About & Version
  const [appVersion, setAppVersion] = useState<string>('0.13.0');
  const [isPortable, setIsPortable] = useState<boolean>(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState<boolean>(false);
  const [isInstallingUpdate, setIsInstallingUpdate] = useState<boolean>(false);
  const [dataDir, setDataDir] = useState<string>('');
  const [autostartActive, setAutostartActive] = useState<boolean>(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<'idle' | 'checking' | 'latest' | 'available' | 'error'>('idle');
  const [recordingShortcutId, setRecordingShortcutId] = useState<string | null>(null);
  const [, setShortcutsTick] = useState<number>(0);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  // Sync status & settings
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncFolderInput, setSyncFolderInput] = useState<string>('');
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncOutcome, setSyncOutcome] = useState<SyncOutcome | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [showMediaConfirm, setShowMediaConfirm] = useState<boolean>(false);
  const [bgSync, setBgSync] = useState<BackgroundSyncConfig>(() => loadBackgroundSyncConfig());
  // Migration & initial loads
  useEffect(() => {
    // Run 0.3 -> 0.13 preferences migration once on mount
    void migrateLegacyPreferences();

    // Key existence check
    void AIGateway.hasKey().then((has) => {
      setKeyStored(has);
    });

    // Version & portable detection
    void currentVersion().then((v) => {
      if (v) setAppVersion(v);
    });
    void detectPortable().then((portable) => {
      setIsPortable(portable);
    });

    // Asset media usage
    void assetUsage()
      .then((usage) => setMediaStats(usage))
      .catch(() => setMediaStats(null));

    // Sync status load
    void getSyncStatus()
      .then((status) => {
        setSyncStatus(status);
        if (status.folder) setSyncFolderInput(status.folder);
      })
      .catch(() => {});
    if (isTauri()) {
      void invoke<string>('store_dir').then(setDataDir).catch(() => {});
      void isAutostartEnabled().then(setAutostartActive).catch(() => {});
    }
    void listModels().then(setModels).catch(() => {});
  }, []);
  const notifySaved = () => {
    setSaveStatus('saved');
    setSaveErrorMessage(null);
    const timer = setTimeout(() => setSaveStatus('idle'), 2200);
    return () => clearTimeout(timer);
  };
  const getShortcutLabel = useCallback(
    (sc: ShortcutDef): string => {
      if (!sc.description) return sc.id;
      // SAFETY: sc.description is a key of Translations
      const dict = t as unknown as Record<string, string | undefined>;
      return dict[sc.description] ?? sc.description;
    },
    [t],
  );

  useEffect(() => {
    if (!recordingShortcutId) return;

    const handleRecordKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setRecordingShortcutId(null);
        return;
      }

      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) {
        return;
      }

      const keys: string[] = [];
      if (e.ctrlKey || (!isMacPlatform() && e.metaKey)) keys.push('Ctrl');
      if (e.metaKey && isMacPlatform()) keys.push('⌘');
      if (e.altKey) keys.push('Alt');
      if (e.shiftKey) keys.push('Shift');

      let keyName = e.key.toUpperCase();
      if (e.code === 'Space') keyName = 'Space';
      if (!keys.includes(keyName)) {
        keys.push(keyName);
      }
      const conflict = typeof detectShortcutConflict === 'function' ? detectShortcutConflict(recordingShortcutId, keys) : null;
      if (conflict) {
        const conflictLabel = getShortcutLabel(conflict);
        setConflictNotice(`${t.shortcutConflict}: ${conflictLabel} (${formatShortcutKeys(conflict.keys)})`);
      } else {
        setConflictNotice(null);
      }

      updateShortcutKeys(recordingShortcutId, keys);
      setRecordingShortcutId(null);
      setShortcutsTick((n) => n + 1);
      notifySaved();
    };
    window.addEventListener('keydown', handleRecordKey, true);
    return () => window.removeEventListener('keydown', handleRecordKey, true);
  }, [recordingShortcutId, getShortcutLabel, t.shortcutConflict]);

  const handleToggleAutostart = async () => {
    if (!isTauri()) return;
    try {
      if (autostartActive) {
        await disableAutostart();
        setAutostartActive(false);
      } else {
        await enableAutostart();
        setAutostartActive(true);
      }
      notifySaved();
    } catch (err) {
      setSaveStatus('error');
      setSaveErrorMessage(err instanceof Error ? err.message : 'Autostart toggle failed');
    }
  };

  const handleOpenFolder = async (folderPath: string) => {
    if (!folderPath) return;
    try {
      if (isTauri()) {
        await openPath(folderPath);
      }
    } catch {
      // ignore
    }
  };

  const handleSaveNotif = async (patch: Partial<NotificationSettings>) => {
    const next = { ...notif, ...patch };
    setNotif(next);
    await saveNotificationSettings(patch);
  };

  const handleSaveGeneral = async (patch: Partial<GeneralSettings>) => {
    const next = { ...general, ...patch };
    setGeneral(next);
    try {
      await saveGeneralSettings(patch);
      notifySaved();
    } catch (err) {
      setSaveStatus('error');
      setSaveErrorMessage(err instanceof Error ? err.message : 'Failed to save settings');
    }
  };


  // Sync models list for About tab recognition status
  useEffect(() => {
    if (activeSection === 'about') {
      listModels().then(setModels).catch(() => {});
    }
  }, [activeSection]);

  const handlePruneMedia = async () => {
    setIsPruning(true);
    try {
      await assetPrune(general.mediaLimitBytes || DEFAULT_MEDIA_LIMIT_BYTES);
      const updated = await assetUsage();
      setMediaStats(updated);
      notifySaved();
    } catch (err) {
      setSaveStatus('error');
      setSaveErrorMessage(err instanceof Error ? err.message : 'Pruning failed');
    } finally {
      setIsPruning(false);
    }
  };

  const handleSetSyncTransport = async (kind: 'none' | 'folder', folderPath?: string | null) => {
    setSyncError(null);
    try {
      await setSyncTransport(kind, folderPath);
      const updated = await getSyncStatus();
      setSyncStatus(updated);
      notifySaved();
    } catch (err: unknown) {
      setSyncError(err instanceof SyncError ? err.message : String(err));
    }
  };

  const handleToggleMedia = async (enabled: boolean) => {
    if (enabled && !showMediaConfirm) {
      // Warn before enabling
      setShowMediaConfirm(true);
      return;
    }
    setShowMediaConfirm(false);
    setSyncError(null);
    try {
      await setSyncMedia(enabled);
      const updated = await getSyncStatus();
      setSyncStatus(updated);
      notifySaved();
    } catch (err: unknown) {
      setSyncError(err instanceof SyncError ? err.message : String(err));
    }
  };

  const handleUpdateBgSync = async (patch: Partial<BackgroundSyncConfig>) => {
    const next = await saveBackgroundSyncConfig(patch);
    setBgSync(next);
    notifySaved();
  };

  const handleSyncNow = async () => {
    setIsSyncing(true);
    setSyncError(null);
    setSyncOutcome(null);
    try {
      const outcome = await syncNow();
      setSyncOutcome(outcome);
      const updated = await getSyncStatus();
      setSyncStatus(updated);
      notifySaved();
    } catch (err: unknown) {
      if (err instanceof SyncError) {
        setSyncError(err.message);
      } else if (err instanceof Error) {
        setSyncError(err.message);
      } else {
        setSyncError(String(err));
      }
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSaveApiKey = async () => {
    if (!apiKeyInput.trim()) return;
    setIsKeySaving(true);
    try {
      await AIGateway.setKey(apiKeyInput.trim());
      setKeyStored(true);
      setApiKeyInput('');
      notifySaved();
    } catch (err) {
      setSaveStatus('error');
      setSaveErrorMessage(err instanceof Error ? err.message : 'Failed to store API key');
    } finally {
      setIsKeySaving(false);
    }
  };

  const handleClearApiKey = async () => {
    setIsKeySaving(true);
    try {
      await AIGateway.setKey('');
      setKeyStored(false);
      notifySaved();
    } catch (err) {
      setSaveStatus('error');
      setSaveErrorMessage(err instanceof Error ? err.message : 'Failed to clear API key');
    } finally {
      setIsKeySaving(false);
    }
  };

  const handleFetchModels = async () => {
    setIsFetchingModels(true);
    setFetchModelsError(null);
    setFetchModelsSuccess(false);
    try {
      const list = await AIGateway.listModels(ai.baseUrl);
      if (list && list.length > 0) {
        setFetchedModels(list);
        setFetchModelsSuccess(true);
        const existingRegistry = StoreService.getPreference<string[]>('tempo_ai_models', []);
        const mergedRegistry = Array.from(new Set([...existingRegistry, ...list]));
        await StoreService.setPreference('tempo_ai_models', mergedRegistry);
      } else {
        setFetchModelsError(t.settingsModelsFailed);
      }
    } catch (err) {
      setFetchModelsError(err instanceof Error ? err.message : t.settingsModelsFailed);
    } finally {
      setIsFetchingModels(false);
    }
  };

  const handleCheckUpdate = async () => {
    setIsCheckingUpdate(true);
    setUpdateCheckStatus('checking');
    const startTime = Date.now();
    try {
      const result = await checkForUpdate();
      const elapsed = Date.now() - startTime;
      if (elapsed < 800) {
        await new Promise((resolve) => setTimeout(resolve, 800 - elapsed));
      }
      if (result.status === 'update') {
        setUpdateInfo(result.info);
        setUpdateCheckStatus('available');
      } else if (result.status === 'error') {
        setSaveErrorMessage(result.message);
        setUpdateCheckStatus('error');
      } else {
        setUpdateCheckStatus('latest');
      }
    } catch {
      setUpdateCheckStatus('error');
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateInfo) return;
    setIsInstallingUpdate(true);
    try {
      await installUpdate(updateInfo);
    } catch (err) {
      setSaveStatus('error');
      setSaveErrorMessage(err instanceof Error ? err.message : 'Failed to install update');
      setIsInstallingUpdate(false);
    }
  };


  // Format bytes for media display
  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i] || 'GB'}`;
  };

  return (
    <div
      className="flex flex-col h-full overflow-hidden"
      style={{ backgroundColor: 'var(--bg)', color: 'var(--text)' }}
    >
      {/* Header bar */}
      <div
        className="flex items-center justify-between px-6 py-4 border-b shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div>
          <h1 className="text-xl font-bold tracking-tight">{t.settingsTitle}</h1>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {t.settingsSubtitle}
          </p>
        </div>

        {/* Save indicator */}
        <div className="flex items-center gap-3">
          {saveStatus === 'saved' && (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md"
              style={{
                backgroundColor: 'rgba(34, 197, 94, 0.15)',
                color: '#22c55e',
              }}
            >
              <Check className="w-3.5 h-3.5" />
              {t.settingsSaved}
            </span>
          )}
          {saveStatus === 'error' && (
            <span
              role="alert"
              className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-md"
              style={{
                backgroundColor: 'rgba(239, 68, 68, 0.15)',
                color: '#ef4444',
              }}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              {saveErrorMessage || 'Save failed'}
            </span>
          )}
        </div>
      </div>

      {/* Body: Left column sidebar + Main content pane */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Navigation sidebar (macOS System Settings style) */}
        <aside
          className="w-48 shrink-0 border-r overflow-y-auto p-3 flex flex-col gap-1 select-none"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface)' }}
          role="tablist"
          aria-orientation="vertical"
          aria-label={t.settingsTitle}
        >
          {SECTION_DEFS.map((sec) => {
            const isActive = activeSection === sec.id;
            const subItems = SECTION_SUB_ITEMS[sec.id];
            return (
              <div key={sec.id} className="flex flex-col">
                <button
                  role="tab"
                  id={`tab-${sec.id}`}
                  aria-selected={isActive}
                  aria-controls={`section-${sec.id}`}
                  onClick={() => handleSelectSection(sec.id)}
                  className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left w-full cursor-pointer hover:bg-white/5"
                  style={{
                    backgroundColor: isActive ? 'var(--elevated)' : 'transparent',
                    color: isActive ? 'var(--accent)' : 'var(--text-muted)',
                  }}
                >
                  <span className="shrink-0">{sec.icon}</span>
                  <span className="truncate">{t[sec.labelKey]}</span>
                </button>

                {/* Sub-items for long sections (under active section) */}
                {isActive && subItems && subItems.length > 0 && (
                  <div
                    className="ml-6 pl-3 border-l space-y-0.5 my-1"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    {subItems.map((sub) => {
                      const isSubActive = activeSubItem === sub.id;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          data-testid={`settings-subitem-${sub.id}`}
                          onClick={() => handleSubItemClick(sub)}
                          className="w-full text-left px-2 py-1.5 rounded text-xs transition-colors block truncate cursor-pointer hover:bg-white/5"
                          style={{
                            color: isSubActive ? 'var(--accent)' : 'var(--text-muted)',
                            fontWeight: isSubActive ? 600 : 400,
                            backgroundColor: isSubActive ? 'rgba(255, 255, 255, 0.05)' : 'transparent',
                          }}
                          aria-current={isSubActive ? 'true' : undefined}
                        >
                          {t[sub.labelKey]}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </aside>

        {/* Main content scroll container */}
        <div ref={contentRef} className="flex-1 overflow-y-auto p-7">
          <div className="max-w-4xl w-full mx-auto space-y-7">
            {/* ========================================================================= */}
            {/* 1. GENERAL SECTION                                                        */}
            {/* ========================================================================= */}
            {activeSection === 'general' && (
              <section id="section-general" role="tabpanel" aria-label={t.settingsGeneral} className="space-y-7">
                {/* Timer & Pomodoro Configuration */}
                <div
                  id="general-timer-focus"
                  className="p-5 rounded-xl border space-y-4 scroll-mt-4"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
              <h2 className="text-sm font-semibold tracking-wide" style={{ color: 'var(--text-muted)' }}>
                {t.settingsTimerFocus}
              </h2>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsDefaultMode}
                  </label>
                  <select
                    aria-label={t.settingsDefaultMode}
                    value={general.timerMode}
                    onChange={(e) =>
                      handleSaveGeneral({
                        timerMode: e.target.value as GeneralSettings['timerMode'],
                      })
                    }
                    className="w-full px-3 py-2 rounded-md border text-sm focus:outline-none"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    <option value="pomodoro">{t.settingsModePomodoro}</option>
                    <option value="block">{t.settingsBlockPreset}</option>
                    <option value="stopwatch">{t.settingsModeStopwatch}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsEndSound}
                  </label>
                  <select
                    aria-label={t.settingsEndSound}
                    value={general.endSound}
                    onChange={(e) => handleSaveGeneral({ endSound: e.target.value })}
                    className="w-full px-3 py-2 rounded-md border text-sm focus:outline-none"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    <option value="chime">{t.settingsSoundChime}</option>
                    <option value="bell">{t.settingsSoundBell}</option>
                    <option value="alarm">{t.settingsSoundAlarm}</option>
                    <option value="digital">{t.settingsSoundDigital}</option>
                  </select>
                </div>
              </div>

              {/* Focus and Break Durations */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsFocusMinutes}
                  </label>
                  <input
                    aria-label={t.settingsFocusDurationAria}
                    type="number"
                    min="1"
                    max="180"
                    value={general.focusMinutes}
                    onChange={(e) =>
                      handleSaveGeneral({ focusMinutes: parseInt(e.target.value, 10) || 25 })
                    }
                    className="w-full px-3 py-1.5 rounded-md border text-sm"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsShortBreak}
                  </label>
                  <input
                    aria-label={t.settingsShortBreakAria}
                    type="number"
                    min="1"
                    max="60"
                    value={general.shortBreakMinutes}
                    onChange={(e) =>
                      handleSaveGeneral({ shortBreakMinutes: parseInt(e.target.value, 10) || 5 })
                    }
                    className="w-full px-3 py-1.5 rounded-md border text-sm"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsLongBreak}
                  </label>
                  <input
                    aria-label={t.settingsLongBreakAria}
                    type="number"
                    min="1"
                    max="90"
                    value={general.longBreakMinutes}
                    onChange={(e) =>
                      handleSaveGeneral({ longBreakMinutes: parseInt(e.target.value, 10) || 15 })
                    }
                    className="w-full px-3 py-1.5 rounded-md border text-sm"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsLongBreakEvery}
                  </label>
                  <input
                    aria-label={t.settingsLongBreakEveryAria}
                    type="number"
                    min="1"
                    max="12"
                    value={general.longBreakEvery}
                    onChange={(e) =>
                      handleSaveGeneral({ longBreakEvery: parseInt(e.target.value, 10) || 4 })
                    }
                    className="w-full px-3 py-1.5 rounded-md border text-sm"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Day rollover */}
            <div
              id="general-rollover"
              className="p-5 rounded-xl border space-y-4 scroll-mt-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold tracking-wide" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsRollover}
                  </h2>
                  <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsRolloverHint}
                  </p>
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="toggle-rollover-enabled"
                    aria-label={t.settingsRollover}
                    checked={rolloverEnabled}
                    onChange={(e) => void handleToggleRollover(e.target.checked)}
                    className="w-4 h-4 rounded cursor-pointer"
                  />
                  <span className="text-xs font-medium" style={{ color: 'var(--text)' }}>
                    {rolloverEnabled ? t.settingsEnabled : t.settingsDisabled}
                  </span>
                </label>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsRolloverHour}
                </label>
                <p className="text-xs mb-2" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsRolloverHint}
                </p>
                <select
                  aria-label={t.settingsRolloverHour}
                  value={general.rolloverHour}
                  onChange={(e) =>
                    handleSaveGeneral({ rolloverHour: parseInt(e.target.value, 10) })
                  }
                  className="w-full px-3 py-2 rounded-md border text-sm"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  {Array.from({ length: 24 }).map((_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, '0')}:00 {h < 12 ? 'AM' : 'PM'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Media Usage & Pruning (R43) */}
            <div
              id="general-media"
              className="p-5 rounded-xl border space-y-4 scroll-mt-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold tracking-wide" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsMedia}
                  </h2>
                  <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsMediaHint}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handlePruneMedia}
                  disabled={isPruning}
                  className="px-3 py-1.5 rounded-md border text-xs font-medium transition-colors inline-flex items-center gap-1.5"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  {isPruning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <HardDrive className="w-3.5 h-3.5" />}
                  {t.settingsPruneMedia}
                </button>
              </div>

              <div
                className="p-3 rounded-md border text-sm flex items-center justify-between"
                style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
              >
                <div>
                  <div className="font-medium">
                    {t.settingsMediaUsed.replace('{used}', mediaStats ? formatBytes(mediaStats.total) : '0 B')}
                  </div>
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsMediaLimit.replace('{limit}', formatBytes(general.mediaLimitBytes || DEFAULT_MEDIA_LIMIT_BYTES))}
                  </div>
                </div>
                {mediaStats && (
                  <div className="text-xs text-right" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsCategoriesTracked.replace('{count}', String(Object.keys(mediaStats.by_kind ?? {}).length))}
                  </div>
                )}
              </div>
            </div>

          </section>
        )}
        {/* ========================================================================= */}
        {/* 2. AI SECTION                                                             */}
        {/* ========================================================================= */}
        {activeSection === 'ai' && (
          <section id="section-ai" role="tabpanel" aria-label={t.settingsAiTab} className="space-y-7">
            <UserRulesPanel />

            <div
              className="p-5 rounded-xl border space-y-5"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h2 className="text-sm font-semibold tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsAssistant}
                </h2>
              </div>

              {/* API Key management */}
              <div className="space-y-2">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsApiKey}
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      aria-label={t.settingsApiKeyAria}
                      type="password"
                      placeholder={keyStored ? t.syncApiKeyPlaceholderStored : t.syncApiKeyPlaceholderEmpty}
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      className="w-full px-3 py-2 rounded-md border text-sm font-mono"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveApiKey}
                    disabled={isKeySaving || !apiKeyInput.trim()}
                    className="px-4 py-2 rounded-md text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--bg)',
                      opacity: isKeySaving || !apiKeyInput.trim() ? 0.6 : 1,
                    }}
                  >
                    {isKeySaving ? t.settingsSaving : t.settingsSaveKey}
                  </button>

                  {keyStored && (
                    <button
                      type="button"
                      onClick={handleClearApiKey}
                      disabled={isKeySaving}
                      className="px-3 py-2 rounded-md border text-xs font-medium"
                      style={{
                        backgroundColor: 'transparent',
                        borderColor: 'var(--border)',
                        color: '#ef4444',
                      }}
                    >
                      {t.settingsRemove}
                    </button>
                  )}
                </div>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {keyStored ? t.settingsKeyHidden : t.settingsKeyStored}
                </p>
                {(() => {
                  const hint = keyProviderHint(ai.baseUrl, apiKeyInput);
                  return hint ? (
                    <p className="text-xs" style={{ color: '#f59e0b' }}>
                      {t.settingsKeyMismatch.replace('{provider}', hint)}
                    </p>
                  ) : null;
                })()}
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsKeyOptionalHint}
                </p>
              </div>

              {/* Base URL and Fetch Models */}
              <div className="space-y-3 pt-2 border-t border-[var(--border)]">
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                    Быстрый выбор провайдера (включая OpenCode Go)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {AI_PROVIDER_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`ai-provider-preset-${preset.id}`}
                        onClick={() =>
                          onUpdateAISettings?.({
                            ...ai,
                            baseUrl: preset.baseUrl,
                            model: preset.defaultModel,
                          })
                        }
                        className="px-2.5 py-1 rounded-md text-[11px] font-medium border border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsBaseUrl}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      aria-label={t.settingsBaseUrlAria}
                      type="text"
                      value={ai.baseUrl}
                      onChange={(e) =>
                        onUpdateAISettings?.({
                          ...ai,
                          baseUrl: e.target.value,
                        })
                      }
                      className="flex-1 px-3 py-2 rounded-md border text-sm font-mono"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    />
                    <button
                      type="button"
                      data-testid="fetch-models-button"
                      onClick={handleFetchModels}
                      disabled={isFetchingModels}
                      className="px-3 py-2 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 transition-colors shrink-0"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    >
                      {isFetchingModels ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>{isFetchingModels ? t.settingsFetchingModels : t.settingsFetchModels}</span>
                    </button>
                  </div>
                </div>

                {/* Status or error of model fetch */}
                {fetchModelsError && (
                  <div className="p-2.5 rounded-md bg-red-500/10 border border-red-500/20 text-xs text-red-400" data-testid="fetch-models-error">
                    {fetchModelsError}
                  </div>
                )}
                {fetchModelsSuccess && (
                  <div className="p-2 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-400 flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5" />
                    <span>{t.settingsModelsFetched} ({fetchedModels.length})</span>
                  </div>
                )}
              </div>

              {/* Model Picker & Free-text fallback */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsModel}
                </label>

                {fetchedModels.length > 0 && (
                  <div>
                    <select
                      aria-label={t.syncSelectAiModel}
                      data-testid="ai-model-select"
                      value={ai.model}
                      onChange={(e) =>
                        onUpdateAISettings?.({
                          ...ai,
                          model: e.target.value,
                        })
                      }
                      className="w-full px-3 py-2 rounded-md border text-sm font-mono mb-2"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    >
                      {!fetchedModels.includes(ai.model) && (
                        <option value={ai.model}>{ai.model} (current)</option>
                      )}
                      {fetchedModels.map((m) => (
                        <option key={m} value={m}>
                          {m} {m === ai.model ? '✓' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <input
                    aria-label={t.settingsModelAria}
                    data-testid="ai-model-input"
                    type="text"
                    placeholder={t.syncAiModelPlaceholder}
                    value={ai.model}
                    onChange={(e) =>
                      onUpdateAISettings?.({
                        ...ai,
                        model: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-md border text-sm font-mono"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                  <p className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsCustomModelHint}
                  </p>
                </div>

                {ai.baseUrl.trim() && (
                  <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]">
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {liveSettings.executorMode === 'external' &&
                      liveSettings.executorBaseUrl.trim() === ai.baseUrl.trim() &&
                      liveSettings.executorModel.trim() === (ai.model.trim() || liveSettings.executorModel.trim())
                        ? `Live уже использует этот провайдер (${liveSettings.executorModel}${liveSettings.thinVoiceRouting ? ', Тонкий голос' : ''})`
                        : 'Подключить этот провайдер как основной исполнитель Live (Tier 1 + Тонкий голос)'}
                    </span>
                    <button
                      type="button"
                      data-testid="ai-sync-to-live-executor-btn"
                      onClick={() =>
                        void handleLivePatch({
                          executorMode: 'external',
                          executorProvider: ai.baseUrl.toLowerCase().includes('generativelanguage')
                            ? 'gemini'
                            : 'openai_compatible',
                          executorBaseUrl: ai.baseUrl.trim(),
                          executorModel: ai.model.trim() || 'deepseek-v4.1-flash',
                          thinVoiceRouting: true,
                        })
                      }
                      className="px-3 py-1.5 rounded-md text-xs font-semibold border border-violet-500/40 bg-violet-500/15 text-violet-200 hover:border-violet-400 transition-colors cursor-pointer shrink-0"
                    >
                      Использовать и в Live (Тонкий голос)
                    </button>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}
        {/* ========================================================================= */}
        {/* VOICE SECTION (Live Agent: Conversation Model vs Executor Model)          */}
        {/* ========================================================================= */}
        {activeSection === 'voice' && (
          <section id="section-voice" role="tabpanel" aria-label={t.settingsVoiceTab} className="space-y-6">
            {/* Architecture overview banner */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl border border-sky-500/30 bg-sky-500/[0.06] space-y-1">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-sky-500/20 text-sky-300">
                    1 · Live-модель
                  </span>
                  <span className="text-xs font-semibold text-[var(--text)]">Голосовой диалог</span>
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Слушает микрофон, понимает речь и отвечает голосом с минимальной задержкой.
                </p>
              </div>
              <div className="p-3.5 rounded-xl border border-violet-500/30 bg-violet-500/[0.06] space-y-1">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-violet-500/20 text-violet-300">
                    2 · Executor-модель
                  </span>
                  <span className="text-xs font-semibold text-[var(--text)]">Действия и инструменты</span>
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Управляет ПК (UIA/OCR/клики), анализирует файлы/код, запускает команды и MCP.
                </p>
              </div>
            </div>

            {/* CARD 1: Live Conversation Model */}
            <div
              data-testid="voice-live-model-card"
              className="p-5 rounded-xl border space-y-5"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'rgba(56, 189, 248, 0.28)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
                <div className="flex items-center gap-2">
                  <Mic className="w-4 h-4 text-sky-400" />
                  <h2 className="text-sm font-semibold text-[var(--text)]">
                    1. Live-модель · Голосовой диалог
                  </h2>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-sky-500/15 text-sky-300 border border-sky-500/25">
                  {liveSettings.voiceTransport === 'local_stt' ? 'Local STT ($0 idle)' : liveSettings.model}
                </span>
              </div>

              {/* Google API Key */}
              <div className="space-y-2">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceGoogleKey}
                </label>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      data-testid="voice-google-key-input"
                      type="password"
                      placeholder={t.settingsVoiceGoogleKeyPlaceholder}
                      value={googleKeyInput}
                      onChange={(e) => setGoogleKeyInput(e.target.value)}
                      className="w-full px-3 py-2 rounded-md border text-sm font-mono"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    data-testid="voice-google-key-save-btn"
                    onClick={handleSaveGoogleKey}
                    disabled={isSavingGoogleKey || !googleKeyInput.trim()}
                    className="px-4 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--bg)',
                    }}
                  >
                    {isSavingGoogleKey ? t.settingsSaving : t.settingsSaveKey}
                  </button>
                  <button
                    type="button"
                    data-testid="voice-google-key-check-btn"
                    onClick={handleCheckGoogleKey}
                    disabled={isCheckingGoogleKey}
                    className="px-3 py-2 rounded-md border text-xs font-medium cursor-pointer transition-colors"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    {isCheckingGoogleKey ? t.settingsVoiceCheckingKey : t.settingsVoiceCheckKey}
                  </button>
                </div>
                {googleKeyCheckResult && (
                  <div data-testid="voice-key-check-result" className="text-xs pt-1">
                    {googleKeyCheckResult.ok ? (
                      <span className="text-emerald-500 font-medium">ok</span>
                    ) : (
                      <span className="text-[var(--danger)] font-mono">{googleKeyCheckResult.code || 'error'}</span>
                    )}
                  </div>
                )}
                {googleKeySaved && !googleKeyCheckResult && (
                  <p className="text-xs text-emerald-500">{t.settingsKeyStored}</p>
                )}
              </div>

              {/* Model select */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceModel}
                </label>
                <LiveModelPicker
                  key={liveModelsRefreshKey}
                  testId="voice-model-select"
                  value={liveSettings.model}
                  onChange={(model) => void handleLiveModelChange(model)}
                  selectClassName="flex-1 min-w-0 w-full px-3 py-2 rounded-md border text-sm font-mono cursor-pointer"
                  selectStyle={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                />
              </div>

              {/* Voice transport selector (Gemini Live vs $0-idle Local STT) */}
              <div
                data-testid="voice-transport-section"
                className="space-y-1.5 pt-3 border-t border-[var(--border)]"
              >
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceTransport}
                </label>
                <select
                  data-testid="voice-transport-select"
                  value={liveSettings.voiceTransport}
                  onChange={(e) => void handleLivePatch({ voiceTransport: e.target.value as VoiceTransport })}
                  className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value="gemini_live">{t.settingsVoiceTransportGemini}</option>
                  <option value="local_stt">{t.settingsVoiceTransportLocal}</option>
                </select>
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceTransportHint}
                </p>
              </div>

              {/* Voice select */}
              <div className="space-y-2 pt-3 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceVoice}
                </label>
                {(() => {
                  const voices = liveVoiceCatalog.voices;
                  const trimmedCustom = customVoice.trim();
                  const customInCatalog = trimmedCustom.length > 0 && Boolean(findVoiceInCatalog(voices, trimmedCustom));
                  const matchedSaved = findVoiceInCatalog(voices, liveSettings.voice);
                  const savedInCatalog = Boolean(matchedSaved);
                  const useCustomOption =
                    trimmedCustom.length > 0 &&
                    !customInCatalog &&
                    trimmedCustom === liveSettings.voice;
                  const savedOnlyCustom =
                    !useCustomOption && liveSettings.voice.length > 0 && !savedInCatalog;
                  const selectValue = useCustomOption ? 'custom' : (matchedSaved?.id ?? liveSettings.voice);
                  return (
                    <>
                      <select
                        data-testid="voice-voice-select"
                        data-voice-source={liveVoiceCatalog.source ?? 'pending'}
                        data-voice-fallback={liveVoiceCatalog.fallback ? 'true' : undefined}
                        value={selectValue}
                        onChange={(e) => {
                          const next = e.target.value;
                          if (next === 'custom') {
                            if (trimmedCustom) void handleLiveVoiceChange(trimmedCustom);
                            return;
                          }
                          setCustomVoice('');
                          void handleLiveVoiceChange(next);
                        }}
                        className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                        style={{
                          backgroundColor: 'var(--elevated)',
                          borderColor: 'var(--border)',
                          color: 'var(--text)',
                        }}
                      >
                        {voices.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.displayName && v.displayName !== v.id ? `${v.displayName} · ${v.id}` : v.id}
                          </option>
                        ))}
                        {useCustomOption && (
                          <option key="custom" value="custom">
                            {trimmedCustom} ({t.settingsVoiceCustomVoice})
                          </option>
                        )}
                        {savedOnlyCustom && (
                          <option key="saved-voice" value={liveSettings.voice}>
                            {liveSettings.voice} ({t.liveModelsSaved})
                          </option>
                        )}
                      </select>
                      {liveVoiceCatalog.loading && (
                        <p data-testid="voice-voice-loading" className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t.liveModelsLoading}
                        </p>
                      )}
                      {liveVoiceCatalog.fallback && (
                        <p
                          data-testid="voice-voice-fallback"
                          title={liveVoiceCatalog.error ?? undefined}
                          className="text-[11px] flex flex-wrap items-center gap-2"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <span>Резервный статический список голосов (официальный каталог Google).</span>
                          <button
                            type="button"
                            data-testid="voice-voice-retry"
                            onClick={() => liveVoiceCatalog.refresh(true)}
                            className="px-2 py-0.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] cursor-pointer"
                          >
                            {t.liveModelsRetry}
                          </button>
                        </p>
                      )}
                    </>
                  );
                })()}
                <input
                  data-testid="voice-voice-custom"
                  aria-label={t.settingsVoiceCustomVoice}
                  type="text"
                  value={customVoice}
                  placeholder={t.settingsVoiceCustomVoice}
                  onChange={(e) => {
                    setCustomVoice(e.target.value);
                    if (e.target.value.trim()) void handleLiveVoiceChange(e.target.value.trim());
                  }}
                  className="w-full px-3 py-2 rounded-md border text-sm font-mono"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                />
              </div>
            </div>

            {/* CARD 2: Intuitive 2-Mode AI Architecture + Turbo Mode */}
            <div
              data-testid="voice-executor-section"
              className="p-5 rounded-xl border space-y-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'rgba(139, 92, 246, 0.30)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-violet-400" />
                  <h2 className="text-sm font-semibold text-[var(--text)]">
                    2. Режим работы AI и управление ПК
                  </h2>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-violet-500/15 text-violet-300 border border-violet-500/25">
                  {liveSettings.executorMode === 'external'
                    ? `Исполнитель: ${liveSettings.executorModel}`
                    : 'Голосовая модель сама'}
                </span>
              </div>

              {/* Two clear visual AI operating modes */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="voice-executor-mode-cards">
                <button
                  type="button"
                  data-testid="voice-mode-card-same"
                  aria-pressed={liveSettings.executorMode === 'same'}
                  onClick={() =>
                    void handleLivePatch({
                      executorMode: 'same',
                      thinVoiceRouting: false,
                    })
                  }
                  className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer space-y-1.5 ${
                    liveSettings.executorMode === 'same'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/40 shadow-xs'
                      : 'border-[var(--border)] bg-[var(--elevated)]/40 hover:border-[var(--accent)]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                      <Mic className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span>Голосовая модель всё сама</span>
                    </div>
                    {liveSettings.executorMode === 'same' && (
                      <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    )}
                  </div>
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Gemini Live сама разговаривает и напрямую вызывает инструменты. Проще всего для простых команд и бесед.
                  </p>
                </button>

                <button
                  type="button"
                  data-testid="voice-mode-card-external"
                  aria-pressed={liveSettings.executorMode === 'external'}
                  onClick={() =>
                    void handleLivePatch({
                      executorMode: 'external',
                      thinVoiceRouting: true,
                    })
                  }
                  className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer space-y-1.5 ${
                    liveSettings.executorMode === 'external'
                      ? 'border-violet-400 bg-violet-500/12 shadow-xs'
                      : 'border-[var(--border)] bg-[var(--elevated)]/40 hover:border-violet-400/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                      <Sparkles className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                      <span>Голос + Исполнитель ПК</span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-wide bg-violet-500/20 text-violet-300 shrink-0">
                      Лучше для ПК
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Голосовая модель только быстро общается, а выбранная вами модель (OpenCode Go, DeepSeek, Gemini Flash и др.) точно управляет ПК, файлами и Obsidian.
                  </p>
                </button>
              </div>

              {/* Prominent Turbo Mode (Auto-Approve) switch */}
              <div
                className={`p-3 rounded-xl border flex items-center justify-between gap-3 transition-colors ${
                  liveSettings.autoApprove
                    ? 'border-amber-500/50 bg-amber-500/10'
                    : 'border-[var(--border)] bg-[var(--elevated)]/40'
                }`}
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text)]">
                    <Zap className={`w-3.5 h-3.5 ${liveSettings.autoApprove ? 'text-amber-400 fill-amber-400/30' : 'text-[var(--text-muted)]'}`} />
                    <span>Турбо-режим (Auto-Approve)</span>
                  </div>
                  <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                    Автоматически одобряет действия агента (Obsidian, файлы, приложения, GUI, команды) без всплывающих подтверждений. Защита от разрушительных команд остаётся активной.
                  </p>
                </div>
                <input
                  type="checkbox"
                  data-testid="voice-turbo-mode-toggle"
                  checked={liveSettings.autoApprove}
                  onChange={(e) => {
                    const next = e.target.checked;
                    void handleLivePatch(
                      next
                        ? { autoApprove: true, accessLevel: 'full' }
                        : { autoApprove: false, accessLevel: 'ask' },
                    );
                  }}
                  className="h-4 w-4 accent-amber-500 cursor-pointer shrink-0"
                />
              </div>

                {liveSettings.executorMode === 'external' && (
                  <div className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]/50 p-3.5">
                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        Быстрый выбор провайдера для исполнителя
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {ai.baseUrl.trim() && (
                          <button
                            type="button"
                            data-testid="voice-executor-use-ai-provider"
                            onClick={() =>
                              void handleLivePatch({
                                executorMode: 'external',
                                executorProvider: ai.baseUrl.toLowerCase().includes('generativelanguage')
                                  ? 'gemini'
                                  : 'openai_compatible',
                                executorBaseUrl: ai.baseUrl.trim(),
                                executorModel: ai.model.trim() || 'deepseek-v4.1-flash',
                                thinVoiceRouting: true,
                              })
                            }
                            className="px-2.5 py-1 rounded-md text-[11px] font-semibold border border-violet-500/40 bg-violet-500/15 text-violet-200 hover:border-violet-400 transition-colors cursor-pointer"
                          >
                            Взять из «Настройки → AI» ({ai.model || ai.baseUrl})
                          </button>
                        )}
                        {EXECUTOR_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            data-testid={`voice-executor-preset-${preset.id}`}
                            onClick={() =>
                              void handleLivePatch({
                                executorProvider: preset.provider,
                                executorBaseUrl: preset.baseUrl,
                                executorModel: preset.defaultModel,
                              })
                            }
                            className="px-2 py-1 rounded-md text-[11px] font-medium border border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                          {t.settingsVoiceExecutorProvider}
                        </label>
                        <select
                          data-testid="voice-executor-provider-select"
                          value={liveSettings.executorProvider}
                          onChange={(e) =>
                            void handleLivePatch({ executorProvider: e.target.value as ExecutorProvider })
                          }
                          className="w-full px-2.5 py-1.5 rounded-md border text-xs cursor-pointer"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        >
                          <option value="gemini">Google Gemini REST</option>
                          <option value="openai_compatible">OpenAI-compatible / OpenCode Go / OpenRouter / Ollama</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                          {t.settingsVoiceExecutorBaseUrl}
                        </label>
                        <input
                          data-testid="voice-executor-baseurl-input"
                          type="text"
                          value={liveSettings.executorBaseUrl}
                          onChange={(e) => void handleLivePatch({ executorBaseUrl: e.target.value })}
                          className="w-full px-2.5 py-1.5 rounded-md border text-xs font-mono"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        {t.settingsVoiceExecutorModel}
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          data-testid="voice-executor-model-input"
                          type="text"
                          value={liveSettings.executorModel}
                          onChange={(e) => void handleLivePatch({ executorModel: e.target.value })}
                          placeholder="gemini-2.5-flash / deepseek-v4.1-flash"
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md border text-xs font-mono"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        />
                        <button
                          type="button"
                          data-testid="voice-executor-fetch-models-btn"
                          disabled={isFetchingExecutorModels}
                          onClick={() => void handleFetchExecutorModels()}
                          className="px-2.5 py-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          {t.settingsVoiceExecutorFetchModels}
                        </button>
                      </div>
                      {executorModels.length > 0 && (
                        <select
                          data-testid="voice-executor-models-select"
                          value={executorModels.includes(liveSettings.executorModel) ? liveSettings.executorModel : ''}
                          onChange={(e) => {
                            if (e.target.value) void handleLivePatch({ executorModel: e.target.value });
                          }}
                          className="w-full px-2.5 py-1.5 rounded-md border text-xs font-mono cursor-pointer"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        >
                          <option value="">— {executorModels.length} —</option>
                          {executorModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      )}
                      {executorModelsError && (
                        <p className="text-[11px] text-[var(--danger)]">{executorModelsError}</p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        {t.settingsVoiceExecutorKey}
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          data-testid="voice-executor-key-input"
                          type="password"
                          value={executorKeyInput}
                          onChange={(e) => setExecutorKeyInput(e.target.value)}
                          placeholder={t.settingsVoiceExecutorKeyPlaceholder}
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md border text-xs font-mono"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        />
                        <button
                          type="button"
                          data-testid="voice-executor-key-save-btn"
                          disabled={isSavingExecutorKey}
                          onClick={() => void handleSaveExecutorKey()}
                          className="px-2.5 py-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          {t.settingsSaveKey}
                        </button>
                      </div>
                      {executorKeySaved && (
                        <p className="text-[11px] text-emerald-500">{t.settingsVoiceExecutorKeySaved}</p>
                      )}
                    </div>

                    {/* Advanced options tucked cleanly inside collapsible disclosure */}
                    <details className="pt-2 border-t border-[var(--border)] group">
                      <summary className="text-[11px] font-medium cursor-pointer select-none list-none flex items-center justify-between text-[var(--text-muted)] hover:text-[var(--text)]">
                        <span>Расширенные параметры (Thin Voice и Vision-эскалация)</span>
                        <span className="text-[10px] font-mono opacity-75">
                          {liveSettings.thinVoiceRouting ? 'Thin ON' : 'Thin OFF'} · {liveSettings.escalationModel}
                        </span>
                      </summary>

                      <div className="mt-3 space-y-3">
                        {/* Thin Voice Routing toggle */}
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-0.5">
                            <span className="block text-xs font-medium text-[var(--text)]">
                              Режим «Тонкий голос» (Thin Voice)
                            </span>
                            <span className="block text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                              Голосовая модель только общается и передаёт задачи в выбранный исполнитель, не пытаясь сама нажимать кнопки и переписывать файлы.
                            </span>
                          </div>
                          <input
                            type="checkbox"
                            data-testid="voice-thin-routing-toggle"
                            checked={liveSettings.thinVoiceRouting}
                            onChange={(e) => void handleLivePatch({ thinVoiceRouting: e.target.checked })}
                            className="mt-1 h-4 w-4 accent-[var(--accent)] cursor-pointer shrink-0"
                          />
                        </div>

                        {/* Tier 2 Vision / CUA Escalation Model */}
                        <div className="pt-2.5 border-t border-[var(--border)]/70 space-y-2.5">
                          <div className="space-y-0.5">
                            <span className="block text-xs font-medium text-[var(--text)]">
                              Tier 2 · Модель эскалации (Vision / сложный GUI)
                            </span>
                            <span className="block text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                              Подключается автоматически со скриншотом, если основная модель не нашла элемент на экране.
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {ESCALATION_PRESETS.map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                data-testid={`voice-escalation-preset-${preset.id}`}
                                onClick={() =>
                                  void handleLivePatch({
                                    escalationProvider: preset.provider,
                                    escalationBaseUrl: preset.baseUrl,
                                    escalationModel: preset.defaultModel,
                                  })
                                }
                                className="px-2 py-1 rounded-md text-[11px] font-medium border border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <select
                              data-testid="voice-escalation-provider-select"
                              value={liveSettings.escalationProvider}
                              onChange={(e) =>
                                void handleLivePatch({ escalationProvider: e.target.value as ExecutorProvider })
                              }
                              className="w-full px-2.5 py-1.5 rounded-md border text-xs cursor-pointer"
                              style={{
                                backgroundColor: 'var(--elevated)',
                                borderColor: 'var(--border)',
                                color: 'var(--text)',
                              }}
                            >
                              <option value="gemini">Google Gemini Vision</option>
                              <option value="openai_compatible">OpenAI-compatible / Ollama / OpenRouter</option>
                            </select>
                            <input
                              data-testid="voice-escalation-model-input"
                              type="text"
                              value={liveSettings.escalationModel}
                              onChange={(e) => void handleLivePatch({ escalationModel: e.target.value })}
                              placeholder="gemini-2.5-flash / qwen3-vl:4b-instruct"
                              className="w-full px-2.5 py-1.5 rounded-md border text-xs font-mono"
                              style={{
                                backgroundColor: 'var(--elevated)',
                                borderColor: 'var(--border)',
                                color: 'var(--text)',
                              }}
                            />
                          </div>
                          <input
                            data-testid="voice-escalation-baseurl-input"
                            type="text"
                            value={liveSettings.escalationBaseUrl}
                            onChange={(e) => void handleLivePatch({ escalationBaseUrl: e.target.value })}
                            placeholder="https://generativelanguage.googleapis.com/v1beta"
                            className="w-full px-2.5 py-1.5 rounded-md border text-xs font-mono"
                            style={{
                              backgroundColor: 'var(--elevated)',
                              borderColor: 'var(--border)',
                              color: 'var(--text)',
                            }}
                          />
                        </div>
                      </div>
                    </details>
                  </div>
                )}
            </div>

            {/* CARD 3: OS Control, Timings & Optimizations */}
            <div
              className="p-5 rounded-xl border space-y-5"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center gap-2 pb-1">
                <Sliders className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h2 className="text-sm font-semibold text-[var(--text)]">
                  3. Управление ПК, тайминги и память
                </h2>
              </div>

              {/* Access level select */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceAccess}
                </label>
                <select
                  data-testid="voice-access-select"
                  value={liveSettings.accessLevel}
                  onChange={(e) => handleLiveAccessChange(e.target.value as LiveSettings['accessLevel'])}
                  className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value="ask">{t.settingsVoiceAccessAsk}</option>
                  <option value="apps">{t.settingsVoiceAccessApps}</option>
                  <option value="full">{t.settingsVoiceAccessFull}</option>
                </select>
              </div>

              {/* Endpointing delay */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceEndpointing}
                </label>
                <select
                  data-testid="voice-endpointing-select"
                  value={liveSettings.endpointingMs}
                  onChange={(e) => handleLiveEndpointingChange(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value={0}>{t.settingsVoiceEndpointingOff}</option>
                  <option value={400}>400 ms</option>
                  <option value={800}>800 ms</option>
                  <option value={1500}>1500 ms</option>
                </select>
              </div>

              {/* VAD silence pause */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceVadSilence}
                </label>
                <select
                  data-testid="voice-vad-silence-select"
                  value={liveSettings.vadSilenceMs}
                  onChange={(e) => void handleLivePatch({ vadSilenceMs: Number(e.target.value) })}
                  className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value={300}>300 ms</option>
                  <option value={500}>500 ms</option>
                  <option value={800}>800 ms</option>
                  <option value={1100}>1100 ms (Recommended)</option>
                  <option value={1500}>1500 ms</option>
                  <option value={2000}>2000 ms</option>
                  <option value={2500}>2500 ms</option>
                </select>
              </div>

              {/* Computer control & optimization toggles */}
              <div
                data-testid="voice-control-optimization-section"
                className="space-y-2.5 pt-3 border-t border-[var(--border)]"
              >
                <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                  {t.settingsVoiceControlTitle}
                </div>
                {(
                  [
                    ['frameDedup', t.settingsVoiceFrameDedup, t.settingsVoiceFrameDedupHint, 'voice-frame-dedup-toggle'],
                    ['postActionScreenshot', t.settingsVoicePostActionFrame, t.settingsVoicePostActionFrameHint, 'voice-post-action-toggle'],
                    ['takeoverGuard', t.settingsVoiceTakeoverGuard, t.settingsVoiceTakeoverGuardHint, 'voice-takeover-guard-toggle'],
                    ['smoothMouse', t.settingsVoiceSmoothMouse, t.settingsVoiceSmoothMouseHint, 'voice-smooth-mouse-toggle'],
                    ['parkWindowOnClick', t.settingsVoiceParkWindow, t.settingsVoiceParkWindowHint, 'voice-park-window-toggle'],
                    ['ocrGrounding', t.settingsVoiceOcrGrounding, t.settingsVoiceOcrGroundingHint, 'voice-ocr-grounding-toggle'],
                    ['fastLocalCommands', t.settingsVoiceFastLocal, t.settingsVoiceFastLocalHint, 'voice-fast-local-toggle'],
                    ['speechGatedVision', t.settingsVoiceSpeechGated, t.settingsVoiceSpeechGatedHint, 'voice-speech-gated-toggle'],
                    ['globalEscapeStop', t.settingsVoiceGlobalEsc, t.settingsVoiceGlobalEscHint, 'voice-global-esc-toggle'],
                    ['autoOpenHud', t.settingsVoiceAutoOpenHud, t.settingsVoiceAutoOpenHudHint, 'voice-auto-open-hud-toggle'],
                    ['overlayInvisibleToCapture', t.settingsVoiceOverlayInvisible, t.settingsVoiceOverlayInvisibleHint, 'voice-overlay-invisible-toggle'],
                    ['headphonesMode', t.settingsVoiceHeadphonesMode, t.settingsVoiceHeadphonesModeHint, 'voice-headphones-mode-toggle'],
                    ['privateMode', t.settingsVoicePrivateMode, t.settingsVoicePrivateModeHint, 'voice-private-mode-toggle'],
                    ['narrationMode', t.settingsVoiceNarrationMode, t.settingsVoiceNarrationModeHint, 'voice-narration-mode-toggle'],
                    ['microJudgeEnabled', t.settingsVoiceMicroJudge, t.settingsVoiceMicroJudgeHint, 'voice-micro-judge-toggle'],
                    ['mcpServerEnabled', t.settingsVoiceLocalMcpServer, t.settingsVoiceLocalMcpServerHint, 'voice-mcp-server-toggle'],
                  ] as const
                ).map(([field, label, hint, testId]) => (
                  <label key={field} className="flex items-start justify-between gap-3 cursor-pointer">
                    <div>
                      <div className="text-xs font-medium" style={{ color: 'var(--text)' }}>
                        {label}
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {hint}
                      </div>
                    </div>
                    <input
                      data-testid={testId}
                      type="checkbox"
                      checked={liveSettings[field]}
                      onChange={(e) => void handleLivePatch({ [field]: e.target.checked })}
                      className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer shrink-0"
                    />
                  </label>
                ))}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[var(--border)]">
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceMicroJudgeModel}
                    </span>
                    <input
                      data-testid="voice-micro-judge-model-input"
                      type="text"
                      value={liveSettings.microJudgeModel}
                      onChange={(e) => void handleLivePatch({ microJudgeModel: e.target.value })}
                      className="w-full px-2 py-1 rounded border text-xs bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceCdpPort}
                    </span>
                    <input
                      data-testid="voice-cdp-port-input"
                      type="number"
                      min={1024}
                      max={65535}
                      value={liveSettings.cdpPort}
                      onChange={(e) => void handleLivePatch({ cdpPort: Number(e.target.value) })}
                      className="w-full px-2 py-1 rounded border text-xs bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceLocalMcpPort}
                    </span>
                    <input
                      data-testid="voice-mcp-server-port-input"
                      type="number"
                      min={1024}
                      max={65535}
                      value={liveSettings.mcpServerPort}
                      onChange={(e) => void handleLivePatch({ mcpServerPort: Number(e.target.value) })}
                      className="w-full px-2 py-1 rounded border text-xs bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"
                    />
                  </label>
                </div>

                {/* Skydive-style Ambient Intent Filter */}
                <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                  <div>
                    <div className="text-xs font-medium" style={{ color: 'var(--text)' }}>
                      {t.settingsVoiceAmbientFilter}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceAmbientFilterHint}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5" data-testid="voice-ambient-filter-selector">
                    {(
                      [
                        ['off', t.settingsVoiceAmbientFilterOff],
                        ['smart', t.settingsVoiceAmbientFilterSmart],
                        ['wake_word', t.settingsVoiceAmbientFilterWake],
                      ] as const
                    ).map(([mode, label]) => {
                      const active = liveSettings.ambientFilterMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          data-testid={`voice-ambient-filter-${mode}`}
                          onClick={() => void handleLivePatch({ ambientFilterMode: mode })}
                          className={`px-2 py-1.5 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {liveSettings.ambientFilterMode !== 'off' && (
                    <label className="block space-y-1">
                      <span className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        {t.settingsVoiceWakeWords}
                      </span>
                      <input
                        data-testid="voice-wake-words-input"
                        type="text"
                        value={liveSettings.wakeWords}
                        onChange={(e) => void handleLivePatch({ wakeWords: e.target.value })}
                        placeholder="Темпо, Tempo"
                        className="w-full px-2.5 py-1.5 rounded border text-xs bg-[var(--surface)] border-[var(--border)] text-[var(--text)]"
                      />
                      <span className="block text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {t.settingsVoiceWakeWordsHint}
                      </span>
                    </label>
                  )}
                </div>
              </div>

              {/* Coding Subagent Role & Custom Operator Instructions */}
              <div
                data-testid="voice-coder-role-section"
                className="space-y-3 pt-3 border-t border-[var(--border)]"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceCoderProvider}
                    </label>
                    <select
                      data-testid="voice-coder-provider-select"
                      value={liveSettings.coderProvider}
                      onChange={(e) => void handleLivePatch({ coderProvider: e.target.value })}
                      className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    >
                      <option value="auto">Auto (Paseo default)</option>
                      <option value="claude">Claude Code</option>
                      <option value="codex">OpenAI Codex</option>
                      <option value="opencode">OpenCode</option>
                      <option value="hermes">Hermes Agent</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceCoderModel}
                    </label>
                    <input
                      data-testid="voice-coder-model-input"
                      type="text"
                      value={liveSettings.coderModel}
                      onChange={(e) => void handleLivePatch({ coderModel: e.target.value })}
                      placeholder="claude-sonnet-4-6 / o3-mini"
                      className="w-full px-3 py-2 rounded-md border text-xs font-mono"
                      style={{
                        backgroundColor: 'var(--elevated)',
                        borderColor: 'var(--border)',
                        color: 'var(--text)',
                      }}
                    />
                  </div>
                </div>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceCoderHint}
                </p>

                <div className="space-y-1">
                  <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsVoiceCustomInstructions}
                  </label>
                  <textarea
                    data-testid="voice-custom-instructions-input"
                    rows={3}
                    value={liveSettings.customInstructions}
                    onChange={(e) => void handleLivePatch({ customInstructions: e.target.value })}
                    placeholder="Например: Всегда используй bun и cargo clippy; отвечай кратко."
                    className="w-full px-3 py-2 rounded-md border text-xs leading-relaxed resize-y"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsVoiceCustomInstructionsHint}
                  </p>
                </div>
              </div>

              {/* Hindsight Persistent Memory Integration */}
              <div
                data-testid="voice-hindsight-section"
                className="space-y-3 pt-3 border-t border-[var(--border)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                      {t.settingsHindsightTitle}
                    </div>
                    <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsHindsightSubtitle}
                    </p>
                  </div>
                  <input
                    data-testid="voice-hindsight-enabled-toggle"
                    type="checkbox"
                    aria-label={t.settingsHindsightEnabled}
                    checked={liveSettings.hindsightEnabled}
                    onChange={(e) => void handleLivePatch({ hindsightEnabled: e.target.checked })}
                    className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer shrink-0"
                  />
                </div>

                {liveSettings.hindsightEnabled && (
                  <div className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]/50 p-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                          {t.settingsHindsightBaseUrl}
                        </label>
                        <input
                          data-testid="voice-hindsight-url-input"
                          type="text"
                          value={liveSettings.hindsightBaseUrl}
                          onChange={(e) => void handleLivePatch({ hindsightBaseUrl: e.target.value })}
                          placeholder="http://127.0.0.1:8888"
                          className="w-full px-2.5 py-1.5 rounded-md border text-xs font-mono"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                          {t.settingsHindsightBankId}
                        </label>
                        <input
                          data-testid="voice-hindsight-bank-input"
                          type="text"
                          value={liveSettings.hindsightBankId}
                          onChange={(e) => void handleLivePatch({ hindsightBankId: e.target.value })}
                          placeholder="tempo-user"
                          className="w-full px-2.5 py-1.5 rounded-md border text-xs font-mono"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                        {t.settingsHindsightKey}
                      </label>
                      <div className="flex gap-2">
                        <input
                          data-testid="voice-hindsight-key-input"
                          type="password"
                          value={hindsightKeyInput}
                          onChange={(e) => setHindsightKeyInput(e.target.value)}
                          placeholder={hindsightKeySaved ? t.settingsHindsightKeySaved : 'Bearer token…'}
                          className="flex-1 px-2.5 py-1.5 rounded-md border text-xs font-mono"
                          style={{
                            backgroundColor: 'var(--elevated)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        />
                        <button
                          type="button"
                          data-testid="voice-hindsight-save-key-btn"
                          disabled={isSavingHindsightKey}
                          onClick={() => void handleSaveHindsightKey()}
                          className="px-2.5 py-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          {t.settingsSaveKey}
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-col gap-1.5">
                        <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--text)' }}>
                          <input
                            data-testid="voice-hindsight-auto-recall-toggle"
                            type="checkbox"
                            checked={liveSettings.hindsightAutoRecall}
                            onChange={(e) => void handleLivePatch({ hindsightAutoRecall: e.target.checked })}
                            className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                          />
                          <span>{t.settingsHindsightAutoRecall}</span>
                        </label>
                        <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--text)' }}>
                          <input
                            data-testid="voice-hindsight-auto-retain-toggle"
                            type="checkbox"
                            checked={liveSettings.hindsightAutoRetain}
                            onChange={(e) => void handleLivePatch({ hindsightAutoRetain: e.target.checked })}
                            className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                          />
                          <span>{t.settingsHindsightAutoRetain}</span>
                        </label>
                      </div>
                      <button
                        type="button"
                        data-testid="voice-hindsight-test-btn"
                        disabled={isTestingHindsight}
                        onClick={() => void handleTestHindsight()}
                        className="px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
                      >
                        {isTestingHindsight ? '…' : t.settingsHindsightTest}
                      </button>
                    </div>

                    {hindsightTestResult && (
                      <div
                        data-testid="voice-hindsight-test-result"
                        className={`text-[11px] font-mono ${
                          hindsightTestResult.ok ? 'text-emerald-500' : 'text-[var(--danger)]'
                        }`}
                      >
                        {hindsightTestResult.msg}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Interruption mode */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceInterruption}
                </label>
                <select
                  data-testid="voice-interruption-select"
                  value={liveSettings.interruptionMode}
                  onChange={(e) => handleLiveInterruptionChange(e.target.value as LiveSettings['interruptionMode'])}
                  className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value="server">{t.settingsVoiceInterruptionServer}</option>
                  <option value="local">{t.settingsVoiceInterruptionLocal}</option>
                </select>
              </div>

              {/* Language select */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceLanguage}
                </label>
                <select
                  data-testid="voice-language-select"
                  value={liveSettings.language}
                  onChange={(e) => handleLiveLanguageChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                  style={{
                    backgroundColor: 'var(--elevated)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                >
                  <option value="ru-RU">Русский (ru-RU)</option>
                  <option value="en-US">English (en-US)</option>
                </select>
              </div>

              {/* Persistent session memory & auto-cleanup controls */}
              <div
                data-testid="voice-session-memory-section"
                className="space-y-3 pt-3 border-t border-[var(--border)]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                    {t.settingsVoiceMemoryTitle}
                  </span>
                  <span
                    data-testid="voice-sessions-count"
                    className="text-[11px] font-mono"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {t.settingsVoiceSessionsSavedCount.replace('{count}', String(liveSessionCount))}
                  </span>
                </div>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium" style={{ color: 'var(--text)' }}>
                      {t.settingsVoiceSaveSessions}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceSaveSessionsHint}
                    </div>
                  </div>
                  <input
                    data-testid="voice-save-sessions-toggle"
                    type="checkbox"
                    checked={liveSettings.saveSessions}
                    onChange={async (e) => {
                      const updated = await saveLiveSettings({ saveSessions: e.target.checked });
                      setLiveSettings(updated);
                    }}
                    className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium" style={{ color: 'var(--text)' }}>
                      {t.settingsVoiceInjectContext}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t.settingsVoiceInjectContextHint}
                    </div>
                  </div>
                  <input
                    data-testid="voice-inject-context-toggle"
                    type="checkbox"
                    checked={liveSettings.injectPreviousContext}
                    onChange={async (e) => {
                      const updated = await saveLiveSettings({ injectPreviousContext: e.target.checked });
                      setLiveSettings(updated);
                    }}
                    className="mt-0.5 h-4 w-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsVoiceAutoCleanup}
                  </label>
                  <select
                    data-testid="voice-cleanup-days-select"
                    value={liveSettings.autoCleanupDays}
                    onChange={async (e) => {
                      const days = Number(e.target.value);
                      const updated = await saveLiveSettings({ autoCleanupDays: days });
                      setLiveSettings(updated);
                      const res = pruneExpiredLiveSessionsNow();
                      setLiveSessionCount(res.remainingCount);
                    }}
                    className="w-full px-3 py-2 rounded-md border text-sm cursor-pointer"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    <option value={0}>{t.settingsVoiceCleanupNever}</option>
                    <option value={7}>{t.settingsVoiceCleanupDays.replace('{days}', '7')}</option>
                    <option value={14}>{t.settingsVoiceCleanupDays.replace('{days}', '14')}</option>
                    <option value={30}>{t.settingsVoiceCleanupDays.replace('{days}', '30')}</option>
                    <option value={90}>{t.settingsVoiceCleanupDays.replace('{days}', '90')}</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="voice-prune-sessions-btn"
                    onClick={() => {
                      const res = pruneExpiredLiveSessionsNow();
                      setLiveSessionCount(res.remainingCount);
                    }}
                    className="px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    {t.settingsVoicePruneNow}
                  </button>
                  <button
                    type="button"
                    data-testid="voice-clear-sessions-btn"
                    onClick={() => {
                      clearAllLiveSessions();
                      setLiveSessionCount(0);
                    }}
                    className="px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger-border)',
                      color: 'var(--danger)',
                    }}
                  >
                    {t.settingsVoiceClearSessions}
                  </button>
                </div>
              </div>

              {/* Screen visibility has no settings default: it is granted
                  per session from the Live panel controls only. */}
              <p data-testid="voice-vision-session-hint" className="text-[11px] pt-2 border-t border-[var(--border)]" style={{ color: 'var(--text-muted)' }}>
                {t.settingsVoiceVisionSessionHint}
              </p>

              {/* MCP servers: explicit user fleet, no defaults. Args are one
                  per line so values containing spaces are preserved. */}
              <div className="space-y-2 pt-2 border-t border-[var(--border)]" data-testid="voice-mcp-servers">
                <label className="block text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceMcpServers}
                </label>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsVoiceMcpHint}
                </p>
                {mcpDraft.map((row, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    <input
                      data-testid={`voice-mcp-name-${i}`}
                      aria-label={t.settingsVoiceMcpName}
                      type="text"
                      value={row.name}
                      placeholder={t.settingsVoiceMcpName}
                      onChange={(e) => {
                        setMcpSaved(false);
                        setMcpDraft((d) => d.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)));
                      }}
                      className="w-28 min-w-0 px-2 py-1.5 rounded-md border text-sm"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                    <input
                      data-testid={`voice-mcp-program-${i}`}
                      aria-label={t.settingsVoiceMcpProgram}
                      type="text"
                      value={row.program}
                      placeholder={t.settingsVoiceMcpProgram}
                      onChange={(e) => {
                        setMcpSaved(false);
                        setMcpDraft((d) => d.map((r, j) => (j === i ? { ...r, program: e.target.value } : r)));
                      }}
                      className="flex-1 basis-40 min-w-0 px-2 py-1.5 rounded-md border text-sm font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                    <textarea
                      data-testid={`voice-mcp-env-${i}`}
                      aria-label={t.settingsVoiceMcpEnv}
                      rows={2}
                      value={row.envText}
                      placeholder={t.settingsVoiceMcpEnv}
                      onChange={(e) => {
                        setMcpSaved(false);
                        setMcpDraft((d) => d.map((r, j) => (j === i ? { ...r, envText: e.target.value } : r)));
                      }}
                      className="flex-1 basis-36 min-w-0 px-2 py-1.5 rounded-md border text-sm font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                    <textarea
                      data-testid={`voice-mcp-args-${i}`}
                      aria-label={t.settingsVoiceMcpArgs}
                      rows={2}
                      value={row.argsText}
                      placeholder={t.settingsVoiceMcpArgs}
                      onChange={(e) => {
                        setMcpSaved(false);
                        setMcpDraft((d) => d.map((r, j) => (j === i ? { ...r, argsText: e.target.value } : r)));
                      }}
                      className="flex-1 basis-36 min-w-0 px-2 py-1.5 rounded-md border text-sm font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                    <button
                      type="button"
                      data-testid={`voice-mcp-test-${i}`}
                      disabled={!row.name.trim() || mcpTestingName === row.name.trim()}
                      onClick={() => void handleTestMcpServer(row.name)}
                      className="px-2 py-1.5 rounded-md border text-[11px] font-medium cursor-pointer shrink-0 disabled:opacity-45"
                      style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                    >
                      {mcpTestingName === row.name.trim() ? '…' : 'Тест'}
                    </button>
                    <button
                      type="button"
                      data-testid={`voice-mcp-remove-${i}`}
                      aria-label={t.settingsVoiceMcpRemove}
                      title={t.settingsVoiceMcpRemove}
                      onClick={() => {
                        setMcpSaved(false);
                        setMcpDraft((d) => d.filter((_, j) => j !== i));
                      }}
                      className="p-1.5 rounded-md border cursor-pointer shrink-0"
                      style={{ borderColor: 'var(--border)', color: 'var(--danger)' }}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    {row.name.trim() && mcpTestStatus[row.name.trim()] && (
                      <div
                        className={`w-full text-[11px] font-mono ${
                          mcpTestStatus[row.name.trim()].ok ? 'text-emerald-400' : 'text-[var(--danger)]'
                        }`}
                      >
                        {row.name.trim()}: {mcpTestStatus[row.name.trim()].text}
                      </div>
                    )}
                  </div>
                ))}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="voice-mcp-add"
                      onClick={() => {
                        setMcpSaved(false);
                        setMcpDraft((d) => [...d, { name: '', program: '', argsText: '', envText: '' }]);
                      }}
                    className="px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer flex items-center gap-1"
                    style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t.settingsVoiceMcpAdd}
                  </button>
                  <button
                    type="button"
                    data-testid="voice-mcp-import-file"
                    disabled={mcpImportingFile}
                    onClick={() => void handleImportMcpFile()}
                    className="px-3 py-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 text-indigo-300 hover:bg-indigo-500/25 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {mcpImportingFile ? 'Импорт и проверка…' : 'Импортировать MCP из файла…'}
                  </button>
                  <button
                    type="button"
                    data-testid="voice-mcp-save"
                    onClick={() => void handleSaveMcpServers()}
                    className="px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
                  >
                    {t.settingsVoiceMcpSave}
                  </button>
                  {mcpSaved && (
                    <span data-testid="voice-mcp-saved" className="text-xs text-emerald-500 font-medium">
                      {t.settingsVoiceMcpSaved}
                    </span>
                  )}
                </div>
                {mcpImportSummary && (
                  <p data-testid="voice-mcp-import-summary" className="text-xs font-mono text-emerald-400">
                    {mcpImportSummary}
                  </p>
                )}
                {mcpError && (
                  <p data-testid="voice-mcp-error" role="alert" className="text-xs font-medium" style={{ color: 'var(--danger)' }}>
                    {mcpError}
                  </p>
                )}
              </div>

              {/* Live Agent Self-Diagnostics (Freefall Doctor parity) */}
              <div
                data-testid="voice-doctor-card"
                className="space-y-2.5 pt-3 border-t border-[var(--border)]"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                      Диагностика Live-агента (Doctor)
                    </div>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      Проверяет API-ключ, микрофон, Obsidian Vault, умный планировщик, память, MCP-серверы и паузу VAD.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="voice-doctor-btn"
                    disabled={doctorRunning}
                    onClick={() => void handleRunLiveDoctor()}
                    className="px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium hover:border-[var(--accent)] cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {doctorRunning ? 'Проверка…' : 'Проверить всё'}
                  </button>
                </div>
                {doctorReport && (
                  <div
                    data-testid="voice-doctor-report"
                    className="rounded-lg border p-2.5 space-y-1.5 text-xs"
                    style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
                  >
                    {doctorReport.checks.map((chk) => (
                      <div key={chk.id} className="flex items-start justify-between gap-2">
                        <span className="font-medium shrink-0" style={{ color: 'var(--text)' }}>
                          {chk.ok ? '✓' : '⚠'} {chk.label}
                        </span>
                        <span
                          className={`text-right font-mono text-[11px] ${
                            chk.ok ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {chk.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div
                  data-testid="voice-diag-logs-card"
                  className="pt-2.5 border-t border-[var(--border)]/60 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <div className="text-xs font-medium" style={{ color: 'var(--text)' }}>
                        Журнал диагностики агента (JSONL Flight Recorder)
                      </div>
                      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        Пишет действия, тайминги UIA/OCR/кликов и ошибки (без ключей и паролей) для точной отладки.
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        data-testid="voice-diag-open-folder"
                        onClick={() => {
                          if (typeof LiveVoice.diagOpenFolder !== 'function') return;
                          void LiveVoice.diagOpenFolder()
                            .then((res) => setDiagStatus(`Папка открыта: ${res.logDir}`))
                            .catch((e) => setDiagStatus(String(e)));
                        }}
                        className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[11px] font-medium hover:border-[var(--accent)] cursor-pointer"
                      >
                        Открыть папку логов
                      </button>
                      <button
                        type="button"
                        data-testid="voice-diag-copy-recent"
                        onClick={() => {
                          if (typeof LiveVoice.diagRecent !== 'function') return;
                          void LiveVoice.diagRecent(60)
                            .then(async (res) => {
                              const text = res.entries.map((e) => JSON.stringify(e)).join('\n');
                              if (!text) {
                                setDiagStatus(`Логов пока нет (${res.file})`);
                                return;
                              }
                              await navigator.clipboard.writeText(text);
                              setDiagStatus(`Скопировано ${res.count} событий из ${res.file}`);
                            })
                            .catch((e) => setDiagStatus(String(e)));
                        }}
                        className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[11px] font-medium hover:border-[var(--accent)] cursor-pointer"
                      >
                        Копировать последние 60
                      </button>
                      <button
                        type="button"
                        data-testid="voice-diag-clear"
                        onClick={() => {
                          if (typeof LiveVoice.diagClear !== 'function') return;
                          void LiveVoice.diagClear()
                            .then((res) => setDiagStatus(`Очищено файлов логов: ${res.removed}`))
                            .catch((e) => setDiagStatus(String(e)));
                        }}
                        className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[11px] font-medium hover:border-red-500/60 cursor-pointer"
                      >
                        Очистить
                      </button>
                    </div>
                  </div>
                  {diagStatus && (
                    <div
                      data-testid="voice-diag-status"
                      className="text-[11px] font-mono break-all"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {diagStatus}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ========================================================================= */}
        {/* MEMORY & CONTEXT SECTION (HERMES-STYLE + HINDSIGHT / CUSTOM HTTP)        */}
        {/* ========================================================================= */}
        {activeSection === 'memory' && (
          <MemoryContextSettings
            liveSettings={liveSettings}
            onPatch={handleLivePatch}
          />
        )}

        {/* ========================================================================= */}
        {/* NOTES STORAGE SECTION                                                     */}
        {/* ========================================================================= */}
        {activeSection === 'notes' && (
          <section
            id="section-notes"
            data-testid="settings-section-notes"
            role="tabpanel"
            aria-label={t.settingsNotesTab}
            className="space-y-6"
          >
            <div
              className="p-5 rounded-xl border space-y-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[var(--accent)]" />
                    <span>{t.settingsNotesTitle}</span>
                  </h2>
                  <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                    {t.settingsNotesSubtitle}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="settings-notes-path-input"
                  className="block text-xs font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {t.settingsNotesPathLabel}
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="settings-notes-path-input"
                    data-testid="settings-notes-path-input"
                    type="text"
                    value={notesVaultPath}
                    onChange={(e) => {
                      setNotesVaultPath(e.target.value);
                      setNotesVaultFeedback(null);
                      setNotesVaultError(null);
                    }}
                    placeholder={t.settingsNotesPathPlaceholder}
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-xs font-mono"
                    style={{
                      backgroundColor: 'var(--elevated)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  />
                  <button
                    type="button"
                    data-testid="settings-notes-browse-btn"
                    onClick={() => void handleBrowseNotesFolder()}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium hover:bg-[var(--elevated)] transition-colors cursor-pointer shrink-0"
                    style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <Folder className="w-3.5 h-3.5" />
                    <span>{t.settingsNotesBrowse}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid="settings-notes-save-btn"
                  disabled={notesVaultSaving || !notesVaultPath.trim()}
                  onClick={() => void handleSaveNotesVaultPath()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg, #000)' }}
                >
                  {notesVaultSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  <span>{t.settingsNotesSave}</span>
                </button>
                <button
                  type="button"
                  data-testid="settings-notes-open-btn"
                  onClick={() => void openVaultInExplorer().catch((err) => setNotesVaultError(err instanceof Error ? err.message : String(err)))}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium hover:bg-[var(--elevated)] transition-colors cursor-pointer"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{t.settingsNotesOpenFolder}</span>
                </button>
              </div>

              {notesVaultFeedback && (
                <p data-testid="settings-notes-feedback" className="text-xs text-emerald-400">
                  {notesVaultFeedback}
                </p>
              )}
              {notesVaultError && (
                <p data-testid="settings-notes-error" role="alert" className="text-xs text-[var(--danger)]">
                  {notesVaultError}
                </p>
              )}
            </div>
          </section>
        )}

        {/* ========================================================================= */}
        {/* 2. INTEGRATIONS SECTION                                                   */}
        {/* ========================================================================= */}
        {activeSection === 'integrations' && (
          <section id="section-integrations" role="tabpanel" aria-label={t.settingsIntegrationsTab} className="space-y-7">
            <ExtensionsSection onOpenMcpEditor={() => handleSelectSection('voice')} />
          </section>
        )}

        {/* ========================================================================= */}
        {/* 4. SHORTCUTS SECTION                                                      */}
        {/* ========================================================================= */}
        {activeSection === 'shortcuts' && (
          <section id="section-shortcuts" role="tabpanel" aria-label={t.settingsShortcutsTab} className="space-y-7">
            {/* Global Live Agent Invoke Hotkey */}
            <div
              data-testid="live-invoke-hotkey-card"
              className="p-5 rounded-xl border space-y-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Mic className="w-4 h-4 text-[var(--accent)]" />
                    <h2 className="text-base font-semibold">
                      {I18nService.getLang() === 'ru'
                        ? 'Глобальный вызов Live-агента'
                        : 'Global Live Agent Hotkey'}
                    </h2>
                    <span
                      data-testid="live-invoke-hotkey-status"
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                        liveInvokeHotkey
                          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                          : 'bg-[var(--elevated)] border-[var(--border)] text-[var(--text-muted)]'
                      }`}
                    >
                      {liveInvokeHotkey
                        ? I18nService.getLang() === 'ru'
                          ? 'Активна глобально'
                          : 'Active globally'
                        : I18nService.getLang() === 'ru'
                          ? 'Не назначена'
                          : 'Unbound'}
                    </span>
                  </div>
                  <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    {I18nService.getLang() === 'ru'
                      ? 'Вызывает плавающий виджет и запускает/останавливает Live-агента поверх любого окна Windows.'
                      : 'Summons the floating HUD widget and starts/toggles the Live Agent from any window.'}
                  </p>
                </div>

                <button
                  type="button"
                  data-testid="live-invoke-hotkey-record-btn"
                  onClick={() => setRecordingLiveInvokeHotkey((v) => !v)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-mono border transition-all cursor-pointer shrink-0 ${
                    recordingLiveInvokeHotkey
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] animate-pulse'
                      : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--text)] hover:border-[var(--accent)]'
                  }`}
                >
                  {recordingLiveInvokeHotkey
                    ? I18nService.getLang() === 'ru'
                      ? 'Нажмите комбинацию… (Esc — отмена)'
                      : 'Press shortcut… (Esc to cancel)'
                    : liveInvokeHotkey
                      ? liveInvokeHotkey.replace(/CommandOrControl/g, 'Ctrl')
                      : I18nService.getLang() === 'ru'
                        ? 'Назначить клавишу…'
                        : 'Bind shortcut…'}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {I18nService.getLang() === 'ru' ? 'Быстрый выбор:' : 'Presets:'}
                </span>
                {[
                  { label: 'Alt+Space', value: 'Alt+Space' },
                  { label: 'Ctrl+Shift+L', value: 'CommandOrControl+Shift+L' },
                  { label: 'Ctrl+Alt+Space', value: 'CommandOrControl+Alt+Space' },
                  { label: 'F8', value: 'F8' },
                ].map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    data-testid={`live-invoke-preset-${preset.label.toLowerCase().replace(/[^a-z0-9]/g, '-')}`}
                    onClick={() => void applyLiveInvokeHotkey(preset.value)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono border transition-colors cursor-pointer ${
                      liveInvokeHotkey === preset.value
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
                {liveInvokeHotkey && (
                  <button
                    type="button"
                    data-testid="live-invoke-hotkey-clear-btn"
                    onClick={() => void applyLiveInvokeHotkey('')}
                    className="px-2.5 py-1 rounded-md text-[11px] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--danger)] hover:border-[var(--danger-border)] transition-colors cursor-pointer"
                  >
                    {I18nService.getLang() === 'ru' ? 'Очистить' : 'Clear'}
                  </button>
                )}
                {liveInvokeHotkeySaved && (
                  <span className="text-[11px] text-emerald-400 font-medium">
                    {I18nService.getLang() === 'ru' ? 'Сохранено ✓' : 'Saved ✓'}
                  </span>
                )}
              </div>

              {liveInvokeHotkeyError && (
                <div
                  data-testid="live-invoke-hotkey-error"
                  className="text-xs text-[var(--danger)] font-mono"
                >
                  {liveInvokeHotkeyError}
                </div>
              )}
            </div>

            <div
              className="p-5 rounded-xl border space-y-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div>
                <h2 className="text-base font-semibold">{t.settingsShortcuts}</h2>
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsShortcutsHint}
                </p>
              </div>
              {conflictNotice && (
                <div
                  data-testid="shortcut-conflict-notice"
                  className="flex items-center justify-between p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs"
                >
                  <span>{conflictNotice}</span>
                  <button
                    type="button"
                    onClick={() => setConflictNotice(null)}
                    aria-label="Dismiss conflict notice"
                    className="p-1 hover:bg-amber-500/20 rounded cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Dynamic list rendered from listShortcuts() */}
              <div className="space-y-4" data-testid="shortcuts-list">
                {(() => {
                  const items = listShortcuts();
                  if (items.length === 0) {
                    return (
                      <div className="text-xs italic py-4" style={{ color: 'var(--text-muted)' }}>
                        {t.settingsShortcutsEmpty}
                      </div>
                    );
                  }

                  // Group by group property or scope
                  const byGroup: Record<string, ShortcutDef[]> = {};
                  for (const sc of items) {
                    const groupKey = sc.group || sc.scope || 'general';
                    if (!byGroup[groupKey]) byGroup[groupKey] = [];
                    byGroup[groupKey].push(sc);
                  }

                  const getGroupName = (key: string): string => {
                    if (key === 'pill') return t.shortcutGroupPill;
                    if (key === 'general') return t.shortcutGroupGeneral;
                    if (key === 'navigation') return t.shortcutGroupNavigation;
                    if (key === 'actions') return t.shortcutGroupActions;
                    return key.charAt(0).toUpperCase() + key.slice(1);
                  };

                  return Object.entries(byGroup).map(([group, groupItems]) => (
                    <div key={group} className="space-y-2">
                      <h3
                        className="text-xs font-semibold uppercase tracking-wider px-1"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {getGroupName(group)}
                      </h3>
                      <div
                        className="divide-y rounded-xl border overflow-hidden"
                        style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
                      >
                        {groupItems.map((sc) => (
                          <div
                            key={sc.id}
                            data-testid={`shortcut-row-${sc.id}`}
                            className="flex items-center justify-between p-3 text-sm hover:bg-white/[0.02] transition-colors"
                            style={{ borderColor: 'var(--border)' }}
                          >
                            <div>
                              <div className="font-medium">
                                {getShortcutLabel(sc)}
                              </div>
                              <div className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
                                {sc.id}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setRecordingShortcutId(sc.id === recordingShortcutId ? null : sc.id)}
                                title="Нажмите, чтобы изменить комбинацию клавиш"
                                className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-all cursor-pointer ${
                                  recordingShortcutId === sc.id
                                    ? 'border-white bg-white/20 text-white animate-pulse'
                                    : 'hover:border-white/30 hover:bg-white/5'
                                }`}
                                style={{
                                  backgroundColor: recordingShortcutId === sc.id ? undefined : 'var(--surface)',
                                  borderColor: recordingShortcutId === sc.id ? undefined : 'var(--border)',
                                  color: 'var(--accent)',
                                }}
                              >
                                {recordingShortcutId === sc.id ? 'Нажмите клавиши...' : formatShortcutKeys(sc.keys)}
                              </button>
                              {isCustomShortcut(sc.id) && (
                                <button
                                  type="button"
                                  title={t.shortcutReset}
                                  aria-label={t.shortcutReset}
                                  onClick={() => {
                                    resetShortcutKeys(sc.id);
                                    setShortcutsTick((n) => n + 1);
                                    setConflictNotice(null);
                                  }}
                                  className="p-1 rounded hover:bg-white/10 text-white/40 hover:text-white transition-colors cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ));
                })()}
              </div>
            </div>
          </section>
        )}

        {/* ========================================================================= */}
        {/* 5. ABOUT & ACCOUNT SECTION                                                */}
        {/* ========================================================================= */}
            {activeSection === 'notifications' && (
              <section id="section-notifications" role="tabpanel" aria-label={t.settingsNotificationsTab} className="space-y-7">
                <div
                  id="notifications-missed"
                  className="p-5 rounded-xl border space-y-4 scroll-mt-4"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <h2 className="text-sm font-semibold tracking-wide" style={{ color: 'var(--text-muted)' }}>
                    {t.notifMissedTitle}
                  </h2>
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
                      {t.notifMissedHint}
                    </div>
                    <Toggle checked={notif.missedDigestEnabled} onChange={(v) => void handleSaveNotif({ missedDigestEnabled: v })} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                      {t.notifMissedMax}
                    </label>
                    <select
                      aria-label={t.notifMissedMax}
                      value={notif.missedDigestMax}
                      disabled={!notif.missedDigestEnabled}
                      onChange={(e) => void handleSaveNotif({ missedDigestMax: Number(e.target.value) })}
                      className="w-full px-3 py-2 rounded-md border text-sm focus:outline-none disabled:opacity-40"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    >
                      <option value={3}>3</option>
                      <option value={5}>5</option>
                      <option value={10}>10</option>
                    </select>
                  </div>
                </div>
                <div
                  id="notifications-sound"
                  className="p-5 rounded-xl border space-y-4 scroll-mt-4"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <h2 className="text-sm font-semibold tracking-wide" style={{ color: 'var(--text-muted)' }}>
                    {t.notifSoundTitle}
                  </h2>
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
                      {t.notifSoundHint}
                    </div>
                    <Toggle checked={props.alarmEnabled ?? true} onChange={(v) => props.onAlarmAudioChange?.(props.alarmVolume ?? 0.8, v)} />
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-muted)' }}>
                      {t.notifVolume}
                    </label>
                    <Slider value={props.alarmVolume ?? 0.8} min={0} max={1} step={0.05} disabled={!(props.alarmEnabled ?? true)} onChange={(v) => props.onAlarmAudioChange?.(v, props.alarmEnabled ?? true)} />
                  </div>
                </div>
                <div
                  id="notifications-updates"
                  className="p-5 rounded-xl border space-y-4 scroll-mt-4"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <h2 className="text-sm font-semibold tracking-wide" style={{ color: 'var(--text-muted)' }}>
                    {t.notifUpdatesTitle}
                  </h2>
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex flex-col gap-0.5">
                      <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
                        {t.notifAutoCheck}
                      </div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        {t.notifAutoCheckHint}
                      </div>
                    </div>
                    <Toggle checked={notif.updateAutoCheck} onChange={(v) => void handleSaveNotif({ updateAutoCheck: v })} />
                  </div>
                </div>
              </section>
            )}
        {activeSection === 'about' && (
          <section id="section-about" role="tabpanel" aria-label={t.settingsAboutTab} className="space-y-7">
            <div
              className="p-5 rounded-xl border space-y-4"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div>
                <h2 className="text-base font-semibold">{t.settingsAbout}</h2>
                <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                  {t.settingsAboutHint}
                </p>
              </div>

              {/* Version & Build */}
            {/* 1. Хранилище и система (Matching User Reference) */}
            <div className="space-y-3">
              <div>
                <h2 className="text-base font-semibold text-white">{t.settingsStorageAndSystem}</h2>
                <p className="text-xs text-white/50 mt-0.5">
                  {t.settingsStorageAndSystemHint}
                </p>
              </div>

              {/* Портативный режим */}
              <div
                className="p-4 rounded-xl border flex items-center justify-between gap-4"
                style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Package className="w-4 h-4 text-white/70" />
                    <span className="text-sm font-semibold text-white">{t.settingsPortable}</span>
                  </div>
                  <p className="text-xs text-white/50 leading-relaxed max-w-xl">
                    {t.settingsPortableDesc}
                  </p>
                  <div className="text-[11px] font-mono text-white/40 pt-0.5">
                    {isPortable ? 'портативный • ' : 'обычный • '}
                    <span>{dataDir || 'C:\\Users\\Administrator\\AppData\\Roaming\\app.tempo.desktop'}</span>
                  </div>
                </div>

                <span
                  className={`text-xs font-semibold px-2.5 py-1 rounded-full shrink-0 ${
                    isPortable ? 'bg-white/15 text-white' : 'bg-white/5 text-white/50'
                  }`}
                >
                  {isPortable ? 'Включен' : 'Обычный'}
                </span>
              </div>

              {/* Каталоги */}
              <div
                className="p-4 rounded-xl border space-y-3"
                style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
              >
                <div className="flex items-center gap-2 mb-1">
                  <Folder className="w-4 h-4 text-white/70" />
                  <span className="text-sm font-semibold text-white">{t.settingsDirectories}</span>
                </div>

                <div className="space-y-2 text-xs">
                  {/* Модели */}
                  <div className="flex items-center justify-between gap-3">
                    <span className="w-16 font-medium text-white/60">{t.settingsDirModels}</span>
                    <input
                      type="text"
                      readOnly
                      value={dataDir ? `${dataDir}\\models` : 'C:\\...\\models'}
                      className="flex-1 px-3 py-1.5 rounded-lg border font-mono text-xs bg-[var(--surface)] border-[var(--border)] text-white/80 select-all"
                    />
                    <button
                      type="button"
                      title={t.settingsOpenFolder}
                      onClick={() => handleOpenFolder(dataDir ? `${dataDir}\\models` : '')}
                      className="p-2 rounded-lg border border-white/10 hover:bg-white/10 text-white/70 transition-colors shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Движок */}
                  <div className="flex items-center justify-between gap-3">
                    <span className="w-16 font-medium text-white/60">{t.settingsDirEngine}</span>
                    <input
                      type="text"
                      readOnly
                      value={dataDir ? `${dataDir}\\bin` : 'C:\\...\\bin'}
                      className="flex-1 px-3 py-1.5 rounded-lg border font-mono text-xs bg-[var(--surface)] border-[var(--border)] text-white/80 select-all"
                    />
                    <button
                      type="button"
                      title={t.settingsOpenFolder}
                      onClick={() => handleOpenFolder(dataDir ? `${dataDir}\\bin` : '')}
                      className="p-2 rounded-lg border border-white/10 hover:bg-white/10 text-white/70 transition-colors shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Логи */}
                  <div className="flex items-center justify-between gap-3">
                    <span className="w-16 font-medium text-white/60">{t.settingsDirLogs}</span>
                    <input
                      type="text"
                      readOnly
                      value={dataDir ? `${dataDir}\\logs` : 'C:\\...\\logs'}
                      className="flex-1 px-3 py-1.5 rounded-lg border font-mono text-xs bg-[var(--surface)] border-[var(--border)] text-white/80 select-all"
                    />
                    <button
                      type="button"
                      title={t.settingsOpenFolder}
                      onClick={() => handleOpenFolder(dataDir ? `${dataDir}\\logs` : '')}
                      className="p-2 rounded-lg border border-white/10 hover:bg-white/10 text-white/70 transition-colors shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Состояние распознавания */}
              <div
                className="p-4 rounded-xl border space-y-1.5"
                style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
              >
                <div className="text-sm font-semibold text-white">{t.settingsRecognitionStatus}</div>
                {models.some((m) => m.installed) ? (
                  <div className="flex items-center gap-2 text-xs text-emerald-400">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                    <span>
                      {t.settingsWhisperInstalled
                        .replace('{model}', models.find((m) => m.installed)?.name ?? 'Base')
                        .replace('{size}', String(Math.round((models.find((m) => m.installed)?.bytes ?? 0) / 1048576)))}
                    </span>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs text-amber-400">
                      <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                      <span>{t.settingsWhisperNotFound}</span>
                    </div>
                    <div className="text-[11px] text-white/40 pl-4">
                      {t.settingsWhisperNotFoundHint}
                    </div>
                  </div>
                )}
              </div>

              {/* Запускать свёрнутым в трей */}
              <div
                className="p-4 rounded-xl border flex items-center justify-between gap-4"
                style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Zap className="w-4 h-4 text-white/70" />
                    <span className="text-sm font-semibold text-white">{t.settingsAutostart}</span>
                  </div>
                  <p className="text-xs text-white/50">
                    {t.settingsAutostartHint}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleToggleAutostart}
                  className={`w-11 h-6 rounded-full transition-colors relative p-0.5 shrink-0 ${
                    autostartActive ? 'bg-white' : 'bg-white/20'
                  }`}
                >
                  <span
                    className={`block w-5 h-5 rounded-full transition-transform ${
                      autostartActive ? 'translate-x-5 bg-black' : 'translate-x-0 bg-white'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* 2. Обновления (Matching User Reference) */}
            <div className="space-y-3">
              <div>
                <h2 className="text-base font-semibold text-white">{t.settingsUpdatesTitle}</h2>
                <p className="text-xs text-white/50 mt-0.5">
                  {t.settingsUpdatesSubtitle}
                </p>
              </div>
              <div
                className="p-4 rounded-xl border space-y-3"
                style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium text-white">{t.settingsVersion}</div>
                    <div className="text-xs text-white/50">
                      {updateInfo
                        ? `Update ${updateInfo.version} is ready to install`
                        : t.settingsUpdateHint}
                    </div>
                  </div>
                  <span
                    data-testid="app-version"
                    className="font-mono text-sm px-2.5 py-1 rounded-md border"
                    style={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border)',
                      color: 'var(--text)',
                    }}
                  >
                    {appVersion}
                  </span>
                </div>

                <div className="pt-3 flex items-center justify-between border-t gap-3" style={{ borderColor: 'var(--border)' }}>
                  <div className="text-xs">
                    {updateCheckStatus === 'checking' && (
                       <span className="inline-flex items-center gap-2 text-white/70">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                        <span>{t.settingsCheckingUpdates}</span>
                      </span>
                    )}
                    {updateCheckStatus === 'latest' && (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>{t.settingsLatestVersionInstalled.replace('{version}', appVersion)}</span>
                      </span>
                    )}
                    {updateCheckStatus === 'error' && (
                      <span className="inline-flex items-center gap-1.5 text-amber-400 font-medium">
                        <span>{t.settingsCheckUpdateFailed}</span>
                      </span>
                    )}
                    {updateCheckStatus === 'idle' && (
                      <span className="text-white/40">
                        {t.settingsCheckUpdateHint}
                      </span>
                    )}
                  </div>

                  <div>
                    {updateInfo ? (
                      <button
                        type="button"
                        onClick={handleInstallUpdate}
                        disabled={isInstallingUpdate}
                        className="px-3 py-1.5 rounded-md text-xs font-medium"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
                      >
                        {isInstallingUpdate ? t.settingsInstalling : t.settingsInstallUpdate}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleCheckUpdate}
                        disabled={isCheckingUpdate}
                        className={`px-3.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-2 transition-all ${
                          isCheckingUpdate
                            ? 'opacity-70 cursor-not-allowed bg-white/10 text-white'
                            : 'text-white/90 hover:text-white hover:bg-white/10 bg-[var(--surface)]'
                        }`}
                        style={{
                          borderColor: 'var(--border)',
                        }}
                      >
                        {isCheckingUpdate ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                            <span>{t.settingsChecking}</span>
                          </>
                        ) : (
                          <>
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>{updateCheckStatus === 'latest' ? t.settingsCheckAgain : t.settingsCheckUpdate}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

              {/* Device Sync (R26, R27) */}
              <div
                className="p-4 rounded-xl border space-y-4"
                style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <RefreshCw className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                    <span className="text-sm font-medium">{t.syncTitle}</span>
                  </div>
                  {syncStatus && (
                    <span
                      className="text-xs font-mono px-2 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--surface)', color: 'var(--text-muted)' }}
                      title={`${t.syncDeviceIdFull.replace('{id}', syncStatus.device_id)}`}
                    >
                      Device: {syncStatus.device_id.slice(0, 8)}
                    </span>
                  )}
                </div>

                {/* Transport selection */}
                <div className="space-y-2">
                  <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    {t.syncMethod}
                  </label>
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="radio"
                        name="syncTransport"
                        value="none"
                        checked={syncStatus?.transport === 'none'}
                        onChange={() => handleSetSyncTransport('none')}
                        className="cursor-pointer"
                      />
                      {t.syncDisabled}
                    </label>
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="radio"
                        name="syncTransport"
                        value="folder"
                        checked={syncStatus?.transport === 'folder'}
                        onChange={() => handleSetSyncTransport('folder', syncFolderInput || null)}
                        className="cursor-pointer"
                      />
                      {t.syncSharedFolder}
                    </label>
                  </div>
                </div>

                {/* Shared folder path input */}
                {syncStatus?.transport === 'folder' && (
                  <div className="space-y-2 pt-1">
                    <label className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                      {t.syncSharedFolderPath}
                    </label>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Folder
                          className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                          style={{ color: 'var(--text-muted)' }}
                        />
                        <input
                          type="text"
                          placeholder={t.syncFolderPlaceholder}
                          value={syncFolderInput}
                          onChange={(e) => setSyncFolderInput(e.target.value)}
                          className="w-full pl-9 pr-3 py-1.5 rounded-md border text-xs outline-none focus:ring-1"
                          style={{
                            backgroundColor: 'var(--surface)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSetSyncTransport('folder', syncFolderInput.trim() || null)}
                        className="px-3 py-1.5 rounded-md text-xs font-medium"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
                      >
                        {t.syncSavePath}
                      </button>
                    </div>
                  </div>
                )}

                {/* Sync status, pending count, sync now */}
                {syncStatus && syncStatus.transport !== 'none' && (
                  <div
                    className="p-3 rounded-md border space-y-3"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between">
                      <div className="space-y-0.5">
                        <div className="text-xs font-medium">
                          {t.syncChangesPending
                            .replace('{count}', String(syncStatus.pending))
                            .replace('{pendingText}', syncStatus.pending === 1 ? 'change pending' : 'changes pending')}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {syncStatus.last_sync
                            ? `${t.syncLastSync.replace('{when}', new Date(syncStatus.last_sync).toLocaleString())}`
                            : t.syncNeverSynced}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleSyncNow}
                        disabled={isSyncing || (syncStatus.transport === 'folder' && !syncStatus.folder)}
                        className="px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                        style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
                      >
                        {isSyncing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        {t.syncNow}
                      </button>
                    </div>

                    {/* Sync outcome display */}
                    {syncOutcome && (
                      <div className="text-xs space-y-1 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                        <div className="flex flex-wrap gap-x-4 gap-y-1" style={{ color: 'var(--text)' }}>
                          <span>{t.syncOutcomeSent.replace('{count}', String(syncOutcome.sent))}</span>
                          <span>{t.syncOutcomeReceived.replace('{count}', String(syncOutcome.received))}</span>
                          <span>{t.syncOutcomeApplied.replace('{count}', String(syncOutcome.applied))}</span>
                          <span>{t.syncOutcomeMediaCopied.replace('{count}', String(syncOutcome.media_copied))}</span>
                        </div>
                        {syncOutcome.conflicts > 0 && (
                          <div className="text-xs font-medium" style={{ color: '#eab308' }}>
                            {syncOutcome.conflicts === 1
                              ? t.syncOutcomeConflictSingle
                              : t.syncOutcomeConflictPlural.replace('{count}', String(syncOutcome.conflicts))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Sync error display */}
                {syncError && (
                  <div
                    className="p-3 rounded-md border flex items-start gap-2 text-xs"
                    style={{
                      backgroundColor: 'rgba(239, 68, 68, 0.1)',
                      borderColor: 'rgba(239, 68, 68, 0.3)',
                      color: '#ef4444',
                    }}
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <span className="font-semibold">{t.syncError}</span>
                      <div>{syncError}</div>
                    </div>
                  </div>
                )}

                {/* Background Sync (opt-in) */}
                {syncStatus && syncStatus.transport === 'folder' && (
                  <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-medium">{t.syncBackgroundTitle}</div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t.syncBackgroundDescription}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={bgSync.enabled}
                        onChange={(e) => void handleUpdateBgSync({ enabled: e.target.checked })}
                        className="w-4 h-4 rounded cursor-pointer"
                      />
                    </div>
                    {bgSync.enabled && (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t.syncBackgroundInterval}
                        </span>
                        <select
                          value={bgSync.intervalSec}
                          onChange={(e) => void handleUpdateBgSync({ intervalSec: Number(e.target.value) })}
                          className="px-2 py-1 rounded border text-xs outline-none"
                          style={{
                            backgroundColor: 'var(--surface)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        >
                          <option value={30}>30s</option>
                          <option value={60}>1m</option>
                          <option value={300}>5m</option>
                          <option value={900}>15m</option>
                        </select>
                      </div>
                    )}
                  </div>
                )}

                {/* Media Sync Flag */}
                <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-medium">{t.syncMediaFiles}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {t.syncMediaWarning}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={syncStatus?.media ?? false}
                      onChange={(e) => handleToggleMedia(e.target.checked)}
                      className="w-4 h-4 rounded cursor-pointer"
                    />
                  </div>

                  {/* Media Confirmation Warning Banner */}
                  {showMediaConfirm && (
                    <div
                      className="p-3 rounded-md border space-y-2 text-xs"
                      style={{
                        backgroundColor: 'rgba(234, 179, 8, 0.1)',
                        borderColor: 'rgba(234, 179, 8, 0.3)',
                        color: 'var(--text)',
                      }}
                    >
                      <div className="flex items-center gap-2 font-medium" style={{ color: '#eab308' }}>
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span>{t.syncConfirmMedia}</span>
                      </div>
                      <p style={{ color: 'var(--text-muted)' }}>
                        {t.syncConfirmMediaDescription}
                      </p>
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleToggleMedia(true)}
                          className="px-2.5 py-1 rounded text-xs font-medium"
                          style={{ backgroundColor: 'var(--accent)', color: 'var(--bg)' }}
                        >
                          {t.syncEnableMedia}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowMediaConfirm(false)}
                          className="px-2.5 py-1 rounded text-xs font-medium border"
                          style={{
                            backgroundColor: 'var(--surface)',
                            borderColor: 'var(--border)',
                            color: 'var(--text)',
                          }}
                        >
                          {t.syncCancel}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Google Drive Status (Honest State) */}
                <div
                  className="p-3 rounded-md border space-y-1.5"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">{t.syncDriveTitle}</span>
                    <span
                      className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                      style={{ backgroundColor: 'var(--surface-muted, rgba(120, 120, 120, 0.15))', color: 'var(--text-muted)' }}
                    >
                      {t.syncUnavailable}
                    </span>
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {t.syncDriveBlocked}
                  </p>
                </div>
              </div>
            </div>
          </section>
        )}
          </div>
        </div>
      </div>
    </div>
  );
};
