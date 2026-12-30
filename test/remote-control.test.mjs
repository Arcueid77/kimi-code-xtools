import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { kapController } from '../scripts/desktop-contract.mjs';
import { searchAcrossDevices } from '../src/cross-device-search.mjs';
import { installRemoteAdapter } from '../src/remote-adapter.mjs';
import { originalBody, originalPath, remoteHost, remoteId, tagRemote } from '../src/remote-identity.mjs';
import { createPatchManager } from '../src/patch-manager.mjs';
import { observePromptDelivery } from '../src/request-events.mjs';

const remoteA = remoteHost('account', 'office');
const remoteB = remoteHost('account', 'studio');

test('scopes copies of the same workspace and session to distinct backends', () => {
  const a = tagRemote({ items: [{ id: 'session', workspace_id: 'proj', title: 'Duplicate name' }] }, remoteA, 'sessions');
  const b = tagRemote({ items: [{ id: 'session', workspace_id: 'proj', title: 'Duplicate name' }] }, remoteB, 'sessions');
  assert.notEqual(a.items[0].workspace_id, b.items[0].workspace_id);
  assert.notEqual(a.items[0].id, 'session');
  assert.notEqual(a.items[0].id, b.items[0].id);
  assert.equal(originalPath(`/sessions/${a.items[0].id}:cancel`, remoteA), '/sessions/session:cancel');
  assert.throws(() => originalBody({ session_id: b.items[0].id }, remoteA), /cross-device-id/);
});

test('remote prompt snapshots keep reusable attachment IDs and omit absolute file paths', () => {
  const fileId = remoteId(remoteA, 'uploaded');
  const attachment = { attId: 'item', fileId, path: 'C:/fixture/example.json', key: 'file://C:/fixture/example.json' };
  const body = { metadata: { kimi_code_composer: { attachments: [attachment] } } };
  assert.throws(() => originalBody(body, remoteB), /cross-device-id/);
  const request = originalBody(body, remoteA);
  assert.deepEqual(request.metadata.kimi_code_composer.attachments, [
    { attId: 'item', fileId: 'uploaded', key: 'blob:item' },
  ]);
  const replay = tagRemote(request, remoteA);
  assert.equal(replay.metadata.kimi_code_composer.attachments[0].fileId, fileId);
});

test('requires the local capability, proxies authorized device streams and closes them on account change', async (context) => {
  const base = await realpath(tmpdir());
  const stateDir = await mkdtemp(join(base, 'xtools-bridge-test-'));
  assert.equal(await realpath(stateDir), stateDir);
  context.after(() => rm(stateDir, { recursive: true, force: true }));
  let account = 'account';
  let importEnabled = true;
  const requested = [];
  class RelaySocket extends EventEmitter {
    constructor(url) {
      super();
      this.device = url.pathname.split('/')[2];
      this.readyState = WebSocket.OPEN;
      setImmediate(() => this.emit('open'));
    }
    send(payload) {
      const incoming = JSON.parse(payload.toString());
      this.emit('message', JSON.stringify({ device: this.device, session_id: incoming.session_id }), false);
    }
    close() { if (this.readyState !== WebSocket.CLOSED) { this.readyState = WebSocket.CLOSED; this.emit('close'); } }
  }
  const relay = {
    clear() {}, async headers() { return {}; },
    async devices() { return { devices: [{ id: 'office', online: true }, { id: 'studio', online: true }, { id: 'sleeping', online: false }] }; },
    async request(_account, path, init) {
      requested.push(path);
      if (path.endsWith('/fs:home')) return Response.json({ code: 0, data: { home: '/home/office' } });
      if (path.endsWith('/fs:mkdir')) return Response.json({ code: 0, data: JSON.parse(init.body) });
      if (path.endsWith('/files') && init.method === 'POST') {
        const form = await new Response(init.body, { headers: init.headers }).formData();
        const file = form.get('file');
        assert.equal(file.name, 'fixture.json');
        assert.equal(await file.text(), '{"fixture":1}');
        return Response.json({ code: 0, data: { id: 'uploaded' } });
      }
      return Response.json({ code: 0, data: {} });
    },
  };
  const bridge = await startRemoteBridge({ stateDir, relay, Socket: RelaySocket,
    allowed: (feature) => feature !== 'chat.cli-import' || importEnabled,
    loadAccount: async () => ({ account, region: 'mainland-cn', origin: 'https://code-rc.kimi.com' }) });
  context.after(() => bridge.close());
  assert.equal(await startRemoteBridge({ stateDir }), null);
  const origin = `http://127.0.0.1:${bridge.endpoint.port}`;
  const headers = { origin: 'app://renderer', authorization: `Bearer ${bridge.endpoint.secret}` };
  assert.equal((await fetch(`${origin}/state`, { headers: { origin: 'app://renderer' } })).status, 401);
  assert.equal((await fetch(`${origin}/state`, { headers: { ...headers, origin: 'https://unrelated.test' } })).status, 403);
  assert.equal((await fetch(`${origin}/rc/account/sleeping/sessions`, { headers })).status, 503);
  assert.equal((await fetch(`${origin}/rc/account/office/oauth/userinfo`, { headers })).status, 405);
  const stop = await fetch(`${origin}/rc/account/studio/sessions/session:cancel`, { method: 'POST', headers });
  assert.equal(stop.status, 200);
  assert.deepEqual(requested, ['/devices/studio/api/v1/sessions/session:cancel']);
  const attachment = new FormData();
  attachment.append('file', new Blob(['{"fixture":1}'], { type: 'application/json' }), 'fixture.json');
  const upload = await fetch(`${origin}/rc/account/office/files`, { method: 'POST', headers, body: attachment });
  assert.equal((await upload.json()).data.id, 'uploaded');
  assert.equal(requested.at(-1), '/devices/office/api/v1/files');
  const suggestion = await fetch(`${origin}/rc/account/studio/fs:suggest`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ roots: ['/workspace'], query: 'tool.py', limit: 20 }),
  });
  assert.equal(suggestion.status, 200);
  assert.equal(requested.at(-1), '/devices/studio/api/v1/fs:suggest');
  const mkdir = (path) => fetch(origin + '/rc/account/office/fs:mkdir', { method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
  assert.equal((await mkdir('/home/office/unrelated')).status, 403);
  const directory = '/home/office/.kimi-code-xtools-standalone';
  assert.equal((await (await mkdir(directory)).json()).data.path, directory);
  assert.equal(requested.filter((path) => path.endsWith('/fs:mkdir')).length, 1);
  importEnabled = false;
  assert.equal((await mkdir(directory)).status, 403);
  const connect = (name) => new WebSocket(`${origin.replace('http:', 'ws:')}/rc/account/${name}/ws`,
    `xtools.bearer.${bridge.endpoint.secret}`, { origin: 'app://renderer' });
  const left = connect('office');
  const right = connect('studio');
  await Promise.all([once(left, 'open'), once(right, 'open')]);
  const next = [once(left, 'message'), once(right, 'message')];
  for (const socket of [right,left]) socket.send(JSON.stringify({ type: 'subscribe', session_id: 'same-id' }));
  const replies = await Promise.all(next);
  assert.deepEqual(replies.map(([body]) => JSON.parse(body.toString())), [
    { device: 'office', session_id: 'same-id' }, { device: 'studio', session_id: 'same-id' },
  ]);
  const closed = [once(left, 'close'), once(right, 'close')];
  account = 'other-account';
  assert.equal((await fetch(`${origin}/rc/account/office/sessions/session:cancel`, { method: 'POST', headers })).status, 401);
  await Promise.all(closed);
});

