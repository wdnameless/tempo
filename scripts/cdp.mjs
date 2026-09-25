#!/usr/bin/env node
/**
 * Minimal CDP client for the running Tempo window.
 *
 * Pair with `scripts/app-qa.mjs`, which prints the debug port it allocated:
 *   PORT=$(node scripts/app-qa.mjs | sed -n 's/^DEBUG_PORT=//p')
 *   node scripts/cdp.mjs --port "$PORT" --eval "document.title"
 *
 * The webview has no `vite` and no dev server: this is the shipped application,
 * so whatever you assert here is what the user gets. Keep it that way — a
 * browser preview hides the IPC and lies about persistence.
 */
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

const port = Number(flag('--port', process.env.DEBUG_PORT ?? 0));
const expression = flag('--eval', null);
const shot = flag('--screenshot', null);

if (!port) {
  console.error('cdp: pass --port <n> (app-qa.mjs prints it) or set DEBUG_PORT');
  process.exit(2);
}

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
if (!page) {
  console.error('cdp: the window is not exposing a page target');
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

ws.onmessage = (event) => {
  let msg;
  try {
    msg = JSON.parse(event.data);
  } catch {
    return;
  }
  const entry = pending.get(msg.id);
  if (!entry) return;
  pending.delete(msg.id);
  if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
  else entry.resolve(msg.result);
};

await new Promise((r) => (ws.onopen = r));
await send('Runtime.enable');

if (expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    console.error('cdp: evaluation threw:', JSON.stringify(result.exceptionDetails).slice(0, 500));
    process.exit(1);
  }
  console.log(JSON.stringify(result.result?.value ?? null, null, 2));
}

if (shot) {
  await send('Page.enable');
  const captured = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
  });
  const { writeFileSync } = await import('node:fs');
  writeFileSync(shot, Buffer.from(captured.data, 'base64'));
  console.log(`screenshot -> ${shot}`);
}

ws.close();
process.exit(0);
