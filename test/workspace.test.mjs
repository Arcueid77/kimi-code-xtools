import assert from 'node:assert/strict';
import test from 'node:test';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { findStandaloneWorkspace, hasStandaloneDefaultName, isRemoteStandaloneWorkspace, openStandaloneSession, standaloneRoot } from '../src/workspace.mjs';

const home = 'C:\\Users\\Example';
const root = standaloneRoot(home);

test('recognizes a remote implicit standalone group and preserves custom names', () => {
  const hostId = remoteHost('account', 'device');
  const workspace = { id: remoteId(hostId, 'workspace'), hostId, kind: 'implicit', root, additionalDirs: [] };
  assert.ok(isRemoteStandaloneWorkspace(workspace));
  assert.ok(isRemoteStandaloneWorkspace({ ...workspace, root: '/home/example/.kimi-code-xtools-standalone/' }));
  assert.ok(hasStandaloneDefaultName({ ...workspace, name: '.kimi-code-xtools-standalone' }));
  assert.ok(hasStandaloneDefaultName({ ...workspace, name: root.replaceAll('\\', '/') }));
  assert.equal(hasStandaloneDefaultName({ ...workspace, name: 'My notes' }), false);
  assert.equal(isRemoteStandaloneWorkspace({ ...workspace, kind: 'managed' }), false);
  assert.equal(isRemoteStandaloneWorkspace({ ...workspace, hostId: remoteHost('account', 'other') }), false);
  assert.equal(isRemoteStandaloneWorkspace({ ...workspace, additionalDirs: ['D:/project'] }), false);
  assert.equal(isRemoteStandaloneWorkspace({ ...workspace, root: `${root}-backup` }), false);
});

function fixture({ origin = 'http://127.0.0.1:9999', sessionRoot = root, mkdirCode = 0 } = {}) {
  const calls = [];
  const window = {
    location: { href: 'app://renderer/' },
    sessionStorage: { getItem: () => origin },
    localStorage: { getItem: () => null },
    async fetch(url, request) {
      const target = new URL(url);
      const body = request.body === undefined ? undefined : JSON.parse(request.body);
      calls.push([request.method, target.href, body]);
      switch (target.pathname) {
        case '/api/v1/fs:home': return Response.json({ code: 0, data: { home } });
        case '/api/v1/fs:mkdir': return Response.json({ code: mkdirCode, data: body }, { status: mkdirCode ? 409 : 200 });
        case '/api/v1/fs:browse': return Response.json({ code: 0, data: { path: target.searchParams.get('path') } });
        case '/api/v1/sessions': return Response.json({ code: 0, data: { id: 'standalone-id', workspace_root: sessionRoot } });
        default: assert.fail('unexpected KAP endpoint');
      }
    },
    history: { pushState(_state, _unused, url) { calls.push(['navigation', url.pathname]); } },
    PopStateEvent: Event,
    dispatchEvent(event) { calls.push(['event', event.type]); },
  };
  const workspaces = {
    fsHome: home,
    workspaces: [{ id: 'existing', root: 'D:\\project', kind: 'managed', additionalDirs: [] }],
  };
  return { calls, window, workspaces };
}

test('opens a session using only the dedicated root and the native session route', async () => {
  const { calls, window, workspaces } = fixture();
  await openStandaloneSession(window, workspaces);
  assert.deepEqual(calls, [
    ['POST', 'http://127.0.0.1:9999/api/v1/fs:mkdir', { path: root }],
    ['POST', 'http://127.0.0.1:9999/api/v1/sessions', { workspace_root: root, environment_id: 'local' }],
    ['navigation', '/sessions/standalone-id'],
    ['event', 'popstate'],
  ]);
  calls.length = 0;
  await openStandaloneSession(window, workspaces);
  assert.deepEqual(calls.map(([method, url]) => [method, url]), [
    ['POST', 'http://127.0.0.1:9999/api/v1/sessions'], ['navigation', '/sessions/standalone-id'], ['event', 'popstate'],
  ]);
});

