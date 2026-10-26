#!/usr/bin/env node
/**
 * Local release pipeline. Mirrors `.github/workflows/release.yml` step for
 * step — CI while Actions is available, this file while it is not.
 *
 *   node tools/release.mjs local   --version 0.27.2
 *   node tools/release.mjs publish --version 0.27.2 [--target <sha>] [--notes <file>]
 *   node tools/release.mjs deploy  --version 0.27.2 --vps-host H --vps-user U --dl-path P --vps-key KEYFILE [--dry-run]
 *
 * `local` bumps the three version files, builds, signs every artifact with the
 * same key, assembles `latest.json` and stages nine files under `.tmp/rel-vX/`.
 * `publish` creates the GitHub release and proves the upload is byte-identical.
 * `deploy` copies the payload to get-tempo.space/dl and proves the served
 * manifest carries our version and key id.
 *
 * Secrets: the signing key is read from `~/.tempo-keys/tempo.key` (or
 * `TAURI_SIGNING_PRIVATE_KEY[_PATH]`). Deploy uses `--vps-key` or `VPS_KEY_B64`.
 * Key material is never printed, in any stage, including `--dry-run`.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://get-tempo.space/dl'; // keep in sync with UPDATE_ENDPOINT
const BIG = 64 * 1024 * 1024;

const fail = (m) => { console.error(`release: ${m}`); process.exit(1); };

function run(cmd, args, { cwd = ROOT, env, input } = {}) {
  try {
    return execFileSync(cmd, args, {
      cwd, encoding: 'utf8', maxBuffer: BIG,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'], input,
    });
  } catch (e) {
    const tail = String(e.stderr || e.stdout || e.message).trim().split('\n').slice(-12).join('\n');
    fail(`${cmd} ${args.join(' ')}\n${tail}`);
  }
}

/** `KEY=VAL --flag VAL --bool` parsing. Unknown flags fail loudly. */
function flags(argv, known, bools = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) fail(`unexpected argument: ${a}`);
    const [k, v] = a.slice(2).split('=', 2);
    if (!known.includes(k)) fail(`unknown flag --${k}`);
    if (bools.includes(k)) {
      if (v !== undefined) fail(`--${k} takes no value`);
      out[k] = true;
      continue;
    }
    out[k] = v ?? argv[++i] ?? fail(`--${k} needs a value`);
  }
  return out;
}

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

function singleFile(dir, test, what) {
  const hits = readdirSync(dir).filter((f) => test(f));
  if (hits.length !== 1) fail(`expected exactly one ${what} in ${dir}, found ${hits.length}`);
  return join(dir, hits[0]);
}

/** Key id (ABB8…) from a base64-encoded minisign key/signature file. */
function keyid(b64text) {
  const text = Buffer.from(b64text.trim(), 'base64').toString('utf8');
  const payload = Buffer.from(text.split('\n').find((l) => l && !l.startsWith('untrusted')) || '', 'base64');
  return Buffer.from(payload.subarray(2, 10)).reverse().toString('hex').toUpperCase();
}
function embeddedPubkey() {
  let conf;
  try {
    conf = JSON.parse(readFileSync(join(ROOT, 'src-tauri/tauri.conf.json'), 'utf8'));
  } catch (e) {
    fail(`cannot parse src-tauri/tauri.conf.json: ${e.message}`);
  }
  if (!conf?.plugins?.updater?.pubkey) fail('no plugins.updater.pubkey in src-tauri/tauri.conf.json');
  return conf.plugins.updater.pubkey;
}

function staged(tag) {
  const dir = join(ROOT, '.tmp', `rel-${tag}`);
  const files = existsSync(dir) ? readdirSync(dir) : [];
  if (files.length !== 9) fail(`stage incomplete (${files.length}/9) — run 'local' first`);
  return { dir, files };
}

