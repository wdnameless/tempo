import React, { useState, useEffect, useTransition, useRef, useCallback, useMemo } from 'react';
import {
  Sparkles,
  Search,
  ChevronRight,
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
import { Badge, Button, Checkbox, Field, Input, Segmented, Select, Slider, Toggle } from './ui';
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
import {
  useProviders,
  useAIProvider,
  setAIProvider,
} from '../services/providers';
import { ProviderEditor } from './ProviderEditor';
import { ModelPicker } from './ModelPicker';
import {
  buildModelLatencies,
  mergeModelLatencies,
  pickBenchmarkModels,
  type ModelLatency,
} from '../services/modelSpeed';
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
import { SubscriptionBridgeSection } from './SubscriptionBridgeSection';
import { findVoiceInCatalog, useLiveVoices } from '../services/liveCatalog';
import { LiveModelPicker } from './LiveModelPicker';
import { LocalCuaSetupCard } from './LocalCuaSetupCard';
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
const SECTION_INTROS: Record<SettingsSection, { ru: string; en: string }> = {
  general: { ru: 'Таймер, фокус и поведение окна — в одном месте.', en: 'Timer, focus and window behavior in one place.' },
  ai: { ru: 'Провайдеры, модели и правила ассистента.', en: 'Providers, models and assistant rules.' },
  voice: { ru: 'Голос, микрофон и голосовые сценарии.', en: 'Voice, microphone and speech scenarios.' },
  memory: { ru: 'Контекст и долговременная память.', en: 'Context and long-term memory.' },
  notes: { ru: 'Заметки и быстрый ввод.', en: 'Notes and quick capture.' },
  integrations: { ru: 'Расширения и внешние сервисы.', en: 'Extensions and external services.' },
  shortcuts: { ru: 'Горячие клавиши и управление.', en: 'Hotkeys and controls.' },
  notifications: { ru: 'Оповещения и звуки.', en: 'Notifications and sounds.' },
  about: { ru: 'Версия, обновления и сведения о приложении.', en: 'Version, updates and app information.' },
};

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

const SECTION_GROUPS: Array<{ id: string; labelRu: string; labelEn: string; sections: SettingsSection[] }> = [
  {
    id: 'preferences',
    labelRu: 'Рабочая среда',
    labelEn: 'Workspace',
    sections: ['general', 'ai', 'voice', 'memory', 'notes'],
  },
  {
    id: 'system',
    labelRu: 'Система',
    labelEn: 'System',
    sections: ['integrations', 'shortcuts', 'notifications', 'about'],
  },
];

interface SettingsSearchEntry {
  id: string;
  section: SettingsSection;
  subItemId?: string;
  label: string;
  haystack: string;
  targetId?: string;
  targetTestId?: string;
}

const normalizeSearchText = (value: string): string =>
  value.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

function buildSettingsSearchIndex(t: Translations, ru: boolean): SettingsSearchEntry[] {
  const L = (ruText: string, enText: string) => (ru ? ruText : enText);
  const sectionLabels: Record<SettingsSection, string> = {
    general: t.settingsGeneral,
    ai: t.settingsAiTab,
    voice: t.settingsVoiceTab,
    memory: t.settingsMemoryTab,
    notes: t.settingsNotesTab,
    integrations: t.settingsIntegrationsTab,
    shortcuts: t.settingsShortcutsTab,
    notifications: t.settingsNotificationsTab,
    about: t.settingsAboutTab,
  };
  const entries: SettingsSearchEntry[] = [];
  const add = (
    id: string,
    section: SettingsSection,
    label: string,
    keywords: string,
    target: { targetId?: string; targetTestId?: string },
    subItemId?: string,
  ) => {
    entries.push({
      id,
      section,
      subItemId,
      label,
      targetId: target.targetId,
      targetTestId: target.targetTestId,
      haystack: normalizeSearchText(`${label} ${keywords} ${sectionLabels[section]}`),
    });
  };

  add('general-timer-focus', 'general', t.settingsTimerFocus, 'timer focus timer mode pomodoro block stopwatch таймер фокус режим помодоро перерыв', { targetId: 'general-timer-focus' }, 'timer-focus');
  add('general-timer-mode', 'general', t.settingsDefaultMode, 'timer mode default режим таймера по умолчанию помодоро block stopwatch', { targetId: 'setting-timer-mode' }, 'timer-focus');
  add('general-end-sound', 'general', t.settingsEndSound, 'end sound chime bell alarm digital звук сигнал окончания таймера', { targetId: 'setting-end-sound' }, 'timer-focus');
  add('general-focus-minutes', 'general', t.settingsFocusMinutes, 'focus duration minutes длительность фокуса минут', { targetId: 'setting-focus-minutes' }, 'timer-focus');
  add('general-short-break', 'general', t.settingsShortBreak, 'short break minutes короткий перерыв минут', { targetId: 'setting-short-break' }, 'timer-focus');
  add('general-long-break', 'general', t.settingsLongBreak, 'long break minutes длинный перерыв минут', { targetId: 'setting-long-break' }, 'timer-focus');
  add('general-long-break-every', 'general', t.settingsLongBreakEvery, 'long break every interval интервал длинного перерыва', { targetId: 'setting-long-break-every' }, 'timer-focus');
  add('general-rollover', 'general', t.settingsRollover, 'rollover day tasks перенос задач день', { targetId: 'general-rollover' }, 'rollover');
  add('general-rollover-enabled', 'general', t.settingsRollover, 'rollover enabled toggle включить перенос задач', { targetTestId: 'toggle-rollover-enabled' }, 'rollover');
  add('general-rollover-hour', 'general', t.settingsRolloverHour, 'rollover hour day start час переноса начало дня', { targetId: 'setting-rollover-hour' }, 'rollover');
  add('general-media', 'general', t.settingsMedia, 'media storage prune usage disk медиа хранилище очистка память диск', { targetId: 'general-media' }, 'media');
  add('general-prune-media', 'general', t.settingsPruneMedia, 'prune media cleanup delete очистить медиа удалить', { targetId: 'setting-prune-media' }, 'media');

  add('ai-section', 'ai', t.settingsAiTab, 'ai assistant rules instructions api ключ модель правила инструкции ассистент', { targetId: 'section-ai' });
  add('ai-api-key', 'ai', t.settingsApiKey, 'api key token secret ключ api токен', { targetId: 'setting-ai-api-key' });
  add('ai-rules', 'ai', L('Правила агента', 'Agent instructions'), 'user rules инструкции поведение', { targetTestId: 'user-rules-textarea' });
  add('ai-base-url', 'ai', t.settingsBaseUrl, 'base url endpoint provider адрес провайдера', { targetId: 'setting-ai-base-url' });
  add('ai-fetch-models', 'ai', t.settingsFetchModels, 'fetch models list список моделей загрузить', { targetTestId: 'fetch-models-button' });
  add('ai-model', 'ai', t.settingsModel, 'model llm ai модель', { targetId: 'setting-ai-model' });
  add('ai-provider-presets', 'ai', L('Провайдеры', 'Provider presets'), 'provider preset openai anthropic gemini openrouter groq провайдер пресет быстрый выбор', { targetId: 'ai-provider-presets' });
  add('ai-live-sync', 'ai', L('Использовать и в Live', 'Use as Live executor'), 'live executor thin voice синхронизация исполнитель тонкий голос', { targetTestId: 'ai-sync-to-live-executor-btn' });

  add('voice-live-model', 'voice', L('Live-модель · голосовой диалог', 'Live model · voice dialogue'), 'live voice модель голос диалог gemini', { targetTestId: 'voice-live-model-card' });
  add('voice-google-key', 'voice', t.settingsVoiceGoogleKey, 'google api key gemini ключ', { targetTestId: 'voice-google-key-input' });
  add('voice-model', 'voice', t.settingsVoiceModel, 'live model голосовая модель', { targetTestId: 'voice-model-select' });
  add('voice-transport', 'voice', t.settingsVoiceTransport, 'transport gemini live local stt транспорт озвучка', { targetTestId: 'voice-transport-select' });
  add('voice-voice', 'voice', t.settingsVoiceVoice, 'voice голос озвучка zephyr puck kore', { targetTestId: 'voice-voice-select' });
  add('voice-custom-voice', 'voice', t.settingsVoiceCustomVoice, 'custom voice свой голос', { targetTestId: 'voice-voice-custom' });
  add('voice-executor', 'voice', L('Режим работы AI и управление ПК', 'AI executor and computer control'), 'executor исполнитель режим ai управление пк', { targetTestId: 'voice-executor-section' });
  add('voice-executor-same', 'voice', L('Голосовая модель сама', 'Voice model handles it'), 'executor mode same голосовая модель сама', { targetTestId: 'voice-mode-card-same' });
  add('voice-executor-external', 'voice', L('Внешний исполнитель', 'External executor'), 'executor external внешний исполнитель', { targetTestId: 'voice-mode-card-external' });
  add('voice-executor-provider', 'voice', L('Провайдер исполнителя', 'Executor provider'), 'executor provider провайдер исполнителя openai gemini claude compatible', { targetTestId: 'voice-executor-provider-select' });
  add('voice-executor-baseurl', 'voice', L('Base URL исполнителя', 'Executor base URL'), 'executor base url endpoint адрес исполнителя', { targetTestId: 'voice-executor-baseurl-input' });
  add('voice-executor-model', 'voice', L('Модель исполнителя', 'Executor model'), 'executor model модель исполнителя', { targetTestId: 'voice-executor-model-input' });
  add('voice-executor-key', 'voice', L('API-ключ исполнителя', 'Executor API key'), 'executor api key token ключ исполнителя', { targetTestId: 'voice-executor-key-input' });
  add('voice-thin-routing', 'voice', L('Тонкий голосовой маршрут', 'Thin voice routing'), 'thin voice routing тонкий голос маршрут', { targetTestId: 'voice-thin-routing-toggle' });
  add('voice-escalation-provider', 'voice', L('Провайдер эскалации', 'Escalation provider'), 'escalation provider vision эскалация провайдер зрение', { targetTestId: 'voice-escalation-provider-select' });
  add('voice-escalation-model', 'voice', L('Модель эскалации', 'Escalation model'), 'escalation model эскалация модель', { targetTestId: 'voice-escalation-model-input' });
  add('voice-endpointing', 'voice', t.settingsVoiceEndpointing, 'endpointing delay silence задержка endpoinтинг тишина', { targetTestId: 'voice-endpointing-select' });
  add('voice-vad-silence', 'voice', t.settingsVoiceVadSilence, 'vad silence pause тишина пауза', { targetTestId: 'voice-vad-silence-select' });
  add('voice-interruption', 'voice', L('Режим перебивания', 'Interruption mode'), 'interruption barge in перебивание перебить', { targetTestId: 'voice-interruption-select' });
  add('voice-language', 'voice', L('Язык Live-агента', 'Live Agent language'), 'language язык', { targetTestId: 'voice-language-select' });
  add('voice-session-memory', 'voice', L('Память сессий Live', 'Live session memory'), 'session memory sessions history память сессии история', { targetTestId: 'voice-session-memory-section' });
  add('voice-save-sessions', 'voice', L('Сохранять сессии', 'Save sessions'), 'save sessions history сохранять сессии', { targetTestId: 'voice-save-sessions-toggle' });
  add('voice-inject-context', 'voice', L('Передавать прошлый контекст', 'Inject previous context'), 'inject previous context контекст прошлые сессии', { targetTestId: 'voice-inject-context-toggle' });
  add('voice-cleanup-days', 'voice', L('Автоочистка сессий', 'Session auto-cleanup'), 'auto cleanup days retention автоочистка дней хранение', { targetTestId: 'voice-cleanup-days-select' });
  add('voice-prune-sessions', 'voice', L('Очистить старые сессии', 'Prune old sessions'), 'prune sessions cleanup очистить сессии', { targetTestId: 'voice-prune-sessions-btn' });
  add('voice-clear-sessions', 'voice', L('Удалить все сессии', 'Clear all sessions'), 'clear all sessions delete удалить все сессии', { targetTestId: 'voice-clear-sessions-btn' });
  add('voice-coder-provider', 'voice', L('Провайдер кодового агента', 'Coding agent provider'), 'coder coding agent provider кодовый агент провайдер claude codex opencode', { targetTestId: 'voice-coder-provider-select' });
  add('voice-coder-model', 'voice', L('Модель кодового агента', 'Coding agent model'), 'coder coding model модель кодового агента', { targetTestId: 'voice-coder-model-input' });
  add('voice-custom-instructions', 'voice', L('Инструкции оператора', 'Custom operator instructions'), 'custom instructions prompt инструкции оператора промпт', { targetTestId: 'voice-custom-instructions-input' });
  add('voice-hindsight', 'voice', L('Hindsight · долговременная память', 'Hindsight long-term memory'), 'hindsight memory долговременная память', { targetTestId: 'voice-hindsight-section' });
  add('voice-hindsight-enabled', 'voice', L('Включить Hindsight', 'Enable Hindsight'), 'hindsight enabled включить память', { targetTestId: 'voice-hindsight-enabled-toggle' });
  add('voice-hindsight-url', 'voice', L('Hindsight URL', 'Hindsight URL'), 'hindsight url server адрес сервер памяти', { targetTestId: 'voice-hindsight-url-input' });
  add('voice-hindsight-bank', 'voice', L('Hindsight bank', 'Hindsight bank'), 'hindsight bank id банк памяти', { targetTestId: 'voice-hindsight-bank-input' });
  add('voice-hindsight-key', 'voice', L('Hindsight API-ключ', 'Hindsight API key'), 'hindsight api key token ключ', { targetTestId: 'voice-hindsight-key-input' });
  add('voice-hindsight-test', 'voice', L('Проверить Hindsight', 'Test Hindsight'), 'hindsight test connection проверить подключение', { targetTestId: 'voice-hindsight-test-btn' });
  add('voice-micro-judge-model', 'voice', L('Модель микро-судьи', 'Micro judge model'), 'micro judge model микро судья модель', { targetTestId: 'voice-micro-judge-model-input' });
  add('voice-cdp-port', 'voice', L('CDP-порт', 'CDP port'), 'cdp port debug порт отладка', { targetTestId: 'voice-cdp-port-input' });
  add('voice-mcp-port', 'voice', L('Порт локального MCP-сервера', 'Local MCP server port'), 'mcp port server порт сервер', { targetTestId: 'voice-mcp-server-port-input' });
  add('voice-ambient-filter', 'voice', L('Фильтр фонового шума', 'Ambient intent filter'), 'ambient filter noise wake word фон шум фильтр', { targetTestId: 'voice-ambient-filter-selector' });
  add('voice-wake-words', 'voice', L('Слова активации', 'Wake words'), 'wake words activation слова активации', { targetTestId: 'voice-wake-words-input' });
  add('voice-mcp-servers', 'voice', L('MCP-серверы Live', 'Live MCP servers'), 'mcp servers tools серверы инструменты', { targetTestId: 'voice-mcp-servers' });
  add('voice-mcp-add', 'voice', L('Добавить MCP-сервер', 'Add MCP server'), 'mcp add новые серверы добавить', { targetTestId: 'voice-mcp-add' });
  add('voice-doctor', 'voice', L('Диагностика Live', 'Live diagnostics'), 'doctor diagnostics check диагностика проверка', { targetTestId: 'voice-doctor-btn' });
  add('voice-diag-logs', 'voice', L('Журнал диагностики', 'Diagnostics log'), 'diagnostics logs journal журнал логи', { targetTestId: 'voice-diag-logs-card' });

  const voiceToggles: Array<[string, string, string, string]> = [
    ['voice-frame-dedup-toggle', 'Пропуск одинаковых кадров', 'Frame dedup', 'дубликаты кадров скриншоты оптимизация frame'],
    ['voice-post-action-toggle', 'Кадр после действия', 'Post-action frame', 'скриншот после действия action'],
    ['voice-takeover-guard-toggle', 'Защита от перехвата управления', 'Takeover guard', 'перехват управление пользователь guard'],
    ['voice-smooth-mouse-toggle', 'Плавное движение мыши', 'Smooth mouse', 'мышь курсор плавность mouse'],
    ['voice-park-window-toggle', 'Сворачивать окно при клике', 'Park window on click', 'окно свернуть park window'],
    ['voice-ocr-grounding-toggle', 'OCR-привязка к экрану', 'OCR grounding', 'ocr распознавание текста экран grounding'],
    ['voice-fast-local-toggle', 'Быстрые локальные команды', 'Fast local commands', 'локальные команды fast local'],
    ['voice-speech-gated-toggle', 'Зрение по речи', 'Speech-gated vision', 'зрение речь vision speech'],
    ['voice-global-esc-toggle', 'Глобальный Escape', 'Global Escape stop', 'стоп escape глобальная клавиша'],
    ['voice-auto-open-hud-toggle', 'Автооткрытие HUD', 'Auto-open HUD', 'панель hud оверлей auto open'],
    ['voice-overlay-invisible-toggle', 'Скрыть оверлей от захвата', 'Overlay invisible to capture', 'оверлей запись экрана захват overlay'],
    ['voice-headphones-mode-toggle', 'Режим наушников', 'Headphones mode', 'наушники звук headphones'],
    ['voice-private-mode-toggle', 'Приватный режим', 'Private mode', 'приватность секретно private'],
    ['voice-narration-mode-toggle', 'Режим озвучивания', 'Narration mode', 'озвучка narration'],
    ['voice-micro-judge-toggle', 'Микро-судья', 'Micro judge', 'микро судья проверка ответов micro judge'],
    ['voice-mcp-server-toggle', 'Локальный MCP-сервер', 'Local MCP server', 'mcp сервер локальный server'],
  ];
  for (const [testId, ruLabel, enLabel, keywords] of voiceToggles) {
    add(testId, 'voice', L(ruLabel, enLabel), `${keywords} ${ruLabel} ${enLabel}`, { targetTestId: testId });
  }

  add('memory-section', 'memory', t.settingsMemoryTab, 'memory context память контекст провайдер', { targetTestId: 'settings-memory-section' });
  add('memory-provider', 'memory', L('Провайдер памяти', 'Memory provider'), 'memory provider hindsight local file custom none провайдер памяти', { targetTestId: 'memory-provider-select' });
  add('memory-import', 'memory', L('Импорт конфигурации памяти', 'Import memory config'), 'import config file toml json импорт конфиг файл память', { targetTestId: 'memory-import-path-input' });
  add('memory-hindsight-bank', 'memory', L('Hindsight bank ID', 'Hindsight bank ID'), 'hindsight bank id банк памяти', { targetTestId: 'memory-hindsight-bank-input' });
  add('memory-local-file', 'memory', L('Файл локальной памяти', 'Local memory file'), 'local file path память файл путь', { targetTestId: 'memory-local-file-path-input' });
  add('memory-custom', 'memory', L('Своя память (HTTP)', 'Custom memory (HTTP)'), 'custom http memory своя память сервер', { targetTestId: 'memory-custom-settings' });

  add('notes-section', 'notes', t.settingsNotesTab, 'notes vault obsidian path заметки хранилище папка', { targetId: 'section-notes' });
  add('notes-path', 'notes', t.settingsNotesPathLabel, 'notes vault path folder папка заметки путь', { targetId: 'settings-notes-path-input' });
  add('notes-save', 'notes', t.settingsNotesSave, 'save notes vault path сохранить заметки', { targetTestId: 'settings-notes-save-btn' });
  add('notes-open', 'notes', t.settingsNotesOpenFolder, 'open notes folder открыть папку заметок', { targetTestId: 'settings-notes-open-btn' });

  add('integrations', 'integrations', t.settingsIntegrationsTab, 'integrations extensions plugins skills webhooks mcp расширения плагины скиллы вебхуки', { targetTestId: 'extensions-section' });
  add('integrations-mcp', 'integrations', L('MCP-серверы', 'MCP servers'), 'mcp servers tools серверы инструменты', { targetTestId: 'extensions-section' });

  add('live-hotkey', 'shortcuts', L('Глобальный вызов Live-агента', 'Global Live Agent hotkey'), 'global hotkey live invoke shortcut глобальная клавиша вызов', { targetTestId: 'live-invoke-hotkey-record-btn' });
  add('shortcuts-list', 'shortcuts', t.settingsShortcuts, 'shortcuts hotkeys keyboard горячие клавиши комбинации', { targetTestId: 'shortcuts-list' });

  add('notif-missed', 'notifications', t.notifMissedTitle, 'missed digest notifications пропущенные уведомления дайджест', { targetId: 'notifications-missed' });
  add('notif-missed-max', 'notifications', t.notifMissedMax, 'missed digest max count количество пропущенных', { targetId: 'setting-notif-missed-max' });
  add('notif-sound', 'notifications', t.notifSoundTitle, 'notification sound alarm volume звук громкость уведомления', { targetId: 'notifications-sound' });
  add('notif-updates', 'notifications', t.notifUpdatesTitle, 'updates auto check notifications обновления автопроверка', { targetId: 'notifications-updates' });

  add('about-section', 'about', t.settingsAbout, 'about version account о программе версия', { targetId: 'section-about' });
  add('about-portable', 'about', t.settingsPortable, 'portable data dir path портативный данные папка', { targetId: 'setting-portable' });
  add('about-directories', 'about', t.settingsDirectories, 'directories folders paths папки каталоги модели логи', { targetId: 'setting-directories' });
  add('about-autostart', 'about', t.settingsAutostart, 'autostart startup launch автозапуск', { targetId: 'setting-autostart-toggle' });
  add('about-updates', 'about', t.settingsUpdatesTitle, 'update check version обновление проверка версия', { targetId: 'setting-check-update' });
  add('about-sync', 'about', t.syncTitle, 'sync synchronization devices синхронизация устройства', { targetId: 'sync-method-label' });
  add('about-sync-folder', 'about', t.syncSharedFolderPath, 'sync folder path папка синхронизации', { targetId: 'setting-sync-folder' });
  add('about-sync-now', 'about', t.syncNow, 'sync now запустить синхронизацию', { targetId: 'setting-sync-now' });
  add('about-sync-media', 'about', t.syncMediaFiles, 'sync media files медиа файлы', { targetId: 'setting-sync-media' });

  return entries;
}

function SettingsDisclosure({
  id,
  testId,
  title,
  hint,
  children,
}: {
  id?: string;
  testId?: string;
  title: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <details
      id={id}
      data-testid={testId}
      className="group rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg)]"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--radius-control)] px-3.5 py-3 text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-body font-medium text-[var(--text)]">{title}</span>
          {hint && <span className="mt-0.5 block text-meta text-[var(--text-muted)]">{hint}</span>}
        </span>
        <ChevronRight
          className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform duration-[var(--duration-fast)] group-open:rotate-90"
          aria-hidden="true"
        />
      </summary>
      <div className="space-y-3 border-t border-[var(--border)] px-3.5 pb-3.5 pt-3.5">{children}</div>
    </details>
  );
}

