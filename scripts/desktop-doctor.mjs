import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { featureDefinitions } from '../src/feature-config.mjs';
import { inspectDesktop } from './desktop.mjs';
import { profileDirectory } from './desktop-bridge-install.mjs';
import { diagnosticsPath, isSafeMode, readFeatures, sanitizeDiagnostics } from './feature-settings.mjs';
import { liveBridge, readBridgeEndpoint, readJson } from './update-state.mjs';

const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function inspectAssets(desktop) {
  if (!desktop?.revision) return { manifest: false, missing: [], mismatched: [] };
  const root = join(desktop.directory, 'kimi-code-xtools', desktop.revision);
  const manifest = await readJson(join(root, 'assets.json')).catch(() => null);
  const files = Array.isArray(manifest) ? manifest.filter((item) => /^[\w.-]+\.(?:mjs|css)$/.test(item.name)) :
    [{ name: 'xtools.mjs' }, { name: 'styles.css' }];
  const missing = [];
  const mismatched = [];
  const contents = [];
  for (const entry of files) {
    const bytes = await readFile(join(root, entry.name)).catch(() => null);
    if (!bytes) missing.push(entry.name);
    else if (entry.hash && checksum(bytes) !== entry.hash) mismatched.push(entry.name);
    if (bytes) contents.push(bytes);
  }
  for (const path of new Set(desktop.index.match(/\/assets\/kimi-code-xtools-[\w.-]+\.js/g) ?? [])) {
    const bytes = await readFile(join(desktop.directory, path.slice(1))).catch(() => null);
    const file = path.split('/').at(-1);
    if (!bytes) missing.push(file);
    else if (!file.endsWith(`-${checksum(bytes).slice(0, 16)}.js`)) mismatched.push(file);
  }
  const revisionMatches = Array.isArray(manifest) && !missing.length && checksum(Buffer.concat(contents)).slice(0, 16) === desktop.revision;
  return { manifest: Array.isArray(manifest), revisionMatches, missing, mismatched };
}

async function inspectLocks(base) {
  const locks = await Promise.all(['bridge.pid', 'control.pid'].map(async (name) => {
    const raw = await readFile(join(base, name), 'utf8').catch(() => null);
    if (raw === null) return { name, state: 'absent' };
    const pid = Number(raw);
    if (!Number.isSafeInteger(pid) || pid <= 0) return { name, state: 'stale' };
    try { process.kill(pid, 0); return { name, state: 'active', pid }; }
    catch (error) { return { name, state: error.code === 'ESRCH' ? 'stale' : 'unverified', pid }; }
  }));
  return { duplicateProcesses: new Set(locks.filter((lock) => lock.state === 'active').map((lock) => lock.pid)).size > 1,
    locks: locks.map(({ name, state }) => ({ name, state })) };
}

export async function doctor(input, { base = profileDirectory() } = {}) {
  let desktop;
  try { desktop = inspectDesktop(input); } catch {}
  const [assets, prefs, safe, live, controls, remote, rawRuntime, locks] = await Promise.all([
    inspectAssets(desktop), readFeatures(base, { terminalInstalled: desktop?.terminal }), isSafeMode(base),
    liveBridge(base), readBridgeEndpoint(base, 'control.json'), readBridgeEndpoint(base),
    readJson(diagnosticsPath(base)).catch(() => null), inspectLocks(base),
  ]);
  const runtime = sanitizeDiagnostics(rawRuntime);
  const current = Boolean(desktop?.installed && runtime.revision === desktop.revision && runtime.bundleHash === desktop.bundleHash);
  const features = Object.fromEntries(featureDefinitions.map(({ id, risk, restartPolicy, dependencies }) => {
    const last = rawRuntime?.lastVerified?.[id];
    const verified = /^[a-f0-9]{64}$/.test(last?.hash) ? {
      hash: last.hash, desktopVersion: /^\d+(?:\.\d+){1,3}$/.test(last.desktopVersion) ? last.desktopVersion : undefined,
    } : undefined;
    return [id, { mode: prefs.settings.features[id], risk, dependencies, restartPolicy,
      state: safe || prefs.settings.features[id] === 'off' ? 'disabled' : 'unverified',
      reason: safe ? 'safe-mode' : prefs.settings.features[id] === 'off' ? 'setting-off' : 'runtime-not-reported',
      ...(current && !safe ? runtime.features[id] : {}),
      lastVerified: verified,
    }];
  }));
  const recordedBundle = desktop?.index.match(/"bundleHash":"([a-f0-9]{64})"/)?.[1];
  return {
    loader: desktop ? desktop.installed ? 'installed' : 'absent' : 'unrecognized',
    revision: desktop?.revision, desktopVersion: desktop?.desktopVersion, bundle: desktop?.bundle, bundleHash: desktop?.bundleHash,
    assets, safe, settingsSource: prefs.origin, profile: prefs.settings.profile, features,
    helper: { running: Boolean(live), controlEndpointValid: Boolean(controls), remoteEndpointValid: Boolean(remote),
      remoteRunning: Boolean(remote && live && (live.endpoint.kind !== 'control' || live.health.remoteActive)), ...locks },
    terminal: { installed: Boolean(desktop?.terminal), matchesBundle: Boolean(desktop?.terminal && recordedBundle &&
      recordedBundle === desktop.bundleHash && !assets.missing.some((file) => file.startsWith('kimi-code-xtools-terminal-')) &&
      !assets.mismatched.some((file) => file.startsWith('kimi-code-xtools-terminal-'))) },
    hookConflicts: current ? runtime.hookConflicts : [],
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [flag, input, extra] = process.argv.slice(2);
  if (extra || (flag && (flag !== '--app' || !input))) {
    console.error('用法：npm run desktop:doctor -- --app "安装目录"');
    process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(await doctor(input), null, 2)); }
    catch { console.error('无法读取 XTools 诊断状态。'); process.exitCode = 1; }
  }
}