/** Private key for signing: literal env wins, else ~/.tempo-keys/tempo.key. */
function signingKey() {
  const file = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || join(homedir(), '.tempo-keys/tempo.key');
  const lit = process.env.TAURI_SIGNING_PRIVATE_KEY;
  if (lit && existsSync(file) && readFileSync(file, 'utf8').trim() !== lit.trim()) {
    // A stale export silently signing with the wrong key is how a release
    // ships unverifiable: refuse and name both sources.
    fail(`TAURI_SIGNING_PRIVATE_KEY does not match ${file} — unset one of them`);
  }
  if (lit) return lit;
  if (!existsSync(file)) fail(`no signing key: set TAURI_SIGNING_PRIVATE_KEY or create ${file}`);
  return readFileSync(file, 'utf8').trim();
}

function sign(file, env) {
  const out = run('bunx', ['tauri', 'signer', 'sign', file], { env });
  const sig = `${file}.sig`;
  if (!existsSync(sig)) fail(`signing produced no .sig for ${basename(file)}`);
  return out;
}

function bump(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`bad --version: ${version}`);
  for (const [rel, re] of [
    ['package.json', /"version":\s*"[^"]+"/],
    ['src-tauri/tauri.conf.json', /"version":\s*"[^"]+"/],
  ]) {
    const p = join(ROOT, rel);
    const t = readFileSync(p, 'utf8');
    if (!re.test(t)) fail(`no version line in ${rel}`);
    writeFileSync(p, t.replace(re, `"version": "${version}"`));
  }
  const cargo = join(ROOT, 'src-tauri/Cargo.toml');
  const ct = readFileSync(cargo, 'utf8');
  if (!/^version = "[^"]+"$/m.test(ct)) fail('no version line in src-tauri/Cargo.toml');
  writeFileSync(cargo, ct.replace(/^version = "[^"]+"$/m, `version = "${version}"`));
  console.log(`version files → ${version} (Cargo.lock follows at build)`);
}

