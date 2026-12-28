import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { desktopInstances, kimiDirectory } from './remote-auth.mjs';
import { isCanaryProfile, readJson, writeJson } from './update-state.mjs';
import { editorChoices, featureDefinitions, modes, normalizeSnippets, portableBookmarkAnchors, workflowOptions } from '../src/feature-config.mjs';

export class WorkflowError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const portableFeatures = new Set(featureDefinitions.filter(({ id, risk }) =>
  risk !== 'high' && id !== 'appearance.user-css' && !id.startsWith('remote.')).map(({ id }) => id));
const alias = /^[a-zA-Z][\w-]{0,63}$/;
const anchor = /^[\w.@:+/-]{1,180}$/;

export function portableWorkflow(value) {
  if (value?.format !== 'kimi-code-xtools-settings' || value.version !== 1 || !['follow', 'zh', 'en'].includes(value.language)) {
    throw new WorkflowError('invalid-sync-document');
  }
  const features = Object.fromEntries(Object.entries(value.features ?? {}).filter(([key, mode]) =>
    portableFeatures.has(key) && modes.includes(mode)));
  const ssh = Object.fromEntries(Object.entries(value.ssh ?? {}).filter(([key, name]) =>
    typeof name === 'string' && /^[a-f0-9]{32}$/.test(key) && alias.test(name)).slice(0, 100));
  const bookmarks = portableBookmarkAnchors(value.bookmarks);
  const snippets = Object.hasOwn(value, 'snippets') ? normalizeSnippets(value.snippets) : undefined;
  if (snippets === null) throw new WorkflowError('invalid-sync-document');
  return { format: value.format, version: 1, language: value.language, features,
    options: workflowOptions(value.options), ssh, bookmarks, ...(snippets === undefined ? {} : { snippets }) };
}

function endpoint(value) {
  if (typeof value !== 'string' || value.length > 4096) throw new WorkflowError('invalid-https-endpoint');
  let url;
  try { url = new URL(value); } catch { throw new WorkflowError('invalid-https-endpoint'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash) throw new WorkflowError('invalid-https-endpoint');
  return url.href;
}

const dpapi = (seal) => [
  "Add-Type -AssemblyName System.Security",
  "$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())",
  "$entropy = [Text.Encoding]::UTF8.GetBytes('kimi-code-xtools-workflow-v1')",
  "$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser",
  "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" + (seal ? 'Protect' : 'Unprotect') +
    "($data, $entropy, $scope)))",
].join('\n');

export function windowsSecretStore({ platform = process.platform, command = spawn } = {}) {
  function transform(bytes, seal) {
    if (platform !== 'win32') throw new WorkflowError('secure-storage-unavailable', 501);
    return new Promise((resolve, reject) => {
      const unavailable = () => reject(new WorkflowError('secure-storage-unavailable', 501));
      const child = command('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', dpapi(seal)],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      let result = '';
      const timer = setTimeout(() => { child.kill(); unavailable(); }, 8000);
      child.stdout.on('data', chunk => { result += chunk; if (result.length > 65_536) child.kill(); });
      child.once('error', () => { clearTimeout(timer); unavailable(); });
      child.stdin.on('error', () => {});
      child.once('close', code => {
        clearTimeout(timer);
        if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(result)) unavailable();
        else resolve(Buffer.from(result, 'base64'));
      });
      child.stdin.end(Buffer.from(bytes).toString('base64'));
    });
  }
  return { available: platform === 'win32', seal: (value) => transform(value, true), open: (value) => transform(value, false) };
}

const keyService = 'kimi-code-xtools-workflow';
const sealVersion = Buffer.from('XTK1');
const secureUnavailable = () => new WorkflowError('secure-storage-unavailable', 501);

