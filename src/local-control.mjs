export function kapOrigin(window) {
  try {
    const page = new URL(window.location.href);
    if (page.protocol !== 'app:' || page.hostname !== 'renderer') return null;
    const raw = page.searchParams.get('kimi_origin') ?? window.sessionStorage.getItem('kimi-desktop-server-origin');
    const url = raw && new URL(raw);
    return url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

export function nativeHeaders(window) {
  try {
    const entry = JSON.parse(window.localStorage.getItem('kimi-web.server-credential') ?? 'null');
    if (entry?.version === 1 && entry.expiresAt > Date.now() && typeof entry.credential === 'string') {
      return { authorization: `Bearer ${entry.credential}` };
    }
  } catch {}
  return {};
}

export async function localKap(window, fetch, path, { body, signal, timeout = 12_000, method, raw = false } = {}) {
  signal?.throwIfAborted();
  const origin = kapOrigin(window);
  if (!origin || !path.startsWith('/') || path.startsWith('//')) throw new Error('local-kap-unavailable');
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(origin + '/api/v1' + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'), redirect: 'error', cache: 'no-store',
    headers: { ...nativeHeaders(window), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (raw && path.startsWith('/fs:content?') && !body && !method) return response;
  const envelope = await response.json().catch(() => null);
  if (!response.ok || envelope?.code !== 0 || envelope.data === undefined) {
    const error = new Error('local-kap-unavailable');
    if (Number.isSafeInteger(envelope?.code) && envelope.code !== 0) error.code = envelope.code;
    throw error;
  }
  return envelope.data;
}

export const xtoolsDirectory = (portable, canary) => '.kimi-code-xtools' + (canary ? '/canary' : '') + (portable ? '/portable' : '');

export async function readSafetyMarker(window, fetch, portable = false, canary = false) {
  const origin = kapOrigin(window);
  if (!origin) return false;
  const params = { headers: nativeHeaders(window), signal: AbortSignal.timeout(1200), cache: 'no-store' };
  try {
    const home = (await (await fetch(origin + '/api/v1/fs:home', params)).json()).data?.home;
    if (typeof home !== 'string') return false;
    const path = `${home.replace(/[\\/]+$/, '')}/${xtoolsDirectory(portable, canary)}/disabled`;
    return (await fetch(`${origin}/api/v1/fs:content?${new URLSearchParams({ path })}`, params)).ok;
  } catch { return false; }
}

export function createLocalClient(window, fetch, filename, portable = false, canary = false) {
  let endpoint;
  let expires = 0;
  let request;
  let generation = 0;

  async function discover() {
    const origin = kapOrigin(window);
    if (!origin) throw new Error('desktop-unavailable');
    const params = { headers: nativeHeaders(window), signal: AbortSignal.timeout(1800), cache: 'no-store' };
    const home = (await (await fetch(origin + '/api/v1/fs:home', params)).json()).data?.home;
    if (typeof home !== 'string' || !home) throw new Error('desktop-unavailable');
    const file = `${home.replace(/[\\/]+$/, '')}/${xtoolsDirectory(portable, canary)}/remote/${filename}`;
    const response = await fetch(`${origin}/api/v1/fs:content?${new URLSearchParams({ path: file })}`, params);
    if (!response.ok) throw new Error('bridge-unavailable');
    const config = await response.json();
    if (config.version !== 1 || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
        typeof config.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(config.secret)) throw new Error('version-unsupported');
    return { url: `http://127.0.0.1:${config.port}`, secret: config.secret };
  }

  async function manifest() {
    if (endpoint && Date.now() < expires) return endpoint;
    if (request) return request;
    const epoch = generation;
    request = discover().then((value) => {
      if (generation !== epoch) throw new Error('bridge-unavailable');
      endpoint = value;
      expires = Date.now() + 30_000;
      return value;
    }).finally(() => { if (epoch === generation) request = undefined; });
    return request;
  }

  return {
    manifest,
    current: () => endpoint,
    clear() {
      generation += 1;
      endpoint = undefined;
      expires = 0;
      request = undefined;
    },
    async request(path, init = {}) {
      const value = await manifest();
      try {
        const response = await fetch(value.url + path, {
          ...init, cache: 'no-store', signal: init.signal ?? AbortSignal.timeout(12_000),
          headers: { ...init.headers, authorization: `Bearer ${value.secret}` },
        });
        if (response.status === 401 && endpoint === value) expires = 0;
        return response;
      } catch (error) {
        if (endpoint === value) expires = 0;
        throw error;
      }
    },
  };
}

export function createControlClient(window, fetch, legacy, portable = false, canary = false) {
  const client = createLocalClient(window, fetch, 'control.json', portable, canary);
  const recovery = createLocalClient(window, fetch, 'recovery.json', portable, canary);
  async function query(path, body, fallback = false, signal, timeout = 12_000) {
    const init = body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    };
    if (signal) init.signal = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    else if (timeout !== 12_000) init.signal = AbortSignal.timeout(timeout);
    let response;
    try { response = await client.request(path, init); }
    catch (error) {
      if (!fallback || !legacy?.()) throw error;
      response = await legacy().request(path, init);
    }
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? 'control-unavailable');
    return value;
  }
  async function recover(path, method) {
    const response = await recovery.request(path, { method, signal: AbortSignal.timeout(method === 'POST' ? 12_000 : 2_500) });
    const result = await response.json();
    if (!response.ok || typeof result?.healthy !== 'boolean') throw new Error('recovery-unavailable');
    return result;
  }
  return {
    parallel: (input, signal) => query('/parallel', { ...input, port: Number(new URL(kapOrigin(window)).port) }, false, signal, 45000),
    settings: () => query('/features'),
    save: (settings) => query('/features', settings),
    activate: () => query('/features/remote', {}),
    report: (diagnostics) => query('/features/diagnostics', diagnostics),
    requestIdentity: () => query('/request-identity'),
    requestHistory: ({ account, space }, signal) => query(`/requests?${new URLSearchParams({ account, ...(space ? { space } : {}) })}`, undefined, false, signal),
    saveRequests: (records) => query('/requests', records),
    sessionTiming: (request, signal) => query('/session-timing?' + new URLSearchParams(request), undefined, false, signal, 3_000),
    listCliSessions: (filters, signal) => query('/cli-import/sessions?' + new URLSearchParams(filters), undefined, false, signal, 24_000),
    prepareCliImport: (selection, signal) => query('/cli-import/prepare', selection, false, signal, 24_000),
    orphanSessions: (selection, signal) => query('/cli-import/orphans', selection, false, signal, 24_000),
    openEditor: (input, signal) => query('/workflow/editor', input, false, signal),
    workflowStatus: (signal) => query('/workflow/status', undefined, false, signal),
    appearance: (kind, signal) => query('/workflow/' + kind, undefined, false, signal),
    workflowAction: (family, action, input, signal) => query('/workflow/' + family + '/' + action, input ?? {}, false, signal, 24_000),
    configRevision: (signal) => query('/config-revision', undefined, false, signal),
    inspectConfigRepair: (signal) => query('/config-repair/inspect', undefined, false, signal),
    applyConfigRepair: (signal, revision) => revision ? query('/config-repair/apply', { revision }, false, signal)
      : Promise.reject(new Error('config-preview-required')),
    safe: () => query('/features/safe', {}),
    desktopStartup: () => query('/desktop-startup'),
    setDesktopStartup: (enabled) => query('/desktop-startup', { enabled }),
    maintenanceStatus: () => recover('/recovery', 'GET'),
    async recoverMaintenance() {
      const status = await recover('/recover', 'POST');
      if (status.healthy) { client.clear(); legacy?.()?.clear(); }
      return status;
    },
    releaseStatus: (repair) => query(repair ? `/updates?${new URLSearchParams({ repair })}` : '/updates', undefined, true),
    checkForUpdate: () => query('/updates/check', {}, true),
    installUpdate: (tag) => query('/updates/install', { tag }, true),
    rollbackUpdate: (tag) => query('/updates/rollback', { tag }, true),
    setAutomaticUpdates: (enabled) => query('/updates/automatic', { enabled }, true),
    setAutomaticInstallation: (enabled) => query('/updates/automatic-install', { enabled }, true),
    setUpdateChannel: (channel) => query('/updates/channel', { channel }, true),
  };
}
