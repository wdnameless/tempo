# Tempo Extensions SDK (Plugins, Skills, Webhooks & MCP)

Tempo supports four modular extension mechanisms without modifying core binaries:

## 1. Script Plugins (`<data_dir>/plugins/<plugin-id>/`)
Place a folder inside Tempo's `plugins/` directory containing `plugin.json` and your script (`main.py`, `index.mjs`, etc.).

- **Isolation**: Every invocation runs in a fresh child process with `env_clear()` (no Tempo secrets or API keys exposed), working directory locked to the plugin folder, `16 KiB` bounded output, and a hard timeout (`500ms..60000ms`).
- **Contract**: JSON over `stdin` (`{ tool, args, pluginId, pluginDir }`) -> JSON over `stdout` (`{ ok: true, result: ... }`).
- **Wire tool name for Gemini Live**: `plugin__<plugin_id>__<tool_name>` (registered automatically for every enabled plugin).
- **SDKs**:
  - Python: [`tempo_sdk.py`](./tempo_sdk.py) — see [`examples/hello-python/`](./examples/hello-python/)
  - Node.js / Bun: [`tempo-sdk.mjs`](./tempo-sdk.mjs) — see [`examples/hello-js/`](./examples/hello-js/)

## 2. Modular Agent Skills (`<data_dir>/skills/<skill-id>/SKILL.md`)
Create `<slug>/SKILL.md` (or create directly in **Settings → Extensions → Skills**):

```markdown
---
name: Release Checklist
description: Enforces release verification steps before shipping
triggers: [release, deploy, ship]
enabled: true
---

1. Verify git status is clean.
2. Run all automated unit tests before creating a release tag.
```

Active skills are injected into Gemini Live's system instruction and can be toggled on/off at any time in Tempo Settings.

## 3. Webhooks (Inbound & Outbound)
- **Inbound**: Enable the local HTTP listener (`127.0.0.1:<port>/webhook/<hook_id>`) in **Settings → Extensions → Webhooks** with `X-Tempo-Token` (or `Authorization: Bearer <token>`). Incoming JSON events are logged in Tempo and can be injected live into an active Gemini Live conversation.
- **Outbound**: Configure outbound webhook URLs or let Gemini Live call `webhook_send(url, event, payload)`. Requests include `X-Tempo-Event` and optional `X-Tempo-Signature: sha256=<hex>`.

## 4. MCP (Model Context Protocol)
Tempo includes a native JSON-RPC 2.0 stdio MCP client supporting:
- `initialize`, `tools/list`, `tools/call` (wired as `mcp__<server>__<tool>`)
- `resources/list` & `resources/read` (wired via `mcp_list_resources` & `mcp_read_resource`)
- `readOnlyHint` annotations for autonomous read-only execution

### Testing with the bundled MCP server
In **Settings → Extensions → MCP** (or **Settings → Voice → MCP**):
- **Name**: `tempo_demo`
- **Program**: `node`
- **Args**: `<repo>/sdk/examples/test-mcp-server.mjs`
- Click **Test** to verify `initialize`, `tools/list`, and `resources/list` live!
