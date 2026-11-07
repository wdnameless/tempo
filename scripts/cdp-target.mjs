#!/usr/bin/env node
// cdp-target.mjs — eval/screenshot against a CDP target selected by URL substring.
// Usage: node scripts/cdp-target.mjs --port N --match interview-pill --eval "expr"
//        node scripts/cdp-target.mjs --port N --match interview-pill --screenshot path.png
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i === -1 ? null : args[i + 1]; };
const port = Number(val('--port'));
const match = val('--match') ?? '';
const expr = val('--eval');
const shot = val('--screenshot');
if (!Number.isInteger(port) || port <= 0) { console.error('cdp-target: --port N required'); process.exit(2); }

const res = await fetch(`http://127.0.0.1:${port}/json/list`);
const targets = await res.json();
const endOnly = args.includes('--match-end');
const page = targets.find((t) => t.type === 'page' && (endOnly ? t.url.endsWith(match) : t.url.includes(match)));
if (!page) { console.error(`cdp-target: no page target matching '${match}'`); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  let m;
  try { m = JSON.parse(String(ev.data)); } catch { return; }
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((resolve) => {
  const mid = ++id; pending.set(mid, resolve); ws.send(JSON.stringify({ id: mid, method, params }));
});
if (expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  console.log(JSON.stringify(r.result?.result?.value ?? r.result));
}
if (shot) {
  mkdirSync(dirname(shot), { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(shot, Buffer.from(r.result.data, 'base64'));
  console.log(`screenshot -> ${shot}`);
}
ws.close();
