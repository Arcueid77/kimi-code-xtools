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

function fixture({ origin = 'http://127.0.0.1:9999', sessionRoot = root } = {}) {
  const calls = [];
  const window = {
    location: { href: 'app://renderer/' },
    sessionStorage: { getItem: () => origin },
    localStorage: { getItem: () => null },
    async fetch(url, request) {
      calls.push([request.method, url.href, JSON.parse(request.body)]);
      return { ok: true, json: async () => ({ code: 0, data: { id: 'standalone-id', workspace_root: sessionRoot } }) };
    },
    history: { pushState(_state, _unused, url) { calls.push(['navigation', url.pathname]); } },
    PopStateEvent: Event,
    dispatchEvent(event) { calls.push(['event', event.type]); },
  };
  const workspaces = {
    fsHome: home,
    workspaces: [{ id: 'existing', root: 'D:\\project', kind: 'managed', additionalDirs: [] }],
    async mkdirFs(path) { calls.push(['mkdir', path]); },
  };
  return { calls, window, workspaces };
}

test('opens a session using only the dedicated root and the native session route', async () => {
  const { calls, window, workspaces } = fixture();
  await openStandaloneSession(window, workspaces);
  assert.deepEqual(calls, [
    ['mkdir', root],
    ['POST', 'http://127.0.0.1:9999/api/v1/sessions', { workspace_root: root, environment_id: 'local' }],
    ['navigation', '/sessions/standalone-id'],
    ['event', 'popstate'],
  ]);
});

test('reuses the existing implicit directory and accepts either Windows separator style', async () => {
  const normalized = root.replaceAll('\\', '/');
  const { calls, window, workspaces } = fixture({ sessionRoot: normalized });
  workspaces.workspaces.push({ id: 'implicit-id', root: normalized, kind: 'implicit', additionalDirs: [] });
  workspaces.mkdirFs = async () => assert.fail('an existing implicit workspace does not need mkdir');
  workspaces.browseFs = async () => assert.fail('an existing implicit workspace does not need browse');
  assert.equal(findStandaloneWorkspace(workspaces, root).id, 'implicit-id');
  assert.equal(await openStandaloneSession(window, workspaces), 'standalone-id');
  assert.equal(calls[0][0], 'POST');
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
  assert.deepEqual(calls.slice(0, -1).map(([action]) => action), ['path-not-found', 'mkdir', 'POST', 'navigation']);
  assert.deepEqual(calls.at(-1), ['event', 'popstate']);
});

test('leaves existing managed projects and remote backends out of the standalone flow', async () => {
  const local = fixture();
  local.workspaces.workspaces.push({ id: 'managed-id', root, kind: 'managed', additionalDirs: [] });
  assert.equal(findStandaloneWorkspace(local.workspaces, root), undefined);
  await assert.rejects(openStandaloneSession(local.window, local.workspaces), /already in use/);
  assert.deepEqual(local.calls, []);

  const remote = fixture({ origin: 'https://example.test' });
  await assert.rejects(openStandaloneSession(remote.window, remote.workspaces), /local Kimi service/);
  assert.deepEqual(remote.calls, []);
});

test('does not navigate to a session returned under another workspace root', async () => {
  const { calls, window, workspaces } = fixture({ sessionRoot: 'D:\\project' });
  await assert.rejects(openStandaloneSession(window, workspaces), /standalone session unavailable/);
  assert.deepEqual(calls.map(([action]) => action), ['mkdir', 'POST']);
});