function credentialCommand(command, executable, args, input, timeout) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = command(executable, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch { reject(secureUnavailable()); return; }
    let stdout = '', stderr = '';
    const stop = () => { child.kill(); reject(secureUnavailable()); };
    const timer = setTimeout(stop, timeout);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 4096) stop();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 4096) stop();
    });
    child.once('error', () => { clearTimeout(timer); reject(secureUnavailable()); });
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export function createSecretStore({ platform = process.platform, command = spawn, scope = homedir(), timeout = 4_000 } = {}) {
  if (platform !== 'darwin' && platform !== 'linux') return windowsSecretStore({ platform, command });
  const account = createHash('sha256').update(resolve(scope)).digest('hex').slice(0, 32);
  const aad = Buffer.from(keyService + '/' + account);
  const mac = platform === 'darwin';
  const executable = mac ? '/usr/bin/security' : 'secret-tool';
  const attributes = mac ? ['-s', keyService, '-a', account] : ['application', keyService, 'profile', account];
  const run = (args, input) => credentialCommand(command, executable, args, input, timeout);
  let available = false, checkedUntil = 0, checking, creating;

  async function lookup() {
    const result = await run(mac ? ['find-generic-password', ...attributes, '-w'] : ['lookup', ...attributes]);
    if (result.code === 0 && /^[a-f0-9]{64}$/.test(result.stdout)) return Buffer.from(result.stdout, 'hex');
    // macOS returns errSecItemNotFound (-25300, truncated to 44); an empty Linux lookup exits 1 without stderr.
    if (!result.stdout && (mac ? result.code === 44 : result.code === 1 && !result.stderr)) return null;
    throw secureUnavailable();
  }

  function probe() {
    if (Date.now() < checkedUntil) return Promise.resolve(available);
    checking ??= (async () => {
      try {
        const key = await lookup();
        if (key) key.fill(0);
        else if (mac) {
          const result = await run(['default-keychain', '-d', 'user']);
          if (result.code !== 0 || !result.stdout) throw secureUnavailable();
        }
        available = true;
      } catch { available = false; }
      finally { checkedUntil = Date.now() + 10_000; checking = undefined; }
      return available;
    })();
    return checking;
  }

  async function keyForSeal() {
    const found = await lookup();
    if (found) return found;
    creating ??= (async () => {
      const key = randomBytes(32);
      try {
        const encoded = key.toString('hex');
        // security consumes its own interactive commands on stdin. The account and key are fixed-length hex.
        const result = mac ? await run(['-i'], ['add-generic-password', ...attributes, '-w', encoded].join(' ') + '\n')
          : await run(['store', '--label=Kimi Code XTools', ...attributes], encoded);
        if (!mac && result.code !== 0) throw secureUnavailable();
      } finally { key.fill(0); creating = undefined; }
    })();
    await creating;
    const key = await lookup();
    if (!key) throw secureUnavailable();
    return key;
  }

  return {
    get available() { return available; },
    probe,
    async seal(value) {
      const key = await keyForSeal();
      try {
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(aad);
        const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
        return Buffer.concat([sealVersion, nonce, cipher.getAuthTag(), ciphertext]);
      } finally { key.fill(0); }
    },
    async open(value) {
      if (!Buffer.isBuffer(value) || value.length < 32 || !value.subarray(0, 4).equals(sealVersion)) throw secureUnavailable();
      const key = await lookup();
      if (!key) throw secureUnavailable();
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(4, 16)).setAAD(aad);
        decipher.setAuthTag(value.subarray(16, 32));
        return Buffer.concat([decipher.update(value.subarray(32)), decipher.final()]);
      } catch { throw secureUnavailable(); }
      finally { key.fill(0); }
    },
  };
}

async function readBounded(response, limit = 128 * 1024) {
  let size = 0;
  const body = [];
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > limit) throw new WorkflowError('sync-document-too-large');
    body.push(chunk);
  }
  return Buffer.concat(body, size).toString('utf8');
}

export function editorArgument(path, line) {
  return Number.isSafeInteger(line) && line > 0 && line <= 10_000_000 ? path + ':' + line + ':1' : path;
}

async function desktopSession(id, signal, fetcher, canary) {
  const home = kimiDirectory();
  const instances = await desktopInstances(home, canary);
  if (!instances.length) throw new WorkflowError('local-kap-unavailable', 503);
  const token = (await readFile(join(home, 'server.token'), 'utf8')).trim();
  if (!token) throw new WorkflowError('local-kap-unavailable', 503);
  for (const target of instances) {
    try {
      const host = target.host === '::1' ? '[::1]' : '127.0.0.1';
      const response = await fetcher('http://' + host + ':' + target.port + '/api/v1/sessions/' + encodeURIComponent(id), {
        headers: { authorization: 'Bearer ' + token }, signal, redirect: 'error',
      });
      const result = await response.json().catch(() => null);
      if (response.ok && result?.code === 0 && result.data?.id === id) return result.data;
    } catch { signal.throwIfAborted(); }
  }
  throw new WorkflowError('local-kap-unavailable', 503);
}

function contained(folder, file) {
  const name = relative(folder, file);
  return name !== '' && !isAbsolute(name) && !/^\.\.(?:$|[\\/])/.test(name);
}