export const SettingsView: React.FC<SettingsViewProps> = (props) => {
  const {
    aiSettings,
    onUpdateAISettings,
    initialSection = 'general',
  } = props;
  const t = I18nService.t();
  const ru = I18nService.getLang() === 'ru';
  const L = (ruText: string, enText: string) => (ru ? ruText : enText);
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection);
  const [activeSubItem, setActiveSubItem] = useState<string | null>(
    SECTION_SUB_ITEMS[initialSection]?.[0]?.id ?? null,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const [jumpTick, setJumpTick] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingJumpRef = useRef<SettingsSearchEntry | null>(null);
  const searchIndex = useMemo(() => buildSettingsSearchIndex(t, ru), [t, ru]);
  const searchActive = searchQuery.trim().length > 0;
  const searchResults = useMemo(() => {
    const tokens = normalizeSearchText(searchQuery).split(' ').filter(Boolean);
    if (tokens.length === 0) return [];
    return searchIndex.filter((entry) => tokens.every((token) => entry.haystack.includes(token)));
  }, [searchQuery, searchIndex]);
  const safeResultIndex = searchResults.length > 0 ? Math.min(activeResultIndex, searchResults.length - 1) : 0;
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
    setActiveResultIndex(0);
  }, [searchQuery]);

  useEffect(() => {
    if (contentRef.current && !pendingJumpRef.current) contentRef.current.scrollTop = 0;
  }, [activeSection]);

  useEffect(() => {
    const entry = pendingJumpRef.current;
    if (!entry) return;
    pendingJumpRef.current = null;
    const target = entry.targetId
      ? document.getElementById(entry.targetId)
      : entry.targetTestId
        ? document.querySelector<HTMLElement>(`[data-testid="${entry.targetTestId}"]`)
        : null;
    const prerequisite = entry.id.startsWith('voice-hindsight-')
      ? 'voice-hindsight-enabled-toggle'
      : entry.id.startsWith('voice-executor-') || entry.id.startsWith('voice-escalation-') || entry.id === 'voice-thin-routing'
        ? 'voice-mode-card-external'
        : entry.section === 'memory' ? 'memory-provider-select' : null;
    const el = target ?? (prerequisite && document.querySelector<HTMLElement>(`[data-testid="${prerequisite}"]`))
      ?? document.getElementById(`section-${entry.section}`);
    if (!el) return;
    let parent: HTMLElement | null = el;
    while (parent) {
      if (parent.tagName === 'DETAILS') {
        (parent as HTMLDetailsElement).open = true;
      }
      parent = parent.parentElement;
    }
    const focusTarget = el.matches('input, select, textarea, button, a[href], [tabindex]')
      ? el
      : el.querySelector<HTMLElement>(
          'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]',
        );
    (focusTarget ?? el).scrollIntoView?.({ block: 'center' });
    focusTarget?.focus({ preventScroll: true });
    const highlighted = focusTarget ?? el;
    const { outline, outlineOffset } = highlighted.style;
    highlighted.style.outline = '2px solid var(--focus-ring)';
    highlighted.style.outlineOffset = '2px';
    const clearHighlight = () => {
      highlighted.style.outline = outline;
      highlighted.style.outlineOffset = outlineOffset;
    };
    const timer = window.setTimeout(clearHighlight, 1600);
    return () => {
      window.clearTimeout(timer);
      clearHighlight();
    };
  }, [jumpTick]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.target instanceof Element && event.target.closest('[role="dialog"]')) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (event.key === '/' && !modifier && !event.altKey) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !target?.isContentEditable) {
          event.preventDefault();
          searchInputRef.current?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const jumpToEntry = (entry: SettingsSearchEntry) => {
    pendingJumpRef.current = entry;
    const subs = SECTION_SUB_ITEMS[entry.section];
    startTransition(() => {
      setActiveSection(entry.section);
      setActiveSubItem(entry.subItemId ?? subs?.[0]?.id ?? null);
      setSearchQuery('');
      setActiveResultIndex(0);
      setJumpTick((tick) => tick + 1);
    });
  };

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (searchResults.length > 0) {
        setActiveResultIndex((index) => (index + 1) % searchResults.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (searchResults.length > 0) {
        setActiveResultIndex((index) => (index - 1 + searchResults.length) % searchResults.length);
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const entry = searchResults[safeResultIndex];
      if (entry) jumpToEntry(entry);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (searchQuery) {
        setSearchQuery('');
      } else {
        searchInputRef.current?.blur();
      }
    }
  };

  const handleTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = SECTION_DEFS.findIndex((section) => section.id === activeSection);
    let nextIndex: number;
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % SECTION_DEFS.length;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + SECTION_DEFS.length) % SECTION_DEFS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SECTION_DEFS.length - 1;
    else return;
    event.preventDefault();
    const nextId = SECTION_DEFS[nextIndex].id;
    handleSelectSection(nextId);
    window.setTimeout(() => document.getElementById(`tab-${nextId}`)?.focus(), 0);
  };

  const renderHighlighted = (text: string) => {
    const tokens = normalizeSearchText(searchQuery).split(' ').filter(Boolean);
    if (tokens.length === 0) return text;
    const pattern = new RegExp(
      `(${tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
      'ig',
    );
    return text.split(pattern).map((part, index) =>
      index % 2 === 1 ? (
        <mark key={index} className="rounded-sm bg-[var(--accent-soft)] px-0.5 text-[var(--text)]">
          {part}
        </mark>
      ) : (
        part
      ),
    );
  };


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
  const [fetchedModels, setFetchedModels] = useState<ModelLatency[]>([]);
  const [isFetchingModels, setIsFetchingModels] = useState<boolean>(false);
  const [fetchModelsError, setFetchModelsError] = useState<string | null>(null);
  const [fetchModelsSuccess, setFetchModelsSuccess] = useState<boolean>(false);
  /** Spreading a partial prop would drop the fields the caller did not mention. */
  const ai = aiSettings ?? DEFAULT_AI_SETTINGS;
  const { profiles: aiProfiles, error: aiProvidersError, loading: aiProvidersLoading } = useProviders();
  const activeAIProvider = useAIProvider();
  const activeAIProviderId = activeAIProvider?.id ?? '';
  const usingCustomAIProvider = Boolean(activeAIProvider);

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
      mcpSyncedSigRef.current = JSON.stringify(updated.mcpServers);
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

  const [controlBusy, setControlBusy] = useState(false);
  const [controlError, setControlError] = useState('');
  const handleLiveAccessChange = async (enabled: boolean) => {
    setControlBusy(true);
    setControlError('');
    try {
      setLiveSettings(await saveLiveSettings({ accessLevel: enabled ? 'full' : 'ask' }));
    } catch (error) {
      setControlError(String(error));
    } finally {
      setControlBusy(false);
    }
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

  useEffect(() => {
    if (usingCustomAIProvider) {
      setKeyStored(false);
      setApiKeyInput('');
      return;
    }
    let active = true;
    void AIGateway.hasKey().then((has) => {
      if (active) setKeyStored(has);
    });
    return () => {
      active = false;
    };
  }, [usingCustomAIProvider, activeAIProviderId]);

  const handleSaveApiKey = async () => {
    if (usingCustomAIProvider || !apiKeyInput.trim()) return;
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
    if (usingCustomAIProvider) return;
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
    if (usingCustomAIProvider) return;
    setIsFetchingModels(true);
    setFetchModelsError(null);
    setFetchModelsSuccess(false);
    try {
      const list = await AIGateway.listModels(ai.baseUrl);
      if (list && list.length > 0) {
        const base = buildModelLatencies(list);
        setFetchedModels(base);
        setFetchModelsSuccess(true);
        const existingRegistry = StoreService.getPreference<string[]>('tempo_ai_models', []);
        const mergedRegistry = Array.from(new Set([...existingRegistry, ...list]));
        await StoreService.setPreference('tempo_ai_models', mergedRegistry);
        const candidates = pickBenchmarkModels(list, ai.model);
        if (typeof AIGateway.probeModels === 'function' && candidates.length > 0) {
          const probed = await Promise.resolve(
            AIGateway.probeModels(ai.baseUrl, candidates, 2),
          ).catch(() => []);
          if (Array.isArray(probed)) {
            setFetchedModels((previous) =>
              mergeModelLatencies(previous.length > 0 ? previous : base, probed),
            );
          }
        }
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
      const result = await installUpdate(updateInfo);
      if (!result.ok) {
        setSaveStatus('error');
        setSaveErrorMessage(result.message);
        setIsInstallingUpdate(false);
      }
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

  const activeSectionDef = SECTION_DEFS.find((section) => section.id === activeSection);
  const sectionIntro = SECTION_INTROS[activeSection];

  return (
    <div className="settings-view flex h-full overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <aside className="flex w-48 min-[1180px]:w-56 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] select-none">
        <div className="shrink-0 px-3 pb-4 pt-5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] text-[var(--accent)]">
              <Sliders className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-heading font-semibold tracking-[-0.02em]">{t.settingsTitle}</h1>
              <p className="truncate text-[11px] text-[var(--text-muted)]">{t.settingsSubtitle}</p>
            </div>
          </div>
        </div>
        <div className="shrink-0 px-2.5 pb-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                data-testid="settings-search-input"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={L('Поиск настроек…', 'Search settings…')}
                aria-label={L('Поиск настроек', 'Search settings')}
                aria-keyshortcuts="Control+F Meta+F"
                title={L('Поиск настроек (Ctrl+F)', 'Search settings (Ctrl+F)')}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={searchActive}
                aria-controls={searchActive ? 'settings-search-results' : undefined}
                aria-activedescendant={
                  searchActive && searchResults.length > 0
                    ? `settings-result-${searchResults[safeResultIndex].id}`
                    : undefined
                }
                className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] pl-8 pr-8 text-body text-[var(--text)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)] [&::-webkit-search-cancel-button]:hidden"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label={L('Очистить поиск', 'Clear search')}
                  title={L('Очистить поиск', 'Clear search')}
                  className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {searchActive ? (
            <div className="flex min-h-0 grow flex-col overflow-y-auto px-2.5 pb-2.5">
              <div
                id="settings-search-results"
                role="listbox"
                aria-label={L('Результаты поиска', 'Search results')}
                className="flex flex-col gap-0.5"
              >
                {searchResults.length === 0 ? (
                  <div
                    role="status"
                    className="flex flex-col items-start gap-2 rounded-[var(--radius-control)] border border-dashed border-[var(--border)] p-3 text-meta text-[var(--text-muted)]"
                  >
                    <span>{L('Ничего не найдено', 'Nothing found')}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        searchInputRef.current?.focus();
                      }}
                      className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1.5 text-meta font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    >
                      {L('Сбросить поиск', 'Reset search')}
                    </button>
                  </div>
                ) : (
                  searchResults.map((entry, index) => {
                    const sectionDef = SECTION_DEFS.find((section) => section.id === entry.section);
                    const isActiveResult = index === safeResultIndex;
                    return (
                      <button
                        key={entry.id}
                        id={`settings-result-${entry.id}`}
                        type="button"
                        role="option"
                        aria-selected={isActiveResult}
                        onMouseEnter={() => setActiveResultIndex(index)}
                        onClick={() => jumpToEntry(entry)}
                        className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-[var(--radius-control)] px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                          isActiveResult
                            ? 'bg-[var(--surface-active)] text-[var(--text)]'
                            : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                        }`}
                      >
                        <span className="text-body font-medium leading-snug">
                          {renderHighlighted(entry.label)}
                        </span>
                        <span className="text-meta leading-tight text-[var(--text-muted)]">
                          {sectionDef ? t[sectionDef.labelKey] : ''}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
              {searchResults.length > 0 && (
                <div role="status" className="px-2.5 pt-2 text-[11px] text-[var(--text-muted)]">
                  {L(`Найдено: ${searchResults.length}`, `${searchResults.length} found`)}
                </div>
              )}
            </div>
          ) : (
            <div
              role="tablist"
              aria-orientation="vertical"
              aria-label={t.settingsTitle}
              onKeyDown={handleTabListKeyDown}
              className="flex min-h-0 grow flex-col gap-0.5 overflow-y-auto px-2.5 pb-2.5"
            >
              {SECTION_GROUPS.map((group) => (
                <div key={group.id} role="presentation" className="flex flex-col gap-0.5">
                  <div
                    aria-hidden="true"
                    className="px-2.5 pb-0.5 pt-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
                  >
                    {L(group.labelRu, group.labelEn)}
                  </div>
                  {group.sections.map((secId) => {
                    const sec = SECTION_DEFS.find((section) => section.id === secId);
                    if (!sec) return null;
                    const isActive = activeSection === sec.id;
                    const subItems = SECTION_SUB_ITEMS[sec.id];
                    return (
                      <div key={sec.id} className="flex flex-col">
                        <button
                          role="tab"
                          id={`tab-${sec.id}`}
                          aria-selected={isActive}
                          aria-controls={`section-${sec.id}`}
                          tabIndex={isActive ? 0 : -1}
                          onClick={() => handleSelectSection(sec.id)}
                          title={t[sec.labelKey]}
                          className={`group relative flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-body font-medium leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
                            isActive
                              ? 'bg-[var(--surface-active)] text-[var(--text)]'
                              : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                          }`}
                        >
                          {isActive && (
                            <span
                              aria-hidden="true"
                              className="absolute left-0 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-[var(--accent)]"
                            />
                          )}
                          <span
                            className={`shrink-0 ${
                              isActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)] group-hover:text-[var(--text)]'
                            }`}
                          >
                            {sec.icon}
                          </span>
                          <span className="min-w-0 py-px">{t[sec.labelKey]}</span>
                        </button>

                        {isActive && subItems && subItems.length > 0 && (
                          <div className="my-1 ml-4 space-y-0.5 border-l border-[var(--border)] pl-2.5">
                            {subItems.map((sub) => {
                              const isSubActive = activeSubItem === sub.id;
                              return (
                                <button
                                  key={sub.id}
                                  type="button"
                                  data-testid={`settings-subitem-${sub.id}`}
                                  onClick={() => handleSubItemClick(sub)}
                                  className={`block w-full cursor-pointer rounded-md px-2.5 py-1.5 text-left text-meta leading-tight transition-colors ${
                                    isSubActive
                                      ? 'bg-[var(--surface-hover)] font-semibold text-[var(--accent)]'
                                      : 'font-normal text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                                  }`}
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
                </div>
              ))}
            </div>
          )}
        </aside>

        <div ref={contentRef} className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-7">
          <div className="mx-auto w-full max-w-4xl space-y-7">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] shadow-sm">
                  {activeSectionDef?.icon}
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                    {L('Настройки', 'Settings')}
                  </div>
                  <h2 className="mt-0.5 text-page font-semibold tracking-[-0.03em]">
                    {activeSectionDef ? t[activeSectionDef.labelKey] : t.settingsTitle}
                  </h2>
                  <p className="mt-1 max-w-xl text-body text-[var(--text-muted)]">
                    {ru ? sectionIntro.ru : sectionIntro.en}
                  </p>
                </div>
              </div>
              <div className="flex min-h-8 min-w-0 shrink-0 items-center gap-2">
                {saveStatus === 'saved' && (
                  <span
                    role="status"
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--success-border)] bg-[var(--success-soft)] px-3 py-1 text-meta font-medium text-[var(--success)]"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {t.settingsSaved}
                  </span>
                )}
                {saveStatus === 'error' && (
                  <span
                    role="alert"
                    className="inline-flex max-w-[360px] items-center gap-1.5 truncate rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-1 text-meta font-medium text-[var(--danger-text)]"
                  >
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{saveErrorMessage || 'Save failed'}</span>
                  </span>
                )}
              </div>
            </div>
            {/* ========================================================================= */}
            {/* 1. GENERAL SECTION                                                        */}
            {/* ========================================================================= */}
            {activeSection === 'general' && (
              <section id="section-general" role="tabpanel" aria-label={t.settingsGeneral} className="space-y-7">
                <div
                  id="general-timer-focus"
                  className="scroll-mt-6 space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
                >
                  <h2 className="text-heading font-semibold tracking-[-0.015em]">
                    {t.settingsTimerFocus}
                  </h2>

                  <div className="grid grid-cols-1 gap-4 min-[1120px]:grid-cols-2">
                    <Field label={t.settingsDefaultMode}>
                      <Select
                        id="setting-timer-mode"
                        aria-label={t.settingsDefaultMode}
                        value={general.timerMode}
                        onChange={(e) =>
                          handleSaveGeneral({
                            timerMode: e.target.value as GeneralSettings['timerMode'],
                          })
                        }
                      >
                        <option value="pomodoro">{t.settingsModePomodoro}</option>
                        <option value="block">{t.settingsBlockPreset}</option>
                        <option value="stopwatch">{t.settingsModeStopwatch}</option>
                      </Select>
                    </Field>

                    <Field label={t.settingsEndSound}>
                      <Select
                        id="setting-end-sound"
                        aria-label={t.settingsEndSound}
                        value={general.endSound}
                        onChange={(e) => handleSaveGeneral({ endSound: e.target.value })}
                      >
                        <option value="chime">{t.settingsSoundChime}</option>
                        <option value="bell">{t.settingsSoundBell}</option>
                        <option value="alarm">{t.settingsSoundAlarm}</option>
                        <option value="digital">{t.settingsSoundDigital}</option>
                      </Select>
                    </Field>
                  </div>

                  <div className="grid grid-cols-2 items-end gap-3 pt-1 min-[1120px]:grid-cols-4">
                    <Field label={t.settingsFocusMinutes}>
                      <Input
                        id="setting-focus-minutes"
                        aria-label={t.settingsFocusDurationAria}
                        type="number"
                        min="1"
                        max="180"
                        value={general.focusMinutes}
                        onChange={(e) =>
                          handleSaveGeneral({ focusMinutes: parseInt(e.target.value, 10) || 25 })
                        }
                      />
                    </Field>

                    <Field label={t.settingsShortBreak}>
                      <Input
                        id="setting-short-break"
                        aria-label={t.settingsShortBreakAria}
                        type="number"
                        min="1"
                        max="60"
                        value={general.shortBreakMinutes}
                        onChange={(e) =>
                          handleSaveGeneral({ shortBreakMinutes: parseInt(e.target.value, 10) || 5 })
                        }
                      />
                    </Field>

                    <Field label={t.settingsLongBreak}>
                      <Input
                        id="setting-long-break"
                        aria-label={t.settingsLongBreakAria}
                        type="number"
                        min="1"
                        max="90"
                        value={general.longBreakMinutes}
                        onChange={(e) =>
                          handleSaveGeneral({ longBreakMinutes: parseInt(e.target.value, 10) || 15 })
                        }
                      />
                    </Field>

                    <Field label={t.settingsLongBreakEvery}>
                      <Input
                        id="setting-long-break-every"
                        aria-label={t.settingsLongBreakEveryAria}
                        type="number"
                        min="1"
                        max="12"
                        value={general.longBreakEvery}
                        onChange={(e) =>
                          handleSaveGeneral({ longBreakEvery: parseInt(e.target.value, 10) || 4 })
                        }
                      />
                    </Field>
                  </div>
                </div>

            <div
              id="general-rollover"
              className="scroll-mt-6 space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <h2 className="text-heading font-semibold tracking-[-0.015em]">
                    {t.settingsRollover}
                  </h2>
                  <p className="text-body text-[var(--text-muted)]">{t.settingsRolloverHint}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <span className="text-meta text-[var(--text-muted)]">
                    {rolloverEnabled ? t.settingsEnabled : t.settingsDisabled}
                  </span>
                  <Toggle
                    checked={rolloverEnabled}
                    onChange={(checked) => void handleToggleRollover(checked)}
                    ariaLabel={t.settingsRollover}
                    testId="toggle-rollover-enabled"
                  />
                </div>
              </div>
              <div className="max-w-xs">
                <Field label={t.settingsRolloverHour}>
                  <Select
                    id="setting-rollover-hour"
                    aria-label={t.settingsRolloverHour}
                    value={general.rolloverHour}
                    onChange={(e) =>
                      handleSaveGeneral({ rolloverHour: parseInt(e.target.value, 10) })
                    }
                  >
                    {Array.from({ length: 24 }).map((_, h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, '0')}:00
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            </div>

            <div
              id="general-media"
              className="scroll-mt-6 space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <h2 className="text-heading font-semibold tracking-[-0.015em]">{t.settingsMedia}</h2>
                  <p className="text-body text-[var(--text-muted)]">{t.settingsMediaHint}</p>
                </div>
                <Button id="setting-prune-media" variant="secondary" size="sm" onClick={handlePruneMedia} disabled={isPruning}>
                  {isPruning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <HardDrive className="h-3.5 w-3.5" />
                  )}
                  {t.settingsPruneMedia}
                </Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] p-3.5 text-body">
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium">
                    {t.settingsMediaUsed.replace(
                      '{used}',
                      mediaStats ? formatBytes(mediaStats.total) : '0 B',
                    )}
                  </div>
                  <div className="text-meta text-[var(--text-muted)]">
                    {t.settingsMediaLimit.replace(
                      '{limit}',
                      formatBytes(general.mediaLimitBytes || DEFAULT_MEDIA_LIMIT_BYTES),
                    )}
                  </div>
                </div>
                {mediaStats && (
                  <div className="text-right text-meta text-[var(--text-muted)]">
                    {t.settingsCategoriesTracked.replace(
                      '{count}',
                      String(Object.keys(mediaStats.by_kind ?? {}).length),
                    )}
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
          <section id="section-ai" role="tabpanel" aria-label={t.settingsAiTab} className="space-y-6">
            <SubscriptionBridgeSection ru={I18nService.getLang() === 'ru'} />
            <div className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]">
              <div className="flex items-start gap-3 border-b border-[var(--border)] px-5 py-4 sm:px-6">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-[var(--elevated)] text-[var(--accent)]">
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-heading font-semibold tracking-[-0.015em]">
                    {t.settingsAssistant}
                  </h2>
                  <p className="mt-0.5 text-meta text-[var(--text-muted)]">
                    {L(
                      'Выберите провайдера, модель и правила, по которым ассистент отвечает.',
                      'Choose the provider, model and rules the assistant follows.',
                    )}
                  </p>
                </div>
              </div>

              <div className="space-y-6 px-5 py-5 sm:px-6">
                <div className="space-y-3" data-testid="ai-provider-section">
                  <label
                    htmlFor="setting-ai-provider"
                    className="block text-meta font-medium text-[var(--text-secondary)]"
                  >
                    {L('Провайдер ИИ', 'AI provider')}
                  </label>
                  <Select
                    id="setting-ai-provider"
                    data-testid="ai-provider-select"
                    aria-label={L('Провайдер ИИ', 'AI provider')}
                    value={activeAIProviderId}
                    onChange={(e) => setAIProvider(e.target.value)}
                  >
                    <option value="">
                      {L('По умолчанию (встроенный ключ)', 'Default (built-in key)')}
                    </option>
                    {aiProfiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name}
                      </option>
                    ))}
                  </Select>
                  {aiProvidersLoading && (
                    <p className="text-meta text-[var(--text-muted)]">
                      {L('Загрузка провайдеров…', 'Loading providers…')}
                    </p>
                  )}
                  {aiProvidersError && (
                    <p role="alert" className="text-meta text-[var(--danger-text)]">
                      {aiProvidersError}
                    </p>
                  )}
                  <p className="text-meta leading-relaxed text-[var(--text-muted)]">
                    {usingCustomAIProvider
                      ? L(
                          'Запросы идут через выбранный профиль. Его URL, ключ и модель хранятся в профиле.',
                          'Requests use the selected profile. Its URL, key and model are stored in the profile.',
                        )
                      : L(
                          'Запросы идут через встроенного провайдера с ключом ниже.',
                          'Requests use the default provider with the key below.',
                        )}
                  </p>
                  <ProviderEditor
                    ru={ru}
                    selectedId={activeAIProviderId}
                    onSelect={(profile) => setAIProvider(profile?.id ?? '')}
                  />
                </div>

                {!usingCustomAIProvider && (
                  <div className="space-y-6 border-t border-[var(--border)] pt-6">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor="setting-ai-api-key"
                          className="text-meta font-medium text-[var(--text-secondary)]"
                        >
                          {t.settingsApiKey}
                        </label>
                        {keyStored && (
                          <Badge tone="success">{L('Ключ сохранён', 'Key stored')}</Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          id="setting-ai-api-key"
                          aria-label={t.settingsApiKeyAria}
                          type="password"
                          placeholder={
                            keyStored ? t.syncApiKeyPlaceholderStored : t.syncApiKeyPlaceholderEmpty
                          }
                          value={apiKeyInput}
                          onChange={(e) => setApiKeyInput(e.target.value)}
                          className="h-9 min-w-[220px] flex-1 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] px-3 font-mono text-body text-[var(--text)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="primary"
                          onClick={handleSaveApiKey}
                          disabled={isKeySaving || !apiKeyInput.trim()}
                        >
                          {isKeySaving ? t.settingsSaving : t.settingsSaveKey}
                        </Button>
                        {keyStored && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={handleClearApiKey}
                            disabled={isKeySaving}
                          >
                            {t.settingsRemove}
                          </Button>
                        )}
                      </div>
                      <p className="text-meta text-[var(--text-muted)]">
                        {keyStored ? t.settingsKeyHidden : t.settingsKeyStored}
                      </p>
                      {(() => {
                        const hint = keyProviderHint(ai.baseUrl, apiKeyInput);
                        return hint ? (
                          <p className="text-meta text-[var(--warning)]">
                            {t.settingsKeyMismatch.replace('{provider}', hint)}
                          </p>
                        ) : null;
                      })()}
                      <p className="text-meta text-[var(--text-muted)]">{t.settingsKeyOptionalHint}</p>
                    </div>

                    <div className="space-y-3">
                      <SettingsDisclosure
                        id="ai-provider-presets"
                        title={L('Быстрый выбор провайдера', 'Provider presets')}
                        hint={L(
                          'OpenAI, Anthropic, Gemini, OpenRouter, OpenCode Go',
                          'OpenAI, Anthropic, Gemini, OpenRouter, OpenCode Go',
                        )}
                      >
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
                              className="cursor-pointer rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1.5 text-meta font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)]"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </SettingsDisclosure>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="setting-ai-base-url"
                          className="block text-meta font-medium text-[var(--text-secondary)]"
                        >
                          {t.settingsBaseUrl}
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            id="setting-ai-base-url"
                            aria-label={t.settingsBaseUrlAria}
                            type="text"
                            value={ai.baseUrl}
                            onChange={(e) =>
                              onUpdateAISettings?.({
                                ...ai,
                                baseUrl: e.target.value,
                              })
                            }
                            className="h-9 min-w-[220px] flex-1 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] px-3 font-mono text-body text-[var(--text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--focus-ring)]"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            data-testid="fetch-models-button"
                            onClick={handleFetchModels}
                            disabled={isFetchingModels}
                          >
                            {isFetchingModels ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {isFetchingModels
                                ? t.settingsFetchingModels
                                : t.settingsFetchModels}
                            </span>
                          </Button>
                        </div>
                      </div>

                      {fetchModelsError && (
                        <div
                          className="flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-meta text-[var(--danger-text)]"
                          data-testid="fetch-models-error"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{fetchModelsError}</span>
                        </div>
                      )}
                      {fetchModelsSuccess && (
                        <div className="flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--success-border)] bg-[var(--success-soft)] px-3 py-2 text-meta text-[var(--success)]">
                          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>
                            {t.settingsModelsFetched} ({fetchedModels.length})
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="space-y-3 border-t border-[var(--border)] pt-5">
                      <label className="block text-meta font-medium text-[var(--text-secondary)]">
                        {t.settingsModel}
                      </label>

                      {fetchedModels.length > 0 && (
                        <ModelPicker
                          ru={ru}
                          models={fetchedModels}
                          value={ai.model}
                          probing={isFetchingModels}
                          onChange={(model) =>
                            onUpdateAISettings?.({
                              ...ai,
                              model,
                            })
                          }
                        />
                      )}

                      <div className="space-y-1">
                        <input
                          id="setting-ai-model"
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
                          className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--elevated)] px-3 font-mono text-body text-[var(--text)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--focus-ring)]"
                        />
                        <p className="text-meta text-[var(--text-muted)]">
                          {t.settingsCustomModelHint}
                        </p>
                      </div>

                      {ai.baseUrl.trim() && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
                          <span className="max-w-md text-meta text-[var(--text-muted)]">
                            {liveSettings.executorMode === 'external' &&
                            liveSettings.executorBaseUrl.trim() === ai.baseUrl.trim() &&
                            liveSettings.executorModel.trim() ===
                              (ai.model.trim() || liveSettings.executorModel.trim())
                              ? `Live уже использует этот провайдер (${liveSettings.executorModel}${liveSettings.thinVoiceRouting ? ', Тонкий голос' : ''})`
                              : 'Подключить этот провайдер как основной исполнитель Live (Tier 1 + Тонкий голос)'}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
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
                          >
                            {L('Использовать модель и в Live', 'Also use this model in Live')}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <UserRulesPanel />
          </section>
        )}
        {/* ========================================================================= */}
        {/* VOICE SECTION (Live Agent: Conversation Model vs Executor Model)          */}
        {/* ========================================================================= */}
        {activeSection === 'voice' && (
          <section id="section-voice" role="tabpanel" aria-label={t.settingsVoiceTab} className="space-y-6">
            {/* Architecture overview banner */}
            <div className="rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-meta text-[var(--text-muted)]">
                <span>
                  <span className="font-semibold text-[var(--text)]">1 · {L('Live-модель', 'Live model')}</span>
                  {' — '}
                  {L('голосовой диалог', 'voice dialogue')}
                </span>
                <span>
                  <span className="font-semibold text-[var(--text)]">2 · {L('Исполнитель', 'Executor')}</span>
                  {' — '}
                  {L('действия и инструменты', 'actions and tools')}
                </span>
              </div>
              <p className="mt-1 text-meta leading-relaxed text-[var(--text-muted)]">
                {L(
                  'Слушает микрофон и отвечает голосом; исполнитель управляет ПК, файлами и MCP.',
                  'Listens and replies by voice; the executor operates the PC, files and MCP.',
                )}
              </p>
            </div>

            {/* CARD 1: Live Conversation Model */}
            <div
              data-testid="voice-live-model-card"
              className="space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
                <div className="flex items-center gap-2">
                  <Mic className="w-4 h-4 text-[var(--text-muted)]" />
                  <h2 className="text-sm font-semibold text-[var(--text)]">
                    {L('1. Live-модель · голосовой диалог', '1. Live model · voice dialogue')}
                  </h2>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--elevated)] text-[var(--text-muted)] border border-[var(--border)]">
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
              className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[var(--accent)]" />
                  <h2 className="text-sm font-semibold text-[var(--text)]">
                    {L('2. Режим работы AI и управление ПК', '2. AI executor and computer control')}
                  </h2>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--elevated)] text-[var(--text-muted)] border border-[var(--border)]">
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
                    <label htmlFor="voice-pc-control">{t.livePcControl}</label>
                  </div>
                  <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                    Разрешает запуск приложений и серверов, команды, ввод и изменение файлов без подтверждений. Трансляция экрана включается отдельно.
                  </p>
                </div>
                <input
                  type="checkbox"
                  id="voice-pc-control"
                  disabled={controlBusy}
                  checked={liveSettings.accessLevel === 'full'}
                  onChange={(e) => void handleLiveAccessChange(e.target.checked)}
                  className="h-4 w-4 accent-amber-500 cursor-pointer shrink-0"
                />
              </div>
              {controlError && <p role="alert" className="text-xs text-[var(--danger)]">{controlError}</p>}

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

            <LocalCuaSetupCard liveSettings={liveSettings} onApplyPatch={handleLivePatch} />

            {/* CARD 3: OS Control, Timings & Optimizations */}
            <div
              className="space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
              style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center gap-2 pb-1">
                <Sliders className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h2 className="text-sm font-semibold text-[var(--text)]">
                  3. Управление ПК, тайминги и память
                </h2>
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
              <SettingsDisclosure
                id="voice-control-disclosure"
                testId="voice-control-optimization-section"
                title={t.settingsVoiceControlTitle}
                hint={L('Кадры, мышь, OCR, HUD и приватность', 'Frames, mouse, OCR, HUD and privacy')}
              >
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
              </SettingsDisclosure>

              {/* Coding Subagent Role & Custom Operator Instructions */}
              <SettingsDisclosure
                id="voice-coder-disclosure"
                testId="voice-coder-role-section"
                title={L('Роль кодового агента и инструкции', 'Coding agent role and instructions')}
                hint={L('Claude Code, Codex, OpenCode, Hermes', 'Claude Code, Codex, OpenCode, Hermes')}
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
              </SettingsDisclosure>

              {/* Hindsight Persistent Memory Integration */}
              <SettingsDisclosure
                id="voice-hindsight-disclosure"
                testId="voice-hindsight-section"
                title={L('Hindsight · долговременная память', 'Hindsight long-term memory')}
                hint={L('Общая память между сессиями и устройствами', 'Shared memory across sessions and devices')}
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
              </SettingsDisclosure>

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
              <SettingsDisclosure
                id="voice-mcp-disclosure"
                title={t.settingsVoiceMcpServers}
                hint={t.settingsVoiceMcpHint}
              >
                <div className="space-y-2" data-testid="voice-mcp-servers">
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
              </SettingsDisclosure>

              {/* Live Agent Self-Diagnostics (Freefall Doctor parity) */}
              <SettingsDisclosure
                id="voice-diagnostics-disclosure"
                title={L('Диагностика Live', 'Live diagnostics')}
                hint={L('Проверка агента и журнал действий', 'Agent health check and action log')}
              >
              <div
                data-testid="voice-doctor-card"
                className="space-y-2.5"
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
              </SettingsDisclosure>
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
              className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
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
              className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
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
              className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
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
              <section
                id="section-notifications"
                role="tabpanel"
                aria-label={t.settingsNotificationsTab}
                className="space-y-7"
              >
                <div
                  id="notifications-missed"
                  className="scroll-mt-6 space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
                >
                  <h2 className="text-heading font-semibold tracking-[-0.015em]">
                    {t.notifMissedTitle}
                  </h2>
                  <div className="flex items-center justify-between gap-4">
                    <div className="text-body font-medium">{t.notifMissedHint}</div>
                    <Toggle
                      id="setting-notif-missed-toggle"
                      checked={notif.missedDigestEnabled}
                      onChange={(v) => void handleSaveNotif({ missedDigestEnabled: v })}
                      ariaLabel={t.notifMissedHint}
                    />
                  </div>
                  <div className="max-w-xs">
                    <Field label={t.notifMissedMax}>
                      <Select
                        id="setting-notif-missed-max"
                        aria-label={t.notifMissedMax}
                        value={notif.missedDigestMax}
                        disabled={!notif.missedDigestEnabled}
                        onChange={(e) =>
                          void handleSaveNotif({ missedDigestMax: Number(e.target.value) })
                        }
                      >
                        <option value={3}>3</option>
                        <option value={5}>5</option>
                        <option value={10}>10</option>
                      </Select>
                    </Field>
                  </div>
                </div>
                <div
                  id="notifications-sound"
                  className="scroll-mt-6 space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
                >
                  <h2 className="text-heading font-semibold tracking-[-0.015em]">
                    {t.notifSoundTitle}
                  </h2>
                  <div className="flex items-center justify-between gap-4">
                    <div className="text-body font-medium">{t.notifSoundHint}</div>
                    <Toggle
                      id="setting-notif-sound-toggle"
                      checked={props.alarmEnabled ?? true}
                      onChange={(v) =>
                        props.onAlarmAudioChange?.(props.alarmVolume ?? 0.8, v)
                      }
                      ariaLabel={t.notifSoundHint}
                    />
                  </div>
                  <div className="space-y-2">
                    <div className="text-body font-medium text-[var(--text-secondary)]">
                      {t.notifVolume}
                    </div>
                    <Slider
                      ariaLabel={t.notifVolume}
                      value={props.alarmVolume ?? 0.8}
                      min={0}
                      max={1}
                      step={0.05}
                      disabled={!(props.alarmEnabled ?? true)}
                      onChange={(v) =>
                        props.onAlarmAudioChange?.(v, props.alarmEnabled ?? true)
                      }
                    />
                  </div>
                </div>
                <div
                  id="notifications-updates"
                  className="scroll-mt-6 space-y-5 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
                >
                  <h2 className="text-heading font-semibold tracking-[-0.015em]">
                    {t.notifUpdatesTitle}
                  </h2>
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex flex-col gap-1">
                      <div className="text-body font-medium">{t.notifAutoCheck}</div>
                      <div className="text-meta text-[var(--text-muted)]">
                        {t.notifAutoCheckHint}
                      </div>
                    </div>
                    <Toggle
                      id="setting-notif-auto-check"
                      checked={notif.updateAutoCheck}
                      onChange={(v) => void handleSaveNotif({ updateAutoCheck: v })}
                      ariaLabel={t.notifAutoCheck}
                    />
                  </div>
                </div>
              </section>
            )}
        {activeSection === 'about' && (
          <section id="section-about" role="tabpanel" aria-label={t.settingsAboutTab} className="space-y-7">
            <div className="space-y-1.5">
              <h2 className="text-section font-semibold tracking-[-0.02em]">{t.settingsAbout}</h2>
              <p className="text-body leading-relaxed text-[var(--text-muted)]">
                {t.settingsAboutHint}
              </p>
            </div>

            <div className="space-y-3">
              <div className="space-y-0.5">
                <h2 className="text-heading font-semibold tracking-[-0.015em]">
                  {t.settingsStorageAndSystem}
                </h2>
                <p className="text-body text-[var(--text-muted)]">
                  {t.settingsStorageAndSystemHint}
                </p>
              </div>

              <div id="setting-portable" className="flex flex-wrap items-start justify-between gap-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--elevated)] p-4 sm:p-5">
                <div className="min-w-0 flex-1 basis-64 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <Package className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    <span className="text-copy font-semibold">{t.settingsPortable}</span>
                  </div>
                  <p className="max-w-xl text-body leading-relaxed text-[var(--text-muted)]">
                    {t.settingsPortableDesc}
                  </p>
                  <div
                    className="truncate pt-0.5 font-mono text-meta text-[var(--text-muted)]"
                    title={dataDir || 'C:\\Users\\Administrator\\AppData\\Roaming\\app.tempo.desktop'}
                  >
                    {isPortable ? 'портативный • ' : 'обычный • '}
                    <span>{dataDir || 'C:\\Users\\Administrator\\AppData\\Roaming\\app.tempo.desktop'}</span>
                  </div>
                </div>
                <Badge tone={isPortable ? 'success' : 'neutral'}>
                  {isPortable ? 'Включен' : 'Обычный'}
                </Badge>
              </div>

              <div id="setting-directories" className="space-y-3 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--elevated)] p-4 sm:p-5">
                <div className="flex items-center gap-2">
                  <Folder className="h-4 w-4 text-[var(--text-muted)]" />
                  <span className="text-copy font-semibold">{t.settingsDirectories}</span>
                </div>
                <div className="space-y-2.5">
                  {[
                    {
                      label: t.settingsDirModels,
                      display: dataDir ? `${dataDir}\\models` : 'C:\\...\\models',
                      target: dataDir ? `${dataDir}\\models` : '',
                    },
                    {
                      label: t.settingsDirEngine,
                      display: dataDir ? `${dataDir}\\bin` : 'C:\\...\\bin',
                      target: dataDir ? `${dataDir}\\bin` : '',
                    },
                    {
                      label: t.settingsDirLogs,
                      display: dataDir ? `${dataDir}\\logs` : 'C:\\...\\logs',
                      target: dataDir ? `${dataDir}\\logs` : '',
                    },
                  ].map((item) => (
                    <div key={item.label} className="flex items-center gap-3">
                      <span className="w-16 shrink-0 text-body font-medium text-[var(--text-secondary)]">
                        {item.label}
                      </span>
                      <Input
                        type="text"
                        readOnly
                        value={item.display}
                        className="min-w-0 flex-1 select-all font-mono text-meta"
                      />
                      <Button
                        variant="secondary"
                        size="icon"
                        aria-label={t.settingsOpenFolder}
                        title={t.settingsOpenFolder}
                        onClick={() => handleOpenFolder(item.target)}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--elevated)] p-4 sm:p-5">
                <div className="text-copy font-semibold">{t.settingsRecognitionStatus}</div>
                {models.some((m) => m.installed) ? (
                  <div className="flex items-start gap-2 text-body text-[var(--success)]">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[var(--success)]" />
                    <span>
                      {t.settingsWhisperInstalled
                        .replace('{model}', models.find((m) => m.installed)?.name ?? 'Base')
                        .replace(
                          '{size}',
                          String(Math.round((models.find((m) => m.installed)?.bytes ?? 0) / 1048576)),
                        )}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-start gap-2 text-body text-[var(--warning)]">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[var(--warning)]" />
                    <span>{t.settingsWhisperNotFound}</span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--elevated)] p-4 sm:p-5">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <Zap className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    <span className="text-copy font-semibold">{t.settingsAutostart}</span>
                  </div>
                  <p className="text-body text-[var(--text-muted)]">{t.settingsAutostartHint}</p>
                </div>
                <Toggle
                  id="setting-autostart-toggle"
                  checked={autostartActive}
                  onChange={() => void handleToggleAutostart()}
                  ariaLabel={t.settingsAutostart}
                />
              </div>
            </div>

            <div className="space-y-3">
              <div className="space-y-0.5">
                <h2 className="text-heading font-semibold tracking-[-0.015em]">
                  {t.settingsUpdatesTitle}
                </h2>
                <p className="text-body text-[var(--text-muted)]">{t.settingsUpdatesSubtitle}</p>
              </div>
              <div className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--elevated)] p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-copy font-medium">{t.settingsVersion}</div>
                    <div className="text-body text-[var(--text-muted)]">
                      {updateInfo
                        ? `Update ${updateInfo.version} is ready to install`
                        : t.settingsUpdateHint}
                    </div>
                  </div>
                  <span
                    data-testid="app-version"
                    className="shrink-0 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 font-mono text-meta text-[var(--text)]"
                  >
                    {appVersion}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
                  <div className="min-w-0 text-body">
                    {updateCheckStatus === 'checking' && (
                      <span className="inline-flex items-center gap-2 text-[var(--text-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{t.settingsCheckingUpdates}</span>
                      </span>
                    )}
                    {updateCheckStatus === 'latest' && (
                      <span className="inline-flex items-center gap-1.5 font-medium text-[var(--success)]">
                        <Check className="h-3.5 w-3.5" />
                        <span>{t.settingsLatestVersionInstalled.replace('{version}', appVersion)}</span>
                      </span>
                    )}
                    {updateCheckStatus === 'error' && (
                      <span className="inline-flex items-center gap-1.5 font-medium text-[var(--warning)]">
                        <span>{t.settingsCheckUpdateFailed}</span>
                      </span>
                    )}
                    {updateCheckStatus === 'idle' && (
                      <span className="text-[var(--text-muted)]">{t.settingsCheckUpdateHint}</span>
                    )}
                  </div>

                  {updateInfo ? (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={handleInstallUpdate}
                      disabled={isInstallingUpdate}
                    >
                      {isInstallingUpdate ? t.settingsInstalling : t.settingsInstallUpdate}
                    </Button>
                  ) : (
                    <Button
                      id="setting-check-update"
                      variant="secondary"
                      size="sm"
                      onClick={handleCheckUpdate}
                      disabled={isCheckingUpdate}
                    >
                      {isCheckingUpdate ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>{t.settingsChecking}</span>
                        </>
                      ) : (
                        <>
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>{updateCheckStatus === 'latest' ? t.settingsCheckAgain : t.settingsCheckUpdate}</span>
                        </>
                      )}
                    </Button>
                  )}
                </div>
              </div>
            </div>

              <div className="space-y-4 rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--elevated)] p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <RefreshCw className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-copy font-semibold">{t.syncTitle}</span>
                  </div>
                  {syncStatus && (
                    <Badge
                      tone="neutral"
                      className="max-w-[200px] truncate font-mono text-micro"
                      title={t.syncDeviceIdFull.replace('{id}', syncStatus.device_id)}
                    >
                      Device: {syncStatus.device_id.slice(0, 8)}
                    </Badge>
                  )}
                </div>

                <div className="space-y-2">
                  <div
                    id="sync-method-label"
                    className="text-body font-medium text-[var(--text-secondary)]"
                  >
                    {t.syncMethod}
                  </div>
                  <Segmented
                    ariaLabelledBy="sync-method-label"
                    value={syncStatus?.transport === 'folder' ? 'folder' : 'none'}
                    options={[
                      { value: 'none', label: t.syncDisabled },
                      { value: 'folder', label: t.syncSharedFolder },
                    ]}
                    onChange={(value) => {
                      if (value === 'folder') {
                        void handleSetSyncTransport('folder', syncFolderInput || null);
                      } else {
                        void handleSetSyncTransport('none');
                      }
                    }}
                  />
                </div>

                {syncStatus?.transport === 'folder' && (
                  <div className="space-y-2">
                    <div className="text-body font-medium text-[var(--text-secondary)]">
                      {t.syncSharedFolderPath}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <div className="relative min-w-[180px] flex-1">
                        <Folder className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                        <Input
                          id="setting-sync-folder"
                          type="text"
                          aria-label={t.syncSharedFolderPath}
                          placeholder={t.syncFolderPlaceholder}
                          value={syncFolderInput}
                          onChange={(e) => setSyncFolderInput(e.target.value)}
                          className="pl-9"
                        />
                      </div>
                      <Button
                        id="setting-sync-save-path"
                        variant="primary"
                        size="sm"
                        onClick={() =>
                          handleSetSyncTransport('folder', syncFolderInput.trim() || null)
                        }
                      >
                        {t.syncSavePath}
                      </Button>
                    </div>
                  </div>
                )}

                {syncStatus && syncStatus.transport !== 'none' && (
                  <div className="space-y-3 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-body font-medium">
                          {t.syncChangesPending
                            .replace('{count}', String(syncStatus.pending))
                            .replace(
                              '{pendingText}',
                              syncStatus.pending === 1 ? 'change pending' : 'changes pending',
                            )}
                        </div>
                        <div className="text-meta text-[var(--text-muted)]">
                          {syncStatus.last_sync
                            ? `${t.syncLastSync.replace('{when}', new Date(syncStatus.last_sync).toLocaleString())}`
                            : t.syncNeverSynced}
                        </div>
                      </div>
                      <Button
                        id="setting-sync-now"
                        variant="secondary"
                        size="sm"
                        onClick={handleSyncNow}
                        disabled={isSyncing || (syncStatus.transport === 'folder' && !syncStatus.folder)}
                      >
                        {isSyncing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {t.syncNow}
                      </Button>
                    </div>

                    {syncOutcome && (
                      <div className="space-y-1 border-t border-[var(--border)] pt-3 text-meta">
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[var(--text)]">
                          <span>{t.syncOutcomeSent.replace('{count}', String(syncOutcome.sent))}</span>
                          <span>{t.syncOutcomeReceived.replace('{count}', String(syncOutcome.received))}</span>
                          <span>{t.syncOutcomeApplied.replace('{count}', String(syncOutcome.applied))}</span>
                          <span>{t.syncOutcomeMediaCopied.replace('{count}', String(syncOutcome.media_copied))}</span>
                        </div>
                        {syncOutcome.conflicts > 0 && (
                          <div className="font-medium text-[var(--warning)]">
                            {syncOutcome.conflicts === 1
                              ? t.syncOutcomeConflictSingle
                              : t.syncOutcomeConflictPlural.replace(
                                  '{count}',
                                  String(syncOutcome.conflicts),
                                )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {syncError && (
                  <div className="flex items-start gap-2.5 rounded-[var(--radius-control)] border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3.5 text-body text-[var(--danger-text)]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <div className="space-y-0.5">
                      <span className="font-semibold">{t.syncError}</span>
                      <div>{syncError}</div>
                    </div>
                  </div>
                )}

                {syncStatus && syncStatus.transport === 'folder' && (
                  <div className="space-y-3 border-t border-[var(--border)] pt-4">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-body font-medium">{t.syncBackgroundTitle}</div>
                        <div className="text-meta text-[var(--text-muted)]">
                          {t.syncBackgroundDescription}
                        </div>
                      </div>
                      <Toggle
                        checked={bgSync.enabled}
                        onChange={(enabled) => void handleUpdateBgSync({ enabled })}
                        ariaLabel={t.syncBackgroundTitle}
                      />
                    </div>
                    {bgSync.enabled && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-meta text-[var(--text-muted)]">
                          {t.syncBackgroundInterval}
                        </span>
                        <Select
                          wrapperClassName="w-28"
                          aria-label={t.syncBackgroundInterval}
                          value={bgSync.intervalSec}
                          onChange={(e) =>
                            void handleUpdateBgSync({ intervalSec: Number(e.target.value) })
                          }
                        >
                          <option value={30}>30s</option>
                          <option value={60}>1m</option>
                          <option value={300}>5m</option>
                          <option value={900}>15m</option>
                        </Select>
                      </div>
                    )}
                  </div>
                )}

                <div id="setting-sync-media" className="space-y-3 border-t border-[var(--border)] pt-4">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-body font-medium">{t.syncMediaFiles}</div>
                      <div className="text-meta text-[var(--text-muted)]">{t.syncMediaWarning}</div>
                    </div>
                    <Checkbox
                      aria-label={t.syncMediaFiles}
                      checked={syncStatus?.media ?? false}
                      onChange={(e) => handleToggleMedia(e.target.checked)}
                    />
                  </div>

                  {showMediaConfirm && (
                    <div className="space-y-2.5 rounded-[var(--radius-control)] border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3.5 text-body text-[var(--text)]">
                      <div className="flex items-center gap-2 font-medium text-[var(--warning)]">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        <span>{t.syncConfirmMedia}</span>
                      </div>
                      <p className="text-[var(--text-muted)]">{t.syncConfirmMediaDescription}</p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button variant="primary" size="sm" onClick={() => handleToggleMedia(true)}>
                          {t.syncEnableMedia}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setShowMediaConfirm(false)}
                        >
                          {t.syncCancel}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-body font-medium">{t.syncDriveTitle}</span>
                    <Badge tone="neutral">{t.syncUnavailable}</Badge>
                  </div>
                  <p className="text-meta leading-relaxed text-[var(--text-muted)]">
                    {t.syncDriveBlocked}
                  </p>
                </div>
              </div>
          </section>
        )}
          </div>
        </div>
    </div>
  );
};