test('reuses the existing implicit directory and accepts either Windows separator style', async () => {
  const normalized = root.replaceAll('\\', '/');
  const { calls, window, workspaces } = fixture({ sessionRoot: normalized });
  workspaces.workspaces.push({ id: 'implicit-id', root: normalized, kind: 'implicit', additionalDirs: [] });
  assert.equal(findStandaloneWorkspace(workspaces, root).id, 'implicit-id');
  assert.equal(await openStandaloneSession(window, workspaces), 'standalone-id');
  assert.deepEqual(calls.map(([action, url]) => [action, url]), [
    ['POST', 'http://127.0.0.1:9999/api/v1/sessions'], ['navigation', '/sessions/standalone-id'], ['event', 'popstate'],
  ]);
});

test('prepares the directory with local KAP when the native store has no filesystem methods', async () => {
  const { calls, window, workspaces } = fixture({ mkdirCode: 40900 });
  workspaces.fsHome = null;
  await openStandaloneSession(window, workspaces);
  const browse = 'http://127.0.0.1:9999/api/v1/fs:browse?' + new URLSearchParams({ path: root });
  assert.deepEqual(calls.slice(0, 4), [
    ['GET', 'http://127.0.0.1:9999/api/v1/fs:home', undefined],
    ['POST', 'http://127.0.0.1:9999/api/v1/fs:mkdir', { path: root }],
    ['GET', browse, undefined],
    ['POST', 'http://127.0.0.1:9999/api/v1/sessions', { workspace_root: root, environment_id: 'local' }],
  ]);
});

test('only a verified missing directory can retry the known-root session creation', async () => {
  const { calls, window, workspaces } = fixture();
  workspaces.workspaces.push({ id: 'implicit-id', root, kind: 'implicit', additionalDirs: [] });
  const create = window.fetch;
  let first = true;
  window.fetch = async (url, request) => {
    if (!first) return create(url, request);
    first = false;
    calls.push(['path-not-found']);
    return { ok: false, json: async () => ({ code: 40409 }) };
  };
  await openStandaloneSession(window, workspaces);
  assert.deepEqual(calls.map(([action, url]) => [action, url]), [
    ['path-not-found', undefined],
    ['POST', 'http://127.0.0.1:9999/api/v1/fs:mkdir'],
    ['POST', 'http://127.0.0.1:9999/api/v1/sessions'],
    ['navigation', '/sessions/standalone-id'], ['event', 'popstate'],
  ]);
});

test('a failed session request with another error cannot trigger a duplicate create', async () => {
  const { calls, window, workspaces } = fixture();
  workspaces.workspaces.push({ id: 'implicit-id', root, kind: 'implicit' });
  window.fetch = async (url) => {
    calls.push(new URL(url).pathname);
    return Response.json({ code: 50000 }, { status: 500 });
  };
  await assert.rejects(openStandaloneSession(window, workspaces), { code: 50000 });
  assert.deepEqual(calls, ['/api/v1/sessions']);
});

test('leaves existing managed projects and remote backends out of the standalone flow', async () => {
  const local = fixture();
  local.workspaces.workspaces.push({ id: 'managed-id', root, kind: 'managed', additionalDirs: [] });
  assert.equal(findStandaloneWorkspace(local.workspaces, root), undefined);
  await assert.rejects(openStandaloneSession(local.window, local.workspaces), /already in use/);
  assert.deepEqual(local.calls, []);

  for (const origin of ['https://example.test', 'http://fixture@127.0.0.1:9999']) {
    const remote = fixture({ origin });
    await assert.rejects(openStandaloneSession(remote.window, remote.workspaces), /local-kap-unavailable/);
    assert.deepEqual(remote.calls, []);
  }
});

test('does not navigate to a session returned under another workspace root', async () => {
  const { calls, window, workspaces } = fixture({ sessionRoot: 'D:\\project' });
  await assert.rejects(openStandaloneSession(window, workspaces), /standalone session unavailable/);
  assert.deepEqual(calls.map(([action, url]) => [action, url]), [
    ['POST', 'http://127.0.0.1:9999/api/v1/fs:mkdir'], ['POST', 'http://127.0.0.1:9999/api/v1/sessions'],
  ]);
});
