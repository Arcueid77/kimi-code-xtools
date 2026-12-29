import { originalBody, originalPath, promptSubmission, remoteHost, remoteHostOrigin, remoteIdOrigin, tagRemote } from './remote-identity.mjs';
import { searchAcrossDevices } from './cross-device-search.mjs';
import { projectFailure, projectFolder, projectKey, projectPath } from './remote-project.mjs';
import { installRemoteSessionUrls, sessionIdAtPath, sessionPath } from './remote-session-url.mjs';
import { createScope } from './feature-manager.mjs';
import { createPatchManager } from './patch-manager.mjs';
import { createControlClient, createLocalClient, kapOrigin as getKapOrigin, nativeHeaders as getNativeHeaders } from './local-control.mjs';

const protocol = 'xtools.bearer.';
const api = '/api/v1';
const selectionKey = 'kimi-code-xtools.remote-selection';
const recordLimit = 96;

function result(data, status = 200, code = 0, message = '') {
  return new Response(JSON.stringify({ code, msg: message, data, request_id: 'xtools-remote' }), {
    status, headers: { 'content-type': 'application/json' },
  });
}

function failure(message, status = 503) {
  return result(null, status, 50301, message);
}

function socketOrigin(url) {
  return url.origin.replace(/^ws/, 'http');
}

function requestHint(path) {
  const url = new URL(path, 'http://local');
  if (url.pathname === '/workspaces') return 'workspaces';
  if (url.pathname === '/sessions') return url.searchParams.get('view') === 'by_workspace' ? '' : 'sessions';
  if (url.pathname === '/files' || url.pathname === '/uploads') return 'file';
  return '';
}

function fileContent(path, method) {
  return method === 'GET' && /^\/(?:files\/[^/?]+|sessions\/[^/]+\/media\/[^/?]+)(?:\?|$)/.test(path);
}

function fileRequest(path) {
  return /^\/(?:files(?:[/?]|$)|sessions\/[^/]+\/media\/)/.test(path);
}

export function nativeAccountDevices(data) {
  const account = new Set(['account', 'account_device', 'kimi_account', 'remote_control', 'rc']);
  if (data?.capabilities?.account_devices === true) return true;
  return Array.isArray(data?.hosts) && data.hosts.some((host) => host && !remoteHostOrigin(host.id) &&
    ([host.kind, host.source, host.transport, host.type, host.backend?.kind, host.backend?.type, host.connection?.type]
      .some((value) => typeof value === 'string' && account.has(value.toLowerCase().replaceAll('-', '_'))) ||
      (typeof host.account_device_id === 'string' && Boolean(host.account_device_id))));
}

function keyOf(query) {
  const copy = new URLSearchParams(query);
  copy.delete('page_token');
  copy.delete('page');
  return copy.toString();
}

function dateOf(record) {
  const value = record.sessions?.[0]?.updated_at ?? record.updated_at ?? record.last_opened_at;
  return typeof value === 'number' ? value : Date.parse(value) || 0;
}

function combineRecords(oldItems, newItems, key = 'id') {
  const index = new Map(oldItems.map((item) => [item[key], item]));
  for (const item of newItems) index.set(item[key], { ...index.get(item[key]), ...item });
  return [...index.values()];
}

