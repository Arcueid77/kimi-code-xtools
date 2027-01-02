import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { accessProjectFiles, previewLimit, projectFilePath } from '../src/project-files.mjs';
import { draftProject, projectReader } from '../src/project-file-panel.mjs';
import { listParallelFiles, selectedPaths } from '../src/parallel-file-picker.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';

const file = { path: 'note.md', name: 'note.md', kind: 'file', size: 5, etag: '1' };
const signal = AbortSignal.timeout(60_000);
const draft = { id: 'a', root: 'C:/Test' };

test('parallel selection lists names only, uses the verified Windows project and normalizes pasted paths', async () => {
  const project = { ...draft, session: 'session_local' };
  const requests = [];
  const options = { context: () => project, kap: async (route, { body }) => {
    requests.push(route);
    assert.equal(body.workspace, 'C:\\Test');
    assert.equal(body.allow_external_symlinks, false);
    return { items: [file, { kind: 'symlink', name: 'link', path: 'link' }] };
  } };
  const list = await listParallelFiles(options, { ...project, root: 'c:\\test' }, '', signal);
  assert.deepEqual(list.items, [file]);
  await assert.rejects(listParallelFiles(options, project, '../other', signal));
  assert.deepEqual(requests, ['/workspace/fs:list']);
  assert.deepEqual(selectedPaths(' src\\a.ts \r\nsrc/a.ts\n\nREADME.md '), ['src/a.ts', 'README.md']);
});

test('parallel browsing stays on the session host and discards a late page after a session change', async () => {
  const host = remoteHost('a', 'studio');
  const project = { host, id: remoteId(host, 'ws'), session: remoteId(host, 'session_one'), root: '/srv/app' };
  let current = project, calls = 0;
  const options = { context: () => current, kap: assert.fail, remote: { projectBrowser(id) {
    assert.equal(id, host);
    return { async files(ws, root, input) {
      calls++;
      assert.equal(ws, project.id);
      assert.equal(root, project.root);
      assert.deepEqual(input, { action: 'list', path: 'src' });
      if (calls === 2) current = { ...project, session: remoteId(host, 'session_two') };
      return { items: [] };
    } };
  } } };
  const browse = target => listParallelFiles(options, target, 'src', signal);
  for (const mismatch of [{ host: undefined }, { id: 'ws' }, { root: '/srv/App' }, { session: 'session_one' }]) {
    await assert.rejects(browse({ ...project, ...mismatch }), /project-changed/);
  }
  assert.equal(calls, 0);
  assert.deepEqual(await browse(project), { items: [] });
  await assert.rejects(browse(project), /project-changed/);
  assert.equal(calls, 2);
});

test('draft selection needs no active session and rejects stale, SSH and mixed-host IDs', () => {
  const view = { activeId: draft.id, items: [draft] };
  assert.equal(draftProject(view).root, draft.root);
  assert.equal(draftProject(view, 'session'), undefined);
  assert.equal(draftProject(view, undefined, 'opening'), undefined);
  assert.equal(draftProject({ ...view, visible: { ...draft, hostId: 'ssh' } }), undefined);
  assert.equal(draftProject({ ...view, visible: { ...draft, id: 'stale' } }), undefined);
  assert.equal(draftProject({ items: [] }), undefined);
  const host = remoteHost('a', 'pc');
  const id = remoteId(host, 'project');
  assert.equal(draftProject({ activeId: id, items: [{ id, root: '/tmp' }] }), undefined);
  assert.equal(draftProject({ activeId: id, items: [{ id, root: '/tmp', hostId: host }] }).host, host);
});

