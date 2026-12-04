import { originalBody, originalPath, remoteHost, remoteHostOrigin, remoteIdOrigin, tagRemote } from './remote-identity.mjs';
import { searchAcrossDevices } from './cross-device-search.mjs';
import { sessionIdAtPath, sessionPath } from './remote-session-url.mjs';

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

export function installRemoteAdapter(window, { observeFrame = () => {}, onChange = () => {} } = {}) {
  const nativeFetch = window.fetch.bind(window);
  const NativeSocket = window.WebSocket;
  const localSockets = new Set();
  const connections = new Set();
  const pages = new Map();
  const snapshots = new Map();
  const refreshed = new Map();
  const operations = new Map();
  const synthetic = new WeakSet();
  let localHosts = [];
  let connection;
  let inventory;
  let pending;
  let status = 'idle';
  let lastCheck = 0;
  let sequence = 0;
  let manifestUntil = 0;
  let timer;

  function kapOrigin() {
    try {
      const page = new URL(window.location.href);
      if (page.protocol !== 'app:' || page.hostname !== 'renderer') return null;
      const raw = page.searchParams.get('kimi_origin') ?? window.sessionStorage.getItem('kimi-desktop-server-origin');
      const url = raw && new URL(raw);
      return url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
        ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
    } catch {
      return null;
    }
  }

  function nativeHeaders() {
    try {
      const entry = JSON.parse(window.localStorage.getItem('kimi-web.server-credential') ?? 'null');
      if (entry?.version === 1 && entry.expiresAt > Date.now() && typeof entry.credential === 'string') {
        return { authorization: `Bearer ${entry.credential}` };
      }
    } catch {}
    return {};
  }

  function selection(account = inventory?.account) {
    if (!account) return [];
    try {
      const value = JSON.parse(window.localStorage.getItem(`${selectionKey}.${account}`) ?? '[]');
      return Array.isArray(value) ? value : [];
    } catch { return []; }
  }

  function remoteKinds() {
    if (!inventory) return [];
    const selected = selection().map((id) => inventory.devices.find((device) => device.id === id) ?? { id, name: id, online: false });
    return selected.map((device) => ({
      id: remoteHost(inventory.account, device.id), name: device.name, host: 'Remote Control', enabled: true,
      status: device.online && status === 'ready' ? 'ready' : 'disconnected',
      remote_version: device.version, remote_platform: device.platform,
    }));
  }

  function emit(socket, payload) {
    const event = new window.MessageEvent('message', { data: JSON.stringify(payload) });
    synthetic.add(event);
    socket.dispatchEvent(event);
  }

  function report() {
    const hosts = [...localHosts, ...remoteKinds()];
    for (const socket of localSockets) if (socket.readyState === 1) emit(socket, { type: 'event.host.changed', hosts });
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
    for (const socket of connections) socket.close();
    snapshots.clear();
    refreshed.clear();
    operations.clear();
    pages.clear();
    if (leave) closeRemoteView();
  }

  async function manifest() {
    if (connection && Date.now() < manifestUntil) return connection;
    const origin = kapOrigin();
    if (!origin) throw new Error('desktop-unavailable');
    const params = { headers: nativeHeaders(), signal: AbortSignal.timeout(1_800) };
    const home = (await (await nativeFetch(`${origin}${api}/fs:home`, params)).json()).data?.home;
    if (typeof home !== 'string' || !home) throw new Error('desktop-unavailable');
    const filename = `${home.replace(/[\\/]+$/, '')}/.kimi-code-xtools/remote/endpoint.json`;
    const path = `${origin}${api}/fs:content?${new URLSearchParams({ path: filename })}`;
    const response = await nativeFetch(path, { ...params, cache: 'no-store' });
    if (!response.ok) throw new Error('bridge-unavailable');
    const config = await response.json();
    if (config.version !== 1 || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
        typeof config.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(config.secret)) throw new Error('version-unsupported');
    connection = { url: `http://127.0.0.1:${config.port}`, secret: config.secret };
    manifestUntil = Date.now() + 30_000;
    return connection;
  }

  async function bridge(path, init = {}) {
    const endpoint = await manifest();
    try {
      return await nativeFetch(endpoint.url + path, {
        ...init, cache: 'no-store', signal: init.signal ?? AbortSignal.timeout(12_000),
        headers: { ...init.headers, authorization: `Bearer ${endpoint.secret}` },
      });
    } catch (error) {
      manifestUntil = 0;
      throw error;
    }
  }

  async function refresh(force = false) {
    if (!force && Date.now() - lastCheck < 8_000) return;
    pending ??= (async () => {
      lastCheck = Date.now();
      const priorOnline = new Set(eligible().map((host) => host.id));
      try {
        const response = await bridge(force ? '/state?refresh=1' : '/state');
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error ?? 'connection-lost');
        if (!payload.account || !Array.isArray(payload.devices)) throw new Error('version-unsupported');
        if (inventory && payload.account !== inventory.account) clearRemote(true);
        inventory = payload;
        window.localStorage.setItem(`${selectionKey}.active-account`, payload.account);
        status = 'ready';
        for (const host of eligible()) if (!priorOnline.has(host.id)) void load(host.id).catch(() => {});
      } catch (error) {
        status = ['bridge-unavailable', 'desktop-unavailable', 'login-required', 'permission-denied', 'version-unsupported',
          'relay-unavailable'].includes(error.message) ? error.message : 'connection-lost';
        if (status === 'login-required') { clearRemote(true); inventory = undefined; }
      }
      report();
    })().finally(() => { pending = undefined; });
    return pending;
  }

  function brokerPath(host, path) {
    const target = remoteHostOrigin(host);
    if (!target || target.account !== inventory?.account || !selection().includes(target.device)) throw new Error('device-not-selected');
    return `/rc/${encodeURIComponent(target.account)}/${encodeURIComponent(target.device)}${originalPath(path, host)}`;
  }

  async function proxy(host, path, request) {
    let operation;
    try {
      if (!inventory) await refresh(true);
      const target = brokerPath(host, path);
      const method = request.method;
      const type = request.headers.get('content-type');
      const headers = type ? { 'content-type': type } : {};
      const range = request.headers.get('range');
      if (range && method === 'GET') headers.range = range;
      let body = method === 'GET' || method === 'HEAD' ? undefined : await request.arrayBuffer();
      if (body?.byteLength && type?.includes('application/json')) {
        body = JSON.stringify(originalBody(JSON.parse(new TextDecoder().decode(body)), host));
      }
      operation = operationKey(host, path, method, body);
      if (operation && operations.has(operation.key)) return confirmPrompt(host, operation);
      if (operation) operations.set(operation.key, Date.now());
      const response = await bridge(target, { method, headers, body, signal: request.signal });
      if (operation && response.status >= 500) return confirmPrompt(host, operation);
      if (operation) operations.delete(operation.key);
      if (remoteHostOrigin(host)?.account !== inventory?.account) return failure('account-changed');
      if (operations.size > recordLimit) operations.delete(operations.keys().next().value);
      if (response.ok && fileContent(path, method)) return response;
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('json')) return response.status === 401 ? failure('Remote Control sign-in expired.') : response;
      const envelope = await response.json();
      if (!response.ok && envelope.error) {
        if (response.status === 401) void refresh(true);
        return failure(envelope.error, response.status === 403 ? 403 : 503);
      }
      const data = tagRemote(envelope.data, host, requestHint(path));
      return result(data, response.status === 401 ? 503 : response.status, envelope.code, envelope.msg);
    } catch (error) {
      if (request.signal.aborted) throw error;
      if (operation) return confirmPrompt(host, operation);
      return failure(error.message === 'cross-device-id' ? 'cross-device-id' : 'remote-connection-lost');
    }
  }

  function operationKey(host, path, method, body) {
    if (method !== 'POST' || typeof body !== 'string' || !/\/(?:prompts|steer)(?:\?|$)/.test(path)) return null;
    const parsed = JSON.parse(body);
    const id = parsed.prompt_id;
    return id ? { key: `${host}\0${path}\0${id}`, id, path: path.replace(/\/(?:prompts|steer)(?:\?.*)?$/, '/prompts') } : null;
  }

  async function confirmPrompt(host, operation) {
    try {
      const response = await bridge(brokerPath(host, operation.path));
      const { data } = await response.json();
      const active = data?.active?.prompt_id === operation.id;
      const queued = Array.isArray(data?.queued) && data.queued.some((item) => item.prompt_id === operation.id);
      if (active || queued) return result({ prompt_id: operation.id, status: active ? 'running' : 'queued' });
    } catch {}
    return failure('Remote send result is uncertain. Check the conversation before retrying.');
  }

  function requestTo(origin, path, source) {
    return new Request(origin + api + path, { headers: source.headers, signal: source.signal });
  }

  function remoteRequest(path) {
    return new Request(`${kapOrigin()}${api}${path}`);
  }

  function eligible() { return remoteKinds().filter((host) => host.status === 'ready'); }

  function search(query, signal) {
    const origin = kapOrigin();
    if (!origin) return Promise.resolve({ items: [], sources: [] });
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
    ], signal);
  }

  async function mergeList(origin, url, request) {
    const workspaceKeys = url.searchParams.getAll('workspace_id');
    const includesHosts = url.searchParams.get('hosts') === 'include';
    const remoteKeys = workspaceKeys.map(remoteIdOrigin).filter(Boolean);
    if (!includesHosts && !remoteKeys.length) return nativeFetch(request);
    const hosts = eligible().filter((host) => !workspaceKeys.length || remoteKeys.some((key) => key.host === host.id));
    if (!hosts.length && !remoteKeys.length) return nativeFetch(request);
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
      const items = [];
      while (items.length < limit) {
        sources.sort((left, right) => dateOf(right.buffer[0] ?? {}) - dateOf(left.buffer[0] ?? {}));
        const source = sources[0];
        if (!source?.buffer.length) break;
        items.push(source.buffer.shift());
        if (items.length < limit) await fill(source);
      }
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

  window.fetch = async (input, options) => {
    const target = typeof input === 'string' || input instanceof URL ? input : input.url;
    let url;
    try { url = new URL(target, window.location.href); } catch { return nativeFetch(input, options); }
    if (url.origin !== kapOrigin() || !url.pathname.startsWith(`${api}/`)) return nativeFetch(input, options);
    const path = url.pathname.slice(api.length);
    const remote = remoteRoute(path);
    if (remote) return proxy(remote.host, remote.path + url.search, new Request(input, options));
    const method = options?.method ?? input?.method ?? 'GET';
    if (method === 'GET' && path === '/sessions' && inventory) return mergeList(url.origin, url, new Request(input, options));
    if (method === 'GET' && path === '/hosts') {
      const response = await nativeFetch(input, options);
      const envelope = await response.clone().json().catch(() => null);
      if (!response.ok || !Array.isArray(envelope?.data?.hosts)) return response;
      const previousAccount = window.localStorage.getItem(`${selectionKey}.active-account`);
      if (!inventory && selection(previousAccount).length) {
        await Promise.race([refresh(), new Promise((resolve) => setTimeout(resolve, 1_600))]);
      }
      localHosts = envelope.data.hosts;
      return result({ ...envelope.data, hosts: [...localHosts, ...remoteKinds()] });
    }
    if (method === 'GET' && path === '/workspaces' && eligible().length) {
      const response = await nativeFetch(input, options);
      const envelope = await response.clone().json().catch(() => null);
      if (!response.ok || !Array.isArray(envelope?.data?.items)) return response;
      const remote = await Promise.all(eligible().map(async (host) => {
        try {
          const request = new Request(remoteRequest('/workspaces'), { signal: AbortSignal.timeout(1_700) });
          const payload = await (await proxy(host.id, '/workspaces', request)).json();
          if (Array.isArray(payload.data?.items)) return payload.data.items;
        } catch {}
        return snapshots.get(host.id)?.projects ?? [];
      }));
      return result({ ...envelope.data, items: [...envelope.data.items, ...remote.flat()] });
    }
    if (method === 'POST' && /^\/sessions\/[^/]+\/(?:prompts|steer)$/.test(path)) {
      const request = new Request(input, options);
      const body = await request.clone().json().catch(() => null);
      try { originalBody(body, undefined); } catch { return failure('cross-device-id', 400); }
      return nativeFetch(request);
    }
    return nativeFetch(input, options);
  };

  const NativeUpload = window.XMLHttpRequest;
  if (NativeUpload) window.XMLHttpRequest = class extends NativeUpload {
    #host;

    open(method, input, ...args) {
      this.#host = undefined;
      const url = new URL(input, window.location.href);
      if (method === 'POST' && url.origin === kapOrigin() && url.pathname.startsWith(`${api}/`)) {
        const remote = remoteRoute(url.pathname.slice(api.length));
        if (remote?.path === '/files') {
          if (!connection) throw new Error('remote-bridge-unavailable');
          const destination = connection.url + brokerPath(remote.host, '/files');
          super.open(method, destination, ...args);
          super.setRequestHeader('authorization', `Bearer ${connection.secret}`);
          this.#host = remote.host;
          return;
        }
      }
      super.open(method, input, ...args);
    }

    setRequestHeader(name, value) {
      if (!this.#host || ['accept', 'content-type'].includes(name.toLowerCase())) super.setRequestHeader(name, value);
    }

    get status() {
      return this.#host && super.status === 401 ? 503 : super.status;
    }

    get responseText() {
      const body = super.responseText;
      if (!this.#host || this.readyState !== 4 || !body) return body;
      try {
        const envelope = JSON.parse(body);
        if (envelope.error) return JSON.stringify({ code: 50301, msg: envelope.error, data: null });
        if (remoteHostOrigin(this.#host)?.account !== inventory?.account) {
          return JSON.stringify({ code: 50301, msg: 'account-changed', data: null });
        }
        return JSON.stringify({ ...envelope, data: tagRemote(envelope.data, this.#host, 'file') });
      } catch { return body; }
    }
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

  if (NativeSocket) window.WebSocket = new Proxy(NativeSocket, {
    construct(target, args, type) {
      const url = new URL(args[0], window.location.href);
      if (socketOrigin(url) !== kapOrigin() || !url.pathname.startsWith(`${api}/`)) return Reflect.construct(target, args, type);
      const path = url.pathname.slice(api.length);
      const remote = remoteRoute(path);
      if (remote && connection) {
        const destination = new URL(brokerPath(remote.host, remote.path + url.search), connection.url);
        destination.protocol = 'ws:';
        const socket = Reflect.construct(target, [destination.href, protocol + connection.secret], type);
        const send = socket.send.bind(socket);
        socket.send = (data) => send(typeof data === 'string' ? JSON.stringify(originalBody(JSON.parse(data), remote.host)) : data);
        connections.add(socket);
        socket.addEventListener('close', () => connections.delete(socket), { once: true });
        socket.addEventListener('message', (event) => {
          if (synthetic.has(event) || typeof event.data !== 'string') return;
          try {
            const data = tagRemote(JSON.parse(event.data), remote.host);
            if (data.type === 'event.host.changed') { event.stopImmediatePropagation(); return; }
            event.stopImmediatePropagation();
            updateSnapshot(remote.host, data);
            observeFrame(JSON.stringify(data));
            emit(socket, data);
          } catch {}
        });
        return socket;
      }
      if (remote) throw new Error('remote-bridge-unavailable');
      const socket = Reflect.construct(target, args, type);
      if (path !== '/ws') return socket;
      const send = socket.send.bind(socket);
      socket.send = (message) => {
        if (typeof message === 'string' && message.includes('xrc.')) {
          try {
            const frame = JSON.parse(message);
            if (remoteIdOrigin(frame.session_id ?? frame.payload?.session_id)) return;
          } catch {}
        }
        send(message);
      };
      localSockets.add(socket);
      socket.addEventListener('close', () => localSockets.delete(socket), { once: true });
      socket.addEventListener('message', (event) => {
        if (synthetic.has(event) || typeof event.data !== 'string' || !event.data.includes('event.host.changed')) return;
        try {
          const data = JSON.parse(event.data);
          if (data.type !== 'event.host.changed' || !Array.isArray(data.hosts)) return;
          localHosts = data.hosts;
          if (!inventory) return;
          event.stopImmediatePropagation();
          emit(socket, { ...data, hosts: [...localHosts, ...remoteKinds()] });
        } catch {}
      });
      return socket;
    },
  });

  async function load(host, more = false) {
    if (refreshed.has(host)) return refreshed.get(host);
    const pending = (async () => {
      const prior = snapshots.get(host);
      const token = more ? prior?.next : undefined;
      if (more && !token) return;
      const path = `/sessions?${new URLSearchParams({ archived: 'false', page_size: '50', ...(token ? { page_token: token } : {}) })}`;
      try {
        const [projects, chats] = await Promise.all(['/workspaces', path].map(async (part) => {
          const response = await proxy(host, part, remoteRequest(part));
          if (!response.ok) throw new Error('remote-connection-lost');
          return (await response.json()).data;
        }));
        if (remoteHostOrigin(host)?.account !== inventory?.account) return;
        snapshots.set(host, { projects: projects.items ?? [], chats: more ? combineRecords(prior?.chats ?? [], chats.items) : chats.items,
          updatedAt: Date.now(), next: chats.next_page_token });
      } finally { onChange(); }
    })().finally(() => refreshed.delete(host));
    refreshed.set(host, pending);
    return pending;
  }

  function openSession(id) {
    const location = new URL(window.location.href);
    location.pathname = sessionPath(window, id);
    location.hash = '';
    window.history.pushState(null, '', location);
    window.dispatchEvent(new window.PopStateEvent('popstate'));
  }

  async function updates(path, init) {
    const response = await bridge(path, { signal: AbortSignal.timeout(3_000), ...init });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error ?? 'update-unavailable');
    return payload;
  }

  return {
    describe: () => ({ status, inventory, selection: selection(), hosts: remoteKinds(), snapshots }),
    refresh,
    releaseStatus: (loadedRepair) => updates(
      loadedRepair ? `/updates?${new URLSearchParams({ repair: loadedRepair })}` : '/updates',
    ),
    checkForUpdate: () => updates('/updates/check', { method: 'POST' }),
    setAutomaticUpdates: (enabled) => updates('/updates/automatic', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }),
    }),
    start() {
      if (timer) return;
      void refresh();
      timer = window.setInterval(() => { if (selection().length || status === 'ready') void refresh(); }, 12_000);
      window.addEventListener('pagehide', () => { window.clearInterval(timer); clearRemote(); }, { once: true });
    },
    select(device, enabled) {
      if (!inventory?.devices.some((entry) => entry.id === device)) return;
      const selected = new Set(selection());
      if (enabled) selected.add(device);
      else {
        selected.delete(device);
        const host = remoteHost(inventory.account, device);
        snapshots.delete(host);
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