test('the bridge permits Desktop 1.7.1 PUT preflight and writes only on the authenticated prompt route', async (t) => {
  const stateDir = await mkdtemp(join(await realpath(tmpdir()), 'xtools-prompt-'));
  const submitted = [];
  let enabled = true;
  let version;
  const relay = {
    clear() {},
    async devices() { return { devices: [{ id: 'office', online: true, version }, { id: 'closed', online: false }] }; },
    async request(_account, path, init) {
      submitted.push([init.method, path, JSON.parse(init.body)]);
      return Response.json({ code: 0, data: { prompt_id: 'p_01-A', status: 'running' } });
    },
  };
  const bridge = await startRemoteBridge({ stateDir, relay, allowed: (id) => enabled || id !== 'remote.sessions',
    loadAccount: async () => ({ account: 'account', region: 'mainland-cn', origin: 'https://code-rc.kimi.com' }) });
  t.after(async () => { await bridge.close(); await rm(stateDir, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + bridge.endpoint.port;
  const path = '/rc/account/office/sessions/same/prompts/p_01-A';
  const preflight = async (route) => {
    const response = await fetch(origin + route, { method: 'OPTIONS', headers: { origin: 'app://renderer',
      'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type' } });
    assert.equal(response.status, 204);
    return response.headers.get('access-control-allow-methods').split(',').includes('PUT');
  };
  const headers = { origin: 'app://renderer', authorization: 'Bearer ' + bridge.endpoint.secret, 'content-type': 'application/json' };
  const body = { delivery: 'auto', content: [] };
  const put = (route, changes) => fetch(origin + route, { method: 'PUT', headers: { ...headers, ...changes }, body: JSON.stringify(body) });
  assert.equal(await preflight(path), true);
  for (const route of [path + ':abort', path + '/extra', path + 'x'.repeat(128), path.replace('/p_01-A', ''),
    '/rc/account/office/workspaces/id', '/rc/account/office/fs:mkdir']) {
    assert.equal(await preflight(route), false);
    assert.equal((await put(route)).status, 405);
  }
  assert.equal((await put(path, { authorization: '' })).status, 401);
  assert.equal((await put(path, { origin: 'https://unrelated.test' })).status, 403);
  assert.equal((await put(path.replace('account', 'another'))).status, 401);
  assert.equal((await put(path.replace('office', 'closed'))).status, 503);
  enabled = false;
  assert.equal((await put(path)).status, 403);
  enabled = true;
  assert.deepEqual(submitted, []);
  assert.equal((await (await put(path)).json()).data.prompt_id, 'p_01-A');
  assert.deepEqual(submitted, [['PUT', '/devices/office/api/v1/sessions/same/prompts/p_01-A', body]]);
  version = 'kimi-code-desktop/1.7.0';
  assert.equal((await put(path)).status, 409);
  assert.equal(submitted.length, 1);
  body.delivery = 'queue';
  assert.equal((await put(path)).status, 200);
  assert.deepEqual(submitted[1], ['POST', '/devices/office/api/v1/sessions/same/prompts', { content: [], prompt_id: 'p_01-A' }]);
  const modern = ['1.7.1', '1.7.2', '1.8.0', '1.8.1', '1.9.0'];
  for (const desktop of modern) {
    version = 'kimi-code-desktop/' + desktop;
    assert.equal((await put(path)).status, 200);
    assert.deepEqual(submitted.at(-1), ['PUT', '/devices/office/api/v1/sessions/same/prompts/p_01-A', body]);
  }
  assert.equal(submitted.length, 2 + modern.length);
});

test('prompt discovery follows the active KAP engine and rejects missing or ambiguous routes', () => {
  const route = 'method:\x60PUT\x60,path:\x60/sessions/{session_id}/prompts/{prompt_id}\x60';
  const files = { 'src-kap.cjs': route, 'src-docs.cjs': route };
  const read = name => files[name];
  assert.equal(kapController(read, 'legacy'), 'legacy');
  files['engine.cjs'] = 'require("./engine-host-a.cjs")';
  files['engine-host-a.cjs'] = 'require("./src-other.cjs")';
  assert.throws(() => kapController(read, route), /engine routes/);
  files['engine-host-a.cjs'] += ';require("./src-kap.cjs")';
  assert.equal(kapController(read, 'legacy'), route);
  files['engine-host-a.cjs'] += ';require("./src-docs.cjs")';
  assert.throws(() => kapController(read, 'legacy'), /engine routes/);
  files['engine.cjs'] += ';require("./engine-host-b.cjs")';
  assert.throws(() => kapController(read, 'legacy'), /engine host/);
});

function fixtureWindow() {
  const calls = [];
  const storage = new Map();
  let officeOnline = true;
  let bridgeOnline = true;
  let officeProjectsAvailable = true;
  class UploadFixture {
    constructor() { this.headers = {}; this.rawStatus = 200; this.readyState = 4; }
    open(method, url) { this.method = method; this.url = url.toString(); }
    setRequestHeader(name, value) { this.headers[name.toLowerCase()] = value; }
    get status() { return this.rawStatus; }
    get responseText() { return '{"code":0,"data":{"id":"fixture-file"}}'; }
  }
  const window = {
    location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:4000' },
    sessionStorage: { getItem: () => null },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    XMLHttpRequest: UploadFixture,
    async fetch(input, init) {
      const url = new URL(input.url ?? input);
      const method = init?.method ?? input.method ?? 'GET';
      calls.push([method, url.pathname, url.search]);
      if (url.pathname.endsWith('/fs:home')) return Response.json({ data: { home: 'C:/Example' } });
      if (url.pathname.endsWith('/fs:content')) return Response.json({ version: 1, port: 4001, secret: 'x'.repeat(43) });
      if (url.pathname === '/state' && !bridgeOnline) return Response.json({ error: 'bridge-unavailable' }, { status: 503 });
      if (url.pathname === '/state') return Response.json({ account:'account', devices:[
        { id:'office', name:'Office', online:officeOnline }, { id:'studio', name:'Studio', online:true },
        { id:'closed', name:'Offline desk', online:false },
      ] });
      if (url.pathname.endsWith('/workspaces')) {
        if (url.pathname.includes('/office/') && !officeProjectsAvailable) return Response.json({ code: 50001 }, { status: 503 });
        return Response.json({ code:0, data:{ items:[{ id:'proj', root:'C:/Fixture', kind:'managed' }] } });
      }
      if (url.pathname.endsWith('/search')) {
        if (url.pathname.includes('/studio/')) return Response.json({ code:404 }, { status:404 });
        return Response.json({ code:0, data:{ items:[{ session_id:'same', session_title:'Duplicate name', snippet:'Historical match', time:4 }] } });
      }
      if (url.pathname === '/rc/account/studio/sessions/same/agents/main/turns') {
        return Response.json({ code:0, data:{ turns:[{ ordinal:4,
          items:[{ type:'assistant_message', text:'The needle was in an earlier reply.' }] }], has_more:false } });
      }
      if (url.pathname.endsWith('/files/fixture-file')) return Response.json({ sample: 'attachment content' });
      if (url.pathname.endsWith('/files') && method === 'POST') {
        const form = await new Response(init.body, { headers: init.headers }).formData();
        return Response.json({ code: 0, data: { id: 'fixture-file', name: form.get('file').name } });
      }
      if (url.pathname.endsWith('/prompts') && method === 'POST') throw new Error('simulated link loss');
      const session = (id, stamp) => ({ id, workspace_id:'proj', title:'Duplicate name', updated_at:stamp });
      if (url.pathname.endsWith('/sessions')) {
        if (method === 'POST') {
          const body = JSON.parse(init.body);
          assert.equal(body.workspace_id, 'proj');
          return Response.json({ code: 0, data: session('created', 4) });
        }
        if (url.pathname.includes('/office/') && url.searchParams.get('workspace_id') === 'proj') {
          const older = url.searchParams.get('before_id') === 'same';
          return Response.json({ code:0, data:{ items:[session(older ? 'older' : 'same',3)], has_more:!older } });
        }
        const response = url.pathname.includes('/rc/') ? [session('same',3)] : [session('same',2)];
        return Response.json({ code:0, data:{ items:response, has_more:false } });
      }
      return Response.json({ code:0, data:{ items:[], hosts:[] } });
    },
  };
  return {
    window, calls, disconnectOffice() { officeOnline = false; },
    reconnectOffice() { officeOnline = true; },
    setBridge(online) { bridgeOnline = online; },
    setOfficeProjects(available) { officeProjectsAvailable = available; },
  };
}

test('Desktop 1.8 refreshAllProviders uses the selected RC host, without opening provider management routes', async t => {
  const stateDir = await mkdtemp(join(await realpath(tmpdir()), 'xtools-provider-refresh-'));
  const requests = [];
  let enabled = true, online = true;
  const summary = {
    changed: [{ provider_id: 'example', provider_name: 'Example', added: ['new'], removed: [] }],
    unchanged: ['other'], failed: [{ provider: 'unavailable', reason: 'timeout' }],
  };
  const relay = {
    clear() {},
    async devices() { return { devices: [{ id: 'office', online }, { id: 'studio', online: true }] }; },
    async request(_account, path, { method, body, headers }) {
      requests.push({ method, path, body, headers });
      return Response.json({ code: 0, data: method === 'POST' ? summary : { items: [] } });
    },
  };
  const bridge = await startRemoteBridge({ stateDir, relay, allowed: id => enabled || id !== 'remote.sessions',
    loadAccount: async () => ({ account: 'account', region: 'mainland-cn' }) });
  const { window, calls } = fixtureWindow();
  const native = window.fetch;
  const local = 'http://127.0.0.1:4000/api/v1';
  const endpoint = 'http://127.0.0.1:' + bridge.endpoint.port;
  window.fetch = (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.pathname.endsWith('/fs:content')) return Response.json(bridge.endpoint);
    if (url.origin === endpoint) return fetch(input, { ...init, headers: { ...init.headers, origin: 'app://renderer' } });
    return native(input, init);
  };
  const adapter = installRemoteAdapter(window);
  t.after(async () => {
    await adapter.dispose();
    await bridge.close();
    await rm(stateDir, { recursive: true, force: true });
  });
  await adapter.refresh(true);
  adapter.select('office', true);
  const proxy = host => local + '/hosts/' + host + '/proxy/api/v1';
  const refresh = root => window.fetch(root + '/providers:refresh', {
    method: 'POST', headers: { authorization: 'Bearer local-fixture' },
  });
  const response = await refresh(proxy(remoteA));
  const result = await response.json();
  assert.equal(result.code, 0, result.request_id + ': ' + result.msg);
  assert.deepEqual(result.data, summary);
  for (const path of ['/models', '/config', '/providers', '/auth']) {
    assert.equal((await window.fetch(proxy(remoteA) + path)).status, 200);
  }
  const posts = requests.filter(r => r.method === 'POST');
  assert.deepEqual(posts.map(r => r.path), ['/devices/office/api/v1/providers:refresh']);
  assert.equal(posts[0].body, undefined);
  assert.equal(posts[0].headers.authorization, undefined);
  assert.deepEqual(requests.filter(r => /\/(models|config|providers|auth)$/.test(r.path)).map(r => r.path),
    ['models', 'config', 'providers', 'auth'].map(name => '/devices/office/api/v1/' + name));
  await refresh(local);
  await refresh(proxy('native-ssh'));
  assert.deepEqual(calls.filter(([method]) => method === 'POST').map(([, path]) => path), [
    '/api/v1/providers:refresh', '/api/v1/hosts/native-ssh/proxy/api/v1/providers:refresh',
  ]);
  assert.equal((await (await refresh(proxy(remoteB))).json()).msg, 'device-not-selected');
  const headers = { origin: 'app://renderer', authorization: 'Bearer ' + bridge.endpoint.secret };
  const route = endpoint + '/rc/account/office/providers';
  for (const suffix of ['', ':refresh_oauth', ':refresh?extra=1', ':fetch_models', ':import_registry', '/example:refresh']) {
    assert.equal((await fetch(route + suffix, { method: 'POST', headers })).status, 405, suffix);
  }
  assert.equal((await fetch(route + ':refresh', { headers })).status, 405);
  assert.equal((await fetch(route + '/example', { headers })).status, 405);
  assert.equal((await fetch(route + ':refresh', { method: 'POST', headers, body: '{}' })).status, 413);
  enabled = false;
  assert.equal((await refresh(proxy(remoteA))).status, 403);
  enabled = true;
  online = false;
  assert.equal((await (await refresh(proxy(remoteA))).json()).msg, 'device-offline');
  assert.equal(requests.filter(r => r.method === 'POST').length, 1);
});

test('advisor traffic including side chat writes stays on the selected device and fails closed on disconnect', async () => {
  const { window, calls, disconnectOffice } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  try {
    await adapter.refresh(true);
    adapter.select('office', true);
    adapter.select('studio', true);
    const session = '/sessions/' + remoteId(remoteA, 'same');
    const start = calls.length;
    await adapter.requestAdvisor(remoteA, '/models', {});
    await adapter.requestAdvisor(remoteA, session + ':btw', { body: {} });
    await adapter.requestAdvisor(remoteA, session + '/prompts/id1', { method: 'PUT', body: { agent_id: 'agent-1' } });
    await adapter.requestAdvisor(remoteA, session + '/agents/agent-1:close', { body: {} });
    await assert.rejects(adapter.requestAdvisor(remoteB, session + ':btw', { body: {} }), /cross-device-id/);
    assert.deepEqual(calls.slice(start).filter(([, path]) => path.includes('/rc/') && !path.endsWith('/workspaces') &&
      !path.endsWith('/sessions')).map(([verb, path]) => [verb, path]), [
      ['GET', '/rc/account/office/models'], ['POST', '/rc/account/office/sessions/same:btw'],
      ['PUT', '/rc/account/office/sessions/same/prompts/id1'], ['POST', '/rc/account/office/sessions/same/agents/agent-1:close'],
    ]);
    disconnectOffice();
    await adapter.refresh(true);
    await assert.rejects(adapter.requestAdvisor(remoteA, session + ':btw', { body: {} }), /remote-advisor-unavailable/);
  } finally { await adapter.dispose(); }
});

test('CLI import requests reuse scoped transport and reject disconnected targets', async () => {
  const { window, calls, disconnectOffice } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  try {
    await adapter.refresh(true);
    adapter.select('office', true);
    adapter.select('studio', true);
    adapter.select('closed', true);
    await Promise.all([adapter.load(remoteA), adapter.load(remoteB)]);
    assert.deepEqual(adapter.importTargets().map(({ id, projects }) => [id, projects[0].id]), [
      [remoteA, remoteId(remoteA, 'proj')], [remoteB, remoteId(remoteB, 'proj')],
    ]);
    const target = await adapter.requestImport(remoteA, '/sessions', { body: { workspace_id: remoteId(remoteA, 'proj') } });
    assert.equal(target.id, remoteId(remoteA, 'created'));
    assert.equal(target.workspace_id, remoteId(remoteA, 'proj'));
    const form = new FormData();
    form.append('file', new Blob(['fixture']), 'session-handoff.md');
    const file = await adapter.requestImport(remoteA, '/files', { form });
    assert.equal(file.id, remoteId(remoteA, 'fixture-file'));
    assert.ok(calls.filter(([method]) => method === 'POST').every(([, path]) => path.startsWith('/rc/account/office/')));
    disconnectOffice();
    await adapter.refresh(true);
    await assert.rejects(adapter.requestImport(remoteA, '/files', { form }), { message: 'remote-import-unavailable' });
  } finally { await adapter.dispose(); }
});

test('native HTTP paging sees distinct local and remote copies, and uncertain sends are not repeated', async () => {
  const { window, calls } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  await adapter.refresh(true);
  adapter.select('office', true);
  adapter.select('studio', true);
  const prefix = 'http://127.0.0.1:4000/api/v1';
  const query = `${prefix}/sessions?hosts=include&page_size=1`;
  let result = await (await window.fetch(query)).json();
  const ids = [];
  while (result.data.items.length) {
    ids.push(result.data.items[0].id);
    if (!result.data.has_more) break;
    result = await (await window.fetch(`${query}&page_token=${result.data.next_page_token}`)).json();
  }
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.includes('same'));
  const path = `${prefix}/hosts/${remoteA}/proxy/api/v1/sessions/${remoteId(remoteA, 'same')}/prompts`;
  const payload = { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ prompt_id:'sender-request', content:[] }) };
  const first = await window.fetch(path,payload);
  const second = await window.fetch(path,payload);
  assert.equal(first.status,503);
  assert.equal(second.status,503);
  assert.equal(calls.filter(([verb, name]) => verb === 'POST' && name.endsWith('/prompts')).length, 1);
  assert.ok(calls.filter(([verb, name]) => verb === 'GET' && name.endsWith('/prompts')).length >= 1);
});

