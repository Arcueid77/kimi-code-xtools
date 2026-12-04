import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { installRemoteAdapter } from '../src/remote-adapter.mjs';
import { originalBody, originalPath, remoteHost, remoteId, tagRemote } from '../src/remote-identity.mjs';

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

test('requires the local capability, proxies authorized device streams and closes them on account change', async (context) => {
  const base = await realpath(tmpdir());
  const stateDir = await mkdtemp(join(base, 'xtools-bridge-test-'));
  assert.equal(await realpath(stateDir), stateDir);
  context.after(() => rm(stateDir, { recursive: true, force: true }));
  let account = 'account';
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
    async request(_account, path) { requested.push(path); return Response.json({ code: 0, data: {} }); },
  };
  const bridge = await startRemoteBridge({ stateDir, relay, Socket: RelaySocket,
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

function fixtureWindow() {
  const calls = [];
  const storage = new Map();
  const window = {
    location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:4000' },
    sessionStorage: { getItem: () => null },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    async fetch(input, init) {
      const url = new URL(input.url ?? input);
      const method = init?.method ?? input.method ?? 'GET';
      calls.push([method, url.pathname, url.search]);
      if (url.pathname.endsWith('/fs:home')) return Response.json({ data: { home: 'C:/Example' } });
      if (url.pathname.endsWith('/fs:content')) return Response.json({ version: 1, port: 4001, secret: 'x'.repeat(43) });
      if (url.pathname === '/state') return Response.json({ account:'account', devices:[{ id:'office', online:true }, { id:'studio', online:true }] });
      if (url.pathname.endsWith('/prompts') && method === 'POST') throw new Error('simulated link loss');
      const session = (id, stamp) => ({ id, workspace_id:'proj', title:'Duplicate name', updated_at:stamp });
      if (url.pathname.endsWith('/sessions')) {
        const response = url.pathname.includes('/rc/') ? [session('same',3)] : [session('same',2)];
        return Response.json({ code:0, data:{ items:response, has_more:false } });
      }
      return Response.json({ code:0, data:{ items:[], hosts:[] } });
    },
  };
  return { window, calls };
}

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
