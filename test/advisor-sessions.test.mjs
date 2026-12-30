import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { advisorSettings, trackAdvisorPrompts } from '../src/advisor.mjs';
import { createAdvisorSessions } from '../src/advisor-sessions.mjs';
import { remoteHost, remoteId, remoteIdOrigin } from '../src/remote-identity.mjs';

const model = { id: 'review', provider: 'test' };
const accepted = prompt_id => ({ prompt_id, submitted: true, accepted_as: 'turn' });
const receipt = id => Response.json({ code: 0, data: accepted(id) });
const turn = (prompt, text, id = 'turn') => ({
  turn_id: id, status: text ? 'ended' : 'running', outcome: text ? 'completed' : undefined,
  items: [{ type: 'user_message', prompt_ids: [prompt] },
    ...(text ? [{ type: 'assistant_message', item_id: 'question', text }] : [])],
});
const question = (id = 'p') => turn(id, '[[XT_ADVISOR]] confidential task');
const frame = session_id => JSON.stringify({ session_id, agent_id: 'main', payload: {
  type: 'item.ended', turn_id: 'turn', item: question().items[1],
} });
const host = remoteHost('account', 'remote');
const remote = remoteId(host, 'chat');

// The real engine, settings, session registry and KAP routes, with only the
// transports, clock and host availability replaced. Never use a live model.
function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key) };
  const settings = advisorSettings(storage);
  const state = { account: 'account', online: true, active: true, charges: [], reads: [], sent: [],
    turns: new Map(), pages: new Map(), responses: new Map(), failures: 0, creates: 0, sideFailures: 0 };
  const hostTarget = (device, session) => {
    if (device && !state.online) return;
    const key = id => JSON.stringify([state.account, 'space', device, id]);
    return { key: key(session), defaults: key(), host: device, session, version: '1.8.0' };
  };
  function configure(session, overrides = {}) {
    const target = hostTarget(remoteIdOrigin(session)?.host, session);
    settings.write(target.key, { mode: 'smart', primary: model, autoInstructions: true, ...overrides }, undefined, true);
    state.turns.set(session, question());
    return target;
  }
  async function transport(device, path, { body, signal }) {
    signal?.throwIfAborted();
    if (path === '/meta') return { capabilities: { agent_close: true } };
    if (path === '/models') return { items: [{ model: model.id, provider: model.provider }] };
    const id = path.split('/')[2].split(':')[0];
    assert.equal(remoteIdOrigin(id)?.host, device);
    if (path.endsWith(':btw')) return { agent_id: 'side-' + ++state.creates };
    if (path.endsWith(':close')) return { closed: true };
    if (path.includes('/prompts/')) {
      const prompt = path.split('/').at(-1);
      if (body.agent_id) {
        state.charges.push(id);
        state.responses.set(body.agent_id, turn(prompt, 'XTOOLS_OK\nprivate reply ' + id));
        if (state.loseSubmit) throw new Error('lost review receipt');
      } else {
        assert.equal(body.metadata['xtools.advisor'], true);
        state.sent.push([device, id, body.content[0].text]);
        if (state.loseForward) throw new Error('lost handoff receipt');
      }
      return accepted(prompt);
    }
    if (path.includes('/main/turns')) {
      state.reads.push(id);
      if (state.failures-- > 0) throw new Error('network offline');
      if (path.endsWith('page_size=12') && state.pages.has(id)) return { turns: state.pages.get(id) };
      return { turns: [state.turns.get(id)] };
    }
    if (state.sideFailures-- > 0) throw new Error('side unavailable');
    const answer = state.responses.get(path.split('/')[4]);
    if (!answer) throw Object.assign(new Error('gone'), { code: 40401 });
    return { turns: [answer] };
  }
  const mount = () => createAdvisorSessions({
    settings, storage, hostTarget, changed() {}, language: () => 'en',
    guides: { status: () => state.active ? 'active' : 'missing', reconcile() {} },
    local: (path, options) => transport(undefined, path, options), remote: transport,
  });
  let registry = mount();
  t.after(() => registry.dispose());
  return Object.assign(state, {
    configure, settings, watch: target => registry.acquire(target).engine,
    getRegistry: () => registry,
    journal: () => values.get(settings.key + '.watches.v1') ?? '',
    reload() { registry.dispose(true); registry = mount(); registry.restore(); },
    async tick(ms = 320) { t.mock.timers.tick(ms); await setImmediate(); },
  });
}