test('URL prompt IDs survive scoped requests and uncertain delivery only queries the owning queue', async (t) => {
  const { window } = fixtureWindow();
  const original = window.fetch;
  const writes = [];
  const reads = [];
  const accepted = { prompt_id: 'p_01', user_message_id: 'u_01', status: 'running' };
  let queue = { active: accepted, queued: [] };
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input.url ?? input);
    if (init?.method === 'PUT') {
      writes.push([pathname, JSON.parse(init.body)]);
      if (pathname.endsWith('/p_01')) throw new Error('simulated link loss');
      if (pathname.endsWith('/p_02')) return Response.json({}, { status: 503 });
      if (pathname.endsWith('/p_03')) return new Response('{', { headers: { 'content-type': 'application/json' } });
      return Response.json({ code: 0, data: { prompt_id: 'p_04', status: 'queued' } });
    }
    if (pathname.endsWith('/prompts')) { reads.push(pathname); return Response.json({ code: 0, data: queue }); }
    return original(input, init);
  };
  const adapter = installRemoteAdapter(window);
  t.after(() => adapter.dispose());
  await adapter.refresh(true);
  adapter.select('office', true);
  const prefix = 'http://127.0.0.1:4000/api/v1';
  const session = remoteId(remoteA, 'same');
  const path = prefix + '/hosts/' + remoteA + '/proxy/api/v1/sessions/' + session + '/prompts/';
  const list = '/rc/account/office/sessions/same/prompts';
  const payload = { method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ delivery: 'auto', content: [{ type: 'file', file_id: remoteId(remoteA, 'file') }] }) };
  const send = async (url) => (await window.fetch(url, payload)).json();
  assert.deepEqual((await send(path + 'p_01')).data, accepted);
  assert.deepEqual((await send(path.replace(session, 'same') + 'p_01')).data, accepted);
  assert.deepEqual(writes, [[list + '/p_01', { delivery: 'auto', content: [{ type: 'file', file_id: 'file' }] }]]);
  assert.deepEqual(reads, [list, list]);
  queue = { queued: [{ prompt_id: 'p_02', status: 'queued' }] };
  assert.equal((await send(path + 'p_02')).data.status, 'queued');
  assert.match((await send(path + 'p_03')).msg, /uncertain/);
  assert.match((await send(path + 'p_03')).msg, /uncertain/);
  assert.equal((await send(path + 'p_04')).data.prompt_id, 'p_04');
  assert.equal((await send(prefix + '/sessions/local/prompts/p_04')).msg, 'cross-device-id');
  assert.equal((await send(path.replace(remoteA, remoteB) + 'p_04')).code, 50301);
  assert.deepEqual(writes.map(([url]) => url), ['p_01', 'p_02', 'p_03', 'p_04'].map((id) => list + '/' + id));
});

