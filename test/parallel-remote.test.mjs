import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createParallel } from '../scripts/parallel.mjs';
import { discoverRemotePaths, remoteParallel } from '../scripts/parallel-remote.mjs';
import { isLegacyCopy } from '../src/parallel-panel.mjs';
import { startRemoteBridge } from '../scripts/remote-bridge.mjs';
import { remoteHost, remoteId, remoteIdOrigin } from '../src/remote-identity.mjs';

const host = remoteHost('account', 'office');
const other = remoteHost('account', 'studio');
const binding = device => {
  const parent = remoteId(device, 'session_parent');
  return { parent, host: device, scope: JSON.stringify(['account', null, device, parent]) };
};

async function fixture(t, options = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'parallel-remote-')));
  const scratch = join(base, 'forbidden');
  const root = options.git ? '/srv/demo' : 'D:\\Work\\Demo';
  const sessions = new Map([['session_parent', { id: 'session_parent', cwd: root, workspace_root: root,
    workspace_id: 'ws', activity: 'idle', environment_id: 'local' }]]);
  const prompts = [], writes = [], turns = new Map();
  const state = { online: true, account: 'account', server: 'instance', source: 'before\n', ...options };
  function reply(path, method, body) {
    if (path === '/meta') return { server_id: state.server, product: 'kimi-code-desktop',
      capabilities: { prompt_submit_ack: !state.old, fs_query: true } };
    if (path === '/models') return { items: ['alpha-1', 'bravo-2'].map(model => ({ model, provider: 'Provider' })) };
    if (path === '/workspaces') return { items: [{ id: 'ws', root: root.replaceAll('\\', '/') }] };
    if (path === '/fs:home') return { home: 'C:\\Users\\fixture' };
    if (path === '/fs:mkdir') {
      writes.push(body);
      return { path: state.overlap ? root : body.path };
    }
    if (path === '/sessions') {
      writes.push(body);
      const label = body.title.split(' · ')[1];
      const id = 'session_' + label;
      const cwd = body.worktree ? '/tmp/tree-' + label : body.workspace_root;
      const session = { id, label, activity: 'idle', environment_id: 'local', cwd,
        workspace_id: body.workspace_id || 'implicit-' + label, workspace_root: body.worktree ? root : cwd };
      if (body.worktree) session.worktree = { path: cwd, branch: 'wt-' + label, setup: { status: 'ready' },
        base: { commit: 'abcdef0123456789' } };
      sessions.set(id, session);
      return session;
    }
    const [, , id, op, promptId] = path.split('/');
    const session = sessions.get(id);
    if (!session) throw new Error('unexpected target ' + path);
    if (!op) return session;
    const edited = turns.has(id);
    if (op === 'agents') return { turns: edited && !state.hidden ? [turns.get(id)] : [] };
    if (op === 'prompts') {
      if (method !== 'PUT' || id === 'session_parent') throw new Error('unexpected write');
      prompts.push({ id, promptId, ...body });
      const text = session.label === 'Review' ? JSON.stringify({ winner: 'A', reason: 'smaller',
        scores: { A: [9, 9, 9, 9, 9, 9], B: [8, 8, 8, 8, 8, 8] } }) : 'done';
      turns.set(id, { status: 'ended', outcome: 'completed', items: [
        { type: 'user_message', prompt_ids: [promptId] },
        { type: 'tool_call', name: 'Shell', status: 'ended', outcome: 'completed',
          input: { command: state.command ?? 'node --test --test-concurrency=1' }, exit_code: state.exit, output: state.output ?? '# pass 1\n# fail 0\n' },
        { type: 'assistant_message', text },
      ] });
      if (state.lost) throw new Error('lost acknowledgement');
      return { submitted: true, accepted_as: 'turn', prompt_id: promptId };
    }
    if (op === 'fs:git_status') return { head: 'abcdef0', branch: session.worktree?.branch || 'main',
      entries: edited || state.dirty ? { 'answer.txt': 'modified' } : {} };
    if (op === 'fs:diff') return { path: body.path, truncated: false, diff:
      'diff --git a/answer.txt b/answer.txt\n--- a/answer.txt\n+++ b/answer.txt\n@@ -1 +1 @@\n-before\n+' + session.label + '\n' };
    if (op === 'fs:list') return { items: edited || id === 'session_parent' && state.discovery ? [{ path: 'answer.txt', kind: 'file' }] : [], truncated: false };
    if (op === 'fs:read') {
      const content = session.label ? (state.changed || session.label) + '\n' : state.source;
      return { path: body.path, content, size: Buffer.byteLength(content), encoding: 'utf-8', truncated: !!state.truncated };
    }
    throw new Error('unexpected ' + path);
  }
  const profile = async () => ({ account: state.account, space: state.space });
  const bridge = await startRemoteBridge({ stateDir: base, loadAccount: profile, updates: false,
    allowed: key => !state.disabled || key !== 'remote.sessions', relay: {
      clear() {},
      async devices() { return { devices: [{ id: 'office', online: state.online, version: 'kimi-code-desktop/1.8.1' }] }; },
      async request(_, path, init) {
        assert.ok(path.startsWith('/devices/office/api/v1/'));
        if (path.endsWith('/session_parent/fs:list') && state.scanStatus) {
          state.scans ??= [];
          const params = JSON.parse(init.body);
          state.scans.push(params.depth);
          if (state.scanStatus === 'timeout') throw new DOMException('deadline', 'TimeoutError');
          return new Response('gateway error', { status: state.scanStatus });
        }
        const data = reply(path.slice('/devices/office/api/v1'.length), init.method, init.body && JSON.parse(init.body));
        return Response.json({ code: 0, data });
      },
    } });
  const create = () => createParallel(base, { enabled: () => true, scratch, historyIdentity: profile,
    connect: () => assert.fail('no local KAP fallback'), validate: () => assert.fail('never execute tests locally'),
    delay: (_, value, opts) => delay(2, value, opts),
    connectRemote: (device, scope) => remoteParallel(device, scope, profile, (...args) => bridge.parallelCall(device, ...args)),
  });
  let service = create();
  t.after(async () => {
    await service.close();
    await bridge.close();
    await assert.rejects(stat(scratch), { code: 'ENOENT' });
    await rm(base, { recursive: true, force: true });
  });
  const run = randomUUID();
  const request = (action, fields) => service.request({ ...binding(host), action, run, ...fields });
  const config = { remote: true, workspace: remoteId(host, 'ws'), root, mode: 'patch', merge: 'best',
    task: 'Implement answer', acceptance: 'Update answer.txt', paths: 'answer.txt', test: 'diff', confirm: true,
    candidates: [{ model: 'alpha-1', strategy: 'small' }, { model: 'alpha-1', strategy: 'same' }],
    judge: 'bravo-2', minutes: 2, calls: 6, tokens: 0, concurrency: 2 };
  const start = changes => request('start', { previous: null, config: { ...config, ...changes } });
  async function result() {
    for (let i = 0; i < 500; i++) {
      const { job } = await request('status');
      if (!job.active) return job;
      await delay(10);
    }
    assert.fail('stuck');
  }
  return { state, request, start, result, prompts, writes, sessions, async reload() {
    await service.close();
    service = create();
  } };
}

