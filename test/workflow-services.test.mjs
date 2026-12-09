import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkflowServices, portableWorkflow, windowsSecretStore } from '../scripts/workflow-services.mjs';
import { startControlHost } from '../scripts/control-host.mjs';
import { readHelperEndpoint, bridgeRequest } from '../scripts/update-state.mjs';
import { setSafeMode } from '../scripts/feature-settings.mjs';

async function directory(context) {
  const path = await mkdtemp(join(await realpath(tmpdir()), 'xtools-workflow-'));
  context.after(async () => { if (await realpath(path).catch(() => null) === path) await rm(path, { recursive: true, force: true }); });
  return path;
}

const secure = { available: true, seal: async bytes => Buffer.from(bytes).reverse(), open: async bytes => Buffer.from(bytes).reverse() };
const document = () => ({ format: 'kimi-code-xtools-settings', version: 1, language: 'en', options: { compact: true },
  features: { 'metrics.generation': 'off', 'chat.rewind': 'on', 'settings.webdav': 'on', 'appearance.user-scripts': 'on' } });
const active = () => AbortSignal.timeout(10_000);

test('portable metadata excludes credentials, notes, direct SSH targets and dangerous switches', () => {
  const good = 'a'.repeat(32), bad = 'b'.repeat(32);
  const value = portableWorkflow({ ...document(), access_token: 'private',
    ssh: { [good]: 'lab-host', [bad]: 'user@server' },
    bookmarks: [{ session: 'real', turn: 'a:turn', note: 'private', title: 'also private' }],
  });
  assert.deepEqual(value.features, { 'metrics.generation': 'off' });
  assert.deepEqual(value.ssh, { [good]: 'lab-host' });
  assert.deepEqual(value.bookmarks, [{ session: 'real', turn: 'a:turn' }]);
  assert.equal(value.access_token, undefined);
});

test('webhooks send aliases only and debounce retries and duplicate status events', async (context) => {
  const base = await directory(context);
  const calls = [];
  let time = 1000;
  const actions = createWorkflowServices(base, { secure, clock: () => time, fetcher: async (url, options) => {
    calls.push({ url, headers: options.headers, json: JSON.parse(options.body), redirect: options.redirect });
    return new Response(null, { status: 200 });
  } });
  const url = 'https://hooks.example/abc-secret';
  await actions.configure('webhook', { url, mode: 'generic' });
  assert.equal((await readFile(join(base, 'workflow-webhook.json'), 'utf8')).includes('abc-secret'), false);
  const input = { rows: [{ status: 'approval', device: 'desk-real', session: 'native-session', event: '123',
    title: 'private title', text: 'tool output', token: 'secret' }] };
  assert.equal((await actions.webhook(input, active())).sent, true);
  assert.equal((await actions.webhook(input, active())).limited, true);
  time += 31_000;
  assert.equal((await actions.webhook(input, active())).sent, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].redirect, 'error');
  assert.deepEqual(Object.keys(calls[0].json.events[0]), ['status', 'device', 'session']);
  assert.doesNotMatch(JSON.stringify(calls[0].json), /desk-real|native-session|private title|tool output|secret/);
  await assert.rejects(actions.configure('webhook', { url: 'http://example/hook', mode: 'generic' }), /invalid-https-endpoint/);
});

