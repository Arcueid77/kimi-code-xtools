import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { createRemoteAdapter } from '../src/remote-adapter.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { hostProjectToggle } from '../src/remote-sidebar.mjs';
import { createScope } from '../src/feature-manager.mjs';
import { projectFolder, projectKey, projectPath } from '../src/remote-project.mjs';

const win = remoteHost('account', 'pc');
const linux = remoteHost('account', 'linux');
const kap = 'http://127.0.0.1:4000/api/v1';

test('project toggle follows native mixed, collapsed and expanded states on just one host', () => {
  const first = remoteId(win, 'same');
  const second = remoteId(win, 'next');
  const other = remoteId(linux, 'same');
  const closed = new Set([second, 'local']);
  const clicks = [];
  const event = new Event('click', { bubbles: true });
  function group(id, hostId) {
    return { props: { group: { workspace: { id, hostId } }, isCollapsed: key => closed.has(key) },
      emit(name, key, original) {
        assert.equal(name, 'groupClick');
        assert.equal(key, id);
        assert.equal(original, event);
        clicks.push(id);
        if (closed.has(id)) closed.delete(id);
        else closed.add(id);
      } };
  }
  const projects = new Map([[first, group(first, win)], [second, group(second, win)],
    [other, group(other, linux)], ['local', group('local')]]);
  const toggle = () => hostProjectToggle(win, projects);
  assert.equal(toggle().expand, false);
  toggle().onClick(event);
  assert.equal(event.cancelBubble, true);
  assert.deepEqual(clicks, [first]);
  assert.equal(toggle().expand, true);
  toggle().onClick(event);
  assert.deepEqual(clicks, [first, first, second]);
  assert.deepEqual([...closed], ['local']);
  assert.equal(toggle().expand, false);
  closed.add(first);
  toggle().onClick(event);
  assert.deepEqual(clicks, [first, first, second, second]);
  assert.deepEqual([...closed], ['local', first, second]);
});

test('project toggle skips absent, pinned, unsupported and replaced native groups', () => {
  const id = remoteId(win, 'project');
  const instance = { props: { group: { workspace: { id, hostId: win } } }, emit() { assert.fail('Stale toggle'); } };
  const projects = new Map([[id, instance]]);
  assert.equal(hostProjectToggle(win, new Map()), undefined);
  assert.equal(hostProjectToggle(win, projects), undefined);
  instance.props.isCollapsed = () => false;
  instance.props.inPinnedSection = true;
  assert.equal(hostProjectToggle(win, projects), undefined);
  instance.props.inPinnedSection = false;
  const action = hostProjectToggle(win, projects);
  instance.props.group.workspace.id = 'changed';
  action.onClick(new Event('click'));
  assert.equal(hostProjectToggle(win, projects), undefined);
  instance.props.group.workspace.id = id;
  instance.isUnmounted = true;
  action.onClick(new Event('click'));
  assert.equal(hostProjectToggle(win, projects), undefined);
});

test('directory validation follows the target OS and creates exactly one leaf', () => {
  assert.equal(projectPath('d:/Example/'), 'D:\\Example');
  assert.equal(projectFolder('C:\\', '测试 & app'), 'C:\\测试 & app');
  assert.equal(projectKey('D:/Repo/'), projectKey('d:\\repo'));
  assert.equal(projectFolder('/', 'Repo'), '/Repo');
  assert.notEqual(projectKey('/repo'), projectKey('/Repo'));
  assert.equal(projectFolder('/home', 'aux'), '/home/aux');
  for (const input of ['C:', '../project', 'c:relative', '//server/share', '\\\\?\\C:\\', '/project/../foo', '/bad\0']) {
    assert.equal(projectPath(input), undefined);
  }
  for (const name of ['..', '.', '', 'a/b', 'a\\b', 'NUL.log', 'com1', 'out:', 'bad.', 'path ', 'D:/', '\x01']) {
    assert.equal(projectFolder('C:/dev', name), undefined);
  }
});

