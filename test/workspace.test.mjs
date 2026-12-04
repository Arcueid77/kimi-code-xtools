import assert from 'node:assert/strict';
import test from 'node:test';
import { findStandaloneWorkspace, openStandaloneSession, standaloneRoot } from '../src/workspace.mjs';

const home = 'C:\\Users\\Example';
const root = standaloneRoot(home);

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
  workspaces.mkdirFs = async () => { throw new Error('folder already exists'); };
  workspaces.browseFs = async () => ({ path: normalized });
  assert.equal(findStandaloneWorkspace(workspaces, root).id, 'implicit-id');
  assert.equal(await openStandaloneSession(window, workspaces), 'standalone-id');
  assert.equal(calls[0][0], 'POST');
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