test('recent runs retain the remote parent and exclude deselected devices and other accounts', async t => {
  const f = await fixture(t, { scanStatus: 'timeout' });
  await f.start({ mode: 'auto', paths: '' });
  const original = await f.result();
  await f.reload();
  const recent = hosts => f.request('recent', { hosts, profile: JSON.stringify(['account', null, null, null]) });
  assert.deepEqual((await recent([other])).runs, []);
  const { runs } = await recent([host, other]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, original.id);
  assert.equal(runs[0].parent, binding(host).parent);
  assert.equal(runs[0].used, 0);
  f.state.account = 'other';
  await assert.rejects(recent([host]), /account/);
  assert.equal(f.prompts.length, 0);
});

test('RC on Windows uses only the selected device, independent directories and one prompt per participant', async t => {
  const f = await fixture(t);
  const catalog = await f.request('catalog');
  assert.equal(catalog.host, host);
  assert.equal(catalog.models.length, 2);
  await Promise.all([f.start({ mode: 'p4' }), f.start({ mode: 'p4' })]);
  const job = await f.result();
  assert.equal(job.phase, 'ready', JSON.stringify(job));
  assert.equal(new Set(job.candidates.map(c => c.root).concat(job.judge.root)).size, 3);
  assert.equal(f.prompts.length, 3);
  assert.equal(new Set(f.prompts.map(p => p.promptId)).size, 3);
  assert.ok(f.prompts.every(p => p.id !== 'session_parent' && p.delivery === 'queue'));
  assert.ok(f.prompts.slice(0, 2).every(p => p.content[0].text.includes('"answer.txt":"before\\n"')));
  assert.ok(f.writes.filter(w => w.agent_config).every(w => w.agent_config.permission_mode === 'manual'));
  assert.equal(job.final.validation.kind, 'diff');
  assert.match(job.final.diff, /\+A/);
  assert.deepEqual(remoteIdOrigin(job.final.session), { host, id: 'session_A' });
  assert.equal(job.workspace, remoteId(host, 'ws'));
  const { sidebar } = await f.request('status');
  assert.equal(sidebar.workspace, job.workspace);
  assert.equal(sidebar.parent, binding(host).parent);
  assert.equal(sidebar.children.length, 3);
  assert.deepEqual(sidebar.children.map(c => remoteIdOrigin(c.session)?.host), [host, host, host]);
  assert.equal(new Set(sidebar.children.map(c => c.session)).size, 3);
  await f.reload();
  assert.equal((await f.result()).final.digest, job.final.digest);
  const legacy = binding(host).parent.replace('xrc_', 'xrc.');
  assert.equal((await f.request('status', { parent: legacy,
    scope: JSON.stringify(['account', null, host, legacy]) })).job.id, job.id);
  assert.equal((await f.request('status', binding(other))).job, null);
  const confirm = { epoch: job.epoch, confirm: true, digest: job.final.digest };
  assert.ok((await f.request('handoff', confirm)).verified);
  for (const action of ['apply', 'clean']) await assert.rejects(f.request(action, confirm), /remote-write/);
  f.state.changed = 'tampered';
  await assert.rejects(f.request('handoff', confirm), /conflict/);
  f.state.source = 'new baseline';
  await assert.rejects(f.request('handoff', confirm), /baseline/);
  assert.equal(f.prompts.length, 3);
});