async function editorPath(editor, platform) {
  if (!['code', 'cursor'].includes(editor)) throw new WorkflowError('invalid-editor');
  if (platform === 'win32') {
    const folder = editor === 'code' ? 'Microsoft VS Code' : 'Cursor';
    const file = editor === 'code' ? 'Code.exe' : 'Cursor.exe';
    const roots = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles,
      process.env.ProgramW6432].filter(Boolean);
    for (const root of roots) {
      const path = join(root, folder, file);
      if ((await stat(path).catch(() => null))?.isFile()) return path;
    }
    throw new WorkflowError('editor-unavailable', 501);
  }
  if (platform === 'darwin') {
    const folder = editor === 'code' ? 'Visual Studio Code.app' : 'Cursor.app';
    for (const root of ['/Applications', join(homedir(), 'Applications')]) {
      const path = join(root, folder, 'Contents', 'Resources', 'app', 'bin', editor);
      if ((await stat(path).catch(() => null))?.isFile()) return path;
    }
  }
  return editor;
}

function openProcess(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, windowsHide: true, stdio: 'ignore' });
    child.once('error', () => reject(new WorkflowError('editor-unavailable', 501)));
    child.once('spawn', () => { child.unref(); resolve({ opened: true }); });
  });
}

export function createWorkflowServices(base, {
  fetcher = fetch, clock = Date.now, platform = process.platform, secure = createSecretStore({ platform, scope: base }),
  readSession = desktopSession, editor = editorPath, launch = openProcess,
} = {}) {
  const lifetime = new AbortController();
  const delivered = new Map();
  let lastNotice = -Infinity, sending = false;
  const location = basename(base) === 'remote' ? dirname(base) : base;
  const credentials = (kind) => join(base, 'workflow-' + kind + '.json');
  const userCode = resolve(location, 'appearance');
  const storageAvailable = () => secure.probe ? secure.probe() : secure.available;

  async function load(kind) {
    if (!await storageAvailable()) throw secureUnavailable();
    const saved = await readJson(credentials(kind));
    if (!saved?.cipher) throw new WorkflowError('integration-not-configured', 409);
    return JSON.parse((await secure.open(Buffer.from(saved.cipher, 'base64'))).toString('utf8'));
  }

  async function configure(kind, input, signal) {
    if (!await storageAvailable()) throw secureUnavailable();
    signal?.throwIfAborted();
    const url = endpoint(input?.url);
    const secret = { url };
    if (kind === 'webdav') {
      if (typeof input?.user !== 'string' || input.user.length > 256 || /[:\x00-\x1f]/.test(input.user) ||
          typeof input?.password !== 'string' || input.password.length > 2048 || /[\x00-\x1f]/.test(input.password)) {
        throw new WorkflowError('invalid-sync-credentials');
      }
      Object.assign(secret, { user: input.user, password: input.password, connection: randomUUID() });
    } else {
      if (!['generic', 'feishu', 'wecom'].includes(input?.mode)) throw new WorkflowError('invalid-webhook-mode');
      secret.mode = input.mode;
    }
    const cipher = await secure.seal(Buffer.from(JSON.stringify(secret)));
    signal?.throwIfAborted();
    await writeJson(credentials(kind), { cipher: cipher.toString('base64') });
    return { configured: true };
  }

  async function status() {
    const configured = async (kind) => !!(await readJson(credentials(kind)).catch(() => null))?.cipher;
    const available = await storageAvailable();
    return { secure: available, webhook: available && await configured('webhook'), webdav: available && await configured('webdav') };
  }

  async function appearance(kind) {
    if (!['css', 'script'].includes(kind)) throw new WorkflowError('invalid-appearance-resource');
    const path = join(userCode, kind === 'css' ? 'custom.css' : 'user.js');
    try {
      const actual = await realpath(path);
      const info = await stat(actual);
      if (actual !== path || !info.isFile() || info.size > 64 * 1024) throw new WorkflowError('unsafe-appearance-resource', 403);
      const source = await readFile(actual, 'utf8');
      if (Buffer.byteLength(source) > 64 * 1024) throw new WorkflowError('unsafe-appearance-resource', 403);
      return { source, present: true };
    } catch (error) {
      if (error.code === 'ENOENT') return { present: false };
      throw error;
    }
  }

  async function request(url, init, caller) {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(9000), ...(caller ? [caller] : [])]);
    try { return await fetcher(endpoint(url), { ...init, signal, credentials: 'omit', redirect: 'error' }); }
    catch { throw new WorkflowError('integration-unavailable', 502); }
  }

  const digest = value => createHash('sha256').update(value).digest('hex');
  async function webhook(input, signal, test = false) {
    if (sending || clock() - lastNotice < (test ? 3000 : 30_000)) return { sent: false, limited: true };
    const rows = test ? [{ status: 'test', device: 'test', session: 'test', event: 'test' }] :
      (Array.isArray(input?.rows) ? input.rows : []).slice(0, 25).filter(row =>
        ['approval', 'completed', 'failed'].includes(row?.status) && [row.device, row.session, row.event].every(v =>
          typeof v === 'string' && anchor.test(v)));
    const events = rows.map(row => ({ key: digest(JSON.stringify([row.device, row.session, row.status, row.event])),
      status: row.status, device: row.device === 'local' ? 'Local' : 'Device ' + digest(row.device).slice(0, 8),
      session: 'Session ' + digest(JSON.stringify([row.device, row.session])).slice(0, 8) }))
      .filter(row => test || !(delivered.get(row.key) > clock() - 86_400_000));
    if (!events.length) return { sent: false };
    sending = true;
    try {
      const saved = await load('webhook');
      lastNotice = clock();
      const summaries = events.map(({ status, device, session }) => ({ status, device, session }));
      const badges = input?.language === 'zh' ? { approval: '待审批', completed: '已完成', failed: '失败', test: '测试通知' } :
        { approval: 'Needs approval', completed: 'Completed', failed: 'Failed', test: 'Test notification' };
      const text = summaries.map(item => [item.device, item.session, badges[item.status]].join(' · ')).join('\n');
      const body = saved.mode === 'feishu' ? { msg_type: 'text', content: { text } } :
        saved.mode === 'wecom' ? { msgtype: 'text', text: { content: text } } : { events: summaries };
      const response = await request(saved.url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body) }, signal);
      await response.body?.cancel();
      if (!response.ok) throw new WorkflowError('webhook-rejected', 502);
      for (const row of events) delivered.set(row.key, clock());
      while (delivered.size > 500) delivered.delete(delivered.keys().next().value);
      return { sent: true, count: events.length };
    } finally { sending = false; }
  }

  async function webdav(action, input, signal) {
    const { url, user, password, connection } = await load('webdav');
    const authorization = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
    const headers = { authorization };
    if (action === 'push') {
      const etag = input?.etag;
      if (typeof connection !== 'string' || input?.connection !== connection) throw new WorkflowError('sync-conflict', 409);
      if (etag !== null && (typeof etag !== 'string' || !/^"[^"\r\n]{1,250}"$/.test(etag))) {
        throw new WorkflowError('sync-conflict', 409);
      }
      if (etag === null) headers['If-None-Match'] = '*';
      else headers['If-Match'] = etag;
      headers['content-type'] = 'application/json';
      const response = await request(url, { method: 'PUT', headers, body: JSON.stringify(portableWorkflow(input.value)) }, signal);
      await response.body?.cancel();
      if ([409, 412].includes(response.status)) throw new WorkflowError('sync-conflict', 409);
      if (!response.ok) throw new WorkflowError('sync-write-failed', 502);
      return { etag: response.headers.get('etag'), connection, saved: true };
    }
    const response = await request(url, { method: 'GET', headers }, signal);
    if (response.status === 404) { await response.body?.cancel(); return { exists: false, etag: null, connection }; }
    if (!response.ok) { await response.body?.cancel(); throw new WorkflowError('sync-read-failed', 502); }
    const etag = response.headers.get('etag');
    if (action === 'test') { await response.body?.cancel(); return { exists: true, etag, connection, available: true }; }
    const payload = await readBounded(response);
    try { return { exists: true, etag, connection, value: portableWorkflow(JSON.parse(payload)) }; }
    catch { throw new WorkflowError('invalid-sync-document'); }
  }

  async function openEditor(input, signal) {
    if (!editorChoices.includes(input?.editor) || input.editor === 'default' || typeof input?.session !== 'string' ||
        !anchor.test(input.session) || typeof input?.path !== 'string' || !isAbsolute(input.path) || input.path.length > 4096) {
      throw new WorkflowError('invalid-editor');
    }
    const session = await readSession(input.session, signal, fetcher, isCanaryProfile(base));
    if (session.host_id || (session.environment_id != null && session.environment_id !== 'local')) {
      throw new WorkflowError('local-editor-only', 403);
    }
    const [file, ...roots] = await Promise.all([realpath(input.path).catch(() => null),
      ...[session.cwd, session.workspace_root].filter(path => typeof path === 'string' && isAbsolute(path)).map(path => realpath(path).catch(() => null))]);
    if (!file || !roots.some(root => root && contained(root, file)) || !(await stat(file)).isFile()) {
      throw new WorkflowError('local-editor-only', 403);
    }
    const command = await editor(input.editor, platform);
    signal.throwIfAborted();
    return launch(command, ['--goto', editorArgument(file, input.line)]);
  }

  return { status, configure, appearance, webhook, webdav, openEditor, close: () => lifetime.abort() };
}