test('a send that outlives the composer check and receipt stays bound to its original owner', async () => {
  const history = Promise.withResolvers(), response = Promise.withResolvers();
  let current, hook;
  const owners = [];
  const origin = 'http://127.0.0.1:7500';
  const a = { target: { key: 'a' }, checking: history.promise, refresh: () => a };
  current = a;
  trackAdvisorPrompts({ registerFetch: value => { hook = value; } }, () => origin,
    async (session, prompt, receipt, owner) => owners.push([session, prompt, (await receipt).ok, owner.target.key]),
    { active: () => current });
  const request = hook.handle(() => response.promise, origin + '/api/v1/sessions/a/prompts/p',
    { method: 'PUT', body: '{"content":[]}' });
  current = { target: { key: 'b' } };
  history.resolve();
  await setImmediate();
  current = undefined;
  response.resolve(receipt('p'));
  await request;
  await setImmediate();
  assert.deepEqual(owners, [['a', 'p', true, 'a']]);
});

test('revoking a default stops a queued review even after reload, without disabling another chat grant', async t => {
  const f = setup(t);
  const chat = f.configure('chat'), other = f.configure('other');
  const config = f.settings.read(chat.key);
  f.settings.write(chat.key, config, chat.defaults, true);
  const first = f.watch(chat);
  await first.submitted('p', receipt('p'));
  assert.equal(first.watching, true);
  f.settings.write(chat.defaults, config, undefined, false);
  f.getRegistry().sync();
  assert.equal(f.settings.read(chat.key, chat.defaults).primary, undefined);
  assert.equal(f.journal().includes('"stage":"watch"'), false);
  f.reload();
  await f.watch(chat).submitted('p', receipt('p'));
  await f.watch(other).submitted('p', receipt('p'));
  await f.tick(350);
  assert.deepEqual(f.charges, ['other']);
});

test('local and remote chats with identical prompt, turn and item IDs keep separate reviews and handoffs', async t => {
  const f = setup(t);
  const a = f.configure('chat'), b = f.configure(remote, { forward: true });
  const first = f.watch(a), second = f.watch(b);
  const delayed = Promise.withResolvers();
  const waiting = first.submitted('p', delayed.promise);
  await second.submitted('p', receipt('p'));
  for (let i = 0; i < 14; i++) f.getRegistry().trim(f.getRegistry().acquire(f.configure('idle-' + i)));
  assert.ok(f.getRegistry().busy);
  delayed.resolve(receipt('p'));
  await waiting;
  f.getRegistry().observe(frame(remote));
  await f.tick(150);
  assert.deepEqual(f.charges, [remote]);
  await f.tick(180);
  assert.equal(first.busy && second.busy, true);
  f.getRegistry().observe(frame(remote));
  await f.tick(230);
  assert.deepEqual(f.charges, [remote, 'chat']);
  assert.deepEqual(f.sent.map(row => row.slice(0, 2)), [[host, remote]]);
  assert.ok(f.sent[0][2].includes('private reply ' + remote));
  assert.equal(f.watch(a), first);
  assert.equal(first.pending, true);
  assert.equal(second.pending, false);
  assert.equal(first.history[0].text, 'private reply chat');
  assert.equal(first.history[0].question, 'confidential task');
  assert.equal(second.history[0].feedback, f.sent[0][2]);
  assert.equal(first.history[0].feedback, undefined);
  assert.equal(f.getRegistry().busy, false);
  await first.forward(first.history[0]);
  assert.equal(first.pending, false);
  assert.equal(f.sent[1][1], 'chat');
  assert.equal(first.history[0].feedback, f.sent[1][2]);
  assert.doesNotMatch(f.journal(), /confidential task|private reply|independent read-only advisor/);
});

