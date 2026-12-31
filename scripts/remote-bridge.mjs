import { randomBytes, timingSafeEqual } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { desktopAccount, desktopInstances, kimiDirectory, RelayConnection, relayPath, RemoteError } from './remote-auth.mjs';
import { launchUpdateWorker, releaseChannel, releaseStatus, setAutomaticUpdates, setUpdateChannel, startReleaseMonitor, updateChannels } from './release-updater.mjs';
import { acquireProcessLock, isCanaryProfile, writeJson } from './update-state.mjs';
import { isSafeMode } from './feature-settings.mjs';
import { standaloneRoot } from '../src/workspace.mjs';
import { accessProjectFiles } from '../src/project-files.mjs';
import { promptSubmission } from '../src/remote-identity.mjs';
import { projectFolder, projectKey, projectPath, windowsPath } from '../src/remote-project.mjs';

export const bridgeVersion = 1;
const rendererOrigin = 'app://renderer';
const authProtocol = 'xtools.bearer.';
const requestLimit = 24 * 1024 * 1024;
const uploadLimit = 104 * 1024 * 1024;
const providerRefresh = '/providers:refresh';
const harmlessReads = new Set(['/meta', '/healthz', '/auth', '/models', '/providers', '/oauth/region',
  '/oauth/usage', '/config', '/workspaces', '/sessions', '/fs:home', '/fs:browse', '/fs:list', '/fs:stat',
  '/fs:search', '/fs:suggest', '/fs:git_status', '/fs:pull_request', '/fs:diff']);

export function bridgeDirectory(profile = homedir()) {
  return join(profile, '.kimi-code-xtools', 'remote');
}

// Select the wire protocol before the only write. Never retry a PUT as POST.
export function promptRoute(version, method, pathname, body) {
  const prompt = method === 'PUT' && promptSubmission(method, pathname);
  if (!prompt || !/^(?:kimi-code-desktop\/)?(?:1\.6\.1|1\.7\.0)$/.test(version)) return { method, pathname, body };
  let input;
  try { input = JSON.parse(body); } catch {}
  if (!['queue', 'steer'].includes(input?.delivery) || !Array.isArray(input.content) ||
      (input.prompt_id !== undefined && input.prompt_id !== prompt.promptId)) {
    throw new RemoteError('prompt-delivery-unsupported', 409);
  }
  const { delivery, ...fields } = input;
  return {
    method: 'POST', pathname: `/sessions/${prompt.sessionId}/${delivery === 'queue' ? 'prompts' : 'steer'}`,
    body: JSON.stringify({ ...fields, prompt_id: prompt.promptId }),
  };
}

function isAllowed(pathname, verb, search = '') {
  if (pathname === '/ws') return verb === 'UPGRADE';
  // Desktop refreshes the selected host's catalog with a parameterless POST.
  // Provider configuration, credentials and OAuth actions stay local.
  if (pathname === providerRefresh) return verb === 'POST' && !search;
  if (verb === 'PUT') return Boolean(promptSubmission(verb, pathname));
  if (/^\/sessions(?:[/:]|$)/.test(pathname)) return ['GET', 'POST', 'DELETE', 'PATCH'].includes(verb);
  if (verb === 'GET' && (harmlessReads.has(pathname) || /^\/workspaces\/[^/]+\/(?:git-branches|trust|skills)$/.test(pathname))) return true;
  if (verb === 'GET' && /^\/files\/[^/]+$/.test(pathname)) return true;
  if (verb === 'POST' && ['/files', '/search', '/fs:suggest', '/fs:mkdir', '/workspaces'].includes(pathname)) return true;
  if (verb === 'POST' && /^\/workspaces\/[^/]+\/trust$/.test(pathname)) return true;
  return verb === 'POST' && /^\/fs(?::|%3A)(?:list|stat|search|grep|git_status|pull_request|diff)(?:[:%]|$)/.test(pathname);
}

