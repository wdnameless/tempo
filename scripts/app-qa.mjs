#!/usr/bin/env node
/**
 * Launches Tempo for QA so its window can be driven without a browser preview.
 *
 * Two rules this encodes, both learned the hard way:
 *  1. Verify in the real application. A `vite` page in a browser is not the app:
 *     the Tauri IPC is absent, so persistence, the scheduler and the AI transport
 *     all silently no-op — a feature can look broken there while working, and
 *     vice versa.
 *  2. Never assume a port. The debug port is picked from the OS's free range and
 *     reported, so two agents (or two runs) cannot collide on 9222.
 *
 * Usage: node scripts/app-qa.mjs [--port N] [--no-launch]
 * Prints: DEBUG_PORT=<n>  (feed it to the CDP helper in scripts/cdp.mjs)
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync } from 'node:fs';

const APP = process.env.TEMPO_EXE ?? 'D:/progg/Tempo/tempo.exe';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const port = portArg !== -1 ? Number(args[portArg + 1]) : await freePort();

if (!Number.isInteger(port) || port <= 0) {
  console.error('app-qa: --port needs a number');
  process.exit(2);
}

if (!existsSync(APP)) {
  console.error(`app-qa: application not found at ${APP} (set TEMPO_EXE)`);
  process.exit(2);
}

console.log(`DEBUG_PORT=${port}`);

if (args.includes('--no-launch')) {
  process.exit(0);
}

// The app reads this at startup; it is how WebView2 is told to expose CDP.
const child = spawn(APP, [], {
  detached: true,
  stdio: 'ignore',
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
});
child.unref();

const deadline = Date.now() + 45_000;
for (;;) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (res.ok) {
      // WebView2 may expose an extra empty target first; wait for the real window.
      const page = (await res.json()).find((t) => t.type === 'page' && !t.url.startsWith('about:'));
      if (page) {
        console.log(`READY ${page.url}`);
        process.exit(0);
      }
    }
  } catch {
    // not up yet
  }
  if (Date.now() > deadline) {
    console.error('app-qa: the app did not expose its window within 45s');
    process.exit(1);
  }
}