test('remote previews follow only their own side prompt, never a tool, thought or another conversation', async t => {
  const f = setup(t);
  const target = f.configure(remote, { forward: true });
  const engine = f.watch(target);
  await engine.submitted('p', receipt('p'));
  await f.tick();
  const row = engine.history[0];
  assert.equal(row.question, 'confidential task');
  assert.ok(row.prompt.endsWith('Question: confidential task'));
  const complete = f.responses.get('side-1');
  const running = turn(complete.items[0].prompt_ids[0]);
  f.responses.set('side-1', running);
  const emit = (payload, session = remote, agent = 'side-1') => f.getRegistry().observe(JSON.stringify({
    session_id: session, agent_id: agent, payload: { turn_id: 'turn', ...payload },
  }));
  const begin = { type: 'item.started', item: { type: 'assistant_message', item_id: 'a', text: '' } };
  const chunk = delta => ({ type: 'item.delta', item_id: 'a', field: 'text', delta });
  emit({ type: 'turn.started', turn: turn('other') });
  emit(begin);
  emit(chunk('inherited'));
  assert.equal(row.preview, undefined);
  emit({ type: 'turn.started', turn: running });
  for (const type of ['reasoning', 'tool_call']) {
    emit({ type: 'item.started', item: { type, item_id: 'a', text: 'private' } });
    emit(chunk('private'));
  }
  emit(begin);
  emit(chunk('XTOOLS_REV'));
  assert.equal(row.preview, undefined);
  emit(chunk('ISE\nLive'));
  emit(chunk('wrong host'), 'chat');
  emit(chunk('wrong side'), remote, 'side-2');
  emit({ ...chunk('invalid'), agent_id: 'side-1' }, remote, 'main');
  emit({ ...chunk('wrong turn'), turn_id: 'other' });
  emit({ ...chunk('wrong item'), item_id: 'another' });
  emit({ ...chunk('wrong field'), field: 'debug' });
  assert.equal(row.preview, 'Live');
  running.items.push({ ...begin.item, text: 'XTOOLS_REVISE\nLi' });
  await f.tick(220);
  emit(chunk(' preview'));
  assert.equal(row.preview, 'Live preview');
  assert.equal(row.text, undefined);
  assert.equal(row.usage, undefined);
  await engine.forward(row);
  assert.equal(f.sent.length, 0);
  assert.doesNotMatch(f.journal(), /Live preview|confidential task|independent read-only advisor/);
  f.responses.set('side-1', complete);
  await f.tick(330);
  assert.equal(row.text, 'private reply ' + remote);
  assert.equal(row.preview, undefined);
  assert.equal(row.feedback, f.sent[0][2]);
  assert.doesNotMatch(row.feedback, /Live preview/);
  assert.deepEqual(f.charges, [remote]);
  emit(chunk('late'));
  assert.equal(row.preview, undefined);
});

test('running KAP snapshots resume without a second charge, and cancelled previews cannot be forwarded', async t => {
  const f = setup(t);
  const target = f.configure('chat', { forward: true });
  await f.watch(target).submitted('p', receipt('p'));
  await f.tick();
  const response = f.responses.get('side-1');
  response.status = 'running';
  response.items.push({ type: 'reasoning', text: 'never display' });
  await f.tick(220);
  assert.equal(f.watch(target).history[0].preview, 'private reply chat');
  f.reload();
  await f.tick();
  await f.tick(220);
  const engine = f.watch(target), row = engine.history[0];
  assert.equal(row.preview, 'private reply chat');
  assert.equal(row.question, 'confidential task');
  assert.equal(row.prompt, undefined); // No reconstruction of the original prompt from current settings.
  assert.equal(row.text, undefined);
  assert.deepEqual(f.charges, ['chat']);
  engine.cancel();
  await f.tick();
  assert.equal(row.state, 'cancelled');
  await engine.forward(row);
  assert.equal(row.feedback, undefined);
  assert.equal(f.sent.length, 0);
  assert.doesNotMatch(f.journal(), /private reply|confidential task/);
});