test('1.7.2 forwards a first prompt, queue controls, cancellation and thinking blocks without rewriting prompt data', async t => {
  const { window } = fixtureWindow();
  const fetch = window.fetch;
  const writes = [];
  const blocks = [
    { type: 'thinking', thinking: 'fixture', signature: 'fixture-signature' },
    { type: 'redacted_thinking', data: 'fixture-opaque' },
  ];
  window.fetch = async (input, init) => {
    const url = new URL(input.url ?? input);
    if (!url.pathname.startsWith('/rc/account/office/sessions/same')) return fetch(input, init);
    writes.push([init.method, url.pathname, JSON.parse(init.body)]);
    return Response.json({ code: 0, data: { prompt_id: 'msg_1', status: 'running' } });
  };
  const adapter = installRemoteAdapter(window);
  t.after(() => adapter.dispose());
  await adapter.refresh(true);
  adapter.select('office', true);
  const same = remoteId(remoteA, 'same');
  const url = 'http://127.0.0.1:4000/api/v1/hosts/' + remoteA + '/proxy/api/v1/sessions/' + same;
  const prompt = { content: [{ type: 'text', text: 'fixture' }], delivery: 'auto',
    metadata: { 'kimiWeb.promptId': 'msg_1', 'kimiWeb.composerSnapshot': { text: 'fixture' } } };
  const actions = [
    ['PUT', '/prompts/msg_1', prompt], ['PUT', '/prompts/msg_2', { ...prompt, delivery: 'queue', metadata: {} }],
    ['POST', '/prompts:steer', { prompt_ids: ['msg_2'] }],
    ['POST', '/agents/main/queue/msg_2:move', { before_prompt_id: 'msg_3' }],
    ['POST', '/agents/main/queue/msg_2:abort', {}], ['POST', ':cancel', { include_background: false }],
  ];
  for (const [method, path, body] of actions) {
    const response = await window.fetch(url + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(writes, actions.map(([method, path, body]) => [method, '/rc/account/office/sessions/same' + path, body]));
  const frame = tagRemote({ session_id: 'same', item: { content: blocks } }, remoteA);
  assert.equal(frame.session_id, same);
  assert.deepEqual(JSON.parse(JSON.stringify(frame.item.content)), blocks);
});

test('delivery diagnostics record the PUT prompt ID from the URL, leaving other operations alone', async () => {
  const origin = 'http://127.0.0.1:4000';
  const window = { fetch: async () => Response.json({ code: 50301, msg: 'Remote send result is uncertain.' }, { status: 503 }) };
  const errors = [];
  const release = observePromptDelivery(createPatchManager(window), () => origin, { delivery: (...args) => errors.push(args) });
  const route = origin + '/api/v1/hosts/' + remoteA + '/proxy/api/v1/sessions/same/prompts/';
  await window.fetch(new Request(route + 'p_05', { method: 'PUT', body: '{}' }));
  await window.fetch(route + 'p_06:abort', { method: 'PUT', body: '{}' });
  await window.fetch(origin + '/api/v1/sessions/local/prompts', { method: 'POST', body: '{"prompt_id":"legacy"}' });
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const detail = { code: 'KAP-50301', http: 503, uncertain: true };
  assert.deepEqual(errors, [[remoteId(remoteA, 'same'), 'p_05', detail], ['local', 'legacy', detail]]);
});

test('native workspace aggregation retains the selected offline device cache', async () => {
  const { window, calls, disconnectOffice } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  await adapter.refresh(true);
  adapter.select('office', true);
  await adapter.load(remoteA);

  disconnectOffice();
  await adapter.refresh(true);
  calls.length = 0;
  const workspaces = 'http://127.0.0.1:4000/api/v1/workspaces';
  const ids = async () => (await (await window.fetch(workspaces)).json()).data.items.map((item) => item.id);
  assert.deepEqual(await ids(), ['proj', remoteId(remoteA, 'proj')]);
  assert.deepEqual(calls, [['GET', '/api/v1/workspaces', '']]);

  adapter.select('office', false);
  assert.deepEqual(await ids(), ['proj']);
});

test('backend outages keep previous device status separate from current connectivity', async () => {
  const { window, setBridge, setOfficeProjects, disconnectOffice } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  const device = () => adapter.describe().devices.find(({ id }) => id === 'office');
  await adapter.refresh(true);
  adapter.select('office', true);
  setOfficeProjects(false);
  const loading = adapter.load(remoteA);
  assert.equal(device().load, 'loading');
  await assert.rejects(loading, /remote-list-unavailable/);
  assert.equal(device().load, 'failed');
  assert.equal(device().status, 'online');
  setOfficeProjects(true);
  await adapter.load(remoteA);
  assert.equal(device().load, 'loaded');

  setBridge(false);
  await adapter.refresh(true);
  assert.equal(device().status, 'disconnected');
  assert.equal(device().lastStatus, 'online');
  assert.equal(adapter.describe().hosts[0].status, 'disconnected');
  assert.ok(adapter.describe().snapshots.has(remoteA));

  disconnectOffice();
  setBridge(true);
  await adapter.refresh(true);
  assert.equal(device().status, 'offline');
  assert.equal(device().lastStatus, undefined);
});

test('unchanged polls do not trigger host probes, offline devices never forward, reconnect replaces only their subscriptions', async t => {
  const { window, calls, disconnectOffice, reconnectOffice } = fixtureWindow();
  const opened = [];
  class Socket extends EventTarget {
    constructor(url) { super(); this.url = String(url); this.sent = []; this.readyState = 1; opened.push(this); }
    send(value) { this.sent.push(JSON.parse(value)); }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  }
  window.WebSocket = Socket;
  window.MessageEvent = MessageEvent;
  const prefix = 'http://127.0.0.1:4000/api/v1';
  const url = host => prefix + '/hosts/' + host + '/proxy/api/v1';
  const subscribe = host => new window.WebSocket(url(host).replace('http:', 'ws:') + '/ws');
  const original = window.fetch;
  const adapter = installRemoteAdapter(window);
  t.after(() => adapter.dispose());
  const local = new window.WebSocket(prefix.replace('http:', 'ws:') + '/ws');
  const events = [];
  local.addEventListener('message', event => events.push(JSON.parse(event.data)));
  await adapter.refresh(true);
  adapter.select('office', true);
  adapter.select('studio', true);
  await adapter.load(remoteA);
  const snapshot = adapter.describe().snapshots.get(remoteA);
  const office = subscribe(remoteA);
  const studio = subscribe(remoteB);
  const ssh = subscribe('ssh-id');
  const frame = { type: 'subscribe', session_id: remoteId(remoteA, 'same') };
  office.send(JSON.stringify(frame));
  office.send(JSON.stringify({ ...frame, session_id: remoteId(remoteB, 'same') }));
  local.send(JSON.stringify(frame));
  assert.deepEqual(office.sent, [{ type: 'subscribe', session_id: 'same' }]);
  assert.deepEqual(local.sent, []);
  assert.match(office.url, /\/rc\/account\/office\/ws$/);
  assert.match(ssh.url, /\/hosts\/ssh-id\/proxy\/api\/v1\/ws$/);
  events.length = 0;
  await adapter.refresh(true);
  assert.equal(events.length, 0);
  disconnectOffice();
  await adapter.refresh(true);
  assert.equal(events.length, 1);
  assert.equal(events[0].hosts.find(h => h.id === remoteA).status, 'disconnected');
  assert.deepEqual([office.readyState, studio.readyState, ssh.readyState], [3, 1, 1]);
  calls.length = 0;
  for (const path of ['/auth', '/meta', '/sessions/same', '/workspaces']) {
    assert.equal((await (await window.fetch(url(remoteA) + path)).json()).msg, 'device-offline');
  }
  assert.equal((await window.fetch(url(remoteA) + '/sessions/same/prompts/p', { method: 'PUT', body: '{}' })).status, 503);
  assert.throws(() => subscribe(remoteA), { name: 'NetworkError' });
  assert.throws(() => new window.XMLHttpRequest().open('POST', url(remoteA) + '/files'), { name: 'NetworkError' });
  assert.equal(opened.length, 4);
  assert.deepEqual(calls, []);
  await window.fetch(url('ssh-id') + '/auth');
  await window.fetch(prefix + '/meta');
  assert.deepEqual(calls.map(row => row[1]), ['/api/v1/hosts/ssh-id/proxy/api/v1/auth', '/api/v1/meta']);
  reconnectOffice();
  await adapter.refresh(true);
  await adapter.load(remoteA);
  assert.notEqual(adapter.describe().snapshots.get(remoteA), snapshot);
  assert.equal(events.length, 2);
  const replacement = subscribe(remoteA);
  const messages = [];
  replacement.addEventListener('message', e => messages.push(JSON.parse(e.data)));
  replacement.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event.session.work', session_id: 'same' }) }));
  assert.deepEqual(messages, [{ type: 'event.session.work', session_id: frame.session_id }]);
  assert.deepEqual(replacement.sent, []);
  assert.equal(calls.some(([verb]) => verb !== 'GET'), false);
  adapter.select('office', false);
  assert.equal(replacement.readyState, 3);
  await adapter.dispose();
  assert.equal(studio.readyState, 3);
  assert.equal(ssh.readyState, 1);
  assert.equal(window.WebSocket, Socket);
  assert.equal(window.fetch, original);
});

test('device probe failure is isolated, backed off and recovers through read-only checks', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { window, disconnectOffice, reconnectOffice } = fixtureWindow();
  const fetch = window.fetch;
  let mode = 'auth-only';
  const probes = [];
  window.fetch = async (input, init) => {
    const path = new URL(input.url ?? input).pathname;
    if (!/^\/rc\/account\/office\/(auth|meta|healthz)$/.test(path)) return fetch(input, init);
    probes.push([init.method ?? 'GET', path]);
    if (mode === 'auth-only' && path.endsWith('/auth')) return Response.json({}, { status: 503 });
    if (mode === 'timeout') throw new DOMException('timed out', 'TimeoutError');
    if (mode === '503') return Response.json({ error: 'connection-lost' }, { status: 503 });
    return Response.json({ code: 0, data: { ok: true } });
  };
  const adapter = installRemoteAdapter(window);
  t.after(() => adapter.dispose());
  const device = () => adapter.describe().devices.find(d => d.id === 'office');
  const prefix = 'http://127.0.0.1:4000/api/v1/hosts/' + remoteA + '/proxy/api/v1';
  await adapter.refresh(true);
  adapter.select('office', true);
  adapter.select('studio', true);
  await window.fetch(prefix + '/auth');
  assert.equal(device().status, 'online');
  assert.deepEqual(probes.splice(0).map(entry => entry[1]), ['/rc/account/office/auth', '/rc/account/office/healthz']);
  mode = 'timeout';
  assert.equal((await window.fetch(prefix + '/meta')).status, 503);
  assert.equal(device().status, 'disconnected');
  assert.equal(device().lastStatus, 'online');
  assert.equal(adapter.describe().hosts.find(h => h.id === remoteB).status, 'ready');
  await window.fetch(prefix + '/meta');
  await window.fetch(prefix + '/auth');
  t.mock.timers.tick(9_000);
  await adapter.refresh();
  assert.equal(probes.length, 2);
  mode = '503';
  t.mock.timers.tick(9_000);
  await adapter.refresh();
  assert.equal(device().status, 'disconnected');
  t.mock.timers.tick(13_000);
  await adapter.refresh();
  assert.equal(probes.length, 3);
  disconnectOffice();
  await adapter.refresh(true);
  assert.equal(device().status, 'offline');
  assert.equal(probes.length, 3);
  reconnectOffice();
  await adapter.refresh(true);
  await adapter.load(remoteA);
  await window.fetch(prefix + '/auth');
  assert.equal(device().status, 'disconnected');
  mode = 'ok';
  await adapter.refresh(true);
  await adapter.load(remoteA);
  assert.equal(device().status, 'online');
  assert.equal(device().load, 'loaded');
  assert.deepEqual(probes.map(([method, path]) => method + path.slice(path.lastIndexOf('/'))),
    ['GET/meta', 'GET/healthz', 'GET/healthz', 'GET/auth', 'GET/healthz', 'GET/healthz']);
});

test('an explicit offline rejection before the next inventory poll stops probes and does not replay the prompt', async t => {
  const { window, calls } = fixtureWindow();
  const fetch = window.fetch;
  let submissions = 0;
  window.fetch = async (input, init) => {
    if (new URL(input.url ?? input).pathname === '/rc/account/office/sessions/same/prompts/msg_1') {
      submissions++;
      return Response.json({ error: 'device-offline' }, { status: 503 });
    }
    return fetch(input, init);
  };
  const adapter = installRemoteAdapter(window);
  t.after(() => adapter.dispose());
  await adapter.refresh(true);
  adapter.select('office', true);
  calls.length = 0;
  const base = 'http://127.0.0.1:4000/api/v1/hosts/' + remoteA + '/proxy/api/v1';
  const send = await window.fetch(base + '/sessions/same/prompts/msg_1', { method: 'PUT', body: '{}' });
  assert.equal((await send.json()).msg, 'device-offline');
  assert.equal((await (await window.fetch(base + '/meta')).json()).msg, 'device-offline');
  assert.equal(adapter.describe().devices.find(d => d.id === 'office').status, 'offline');
  assert.deepEqual(calls, []);
  await adapter.refresh(true);
  await adapter.load(remoteA);
  assert.equal(submissions, 1);
  assert.equal(calls.some(([, path]) => path.endsWith('/prompts')), false);
});

test('a disconnected request cannot replace the new catalog after the same device comes back', async t => {
  const { window, disconnectOffice, reconnectOffice } = fixtureWindow();
  const fetch = window.fetch;
  let release;
  let started;
  const pending = new Promise(resolve => { started = resolve; });
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input.url ?? input);
    if (!release && pathname === '/rc/account/office/workspaces') {
      started();
      await new Promise(resolve => { release = resolve; });
      return Response.json({ code: 0, data: { items: [] } });
    }
    return fetch(input, init);
  };
  const adapter = installRemoteAdapter(window);
  t.after(() => adapter.dispose());
  await adapter.refresh(true);
  adapter.select('office', true);
  const slow = adapter.load(remoteA);
  await pending;
  disconnectOffice();
  await adapter.refresh(true);
  reconnectOffice();
  await adapter.refresh(true);
  await adapter.load(remoteA);
  release();
  await slow;
  assert.equal(adapter.describe().snapshots.get(remoteA).projects[0].id, remoteId(remoteA, 'proj'));
});