function same(left, right) {
  const a = Buffer.from(left ?? '');
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

export async function bodyOf(req, limit = requestLimit) {
  let length = 0;
  const chunks = [];
  for await (const data of req) {
    length += data.length;
    if (length > limit) throw new RemoteError('payload-too-large', 413);
    chunks.push(data);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

export function acceptRenderer(req, res, secret, allowPut) {
  if (req.headers.origin !== rendererOrigin) { json(res, 403, { error: 'invalid-origin' }); return false; }
  res.setHeader('access-control-allow-origin', rendererOrigin);
  res.setHeader('vary', 'Origin');
  if (req.method === 'OPTIONS') {
    res.setHeader('access-control-allow-headers', 'authorization,content-type,accept,range');
    res.setHeader('access-control-allow-methods', allowPut?.(req.url)
      ? 'GET,POST,PUT,DELETE,PATCH,OPTIONS' : 'GET,POST,DELETE,PATCH,OPTIONS');
    if (req.headers['access-control-request-private-network'] === 'true') res.setHeader('access-control-allow-private-network', 'true');
    res.writeHead(204).end();
    return false;
  }
  if (!same(req.headers.authorization, `Bearer ${secret}`)) { json(res, 401, { error: 'bridge-auth' }); return false; }
  return true;
}

export async function handleUpdateRequest(req, res, stateDir, build, updateWorker) {
  if (req.method === 'GET' && (req.url === '/updates' || req.url.startsWith('/updates?'))) {
    const loadedRepair = new URL(req.url, 'http://localhost').searchParams.get('repair');
    json(res, 200, await releaseStatus(stateDir, build, loadedRepair));
  } else if (req.method === 'POST' && ['/updates/check', '/updates/install', '/updates/rollback'].includes(req.url)) {
    const current = await releaseStatus(stateDir, build);
    const mode = req.url.slice('/updates/'.length);
    let tag;
    if (mode !== 'check') {
      try { tag = JSON.parse((await bodyOf(req, 1024))?.toString() ?? '{}')?.tag; } catch {}
    }
    if (!current.configured) json(res, 409, { error: 'update-unconfigured' });
    else if ((mode === 'rollback' && (!current.rollbackTag || tag !== current.rollbackTag)) ||
        (tag !== undefined && (!releaseChannel(tag) || (mode === 'install' && releaseChannel(tag) !== current.channel)))) {
      json(res, 409, { error: 'update-target-changed' });
    }
    else {
      const worker = updateWorker(stateDir, tag ? [mode, tag] : [mode]);
      await new Promise((resolve, reject) => {
        worker.once('spawn', resolve);
        worker.once('error', reject);
      });
      json(res, 202, { phase: 'requested' });
    }
  } else if (req.method === 'POST' && ['/updates/automatic', '/updates/automatic-install'].includes(req.url)) {
    let enabled;
    try { enabled = JSON.parse((await bodyOf(req, 1024))?.toString() ?? '{}')?.enabled; } catch {}
    if (typeof enabled !== 'boolean') json(res, 400, { error: 'invalid-setting' });
    else {
      const preference = req.url === '/updates/automatic' ? 'enabled' : 'autoInstall';
      const saved = await setAutomaticUpdates(stateDir, enabled, preference);
      if (saved) json(res, 200, await releaseStatus(stateDir, build));
      else json(res, 409, { error: saved === false ? 'update-unconfigured' : 'update-settings-busy' });
    }
  } else if (req.method === 'POST' && req.url === '/updates/channel') {
    let channel;
    try { channel = JSON.parse((await bodyOf(req, 1024))?.toString())?.channel; } catch {}
    if (!updateChannels.includes(channel)) json(res, 400, { error: 'invalid-setting' });
    else if (await setUpdateChannel(stateDir, channel)) json(res, 200, await releaseStatus(stateDir, build));
    else json(res, 409, { error: 'update-settings-busy' });
  } else return false;
  return true;
}

export async function startRemoteBridge({
  directory = kimiDirectory(), stateDir = bridgeDirectory(), loadAccount = () => desktopAccount(directory, fetch, { canary: isCanaryProfile(stateDir) }),
  relay = new RelayConnection(directory), Socket = WebSocket, build, monitorUpdates = false, updateWorker = launchUpdateWorker,
  allowed = () => true, updates = true,
} = {}) {
  if (await isSafeMode(stateDir)) return null;
  const releaseLock = await acquireProcessLock(join(stateDir, 'bridge.pid'));
  if (!releaseLock) return null;
  const secret = randomBytes(32).toString('base64url');
  const endpointFile = join(stateDir, 'endpoint.json');
  const browserSockets = new Set();
  const projectWrites = new Set();
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: requestLimit });
  let cached;
  let inflight;
  let lastAccount;
  let rendererAt;
  let closing = false;
  let stopUpdates;
  let monitor;
  const lifetime = new AbortController();

  function closeStreams() {
    for (const socket of browserSockets) socket.close(4001, 'Account or device changed');
  }

  async function state(fresh = false) {
    if (closing || !allowed('remote.core')) throw new RemoteError('feature-disabled', 403);
    if (!fresh && cached && Date.now() - cached.at < 3_500) return cached;
    inflight ??= (async () => {
      let account;
      try {
        account = await loadAccount();
      } catch (error) {
        closeStreams();
        relay.clear();
        lastAccount = undefined;
        cached = undefined;
        throw error;
      }
      if (lastAccount && account.account !== lastAccount) {
        closeStreams();
        relay.clear();
      }
      lastAccount = account.account;
      const inventory = await relay.devices(account);
      if (closing || !allowed('remote.core')) {
        relay.clear();
        throw new RemoteError('feature-disabled', 403);
      }
      for (const socket of browserSockets) {
        if (!inventory.devices.some((entry) => entry.id === socket.device && entry.online)) socket.close(4002, 'Device offline');
      }
      cached = { account, inventory, at: Date.now() };
      return cached;
    })().finally(() => { inflight = undefined; });
    return inflight;
  }

  function parseRemote(path) {
    const url = new URL(path, 'http://localhost');
    const segments = url.pathname.match(/^\/rc\/([^/]+)\/([^/]+)(\/[^?#]*)$/);
    if (!segments || segments[3].split('/').some((entry) => entry === '..' || /%2f|%5c/i.test(entry))) {
      throw new RemoteError('invalid-route', 400);
    }
    return { account: decodeURIComponent(segments[1]), device: decodeURIComponent(segments[2]),
      pathname: segments[3], search: url.search };
  }

  async function authorizedDevice(target, fresh = false) {
    const current = await state(fresh);
    if (target.account !== current.account.account) throw new RemoteError('account-changed', 401);
    const found = current.inventory.devices.find((entry) => entry.id === target.device);
    if (!found) throw new RemoteError('permission-denied', 403);
    if (!found.online) throw new RemoteError('device-offline');
    return { account: current.account, version: found.version, platform: found.platform };
  }

  // Private to the control host. Do not add a general filesystem or command
  // endpoint to the renderer. The Parallel runner constructs every KAP path.
  async function parallelCall(target, path, body, method = body === undefined ? 'GET' : 'POST', signal) {
    const read = /^\/sessions\/session_[\w-]+\/fs:(git_status|diff|list|read)$/.test(path);
    const permitted = () => !closing && allowed('remote.sessions') && allowed('chat.parallel');
    const route = method === 'GET' ? ['/meta', '/models', '/workspaces', '/fs:home'].includes(path) ||
      /^\/sessions\/session_[\w-]+(?:\/agents\/main\/turns\?page_size=(?:2|32))?$/.test(path) :
      method === 'PUT' ? Boolean(promptSubmission(method, path)) :
      method === 'POST' && (read || path === '/sessions' || path === '/fs:mkdir' ||
        /^\/sessions\/session_[\w-]+\/(?:worktree:cancel|prompts\/[\w-]+:abort)$/.test(path));
    if (!route || !isAllowed(path.split('?')[0], method)) throw new RemoteError('invalid-route', 403);
    if (!permitted()) throw new RemoteError('feature-disabled', 403);
    const { account, version } = await authorizedDevice(target, method !== 'GET' && !read);
    if (!permitted()) throw new RemoteError('feature-disabled', 403);
    const wire = promptRoute(version, method, path, JSON.stringify(body));
    const response = await relay.request(account, relayPath(target.device, wire.pathname), {
      method: wire.method, body: wire.body, headers: { 'content-type': 'application/json' },
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(22000), ...(signal ? [signal] : [])]),
    });
    if (!permitted() || lastAccount !== account.account) throw new RemoteError('account-changed', 401);
    if (response.status === 403) throw new RemoteError('permission-denied', 403);
    if (response.status === 503 || response.status === 504) throw new RemoteError('remote-connection-lost');
    const envelope = await response.json();
    if (!permitted() || lastAccount !== account.account) throw new RemoteError('account-changed', 401);
    if ([40301, 40302].includes(envelope?.code)) throw new RemoteError('permission-denied', 403);
    if (!response.ok || envelope?.code !== 0 || envelope.data == null) throw new RemoteError('parallel-unavailable', 409);
    return envelope.data;
  }

  // Registration is not unique by root in KAP. Serialize the check and the
  // write across renderer windows, and never include the device's SSH hosts.
  async function writeProject(target, account, platform, body, signal) {
    const mkdir = target.pathname === '/fs:mkdir';
    let input;
    try { input = JSON.parse(body); } catch {}
    const root = mkdir ? projectFolder(input?.parent, input?.name) : projectPath(input?.root);
    if (!root || (/^win/i.test(platform) && !windowsPath(root)) ||
        (/^(linux|darwin|mac)/i.test(platform) && windowsPath(root)) ||
        Object.keys(input).length !== 2 || (!mkdir && (target.search ||
        typeof input.idempotency_key !== 'string' || !/^[\w-]{1,128}$/.test(input.idempotency_key)))) {
      throw new RemoteError('invalid-directory', 400);
    }
    const key = JSON.stringify([target.account, target.device, projectKey(root)]);
    if (projectWrites.has(key)) throw new RemoteError('project-busy', 409);
    projectWrites.add(key);
    try {
      const route = (path) => relayPath(target.device, path);
      const check = mkdir ? '/fs:browse?' + new URLSearchParams({ path: input.parent }) : '/workspaces';
      const response = await relay.request(account, route(check), { method: 'GET', signal });
      if (!response.ok) return response;
      const envelope = await response.json();
      if (lastAccount !== account.account) throw new RemoteError('account-changed', 401);
      if (!allowed('remote.core') || !allowed('remote.sessions') || !allowed('remote.sidebar')) {
        throw new RemoteError('feature-disabled', 403);
      }
      if (envelope.code !== 0) return Response.json(envelope);
      if (mkdir) {
        if (projectKey(envelope.data?.path) !== projectKey(input.parent)) throw new RemoteError('invalid-directory', 400);
      } else {
        const projects = envelope.data?.items;
        if (!Array.isArray(projects)) throw new RemoteError('remote-list-unavailable');
        const existing = projects.find((item) => !item.host_id && projectKey(item.root) === projectKey(root));
        if (existing) return Response.json({ code: 0, data: existing });
      }
      signal.throwIfAborted();
      return await relay.request(account, route(target.pathname), {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify(mkdir ? { path: root } : { root, idempotency_key: input.idempotency_key }),
      });
    } finally { projectWrites.delete(key); }
  }

  // Keep arbitrary host file reads out of the public proxy allowlist.
  async function projectFiles(target, input, signal) {
    const { account } = await authorizedDevice(target);
    const check = () => {
      signal.throwIfAborted();
      if (lastAccount !== account.account) throw new RemoteError('account-changed', 401);
      const feature = input?.action === 'exists' ? 'chat.project-files' : 'chat.draft-files';
      if (!allowed('remote.sessions') || !allowed(feature)) throw new RemoteError('feature-disabled', 403);
    };
    const kap = async (path, { body, raw } = {}) => {
      check();
      const response = await relay.request(account, relayPath(target.device, path), {
        method: body ? 'POST' : 'GET', signal, ...(body && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
      });
      check();
      if (raw) return response;
      const envelope = await response.json();
      if (!response.ok || envelope.code !== 0) throw new RemoteError('permission-denied', 403);
      return envelope.data;
    };
    const projects = await kap('/workspaces');
    const workspace = projects?.items?.find(item => item.id === input?.workspace_id && !item.host_id);
    if (!workspace || !input.workspace_id || !projectKey(workspace.root) ||
        projectKey(workspace.root) !== projectKey(input.root)) throw new RemoteError('invalid-directory', 403);
    const templates = input.templates === true && allowed('chat.env-templates');
    const data = await accessProjectFiles(kap, workspace.root, { ...input, templates }, signal);
    if (templates && !allowed('chat.env-templates')) throw new RemoteError('feature-disabled', 403);
    check();
    return data;
  }

  function allowPut(path) {
    try { return isAllowed(parseRemote(path).pathname, 'PUT'); }
    catch { return false; }
  }

  const server = createServer(async (req, res) => {
    if (!acceptRenderer(req, res, secret, allowPut)) return;
    const disconnect = new AbortController();
    res.once('close', () => { if (!res.writableEnded) disconnect.abort(); });
    try {
      if (req.url === '/health' && req.method === 'GET') return json(res, 200, {
        version: bridgeVersion, build, rendererAt, releaseUpdates: monitorUpdates,
      });
      if (updates && await handleUpdateRequest(req, res, stateDir, build, updateWorker)) return;
      if (req.url === '/shutdown' && req.method === 'POST') {
        json(res, 200, { stopping: true });
        res.once('finish', () => { void close(); });
        return;
      }
      if ((req.url === '/state' || req.url === '/state?refresh=1') && req.method === 'GET') {
        const current = await state(req.url.endsWith('refresh=1'));
        rendererAt = Date.now();
        return json(res, 200, { account: current.account.account, region: current.account.region,
          ...current.inventory, updatedAt: current.at });
      }
      const target = parseRemote(req.url);
      if (target.pathname === '/xtools/project-files' && req.method === 'POST' && !target.search) {
        const signal = AbortSignal.any([lifetime.signal, disconnect.signal, AbortSignal.timeout(12_000)]);
        const data = await projectFiles(target, JSON.parse(await bodyOf(req, 16384)), signal);
        return json(res, 200, { code: 0, data });
      }
      if (!isAllowed(target.pathname, req.method, target.search)) throw new RemoteError('operation-unsupported', 405);
      const project = req.method === 'POST' && (target.pathname === '/workspaces' ||
        (target.pathname === '/fs:mkdir' && target.search === '?xtools=project'));
      const standalone = target.pathname === '/fs:mkdir' && !project;
      if (!allowed('remote.sessions') ||
          (project && !allowed('remote.sidebar')) ||
          (standalone && (!allowed('chat.cli-import') || !allowed('remote.attachments'))) ||
          (/^\/files(?:\/|$)|\/media\//.test(target.pathname) && !allowed('remote.attachments')) ||
          ((target.pathname === '/search' || new URLSearchParams(target.search).has('query')) && !allowed('remote.search'))) {
        throw new RemoteError('feature-disabled', 403);
      }
      const { account, version, platform } = await authorizedDevice(target, req.method !== 'GET' && target.pathname !== '/search');
      const headers = {};
      for (const key of ['content-type', 'accept', 'range']) if (req.headers[key]) headers[key] = req.headers[key];
      const upload = target.pathname === '/files' && req.method === 'POST';
      if (upload && !/^multipart\/form-data\s*;/i.test(headers['content-type'] ?? '')) throw new RemoteError('invalid-attachment', 415);
      const size = upload ? req.headers['content-length'] : undefined;
      if (Number(size) > uploadLimit) throw new RemoteError('payload-too-large', 413);
      if (size !== undefined) headers['content-length'] = size;
      const signal = AbortSignal.any([lifetime.signal, disconnect.signal, AbortSignal.timeout(upload ? 30_000 : 25_000)]);
      const limit = target.pathname === providerRefresh ? 0 :
        project ? 16384 : standalone ? 8192 : upload ? uploadLimit : requestLimit;
      const request = size !== undefined ? { body: req, duplex: 'half' } : { body: await bodyOf(req, limit) };
      if (standalone) {
        let input;
        try { input = JSON.parse(request.body); } catch { throw new RemoteError('remote-import-directory', 400); }
        if (target.search || typeof input?.path !== 'string' || input.path.length > 4096 ||
            /[\u0000-\u001f\u007f]/.test(input.path)) throw new RemoteError('remote-import-directory', 400);
        const response = await relay.request(account, relayPath(target.device, '/fs:home'), { method: 'GET', signal });
        const envelope = await response.json();
        const root = response.ok && envelope.code === 0 && standaloneRoot(envelope.data?.home);
        if (!root || input.path !== root) throw new RemoteError('remote-import-directory', 403);
        if (lastAccount !== account.account) throw new RemoteError('account-changed', 401);
        if (!allowed('remote.sessions') || !allowed('chat.cli-import') || !allowed('remote.attachments')) {
          throw new RemoteError('feature-disabled', 403);
        }
        request.body = JSON.stringify({ path: root });
        headers['content-type'] = 'application/json';
      }
      const wire = promptRoute(version, req.method, target.pathname, request.body);
      const upstream = project ? await writeProject(target, account, platform, request.body, signal) : await relay.request(
        account, relayPath(target.device, wire.pathname + target.search), {
          ...request, method: wire.method, body: wire.body, headers, signal,
        });
      const responseHeaders = { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
        'cache-control': 'no-store', 'access-control-expose-headers': 'content-disposition,content-range,accept-ranges' };
      for (const name of ['content-disposition', 'content-range', 'accept-ranges']) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      res.writeHead(upstream.status, responseHeaders);
      if (upstream.body) for await (const chunk of upstream.body) res.write(chunk);
      res.end();
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error.kind === 'login-required') cached = undefined;
      const status = error.status ?? 503;
      return json(res, status, { error: error.kind ?? 'connection-lost' });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (req.headers.origin !== rendererOrigin || !same(req.headers['sec-websocket-protocol'], authProtocol + secret)) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
    void (async () => {
      const target = parseRemote(req.url);
      if (!allowed('remote.sessions') || !isAllowed(target.pathname, 'UPGRADE')) throw new RemoteError('invalid-route');
      const { account } = await authorizedDevice(target, true);
      const headers = await relay.headers(account);
      const url = new URL(relayPath(target.device, '/ws'), account.origin);
      url.protocol = 'wss:';
      const upstream = new Socket(url, { headers, origin: account.origin, handshakeTimeout: 10_000, maxPayload: requestLimit });
      upstream.on('error', () => {});
      upstream.once('open', () => {
        if (closing || !allowed('remote.sessions') || socket.destroyed || lastAccount !== account.account) return upstream.close();
        socketServer.handleUpgrade(req, socket, head, (client) => {
          client.device = target.device;
          browserSockets.add(client);
          client.on('error', () => {});
          client.on('message', (payload, binary) => {
            if (upstream.readyState === WebSocket.OPEN) upstream.send(payload, { binary });
          });
          upstream.on('message', (payload, binary) => {
            if (client.readyState === WebSocket.OPEN) client.send(payload, { binary });
          });
          upstream.once('close', () => client.close());
          client.once('close', () => { browserSockets.delete(client); upstream.close(); });
        });
      });
      upstream.once('unexpected-response', (_request, res) => {
        if (res.statusCode === 401 || res.statusCode === 302) { cached = undefined; relay.clear(); }
        res.resume();
        upstream.terminate();
        socket.destroy();
      });
      upstream.once('error', () => socket.destroy());
    })().catch(() => socket.destroy());
  });

  async function close() {
    if (closing) return;
    closing = true;
    try {
      lifetime.abort();
      stopUpdates?.();
      clearInterval(monitor);
      for (const socket of browserSockets) socket.terminate();
      socketServer.close();
      server.closeAllConnections();
      await new Promise((resolveClose) => server.close(resolveClose));
      relay.clear();
      await unlink(endpointFile).catch(() => {});
    } finally {
      await releaseLock();
    }
  }

  try {
    await new Promise((resolveReady, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolveReady);
    });
    const endpoint = { version: bridgeVersion, port: server.address().port, secret, pid: process.pid };
    await writeJson(endpointFile, endpoint);
    stopUpdates = monitorUpdates ? startReleaseMonitor(stateDir) : undefined;
    monitor = setInterval(() => {
      if (browserSockets.size) void state().catch(() => closeStreams());
      else if (cached) void desktopInstances(directory, isCanaryProfile(stateDir)).then((records) => {
        if (!records.length) { cached = undefined; lastAccount = undefined; relay.clear(); }
      });
    }, 5_000).unref();
    return { endpoint, close, closeStreams, parallelCall };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [stateDir, build] = process.argv.slice(2);
    const bridge = await startRemoteBridge({ stateDir, build, monitorUpdates: process.platform === 'win32' });
    if (bridge) for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void bridge.close(); });
  } catch {
    console.error('XTools Remote Control bridge could not start.');
    process.exitCode = 1;
  }
}
