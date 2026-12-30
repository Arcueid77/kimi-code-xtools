import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { readJson, rendererBuild, updateDirectory, writeJson } from './update-state.mjs';

export function offlineCachePath(stateDir) {
  return join(updateDirectory(stateDir), 'installed-cache.json');
}

export function cacheSource(stateDir, id) {
  return join(updateDirectory(stateDir), 'cache', id);
}

// The official updater can replace the entire renderer. Only the installation
// receipt outside that directory can then identify the previous XTools build.
export async function recoveryTarget(stateDir, app, expected) {
  const probe = await probeRepair(stateDir);
  const { cache, stamp } = probe;
  if (probe.phase !== 'needs-repair' || !app || cache.app !== app || !isAbsolute(app) ||
      !/^[a-f0-9]{16}$/.test(cache.id) || !/^[a-f0-9]{16}$/.test(cache.revision) ||
      !/^[a-f0-9]{16}$/.test(cache.bridgeBuild) ||
      (expected && (expected.cacheId !== cache.id || expected.stamp !== stamp)) ||
      await realpath(app) !== app) throw new Error('desktop-changed');
  const directory = cacheSource(stateDir, cache.id);
  const file = join(directory, 'package.json');
  if (await realpath(file) !== file) throw new Error('invalid-recovery-cache');
  const project = await readJson(file);
  if (project?.name !== 'kimi-code-xtools' || project.xtoolsReleaseProtocol !== 1 ||
      !/^\d+\.\d+\.\d+(?:-(beta|canary)\.\d+)?$/.test(project.version) ||
      (cache.version && cache.version !== project.version)) throw new Error('invalid-recovery-cache');
  return { cacheId: cache.id, stamp, version: project.version, releaseId: cache.releaseId };
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function verifyAssets(directory, assets, read = readFile) {
  const results = await Promise.all(assets.map(async ({ name, hash }) => {
    const content = await read(join(directory, name)).catch(() => null);
    return content && digest(content) === hash;
  }));
  return results.every(Boolean);
}

// Only the idle monitor may reuse a successful check. Installation, rollback
// and repair receipts always verify the bytes again, without this cache.
export function createRepairVerifier({ now = Date.now, read = readFile, observe = watch } = {}) {
  let watcher, identity, validUntil = 0, generation = 0, closed = false;
  function invalidate() { validUntil = 0; generation++; }
  function reset() {
    invalidate();
    watcher?.close();
    watcher = identity = undefined;
  }
  return {
    async check(directory, assets, stamp) {
      const info = await stat(directory).catch(() => null);
      if (!info?.isDirectory()) { reset(); return false; }
      const key = JSON.stringify([directory, info.ino, info.mtimeMs, info.ctimeMs, stamp, assets]);
      if (key !== identity) {
        reset();
        if (!closed) {
          try {
            watcher = observe(directory, { persistent: false }, invalidate);
            watcher.on('error', reset);
            identity = key;
          } catch { reset(); } // Filesystems without watch support keep full checks.
        }
      }
      if (watcher && now() < validUntil) return true;
      const token = generation;
      const ok = await verifyAssets(directory, assets, read);
      if (ok && watcher && token === generation) validUntil = now() + 15 * 60_000;
      return ok;
    },
    close() { closed = true; reset(); },
  };
}

export async function probeRepair(stateDir, verifier) {
  const cache = await readJson(offlineCachePath(stateDir));
  if (!cache) return { phase: 'no-cache' };
  const index = join(cache.app, 'index.html');
  const html = await readFile(index, 'utf8').catch(() => '');
  const version = rendererBuild(html);
  if (version.revision && version.revision !== cache.revision) return { phase: 'untracked-installation' };
  const encoded = html.match(/<!-- kimi-code-xtools:entry ([A-Za-z0-9+/=]+) -->/)?.[1];
  const native = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : html;
  const main = native.match(/<script\b[^>]*\bsrc=["'](\/assets\/main-[\w.-]+\.js)["']/)?.[1];
  if (!main) return { phase: 'waiting-for-kimi' };

  const required = new Set([main, ...[...html.matchAll(/<link\b[^>]*\bhref=["'](\/assets\/(?!kimi-code-xtools-)[\w.-]+)["']/g)]
    .map((match) => match[1])]);
  const metadata = await Promise.all([...required].map(async (path) => {
    const file = await stat(join(cache.app, path.slice(1))).catch(() => null);
    return file?.isFile() && file.size ? [path, file.size, file.mtimeMs] : null;
  }));
  if (metadata.some((file) => !file)) return { phase: 'waiting-for-kimi' };

  const stamp = digest(JSON.stringify([html, metadata]));
  if (version.revision && version.releaseId === cache.releaseId) {
    const directory = join(cache.app, 'kimi-code-xtools', cache.revision);
    const verified = verifier ? await verifier.check(directory, cache.assets, stamp) : await verifyAssets(directory, cache.assets);
    const generated = new Set([...html.matchAll(/\/assets\/kimi-code-xtools-[\w.-]+\.js/g)].map(([path]) => path));
    const compiled = await Promise.all([...generated].map(async (path) => {
      const file = await stat(join(cache.app, path.slice(1))).catch(() => null);
      return file?.isFile() && file.size > 0;
    }));
    if (verified && compiled.every(Boolean)) return { phase: 'healthy' };
  }
  return { phase: 'needs-repair', cache, stamp };
}

export async function readRepairStatus(stateDir, build, loadedRepair) {
  const root = updateDirectory(stateDir);
  const status = await readJson(join(root, 'repair.json'));
  if (!status) return {};
  const cache = await readJson(offlineCachePath(stateDir));
  if (!cache || cache.id !== status.cacheId || (build && build !== cache.bridgeBuild)) return {};
  if (status.phase !== 'pending-refresh' || !/^[a-f0-9-]{36}$/.test(status.id)) return { repair: status };
  const html = await readFile(join(cache.app, 'index.html'), 'utf8').catch(() => '');
  const version = rendererBuild(html);
  if (version.repairId !== status.id || version.revision !== cache.revision) return {};
  const acknowledgment = join(root, `loaded-repair-${status.id}.json`);
  if (loadedRepair === status.id && !(await readJson(acknowledgment))) await writeJson(acknowledgment, { loadedAt: Date.now() });
  const loaded = await readJson(acknowledgment);
  return {
    readyRepair: status.id,
    repair: { ...status, phase: loaded ? 'refreshed' : status.phase, message: loaded ? '已修复，窗口已加载' : '已修复，待刷新' },
  };
}
