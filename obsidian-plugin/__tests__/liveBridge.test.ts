import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LiveBridge,
  generateLiveBridgeToken,
  normalizeBridgeNotePath,
  normalizeLiveBridgeConfig,
  removeBridgeDescriptor,
  writeBridgeDescriptor,
  type LiveBridgeConfig,
  type LiveBridgeDeps,
  type LiveBridgeNote,
} from '../src/liveBridge';

const TOKEN = '0123456789abcdef0123456789abcdef';

function bridgeConfig(overrides: Partial<LiveBridgeConfig> = {}): LiveBridgeConfig {
  return { enabled: true, port: 0, token: TOKEN, allowedNewTaskCommands: [], ...overrides };
}

function bridgeDeps(executeResult = true) {
  const files = new Map<string, LiveBridgeNote>([
    ['Projects/Plan.md', { path: 'Projects/Plan.md' }],
  ]);
  const opened: string[] = [];
  const executed: string[] = [];
  let active: LiveBridgeNote | null = null;
  const deps: LiveBridgeDeps = {
    vaultName: 'Test Vault',
    pluginVersion: '1.0.0',
    resolveNote: (notePath) => files.get(notePath) ?? null,
    openNote: async (file) => {
      opened.push(file.path);
      active = file;
    },
    getActiveFile: () => active,
    listCommands: () => [
      { id: 'calendar:new-task', name: 'Create new task' },
      { id: 'tasks:add-task', name: 'Add task' },
    ],
    executeCommand: (id) => {
      executed.push(id);
      return executeResult;
    },
  };
  return { deps, opened, executed };
}

const running = new Set<LiveBridge>();

async function startBridge(config: LiveBridgeConfig, deps: LiveBridgeDeps): Promise<string> {
  const bridge = new LiveBridge(deps, () => config);
  await bridge.start();
  running.add(bridge);
  return `http://127.0.0.1:${bridge.port}`;
}