test('a background watch survives network loss, ignores mismatched events and polls without a visible chat', async t => {
  const f = setup(t);
  const engine = f.watch(f.configure(remote));
  f.turns.set(remote, turn('p'));
  await engine.submitted('p', receipt('p'));
  await f.tick();
  f.getRegistry().observe(JSON.stringify({ session_id: remote, payload: {
    session_id: 'another', agent_id: 'main', type: 'turns.removed',
  } }));
  f.getRegistry().observe(JSON.stringify({ session_id: remote, agent_id: 'side', payload: {
    agent_id: 'main', type: 'turns.removed',
  } }));
  f.online = false;
  await f.tick(12000);
  assert.equal(engine.notice, 'reconnecting');
  assert.equal(engine.retryKind, 'poll');
  f.online = true;
  f.failures = 1;
  f.turns.set(remote, question());
  f.getRegistry().wake();
  await f.tick(0);
  assert.equal(engine.watching, true);
  f.sideFailures = 1;
  await f.tick(2000);
  await f.tick(220);
  await f.tick(320);
  assert.equal(engine.pending, true);
  assert.deepEqual(f.charges, [remote]);
  assert.equal(f.creates, 1);
});

test('reload while waiting resumes only the accepted owner and never replays a delivered request', async t => {
  const f = setup(t);
  const target = f.configure(remote, { forward: true });
  await f.watch(target).submitted('p', receipt('p'));
  f.online = false;
  f.reload();
  await f.tick();
  assert.equal(f.reads.length, 0);
  f.online = true;
  f.getRegistry().restore();
  f.getRegistry().restore();
  await f.tick();
  await f.tick(220);
  assert.equal(f.sent.length, 1);
  f.reload();
  const restored = f.watch(target);
  restored.inspect(question());
  await restored.submitted('p', receipt('p'));
  f.getRegistry().observe(frame(remote));
  await f.tick();
  assert.equal(restored.spent.calls, 1);
  assert.equal(restored.retryKind, undefined);
  assert.deepEqual(f.charges, [remote]);
  assert.equal(f.sent.length, 1);
  assert.doesNotMatch(f.journal(), /confidential|private reply|XT_ADVISOR|XTOOLS_OK/);
});

test('reload during a delayed PUT receipt requires KAP proof of the same last main prompt', async t => {
  const f = setup(t);
  const a = f.configure('a'), b = f.configure('b');
  const delayed = Promise.withResolvers();
  const sends = [a, b].map(target => f.watch(target).submitted('p', delayed.promise));
  f.turns.set('b', { ...question(), items: [turn('p').items[0], ...question('other').items] });
  f.reload();
  delayed.resolve(receipt('p'));
  await Promise.all(sends);
  await f.tick();
  await f.tick(220);
  assert.deepEqual(f.charges, ['a']);
  assert.equal(f.watch(b).notice, undefined);
  assert.equal(f.watch(b).watching, false);
  assert.equal(f.watch(b).history.length, 0);
  assert.equal(f.watch(a).pending, true);
});

test('a hung receipt exposes a read retry and a late acknowledgement cannot restart a billed review', async t => {
  const f = setup(t);
  const engine = f.watch(f.configure('chat'));
  const delayed = Promise.withResolvers();
  const send = engine.submitted('p', delayed.promise);
  await f.tick(15000);
  assert.equal(engine.receiving, false);
  assert.equal(engine.notice, 'delayed');
  assert.equal(engine.retryKind, 'poll');
  assert.equal(f.charges.length, 0);
  engine.retry();
  await f.tick(0);
  delayed.resolve(receipt('p'));
  await send;
  await f.tick(220);
  await f.tick(30000);
  assert.equal(engine.pending, true);
  assert.deepEqual(f.charges, ['chat']);
});

