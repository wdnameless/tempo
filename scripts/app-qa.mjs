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
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');

const CANDIDATES = [
  process.env.TEMPO_EXE,
  resolve(repoRoot, 'src-tauri/target/debug/tempo.exe'),
  resolve(process.cwd(), 'src-tauri/target/debug/tempo.exe'),
  process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Tempo/tempo.exe') : null,
  'D:/progg/Tempo/tempo.exe',
].filter(Boolean);

const APP = CANDIDATES.find((p) => existsSync(p)) ?? 'D:/progg/Tempo/tempo.exe';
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
const tmpBase = existsSync(resolve(process.cwd(), '.tmp'))
  ? resolve(process.cwd(), '.tmp')
  : tmpdir();
const userDataDir = mkdtempSync(join(tmpBase, 'qa-ud-'));
console.log(`USER_DATA_DIR=${userDataDir}`);
// Ensure Vite dev server is running on port 1420 for debug binary
try {
  await fetch('http://localhost:1420/', { signal: AbortSignal.timeout(1000) });
} catch {
  console.log('Starting frontend dev server on port 1420...');
  const devProc = spawn('bun', ['run', 'dev'], {
    cwd: repoRoot,
    detached: true,
    stdio: 'ignore',
  });
  devProc.unref();
  const devDeadline = Date.now() + 15_000;
  while (Date.now() < devDeadline) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const ping = await fetch('http://localhost:1420/', { signal: AbortSignal.timeout(1000) });
      if (ping.ok) break;
    } catch {}
  }
}

// The app reads this at startup; WebView2 is told to expose CDP and isolate user profile.
const child = spawn(APP, [], {
  detached: true,
  stdio: 'ignore',
  env: {
    ...process.env,
    TEMPO_ENABLE_REMOTE_DEBUG: '1',
    TEMPO_REMOTE_DEBUG_PORT: String(port),
    WEBVIEW2_USER_DATA_FOLDER: userDataDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --user-data-dir="${userDataDir}"`,
  },
});
child.unref();

const deadline = Date.now() + 45_000;
for (;;) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (res.ok) {
      // WebView2 may expose an extra empty target first, and overlay windows
      // expose their own page targets later — always prefer the main window.
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.title === 'Tempo' && !t.url.includes('overlay')) || list.find((t) => t.type === 'page' && !t.url.startsWith('about:') && !t.url.includes('overlay'));
      if (page) {
        console.log(`READY ${page.url}`);
        process.exitCode = 0;
        break;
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
