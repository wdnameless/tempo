import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';

export const LIVE_BRIDGE_PROTOCOL = 1;
export const LIVE_BRIDGE_HOST = '127.0.0.1';
export const LIVE_BRIDGE_DATA_DIRNAME = 'obsidian-live-bridge';
export const LIVE_BRIDGE_MAX_BODY_BYTES = 64 * 1024;

export interface LiveBridgeConfig {
  enabled: boolean;
  port: number;
  token: string;
  allowedNewTaskCommands: string[];
}

export interface LiveBridgeDescriptor {
  protocol: number;
  enabled: true;
  host: typeof LIVE_BRIDGE_HOST;
  port: number;
  token: string;
  vaultName: string;
}

export interface LiveBridgeNote {
  path: string;
}

export interface BridgeCommand {
  id: string;
  name?: string;
}

export interface LiveBridgeDeps {
  vaultName: string;
  pluginVersion: string;
  resolveNote(path: string): LiveBridgeNote | null;
  openNote(file: LiveBridgeNote): Promise<void>;
  getActiveFile(): LiveBridgeNote | null;
  listCommands(): BridgeCommand[];
  executeCommand(id: string): boolean | Promise<boolean>;
}

const TASK_COMMAND_PATTERN =
  /(new|create|add).{0,12}(task|card)|(task|card).{0,12}(new|create|add)|новая\s+задача|создать\s+задачу|новая\s+карточка|создать\s+карточку/i;

export const DEFAULT_LIVE_BRIDGE_CONFIG: LiveBridgeConfig = {
  enabled: false,
  port: 0,
  token: '',
  allowedNewTaskCommands: [],
};

export function normalizeLiveBridgeConfig(raw?: unknown): LiveBridgeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_LIVE_BRIDGE_CONFIG, allowedNewTaskCommands: [] };
  }
  const value = raw as Record<string, unknown>;
  const rawPort = typeof value.port === 'number' ? Math.trunc(value.port) : 0;
  const port = rawPort >= 1 && rawPort <= 65535 ? rawPort : 0;
  const allowed = Array.isArray(value.allowedNewTaskCommands)
    ? value.allowedNewTaskCommands
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.length <= 200)
    : [];
  return {
    enabled: value.enabled === true,
    port,
    token: typeof value.token === 'string' ? value.token.trim() : '',
    allowedNewTaskCommands: Array.from(new Set(allowed)).slice(0, 32),
  };
}

export function generateLiveBridgeToken(): string {
  return randomBytes(32).toString('hex');
}

export function buildLiveBridgeDescriptor(
  config: LiveBridgeConfig,
  port: number,
  vaultName: string,
): LiveBridgeDescriptor {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('live_bridge_invalid_port');
  }
  if (config.token.length < 16) {
    throw new Error('live_bridge_token_missing');
  }
  return {
    protocol: LIVE_BRIDGE_PROTOCOL,
    enabled: true,
    host: LIVE_BRIDGE_HOST,
    port,
    token: config.token,
    vaultName,
  };
}

function liveBridgeDataRoot(): string {
  const env = process.env;
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA || env.APPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'Tempo', LIVE_BRIDGE_DATA_DIRNAME);
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Tempo', LIVE_BRIDGE_DATA_DIRNAME);
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Tempo', LIVE_BRIDGE_DATA_DIRNAME);
}

export function liveBridgeDescriptorPath(vaultPath: string, dataDir?: string): string {
  let normalized = vaultPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (process.platform === 'win32') normalized = normalized.toLowerCase();
  const hash = createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
  return path.join(dataDir ?? liveBridgeDataRoot(), `obsidian-live-bridge-${hash}.json`);
}

export async function writeBridgeDescriptor(
  vaultPath: string,
  config: LiveBridgeConfig,
  port: number,
  vaultName: string,
  dataDir?: string,
): Promise<string> {
  const target = liveBridgeDescriptorPath(vaultPath, dataDir);
  const descriptor = buildLiveBridgeDescriptor(config, port, vaultName);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(descriptor), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, target);
  } catch (error) {
    await fs.unlink(temp).catch(() => undefined);
    throw error;
  }
  if (process.platform !== 'win32') await fs.chmod(target, 0o600).catch(() => undefined);
  return target;
}

export async function removeBridgeDescriptor(vaultPath: string, dataDir?: string): Promise<void> {
  const target = liveBridgeDescriptorPath(vaultPath, dataDir);
  await fs.unlink(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export function normalizeBridgeNotePath(raw: string): string | null {
  const cleaned = raw.trim().replace(/\\/g, '/');
  if (!cleaned || cleaned.startsWith('/') || /^[a-zA-Z]:\//.test(cleaned)) return null;
  const parts: string[] = [];
  for (const segment of cleaned.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') return null;
    if (segment.toLowerCase() === '.obsidian' || segment.toLowerCase() === '.git') return null;
    parts.push(segment);
  }
  if (parts.length === 0) return null;
  return parts.join('/');
}

class BridgeError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header || token.length < 16) return false;
  const actual = Buffer.from(header, 'utf8');
  const expected = Buffer.from(`Bearer ${token}`, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    Connection: 'close',
  });
  res.end(body);
}