function local(version) {
  // A tag that does not advance is a typo, not a release.
  const tags = run('git', ['tag', '--list', 'v*', '--sort=-v:refname']).trim().split('\n').filter(Boolean);
  if (tags.length && version <= tags[0].slice(1)) fail(`${version} does not advance ${tags[0]}`);
  bump(version);

  const key = signingKey();
  const env = { TAURI_SIGNING_PRIVATE_KEY: key, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' };
  const want = keyid(embeddedPubkey());

  // Probe first: a key mismatch after a 4-minute build is a wasted evening.
  const probe = join(ROOT, '.tmp', 'sig-probe.txt');
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  writeFileSync(probe, `pair-probe ${version}\n`);
  sign(probe, env);
  const got = keyid(readFileSync(`${probe}.sig`, 'utf8'));
  rmSync(probe, { force: true }); rmSync(`${probe}.sig`, { force: true });
  if (got !== want) fail(`signing key ${got} does not match embedded pubkey ${want}`);
  console.log(`signer keypair OK: ${want}`);

  console.log('building (takes minutes)…');
  run('bun', ['run', 'tauri', 'build'], { env });
  const bundle = join(ROOT, 'src-tauri/target/release/bundle');
  // Old bundles stay in the directory; match this run's version so a stale
  // file can never silently become the release.
  const setup = singleFile(join(bundle, 'nsis'), (f) => f === `Tempo_${version}_x64-setup.exe`, `Tempo_${version}_x64-setup.exe`);
  const msi = singleFile(join(bundle, 'msi'), (f) => f === `Tempo_${version}_x64_en-US.msi`, `Tempo_${version}_x64_en-US.msi`);

  // Portable bundle: binary plus an empty `portable` marker, as in CI.
  const tag = `v${version}`;
  const pdir = join(ROOT, '.tmp', 'portable-build', 'tempo');
  rmSync(join(ROOT, '.tmp', 'portable-build'), { recursive: true, force: true });
  mkdirSync(pdir, { recursive: true });
  copyFileSync(join(ROOT, 'src-tauri/target/release/tempo.exe'), join(pdir, 'tempo.exe'));
  writeFileSync(join(pdir, 'portable'), '');
  const zipName = `tempo-${tag}-portable-windows.zip`;
  const zip = join(ROOT, '.tmp', zipName);
  rmSync(zip, { force: true });
  run('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${pdir}' -DestinationPath '${zip}' -Force`]);
  rmSync(join(ROOT, '.tmp', 'portable-build'), { recursive: true, force: true });
  const standalone = join(ROOT, '.tmp', 'tempo-portable.exe');
  copyFileSync(join(ROOT, 'src-tauri/target/release/tempo.exe'), standalone);

  // Explicit signing, not Tauri's implicit one: the .sig presence is asserted.
  for (const f of [setup, msi, zip, standalone]) sign(f, env);

  const manifest = {
    version,
    notes: `Tempo ${version}`,
    pub_date: new Date().toISOString(),
    platforms: {
      'windows-x86_64': {
        signature: readFileSync(`${setup}.sig`, 'utf8').trim(),
        url: `${ORIGIN}/${basename(setup)}`,
      },
    },
    portable: {
      'windows-x86_64': {
        signature: readFileSync(`${zip}.sig`, 'utf8').trim(),
        url: `${ORIGIN}/${zipName}`,
      },
    },
  };
  for (const [k, e] of [...Object.entries(manifest.platforms), ...Object.entries(manifest.portable)]) {
    if (!e.signature) fail(`unsigned entry: ${k}`);
    if (keyid(e.signature) !== want) fail(`entry ${k} signed by foreign key`);
  }
  const stage = join(ROOT, '.tmp', `rel-${tag}`);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(stage, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of [setup, `${setup}.sig`, msi, `${msi}.sig`, zip, `${zip}.sig`, standalone, `${standalone}.sig`]) {
    copyFileSync(f, join(stage, basename(f)));
  }
  console.log(`staged 9 files in .tmp/rel-${tag}/ (key ${want})`);
  for (const n of [basename(setup), zipName]) console.log(`  sha256 ${sha256(join(stage, n))}  ${n}`);
}

function publish(version, target, notesFile) {
  const tag = `v${version}`;
  const { dir: stage, files: names } = staged(tag);
  const sha = target || run('git', ['rev-parse', 'HEAD']).trim();
  // A release pointing at an unpushed commit orphans the tag the moment it lands.
  if (!run('git', ['branch', '-r', '--contains', sha]).trim()) fail(`${sha} is not pushed — push the commit first`);

  let notes = notesFile;
  if (!notes) {
    const prev = run('git', ['tag', '--list', 'v*', '--sort=-v:refname']).trim().split('\n').find((t) => t !== tag);
    const log = prev ? run('git', ['log', `${prev}..HEAD`, '--format=- %s']).trim() : '(first tagged release)';
    notes = join(dirname(stage), `NOTES-${tag}.md`);
    writeFileSync(notes, `## Tempo ${version}\n\n${log || '(no code changes since tag)'}\n\nSigned locally with key ${keyid(embeddedPubkey())}.\n`);
  }
  const files = names.map((n) => join(stage, n));
  const url = run('gh', ['release', 'create', tag, '--target', sha, '--title', `Tempo ${version}`, '--notes-file', notes, ...files]).trim();
  console.log(url);

  // Prove the published bytes are our bytes, not a corrupt upload.
  const got = run('gh', ['release', 'view', tag, '--json', 'assets', '-q', '.assets[].name']).trim().split('\n');
  if (got.length !== names.length) fail(`published ${got.length}/${names.length} assets`);
  const setupName = names.find((n) => n.endsWith('-setup.exe'));
  const dl = mkdtempSync(join(tmpdir(), 'rel-'));
  run('gh', ['release', 'download', tag, '--pattern', `${setupName}*`, '--dir', dl]);
  const same = sha256(join(dl, setupName)) === sha256(join(stage, setupName));
  rmSync(dl, { recursive: true, force: true });
  if (!same) fail(`published ${setupName} differs from staged bytes`);
  console.log(`published ${tag}: ${got.length} assets, setup sha256 matches`);
}

function deploy(version, o) {
  const tag = `v${version}`;
  const { dir: stage, files: names } = staged(tag);
  const host = o['vps-host'] || process.env.VPS_HOST || fail('need --vps-host or VPS_HOST');
  const user = o['vps-user'] || process.env.VPS_USER || fail('need --vps-user or VPS_USER');
  const dl = o['dl-path'] || process.env.DL_PATH || fail('need --dl-path or DL_PATH');
  const setupName = names.find((n) => n.endsWith('-setup.exe'));
  const zipName = names.find((n) => n.endsWith('-portable-windows.zip'));
  const uploads = [
    [join(stage, setupName), ''],
    [join(stage, zipName), ''],
    [join(stage, 'latest.json'), '/latest.json'],
  ];
  // A dry run names destinations only; demanding a key for a no-op would make
  // the safety check harder to reach than the dangerous command.
  if (o['dry-run']) {
    for (const [local, remote] of uploads) console.log(`scp ${basename(local)} → ${user}@${host}:${dl}${remote || '/'}`);
    return;
  }

  let keyFile = o['vps-key'] || process.env.VPS_KEY_FILE;
  let tempKey = null;
  if (!keyFile) {
    const b64 = process.env.VPS_KEY_B64 || fail('need --vps-key or VPS_KEY_FILE or VPS_KEY_B64');
    tempKey = join(mkdtempSync(join(tmpdir(), 'vps-')), 'key');
    writeFileSync(tempKey, Buffer.from(b64, 'base64'), { mode: 0o600 });
    chmodSync(tempKey, 0o600);
    keyFile = tempKey;
  }
  const opts = ['-i', keyFile, '-o', 'StrictHostKeyChecking=accept-new', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=30'];
  try {
    for (const [local, remote] of uploads) run('scp', [...opts, local, `${user}@${host}:${dl}${remote || '/'}`]);
    const served = JSON.parse(run('curl', ['-s', '-m', '20', `${ORIGIN}/latest.json`]));
    if (served.version !== version) fail(`server still serves ${served.version}`);
    const servedKey = keyid(served.platforms['windows-x86_64'].signature);
    if (servedKey !== keyid(embeddedPubkey())) fail(`server signature key ${servedKey} is foreign`);
    console.log(`deployed: ${ORIGIN}/latest.json → ${version} (key ${servedKey})`);
  } finally {
    if (tempKey) rmSync(dirname(tempKey), { recursive: true, force: true });
  }
}

function usage() {
  console.log(`usage:
  node tools/release.mjs local   --version X.Y.Z
  node tools/release.mjs publish --version X.Y.Z [--target SHA] [--notes FILE]
  node tools/release.mjs deploy  --version X.Y.Z --vps-host H --vps-user U --dl-path P [--vps-key FILE] [--dry-run]`);
}

const [stage, ...rest] = process.argv.slice(2);
if (stage === 'local') {
  const o = flags(rest, ['version']);
  local(o.version || fail('need --version X.Y.Z'));
} else if (stage === 'publish') {
  const o = flags(rest, ['version', 'target', 'notes']);
  publish(o.version || fail('need --version X.Y.Z'), o.target, o.notes);
} else if (stage === 'deploy') {
  const o = flags(rest, ['version', 'vps-host', 'vps-user', 'vps-key', 'dl-path', 'dry-run'], ['dry-run']);
  deploy(o.version || fail('need --version X.Y.Z'), o);
} else {
  usage();
  process.exit(stage === '--help' || stage === '-h' ? 0 : 1);
}
