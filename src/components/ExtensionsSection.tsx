import React, { useCallback, useEffect, useState } from 'react';
import {
  Blocks,
  Sparkles,
  Webhook,
  Server,
  FolderOpen,
  RefreshCw,
  Play,
  Plus,
  Trash2,
  CheckCircle2,
  XCircle,
  Loader2,
  Power,
  Send,
} from 'lucide-react';
import {
  ExtensionsService,
  type ExtensionsOverview,
  type PluginRuntime,
  type PluginExecResult,
  type McpServerTestResult,
  type OutboundWebhookResult,
} from '../services/extensions';
import { loadLiveSettings, subscribeLiveSettings, type McpServerConfig } from '../services/liveSettings';

type ExtSubTab = 'plugins' | 'skills' | 'webhooks' | 'mcp';

export interface ExtensionsSectionProps {
  onOpenMcpEditor?: () => void;
}

export const ExtensionsSection: React.FC<ExtensionsSectionProps> = ({ onOpenMcpEditor }) => {
  const [tab, setTab] = useState<ExtSubTab>('plugins');
  const [overview, setOverview] = useState<ExtensionsOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>(() => loadLiveSettings().mcpServers);

  // Plugin scaffold form
  const [newPluginId, setNewPluginId] = useState('');
  const [newPluginName, setNewPluginName] = useState('');
  const [newPluginRuntime, setNewPluginRuntime] = useState<PluginRuntime>('python');
  const [pluginResults, setPluginResults] = useState<Record<string, PluginExecResult>>({});
  const [runningPluginId, setRunningPluginId] = useState<string | null>(null);

  // Skill creator form
  const [showSkillForm, setShowSkillForm] = useState(false);
  const [skillId, setSkillId] = useState('');
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillTriggers, setSkillTriggers] = useState('');
  const [skillInstructions, setSkillInstructions] = useState('');

  // Outbound webhook quick tester
  const [whUrl, setWhUrl] = useState('');
  const [whEvent, setWhEvent] = useState('tempo.test');
  const [whSecret, setWhSecret] = useState('');
  const [whResult, setWhResult] = useState<OutboundWebhookResult | null>(null);
  const [sendingWh, setSendingWh] = useState(false);

  // MCP connection probe state
  const [mcpResults, setMcpResults] = useState<Record<string, McpServerTestResult>>({});
  const [testingMcp, setTestingMcp] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await ExtensionsService.overview();
      setOverview(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void ExtensionsService.overview()
      .then((data) => {
        if (active) setOverview(data);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      });
    const unsubSettings = subscribeLiveSettings((s) => setMcpServers(s.mcpServers));
    const unsubWh = ExtensionsService.subscribeWebhookEvents((ev) => {
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              inboundWebhook: {
                ...prev.inboundWebhook,
                recentEvents: [ev, ...prev.inboundWebhook.recentEvents].slice(0, 50),
              },
            }
          : prev,
      );
    });
    return () => {
      active = false;
      unsubSettings();
      unsubWh();
    };
  }, []);

  const handleTogglePlugin = async (id: string, enabled: boolean) => {
    try {
      setError(null);
      const plugins = await ExtensionsService.setPluginEnabled(id, enabled);
      setOverview((prev) => (prev ? { ...prev, plugins } : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleScaffoldPlugin = async () => {
    if (!newPluginId.trim()) return;
    try {
      setError(null);
      const plugins = await ExtensionsService.scaffoldPlugin(
        newPluginId.trim(),
        newPluginName.trim() || newPluginId.trim(),
        newPluginRuntime,
      );
      setOverview((prev) => (prev ? { ...prev, plugins } : prev));
      setNewPluginId('');
      setNewPluginName('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleTestPlugin = async (pluginId: string, toolName: string) => {
    setRunningPluginId(pluginId);
    setError(null);
    try {
      const res = await ExtensionsService.runPluginTool(pluginId, toolName, { message: 'hello from Tempo' });
      setPluginResults((prev) => ({ ...prev, [pluginId]: res }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunningPluginId(null);
    }
  };

  const handleToggleSkill = async (id: string, enabled: boolean) => {
    try {
      setError(null);
      const skills = await ExtensionsService.setSkillEnabled(id, enabled);
      setOverview((prev) => (prev ? { ...prev, skills } : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCreateSkill = async () => {
    if (!skillId.trim() || !skillInstructions.trim()) return;
    try {
      setError(null);
      const triggers = skillTriggers
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const skills = await ExtensionsService.saveSkill({
        id: skillId.trim(),
        name: skillName.trim() || skillId.trim(),
        description: skillDesc.trim(),
        triggers,
        instructions: skillInstructions.trim(),
      });
      setOverview((prev) => (prev ? { ...prev, skills } : prev));
      setSkillId('');
      setSkillName('');
      setSkillDesc('');
      setSkillTriggers('');
      setSkillInstructions('');
      setShowSkillForm(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteSkill = async (id: string) => {
    try {
      setError(null);
      const skills = await ExtensionsService.deleteSkill(id);
      setOverview((prev) => (prev ? { ...prev, skills } : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggleInboundWebhook = async () => {
    if (!overview) return;
    try {
      setError(null);
      const inboundWebhook = overview.inboundWebhook.running
        ? await ExtensionsService.stopInboundWebhook()
        : await ExtensionsService.startInboundWebhook(undefined, overview.inboundWebhook.injectToLive);
      setOverview((prev) => (prev ? { ...prev, inboundWebhook } : prev));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSendTestWebhook = async () => {
    if (!whUrl.trim()) return;
    setSendingWh(true);
    setWhResult(null);
    try {
      const res = await ExtensionsService.sendWebhook({
        url: whUrl.trim(),
        event: whEvent.trim() || 'tempo.test',
        payload: { source: 'tempo', ts: Date.now() },
        secret: whSecret.trim() || undefined,
      });
      setWhResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSendingWh(false);
    }
  };

  const handleTestMcp = async (spec: McpServerConfig) => {
    setTestingMcp(spec.name);
    setError(null);
    try {
      const res = await ExtensionsService.testMcpServer(spec);
      setMcpResults((prev) => ({ ...prev, [spec.name]: res }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setTestingMcp(null);
    }
  };

  const plugins = overview?.plugins ?? [];
  const skills = overview?.skills ?? [];
  const inbound = overview?.inboundWebhook;

  return (
    <div
      data-testid="extensions-section"
      className="p-5 rounded-xl border space-y-4"
      style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Плагины, Скиллы, Вебхуки и MCP</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Подключайте изолированные Python/JS-скрипты, модульные навыки SKILL.md, вебхуки и MCP-серверы без правки ядра.
          </p>
        </div>
        <button
          type="button"
          data-testid="ext-refresh-btn"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:bg-[var(--elevated)] transition-colors"
          style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Обновить
        </button>
      </div>

      {/* Minimalist Sub-tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b pb-2.5" style={{ borderColor: 'var(--border)' }}>
        {(
          [
            { id: 'plugins', label: `Плагины (${plugins.length})`, icon: <Blocks className="w-3.5 h-3.5" /> },
            { id: 'skills', label: `Скиллы (${skills.length})`, icon: <Sparkles className="w-3.5 h-3.5" /> },
            { id: 'webhooks', label: 'Вебхуки', icon: <Webhook className="w-3.5 h-3.5" /> },
            { id: 'mcp', label: `MCP (${mcpServers.length})`, icon: <Server className="w-3.5 h-3.5" /> },
          ] as Array<{ id: ExtSubTab; label: string; icon: React.ReactNode }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`ext-tab-${item.id}`}
            onClick={() => setTab(item.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              tab === item.id
                ? 'bg-[var(--elevated)] text-[var(--text)] border border-[var(--border)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--elevated)]/50'
            }`}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div
          data-testid="ext-error"
          className="p-2.5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] text-xs text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      {/* 1. PLUGINS TAB */}
      {tab === 'plugins' && (
        <div data-testid="ext-panel-plugins" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span className="font-mono truncate">
              Директория: {overview?.pluginsDir || 'data/plugins'}
            </span>
            <button
              type="button"
              onClick={() => void ExtensionsService.openDir('plugins')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border text-xs hover:bg-[var(--elevated)] cursor-pointer"
              style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              Открыть папку
            </button>
          </div>

          {/* Scaffold Starter Plugin */}
          <div
            className="p-3 rounded-lg border flex flex-wrap items-center gap-2"
            style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
          >
            <input
              type="text"
              data-testid="ext-new-plugin-id"
              value={newPluginId}
              onChange={(e) => setNewPluginId(e.target.value)}
              placeholder="id (напр. my_script)"
              className="w-36 px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
              style={{ borderColor: 'var(--border)' }}
            />
            <input
              type="text"
              data-testid="ext-new-plugin-name"
              value={newPluginName}
              onChange={(e) => setNewPluginName(e.target.value)}
              placeholder="Название плагина"
              className="flex-1 min-w-36 px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
              style={{ borderColor: 'var(--border)' }}
            />
            <select
              data-testid="ext-new-plugin-runtime"
              value={newPluginRuntime}
              onChange={(e) => setNewPluginRuntime(e.target.value as PluginRuntime)}
              className="px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)] cursor-pointer"
              style={{ borderColor: 'var(--border)' }}
            >
              <option value="python">Python</option>
              <option value="node">Node.js</option>
              <option value="bun">Bun</option>
            </select>
            <button
              type="button"
              data-testid="ext-scaffold-plugin-btn"
              onClick={() => void handleScaffoldPlugin()}
              disabled={!newPluginId.trim()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Создать шаблон
            </button>
          </div>

          {plugins.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Плагины не найдены. Создайте шаблон выше или поместите папку с <code className="font-mono">plugin.json</code> в директорию плагинов.
            </div>
          ) : (
            <div className="space-y-2">
              {plugins.map((p) => {
                const res = pluginResults[p.id];
                const firstTool = p.tools[0]?.name;
                return (
                  <div
                    key={p.id}
                    data-testid={`ext-plugin-row-${p.id}`}
                    className="p-3 rounded-lg border space-y-2"
                    style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold">{p.name}</span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)]">
                            {p.runtime}
                          </span>
                          <span className="text-[10px] font-mono opacity-60">v{p.version}</span>
                        </div>
                        {p.description && (
                          <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                            {p.description}
                          </p>
                        )}
                        {p.tools.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {p.tools.map((tool) => (
                              <span
                                key={tool.name}
                                className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--surface)] text-[var(--text-muted)]"
                              >
                                plugin__{p.id}__{tool.name}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {firstTool && !p.error && (
                          <button
                            type="button"
                            data-testid={`ext-plugin-test-${p.id}`}
                            disabled={runningPluginId === p.id}
                            onClick={() => void handleTestPlugin(p.id, firstTool)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium hover:bg-[var(--surface)] cursor-pointer"
                            style={{ borderColor: 'var(--border)' }}
                          >
                            {runningPluginId === p.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3" />
                            )}
                            Тест
                          </button>
                        )}
                        <input
                          type="checkbox"
                          data-testid={`ext-plugin-toggle-${p.id}`}
                          checked={p.enabled}
                          disabled={Boolean(p.error)}
                          onChange={(e) => void handleTogglePlugin(p.id, e.target.checked)}
                          className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                        />
                      </div>
                    </div>

                    {p.error && <p className="text-[11px] text-[var(--danger)]">{p.error}</p>}
                    {res && (
                      <div
                        data-testid={`ext-plugin-result-${p.id}`}
                        className="text-[11px] font-mono p-2 rounded bg-[var(--bg)] border border-[var(--border)] overflow-x-auto"
                      >
                        <span className={res.ok ? 'text-emerald-500' : 'text-[var(--danger)]'}>
                          {res.ok ? 'OK' : 'ERR'} ({res.durationMs}ms):
                        </span>{' '}
                        {res.ok ? JSON.stringify(res.output) : res.error}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 2. SKILLS TAB */}
      {tab === 'skills' && (
        <div data-testid="ext-panel-skills" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span className="font-mono truncate">
              Директория: {overview?.skillsDir || 'data/skills'}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="ext-new-skill-toggle-btn"
                onClick={() => setShowSkillForm((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Новый скилл
              </button>
              <button
                type="button"
                onClick={() => void ExtensionsService.openDir('skills')}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border text-xs hover:bg-[var(--elevated)] cursor-pointer"
                style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Папка
              </button>
            </div>
          </div>

          {showSkillForm && (
            <div
              data-testid="ext-skill-form"
              className="p-3 rounded-lg border space-y-2"
              style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  data-testid="ext-skill-id-input"
                  value={skillId}
                  onChange={(e) => setSkillId(e.target.value)}
                  placeholder="slug (напр. release_qa)"
                  className="px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
                  style={{ borderColor: 'var(--border)' }}
                />
                <input
                  type="text"
                  data-testid="ext-skill-name-input"
                  value={skillName}
                  onChange={(e) => setSkillName(e.target.value)}
                  placeholder="Название навыка"
                  className="px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
                  style={{ borderColor: 'var(--border)' }}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  data-testid="ext-skill-desc-input"
                  value={skillDesc}
                  onChange={(e) => setSkillDesc(e.target.value)}
                  placeholder="Краткое описание"
                  className="px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
                  style={{ borderColor: 'var(--border)' }}
                />
                <input
                  type="text"
                  data-testid="ext-skill-triggers-input"
                  value={skillTriggers}
                  onChange={(e) => setSkillTriggers(e.target.value)}
                  placeholder="Триггеры через запятую (deploy, audit)"
                  className="px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
                  style={{ borderColor: 'var(--border)' }}
                />
              </div>
              <textarea
                data-testid="ext-skill-instructions-input"
                rows={4}
                value={skillInstructions}
                onChange={(e) => setSkillInstructions(e.target.value)}
                placeholder="Инструкции для агента (Markdown)..."
                className="w-full px-2.5 py-1.5 rounded-md border text-xs font-mono bg-[var(--bg)] text-[var(--text)]"
                style={{ borderColor: 'var(--border)' }}
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSkillForm(false)}
                  className="px-2.5 py-1 rounded text-xs text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  data-testid="ext-skill-save-btn"
                  disabled={!skillId.trim() || !skillInstructions.trim()}
                  onClick={() => void handleCreateSkill()}
                  className="px-3 py-1 rounded-md text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40 cursor-pointer"
                >
                  Сохранить SKILL.md
                </button>
              </div>
            </div>
          )}

          {skills.length === 0 ? (
            <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Скиллов пока нет. Активные скиллы автоматически подключаются к системной инструкции агента Live.
            </div>
          ) : (
            <div className="space-y-2">
              {skills.map((s) => (
                <div
                  key={s.id}
                  data-testid={`ext-skill-row-${s.id}`}
                  className="p-3 rounded-lg border flex items-start justify-between gap-3"
                  style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold">{s.name}</span>
                      <span className="text-[10px] font-mono opacity-60">{s.id}</span>
                    </div>
                    {s.description && (
                      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {s.description}
                      </p>
                    )}
                    {s.triggers.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {s.triggers.map((tr) => (
                          <span
                            key={tr}
                            className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--surface)] text-[var(--text-muted)]"
                          >
                            {tr}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      type="checkbox"
                      data-testid={`ext-skill-toggle-${s.id}`}
                      checked={s.enabled}
                      onChange={(e) => void handleToggleSkill(s.id, e.target.checked)}
                      className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                    />
                    <button
                      type="button"
                      data-testid={`ext-skill-delete-${s.id}`}
                      onClick={() => void handleDeleteSkill(s.id)}
                      className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                      aria-label={`Delete ${s.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3. WEBHOOKS TAB */}
      {tab === 'webhooks' && (
        <div data-testid="ext-panel-webhooks" className="space-y-4">
          {/* Inbound Webhook Listener */}
          <div
            className="p-3.5 rounded-lg border space-y-2.5"
            style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold">Входящий локальный Webhook-сервер (127.0.0.1)</div>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Принимает JSON POST-события из внешних сервисов и передаёт их в активную сессию Live.
                </p>
              </div>
              <button
                type="button"
                data-testid="ext-inbound-toggle-btn"
                onClick={() => void handleToggleInboundWebhook()}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  inbound?.running
                    ? 'bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]'
                    : 'bg-[var(--accent)] text-[var(--accent-fg)]'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                {inbound?.running ? 'Остановить' : 'Запустить'}
              </button>
            </div>

            {inbound?.running && inbound.url && (
              <div className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[11px] font-mono space-y-1">
                <div>
                  <span className="opacity-60">URL:</span> {inbound.url}
                </div>
                <div>
                  <span className="opacity-60">Header:</span> X-Tempo-Token: {inbound.token}
                </div>
              </div>
            )}

            {inbound && inbound.recentEvents.length > 0 && (
              <div className="space-y-1">
                <div className="text-[10px] uppercase tracking-wider opacity-60">Последние события</div>
                <div className="max-h-32 overflow-y-auto space-y-1">
                  {inbound.recentEvents.slice(0, 10).map((ev) => (
                    <div
                      key={ev.id}
                      className="text-[11px] font-mono p-1.5 rounded bg-[var(--bg)] border border-[var(--border)] truncate"
                    >
                      [{ev.hookId}] {JSON.stringify(ev.payload)}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Outbound Webhook Tester */}
          <div
            className="p-3.5 rounded-lg border space-y-2"
            style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
          >
            <div className="text-xs font-semibold">Тест исходящего Webhook (HTTP POST)</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                data-testid="ext-wh-url-input"
                value={whUrl}
                onChange={(e) => setWhUrl(e.target.value)}
                placeholder="https://example.com/webhook"
                className="sm:col-span-2 px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
                style={{ borderColor: 'var(--border)' }}
              />
              <input
                type="text"
                data-testid="ext-wh-event-input"
                value={whEvent}
                onChange={(e) => setWhEvent(e.target.value)}
                placeholder="event (tempo.test)"
                className="px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
                style={{ borderColor: 'var(--border)' }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={whSecret}
                onChange={(e) => setWhSecret(e.target.value)}
                placeholder="Секрет подписи SHA-256 (опционально)"
                className="flex-1 min-w-44 px-2.5 py-1.5 rounded-md border text-xs bg-[var(--bg)] text-[var(--text)]"
                style={{ borderColor: 'var(--border)' }}
              />
              <button
                type="button"
                data-testid="ext-wh-send-btn"
                disabled={!whUrl.trim() || sendingWh}
                onClick={() => void handleSendTestWebhook()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40 cursor-pointer"
              >
                {sendingWh ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Отправить
              </button>
            </div>
            {whResult && (
              <div className="text-[11px] font-mono p-2 rounded bg-[var(--bg)] border border-[var(--border)]">
                <span className={whResult.ok ? 'text-emerald-500' : 'text-[var(--danger)]'}>
                  HTTP {whResult.status}
                </span>{' '}
                {whResult.error || whResult.body || 'OK'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 4. MCP TAB */}
      {tab === 'mcp' && (
        <div data-testid="ext-panel-mcp" className="space-y-3">
          <div className="flex items-center justify-between gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span>
              Подключённые MCP-серверы (инструменты <code className="font-mono">mcp__*</code> и ресурсы <code className="font-mono">resources/list</code>).
            </span>
            {onOpenMcpEditor && (
              <button
                type="button"
                onClick={onOpenMcpEditor}
                className="px-2.5 py-1 rounded border text-xs hover:bg-[var(--elevated)] cursor-pointer shrink-0"
                style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                Настроить список
              </button>
            )}
          </div>

          {mcpServers.length === 0 ? (
            <div className="py-5 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              MCP-серверы не добавлены. Добавьте сервер во вкладке «Голос → MCP-серверы» (например, тестовый{' '}
              <code className="font-mono">sdk/examples/test-mcp-server.mjs</code>).
            </div>
          ) : (
            <div className="space-y-2">
              {mcpServers.map((srv) => {
                const probe = mcpResults[srv.name];
                return (
                  <div
                    key={srv.name}
                    data-testid={`ext-mcp-row-${srv.name}`}
                    className="p-3 rounded-lg border space-y-2"
                    style={{ backgroundColor: 'var(--elevated)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold font-mono">{srv.name}</div>
                        <div className="text-[11px] font-mono truncate" style={{ color: 'var(--text-muted)' }}>
                          {srv.program} {srv.args.join(' ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid={`ext-mcp-test-${srv.name}`}
                        disabled={testingMcp === srv.name}
                        onClick={() => void handleTestMcp(srv)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium hover:bg-[var(--surface)] cursor-pointer shrink-0"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        {testingMcp === srv.name ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                        Тест MCP
                      </button>
                    </div>

                    {probe && (
                      <div
                        data-testid={`ext-mcp-result-${srv.name}`}
                        className="p-2.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[11px] space-y-1.5"
                      >
                        <div className="flex items-center gap-1.5 font-medium">
                          {probe.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-[var(--danger)]" />
                          )}
                          <span>
                            {probe.ok
                              ? `Подключено за ${probe.latencyMs} мс · инструментов: ${probe.tools.length} · ресурсов: ${probe.resources.length}`
                              : probe.error}
                          </span>
                        </div>
                        {probe.tools.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {probe.tools.map((tool) => (
                              <span
                                key={tool.name}
                                className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--surface)] border border-[var(--border)]"
                              >
                                {tool.name}
                                {tool.readOnly ? ' (ro)' : ''}
                              </span>
                            ))}
                          </div>
                        )}
                        {probe.resources.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {probe.resources.map((r) => (
                              <span
                                key={r.uri}
                                className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)]"
                              >
                                {r.uri}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