test('resynthesis stays on the selected RC host, verifies both candidates and only dispatches Final', async t => {
  for (const tamper of [false, true]) {
    const f = await fixture(t);
    await f.start({ merge: 'manual', test: 'node' });
    const job = await f.result();
    assert.equal(job.phase, 'choose');
    assert.equal(job.canSynthesize, true);
    await f.reload();
    const args = { epoch: job.epoch, confirm: true, id: job.candidates[1].id };
    await assert.rejects(f.request('synthesize', { ...args, host: other }), /account/);
    if (tamper) f.state.changed = 'tampered';
    await f.request('synthesize', args);
    const next = await f.result();
    if (tamper) {
      assert.equal(next.error, 'conflict');
      assert.equal(f.prompts.length, 3);
    } else {
      assert.equal(next.phase, 'ready');
      assert.equal(next.selected, 'B');
      assert.equal(next.judge.id, job.judge.id);
      assert.equal(f.prompts.length, 4);
      assert.deepEqual(remoteIdOrigin(next.final.session), { host, id: 'session_Final' });
      assert.match(f.prompts.at(-1).content[0].text, /"selectedBase":"B"/);
      await assert.rejects(f.request('apply', { epoch: next.epoch, confirm: true, digest: next.final.digest }), /remote-write/);
    }
  }
});