test('an earlier interruption cannot cancel a queued prompt, but a matching cancellation stops the watch', async t => {
  const f = setup(t);
  const engine = f.watch(f.configure('chat'));
  const queued = Response.json({ code: 0, data: { ...accepted('p'), accepted_as: 'queue' } });
  await engine.submitted('p', queued);
  const interrupt = (turn_id, prompt) => f.getRegistry().observe(JSON.stringify({
    type: 'turn.ended', agent_id: 'main', session_id: 'chat', turn: { ...turn(prompt), turn_id, outcome: 'interrupted' },
  }));
  interrupt('previous', 'old');
  f.turns.set('chat', turn('p'));
  await f.tick(150);
  assert.equal(engine.watching, true);
  interrupt('turn', 'p');
  assert.equal(engine.watching, false);
  f.turns.set('chat', question());
  f.reload();
  await f.tick();
  assert.deepEqual(f.charges, []);
});

const progress = (id, ...items) => ({ turn_id: id, status: 'ended', outcome: 'completed', items });
const task = progress('task', { type: 'notification', notification_type: 'task' });
const tools = progress('tools', { type: 'tool_call', name: 'Shell' });

test('background turns preserve the original remote request across switches, reload and forwarding', async t => {
  const f = setup(t);
  const target = f.configure(remote, { forward: true });
  const engine = f.watch(target);
  const original = turn('p');
  f.turns.set(remote, original);
  await engine.submitted('p', receipt('p'));
  await f.tick();
  assert.equal(f.reads.length, 1);
  f.watch(f.configure('other'));
  f.turns.set(remote, task);
  f.pages.set(remote, [original, task]);
  await f.tick(12000);
  assert.equal(engine.watching, true);
  assert.equal(engine.notice, undefined);
  assert.equal(f.creates, 0);
  const system = progress('follow-up', { type: 'user_message', origin: { kind: 'system' }, prompt_ids: [] },
    { type: 'assistant_message', item_id: 'wrong', text: '[[XT_ADVISOR]] unrelated' });
  f.turns.set(remote, system);
  f.pages.set(remote, [original, task, system]);
  await f.tick(12000);
  assert.equal(f.creates, 0);
  f.reload();
  const resumed = f.watch(target);
  const asked = question();
  asked.items.splice(1, 0, { type: 'user_message', origin: { kind: 'hook' }, prompt_ids: [] });
  asked.items.push({ type: 'notification' });
  f.pages.set(remote, [asked, task, system]);
  await f.tick();
  assert.equal(resumed.history[0].question, 'confidential task');
  f.turns.set(remote, tools);
  f.pages.set(remote, [asked, task, system, tools]);
  await f.tick(220);
  assert.equal(resumed.history[0].expired, undefined);
  assert.deepEqual(f.sent.map(row => row.slice(0, 2)), [[host, remote]]);
  f.reload();
  await f.tick(12000);
  assert.deepEqual(f.charges, [remote]);
  assert.equal(f.sent.length, 1);
});

test('a watch ends quietly on a different user, interruption or superseding steer before any consultation', async t => {
  const f = setup(t);
  for (const next of [turn('new', 'done', 'new-turn'), { ...turn('p'), status: 'ended', outcome: 'interrupted' },
    progress('turn', ...turn('p').items, ...question('next').items), progress('turn', { type: 'user_message', prompt_ids: ['p', 'next'] })]) {
    const id = 'quiet-' + f.reads.length;
    const target = f.configure(id);
    const engine = f.watch(target);
    f.turns.set(id, turn('p'));
    await engine.submitted('p', receipt('p'));
    await f.tick();
    assert.equal(engine.watching, true);
    f.turns.set(id, next);
    await f.tick(12000);
    f.watch(f.configure('elsewhere'));
    assert.equal(f.watch(target).notice, undefined);
    assert.equal(engine.watching || engine.pending || engine.hasCurrentBatch, false);
    assert.equal(engine.history.length, 0);
  }
  assert.deepEqual(f.charges, []);
});

