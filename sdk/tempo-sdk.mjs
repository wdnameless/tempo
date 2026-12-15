/**
 * Tempo Plugin SDK for Node.js / Bun (zero external dependencies).
 *
 * Example:
 *   import { definePlugin } from '../../tempo-sdk.mjs';
 *
 *   definePlugin({
 *     id: 'quick_math',
 *     tools: {
 *       sum: ({ a = 0, b = 0 }) => ({ total: Number(a) + Number(b) }),
 *     },
 *   }).run();
 */

import { readFileSync } from 'node:fs';

/**
 * @param {{
 *   id?: string;
 *   tools: Record<string, (args: Record<string, any>, ctx: { pluginId: string; pluginDir: string; toolName: string }) => any | Promise<any>>;
 * }} config
 */
export function definePlugin(config) {
  const tools = config?.tools ?? {};

  async function dispatch(req) {
    const toolName = String(req?.tool || process.env.TEMPO_TOOL_NAME || '');
    const args = req?.args && typeof req.args === 'object' && !Array.isArray(req.args) ? req.args : {};
    const ctx = {
      pluginId: String(req?.pluginId || config?.id || process.env.TEMPO_PLUGIN_ID || 'unknown'),
      pluginDir: String(req?.pluginDir || process.env.TEMPO_PLUGIN_DIR || process.cwd()),
      toolName,
    };

    const handler = tools[toolName];
    if (typeof handler !== 'function') {
      return { ok: false, error: `Unknown tool '${toolName}' in plugin '${ctx.pluginId}'` };
    }

    try {
      const result = await handler(args, ctx);
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  }

  async function run() {
    let raw = '';
    try {
      raw = readFileSync(0, 'utf8').replace(/^\uFEFF/, '').trim();
    } catch {
      raw = '';
    }

    let req = {};
    try {
      req = raw ? JSON.parse(raw) : {};
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, error: `Invalid JSON input: ${err?.message ?? err}` }) + '\n');
      return;
    }

    const resp = await dispatch(req);
    process.stdout.write(JSON.stringify(resp) + '\n');
  }

  return { dispatch, run };
}
