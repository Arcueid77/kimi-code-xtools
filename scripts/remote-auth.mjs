import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { windowsPowerShell } from './runtime-platform.mjs';

const globalSlot = createHash('sha256').update(JSON.stringify({
  oauthHost: 'https://auth.kimi.ai', baseUrl: 'https://api.kimi.ai/coding/v1',
})).digest('hex').slice(0, 16);
const regions = new Map([
  ['mainland-cn', { origin: 'https://code-rc.kimi.com', slot: 'kimi-code' }],
  ['global', { origin: 'https://code-rc.kimi.ai', slot: `kimi-code-env-${globalSlot}` }],
]);

export class RemoteError extends Error {
  constructor(kind, status = 503) {
    super(kind);
    this.kind = kind;
    this.status = status;
  }
}

export function kimiDirectory(env = process.env) {
  return env.KIMI_CODE_HOME || join(homedir(), '.kimi-code');
}

function isAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Stable and Canary share the native instance registry. host_version identifies
// the KAP engine, so it cannot select the owning Desktop distribution.
const images = new Map();
async function windowsDesktopImage(record) {
  const key = JSON.stringify([record.pid, record.server_id, record.started_at]);
  const hit = images.get(key);
  if (hit && hit.until > Date.now()) return hit.name;
  const { stdout } = await windowsPowerShell(
    '[Console]::Write((Get-Process -Id ([int]$env:XTOOLS_INSTANCE_PID)).ProcessName)',
    { env: { ...process.env, XTOOLS_INSTANCE_PID: String(record.pid) }, timeout: 4000 });
  if (images.size > 32) images.clear();
  images.set(key, { name: stdout, until: Date.now() + 30_000 });
  return stdout;
}

export async function selectDesktopInstances(records, canary, image = windowsDesktopImage) {
  const names = await Promise.all(records.map(record => image(record).catch(() => null)));
  return records.filter((_, i) => canary ? names[i] === 'Kimi Code Canary' :
    ['Kimi Code', 'Kimi Code Preview'].includes(names[i]));
}

export async function desktopInstances(directory, canary) {
  const folder = join(directory, 'server', 'instances');
  const names = await readdir(folder).catch(() => []);
  const records = await Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
    try {
      return JSON.parse(await readFile(join(folder, name), 'utf8'));
    } catch {
      return null;
    }
  }));
  const running = records.filter((record) => record?.product === 'kimi-code-desktop' &&
    ['127.0.0.1', 'localhost', '::1'].includes(record.host) && Number.isInteger(record.port) &&
    record.port > 0 && record.port < 65536 && isAlive(record.pid))
    .sort((left, right) => String(right.started_at).localeCompare(String(left.started_at)));
  return process.platform === 'win32' && typeof canary === 'boolean' ? selectDesktopInstances(running, canary) : running;
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function desktopAccount(directory, fetcher = fetch, { includeSpace = false, canary } = {}) {
  const [instances, secret, localDevice] = await Promise.all([
    desktopInstances(directory, canary), readFile(join(directory, 'server.token'), 'utf8').catch(() => ''),
    readFile(join(directory, 'device_id'), 'utf8').catch(() => ''),
  ]);
  if (!instances.length || !secret.trim()) throw new RemoteError('desktop-unavailable');
  for (const instance of instances) {
    const host = instance.host === '::1' ? '[::1]' : '127.0.0.1';
    const get = async (path) => {
      const response = await fetcher(`http://${host}:${instance.port}/api/v1/${path}`, {
        headers: { authorization: `Bearer ${secret.trim()}` }, redirect: 'error', signal: AbortSignal.timeout(5_000),
      });
      const envelope = await response.json();
      if (!response.ok || envelope.code !== 0) throw new RemoteError('desktop-unavailable');
      return envelope.data;
    };
    let data;
    try {
      data = await Promise.all([get('oauth/region'), get('oauth/userinfo'), get('remote-control')]);
    } catch {
      continue;
    }
    const [regionInfo, user, rc] = data;
    const region = regionInfo?.region;
    const profile = regions.get(region);
    if (!profile) throw new RemoteError('version-unsupported', 501);
    const accountId = user?.userInfo?.globalId || user?.userInfo?.userId;
    if (user?.kind !== 'ok' || !accountId) throw new RemoteError('login-required', 401);
    const workspace = includeSpace ? await get('oauth/workspaces').catch(() => null) : null;
    return {
      region, account: digest(`${region}\0${accountId}`).slice(0, 24), ownDevice: rc?.device_id || localDevice.trim(),
      ...(includeSpace ? { space: workspace?.workspaces?.find((item) => item.current)?.key } : {}),
      origin: profile.origin, slot: profile.slot,
    };
  }
  throw new RemoteError('desktop-unavailable');
}

