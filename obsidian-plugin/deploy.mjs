import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The vault is the user's machine, not the repository: pass it in.
//   node deploy.mjs --vault "D:/My Vault"      (or set OBSIDIAN_VAULT)
const vaultArg = process.argv.indexOf('--vault');
const vaultPath =
  process.env.OBSIDIAN_VAULT ||
  (vaultArg !== -1 && process.argv[vaultArg + 1] ? process.argv[vaultArg + 1] : 'D:/OBSIDIAN SPACE');

const VAULT_PLUGINS_DIR = join(vaultPath, '.obsidian', 'plugins');
const COMMUNITY_PLUGINS_JSON = join(vaultPath, '.obsidian', 'community-plugins.json');
const TARGET_PLUGIN_ID = 'tempo-companion';
const TARGET_DIR = join(VAULT_PLUGINS_DIR, TARGET_PLUGIN_ID);

console.log('[deploy] Building tempo-companion...');
execSync('node esbuild.config.mjs production', { stdio: 'inherit' });

console.log(`[deploy] Ensuring plugin directory: ${TARGET_DIR}`);
mkdirSync(TARGET_DIR, { recursive: true });

const filesToCopy = ['main.js', 'manifest.json', 'styles.css'];
for (const file of filesToCopy) {
  if (existsSync(file)) {
    copyFileSync(file, join(TARGET_DIR, file));
    console.log(`[deploy] Copied ${file} -> ${TARGET_DIR}`);
  } else {
    console.warn(`[deploy] Warning: file ${file} does not exist!`);
  }
}

console.log(`[deploy] Updating ${COMMUNITY_PLUGINS_JSON}...`);
if (existsSync(COMMUNITY_PLUGINS_JSON)) {
  const content = readFileSync(COMMUNITY_PLUGINS_JSON, 'utf8');
  const plugins = JSON.parse(content);
  if (Array.isArray(plugins)) {
    // 1. Disable pomodoro-widget
    const filtered = plugins.filter((p) => p !== 'pomodoro-widget');
    // 2. Enable tempo-companion
    if (!filtered.includes(TARGET_PLUGIN_ID)) {
      filtered.push(TARGET_PLUGIN_ID);
    }
    writeFileSync(COMMUNITY_PLUGINS_JSON, JSON.stringify(filtered, null, 2), 'utf8');
    console.log('[deploy] Disabled pomodoro-widget and enabled tempo-companion in community-plugins.json');
  }
} else {
  console.warn(`[deploy] ${COMMUNITY_PLUGINS_JSON} not found`);
}

console.log('[deploy] Deployment finished successfully!');
