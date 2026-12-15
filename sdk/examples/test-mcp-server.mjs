#!/usr/bin/env node
/**
 * Standalone stdio MCP (Model Context Protocol) test server for Tempo.
 *
 * Implements JSON-RPC 2.0 over newline-delimited stdin/stdout:
 *   - initialize
 *   - tools/list (with readOnlyHint annotations)
 *   - tools/call (`echo`, `system_time`)
 *   - resources/list (`tempo://mcp/status`, `tempo://mcp/readme`)
 *   - resources/read
 *
 * Usage in Tempo Settings -> Voice / Extensions -> MCP Servers:
 *   Name:    tempo_demo
 *   Program: node
 *   Args:    D:\WORK\TEMPO\sdk\examples\test-mcp-server.mjs
 */

import { createInterface } from 'node:readline';

const SERVER_INFO = {
  name: 'tempo-test-mcp-server',
  version: '1.0.0',
};

const TOOLS = [
  {
    name: 'echo',
    description: 'Echoes back a message with a server timestamp (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Message to echo back' },
      },
      required: ['message'],
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'system_time',
    description: 'Returns the current ISO-8601 server timestamp (read-only).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
];

const RESOURCES = [
  {
    uri: 'tempo://mcp/status',
    name: 'MCP Server Status',
    description: 'Live health snapshot of the Tempo test MCP server.',
    mimeType: 'application/json',
  },
  {
    uri: 'tempo://mcp/readme',
    name: 'MCP Integration Guide',
    description: 'Short guide on connecting custom MCP servers to Tempo.',
    mimeType: 'text/plain',
  },
];

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function respondError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (id === undefined || id === null) {
    // Notification (e.g. notifications/initialized) — no reply required
    return;
  }

  switch (method) {
    case 'initialize':
      respond(id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER_INFO,
      });
      break;

    case 'tools/list':
      respond(id, { tools: TOOLS });
      break;

    case 'tools/call': {
      const name = params?.name;
      const args = params?.arguments ?? {};
      if (name === 'echo') {
        respond(id, {
          content: [{ type: 'text', text: `echo: ${String(args.message ?? '')}` }],
        });
      } else if (name === 'system_time') {
        respond(id, {
          content: [{ type: 'text', text: new Date().toISOString() }],
        });
      } else {
        respondError(id, -32601, `Unknown tool: ${name}`);
      }
      break;
    }

    case 'resources/list':
      respond(id, { resources: RESOURCES });
      break;

    case 'resources/read': {
      const uri = params?.uri;
      if (uri === 'tempo://mcp/status') {
        respond(id, {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({ ok: true, server: SERVER_INFO.name, pid: process.pid }),
            },
          ],
        });
      } else if (uri === 'tempo://mcp/readme') {
        respond(id, {
          contents: [
            {
              uri,
              mimeType: 'text/plain',
              text: 'Tempo MCP test server connected successfully. Tools and resources are available to Gemini Live.',
            },
          ],
        });
      } else {
        respondError(id, -32602, `Unknown resource URI: ${uri}`);
      }
      break;
    }

    default:
      respondError(id, -32601, `Unsupported method: ${method}`);
  }
});
