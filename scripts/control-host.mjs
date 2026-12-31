import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpath, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acceptRenderer, bodyOf, bridgeDirectory, bridgeVersion, handleUpdateRequest, json, startRemoteBridge } from './remote-bridge.mjs';
import { acquireProcessLock, isCanaryProfile, readJson, writeJson } from './update-state.mjs';
import { isSafeMode, readFeatures, recordDiagnostics, saveFeatures, setSafeMode } from './feature-settings.mjs';
import { cacheSource, offlineCachePath } from './repair-state.mjs';
import { launchUpdateWorker, startReleaseMonitor } from './release-updater.mjs';
import { desktopAccount, kimiDirectory } from './remote-auth.mjs';
import { createRequestHistory } from './request-history.mjs';
import { readSessionTiming } from './session-timing.mjs';
import { CliImportError, cliImportFeature, createCliImport } from './cli-import.mjs';
import { applyKimiConfigRepair, configRevisionReader, ConfigRepairError, inspectKimiConfig } from './kimi-config-repair.mjs';
import { createParallel } from './parallel.mjs';
import { remoteParallel } from './parallel-remote.mjs';
import { createWorkflowServices, WorkflowError } from './workflow-services.mjs';
import { createDesktopStartup } from './desktop-startup.mjs';

async function applySafetyEntry(stateDir) {
  const cache = await readJson(offlineCachePath(stateDir));
  if (!cache || !/^[a-f0-9]{16}$/.test(cache.id)) return;
  const source = cacheSource(stateDir, cache.id);
  if (await realpath(source).catch(() => null) !== source) return;
  const worker = spawn(process.execPath, [join(source, 'scripts', 'desktop.mjs'), 'safe', 'on', '--app', cache.app, '--state-dir', stateDir], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  worker.on('error', () => {});
  worker.unref();
}

export async function startControlHost({
  stateDir = bridgeDirectory(), build, monitorUpdates = true, startBridge = startRemoteBridge,
  applySafety = applySafetyEntry, updateWorker = launchUpdateWorker, installerUpdates = true,
  loadHistoryIdentity = () => desktopAccount(kimiDirectory(), fetch, { includeSpace: true, canary: isCanaryProfile(stateDir) }),
  cliImportOptions, workflowOptions, timingHome = kimiDirectory(), configHome = timingHome, startupLauncher, startupOptions,
} = {}) {
  if (await isSafeMode(stateDir)) return null;
  const releaseLock = await acquireProcessLock(join(stateDir, 'control.pid'));
  if (!releaseLock) return null;
  const endpointFile = join(stateDir, 'control.json');
  const secret = randomBytes(32).toString('base64url');
  let preferences = await readFeatures(stateDir);
  let remote;
  let transitions = Promise.resolve();
  let closing;
  let rendererAt;
  let stopUpdates = () => {};
  let guard;
  const history = createRequestHistory(stateDir);
  const configRevision = configRevisionReader(configHome);
  const importer = createCliImport(cliImportOptions);
  const workflow = createWorkflowServices(stateDir, workflowOptions);
  const desktopStartup = createDesktopStartup({ stateDir, portable: !installerUpdates, launcher: startupLauncher, ...startupOptions });
  const parallelEnabled = () => !closing && ['on', 'auto'].includes(preferences.settings.features['chat.parallel']);
  const parallel = createParallel(stateDir, {
    enabled: parallelEnabled,
    historyIdentity: loadHistoryIdentity,
    connectRemote: (target, scope) => {
      const bridge = remote;
      return remoteParallel(target, scope, loadHistoryIdentity, (...args) => {
        if (!bridge || bridge !== remote || !allowed('remote.sessions') || !parallelEnabled()) {
          throw Object.assign(new Error('remote-offline'), { parallel: 'remote-offline' });
        }
        return bridge.parallelCall(target, ...args);
      });
    },
  });
  const workflowJobs = new Map();
  const workflowEnabled = (id) => !closing && preferences.settings.features[id] !== 'off' &&
    (!id.startsWith('attention.') || allowed('remote.attention'));
  const stopDisabledWorkflow = () => {
    for (const [job, id] of workflowJobs) if (!workflowEnabled(id)) job.abort();
  };
  const allowed = (id) => !closing && preferences.settings.features['remote.core'] !== 'off' &&
    preferences.settings.features[id] !== 'off';
  const preferencesPayload = () => ({ ...preferences, safe: false, remoteActive: Boolean(remote) });
  function syncRemote(activate = false) {
    const task = transitions.then(async () => {
      if (!parallelEnabled()) parallel.stop();
      else if (!allowed('remote.sessions')) parallel.stop(true);
      if (!allowed('remote.core') && remote) {
        const old = remote;
        remote = undefined;
        await old.close();
      } else if (activate && !remote && allowed('remote.core')) {
        remote = await startBridge({ stateDir, build, allowed, updates: false });
      } else if (!allowed('remote.sessions')) remote?.closeStreams?.();
    });
    transitions = task.catch(() => {});
    return task;
  }

  const server = createServer(async (req, res) => {
    if (!acceptRenderer(req, res, secret)) return;
    try {
      if (req.url === '/shutdown' && req.method === 'POST') {
        res.once('finish', () => { void close(); });
        return json(res, 200, { stopping: true });
      }
      if (req.url === '/health' && req.method === 'GET') return json(res, 200, {
        version: bridgeVersion, build, rendererAt, releaseUpdates: installerUpdates && monitorUpdates, remoteActive: Boolean(remote), featureManagement: true,
      });
      if (await isSafeMode(stateDir)) {
        res.once('finish', () => { void close(); });
        return json(res, 200, { safe: true });
      }
      if (req.url === '/features' && req.method === 'GET') {
        rendererAt = Date.now();
        return json(res, 200, preferencesPayload());
      }
      if (req.url === '/features' && req.method === 'POST') {
        try {
          const settings = await saveFeatures(stateDir, JSON.parse((await bodyOf(req, 8192)).toString()));
          preferences = { settings, origin: 'saved' };
          stopDisabledWorkflow();
          if (!parallelEnabled()) parallel.stop();
        } catch (error) {
          if (error instanceof SyntaxError || error.message === 'invalid-feature-settings') {
            return json(res, 400, { error: 'invalid-feature-settings' });
          }
          throw error;
        }
        await syncRemote();
        return json(res, 200, preferencesPayload());
      }
      if (req.url === '/features/remote' && req.method === 'POST') {
        await syncRemote(true);
        return json(res, 200, { remoteActive: Boolean(remote) });
      }
      if (req.url === '/features/diagnostics' && req.method === 'POST') {
        await recordDiagnostics(stateDir, JSON.parse((await bodyOf(req, 8192)).toString()));
        return json(res, 202, { accepted: true });
      }
      if (req.url === '/desktop-startup') {
        if (req.method === 'GET') return json(res, 200, await desktopStartup.status());
        if (req.method === 'POST') {
          const input = await bodyOf(req, 128).then((body) => JSON.parse(body?.toString())).catch(() => null);
          if (typeof input?.enabled !== 'boolean' || Object.keys(input).length !== 1) {
            return json(res, 400, { error: 'invalid-startup-setting' });
          }
          if (closing) return json(res, 503, { error: 'control-unavailable' });
          return json(res, 200, await desktopStartup.setEnabled(input.enabled));
        }
      }
      if (req.url === '/parallel' && req.method === 'POST') {
        if (!parallelEnabled()) return json(res, 403, { error: 'feature-disabled' });
        try {
          const value = await parallel.request(JSON.parse((await bodyOf(req, 128 * 1024)).toString()));
          return json(res, 200, value);
        } catch (error) {
          return json(res, 409, { error: error.parallel ?? 'operation' });
        }
      }
      if (req.url?.startsWith('/workflow/')) {
        if (req.url === '/workflow/status' && req.method === 'GET') return json(res, 200, await workflow.status());
        const route = req.url.split('/').slice(2);
        const [family, action] = route;
        const feature = family === 'css' ? 'appearance.user-css' : family === 'script' ? 'appearance.user-scripts' :
          family === 'editor' ? 'chat.editor-actions' : family === 'webhook' ? 'attention.webhook' :
            family === 'webdav' ? 'settings.webdav' : undefined;
        if (!feature || route.length > 2) return json(res, 404, { error: 'unknown-control-route' });
        if (!workflowEnabled(feature)) return json(res, 403, { error: 'feature-disabled' });
        const pending = new AbortController();
        workflowJobs.set(pending, feature);
        res.once('close', () => { if (!res.writableEnded) pending.abort(); });
        const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(22_000)]);
        try {
          if (req.method === 'GET' && !action && ['css', 'script'].includes(family)) {
            return json(res, 200, await workflow.appearance(family));
          }
          if (req.method !== 'POST') return json(res, 404, { error: 'unknown-control-route' });
          const input = JSON.parse((await bodyOf(req, 128 * 1024)).toString());
          signal.throwIfAborted();
          let value;
          if (family === 'editor' && !action) value = await workflow.openEditor(input, signal);
          else if (['webdav', 'webhook'].includes(family) && action === 'configure') value = await workflow.configure(family, input, signal);
          else if (family === 'webhook' && ['test', 'events'].includes(action)) value = await workflow.webhook(input, signal, action === 'test');
          else if (family === 'webdav' && ['test', 'pull', 'push'].includes(action)) value = await workflow.webdav(action, input, signal);
          else return json(res, 404, { error: 'unknown-control-route' });
          if (!res.destroyed && !signal.aborted) return json(res, 200, value);
        } catch (error) {
          if (res.destroyed) return;
          if (error instanceof WorkflowError) return json(res, error.status, { error: error.message });
          return json(res, 503, { error: 'workflow-unavailable' });
        } finally {
          workflowJobs.delete(pending);
        }
        if (!res.destroyed) return json(res, 409, { error: 'feature-disabled' });
        return;
      }
      if (req.url?.startsWith('/cli-import/')) {
        if (closing || preferences.settings.features[cliImportFeature] === 'off') {
          return json(res, 403, { error: 'feature-disabled' });
        }
        const url = new URL(req.url, 'http://localhost');
        const disconnect = new AbortController();
        res.once('close', () => { if (!res.writableEnded) disconnect.abort(); });
        const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(22_000)]);
        try {
          if (url.pathname === '/cli-import/sessions' && req.method === 'GET') {
            return json(res, 200, await importer.list(Object.fromEntries(url.searchParams), signal));
          }
          if (url.pathname === '/cli-import/orphans' && req.method === 'POST') {
            if (!workflowEnabled('chat.orphan-sessions')) return json(res, 403, { error: 'feature-disabled' });
            const input = JSON.parse((await bodyOf(req, 128 * 1024)).toString());
            return json(res, 200, await importer.orphans(input, signal));
          }
          if (url.pathname === '/cli-import/prepare' && req.method === 'POST') {
            const input = JSON.parse((await bodyOf(req, 8192)).toString());
            return json(res, 200, await importer.prepare(input, signal));
          }
        } catch (error) {
          if (res.destroyed) return;
          if (error instanceof CliImportError) return json(res, error.status, { error: error.message });
          if (error instanceof SyntaxError) return json(res, 400, { error: 'invalid-cli-import' });
          return json(res, 503, { error: 'cli-import-unavailable' });
        }
        return json(res, 404, { error: 'unknown-control-route' });
      }
      if (req.url === '/request-identity' && req.method === 'GET') {
        const known = await loadHistoryIdentity().catch(() => null);
        return json(res, 200, { account: known?.account ?? 'local', space: known?.space });
      }
      if (req.url?.startsWith('/session-timing?') && req.method === 'GET') {
        if (!workflowEnabled('metrics.generation')) return json(res, 403, { error: 'feature-disabled' });
        const query = new URL(req.url, 'http://localhost').searchParams;
        const timing = await readSessionTiming(timingHome, {
          workspace: query.get('workspace'), session: query.get('session'),
          request: query.get('request'), step: Number(query.get('step')),
        });
        if (!res.destroyed) return json(res, 200, workflowEnabled('metrics.generation') ? timing : null);
        return;
      }
      if (req.url?.startsWith('/requests?') && req.method === 'GET') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        return json(res, 200, await history.readDetails(query.get('account'), query.get('space') ?? undefined));
      }
      if (req.url === '/requests' && req.method === 'POST' && !closing && preferences.settings.features['metrics.requests'] !== 'off') {
        await history.append(JSON.parse((await bodyOf(req, 96 * 1024)).toString()));
        return json(res, 200, { saved: true });
      }
      if (req.url === '/config-revision' && req.method === 'GET') {
        if (closing || preferences.settings.features['settings.model-refresh'] === 'off') return json(res, 403, { error: 'feature-disabled' });
        try { return json(res, 200, { revision: await configRevision() }); }
        catch { return json(res, 409, { error: 'config-unavailable' }); }
      }
      if (req.url === '/config-repair/inspect' && req.method === 'GET') {
        if (closing || preferences.settings.features['settings.config-repair'] === 'off') {
          return json(res, 403, { error: 'feature-disabled' });
        }
        return json(res, 200, await inspectKimiConfig({ configDir: configHome }));
      }
      if (req.url === '/config-repair/apply' && req.method === 'POST') {
        if (closing || preferences.settings.features['settings.config-repair'] === 'off') {
          return json(res, 403, { error: 'feature-disabled' });
        }
        try {
          const input = JSON.parse((await bodyOf(req, 1024))?.toString() || '{}');
          if (typeof input?.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision)) {
            return json(res, 409, { error: 'config-preview-required' });
          }
          return json(res, 200, await applyKimiConfigRepair({ configDir: configHome, revision: input.revision }));
        } catch (error) {
          if (error instanceof ConfigRepairError) return json(res, 409, { error: error.code });
          return json(res, 503, { error: 'config-repair-failed' });
        }
      }
      if (req.url === '/features/safe' && req.method === 'POST') {
        await setSafeMode(stateDir, true);
        res.once('finish', () => {
          void applySafety(stateDir).catch(() => {});
          void close();
        });
        return json(res, 200, { safe: true });
      }
      if (!installerUpdates && /^\/updates(?:[/?]|$)/.test(req.url ?? '')) {
        return req.method === 'GET' ? json(res, 200, { configured: false }) : json(res, 409, { error: 'update-unconfigured' });
      }
      if (await handleUpdateRequest(req, res, stateDir, build, updateWorker)) return;
      return json(res, 404, { error: 'unknown-control-route' });
    } catch {
      if (res.headersSent || res.destroyed) return res.destroy();
      return json(res, 503, { error: 'control-unavailable' });
    }
  });

  function close() {
    closing ??= (async () => {
      clearInterval(guard);
      stopUpdates();
      workflow.close();
      await parallel.close();
      for (const job of workflowJobs.keys()) job.abort();
      await transitions;
      await history.pending();
      await remote?.close();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      await unlink(endpointFile).catch(() => {});
      await releaseLock();
    })();
    return closing;
  }

  try {
    await new Promise((done, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', done);
    });
    const endpoint = { version: bridgeVersion, port: server.address().port, secret, pid: process.pid, kind: 'control' };
    await writeJson(endpointFile, endpoint);
    stopUpdates = installerUpdates && monitorUpdates ? startReleaseMonitor(stateDir) : () => {};
    guard = setInterval(async () => {
      try {
        if (await isSafeMode(stateDir)) return void close();
        const current = await readFeatures(stateDir);
        if (JSON.stringify(current) !== JSON.stringify(preferences)) {
        preferences = current;
        stopDisabledWorkflow();
          await syncRemote();
        }
      } catch {}
    }, 1500).unref();
    return { endpoint, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [stateDir, build, mode, app, bundle] = process.argv.slice(2);
    const launcher = mode === '--launcher';
    const host = await startControlHost({ stateDir, build, monitorUpdates: !launcher && process.platform === 'win32',
      installerUpdates: !launcher, startupLauncher: launcher && app && bundle ? { app, bundle } : undefined,
      ...(launcher ? { async applySafety() {} } : {}) });
    if (host) for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void host.close(); });
  } catch {
    process.exitCode = 1;
  }
}