export function createRemoteAdapter(window, {
  language = () => 'en',
  patches = createPatchManager(window), observeFrame = () => {}, onChange = () => {},
  onCapability = () => {}, onStatus = () => {}, onSessionsClosed = () => {}, legacy = false, portable = false, canary = false,
} = {}) {
  const nativeFetch = patches.fetch;
  const transport = createLocalClient(window, nativeFetch, 'endpoint.json', portable, canary);
  const control = createControlClient(window, nativeFetch, () => core && transport, portable, canary);
  const localSockets = new Set();
  const connections = new Map();
  const unavailable = new Map();
  const healthChecks = new Map();
  let publishedHosts;
  const pages = new Map();
  const snapshots = new Map();
  const refreshed = new Map();
  let catalogRevision = 0;
  const failedLoads = new Set();
  const operations = new Map();
  const synthetic = new WeakSet();
  let localHosts = [];
  let core;
  let sessions;
  let attachments;
  let searchScope;
  let bridgeActive = false;
  let inventory;
  let pending;
  let status = 'idle';
  let lastCheck = 0;
  let sequence = 0;
  let capability = 'unknown';
  const kapOrigin = () => getKapOrigin(window);
  const nativeHeaders = () => getNativeHeaders(window);

  function selection(account = inventory?.account) {
    if (!account) return [];
    try {
      const value = JSON.parse(window.localStorage.getItem(`${selectionKey}.${account}`) ?? '[]');
      return Array.isArray(value) ? value : [];
    } catch { return []; }
  }

  function deviceViews() {
    if (!inventory || capability === 'superseded') return [];
    const selected = new Set(selection());
    const devices = new Map(inventory.devices.map((device) => [device.id, device]));
    return [...new Set([...devices.keys(), ...selected])].map((id) => {
      const device = devices.get(id);
      const hostId = remoteHost(inventory.account, id);
      const lastStatus = device ? (device.online ? 'online' : 'offline') : 'unknown';
      const disconnected = status !== 'ready' || unavailable.has(hostId);
      return {
        id, hostId, name: device?.name ?? id, listed: Boolean(device), selected: selected.has(id),
        status: disconnected ? 'disconnected' : lastStatus,
        lastStatus: disconnected && device ? lastStatus : undefined,
        version: device?.version, platform: device?.platform,
        load: refreshed.has(hostId) ? 'loading' : failedLoads.has(hostId) ? 'failed' : snapshots.has(hostId) ? 'loaded' : 'idle',
      };
    });
  }

  function remoteKinds(devices = deviceViews()) {
    return devices.filter((device) => device.selected).map((device) => ({
      id: device.hostId, name: device.name, host: 'Remote Control', enabled: true,
      status: device.status === 'online' ? 'ready' : 'disconnected',
      remote_version: device.version, remote_platform: device.platform,
    }));
  }

  function emit(socket, payload) {
    const event = new window.MessageEvent('message', { data: JSON.stringify(payload) });
    synthetic.add(event);
    socket.dispatchEvent(event);
  }

  function report() {
    const remote = sessions ? remoteKinds() : [];
    const ready = new Set(remote.filter(host => host.status === 'ready').map(host => host.id));
    // An old list response must not win a race with a reconnect.
    for (const host of refreshed.keys()) if (!ready.has(host)) refreshed.delete(host);
    // Desktop synchronizes event streams on every snapshot. Only publish
    // changes here. Native SSH changes arrive on their own socket.
    const signature = JSON.stringify(remote);
    if (signature !== publishedHosts) {
      publishedHosts = signature;
      const hosts = [...localHosts, ...remote];
      for (const socket of localSockets) if (socket.readyState === 1) emit(socket, { type: 'event.host.changed', hosts });
    }
    for (const [socket, host] of connections) if (!ready.has(host)) {
      connections.delete(socket);
      if (socket.readyState < 2) socket.close();
    }
    onChange();
  }

  function closeRemoteView() {
    const current = new URL(window.location.href);
    if (!remoteIdOrigin(sessionIdAtPath(current.pathname))) return;
    current.pathname = '/';
    current.hash = '';
    window.history.replaceState(null, '', current);
    window.dispatchEvent(new window.PopStateEvent('popstate'));
  }

  function clearRemote(leave = false) {
    for (const socket of connections.keys()) socket.close();
    connections.clear();
    unavailable.clear();
    healthChecks.clear();
    snapshots.clear();
    refreshed.clear();
    failedLoads.clear();
    operations.clear();
    pages.clear();
    if (leave) closeRemoteView();
  }

  function checkHosts(data) {
    const next = nativeAccountDevices(data) ? 'superseded' : Array.isArray(data?.hosts) ? 'supported' : 'unsupported';
    if (Array.isArray(data?.hosts)) localHosts = data.hosts;
    if (capability !== next) {
      capability = next;
      onCapability(next);
    }
    return next === 'supported';
  }

  function setStatus(next) {
    if (status === next) return;
    status = next;
    onStatus(next);
  }

  async function bridge(path, init = {}) {
    if (!core || capability === 'superseded') throw new Error('bridge-unavailable');
    const signal = init.signal ? AbortSignal.any([core.signal, init.signal]) : core.signal;
    return transport.request(path, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
  }

  function hostFailure(host) {
    const device = deviceViews().find(item => item.hostId === host && item.selected);
    if (!device) return 'device-not-selected';
    if (device.status === 'online') return;
    return device.status === 'offline' ? 'device-offline' : 'remote-connection-lost';
  }

  // A failure of SSH-style metadata or account lookup alone doesn't mean
  // that the RC session stream is down. Check liveness before closing it.
  function reachable(host) {
    if (healthChecks.has(host)) return healthChecks.get(host);
    const signal = AbortSignal.any([sessions.signal, AbortSignal.timeout(4_000)]);
    const check = bridge(brokerPath(host, '/healthz'), { signal }).then(async response => {
      const health = await response.json();
      return response.ok && health.code === 0 && health.data?.ok === true;
    }).catch(() => false).finally(() => {
      if (healthChecks.get(host) === check) healthChecks.delete(host);
    });
    healthChecks.set(host, check);
    return check;
  }

  async function lostProbe(host) {
    const owner = sessions;
    const devices = inventory;
    if (!owner || hostFailure(host) || await reachable(host)) return;
    if (sessions !== owner || devices !== inventory || hostFailure(host)) return;
    unavailable.set(host, { delay: 12_000, next: Date.now() + 12_000 });
    report();
  }

  async function recoverDevices(force) {
    await Promise.all([...unavailable].map(async ([host, retry]) => {
      const device = deviceViews().find(item => item.hostId === host && item.selected);
      if (device?.lastStatus !== 'online') { unavailable.delete(host); return; }
      if (!force && Date.now() < retry.next) return;
      if (await reachable(host)) {
        if (unavailable.get(host) === retry) unavailable.delete(host);
        return;
      }
      retry.delay = Math.min(retry.delay * 2, 120_000);
      retry.next = Date.now() + retry.delay;
    }));
  }

  async function refresh(force = false) {
    const scope = core;
    if (!scope || capability === 'superseded') return;
    if (!force && Date.now() - lastCheck < 8_000) return;
    if (pending) return pending;
    const request = (async () => {
      lastCheck = Date.now();
      const priorOnline = new Set(eligible().map((host) => host.id));
      try {
        if (!legacy && capability !== 'supported') {
          const native = await nativeFetch(kapOrigin() + api + '/hosts', {
            headers: nativeHeaders(), signal: AbortSignal.any([scope.signal, AbortSignal.timeout(1800)]),
          });
          if (native.status === 404 || native.status === 405) checkHosts(null);
          if (!native.ok || !checkHosts((await native.json()).data)) return;
        }
        if (!legacy && !bridgeActive) {
          const result = await control.activate();
          if (core !== scope || capability === 'superseded') return;
          if (!result.remoteActive) throw new Error('bridge-unavailable');
          bridgeActive = true;
        }
        const response = await bridge(force ? '/state?refresh=1' : '/state');
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error ?? 'connection-lost');
        if (core !== scope || capability === 'superseded') return;
        if (!payload.account || !Array.isArray(payload.devices)) throw new Error('version-unsupported');
        if (inventory && payload.account !== inventory.account) clearRemote(true);
        inventory = payload;
        if (force) catalogRevision++;
        window.localStorage.setItem(`${selectionKey}.active-account`, payload.account);
        setStatus('ready');
        if (sessions) {
          if (unavailable.size) await recoverDevices(force);
          if (core !== scope || !sessions) return;
          for (const host of eligible()) {
            if (!priorOnline.has(host.id) || (force && failedLoads.has(host.id))) void load(host.id).catch(() => {});
          }
        }
      } catch (error) {
        if (core !== scope) return;
        setStatus(['bridge-unavailable', 'desktop-unavailable', 'login-required', 'permission-denied', 'version-unsupported',
          'relay-unavailable'].includes(error.message) ? error.message : 'connection-lost');
        if (status === 'login-required') { clearRemote(true); inventory = undefined; }
        if (status === 'bridge-unavailable' || error.name === 'TypeError' || error.name === 'TimeoutError') {
          bridgeActive = false;
          transport.clear();
        }
      }
      report();
    })().finally(() => {
      if (pending !== request) return;
      pending = undefined;
      onChange();
    });
    pending = request;
    onChange();
    return pending;
  }

  function brokerPath(host, path) {
    const target = remoteHostOrigin(host);
    if (!target || target.account !== inventory?.account || !selection().includes(target.device)) throw new Error('device-not-selected');
    return `/rc/${encodeURIComponent(target.account)}/${encodeURIComponent(target.device)}${originalPath(path, host)}`;
  }

  async function proxy(host, path, request) {
    let operation;
    let deviceList;
    const scope = sessions;
    const probe = request.method === 'GET' && (path === '/auth' || path === '/meta');
    if (!scope || capability === 'superseded' || (fileRequest(path) && !attachments)) return failure('feature-disabled', 403);
    const signal = AbortSignal.any([request.signal, scope.signal,
      ...(fileRequest(path) && attachments ? [attachments.signal] : [])]);
    try {
      if (!inventory) await refresh(true);
      const blocked = hostFailure(host);
      if (blocked) return failure(blocked);
      deviceList = inventory;
      const target = brokerPath(host, path);
      const method = request.method;
      const type = request.headers.get('content-type');
      const headers = type ? { 'content-type': type } : {};
      const range = request.headers.get('range');
      if (range && method === 'GET') headers.range = range;
      let body = method === 'GET' || method === 'HEAD' ? undefined : await request.arrayBuffer();
      if (body?.byteLength && type?.includes('application/json')) {
        body = JSON.stringify(originalBody(JSON.parse(new TextDecoder().decode(body)), host, Boolean(attachments)));
      }
      if (signal.aborted || scope !== sessions || hostFailure(host)) return failure('remote-connection-lost');
      operation = operationKey(host, path, method, body);
      if (operation && operations.has(operation.key)) return confirmPrompt(host, operation);
      if (operation) {
        operations.set(operation.key, Date.now());
        if (operations.size > recordLimit) operations.delete(operations.keys().next().value);
      }
      const response = await bridge(target, { method, headers, body, signal });
      if (scope !== sessions) return failure('feature-disabled', 403);
      if (remoteHostOrigin(host)?.account !== inventory?.account) return failure('account-changed');
      if (response.ok && fileContent(path, method)) return response;
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('json')) {
        if (probe && response.status >= 500 && !signal.aborted && deviceList === inventory) await lostProbe(host);
        if (operation && (response.ok || response.status >= 500)) return confirmPrompt(host, operation);
        if (operation) operations.delete(operation.key);
        return response.status === 401 ? failure('Remote Control sign-in expired.') : response;
      }
      const envelope = await response.json();
      // The bridge rejects an offline device before forwarding a write. Only
      // an ambiguous failure warrants a read of the owning device's queue.
      if (operation && response.status >= 500 && envelope.error !== 'device-offline') return confirmPrompt(host, operation);
      if (operation) operations.delete(operation.key);
      if (scope === sessions && deviceList === inventory && envelope.error === 'device-offline') {
        const id = remoteHostOrigin(host).device;
        inventory = { ...inventory, devices: inventory.devices.map(d => d.id === id ? { ...d, online: false } : d) };
        unavailable.delete(host);
        report();
      } else if (probe && response.status >= 500 && !signal.aborted && deviceList === inventory) await lostProbe(host);
      if (!response.ok && envelope.error) {
        if (response.status === 401) void refresh(true);
        if (envelope.error === 'prompt-delivery-unsupported') return failure(language() === 'zh'
          ? '未发送。当前投递方式无法转给旧版远程主机，请升级远端 Kimi Code。'
          : 'Not sent. Update Kimi Code on the remote host to use this delivery mode.', 409);
        return failure(envelope.error, response.status === 403 ? 403 : 503);
      }
      // This device's own SSH workspaces are outside the scope of the RC host.
      if (path === '/workspaces') {
        if (envelope.data?.host_id) return failure('cross-device-id', 403);
        if (Array.isArray(envelope.data?.items)) envelope.data.items = envelope.data.items.filter((item) => !item.host_id);
      }
      const hint = path === '/workspaces' && method === 'POST' ? 'workspace' : requestHint(path);
      const data = tagRemote(envelope.data, host, hint, Boolean(attachments));
      return result(data, response.status === 401 ? 503 : response.status, envelope.code, envelope.msg);
    } catch (error) {
      // Throwing out of a fetch hook would forward the scoped URL to local KAP.
      if (signal.aborted) return failure('remote-request-cancelled', 499);
      if (probe && scope === sessions && deviceList === inventory) await lostProbe(host);
      if (operation && !signal.aborted) return confirmPrompt(host, operation);
      return failure(error.message === 'cross-device-id' ? 'cross-device-id' : 'remote-connection-lost');
    }
  }

  function operationKey(host, path, method, body) {
    const route = promptSubmission(method, path.split('?', 1)[0]);
    if (!route) return null;
    const id = route.promptId ?? (typeof body === 'string' && JSON.parse(body)?.prompt_id);
    if (typeof id !== 'string' || !id) return null;
    const list = originalPath(`/sessions/${route.sessionId}/prompts`, host);
    return { key: `${host}\0${list}\0${id}`, id, path: list };
  }

  async function confirmPrompt(host, operation) {
    try {
      if (hostFailure(host)) throw new Error('remote-connection-lost');
      const response = await bridge(brokerPath(host, operation.path));
      const { data, code } = await response.json();
      const active = data?.active?.prompt_id === operation.id;
      const item = active ? data.active : data?.queued?.find((entry) => entry.prompt_id === operation.id);
      if (response.ok && code === 0 && item && item.status !== 'failed') {
        return result({ prompt_id: operation.id, user_message_id: item.user_message_id,
          status: item.status ?? (active ? 'running' : 'queued') });
      }
    } catch {}
    return failure(language() === 'zh' ? '无法确认是否已送达。请先检查会话，再决定是否重试。' :
      'Remote send result is uncertain. Check the conversation before retrying.');
  }

  function requestTo(origin, path, source) {
    return new Request(origin + api + path, { headers: source.headers, signal: source.signal });
  }

  function remoteRequest(path) {
    return new Request(`${kapOrigin()}${api}${path}`);
  }

  function eligible() { return remoteKinds().filter((host) => host.status === 'ready'); }

  // A picker never follows the active chat or the default SSH host. Bind it
  // to one selection and one feature lifetime, including after awaited reads.
  function projectBrowser(host) {
    const scope = sessions;
    let directory;
    let attempt;
    function check(signal) {
      signal?.throwIfAborted();
      if (!scope || scope !== sessions || scope.signal.aborted) throw new Error('feature-disabled');
      if (remoteHostOrigin(host)?.account !== inventory?.account) throw new Error('account-changed');
      const device = deviceViews().find((item) => item.hostId === host && item.selected);
      if (!device) throw new Error('permission-denied');
      if (device.status !== 'online') throw new Error(device.status === 'offline' ? 'device-offline' : 'remote-unavailable');
    }

    async function request(path, body, signal) {
      check(signal);
      const response = await proxy(host, path, new Request(kapOrigin() + api + path, {
        signal, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: body ? { 'content-type': 'application/json' } : undefined,
      }));
      const envelope = await response.json().catch(() => null);
      check(signal);
      if (!response.ok || envelope?.code !== 0 || !envelope.data) {
        throw new Error(projectFailure(envelope?.code, response.status, envelope?.msg));
      }
      return envelope.data;
    }

    return {
      files(id, root, options, signal) {
        if (remoteIdOrigin(id)?.host !== host) throw new Error('invalid-directory');
        return request('/xtools/project-files', { ...options, root, workspace_id: id }, signal);
      },
      async browse(path, signal) {
        directory = undefined;
        const root = projectPath(path);
        if (path !== undefined && !root) throw new Error('invalid-directory');
        const data = await request(root ? '/fs:browse?' + new URLSearchParams({ path: root }) : '/fs:browse', null, signal);
        const current = projectPath(data.path);
        if (!current || (root && projectKey(current) !== projectKey(root)) || !Array.isArray(data.entries)) {
          throw new Error('invalid-directory');
        }
        directory = current;
        return {
          path: current, parent: projectPath(data.parent),
          entries: data.entries.filter((entry) => entry.is_dir && projectPath(entry.path)),
        };
      },
      async mkdir(parent, name, signal) {
        const child = projectFolder(parent, name);
        if (!child || parent !== directory) throw new Error('invalid-directory');
        const data = await request('/fs:mkdir?xtools=project', { parent, name }, signal);
        if (projectKey(data.path) !== projectKey(child)) throw new Error('invalid-directory');
        return child;
      },
      async add(root, signal) {
        if (!root || root !== directory) throw new Error('invalid-directory');
        if (attempt?.root !== root) attempt = { root, idempotency_key: crypto.randomUUID() };
        const project = await request('/workspaces', attempt, signal);
        if (remoteIdOrigin(project.id)?.host !== host || project.host_id !== host || projectKey(project.root) !== projectKey(root)) {
          throw new Error('invalid-project');
        }
        // Invalidate a pre-write load before publishing the scoped result.
        // The native feed re-lists projects, preserving normal session paging.
        refreshed.delete(host);
        const prior = snapshots.get(host);
        snapshots.set(host, {
          chats: [], ...prior, updatedAt: Date.now(),
          projects: [project, ...(prior?.projects ?? []).filter((item) => item.id !== project.id)],
        });
        catalogRevision++;
        onChange();
        if (!prior || failedLoads.has(host)) void load(host).catch(() => {});
        return project.id;
      },
    };
  }

  function importTargets() {
    if (!sessions || sessions.signal.aborted) return [];
    return eligible().map((host) => ({
      id: host.id, name: host.name, attachments: Boolean(attachments && !attachments.signal.aborted),
      projects: (snapshots.get(host.id)?.projects ?? []).filter((project) => remoteIdOrigin(project.id)?.host === host.id),
    }));
  }

  async function requestImport(host, path, { body, form, error = 'remote-import-unavailable' } = {}, signal, projectOnly = false) {
    const owner = importTargets().find((target) => target.id === host);
    const origin = kapOrigin();
    if (projectOnly && (form || !(path === '/workspaces' && !body ||
      path === '/sessions' && body?.workspace_id && remoteIdOrigin(body.workspace_id)?.host === host))) throw new Error('cross-device-id');
    if (!origin || !owner || (!projectOnly && !owner.attachments)) throw new Error('remote-import-unavailable');
    const request = new Request(origin + api + path, {
      method: body || form ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : undefined,
      body: form ?? (body ? JSON.stringify(body) : undefined), signal,
    });
    const response = await proxy(host, path, request);
    const envelope = await response.json().catch(() => null);
    if (!response.ok || envelope?.code !== 0 || !envelope.data) {
      throw Object.assign(new Error(error), { code: envelope?.code, status: response.status });
    }
    if (!importTargets().some((target) => target.id === host && (projectOnly || target.attachments))) throw new Error('remote-import-unavailable');
    return envelope.data;
  }

  async function requestAdvisor(host, path, { signal, body, method }) {
    const origin = kapOrigin();
    const owner = sessions;
    function check() {
      signal?.throwIfAborted();
      if (!origin || !owner || sessions !== owner || owner.signal.aborted ||
          !eligible().some(entry => entry.id === host)) throw new Error('remote-advisor-unavailable');
    }
    check();
    const route = path.split('/')[2]?.split(':')[0];
    if (!['/meta', '/models'].includes(path) && (!path.startsWith('/sessions/') || remoteIdOrigin(route)?.host !== host)) {
      throw new Error('cross-device-id');
    }
    const response = await proxy(host, path, new Request(origin + api + path, {
      signal, method: method ?? (body ? 'POST' : 'GET'),
      headers: body ? { 'content-type': 'application/json' } : undefined, body: body && JSON.stringify(body),
    }));
    const envelope = await response.json().catch(() => null);
    check();
    if (!response.ok || envelope?.code !== 0 || envelope.data === undefined) {
      throw Object.assign(new Error('remote-advisor-unavailable'), { code: envelope?.code });
    }
    return envelope.data;
  }

  async function readSessionData(path, signal, host, fresh = false) {
    const origin = kapOrigin();
    if (!origin) throw new Error('desktop-unavailable');
    const request = new Request(origin + api + path, { headers: host ? undefined : nativeHeaders(), signal,
      ...(fresh ? { cache: 'no-store' } : {}) });
    const response = await (host ? proxy(host, path, request) : nativeFetch(request));
    const { code, data } = await response.json();
    if (!response.ok || code !== 0 || !data) throw new Error('session-read-unavailable');
    return data;
  }

  async function attentionSessions(signal) {
    if (!inventory && core && sessions) await refresh();
    signal.throwIfAborted();
    const owner = sessions;
    const account = inventory?.account;
    const local = { id: null, name: null, status: 'ready' };
    const groups = await Promise.all([local, ...remoteKinds()].map(async (host) => {
      const group = { hostId: host.id, name: host.name, status: host.status };
      if (host.status !== 'ready') return group;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(6_000)]);
      const recent = '/sessions?archived=false&page_size=50';
      const results = await Promise.allSettled([recent, `${recent}&busy=true`].map((path) => readSessionData(path, deadline, host.id)));
      const pages = results.flatMap((entry) => entry.status === 'fulfilled' && Array.isArray(entry.value.items) ? [entry.value] : []);
      if (!pages.length) return { ...group, status: 'failed' };
      const records = new Map(pages.flatMap((page) => page.items.map((item) => [item.id, item])));
      const projects = new Map((snapshots.get(host.id)?.projects ?? []).map((project) => [project.id, project]));
      return { ...group, sessions: [...records.values()], projects,
        partial: pages.length < results.length || pages.some((page) => page.has_more) };
    }));
    if (owner !== sessions || account !== inventory?.account) return groups.filter((group) => !group.hostId);
    const selected = new Set(remoteKinds().map((host) => host.id));
    return groups.filter((group) => !group.hostId || selected.has(group.hostId));
  }

  function readTurnPage(id, cursor, signal, size = 50) {
    const query = new URLSearchParams({ page_size: String(size) });
    if (cursor !== undefined) query.set('before_ordinal', String(cursor));
    return readSessionData(`/sessions/${encodeURIComponent(id)}/agents/main/turns?${query}`, signal, remoteIdOrigin(id)?.host);
  }

  async function listConversations({ host, archived, query, cursor, signal, workspace }) {
    const params = new URLSearchParams({ archived: String(Boolean(archived)), page_size: '50' });
    if (workspace) {
      if ((remoteIdOrigin(workspace)?.host ?? null) !== (host ?? null)) throw new Error('cross-device-id');
      params.set('workspace_id', workspace);
    }
    if (query) params.set('query', query);
    if (cursor?.token) params.set('page_token', cursor.token);
    else if (cursor?.before) params.set('before_id', cursor.before);
    const device = host && deviceViews().find((device) => device.hostId === host && device.selected);
    if (host && !device) throw new Error('device-not-selected');
    if (device && device.status !== 'online') {
      const snapshot = snapshots.get(host);
      const items = (snapshot?.chats ?? []).filter((item) => Boolean(item.archived) === archived &&
        (!query || item.title?.toLowerCase().includes(query.toLowerCase())));
      return { items, device: device.name, cached: true };
    }
    const page = await readSessionData(`/sessions?${params}`, AbortSignal.any([signal, AbortSignal.timeout(8000)]), host);
    if (!Array.isArray(page.items)) throw new Error('session-list-unavailable');
    const token = page.next_page_token;
    const before = page.items.at(-1)?.id;
    const next = token && token !== cursor?.token ? { token } : before && before !== cursor?.before ? { before } : undefined;
    return { items: page.items, device: device?.name, next: page.has_more ? next : undefined };
  }

  function search(query, signal) {
    const origin = kapOrigin();
    if (!origin || !searchScope) return Promise.resolve({ items: [], sources: [] });
    function request(path, body, deadline, host) {
      const headers = host ? {} : nativeHeaders();
      if (body) headers['content-type'] = 'application/json';
      const queryRequest = new Request(origin + api + path, {
        method: body ? 'POST' : 'GET', headers, signal: deadline, body: body ? JSON.stringify(body) : undefined,
      });
      return host ? proxy(host, path, queryRequest) : nativeFetch(queryRequest);
    }
    return searchAcrossDevices(query, [
      { name: null, online: true, request },
      ...remoteKinds().map((host) => ({ name: host.name, online: host.status === 'ready',
        request: (path, body, deadline) => request(path, body, deadline, host.id) })),
    ], signal ? AbortSignal.any([signal, searchScope.signal]) : searchScope.signal);
  }

  async function mergeList(origin, url, request) {
    const owner = sessions;
    if (!owner) return nativeFetch(request);
    const workspaceKeys = url.searchParams.getAll('workspace_id');
    const includesHosts = url.searchParams.get('hosts') === 'include';
    const remoteKeys = workspaceKeys.map(remoteIdOrigin).filter(Boolean);
    if (!includesHosts && !remoteKeys.length) return nativeFetch(request);
    const hosts = eligible().filter((host) => !workspaceKeys.length || remoteKeys.some((key) => key.host === host.id));
    if (!hosts.length && !remoteKeys.length) return nativeFetch(request);
    // A native workspace page can use before_id without a merged page token.
    if (workspaceKeys.length === 1 && remoteKeys.length === 1 && hosts.length === 1) {
      return proxy(hosts[0].id, `/sessions${url.search}`, request);
    }
    const grouped = url.searchParams.get('view') === 'by_workspace';
    const array = grouped ? 'groups' : 'items';
    const limit = Math.max(1, Math.min(10000, Number(url.searchParams.get('page_size')) || 20));
    const signature = keyOf(url.searchParams);
    const token = url.searchParams.get('page_token');
    const continuation = token?.startsWith('xtools-page-') && pages.get(token);
    if (token?.startsWith('xtools-page-') && continuation?.signature !== signature) return failure('remote-page-expired', 409);
    const localKeys = workspaceKeys.filter((id) => !remoteIdOrigin(id));
    const sources = continuation?.sources.map((source) => ({ ...source, buffer: [...source.buffer] })) ?? [
      ...(!workspaceKeys.length || localKeys.length ? [{ host: null, keys: localKeys, next: token, buffer: [] }] : []),
      ...hosts.map((host) => ({ host: host.id, keys: workspaceKeys.filter((id) => remoteIdOrigin(id)?.host === host.id), next: null, buffer: [] })),
    ];
    const unavailable = [];
    const fill = async (source) => {
      if (source.done || source.buffer.length) return;
      const query = new URLSearchParams(url.searchParams);
      query.delete('workspace_id');
      query.delete('page_token');
      query.delete('page');
      if (source.next) query.set('page_token', source.next);
      for (const key of source.keys) query.append('workspace_id', key);
      const path = `/sessions?${query}`;
      const native = requestTo(origin, path, request);
      let response;
      let envelope;
      try {
        response = source.host ? await proxy(source.host, path, new Request(native, {
          signal: AbortSignal.any([native.signal, AbortSignal.timeout(1_700)]),
        })) : await nativeFetch(native);
        envelope = await response.json();
      } catch {
        if (!source.host) throw new Error('native-session-list');
        unavailable.push(source.host);
        source.done = true;
        return;
      }
      if (!response.ok || envelope.code !== 0 || !Array.isArray(envelope.data?.[array])) {
        if (!source.host) throw new Error('native-session-list');
        unavailable.push(source.host);
        source.done = true;
        return;
      }
      source.buffer = envelope.data[array];
      source.next = envelope.data.next_page_token;
      source.done = !envelope.data.has_more || !source.next || !source.buffer.length;
      unavailable.push(...(envelope.data.unavailable_hosts ?? []));
    };
    try {
      await Promise.all(sources.map(fill));
      if (owner !== sessions || owner.signal.aborted) return remoteKeys.length ? failure('feature-disabled', 403) : nativeFetch(request);
      const items = [];
      while (items.length < limit) {
        sources.sort((left, right) => dateOf(right.buffer[0] ?? {}) - dateOf(left.buffer[0] ?? {}));
        const source = sources[0];
        if (!source?.buffer.length) break;
        items.push(source.buffer.shift());
        if (items.length < limit) await fill(source);
      }
      if (owner !== sessions || owner.signal.aborted) return remoteKeys.length ? failure('feature-disabled', 403) : nativeFetch(request);
      const more = sources.some((source) => !source.done || source.buffer.length);
      const next = more ? `xtools-page-${++sequence}` : null;
      if (next) pages.set(next, { signature, sources });
      if (pages.size > recordLimit) pages.delete(pages.keys().next().value);
      return result({ [array]: items, has_more: more, next_page_token: next, unavailable_hosts: [...new Set(unavailable)] });
    } catch {
      return remoteKeys.length ? failure('session-list-unavailable') : nativeFetch(request);
    }
  }

  function remoteRoute(path) {
    const match = path.match(/^\/hosts\/([^/]+)\/proxy\/api\/v1(\/.*)$/);
    if (match && remoteHostOrigin(decodeURIComponent(match[1]))) return { host: decodeURIComponent(match[1]), path: match[2] };
    const key = path.split('/').map((part) => remoteIdOrigin(decodeURIComponent(part).split(':')[0])).find(Boolean);
    return key ? { host: key.host, path } : null;
  }

  function httpTarget(input, options) {
    const target = typeof input === 'string' || input instanceof URL ? input : input.url;
    let url;
    try { url = new URL(target, window.location.href); } catch { return null; }
    if (url.origin !== kapOrigin() || !url.pathname.startsWith(`${api}/`)) return null;
    const path = url.pathname.slice(api.length);
    return { url, path, remote: remoteRoute(path), method: (options?.method ?? input?.method ?? 'GET').toUpperCase() };
  }

  const sessionHttp = {
    feature: 'remote.sessions', name: 'remote-session-http',
    match(input, options) {
      const target = httpTarget(input, options);
      if (!sessions || sessions.signal.aborted || !target || capability === 'superseded') return false;
      const { path, remote, method } = target;
      return remote ? !fileRequest(remote.path) : method === 'GET' && (
        path === '/hosts' || (path === '/sessions' && inventory) || (path === '/workspaces' && remoteKinds().length)
      );
    },
    async handle(next, input, options) {
      const { url, path, remote } = httpTarget(input, options);
      const scope = sessions;
      if (remote) return proxy(remote.host, remote.path + url.search, new Request(input, options));
      if (path === '/sessions') return mergeList(url.origin, url, new Request(input, options));
      const response = await next();
      if (scope !== sessions) return response;
      const envelope = await response.clone().json().catch(() => null);
      if (!response.ok) return response;
      if (path === '/hosts') {
        if (!checkHosts(envelope?.data)) return response;
        const previousAccount = window.localStorage.getItem(`${selectionKey}.active-account`);
        if (!inventory && selection(previousAccount).length) {
          await Promise.race([refresh(true), new Promise((resolve) => setTimeout(resolve, 1_600))]);
        }
        if (scope !== sessions || capability !== 'supported') return response;
        return result({ ...envelope.data, hosts: [...localHosts, ...remoteKinds()] });
      }
      if (!Array.isArray(envelope?.data?.items)) return response;
      const extra = await Promise.all(remoteKinds().map(async (host) => {
        if (host.status !== 'ready') return [host.id, snapshots.get(host.id)?.projects ?? []];
        const before = snapshots.get(host.id);
        try {
          const request = new Request(remoteRequest('/workspaces'), { signal: AbortSignal.timeout(1_700) });
          const payload = await (await proxy(host.id, '/workspaces', request)).json();
          if (payload.code === 0 && Array.isArray(payload.data?.items)) {
            const current = snapshots.get(host.id);
            if (current && current !== before) return [host.id, current.projects];
            if (current) current.projects = payload.data.items;
            return [host.id, payload.data.items];
          }
        } catch {}
        return [host.id, snapshots.get(host.id)?.projects ?? []];
      }));
      const selected = new Set(remoteKinds().map((host) => host.id));
      const remoteProjects = extra.flatMap(([host, projects]) => selected.has(host) ? projects : []);
      return scope === sessions ? result({ ...envelope.data, items: [...envelope.data.items, ...remoteProjects] }) : response;
    },
  };

  const attachmentHttp = {
    feature: 'remote.attachments', name: 'remote-file-http', priority: 20,
    match(input, options) {
      const target = httpTarget(input, options);
      return attachments && !attachments.signal.aborted && target && (target.remote ? fileRequest(target.remote.path) :
        Boolean(promptSubmission(target.method, target.path)));
    },
    async handle(next, input, options) {
      const { url, remote } = httpTarget(input, options);
      const request = new Request(input, options);
      if (remote) return proxy(remote.host, remote.path + url.search, request);
      const body = await request.clone().json().catch(() => null);
      try { originalBody(body, undefined); } catch { return failure('cross-device-id', 400); }
      return next(request);
    },
  };

  const attachmentXhr = {
    feature: 'remote.attachments', name: 'remote-file-xhr',
    match(method, input) { return attachments && !attachments.signal.aborted && method === 'POST' && httpTarget(input)?.remote?.path === '/files'; },
    route(_method, input) {
      const connection = transport.current();
      const { host } = httpTarget(input).remote;
      if (!connection || hostFailure(host)) return { blocked: true };
      return {
        url: connection.url + brokerPath(host, '/files'),
        headers: { authorization: `Bearer ${connection.secret}` },
        header: (name) => ['accept', 'content-type'].includes(name.toLowerCase()),
        status: (status) => status === 401 ? 503 : status,
        response(body) {
          if (!body) return body;
          const envelope = JSON.parse(body);
          if (envelope.error) return JSON.stringify({ code: 50301, msg: envelope.error, data: null });
          if (remoteHostOrigin(host)?.account !== inventory?.account) {
            return JSON.stringify({ code: 50301, msg: 'account-changed', data: null });
          }
          return JSON.stringify({ ...envelope, data: tagRemote(envelope.data, host, 'file') });
        },
      };
    },
  };

  function updateSnapshot(host, frame) {
    const cached = snapshots.get(host);
    if (!cached) return;
    if (typeof frame.session?.id === 'string') {
      cached.chats = combineRecords(cached.chats, [frame.session]);
      onChange();
    } else if (typeof frame.workspace?.id === 'string') {
      cached.projects = combineRecords(cached.projects, [frame.workspace]);
      onChange();
    }
  }

  const sessionSockets = {
    feature: 'remote.sessions', name: 'remote-session-ws',
    match(target) {
      const url = new URL(target, window.location.href);
      return sessions && !sessions.signal.aborted && capability !== 'superseded' && socketOrigin(url) === kapOrigin() && url.pathname.startsWith(`${api}/`);
    },
    route(target) {
      const url = new URL(target, window.location.href);
      const remote = remoteRoute(url.pathname.slice(api.length));
      const connection = transport.current();
      if (!remote) return null;
      if (!connection || hostFailure(remote.host)) return { blocked: true };
      const destination = new URL(brokerPath(remote.host, remote.path + url.search), connection.url);
      destination.protocol = 'ws:';
      return { args: [destination.href, protocol + connection.secret], context: remote };
    },
    observe(socket, { scope, sent, owned, route }) {
      if (owned) {
        sent((data) => {
          if (!connections.has(socket)) return;
          try { return typeof data === 'string' ? JSON.stringify(originalBody(JSON.parse(data), route.host, Boolean(attachments))) : data; }
          catch { return undefined; }
        });
        connections.set(socket, route.host);
        scope.own(() => connections.delete(socket));
        scope.listen(socket, 'message', (event) => {
          if (synthetic.has(event) || typeof event.data !== 'string') return;
          event.stopImmediatePropagation();
          if (!connections.has(socket)) return;
          const data = tagRemote(JSON.parse(event.data), route.host, '', Boolean(attachments));
          if (data.type === 'event.host.changed') return;
          updateSnapshot(route.host, data);
          observeFrame(JSON.stringify(data));
          emit(socket, data);
        });
        return;
      }
      if (new URL(socket.url, window.location.href).pathname !== api + '/ws') return;
      sent((message) => {
        if (typeof message === 'string' && /xrc[._]/.test(message)) {
          const frame = JSON.parse(message);
          if (remoteIdOrigin(frame.session_id ?? frame.payload?.session_id)) return undefined;
        }
        return message;
      });
      localSockets.add(socket);
      scope.own(() => localSockets.delete(socket));
      scope.listen(socket, 'message', (event) => {
        if (synthetic.has(event) || typeof event.data !== 'string' || !event.data.includes('event.host.changed')) return;
        const data = JSON.parse(event.data);
        if (data.type !== 'event.host.changed' || !checkHosts({ hosts: data.hosts }) || !inventory) return;
        event.stopImmediatePropagation();
        emit(socket, { ...data, hosts: [...localHosts, ...remoteKinds()] });
      });
    },
  };

  async function load(host, more = false) {
    const scope = sessions;
    if (!scope || !eligible().some((item) => item.id === host)) return;
    if (refreshed.has(host)) return refreshed.get(host);
    const prior = snapshots.get(host);
    const token = more ? prior?.next : undefined;
    if (more && !token) return;
    const path = `/sessions?${new URLSearchParams({ archived: 'false', page_size: '50', ...(token ? { page_token: token } : {}) })}`;
    failedLoads.delete(host);
    const request = (async () => {
      try {
        const [projects, chats] = await Promise.all(['/workspaces', path].map(async (part) => {
          const response = await proxy(host, part, remoteRequest(part));
          const { code, data } = await response.json();
          if (!response.ok || code !== 0 || !Array.isArray(data?.items)) throw new Error('remote-list-unavailable');
          return data;
        }));
        if (sessions !== scope || refreshed.get(host) !== request) return;
        snapshots.set(host, { projects: projects.items, chats: more ? combineRecords(prior?.chats ?? [], chats.items) : chats.items,
          updatedAt: Date.now(), next: chats.next_page_token });
      } catch (error) {
        if (sessions === scope && refreshed.get(host) === request) failedLoads.add(host);
        throw error;
      }
    })().finally(() => {
      if (refreshed.get(host) !== request) return;
      refreshed.delete(host);
      onChange();
    });
    refreshed.set(host, request);
    onChange();
    return request;
  }

  function openSession(id, { replace = false } = {}) {
    if (remoteIdOrigin(id) && !sessions) return;
    const location = new URL(window.location.href);
    location.pathname = sessionPath(id);
    location.hash = '';
    if (replace) window.history.replaceState(window.history.state, '', location);
    else window.history.pushState(null, '', location);
    window.dispatchEvent(new window.PopStateEvent('popstate'));
  }

  return {
    control,
    describe() {
      const devices = deviceViews();
      return { status, inventory, devices, selection: selection(), checking: Boolean(pending), hosts: remoteKinds(devices), snapshots, capability, catalogRevision };
    },
    refresh,
    attentionSessions,
    readTurnPage,
    listConversations,
    projectBrowser,
    importTargets,
    requestImport,
    requestAdvisor,
    readQuota: (signal, host) => readSessionData('/oauth/usage', AbortSignal.any([signal, AbortSignal.timeout(6000)]), host, true),
    async readContinuation(id, signal) {
      const host = remoteIdOrigin(id)?.host;
      const path = '/sessions/' + encodeURIComponent(id);
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      const read = path => readSessionData(path, deadline, host, true);
      const [session, page, auth] = await Promise.all([read(path), read(path + '/agents/main/turns?page_size=1'), read('/auth')]);
      // Read the owning KAP queue last, including after a potential reset. A missing queue is never empty.
      const prompts = await read(path + '/prompts').catch(() => undefined);
      deadline.throwIfAborted();
      const turn = page?.turns?.length === 1 ? page.turns[0] : undefined;
      return { session, turn, auth, prompts };
    },
    releaseStatus: control.releaseStatus,
    checkForUpdate: control.checkForUpdate,
    setAutomaticUpdates: control.setAutomaticUpdates,
    startCore(scope, poll = true) {
      core = scope;
      lastCheck = 0;
      if (poll) {
        void refresh();
        scope.interval(window, () => refresh(), 12_000);
      }
      scope.own(() => {
        if (core !== scope) return;
        core = undefined;
        bridgeActive = false;
        pending = undefined;
        inventory = undefined;
        setStatus('idle');
        transport.clear();
        clearRemote();
        onChange();
      });
    },
    startSessions(scope) {
      sessions = scope;
      scope.own(installRemoteSessionUrls(window));
      scope.own(patches.registerFetch(sessionHttp));
      scope.own(patches.registerSocket(sessionSockets));
      scope.own(() => {
        if (sessions !== scope) return;
        sessions = undefined;
        unavailable.clear();
        healthChecks.clear();
        closeRemoteView();
        report();
        snapshots.clear();
        pages.clear();
        operations.clear();
        refreshed.clear();
        failedLoads.clear();
        onSessionsClosed();
      });
      report();
      for (const host of eligible()) void load(host.id).catch(() => {});
    },
    startAttachments(scope) {
      attachments = scope;
      scope.own(patches.registerFetch(attachmentHttp));
      scope.own(patches.registerXhr(attachmentXhr));
      scope.own(() => { if (attachments === scope) attachments = undefined; });
    },
    startSearch(scope) {
      searchScope = scope;
      scope.own(() => { if (searchScope === scope) searchScope = undefined; });
    },
    resetCapability() {
      capability = 'unknown';
      bridgeActive = false;
      if (core) void refresh(true);
    },
    select(device, enabled) {
      if (!sessions || !inventory || (enabled && !inventory.devices.some((entry) => entry.id === device))) return;
      const selected = new Set(selection());
      if (enabled) selected.add(device);
      else {
        selected.delete(device);
        const host = remoteHost(inventory.account, device);
        unavailable.delete(host);
        healthChecks.delete(host);
        snapshots.delete(host);
        refreshed.delete(host);
        failedLoads.delete(host);
        const current = new URL(window.location.href);
        if (remoteIdOrigin(sessionIdAtPath(current.pathname))?.host === host) closeRemoteView();
      }
      window.localStorage.setItem(`${selectionKey}.${inventory.account}`, JSON.stringify([...selected]));
      report();
    },
    load,
    search,
    openSession,
    async create(host, workspace) {
      const response = await proxy(host, '/sessions', new Request(`${kapOrigin()}${api}/sessions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspace_id: workspace }),
      }));
      const envelope = await response.json();
      if (!response.ok || envelope.code !== 0 || !envelope.data?.id) throw new Error(envelope.msg || 'remote-create-failed');
      openSession(envelope.data.id);
    },
  };
}

// The standalone adapter entry remains useful for isolated KAP transport fixtures.
export function installRemoteAdapter(window, options = {}) {
  const adapter = createRemoteAdapter(window, { ...options, legacy: true });
  const scopes = Array.from({ length: 4 }, () => createScope());
  adapter.startCore(scopes[0], false);
  adapter.startSessions(scopes[1]);
  adapter.startAttachments(scopes[2]);
  adapter.startSearch(scopes[3]);
  const dispose = async () => { for (const scope of [...scopes].reverse()) await scope.dispose(); };
  return { ...adapter, start: adapter.refresh, dispose };
}