async function call(
  base: string,
  method: string,
  route: string,
  body?: unknown,
  token: string | null = TOKEN,
): Promise<{ status: number; body: Record<string, any> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

afterEach(async () => {
  for (const bridge of running) await bridge.stop();
  running.clear();
});

describe('LiveBridge', () => {
  it('requires the bearer token and reports only explicitly allowed commands', async () => {
    const { deps } = bridgeDeps();
    const base = await startBridge(bridgeConfig(), deps);

    const unauthorized = await call(base, 'GET', '/v1/status', undefined, null);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.error.code).toBe('unauthorized');

    const wrong = await call(base, 'GET', '/v1/status', undefined, 'f'.repeat(32));
    expect(wrong.status).toBe(401);

    const status = await call(base, 'GET', '/v1/status');
    expect(status.status).toBe(200);
    expect(status.body.vaultName).toBe('Test Vault');
    expect(status.body.capabilities.openNewTask).toBe(false);
    expect(status.body.newTaskCommands).toEqual([]);
    expect(status.body.candidateNewTaskCommands.map((cmd: { id: string }) => cmd.id)).toContain(
      'calendar:new-task',
    );
  });

  it('refuses to confirm an open when the workspace kept a different file active', async () => {
    const { deps } = bridgeDeps();
    deps.getActiveFile = () => ({ path: 'Other.md' });
    const base = await startBridge(bridgeConfig(), deps);
    const result = await call(base, 'POST', '/v1/open-note', { path: 'Projects/Plan.md' });
    expect(result.body.error.code).toBe('note_not_active');
  });

  it('opens existing notes and reads back the active file', async () => {
    const { deps, opened } = bridgeDeps();
    const base = await startBridge(bridgeConfig(), deps);

    const result = await call(base, 'POST', '/v1/open-note', { path: 'Projects\\Plan.md' });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      path: 'Projects/Plan.md',
      opened: true,
      activeFile: 'Projects/Plan.md',
    });
    expect(opened).toEqual(['Projects/Plan.md']);

    const missing = await call(base, 'POST', '/v1/open-note', { path: 'Missing.md' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('note_not_found');
    expect(opened).toEqual(['Projects/Plan.md']);
  });

  it('rejects traversal and absolute note paths before touching the workspace', async () => {
    const { deps, opened } = bridgeDeps();
    const base = await startBridge(bridgeConfig(), deps);

    for (const bad of ['../secret.md', '/etc/passwd', 'C:\\Windows\\win.ini', '.obsidian/app.json']) {
      const result = await call(base, 'POST', '/v1/open-note', { path: bad });
      expect(result.status).toBe(400);
      expect(result.body.error.code).toBe('invalid_path');
    }
    expect(opened).toEqual([]);
    expect(normalizeBridgeNotePath('Projects/../Plan.md')).toBeNull();
  });

  it('executes only the allowlisted new-task command and ignores caller supplied command ids', async () => {
    const { deps, executed, opened } = bridgeDeps();
    const base = await startBridge(
      bridgeConfig({ allowedNewTaskCommands: ['calendar:new-task'] }),
      deps,
    );

    const result = await call(base, 'POST', '/v1/open-new-task', {
      title: 'Write report',
      commandId: 'evil:run',
      command: 'evil:run',
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      action: 'open_new_task',
      commandId: 'calendar:new-task',
      commandName: 'Create new task',
      executed: true,
      title: 'Write report',
    });
    expect(executed).toEqual(['calendar:new-task']);
    expect(opened).toEqual([]);
  });

  it('fails closed when no new-task command is permitted, available or executed', async () => {
    const { deps, executed, opened } = bridgeDeps();
    const base = await startBridge(bridgeConfig(), deps);
    const denied = await call(base, 'POST', '/v1/open-new-task', {});
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('new_task_command_not_permitted');

    const missingBase = await startBridge(
      bridgeConfig({ allowedNewTaskCommands: ['missing:command'] }),
      deps,
    );
    const missing = await call(missingBase, 'POST', '/v1/open-new-task', {});
    expect(missing.status).toBe(409);
    expect(missing.body.error.code).toBe('new_task_command_unavailable');

    const failing = bridgeDeps(false);
    const failingBase = await startBridge(
      bridgeConfig({ allowedNewTaskCommands: ['calendar:new-task'] }),
      failing.deps,
    );
    const failed = await call(failingBase, 'POST', '/v1/open-new-task', {});
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('command_execution_failed');
    expect(executed).toEqual([]);
    expect(opened).toEqual([]);
    expect(failing.opened).toEqual([]);
  });

  it('refuses to start without a strong token and rejects requests when disabled', async () => {
    const { deps } = bridgeDeps();
    await expect(startBridge(bridgeConfig({ token: 'short' }), deps)).rejects.toThrow(
      'live_bridge_token_missing',
    );

    const config = bridgeConfig({ enabled: false });
    const base = await startBridge(config, deps);
    const disabled = await call(base, 'GET', '/v1/status');
    expect(disabled.status).toBe(403);
    expect(disabled.body.error.code).toBe('bridge_disabled');
  });

  it('writes the descriptor to app data outside the vault with owner-only permissions', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tempo-bridge-test-'));
    const vault = path.join(root, 'vault');
    const dataDir = path.join(root, 'appdata');
    try {
      const descriptorPath = await writeBridgeDescriptor(
        vault,
        bridgeConfig({ token: generateLiveBridgeToken() }),
        43123,
        'My Vault',
        dataDir,
      );
      expect(descriptorPath.startsWith(vault)).toBe(false);
      const descriptor = JSON.parse(await readFile(descriptorPath, 'utf8'));
      expect(descriptor).toMatchObject({
        protocol: 1,
        enabled: true,
        host: '127.0.0.1',
        port: 43123,
        vaultName: 'My Vault',
      });
      expect(descriptor.token.length).toBeGreaterThanOrEqual(32);
      if (process.platform !== 'win32') expect((await stat(descriptorPath)).mode & 0o077).toBe(0);

      await removeBridgeDescriptor(vault, dataDir);
      await expect(stat(descriptorPath)).rejects.toThrow();
      await expect(removeBridgeDescriptor(vault, dataDir)).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('normalizeLiveBridgeConfig', () => {
  it('defaults to disabled and filters invalid values', () => {
    expect(normalizeLiveBridgeConfig(undefined)).toEqual({
      enabled: false,
      port: 0,
      token: '',
      allowedNewTaskCommands: [],
    });
    expect(
      normalizeLiveBridgeConfig({
        enabled: 'yes',
        port: 99999,
        token: 42,
        allowedNewTaskCommands: [' a:b ', 'a:b', '', 7, 'x'.repeat(201)],
      }),
    ).toEqual({ enabled: false, port: 0, token: '', allowedNewTaskCommands: ['a:b'] });
  });
});