// Use a real authenticated HTTP bridge and adapter, with only the upstream
// devices and native KAP bootstrap replaced. No desktop or SSH access.
async function fixture(t) {
  const stateDir = await mkdtemp(join(tmpdir(), 'xtools-remote-project-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const devices = [
    { id: 'pc', online: true, platform: 'win32' },
    { id: 'linux', online: true, platform: 'linux' },
    { id: 'off', online: false },
  ];
  const directories = {
    pc: ['C:\\Work', 'C:\\', 'D:\\', 'D:\\Repo', 'D:\\Repo\\src'],
    linux: ['/home', '/', '/home/Repo', '/home/repo'],
  };
  const projects = { pc: [], linux: [] };
  const writes = [];
  const local = [];
  const disabled = new Set(['remote.attachments', 'chat.cli-import']);
  const storage = new Map();
  const state = { account: 'account' };
  const ok = (data) => Response.json({ code: 0, data });
  const relay = {
    clear() {},
    async devices() { return { devices }; },
    async request(account, route, init) {
      const url = new URL(route, 'http://fixture');
      const [, device, path] = /^\/devices\/([^/]+)\/api\/v1(\/.*)$/.exec(url.pathname);
      const dirs = directories[device];
      if (path === '/oauth/usage') return ok({ kind: 'ok', device });
      if (path === '/auth') return ok({ providers_count: 1, device });
      if (path === '/sessions/recover') return ok({ id: 'recover', workspace_id: 'p', activity: 'idle', device });
      if (path === '/sessions/recover/agents/main/turns') return ok({ turns: [{ turn_id: device }] });
      if (path === '/sessions/recover/prompts') return ok({ active: null, queued: [], device });
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        writes.push([device, path, body, url.search]);
        if (path === '/fs:mkdir') {
          if (dirs.includes(body.path)) return Response.json({ code: 40919 });
          if (body.path.endsWith('private')) return Response.json({ code: 40411 });
          dirs.push(body.path);
          return ok({ path: body.path });
        }
        if (path === '/workspaces') {
          if (state.deny) return Response.json({ code: 40411 }, { status: 403 });
          const item = { id: 'project-' + projects[device].length, kind: 'managed', root: body.root };
          projects[device].push(item);
          if (state.uncertain) throw new Error('response lost');
          return ok(item);
        }
        throw new Error('unexpected write');
      }
      if (path === '/fs:browse') {
        const requested = url.searchParams.get('path') ?? dirs[0];
        if (requested === '/restricted') return Response.json({ code: 40411 });
        const current = dirs.find((item) => projectKey(item) === projectKey(requested));
        if (!current) return Response.json({ code: 40409 });
        const separator = device === 'pc' ? '\\' : '/';
        const parentOf = (item) => item === '/' || item.length === 3 && device === 'pc' ? null :
          item.slice(0, Math.max(device === 'pc' ? 3 : 1, item.lastIndexOf(separator)));
        return ok({ path: current, parent: parentOf(current), entries: [
          ...dirs.filter((item) => parentOf(item) === current)
            .map((path) => ({ path, name: path.split(separator).at(-1), is_dir: true })),
          { name: 'file', path: current + separator + 'file', is_dir: false },
        ] });
      }
      if (path === '/workspaces') {
        const items = projects[device].slice();
        if (state.nestedSsh) items.unshift({ id: 'other', kind: 'managed', root: 'D:/Repo', host_id: 'other-ssh' });
        await state.beforeList?.(device);
        return ok({ items });
      }
      if (path === '/sessions') return ok({ items: [] });
      throw new Error('unexpected read');
    },
  };
  const bridge = await startRemoteBridge({ stateDir, relay, allowed: (id) => !disabled.has(id),
    loadAccount: async () => ({ account: state.account }) });
  t.after(() => bridge.close());
  const base = 'http://127.0.0.1:' + bridge.endpoint.port;
  const headers = { origin: 'app://renderer', authorization: 'Bearer ' + bridge.endpoint.secret };
  async function connect() {
    const window = {
      location: { href: 'app://renderer/?kimi_origin=http://127.0.0.1:4000' },
      localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
      async fetch(input, init = {}) {
        const url = new URL(input.url ?? input);
        if (url.origin === base) return fetch(input, { ...init, headers: { ...init.headers, origin: headers.origin } });
        if (url.pathname === '/api/v1/fs:home') return ok({ home: 'C:/Fixture' });
        if (url.pathname === '/api/v1/fs:content') return Response.json(bridge.endpoint);
        local.push([url.pathname, init.method ?? 'GET', init.body]);
        return ok({ hosts: [{ id: 'ssh', name: 'Office' }], items: [{ id: 'local' }, { id: 'ssh-project', host_id: 'ssh' }] });
      },
    };
    const adapter = createRemoteAdapter(window, { legacy: true });
    const core = createScope();
    const sessions = createScope();
    adapter.startCore(core, false);
    adapter.startSessions(sessions);
    const close = async () => { await sessions.dispose(); await core.dispose(); };
    t.after(close);
    await adapter.refresh(true);
    for (const { id } of devices) adapter.select(id, true);
    await Promise.all([adapter.load(win), adapter.load(linux)]);
    const listed = async () => (await (await window.fetch(kap + '/workspaces?hosts=include')).json()).data.items;
    return { adapter, close, listed, window };
  }
  const post = (route, body) => fetch(base + '/rc/account/pc' + route, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { connect, state, writes, projects, local, post, disabled, devices, ...await connect() };
}

test('quota reminders read the selected RC queue, failure, provider and quota without local fallback', async t => {
  const { adapter, local, writes } = await fixture(t);
  const before = local.length;
  for (const [host, device] of [[win, 'pc'], [linux, 'linux']]) {
    const signal = AbortSignal.timeout(5000);
    const id = remoteId(host, 'recover');
    const result = await adapter.readContinuation(id, signal);
    assert.equal(result.session.id, id);
    assert.equal(result.session.host_id, host);
    assert.equal(result.turn.turn_id, device);
    assert.equal(result.prompts.device, device);
    assert.equal(result.auth.device, device);
    assert.equal((await adapter.readQuota(signal, host)).device, device);
  }
  assert.equal(local.length, before);
  assert.deepEqual(writes, []);
});

test('browse, mkdir and register use only the pinned RC device, refresh the catalog and survive reconnect and reload', async (t) => {
  const { adapter, listed, writes, projects, local, devices, connect, close } = await fixture(t);
  const pc = adapter.projectBrowser(win);
  const other = adapter.projectBrowser(linux);
  assert.equal((await pc.browse()).path, 'C:\\Work');
  const drive = await pc.browse('d:/');
  assert.deepEqual(drive.entries.map((item) => item.name), ['Repo']);
  const repo = await pc.browse(drive.entries[0].path);
  assert.equal(repo.parent, 'D:\\');
  assert.equal((await pc.browse(repo.parent)).path, drive.path);
  assert.equal((await other.browse()).path, '/home');
  assert.deepEqual(writes, []);
  const folder = await pc.mkdir(drive.path, '工具 #1 & 2');
  assert.equal(folder, 'D:\\工具 #1 & 2');
  assert.equal(projects.pc.length, 0);
  await pc.browse(folder);
  const revision = adapter.describe().catalogRevision;
  const id = await pc.add(folder);
  assert.equal(id, remoteId(win, 'project-0'));
  assert.equal(adapter.describe().snapshots.get(win).projects[0].id, id);
  assert.ok(adapter.describe().catalogRevision > revision);
  assert.equal((await other.browse('/home/Repo')).parent, '/home');
  assert.equal(await other.add('/home/Repo'), remoteId(linux, 'project-0'));
  assert.equal((await pc.browse('d:/工具 #1 & 2/')).path, folder);
  assert.equal(await pc.add(folder), id);
  assert.deepEqual(writes.map(([device, path, , search]) => [device, path, search]), [
    ['pc', '/fs:mkdir', ''], ['pc', '/workspaces', ''], ['linux', '/workspaces', ''],
  ]);
  assert.deepEqual(writes[0][2], { path: folder });
  assert.deepEqual(Object.keys(writes[1][2]).sort(), ['idempotency_key', 'root']);
  assert.equal(writes[1][2].root, folder);
  assert.equal(local.length, 0);
  const ids = async (list) => (await list()).map((p) => [p.id, p.host_id]);
  const expected = [['local', undefined], ['ssh-project', 'ssh'], [id, win], [remoteId(linux, 'project-0'), linux]];
  assert.deepEqual(await ids(listed), expected);
  devices[0].online = false;
  await adapter.refresh(true);
  assert.deepEqual(await ids(listed), expected);
  devices[0].online = true;
  await adapter.refresh(true);
  await adapter.load(win);
  assert.deepEqual(await ids(listed), expected);
  await close();
  assert.deepEqual(await ids((await connect()).listed), expected);
  assert.equal(projects.pc.length, 1);
  assert.equal(projects.linux.length, 1);
});

test('cancel, missing folders, offline, permission loss and device changes never fall back to local writes', async (t) => {
  const { adapter, writes, projects, local } = await fixture(t);
  const picker = adapter.projectBrowser(linux);
  await assert.rejects(picker.browse('/missing'), /directory-missing/);
  await assert.rejects(picker.browse('/restricted'), /permission-denied/);
  await assert.rejects(adapter.projectBrowser(remoteHost('account', 'off')).browse(), /device-offline/);
  await assert.rejects(adapter.projectBrowser('ssh').browse(), /account-changed/);
  await picker.browse('/home');
  await assert.rejects(picker.mkdir('/home', '../other'), /invalid-directory/);
  await assert.rejects(picker.add('C:\\Work'), /invalid-directory/);
  await assert.rejects(picker.add('/home', AbortSignal.abort()), { name: 'AbortError' });
  assert.deepEqual(writes, []);
  await assert.rejects(picker.mkdir('/home', 'private'), /permission-denied/);
  await assert.rejects(picker.mkdir('/home', 'Repo'), /directory-exists/);
  adapter.select('linux', false);
  await assert.rejects(picker.add('/home'), /permission-denied/);
  assert.deepEqual(projects.linux, []);
  assert.deepEqual(local, []);
});

test('project routes restrict payloads, do not broaden import mkdir, and recheck authorization before writing', async (t) => {
  const { state, writes, post, disabled } = await fixture(t);
  const body = { root: 'D:/Repo', idempotency_key: 'attempt' };
  for (const invalid of [{ ...body, host_id: 'ssh' }, { ...body, additional_dirs: ['/tmp'] }, { root: 'D:/Repo' },
    { ...body, root: '../' }, { ...body, root: 'D:relative' }, { ...body, root: '/home' }]) {
    assert.equal((await post('/workspaces', invalid)).status, 400);
  }
  assert.equal((await post('/workspaces?hosts=include', body)).status, 400);
  assert.equal((await post('/fs:mkdir', { path: 'D:/Repo/new' })).status, 403);
  assert.equal((await post('/fs:mkdir?xtools=project', { parent: 'D:/Repo', name: '../new' })).status, 400);
  assert.equal((await post('/fs:mkdir?xtools=project', { path: 'D:/Repo/new' })).status, 400);
  state.beforeList = () => disabled.add('remote.sidebar');
  assert.equal((await post('/workspaces', body)).status, 403);
  assert.equal((await post('/fs:mkdir?xtools=project', { parent: 'D:/Repo', name: 'new' })).status, 403);
  disabled.clear();
  state.account = 'changed';
  assert.equal((await post('/workspaces', body)).status, 401);
  assert.deepEqual(writes, []);
});

test('lost registration response recovers by listing, without a second upstream POST, and native writes pass through', async (t) => {
  const { adapter, state, writes, projects, listed, window, local } = await fixture(t);
  state.nestedSsh = true;
  assert.deepEqual((await listed()).map((item) => item.id), ['local', 'ssh-project']);
  const browser = adapter.projectBrowser(win);
  const { path } = await browser.browse('d:/repo');
  state.deny = true;
  await assert.rejects(browser.add(path), /permission-denied/);
  state.deny = false;
  state.uncertain = true;
  await assert.rejects(browser.add(path), /remote-unavailable/);
  assert.equal(await browser.add(path), remoteId(win, 'project-0'));
  assert.equal(writes.length, 2);
  assert.equal(writes[0][2].idempotency_key, writes[1][2].idempotency_key);
  assert.equal(projects.pc.length, 1);
  for (const path of ['/workspaces', '/hosts/ssh/proxy/api/v1/workspaces']) {
    const body = JSON.stringify({ root: '/native' });
    await window.fetch(kap + path, { method: 'POST', body });
    assert.deepEqual(local.at(-1), ['/api/v1' + path, 'POST', body]);
  }
  assert.equal(writes.length, 2);
});

test('a pre-registration load or native list cannot erase the newly registered workspace', async (t) => {
  const { adapter, listed, state } = await fixture(t);
  const picker = adapter.projectBrowser(win);
  const { path } = await picker.browse('D:/Repo');
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let reads = 0;
  state.beforeList = (device) => {
    if (device !== 'pc' || reads >= 2) return;
    if (++reads === 2) started.resolve();
    return release.promise;
  };
  const slowLoad = adapter.load(win);
  const slowList = listed();
  await started.promise;
  const id = await picker.add(path);
  release.resolve();
  await slowLoad;
  assert.equal((await slowList).find((item) => item.id === id)?.host_id, win);
  assert.equal(adapter.describe().snapshots.get(win).projects[0].id, id);
});

test('simultaneous submissions for the same Windows root do not start two KAP writes', async (t) => {
  const { state, post, writes } = await fixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  state.beforeList = () => { started.resolve(); return release.promise; };
  const first = post('/workspaces', { root: 'D:/Repo', idempotency_key: 'first' });
  await started.promise;
  const second = await post('/workspaces', { root: 'd:\\repo\\', idempotency_key: 'second' });
  release.resolve();
  assert.equal(second.status, 409);
  assert.equal((await second.json()).error, 'project-busy');
  assert.equal((await first).status, 200);
  assert.equal(writes.length, 1);
});
