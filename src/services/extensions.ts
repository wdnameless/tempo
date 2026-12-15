import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { McpServerConfig } from './liveSettings';

export type PluginRuntime = 'python' | 'node' | 'bun' | 'webhook';

export interface PluginToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  readOnly?: boolean;
}

export interface DiscoveredPlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  runtime: PluginRuntime;
  entry?: string | null;
  webhookUrl?: string | null;
  timeoutMs: number;
  permissions: string[];
  tools: PluginToolDef[];
  dir: string;
  enabled: boolean;
  error?: string | null;
}

export interface PluginExecResult {
  ok: boolean;
  pluginId: string;
  toolName: string;
  durationMs: number;
  output: unknown;
  stderr?: string | null;
  error?: string | null;
}

export interface SkillRecord {
  id: string;
  name: string;
  description: string;
  path: string;
  enabled: boolean;
  triggers: string[];
  instructions: string;
  updatedAtMs: number;
}

export interface OutboundWebhook {
  id: string;
  name: string;
  url: string;
  secret?: string | null;
  events: string[];
  enabled: boolean;
}

export interface WebhookEventRecord {
  id: string;
  hookId: string;
  receivedAtMs: number;
  payload: unknown;
  injectedToLive: boolean;
}

export interface InboundWebhookStatus {
  running: boolean;
  url?: string | null;
  port?: number | null;
  token: string;
  injectToLive: boolean;
  recentEvents: WebhookEventRecord[];
}

export interface OutboundWebhookResult {
  ok: boolean;
  status: number;
  body: string;
  error?: string | null;
}

export interface ExtensionsOverview {
  pluginsDir: string;
  skillsDir: string;
  plugins: DiscoveredPlugin[];
  skills: SkillRecord[];
  outboundWebhooks: OutboundWebhook[];
  inboundWebhook: InboundWebhookStatus;
}

export interface McpToolSummary {
  name: string;
  description: string;
  readOnly: boolean;
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string | null;
  mimeType?: string | null;
}

export interface McpServerTestResult {
  ok: boolean;
  serverName: string;
  latencyMs: number;
  tools: McpToolSummary[];
  resources: McpResource[];
  error?: string | null;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const EMPTY_OVERVIEW: ExtensionsOverview = {
  pluginsDir: '',
  skillsDir: '',
  plugins: [],
  skills: [],
  outboundWebhooks: [],
  inboundWebhook: {
    running: false,
    url: null,
    port: null,
    token: '',
    injectToLive: true,
    recentEvents: [],
  },
};

export const ExtensionsService = {
  async overview(): Promise<ExtensionsOverview> {
    if (!isTauriRuntime()) return EMPTY_OVERVIEW;
    return invoke<ExtensionsOverview>('ext_overview');
  },

  async setPluginEnabled(id: string, enabled: boolean): Promise<DiscoveredPlugin[]> {
    if (!isTauriRuntime()) return [];
    return invoke<DiscoveredPlugin[]>('ext_set_plugin_enabled', { id, enabled });
  },

  async scaffoldPlugin(id: string, name: string, runtime: PluginRuntime): Promise<DiscoveredPlugin[]> {
    if (!isTauriRuntime()) return [];
    return invoke<DiscoveredPlugin[]>('ext_scaffold_plugin', { id, name, runtime });
  },

  async runPluginTool(
    pluginId: string,
    toolName: string,
    args?: Record<string, unknown>,
  ): Promise<PluginExecResult> {
    if (!isTauriRuntime()) {
      return {
        ok: false,
        pluginId,
        toolName,
        durationMs: 0,
        output: null,
        error: 'desktop_required',
      };
    }
    return invoke<PluginExecResult>('ext_run_plugin_tool', { pluginId, toolName, args: args ?? {} });
  },

  async setSkillEnabled(id: string, enabled: boolean): Promise<SkillRecord[]> {
    if (!isTauriRuntime()) return [];
    return invoke<SkillRecord[]>('ext_set_skill_enabled', { id, enabled });
  },

  async saveSkill(input: {
    id: string;
    name: string;
    description: string;
    triggers: string[];
    instructions: string;
  }): Promise<SkillRecord[]> {
    if (!isTauriRuntime()) return [];
    return invoke<SkillRecord[]>('ext_save_skill', input);
  },

  async deleteSkill(id: string): Promise<SkillRecord[]> {
    if (!isTauriRuntime()) return [];
    return invoke<SkillRecord[]>('ext_delete_skill', { id });
  },

  async saveOutboundWebhooks(webhooks: OutboundWebhook[]): Promise<OutboundWebhook[]> {
    if (!isTauriRuntime()) return webhooks;
    return invoke<OutboundWebhook[]>('ext_save_outbound_webhooks', { webhooks });
  },

  async sendWebhook(input: {
    url: string;
    event: string;
    payload?: Record<string, unknown>;
    secret?: string;
  }): Promise<OutboundWebhookResult> {
    if (!isTauriRuntime()) {
      return { ok: false, status: 0, body: '', error: 'desktop_required' };
    }
    return invoke<OutboundWebhookResult>('ext_send_webhook', {
      url: input.url,
      event: input.event,
      payload: input.payload ?? {},
      secret: input.secret ?? null,
    });
  },

  async startInboundWebhook(port?: number, injectToLive?: boolean): Promise<InboundWebhookStatus> {
    if (!isTauriRuntime()) return EMPTY_OVERVIEW.inboundWebhook;
    return invoke<InboundWebhookStatus>('ext_start_inbound_webhook', {
      port: port ?? null,
      injectToLive: injectToLive ?? null,
    });
  },

  async stopInboundWebhook(): Promise<InboundWebhookStatus> {
    if (!isTauriRuntime()) return EMPTY_OVERVIEW.inboundWebhook;
    return invoke<InboundWebhookStatus>('ext_stop_inbound_webhook');
  },

  async openDir(kind: 'plugins' | 'skills'): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('ext_open_dir', { kind });
  },

  async testMcpServer(spec: McpServerConfig): Promise<McpServerTestResult> {
    if (!isTauriRuntime()) {
      return {
        ok: false,
        serverName: spec.name,
        latencyMs: 0,
        tools: [],
        resources: [],
        error: 'desktop_required',
      };
    }
    return invoke<McpServerTestResult>('ext_test_mcp_server', {
      spec: {
        name: spec.name,
        program: spec.program,
        args: spec.args,
        cwd: spec.cwd ?? null,
        env: spec.env ?? {},
        readOnlyTools: spec.readOnlyTools ?? [],
      },
    });
  },

  subscribeWebhookEvents(cb: (ev: WebhookEventRecord) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<WebhookEventRecord>('ext://webhook-event', (event) => {
      if (!disposed) cb(event.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
};
