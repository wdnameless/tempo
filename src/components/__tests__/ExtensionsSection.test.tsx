import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ExtensionsSection } from '../ExtensionsSection';
import { ExtensionsService, type ExtensionsOverview } from '../../services/extensions';
import { saveLiveSettings } from '../../services/liveSettings';
import { resetSettingsCacheForTesting } from '../../services/settings';

const mockOverview: ExtensionsOverview = {
  pluginsDir: 'D:\\progg\\Tempo\\data\\plugins',
  skillsDir: 'D:\\progg\\Tempo\\data\\skills',
  plugins: [
    {
      id: 'hello_py',
      name: 'Hello Python',
      version: '1.0.0',
      description: 'Test Python plugin',
      runtime: 'python',
      entry: 'main.py',
      webhookUrl: null,
      timeoutMs: 10000,
      permissions: [],
      tools: [{ name: 'ping', description: 'Echo', parameters: {}, readOnly: true }],
      dir: 'D:\\progg\\Tempo\\data\\plugins\\hello_py',
      enabled: true,
      error: null,
    },
  ],
  skills: [
    {
      id: 'code_audit',
      name: 'Code Audit',
      description: 'Strict code audit skill',
      path: 'D:\\progg\\Tempo\\data\\skills\\code_audit\\SKILL.md',
      enabled: true,
      triggers: ['audit', 'review'],
      instructions: 'Check edge cases.',
      updatedAtMs: 1000,
    },
  ],
  outboundWebhooks: [],
  inboundWebhook: {
    running: false,
    url: null,
    port: null,
    token: 'tempo_secret',
    injectToLive: true,
    recentEvents: [],
  },
};

vi.mock('../../services/extensions', () => ({
  ExtensionsService: {
    overview: vi.fn(async () => mockOverview),
    setPluginEnabled: vi.fn(async (id: string, enabled: boolean) =>
      mockOverview.plugins.map((p) => (p.id === id ? { ...p, enabled } : p)),
    ),
    scaffoldPlugin: vi.fn(async (id: string, name: string, runtime: 'python' | 'node') => [
      ...mockOverview.plugins,
      {
        id,
        name,
        version: '0.1.0',
        description: 'Created',
        runtime,
        entry: 'main.py',
        webhookUrl: null,
        timeoutMs: 15000,
        permissions: [],
        tools: [{ name: 'ping', description: 'Ping', parameters: {}, readOnly: true }],
        dir: `D:\\progg\\Tempo\\data\\plugins\\${id}`,
        enabled: true,
        error: null,
      },
    ]),
    runPluginTool: vi.fn(async (pluginId: string, toolName: string) => ({
      ok: true,
      pluginId,
      toolName,
      durationMs: 18,
      output: { reply: 'pong from Python' },
      stderr: null,
      error: null,
    })),
    setSkillEnabled: vi.fn(async (id: string, enabled: boolean) =>
      mockOverview.skills.map((s) => (s.id === id ? { ...s, enabled } : s)),
    ),
    saveSkill: vi.fn(async (input: { id: string; name: string; description: string; triggers: string[]; instructions: string }) => [
      ...mockOverview.skills,
      {
        ...input,
        path: `D:\\progg\\Tempo\\data\\skills\\${input.id}\\SKILL.md`,
        enabled: true,
        updatedAtMs: 2000,
      },
    ]),
    deleteSkill: vi.fn(async () => []),
    startInboundWebhook: vi.fn(async () => ({
      running: true,
      url: 'http://127.0.0.1:47821/webhook',
      port: 47821,
      token: 'tempo_secret',
      injectToLive: true,
      recentEvents: [],
    })),
    stopInboundWebhook: vi.fn(async () => mockOverview.inboundWebhook),
    sendWebhook: vi.fn(async () => ({ ok: true, status: 200, body: '{"ok":true}', error: null })),
    openDir: vi.fn(async () => {}),
    testMcpServer: vi.fn(async (spec: { name: string }) => ({
      ok: true,
      serverName: spec.name,
      latencyMs: 42,
      tools: [{ name: 'echo', description: 'Echo', readOnly: true }],
      resources: [{ uri: 'tempo://mcp/status', name: 'Status', mimeType: 'application/json' }],
      error: null,
    })),
    subscribeWebhookEvents: vi.fn(() => () => {}),
  },
}));