function sendError(res: http.ServerResponse, error: unknown): void {
  if (error instanceof BridgeError) {
    sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } });
    return;
  }
  sendJson(res, 500, {
    ok: false,
    error: { code: 'bridge_internal_error', message: error instanceof Error ? error.message : String(error) },
  });
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > LIVE_BRIDGE_MAX_BODY_BYTES) {
      throw new BridgeError(413, 'request_too_large', 'request body exceeds 64 KiB');
    }
    chunks.push(buffer);
  }
  if (size === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BridgeError(400, 'invalid_json', 'request body must be JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BridgeError(400, 'invalid_json', 'request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function activeFileOf(deps: LiveBridgeDeps): string | null {
  return deps.getActiveFile()?.path ?? null;
}

export function taskCommandCandidates(all: BridgeCommand[]) {
  return all.filter((cmd) => !cmd.id.startsWith('tempo-companion:') && TASK_COMMAND_PATTERN.test(`${cmd.id} ${cmd.name ?? ''}`));
}

function taskCommandsStatus(deps: LiveBridgeDeps, config: LiveBridgeConfig) {
  const all = taskCommandCandidates(deps.listCommands());
  const byId = new Map(all.map((cmd) => [cmd.id, cmd]));
  const allowed = config.allowedNewTaskCommands.map((id) => {
    const found = byId.get(id);
    return { id, name: found?.name ?? null, available: Boolean(found) };
  });
  const discovered = all
    .slice(0, 24)
    .map((cmd) => ({ id: cmd.id, name: cmd.name ?? null }));
  return { allowed, discovered, all };
}

export class LiveBridge {
  private server: http.Server | null = null;
  private boundPort = 0;

  constructor(
    private readonly deps: LiveBridgeDeps,
    private readonly getConfig: () => LiveBridgeConfig,
  ) {}

  get port(): number {
    return this.boundPort;
  }

  get running(): boolean {
    return this.server !== null;
  }

  async start(): Promise<number> {
    if (this.server) return this.boundPort;
    const config = this.getConfig();
    if (config.token.length < 16) throw new Error('live_bridge_token_missing');
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch((error) => sendError(res, error));
    });
    server.on('clientError', (_error, socket) => {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    });
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(config.port, LIVE_BRIDGE_HOST);
    await promise;
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('live_bridge_no_port');
    }
    this.server = server;
    this.boundPort = address.port;
    return this.boundPort;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.boundPort = 0;
    if (!server) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    server.close(() => resolve());
    server.closeAllConnections?.();
    await promise;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const config = this.getConfig();
    if (!config.enabled) {
      throw new BridgeError(403, 'bridge_disabled', 'local Live bridge is disabled in Obsidian');
    }
    if (!tokenMatches(req.headers.authorization, config.token)) {
      throw new BridgeError(401, 'unauthorized', 'missing or invalid bridge token');
    }
    const method = req.method ?? 'GET';
    const path = (req.url ?? '/').split('?')[0];

    if (method === 'GET' && path === '/v1/status') {
      const commands = taskCommandsStatus(this.deps, config);
      sendJson(res, 200, {
        ok: true,
        protocol: LIVE_BRIDGE_PROTOCOL,
        plugin: 'tempo-companion',
        version: this.deps.pluginVersion,
        vaultName: this.deps.vaultName,
        activeFile: activeFileOf(this.deps),
        capabilities: {
          openNote: true,
          openNewTask: commands.allowed.some((cmd) => cmd.available),
        },
        newTaskCommands: commands.allowed,
        candidateNewTaskCommands: commands.discovered,
      });
      return;
    }

    if (method !== 'POST') {
      throw new BridgeError(404, 'not_found', 'unknown bridge route');
    }

    if (path === '/v1/open-note') {
      const body = await readJsonBody(req);
      if (typeof body.path !== 'string') {
        throw new BridgeError(400, 'missing_path', 'path is required');
      }
      const notePath = normalizeBridgeNotePath(body.path);
      if (!notePath) {
        throw new BridgeError(400, 'invalid_path', 'path must be vault-relative and stay inside the vault');
      }
      const file = this.deps.resolveNote(notePath);
      if (!file) {
        throw new BridgeError(404, 'note_not_found', `note not found in vault: ${notePath}`);
      }
      await this.deps.openNote(file);
      const activeFile = activeFileOf(this.deps);
      if (activeFile !== file.path) {
        throw new BridgeError(409, 'note_not_active', 'Obsidian did not activate the requested note');
      }
      sendJson(res, 200, {
        ok: true,
        action: 'open_note',
        path: notePath,
        opened: true,
        activeFile,
      });
      return;
    }

    if (path === '/v1/open-new-task') {
      const body = await readJsonBody(req);
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 500) : null;
      if (config.allowedNewTaskCommands.length === 0) {
        throw new BridgeError(
          403,
          'new_task_command_not_permitted',
          'no new-task command is explicitly allowed in Tempo Live bridge settings',
        );
      }
      const commands = taskCommandsStatus(this.deps, config);
      const selected = commands.allowed.find((cmd) => cmd.available);
      if (!selected) {
        throw new BridgeError(
          409,
          'new_task_command_unavailable',
          'allowed new-task command is not available in Obsidian',
        );
      }
      const executed = await this.deps.executeCommand(selected.id);
      if (!executed) {
        throw new BridgeError(502, 'command_execution_failed', `Obsidian refused command: ${selected.id}`);
      }
      sendJson(res, 200, {
        ok: true,
        action: 'open_new_task',
        commandId: selected.id,
        commandName: selected.name,
        executed: true,
        title,
        activeFile: activeFileOf(this.deps),
      });
      return;
    }

    throw new BridgeError(404, 'not_found', 'unknown bridge route');
  }
}