test('native remote workspace paging preserves the owning device and its before_id cursor', async () => {
  const { window, calls } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  await adapter.refresh(true);
  adapter.select('office', true);
  const query = new URL('http://127.0.0.1:4000/api/v1/sessions?page_size=1');
  query.searchParams.set('workspace_id', remoteId(remoteA, 'proj'));
  const page = await (await window.fetch(query)).json();
  assert.equal(page.data.has_more, true);
  assert.equal(page.data.items[0].id, remoteId(remoteA, 'same'));

  query.searchParams.set('before_id', page.data.items[0].id);
  const older = await (await window.fetch(query)).json();
  assert.equal(older.data.has_more, false);
  assert.equal(older.data.items[0].id, remoteId(remoteA, 'older'));
  const request = calls.find(([, path, query]) => path.includes('/rc/account/office/sessions') && query.includes('before_id=same'));
  assert.ok(request);
});

test('remote progress uploads scope the returned file and preview raw attachment content', async () => {
  const { window, calls } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  await adapter.refresh(true);
  adapter.select('office', true);
  adapter.select('studio', true);
  const prefix = 'http://127.0.0.1:4000/api/v1';
  const upload = new window.XMLHttpRequest();
  upload.open('POST', prefix + '/hosts/' + remoteA + '/proxy/api/v1/files');
  upload.setRequestHeader('Authorization', 'Bearer native-credential');
  assert.equal(upload.url, 'http://127.0.0.1:4001/rc/account/office/files');
  assert.equal(upload.headers.authorization, 'Bearer ' + 'x'.repeat(43));
  const fileId = JSON.parse(upload.responseText).data.id;
  assert.equal(fileId, remoteId(remoteA, 'fixture-file'));
  const blobResponse = await window.fetch(prefix + '/files/' + fileId);
  assert.deepEqual(await blobResponse.json(), { sample: 'attachment content' });
  const send = await window.fetch(prefix + '/sessions/local-session/prompts', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: [{ type: 'file', file_id: fileId }] }),
  });
  assert.equal(send.status, 400);
  assert.ok(!calls.some((entry) => entry[0] === 'POST' && entry[1] === '/api/v1/sessions/local-session/prompts'));
});