test('RC on Linux uses native worktrees for a clean Git branch and checks test output for the synthesis too', async t => {
  const f = await fixture(t, { git: true });
  assert.equal((await f.request('catalog')).git, true);
  await f.start({ mode: 'git', paths: '', branches: true, test: 'node', merge: 'auto' });
  const job = await f.result();
  assert.equal(job.phase, 'ready', JSON.stringify(job));
  assert.equal(f.writes.length, 4);
  assert.ok(f.writes.every(body => body.workspace_id === 'ws' && body.worktree.source_branch === 'main' &&
    !body.worktree.use_remote && !body.worktree.include_local_changes && !body.workspace_root));
  assert.equal(job.final.validation.kind, 'remote-tool');
  assert.equal(job.final.root, '/tmp/tree-Final');
  assert.match(job.final.diff, /\+Final/);
  assert.doesNotMatch(f.prompts[2].content[0].text, /alpha-1/);
  assert.match(f.prompts[3].content[0].text, /\+A/);
});

test('remote discovery bounds depth, stays inside returned directories and ignores untrusted children', async () => {
  const calls = [];
  const result = await discoverRemotePaths('Find the target', async (params, signal) => {
    calls.push(params.path);
    assert.equal(params.depth, 2);
    assert.equal(params.allow_external_symlinks, false);
    assert.ok(!signal.aborted);
    if (params.path === '.') return { items: [
      { kind: 'directory', path: 'src' }, { kind: 'directory', path: 'link', is_symlink_to: 'src' },
      { kind: 'file', path: '.env' }, { kind: 'file', path: 'start' }], children_by_path: {
      src: [{ kind: 'directory', path: 'src/target' }, { kind: 'file', path: '../escaped' }],
      link: [{ kind: 'file', path: 'link/forbidden' }],
    } };
    return { items: [{ kind: 'file', path: 'src/target/code' }, { kind: 'file', path: 'other/file' }], truncated: true };
  });
  assert.deepEqual(calls, ['.', 'src/target']);
  assert.deepEqual(result.paths, ['src/target/code', 'start']);
  assert.equal(result.partial, true);
  let pages = 0;
  const bounded = await discoverRemotePaths('', async ({ path }) => {
    pages++;
    return { items: path === '.' ? Array.from({ length: 50 }, (_, i) => ({ kind: 'directory', path: 'sub' + i })) : [] };
  });
  assert.equal(pages, 6);
  assert.ok(bounded.partial);
});

test('slow remote roots fall back to a single level without retrying prompts', async () => {
  const calls = [];
  const result = await discoverRemotePaths('file', async ({ depth }) => {
    calls.push(depth);
    if (depth > 1) throw Object.assign(new Error('slow'), { parallel: 'remote-timeout' });
    return { items: [{ path: 'readme', kind: 'file' }] };
  });
  assert.deepEqual(calls, [2, 1]);
  assert.deepEqual(result.paths, ['readme']);
});

test('scan timeouts, relay failures, access denial and offline devices have distinct outcomes before billing', async t => {
  for (const scanStatus of ['timeout', 503, 504, 403]) {
    const f = await fixture(t, { scanStatus });
    await f.start({ mode: 'auto', paths: '' });
    const job = await f.result();
    assert.equal(job.error, scanStatus === 403 ? 'remote-permission' : 'remote-scan');
    assert.deepEqual(f.state.scans, scanStatus === 403 ? [2] : [2, 1]);
    assert.equal(job.used, 0);
    assert.equal(job.retryOptions.mode, 'auto');
    assert.equal(f.writes.length + f.prompts.length, 0);
  }
  const offline = await fixture(t, { online: false });
  await assert.rejects(offline.request('catalog'), /remote-offline/);
});

test('legacy remote workspaces are bound to a single RC device and session', () => {
  const name = '.kimi-xtools-parallel-' + randomUUID();
  const workspace = { name, hostId: host, id: remoteId(host, 'ws'), root: '/home/user/' + name, kind: 'implicit' };
  const sessions = [{ id: remoteId(host, 'session_a'), title: 'Parallel · A · 12345678' }];
  assert.ok(isLegacyCopy({ workspace, sessions }));
  assert.ok(!isLegacyCopy({ workspace, sessions: [{ ...sessions[0], id: remoteId(other, 'session_a') }] }));
});

