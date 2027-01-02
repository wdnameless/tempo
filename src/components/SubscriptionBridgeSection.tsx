// src/components/SubscriptionBridgeSection.tsx
// Minimalist Paseo-style Subscription Bridge settings panel:
// - Exposes Tempo's local OpenAI-compatible bridge (`127.0.0.1:<port>/v1`) for Chat, Live, Interview & Hermes
// - Manages native OAuth CLIs (Claude Code, Codex, Gemini CLI, OpenCode)
// - Connects local OpenAI-compatible gateways (CLIProxyAPI, Gemini Web2API, ChatGPT Web2API, OmniRoute)

import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  BRIDGE_GATEWAY_PRESETS,
  getSubscriptionBridgeStatus,
  launchCliOAuthLogin,
  removeBridgeGateway,
  saveBridgeGateway,
  syncBridgeProviderToTempo,
  testBridgeModel,
  type BridgeGatewayPreset,
  type BridgeTestResult,
  type SubscriptionBridgeStatus,
} from '../services/subscriptionBridge';
import { initializeProviders, setAIProvider } from '../services/providers';

interface SubscriptionBridgeSectionProps {
  ru: boolean;
}

export const SubscriptionBridgeSection: React.FC<SubscriptionBridgeSectionProps> = ({ ru }) => {
  const [status, setStatus] = useState<SubscriptionBridgeStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [testingModel, setTestingModel] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<BridgeTestResult | null>(null);

  // Add/Edit gateway form state
  const [gwId, setGwId] = useState('');
  const [gwName, setGwName] = useState('');
  const [gwKind, setGwKind] = useState('cliproxyapi');
  const [gwUrl, setGwUrl] = useState('');
  const [gwKey, setGwKey] = useState('');
  const [savingGw, setSavingGw] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getSubscriptionBridgeStatus();
      setStatus(next);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void getSubscriptionBridgeStatus()
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch((err) => {
        if (active) setFeedback(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, []);

  const handleCopyUrl = async () => {
    if (!status?.baseUrl) return;
    try {
      await navigator.clipboard.writeText(status.baseUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSyncProvider = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      const saved = await syncBridgeProviderToTempo();
      await initializeProviders();
      setAIProvider(saved.id);
      await loadStatus();
      setFeedback(
        ru
          ? `Провайдер «${saved.name}» подключён и выбран для Чата, Live и Интервью.`
          : `Provider "${saved.name}" synced and selected for Chat, Live & Interview.`,
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleApplyPreset = (preset: BridgeGatewayPreset) => {
    setGwId(preset.id);
    setGwName(preset.name);
    setGwKind(preset.kind);
    setGwUrl(preset.baseUrl);
    setGwKey('');
  };

  const handleSaveGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gwName.trim() || !gwUrl.trim()) return;
    setSavingGw(true);
    setFeedback(null);
    try {
      const next = await saveBridgeGateway({
        id: gwId.trim(),
        name: gwName.trim(),
        kind: gwKind,
        baseUrl: gwUrl.trim(),
        apiKey: gwKey.trim(),
        enabled: true,
      });
      setStatus(next);
      setGwId('');
      setGwName('');
      setGwUrl('');
      setGwKey('');
      setFeedback(ru ? 'Шлюз сохранён и проверен.' : 'Gateway saved and checked.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingGw(false);
    }
  };

  const handleTest = async (model: string) => {
    setTestingModel(model);
    setTestResult(null);
    try {
      const res = await testBridgeModel(model);
      setTestResult(res);
    } finally {
      setTestingModel(null);
    }
  };

  return (
    <div
      data-testid="subscription-bridge-section"
      className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4 sm:px-6">
        <div className="flex items-start gap-3 min-w-0">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-[var(--elevated)] text-[var(--accent)]">
            <Link2 className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-heading font-semibold tracking-[-0.015em]">
              {ru ? 'Подписки и локальный мост (CLI / OAuth / Web2API)' : 'Subscription Bridge (CLI / OAuth / Web2API)'}
            </h2>
            <p className="mt-0.5 text-meta text-[var(--text-muted)]">
              {ru
                ? 'Нативные ответы в чате Tempo без встроенных браузеров — единый локальный OpenAI API для Чата, Live-агента, Интервью и Hermes.'
                : 'Native Tempo chat responses without embedded browser views — one local OpenAI API for Chat, Live Agent, Interview & Hermes.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading}
          title={ru ? 'Обновить статус' : 'Refresh status'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="space-y-5 px-5 py-4 sm:px-6">
        {/* Local OpenAI Bridge Endpoint Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--elevated)] px-3.5 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--text)]">
              <span
                className={`h-2 w-2 rounded-full ${
                  status?.running ? 'bg-emerald-400' : 'bg-[var(--text-muted)]'
                }`}
              />
              <span>{ru ? 'Локальный OpenAI-эндпоинт Tempo' : 'Tempo Local OpenAI Endpoint'}</span>
            </div>
            <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)] truncate">
              {status?.baseUrl ?? (ru ? 'Запускается…' : 'Starting…')}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={!status?.baseUrl}
              onClick={() => void handleCopyUrl()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text)] disabled:opacity-40 cursor-pointer"
            >
              {copiedUrl ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedUrl ? (ru ? 'Скопировано' : 'Copied') : (ru ? 'Копировать URL' : 'Copy URL')}</span>
            </button>
            <button
              type="button"
              data-testid="subscription-bridge-sync-btn"
              disabled={!status?.running || syncing}
              onClick={() => void handleSyncProvider()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
              <span>
                {status?.syncedProviderId
                  ? ru ? 'Синхронизировать с Tempo' : 'Sync with Tempo'
                  : ru ? 'Подключить в Tempo' : 'Attach to Tempo'}
              </span>
            </button>
          </div>
        </div>

        {/* Native OAuth CLI Runners (Paseo-style) */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {ru ? 'OAuth CLI-подписки (нативный стриминг, как в Paseo)' : 'OAuth CLI Subscriptions (Native Streaming)'}
          </div>
          <div className="divide-y divide-[var(--border)]/60 rounded-xl border border-[var(--border)] bg-[var(--bg)]/40">
            {(status?.clis ?? []).map((cli) => (
              <div key={cli.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Terminal className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-[var(--text)]">{cli.name}</span>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">{cli.modelId}</span>
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate">
                      {cli.providerLabel}
                      {cli.version ? ` · ${cli.version}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-medium ${
                      cli.installed
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-white/[0.05] text-[var(--text-muted)]'
                    }`}
                  >
                    {cli.installed ? (ru ? 'Установлен' : 'Installed') : (ru ? 'Не найден' : 'Not found')}
                  </span>
                  {cli.installed && (
                    <>
                      <button
                        type="button"
                        onClick={() => void launchCliOAuthLogin(cli.id).catch((e) => setFeedback(String(e)))}
                        className="h-7 rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
                      >
                        {ru ? 'Войти (OAuth)' : 'Sign in'}
                      </button>
                      <button
                        type="button"
                        disabled={testingModel === cli.modelId}
                        onClick={() => void handleTest(cli.modelId)}
                        className="h-7 rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text)] disabled:opacity-40 cursor-pointer"
                      >
                        {testingModel === cli.modelId ? '…' : (ru ? 'Тест' : 'Test')}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Local OAuth Proxy / Web2API Gateways */}
        <div className="space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {ru ? 'Локальные прокси и Web2API-шлюзы' : 'Local Proxies & Web2API Gateways'}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {BRIDGE_GATEWAY_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleApplyPreset(preset)}
                title={ru ? preset.hintRu : preset.hintEn}
                className="rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text)] transition-colors cursor-pointer"
              >
                + {preset.name}
              </button>
            ))}
          </div>

          {status && status.gateways.length > 0 && (
            <div className="space-y-1.5">
              {status.gateways.map((gw) => (
                <div
                  key={gw.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)]/40 px-3.5 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-medium text-[var(--text)]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          gw.online ? 'bg-emerald-400' : 'bg-amber-400/70'
                        }`}
                      />
                      <span>{gw.name}</span>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {gw.online
                          ? `${gw.modelCount} ${ru ? 'мод.' : 'models'}`
                          : ru ? 'Офлайн' : 'Offline'}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">{gw.baseUrl}</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {gw.online && gw.models[0] && (
                      <button
                        type="button"
                        disabled={testingModel === `${gw.id}/${gw.models[0]}`}
                        onClick={() => void handleTest(`${gw.id}/${gw.models[0]}`)}
                        className="h-7 rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text)] cursor-pointer"
                      >
                        {testingModel === `${gw.id}/${gw.models[0]}` ? '…' : (ru ? 'Тест' : 'Test')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void removeBridgeGateway(gw.id).then(setStatus).catch(() => {})}
                      title={ru ? 'Удалить шлюз' : 'Remove gateway'}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--elevated)] text-[var(--text-muted)] hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={(e) => void handleSaveGateway(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1">
            <input
              type="text"
              value={gwName}
              onChange={(e) => setGwName(e.target.value)}
              placeholder={ru ? 'Название (напр. CLIProxyAPI)' : 'Name (e.g. CLIProxyAPI)'}
              className="sm:col-span-3 h-8 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]"
            />
            <input
              type="text"
              value={gwUrl}
              onChange={(e) => setGwUrl(e.target.value)}
              placeholder="http://127.0.0.1:8317/v1"
              className="sm:col-span-5 h-8 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 font-mono text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]"
            />
            <input
              type="password"
              value={gwKey}
              onChange={(e) => setGwKey(e.target.value)}
              placeholder={ru ? 'Ключ (необяз.)' : 'API key (opt.)'}
              className="sm:col-span-2 h-8 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 text-xs text-[var(--text)] outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={savingGw || !gwName.trim() || !gwUrl.trim()}
              className="sm:col-span-2 inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{ru ? 'Добавить' : 'Add'}</span>
            </button>
          </form>
        </div>

        {testResult && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              testResult.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
            }`}
          >
            {testResult.ok
              ? `${testResult.model}: «${testResult.reply}» (${testResult.latencyMs} ms)`
              : `${testResult.model}: ${testResult.error || 'failed'}`}
          </div>
        )}

        {feedback && <div className="text-xs text-[var(--text-muted)]">{feedback}</div>}
      </div>
    </div>
  );
};