test('global search keeps native indexes and reads older messages on the correct device after a 404', async () => {
  const { window, calls } = fixtureWindow();
  const adapter = installRemoteAdapter(window);
  await adapter.refresh(true);
  for (const id of ['office', 'studio', 'closed']) adapter.select(id, true);
  const result = await adapter.search('needle', new AbortController().signal);
  assert.deepEqual(result.sources, [
    { device: null, status: 'indexed' }, { device: 'Office', status: 'indexed' },
    { device: 'Studio', status: 'scanned' }, { device: 'Offline desk', status: 'offline' },
  ]);
  assert.deepEqual(result.items.map(({ id, history }) => [id, history]), [
    ['same', true], [remoteId(remoteA, 'same'), true], [remoteId(remoteB, 'same'), true],
  ]);
  assert.equal(result.items.at(-1).snippet, 'The needle was in an earlier reply.');
  assert.deepEqual(calls.filter(([, path]) => path.endsWith('/agents/main/turns')),
    [['GET', '/rc/account/studio/sessions/same/agents/main/turns', '?page_size=20']]);
  assert.ok(!calls.some((entry) => entry[1].includes('/rc/account/closed/')));
});

test('history search resumes session and turn pagination with bounded work and reports partial coverage', async () => {
  const requests = [];
  const sessions = Array.from({ length: 8 }, (_, i) => ({ id: `new-${i}`, title: `Recent ${i}` }));
  const envelope = (data) => Response.json({ code: 0, data });
  const target = { name: 'Studio', online: true, request(path) {
    const { pathname, searchParams: params } = new URL(path, 'http://fixture');
    requests.push([pathname, Object.fromEntries(params)]);
    if (pathname === '/search') return Response.json({ code: 404 }, { status: 404 });
    if (pathname === '/sessions') {
      if (params.has('query')) return envelope({ items: [] });
      if (!params.has('page_token')) return envelope({ items: [...sessions, { id: 'archived', archived: true },
        { id: 'child', parent_session_id: 'new-0' }], has_more: true, next_page_token: 'next-sessions' });
      assert.equal(params.get('page_token'), 'next-sessions');
      return envelope({ items: [{ id: 'old', title: 'Old chat' }], has_more: false });
    }
    if (pathname === '/sessions/new-0/agents/main/turns' && !params.has('before_ordinal')) {
      return envelope({ turns: [{ ordinal: 31, items: [{ type: 'tool_call', name: 'shell', output: 'a needle' }] }], has_more: true });
    }
    if (pathname === '/sessions/new-0/agents/main/turns') {
      assert.equal(params.get('before_ordinal'), '31');
      return envelope({ turns: [{ ordinal: 3, items: [{ type: 'user_message', text: 'a needle from an old turn' }] }], has_more: false });
    }
    if (pathname === '/sessions/old/agents/main/turns') {
      return envelope({ turns: [{ ordinal: 2, items: [{ type: 'assistant_message', text: 'a needle from an old chat' }] }] });
    }
    return envelope({ turns: [], has_more: false });
  } };

  const first = await searchAcrossDevices('needle', [target]);
  assert.deepEqual(first.items.map(({ id, snippet }) => [id, snippet]), [['new-0', 'a needle from an old turn']]);
  assert.deepEqual(first.sources, [{ device: 'Studio', status: 'scanned-partial' }]);
  assert.equal(requests.length, 2 + 8);
  const [rest, same] = await Promise.all([first.more(), first.more()]);
  assert.equal(rest, same);
  assert.deepEqual(rest.items.map(({ id }) => id), ['new-0', 'old']);
  assert.deepEqual(rest.sources, [{ device: 'Studio', status: 'scanned' }]);
  assert.equal(rest.more, undefined);
  assert.equal(requests.filter(([path]) => path.endsWith('/old/agents/main/turns')).length, 1);
  assert.ok(!requests.some(([path]) => path.includes('/archived/') || path.includes('/child/')));
});

test('history search retains summary results after read failures and stops a cancelled scan', async () => {
  const controller = new AbortController();
  let reads = 0;
  const target = { name: 'Studio', online: true, request(path) {
    reads++;
    if (path === '/search') return Response.json({ code: 404 }, { status: 404 });
    if (path.startsWith('/sessions?')) return Response.json({ code: 0, data: { items: [{ id: 'same', title: 'needle' }] } });
    return Response.json({ code: 50001 }, { status: 503 });
  } };
  const result = await searchAcrossDevices('needle', [target], controller.signal);
  assert.deepEqual(result.sources, [{ device: 'Studio', status: 'summary' }]);
  assert.deepEqual(result.items.map(({ id, history }) => [id, history]), [['same', false]]);
  assert.equal(result.more, undefined);
  controller.abort();
  await assert.rejects(searchAcrossDevices('needle', [target], controller.signal), { name: 'AbortError' });
  assert.equal(reads, 4);
});