test('successive steers and out-of-order receipts keep only the latest confirmed prompt and budget', async t => {
  const f = setup(t);
  const session = f.configure('chat', { forward: true });
  const engine = f.watch(session);
  f.turns.set('chat', turn('p'));
  await engine.submitted('p', receipt('p'));
  await f.tick();
  const late = Promise.withResolvers();
  const sending = engine.submitted('s1', late.promise);
  const steer = id => Response.json({ code: 0, data: { ...accepted(id), accepted_as: 'steer' } });
  await engine.submitted('s2', steer('s2'));
  late.resolve(steer('s1'));
  await sending;
  f.turns.set('chat', progress('turn', ...turn('p').items, ...question('s1').items,
    { type: 'user_message', placement: 'steer', prompt_ids: ['s2'] },
    { type: 'assistant_message', item_id: 'new', text: '[[XT_ADVISOR]] last question' }));
  await f.tick();
  await f.tick(220);
  assert.equal(engine.history[0].question, 'last question');
  assert.equal(engine.spent.calls, 1);
  assert.equal(f.sent.length, 1);
  // A new steer within the same turn cannot present the previous result as its own.
  await engine.submitted('s3', steer('s3'));
  f.turns.set('chat', turn('s3', 'normal reply'));
  await f.tick();
  assert.equal(engine.hasCurrentBatch, false);
  assert.equal(engine.notice, undefined);
  assert.equal(engine.spent.calls, 1);
  assert.deepEqual(f.charges, ['chat']);
});

test('a background tail cannot hide a newer user request or authorize a stale handoff', async t => {
  const f = setup(t);
  const engine = f.watch(f.configure('chat', { forward: true }));
  await engine.submitted('p', receipt('p'));
  await f.tick();
  f.turns.set('chat', tools);
  f.pages.set('chat', [question(), task, turn('new', 'done', 'other'), tools]);
  await f.tick(220);
  const row = engine.history[0];
  assert.equal(engine.notice, 'stale');
  assert.equal(row.expired, true);
  assert.equal(engine.pending, false);
  assert.equal(engine.retryKind, undefined);
  f.turns.set('chat', question());
  await engine.forward(row);
  assert.deepEqual(f.sent, []);
  f.reload();
  await f.tick();
  assert.deepEqual(f.charges, ['chat']);
});

test('insufficient background history cannot expire a pending answer or permit forwarding it', async t => {
  const f = setup(t);
  const target = f.configure('chat');
  const engine = f.watch(target);
  await engine.submitted('p', receipt('p'));
  await f.tick();
  await f.tick(220);
  const row = engine.history[0];
  f.turns.set('chat', task);
  engine.inspect([task]);
  await engine.forward(row);
  f.pages.set('chat', [question()]); // the larger page is behind the latest read
  await engine.forward(row);
  const incomplete = progress('turn', ...question().items, { type: 'user_message',
    placement: 'steer', origin: { kind: 'user' }, prompt_ids: [] });
  f.pages.set('chat', [incomplete, task]);
  engine.inspect([incomplete, task]);
  await engine.forward(row);
  assert.equal(engine.notice, 'unverified');
  assert.equal(row.expired, undefined);
  assert.equal(engine.pending, true);
  assert.deepEqual(f.sent, []);
  f.pages.set('chat', [question(), task]);
  await engine.forward(row);
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.charges, ['chat']);
});

test('a replacement during a paid consultation invalidates the request without inventing an expired answer', async t => {
  const f = setup(t);
  const engine = f.watch(f.configure('chat', { forward: true }));
  await engine.submitted('p', receipt('p'));
  await f.tick();
  assert.equal(engine.busy, true);
  f.turns.set('chat', turn('next', 'no question'));
  await engine.submitted('next', receipt('next'));
  await f.tick(220);
  await f.tick(320);
  assert.equal(engine.history[0].state, 'invalidated');
  assert.equal(engine.history[0].expired, undefined);
  assert.equal(engine.notice, undefined);
  assert.equal(engine.pending, false);
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.charges, ['chat']);
});

test('a stale or compacted prompt cannot receive automatic feedback after the side chat returns', async t => {
  const f = setup(t);
  const a = f.configure('a', { forward: true }), b = f.configure('b', { forward: true });
  await f.watch(a).submitted('p', receipt('p'));
  await f.watch(b).submitted('p', receipt('p'));
  await f.tick();
  assert.equal(f.charges.length, 2);
  f.turns.set('a', question('newer'));
  f.active = false;
  await f.tick(220);
  assert.deepEqual(f.sent, []);
  assert.equal(f.watch(a).notice, 'stale');
  assert.equal(f.watch(b).notice, 'stale');
});