export class RelayConnection {
  constructor(directory, fetcher = fetch) {
    this.directory = directory;
    this.fetch = fetcher;
  }

  clear() {
    this.login = undefined;
  }

  async headers(account) {
    const profile = regions.get(account.region);
    if (!profile || profile.origin !== account.origin || profile.slot !== account.slot) throw new RemoteError('permission-denied', 403);
    let credential;
    try {
      credential = JSON.parse(await readFile(join(this.directory, 'credentials', `${account.slot}.json`), 'utf8'));
    } catch {
      throw new RemoteError('login-required', 401);
    }
    if (!credential?.access_token || !credential?.refresh_token) throw new RemoteError('login-required', 401);
    const revision = digest(`${account.account}\0${credential.access_token}\0${credential.refresh_token}`);
    if (this.login?.revision !== revision) {
      const exchange = this.exchange(account.origin, credential);
      this.login = { revision, exchange };
      exchange.catch(() => { if (this.login?.exchange === exchange) this.clear(); });
    }
    return { cookie: await this.login.exchange };
  }

  async exchange(origin, { access_token, refresh_token, expires_in }) {
    const response = await this.fetch(`${origin}/auth/exchange`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
      body: JSON.stringify({ access_token, refresh_token, expires_in }), signal: AbortSignal.timeout(12_000),
    });
    if (response.status !== 204) {
      if (response.status === 401) throw new RemoteError('login-required', 401);
      if (response.status === 403) throw new RemoteError('permission-denied', 403);
      throw new RemoteError('relay-unavailable');
    }
    const cookie = response.headers.getSetCookie().map((value) => value.split(';', 1)[0]).filter(Boolean).join('; ');
    if (!cookie) throw new RemoteError('version-unsupported', 501);
    return cookie;
  }

  async request(account, path, init = {}) {
    const url = new URL(path, account.origin);
    if (url.origin !== account.origin) throw new RemoteError('invalid-route', 400);
    const send = async () => this.fetch(url, {
      ...init, headers: { ...init.headers, ...(await this.headers(account)) }, redirect: 'manual',
      signal: init.signal ?? AbortSignal.timeout(25_000),
    });
    let response = await send();
    if (response.status === 401 || (response.status >= 300 && response.status < 400)) {
      this.clear();
      if ((init.method ?? 'GET') === 'GET') response = await send();
      if (response.status === 401 || (response.status >= 300 && response.status < 400)) throw new RemoteError('login-required', 401);
    }
    return response;
  }

  async devices(account) {
    const response = await this.request(account, '/v1/remote/devices');
    if (!response.ok) throw new RemoteError(response.status === 403 ? 'permission-denied' : 'relay-unavailable', response.status);
    const payload = await response.json();
    if (!Array.isArray(payload.devices)) throw new RemoteError('version-unsupported', 501);
    return {
      devices: payload.devices.filter((device) => typeof device.device_id === 'string' && device.device_id !== account.ownDevice)
        .map((device) => ({
          id: device.device_id, name: device.alias || device.device_id, online: device.status === 'online',
          platform: device.platform, version: device.client_version,
        })),
      limit: payload.max_devices,
    };
  }
}

export function relayPath(device, path) {
  return `/devices/${encodeURIComponent(device)}/api/v1${path}`;
}