test('read-only file walk rejects traversal, symlinks, invalid entries, binary, oversized and changed files', async () => {
  for (const path of ['../secret', '/file', 'src/../file', 'D:/file', 'src//file', 'src\\file', '.env', 'file:stream', 'NUL']) {
    assert.equal(projectFilePath(draft.root, path), undefined, path);
  }
  let entry = file;
  let text = 'hello';
  let reads = 0;
  const kap = async (path, { body }) => {
    if (path === '/workspace/fs:list') {
      assert.equal(body.allow_external_symlinks, false);
      return { items: [entry, { name: 'out', path: 'out', kind: 'symlink' }, { ...file, path: '../note.md' }] };
    }
    assert.equal(new URLSearchParams(path.split('?')[1]).get('path'), 'C:\\Test\\note.md');
    reads++;
    return new Response(text);
  };
  const read = path => accessProjectFiles(kap, draft.root, { action: 'read', path }, signal);
  assert.deepEqual((await accessProjectFiles(kap, draft.root, { action: 'list' }, signal)).items, [file]);
  await assert.rejects(read('out/note.md'));
  entry = { ...file, size: previewLimit + 1 };
  await assert.rejects(read(file.path));
  assert.equal(reads, 0);
  entry = file;
  assert.equal((await read(file.path)).text, 'hello');
  text = 'x\0zzz'; await assert.rejects(read(file.path));
  text = 'longer'; await assert.rejects(read(file.path));
  text = 'hello';
  let n = 0;
  await assert.rejects(accessProjectFiles(async (...args) => {
    if (++n === 3) entry = { ...file, etag: 'changed' };
    return kap(...args);
  }, draft.root, { action: 'read', path: file.path }, signal));
});

test('switching hosts during read discards results without local fallback', async () => {
  const host = remoteHost('a', 'office');
  const target = { ...draft, id: remoteId(host, 'id'), host };
  let current = target;
  const read = projectReader({ context: () => current, kap: assert.fail,
    remote: { projectBrowser(id) {
      assert.equal(id, host);
      return { files() { current = draft; return { text: 'private' }; } };
    } } }, target, signal);
  await assert.rejects(read({ action: 'read', path: 'note.md' }), /project-changed/);
  await assert.rejects(read({ action: 'list' }), /project-changed/);
});

test('authenticated remote preview resolves the actual project on its device and never exposes a raw file route', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'xtools-draft-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const paths = [];
  const relay = { clear() {}, devices: async () => ({ devices: [{ id: 'pc', online: true }] }),
    async request(account, route, init) {
      paths.push(route);
      assert.ok(route.startsWith('/devices/pc/api/v1/'));
      if (route.endsWith('/workspaces')) return Response.json({ code: 0, data: { items: [
        { id: 'id', root: '/project' }, { id: 'ssh', host_id: 'other', root: '/project' }] } });
      if (route.endsWith('/workspace/fs:list')) {
        assert.equal(JSON.parse(init.body).workspace, '/project');
        return Response.json({ code: 0, data: { items: [file] } });
      }
      assert.ok(route.endsWith('/fs:content?path=%2Fproject%2Fnote.md'));
      return new Response('hello');
    } };
  const bridge = await startRemoteBridge({ stateDir, relay, loadAccount: async () => ({ account: 'owner' }) });
  t.after(() => bridge.close());
  const base = 'http://127.0.0.1:' + bridge.endpoint.port + '/rc/owner/pc/';
  const headers = { origin: 'app://renderer', authorization: 'Bearer ' + bridge.endpoint.secret };
  const read = options => fetch(base + 'xtools/project-files', { method: 'POST', headers, body: JSON.stringify({
    action: 'read', workspace_id: 'id', root: '/project', path: 'note.md', ...options,
  }) });
  assert.equal((await fetch(base + 'fs:content?path=/project/note.md', { headers })).status, 405);
  for (const change of [{ workspace_id: 'ssh' }, { root: '/other' }, { path: '../note.md' }]) {
    assert.equal((await read(change)).status, 403);
  }
  assert.equal((await (await read({})).json()).data.text, 'hello');
  assert.equal(paths.filter(path => path.includes('fs:content')).length, 1);
});