test('reload during a billed side prompt reads the matching result without creating or paying again', async t => {
  const f = setup(t);
  const target = f.configure('chat', { forward: true });
  await f.watch(target).submitted('p', receipt('p'));
  await f.tick();
  assert.equal(f.charges.length, 1);
  f.reload();
  await f.tick();
  await f.tick(220);
  assert.equal(f.creates, 1);
  assert.equal(f.charges.length, 1);
  assert.equal(f.sent.length, 1);
  assert.equal(f.watch(target).spent.calls, 1);
});

test('missing side results have a visible retry, revalidated against the original question and budget', async t => {
  const f = setup(t);
  const target = f.configure('chat');
  await f.watch(target).submitted('p', receipt('p'));
  await f.tick();
  f.responses.clear();
  f.reload();
  await f.tick();
  await f.tick(220);
  const engine = f.watch(target);
  assert.equal(engine.notice, 'interrupted');
  assert.equal(engine.retryKind, 'review');
  assert.equal(f.charges.length, 1);
  engine.retry();
  engine.retry();
  await f.tick();
  await f.tick(220);
  assert.equal(engine.spent.calls, 2);
  assert.equal(engine.pending, true);
  f.reload();
  const lost = f.watch(target);
  assert.equal(lost.notice, 'lostAdvice');
  f.turns.set('chat', question('later'));
  lost.retry();
  await f.tick();
  assert.equal(lost.notice, 'invalidated');
  assert.equal(lost.retryKind, undefined);
  assert.equal(f.charges.length, 2);
});

test('lost feedback acknowledgement is never retried, even on reload', async t => {
  const f = setup(t);
  f.loseForward = true;
  const target = f.configure('chat', { forward: true });
  await f.watch(target).submitted('p', receipt('p'));
  await f.tick();
  await f.tick(220);
  const row = f.watch(target).history[0];
  assert.equal(row.feedback, f.sent[0][2]);
  assert.equal(row.uncertain, true);
  assert.equal(row.sent, undefined);
  f.reload();
  const engine = f.watch(target);
  engine.inspect(question());
  engine.retry();
  await f.tick();
  assert.equal(engine.notice, 'unconfirmed');
  assert.equal(engine.retryKind, undefined);
  assert.equal(f.sent.length, 1);
  assert.equal(f.charges.length, 1);
});

test('untracked older questions need confirmation, and an ambiguous side submission is not silently retried', async t => {
  const f = setup(t);
  const target = f.configure('chat');
  const engine = f.watch(target);
  engine.inspect(question());
  assert.equal(engine.notice, 'untracked');
  await f.tick();
  assert.equal(f.charges.length, 0);
  f.loseSubmit = true;
  engine.retry();
  await f.tick();
  assert.equal(engine.retryKind, 'review');
  f.reload();
  await f.tick(30000);
  assert.equal(f.charges.length, 1);
});

test('cancel, opt-out, account changes and feature teardown disarm background work', async t => {
  const f = setup(t);
  const targets = ['cancelled', 'optout', 'owner'].map(id => f.configure(id));
  for (const target of targets) await f.watch(target).submitted('p', receipt('p'));
  f.watch(targets[0]).cancel();
  f.settings.write(targets[1].key, null);
  f.getRegistry().sync();
  f.account = 'different';
  f.reload();
  await f.tick();
  assert.deepEqual(f.reads, []);
  f.account = 'account';
  f.getRegistry().restore();
  assert.ok(f.watch(targets[2]).watching);
  assert.ok(!f.watch(targets[0]).watching && !f.watch(targets[1]).watching);
  f.getRegistry().dispose();
  f.reload();
  await f.tick();
  assert.equal(f.journal(), '');
  assert.deepEqual(f.charges, []);
});