test('remote auto mode discovers files through the bound parent and keeps static review unverified', async t => {
  const f = await fixture(t, { discovery: true });
  await f.start({ mode: 'auto', paths: '' });
  const job = await f.result();
  assert.equal(job.phase, 'ready', job.error);
  assert.equal(job.final.state, 'unverified');
  assert.ok(f.writes.filter(r => r.workspace_root).every(w => w.hidden === true));
  assert.match(job.final.diff, /answer\.txt/);
  await assert.rejects(f.request('apply', { epoch: job.epoch, confirm: true, digest: job.final.digest }), /remote-write/);
});

test('remote custom validation requires the requested command and an actual successful exit code', async t => {
  const command = 'node scripts/check.mjs';
  for (const exit of [0, 1, undefined]) {
    const f = await fixture(t, { command, exit });
    await f.start({ test: 'custom', command });
    const job = await f.result();
    assert.equal(job.phase, exit === 0 ? 'ready' : 'failed');
    if (exit !== 0) assert.ok(job.candidates.every(c => c.error === 'tests'));
  }
});

test('unknown RC receipts survive reload, reconcile only the original prompt and never resend', async t => {
  const f = await fixture(t, { lost: true, hidden: true });
  await f.start({ concurrency: 1 });
  const job = await f.result();
  assert.equal(job.candidates[0].state, 'unknown');
  assert.equal(f.prompts.length, 1);
  await f.reload();
  f.state.hidden = false;
  await f.request('recover', { epoch: job.epoch, confirm: true });
  assert.equal((await f.result()).candidates[0].state, 'unverified');
  assert.equal(f.prompts.length, 1);
});

test('remote catalog and start reject wrong identities, outdated KAP and mismatched projects before any write', async t => {
  const f = await fixture(t, { old: true });
  await assert.rejects(f.request('catalog'), /remote-version/);
  f.state.old = false;
  await assert.rejects(f.request('catalog', { host: other }), /account/);
  await assert.rejects(f.request('catalog', { scope: binding(other).scope }), /account/);
  await assert.rejects(f.request('catalog', { parent: 'session_parent' }), /session/);
  await assert.rejects(f.start({ root: '/tmp' }), /stale/);
  await assert.rejects(f.start({ workspace: remoteId(other, 'ws') }), /stale/);
  await assert.rejects(f.start({ paths: '' }), /remote-files/);
  await assert.rejects(f.start({ paths: '../outside' }));
  f.state.space = 'another';
  await assert.rejects(f.request('catalog'), /account/);
  f.state.space = undefined;
  f.state.disabled = true;
  await assert.rejects(f.request('catalog'), /disabled|remote-offline/);
  assert.deepEqual(f.writes, []);
});

test('offline devices do not fall back to local KAP or write projects', async t => {
  const f = await fixture(t, { online: false });
  await assert.rejects(f.start(), /offline/);
  assert.deepEqual(f.writes, []);
});

test('dirty Git branch fails before creating any remote sessions or worktrees', async t => {
  const f = await fixture(t, { git: true, dirty: true });
  assert.equal((await f.request('catalog')).git, false);
  await f.start({ mode: 'git', paths: '', branches: true });
  assert.equal((await f.result()).error, 'remote-git');
  assert.deepEqual(f.writes, []);
});

test('credentials, truncated inputs and reused remote paths stop before the first prompt', async t => {
  for (const options of [{ source: 'PASSWORD=very_private_value_123' }, { truncated: true }, { overlap: true }]) {
    const f = await fixture(t, options);
    await f.start();
    const job = await f.result();
    assert.equal(job.phase, 'failed', JSON.stringify(job));
    assert.equal(f.sessions.size, 1);
    assert.equal(f.prompts.length, 0);
  }
});

test('remote test runs with failures cannot win even with a positive assistant summary', async t => {
  const f = await fixture(t, { output: '# pass 1\n# fail 1\n' });
  await f.start({ test: 'node' });
  const job = await f.result();
  assert.equal(job.error, 'no-winner');
  assert.ok(job.candidates.every(c => c.error === 'tests' && !c.validation.passed));
  assert.equal(f.prompts.length, 2);
});