describe('ExtensionsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSettingsCacheForTesting();
  });

  it('lists, toggles, tests, and scaffolds plugins', async () => {
    render(<ExtensionsSection />);
    await waitFor(() => expect(screen.getByTestId('ext-plugin-row-hello_py')).toBeTruthy());

    fireEvent.click(screen.getByTestId('ext-plugin-test-hello_py'));
    await waitFor(() =>
      expect(screen.getByTestId('ext-plugin-result-hello_py').textContent).toContain('pong from Python'),
    );

    fireEvent.click(screen.getByTestId('ext-plugin-toggle-hello_py'));
    await waitFor(() => expect(ExtensionsService.setPluginEnabled).toHaveBeenCalledWith('hello_py', false));

    fireEvent.change(screen.getByTestId('ext-new-plugin-id'), { target: { value: 'weather_js' } });
    fireEvent.change(screen.getByTestId('ext-new-plugin-name'), { target: { value: 'Weather' } });
    fireEvent.click(screen.getByTestId('ext-scaffold-plugin-btn'));
    await waitFor(() => expect(ExtensionsService.scaffoldPlugin).toHaveBeenCalledWith('weather_js', 'Weather', 'python'));
  });

  it('activates, deactivates, creates, and deletes skills', async () => {
    render(<ExtensionsSection />);
    await waitFor(() => expect(screen.getByTestId('ext-tab-skills')).toBeTruthy());

    fireEvent.click(screen.getByTestId('ext-tab-skills'));
    await waitFor(() => expect(screen.getByTestId('ext-skill-row-code_audit')).toBeTruthy());

    fireEvent.click(screen.getByTestId('ext-skill-toggle-code_audit'));
    await waitFor(() => expect(ExtensionsService.setSkillEnabled).toHaveBeenCalledWith('code_audit', false));

    fireEvent.click(screen.getByTestId('ext-new-skill-toggle-btn'));
    fireEvent.change(screen.getByTestId('ext-skill-id-input'), { target: { value: 'deploy_bot' } });
    fireEvent.change(screen.getByTestId('ext-skill-name-input'), { target: { value: 'Deploy Bot' } });
    fireEvent.change(screen.getByTestId('ext-skill-instructions-input'), { target: { value: 'Run tests first.' } });
    fireEvent.click(screen.getByTestId('ext-skill-save-btn'));
    await waitFor(() => expect(ExtensionsService.saveSkill).toHaveBeenCalled());
  });

  it('starts inbound webhook listener and tests MCP server with tools & resources', async () => {
    await saveLiveSettings({
      mcpServers: [{ name: 'tempo_demo', program: 'node', args: ['sdk/examples/test-mcp-server.mjs'] }],
    });
    render(<ExtensionsSection />);

    // Webhooks tab
    fireEvent.click(screen.getByTestId('ext-tab-webhooks'));
    await waitFor(() => expect(screen.getByTestId('ext-inbound-toggle-btn')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ext-inbound-toggle-btn'));
    await waitFor(() => expect(ExtensionsService.startInboundWebhook).toHaveBeenCalled());

    // MCP tab
    fireEvent.click(screen.getByTestId('ext-tab-mcp'));
    await waitFor(() => expect(screen.getByTestId('ext-mcp-test-tempo_demo')).toBeTruthy());
    fireEvent.click(screen.getByTestId('ext-mcp-test-tempo_demo'));
    await waitFor(() => {
      const res = screen.getByTestId('ext-mcp-result-tempo_demo');
      expect(res.textContent).toContain('echo (ro)');
      expect(res.textContent).toContain('tempo://mcp/status');
    });
  });
});
