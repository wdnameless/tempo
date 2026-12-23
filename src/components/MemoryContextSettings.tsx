// src/components/MemoryContextSettings.tsx
// Hermes-inspired Memory & Context settings panel for Tempo Live Agent.
// Manages the built-in memory layer (sessions + user profile/context budgets)
// alongside pluggable external memory providers (Hindsight multi-bank & Custom HTTP).

import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Loader2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import {
  type HindsightMode,
  type HindsightRecallBudget,
  type LiveSettings,
  type MemoryProvider,
} from '../services/liveSettings';
import { LiveVoice, type HindsightMemoryItem } from '../services/liveVoice';
import { I18nService } from '../services/i18n';

export interface MemoryContextSettingsProps {
  liveSettings: LiveSettings;
  onPatch: (patch: Partial<LiveSettings>) => Promise<void>;
}

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  testId?: string;
  ariaLabel: string;
}> = ({ checked, onChange, testId, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    data-testid={testId}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
      checked ? 'bg-indigo-500' : 'bg-[var(--elevated)] border border-[var(--border)]'
    }`}
  >
    <span
      className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${
        checked ? 'translate-x-6' : 'translate-x-1'
      }`}
    />
  </button>
);

export const MemoryContextSettings: React.FC<MemoryContextSettingsProps> = ({
  liveSettings,
  onPatch,
}) => {
  const isRu = I18nService.getLang() === 'ru';
  const [providerOpen, setProviderOpen] = useState(true);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeySaved, setApiKeySaved] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [healthState, setHealthState] = useState<'idle' | 'ready' | 'error'>('idle');
  const [healthDetail, setHealthDetail] = useState<string | null>(null);
  const [probeQuery, setProbeQuery] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeItems, setProbeItems] = useState<HindsightMemoryItem[]>([]);
  const [probeMessage, setProbeMessage] = useState<string | null>(null);

  const provider: MemoryProvider = liveSettings.memoryProvider;
  const builtInOn = !liveSettings.privateMode && (liveSettings.saveSessions || liveSettings.injectPreviousContext);

  useEffect(() => {
    let active = true;
    if (typeof LiveVoice.hasHindsightKey === 'function') {
      void LiveVoice.hasHindsightKey()
        .then((has) => {
          if (active) setApiKeySaved(Boolean(has));
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  const handleSaveApiKey = async () => {
    if (typeof LiveVoice.setHindsightKey !== 'function') return;
    setSavingKey(true);
    try {
      const trimmed = apiKeyInput.trim();
      await LiveVoice.setHindsightKey(trimmed);
      setApiKeySaved(trimmed.length > 0);
      setApiKeyInput('');
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestConnection = async () => {
    if (testing || provider === 'none') return;
    setTesting(true);
    setHealthDetail(null);
    try {
      if (provider === 'hindsight') {
        const stats = await LiveVoice.hindsightTest(
          liveSettings.hindsightBaseUrl,
          liveSettings.hindsightBankId,
        );
        if (stats.ok) {
          setHealthState('ready');
          setHealthDetail(
            isRu
              ? `Подключено к банку «${stats.bankId}» (${stats.baseUrl})`
              : `Connected to bank "${stats.bankId}" (${stats.baseUrl})`,
          );
        } else {
          setHealthState('error');
          setHealthDetail(isRu ? 'Сервер Hindsight не ответил' : 'Hindsight server did not respond');
        }
      } else {
        const stats = await LiveVoice.customMemoryTest(
          liveSettings.customMemoryUrl,
          liveSettings.customMemoryHealthPath,
        );
        if (stats.ok) {
          setHealthState('ready');
          setHealthDetail(
            isRu ? `Провайдер доступен (${stats.baseUrl})` : `Provider reachable (${stats.baseUrl})`,
          );
        } else {
          setHealthState('error');
          setHealthDetail(isRu ? 'Кастомный сервер памяти недоступен' : 'Custom memory server unreachable');
        }
      }
    } catch (err) {
      setHealthState('error');
      setHealthDetail(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleRecallProbe = async () => {
    if (probing || !probeQuery.trim() || provider !== 'hindsight') return;
    setProbing(true);
    setProbeMessage(null);
    try {
      const items = await LiveVoice.hindsightRecall(probeQuery.trim(), liveSettings.hindsightRecallBudget);
      setProbeItems(items);
      if (items.length === 0) {
        setProbeMessage(isRu ? 'По запросу ничего не найдено' : 'No matching memories found');
      }
    } catch (err) {
      setProbeItems([]);
      setProbeMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const providerLabel =
    provider === 'hindsight'
      ? 'hindsight'
      : provider === 'custom'
        ? 'custom-http'
        : isRu
          ? 'встроенная'
          : 'built-in';

  return (
    <section
      id="section-memory"
      role="tabpanel"
      aria-label={isRu ? 'Память и контекст' : 'Memory & Context'}
      data-testid="settings-memory-section"
      className="space-y-5"
    >
      {/* Header matching Hermes Settings > Memory & Context */}
      <div>
        <div className="text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
          {isRu ? 'Настройки › Память и контекст' : 'Settings › Memory & Context'}
        </div>
        <h2 className="text-xl font-bold tracking-tight" style={{ color: 'var(--text)' }}>
          {isRu ? 'Память и контекст' : 'Memory & Context'}
        </h2>
      </div>

      {/* Card 1: Active Memory Provider & Built-in Layer summary */}
      <div
        className="rounded-xl border divide-y overflow-hidden"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
              {isRu ? 'Активный провайдер памяти' : 'Active memory provider'}
            </div>
            <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {provider === 'hindsight'
                ? isRu
                  ? 'Hindsight добавляет свой recall в каждую Live-сессию поверх встроенного слоя памяти.'
                  : 'Hindsight adds its own recall to every Live session, on top of the built-in layer.'
                : provider === 'custom'
                  ? isRu
                    ? 'Кастомный HTTP-провайдер добавляет recall/retain поверх встроенного слоя памяти.'
                    : 'Custom HTTP provider adds recall/retain on top of the built-in layer.'
                  : isRu
                    ? 'Внешний провайдер не выбран — используется только встроенная память Tempo.'
                    : 'No external provider selected — using Tempo built-in memory only.'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs font-mono" style={{ color: 'var(--text-muted)' }}>
              {providerLabel}
            </span>
            <span
              data-testid="memory-provider-status-badge"
              className={`px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                healthState === 'ready'
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                  : healthState === 'error'
                    ? 'bg-red-500/15 border-red-500/35 text-red-400'
                    : provider !== 'none'
                      ? 'bg-sky-500/12 border-sky-500/30 text-sky-400'
                      : 'bg-[var(--elevated)] border-[var(--border)] text-[var(--text-muted)]'
              }`}
            >
              {healthState === 'ready'
                ? 'ready'
                : healthState === 'error'
                  ? 'error'
                  : provider !== 'none'
                    ? 'configured'
                    : 'off'}
            </span>
            {provider !== 'none' && (
              <button
                type="button"
                data-testid="memory-header-test-btn"
                onClick={() => void handleTestConnection()}
                disabled={testing}
                title={isRu ? 'Проверить подключение' : 'Test connection'}
                className="p-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--accent)] transition-colors cursor-pointer disabled:opacity-50"
              >
                {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>
        </div>

        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <div className="text-sm font-semibold" style={{ color: 'var(--text)' }}>
              {isRu ? 'Встроенный слой' : 'Built-in layer'}
            </div>
            <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {isRu
                ? 'История Live-сессий, User Rules и закреплённые правила — собственная память Tempo, отдельная от внешнего провайдера. Провайдер дополняет этот слой, но никогда не заменяет его.'
                : "Live session history, User Rules, and pinned rules form Tempo's own memory, separate from any external provider. A provider adds to this layer; it never replaces it."}
            </p>
          </div>
          <span
            data-testid="memory-builtin-status-badge"
            className={`px-2.5 py-0.5 rounded-md text-[11px] font-semibold border shrink-0 ${
              builtInOn
                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-400'
                : 'bg-[var(--elevated)] border-[var(--border)] text-[var(--text-muted)]'
            }`}
          >
            {builtInOn ? 'On' : 'Off'}
          </span>
        </div>
      </div>

      {/* Card 2: Built-in Toggles, Budgets & External Provider Selector */}
      <div
        className="rounded-xl border divide-y overflow-hidden"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        {/* Persistent Memory */}
        <div className="p-4 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {isRu ? 'Постоянная память (Persistent Memory)' : 'Persistent Memory'}
            </div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {isRu
                ? 'Сохранять долговременную историю сессий для будущих разговоров.'
                : 'Save durable memories and session history that can help future chats.'}
            </p>
          </div>
          <ToggleSwitch
            testId="memory-persistent-toggle"
            ariaLabel="Persistent Memory"
            checked={liveSettings.saveSessions}
            onChange={(checked) => void onPatch({ saveSessions: checked })}
          />
        </div>

        {/* User Profile */}
        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {isRu ? 'Профиль и контекст пользователя (User Profile)' : 'User Profile'}
            </div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {isRu
                ? 'Поддерживать компактный профиль предпочтений, User Rules и контекст прошлой сессии.'
                : 'Maintain a compact profile of user preferences, User Rules, and recent context.'}
            </p>
          </div>
          <ToggleSwitch
            testId="memory-profile-toggle"
            ariaLabel="User Profile"
            checked={liveSettings.injectPreviousContext}
            onChange={(checked) => void onPatch({ injectPreviousContext: checked })}
          />
        </div>

        {/* Memory Budget */}
        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {isRu ? 'Бюджет памяти (Memory Budget)' : 'Memory Budget'}
            </div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {isRu
                ? 'Максимум символов, подставляемых из внешней памяти в контекст Live-сессии.'
                : 'Max characters recalled from external memory into the Live session prompt.'}
            </p>
          </div>
          <input
            type="number"
            min={400}
            max={12000}
            step={100}
            data-testid="memory-budget-input"
            value={liveSettings.memoryBudget}
            onChange={(e) => {
              const val = Number(e.target.value);
              if (Number.isFinite(val)) void onPatch({ memoryBudget: val });
            }}
            className="w-44 px-3 py-1.5 rounded-lg border text-sm font-mono"
            style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
          />
        </div>

        {/* Profile Budget */}
        <div className="p-4 flex items-center justify-between gap-4" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
              {isRu ? 'Бюджет профиля (Profile Budget)' : 'Profile Budget'}
            </div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {isRu
                ? 'Максимум символов для персональных инструкций и профиля пользователя.'
                : 'Max characters reserved for personal instructions and user profile.'}
            </p>
          </div>
          <input
            type="number"
            min={300}
            max={8000}
            step={25}
            data-testid="profile-budget-input"
            value={liveSettings.profileBudget}
            onChange={(e) => {
              const val = Number(e.target.value);
              if (Number.isFinite(val)) void onPatch({ profileBudget: val });
            }}
            className="w-44 px-3 py-1.5 rounded-lg border text-sm font-mono"
            style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
          />
        </div>

        {/* Memory Provider Selector */}
        <div className="p-4 space-y-4" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-sm font-medium" style={{ color: 'var(--text)' }}>
                {isRu ? 'Провайдер памяти (Memory Provider)' : 'Memory Provider'}
              </div>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                {isRu ? 'Плагин внешней долговременной памяти' : 'External memory provider plugin'}
              </p>
            </div>
            <select
              data-testid="memory-provider-select"
              value={provider}
              onChange={(e) => {
                const next = e.target.value as MemoryProvider;
                setHealthState('idle');
                setHealthDetail(null);
                setProviderOpen(true);
                void onPatch({ memoryProvider: next, hindsightEnabled: next === 'hindsight' });
              }}
              className="w-48 px-3 py-1.5 rounded-lg border text-sm font-medium cursor-pointer"
              style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
            >
              <option value="none">{isRu ? 'Нет (только встроенная)' : 'None (Built-in only)'}</option>
              <option value="hindsight">Hindsight</option>
              <option value="custom">{isRu ? 'Кастомный HTTP' : 'Custom HTTP'}</option>
            </select>
          </div>

          {/* Hindsight Provider Sub-panel (Hermes parity) */}
          {provider === 'hindsight' && (
            <div
              data-testid="memory-hindsight-settings"
              className="pt-2 border-t space-y-3"
              style={{ borderColor: 'var(--border)' }}
            >
              <button
                type="button"
                onClick={() => setProviderOpen((v) => !v)}
                className="flex items-center gap-2 text-xs font-semibold cursor-pointer"
                style={{ color: 'var(--text)' }}
              >
                {providerOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                <span>{isRu ? 'Настройки Hindsight' : 'Hindsight settings'}</span>
                {apiKeySaved && (
                  <span
                    data-testid="memory-api-key-badge"
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--elevated)] border border-[var(--border)] text-[10px] font-medium text-emerald-400"
                  >
                    <ShieldCheck className="w-3 h-3" />
                    {isRu ? 'API-ключ задан' : 'API key set'}
                  </span>
                )}
              </button>

              {providerOpen && (
                <div
                  className="pl-4 border-l space-y-4 divide-y"
                  style={{ borderColor: 'var(--border)' }}
                >
                  {/* Mode */}
                  <div className="flex items-center justify-between gap-4 pt-1">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        {isRu ? 'Режим подключения (Mode)' : 'Mode'}
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu ? 'Способ подключения Tempo к Hindsight.' : 'How Tempo connects to Hindsight.'}
                      </p>
                    </div>
                    <select
                      data-testid="memory-hindsight-mode-select"
                      value={liveSettings.hindsightMode}
                      onChange={(e) => void onPatch({ hindsightMode: e.target.value as HindsightMode })}
                      className="w-56 px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    >
                      <option value="local_external">Local External</option>
                      <option value="self_hosted">Self-hosted HTTPS</option>
                      <option value="cloud">Hindsight Cloud</option>
                    </select>
                  </div>

                  {/* API key */}
                  <div className="flex items-start justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        API key
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu
                          ? 'Bearer-токен для аутентификации в Hindsight API (хранится в системном хранилище ключей).'
                          : 'Used to authenticate with the Hindsight API (stored in OS keychain).'}
                      </p>
                    </div>
                    <div className="w-56 space-y-1 shrink-0">
                      <div className="flex gap-1.5">
                        <input
                          type="password"
                          data-testid="memory-hindsight-key-input"
                          value={apiKeyInput}
                          onChange={(e) => setApiKeyInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleSaveApiKey();
                          }}
                          placeholder={
                            apiKeySaved
                              ? isRu
                                ? 'Оставьте пустым для текущего'
                                : 'Leave blank to keep current'
                              : 'Bearer token…'
                          }
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                          style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                        />
                        <button
                          type="button"
                          data-testid="memory-hindsight-save-key-btn"
                          disabled={savingKey}
                          onClick={() => void handleSaveApiKey()}
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium hover:border-[var(--accent)] cursor-pointer shrink-0"
                        >
                          {savingKey ? '…' : isRu ? 'Сохр.' : 'Save'}
                        </button>
                      </div>
                      {apiKeySaved && (
                        <div className="flex items-center gap-1 text-[10px] text-emerald-400 font-mono">
                          <Check className="w-3 h-3" />
                          <span>set</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* API URL */}
                  <div className="flex items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        API URL
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu
                          ? 'Адрес вашего сервера Hindsight (http:// или https://).'
                          : 'Your Hindsight server base URL (http:// or https://).'}
                      </p>
                    </div>
                    <input
                      type="text"
                      data-testid="memory-hindsight-url-input"
                      value={liveSettings.hindsightBaseUrl}
                      onChange={(e) => void onPatch({ hindsightBaseUrl: e.target.value })}
                      placeholder="https://memory.example.com"
                      className="w-56 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>

                  {/* Bank ID */}
                  <div className="flex items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        Bank ID
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu ? 'Основной банк памяти (например, main).' : 'Primary memory bank ID (e.g. main).'}
                      </p>
                    </div>
                    <input
                      type="text"
                      data-testid="memory-hindsight-bank-input"
                      value={liveSettings.hindsightBankId}
                      onChange={(e) => void onPatch({ hindsightBankId: e.target.value })}
                      placeholder="main"
                      className="w-56 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>

                  {/* Mirror to own bank */}
                  <div className="flex items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        {isRu ? 'Зеркалировать в основной банк (Mirror to own bank)' : 'Mirror to own bank'}
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu
                          ? 'При работе с проектным банком также дублировать записи в основной bank_id.'
                          : 'When scoped to a workspace/project bank, ALSO write to this bank_id.'}
                      </p>
                    </div>
                    <ToggleSwitch
                      testId="memory-hindsight-mirror-toggle"
                      ariaLabel="Mirror to own bank"
                      checked={liveSettings.hindsightMirrorToOwnBank}
                      onChange={(checked) => void onPatch({ hindsightMirrorToOwnBank: checked })}
                    />
                  </div>

                  {/* Additional banks */}
                  <div className="flex items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        {isRu ? 'Дополнительные банки (Additional banks)' : 'Additional banks'}
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu
                          ? 'Дополнительные банки для записи и recall через запятую в порядке приоритета.'
                          : 'Extra Hindsight banks to write to and recall from, in priority order (comma-separated).'}
                      </p>
                    </div>
                    <input
                      type="text"
                      data-testid="memory-hindsight-additional-banks-input"
                      value={liveSettings.hindsightAdditionalBanks}
                      onChange={(e) => void onPatch({ hindsightAdditionalBanks: e.target.value })}
                      placeholder="work, projects"
                      className="w-56 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>

                  {/* Recall-only banks */}
                  <div className="flex items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        {isRu ? 'Банки только для чтения (Recall-only banks)' : 'Recall-only banks'}
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu
                          ? 'Банки только для recall (никогда не записываются), ищутся после основных.'
                          : 'Extra banks to recall from but never write to, searched after write banks.'}
                      </p>
                    </div>
                    <input
                      type="text"
                      data-testid="memory-hindsight-recall-only-banks-input"
                      value={liveSettings.hindsightRecallOnlyBanks}
                      onChange={(e) => void onPatch({ hindsightRecallOnlyBanks: e.target.value })}
                      placeholder="shared-knowledge, archive"
                      className="w-56 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>

                  {/* Trusted project folders */}
                  <div className="flex items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        {isRu ? 'Доверенные папки проектов (Trusted project folders)' : 'Trusted project folders'}
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu
                          ? 'Папки, чьи git-репозитории могут задавать свой банк через .hindsight/config.toml.'
                          : 'Folders whose git repositories may choose their own bank via .hindsight/config.toml.'}
                      </p>
                    </div>
                    <input
                      type="text"
                      data-testid="memory-hindsight-trusted-folders-input"
                      value={liveSettings.hindsightTrustedProjectFolders}
                      onChange={(e) => void onPatch({ hindsightTrustedProjectFolders: e.target.value })}
                      placeholder="D:\WORK"
                      className="w-56 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>

                  {/* Recall budget */}
                  <div className="flex items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--text)' }}>
                        {isRu ? 'Глубина поиска (Recall budget)' : 'Recall budget'}
                      </div>
                      <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {isRu ? 'Баланс скорости и глубины recall (low / mid / high).' : 'Depth vs latency for Hindsight recall.'}
                      </p>
                    </div>
                    <select
                      data-testid="memory-hindsight-recall-budget-select"
                      value={liveSettings.hindsightRecallBudget}
                      onChange={(e) =>
                        void onPatch({ hindsightRecallBudget: e.target.value as HindsightRecallBudget })
                      }
                      className="w-32 px-3 py-1.5 rounded-lg border text-xs font-mono cursor-pointer"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    >
                      <option value="low">low</option>
                      <option value="mid">mid</option>
                      <option value="high">high</option>
                    </select>
                  </div>

                  {/* Auto-recall & Auto-retain */}
                  <div className="flex flex-wrap items-center justify-between gap-4 pt-3" style={{ borderColor: 'var(--border)' }}>
                    <div className="flex items-center gap-5">
                      <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="memory-hindsight-auto-recall"
                          checked={liveSettings.hindsightAutoRecall}
                          onChange={(e) => void onPatch({ hindsightAutoRecall: e.target.checked })}
                          className="accent-[var(--accent)]"
                        />
                        <span>{isRu ? 'Авто-recall при старте Live' : 'Auto-recall on Live start'}</span>
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="memory-hindsight-auto-retain"
                          checked={liveSettings.hindsightAutoRetain}
                          onChange={(e) => void onPatch({ hindsightAutoRetain: e.target.checked })}
                          className="accent-[var(--accent)]"
                        />
                        <span>{isRu ? 'Авто-сохранение фактов' : 'Auto-retain facts'}</span>
                      </label>
                    </div>
                    <button
                      type="button"
                      data-testid="memory-hindsight-test-btn"
                      disabled={testing}
                      onClick={() => void handleTestConnection()}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
                    >
                      {testing
                        ? isRu
                          ? 'Проверка…'
                          : 'Testing…'
                        : isRu
                          ? 'Проверить Hindsight'
                          : 'Test Hindsight'}
                    </button>
                  </div>

                  {healthDetail && (
                    <div
                      data-testid="memory-health-detail"
                      className={`pt-2 text-xs font-mono ${
                        healthState === 'ready' ? 'text-emerald-400' : 'text-[var(--danger)]'
                      }`}
                    >
                      {healthDetail}
                    </div>
                  )}

                  {/* Quick Live Recall Probe so user can test their Hindsight right here */}
                  <div className="pt-3 space-y-2" style={{ borderColor: 'var(--border)' }}>
                    <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                      {isRu ? 'Быстрый тест recall' : 'Quick recall test'}
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        data-testid="memory-probe-input"
                        value={probeQuery}
                        onChange={(e) => setProbeQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleRecallProbe();
                        }}
                        placeholder={isRu ? 'Например: над какими проектами я работаю?' : 'e.g. What projects am I working on?'}
                        className="flex-1 px-2.5 py-1.5 rounded-lg border text-xs"
                        style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                      />
                      <button
                        type="button"
                        data-testid="memory-probe-btn"
                        disabled={probing || !probeQuery.trim()}
                        onClick={() => void handleRecallProbe()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium hover:border-[var(--accent)] cursor-pointer disabled:opacity-45"
                      >
                        {probing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                        <span>Recall</span>
                      </button>
                    </div>
                    {probeMessage && (
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        {probeMessage}
                      </div>
                    )}
                    {probeItems.length > 0 && (
                      <ul className="space-y-1.5 max-h-40 overflow-y-auto text-xs">
                        {probeItems.map((item, i) => (
                          <li
                            key={i}
                            className="p-2 rounded-lg border"
                            style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
                          >
                            {item.memoryType && (
                              <span className="mr-1.5 px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 font-mono text-[10px]">
                                {item.memoryType}
                              </span>
                            )}
                            <span>{item.text}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Custom HTTP Memory Provider Sub-panel */}
          {provider === 'custom' && (
            <div
              data-testid="memory-custom-settings"
              className="pt-2 border-t space-y-3"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="text-xs font-semibold flex items-center gap-2" style={{ color: 'var(--text)' }}>
                <span>{isRu ? 'Настройки кастомного HTTP-провайдера памяти' : 'Custom HTTP memory settings'}</span>
                {apiKeySaved && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--elevated)] border border-[var(--border)] text-[10px] text-emerald-400">
                    <ShieldCheck className="w-3 h-3" />
                    API key set
                  </span>
                )}
              </div>
              <div className="pl-4 border-l space-y-3" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">Base URL</div>
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {isRu ? 'POST /recall { query, budget } · POST /retain { content, tags }' : 'POST /recall & POST /retain JSON API'}
                    </p>
                  </div>
                  <input
                    type="text"
                    data-testid="memory-custom-url-input"
                    value={liveSettings.customMemoryUrl}
                    onChange={(e) => void onPatch({ customMemoryUrl: e.target.value })}
                    placeholder="https://my-memory.example.com"
                    className="w-56 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                    style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] mb-1" style={{ color: 'var(--text-muted)' }}>
                      Recall path
                    </label>
                    <input
                      type="text"
                      value={liveSettings.customMemoryRecallPath}
                      onChange={(e) => void onPatch({ customMemoryRecallPath: e.target.value })}
                      className="w-full px-2 py-1 rounded border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] mb-1" style={{ color: 'var(--text-muted)' }}>
                      Retain path
                    </label>
                    <input
                      type="text"
                      value={liveSettings.customMemoryRetainPath}
                      onChange={(e) => void onPatch({ customMemoryRetainPath: e.target.value })}
                      className="w-full px-2 py-1 rounded border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] mb-1" style={{ color: 'var(--text-muted)' }}>
                      Health path
                    </label>
                    <input
                      type="text"
                      value={liveSettings.customMemoryHealthPath}
                      onChange={(e) => void onPatch({ customMemoryHealthPath: e.target.value })}
                      className="w-full px-2 py-1 rounded border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div className="text-xs font-semibold">Bearer API key</div>
                  <div className="flex gap-1.5 w-56">
                    <input
                      type="password"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder={apiKeySaved ? 'Leave blank to keep current' : 'Bearer token…'}
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border text-xs font-mono"
                      style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)', color: 'var(--text)' }}
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveApiKey()}
                      className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium cursor-pointer"
                    >
                      {isRu ? 'Сохр.' : 'Save'}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={liveSettings.hindsightAutoRecall}
                      onChange={(e) => void onPatch({ hindsightAutoRecall: e.target.checked })}
                      className="accent-[var(--accent)]"
                    />
                    <span>{isRu ? 'Авто-recall при старте Live' : 'Auto-recall on Live start'}</span>
                  </label>
                  <button
                    type="button"
                    data-testid="memory-custom-test-btn"
                    disabled={testing || !liveSettings.customMemoryUrl.trim()}
                    onClick={() => void handleTestConnection()}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-xs font-medium hover:border-[var(--accent)] cursor-pointer disabled:opacity-45"
                  >
                    {testing ? '…' : isRu ? 'Проверить подключение' : 'Test connection'}
                  </button>
                </div>
                {healthDetail && (
                  <div className={`text-xs font-mono ${healthState === 'ready' ? 'text-emerald-400' : 'text-[var(--danger)]'}`}>
                    {healthDetail}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

export default MemoryContextSettings;