test('WebDAV uses conditional writes and preserves the original on a conflict', async (context) => {
  const base = await directory(context);
  let version = null, body;
  const calls = [];
  const actions = createWorkflowServices(base, { secure, fetcher: async (_url, options) => {
    calls.push(options);
    if (options.method === 'GET') return version ? Response.json(body, { headers: { etag: version } }) : new Response(null, { status: 404 });
    const condition = version ? options.headers['If-Match'] === version : options.headers['If-None-Match'] === '*';
    if (!condition) return new Response(null, { status: 412 });
    body = JSON.parse(options.body);
    version = '"test-etag"';
    return new Response(null, { status: 201, headers: { etag: version } });
  } });
  await actions.configure('webdav', { url: 'https://dav.example/settings.json', user: 'demo', password: 'pass' });
  const empty = await actions.webdav('test', {}, active());
  assert.equal(empty.exists, false);
  const created = await actions.webdav('push', { etag: empty.etag, connection: empty.connection,
    value: { ...document(), password: 'ignored' } }, active());
  assert.equal(created.etag, version);
  assert.equal(body.password, undefined);
  const pulled = await actions.webdav('pull', {}, active());
  assert.deepEqual(pulled.value, body);
  version = '"other-writer"';
  await assert.rejects(actions.webdav('push', { etag: pulled.etag, connection: pulled.connection,
    value: { ...document(), language: 'zh' } }, active()), /sync-conflict/);
  assert.equal(body.language, 'en');
  assert.equal(calls[1].headers['If-None-Match'], '*');
  assert.equal(calls.at(-1).headers['If-Match'], pulled.etag);
  assert.equal((await readFile(join(base, 'workflow-webdav.json'), 'utf8')).includes('pass'), false);
  await actions.configure('webdav', { url: 'https://different.example/settings.json', user: 'demo', password: 'pass' });
  const before = calls.length;
  await assert.rejects(actions.webdav('push', { etag: version, connection: pulled.connection, value: document() }, active()), /sync-conflict/);
  assert.equal(calls.length, before);
  const unsupported = windowsSecretStore({ platform: 'linux' });
  assert.equal(unsupported.available, false);
  assert.throws(() => unsupported.seal(Buffer.from('x')), /secure-storage-unavailable/);
});

test('editor starts one allowlisted command with an absolute file and line, rejecting remote and escaped paths', async (context) => {
  const base = await directory(context);
  const root = join(base, 'project');
  const path = join(root, 'with spaces.txt');
  const outside = join(base, 'outside.txt');
  await mkdir(root);
  await Promise.all([writeFile(path, 'demo'), writeFile(outside, 'not in project')]);
  const calls = [];
  const services = createWorkflowServices(base, {
    readSession: async (id) => ({ id, cwd: root, environment_id: id === 'remote' ? 'ssh' : 'local' }),
    editor: async (id) => id,
    launch: async (...args) => { calls.push(args); return { opened: true }; },
  });
  await services.openEditor({ session: 'demo', path, editor: 'code', line: 8 }, active());
  assert.deepEqual(calls, [['code', ['--goto', (await realpath(path)) + ':8:1']]]);
  await assert.rejects(services.openEditor({ session: 'demo', path: outside, editor: 'cursor' }, active()), /local-editor-only/);
  await assert.rejects(services.openEditor({ session: 'remote', path, editor: 'code' }, active()), /local-editor-only/);
  await assert.rejects(services.openEditor({ session: 'demo', path, editor: 'cmd' }, active()), /invalid-editor/);
  assert.equal(calls.length, 1);
});

test('workflow routes require renderer authentication, an active feature, and safe mode off', async (context) => {
  const base = await directory(context);
  const service = await startControlHost({ stateDir: base, monitorUpdates: false, workflowOptions: { secure } });
  assert.ok(service);
  context.after(() => service.close());
  const endpoint = await readHelperEndpoint(base);
  const anonymous = await fetch('http://127.0.0.1:' + endpoint.port + '/workflow/status');
  assert.ok(anonymous.status >= 400);
  const capabilities = await bridgeRequest(endpoint, '/workflow/status');
  assert.deepEqual(await capabilities.json(), { secure: true, webhook: false, webdav: false });
  assert.equal((await bridgeRequest(endpoint, '/workflow/css')).status, 403);
  assert.equal((await bridgeRequest(endpoint, '/workflow/webdav/test', 'POST')).status, 403);
  await setSafeMode(base, true);
  const stopped = await bridgeRequest(endpoint, '/workflow/status');
  assert.deepEqual(await stopped.json(), { safe: true });
});
