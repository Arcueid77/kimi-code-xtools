import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createPatchManager } from '../src/patch-manager.mjs';
import { remoteHost, remoteId, tagRemote } from '../src/remote-identity.mjs';
import { advisorSettings, preferences, trackAdvisorPrompts } from '../src/advisor.mjs';
import { createAdvisorInstructions } from '../src/advisor-instructions.mjs';

const origin = 'http://127.0.0.1:3141';
const copy = { en: { ask: 'Use [[XT_ADVISOR]] when necessary' }, zh: { ask: '按需使用 [[XT_ADVISOR]]' } };
const first = { session: 's', defaults: 'account/space/local' };
const body = {
  content: [{ type: 'text', text: 'private draft' }, { type: 'file', file_id: 'file-1' }],
  metadata: { display_text: 'draft', kimi_code_composer: { attachments: [{ fileId: 'file-1' }] } },
  delivery: 'queue', model: 'executor', skills: [{ name: 'example' }],
};
const frame = (item = {}, event = {}) => JSON.stringify({ session_id: 's', agent_id: 'main', payload: {
  type: 'item.ended', turn_id: 'turn-1', item: { type: 'system', kind: 'compaction', item_id: 'compact-1',
    summary: 'private summary', ...item }, ...event,
} });

function fixture(t) {
  let saved;
  const settings = { storage: { getItem: () => saved, setItem: (_, value) => { saved = value; }, removeItem: () => { saved = undefined; } },
    key: 'guide', copy, language: () => state.language, changed() {},
    resolve: session => session === first.session ? first : state.target };
  const state = {
    target: first, language: 'en', changes: [], calls: [], seen: [],
    guide: createAdvisorInstructions(settings), reload() { this.guide = createAdvisorInstructions(settings); },
    snapshot() { return saved; },
  };
  const win = { fetch: async (url, init) => {
    const request = JSON.parse(init.body);
    state.calls.push({ url, request, init });
    if (state.result) return state.result();
    const prompt = request.prompt_id ?? url.split('/').at(-1);
    return Response.json({ code: 0, data: url.endsWith('/sessions') ? { id: 's' } : { prompt_id: prompt, status: 'running' } });
  } };
  const patches = createPatchManager(win);
  const dispose = trackAdvisorPrompts(patches, () => origin, async (session, prompt, receipt) => {
    state.seen.push([session, prompt, (await (await receipt)?.json())?.code]);
  }, {
    beginCreation(host) {
      const defaults = state.target.defaults;
      return session => {
        state.changes.push([host, session]);
        state.guide.arm({ defaults, session });
      };
    },
    active: session => state.target.session === session && state.target,
    prepare: (target, prompt, value) => state.guide.prepare(target, prompt, value),
  });
  t.after(dispose);
  state.send = async (path, value = body, method = 'PUT') => {
    const init = { method, body: JSON.stringify(value), headers: { 'X-Test': 'retained' } };
    const index = state.calls.length;
    const response = await win.fetch(origin + '/api/v1' + path, init);
    assert.equal(init.body, JSON.stringify(value));
    assert.deepEqual(state.calls[index].init.headers, init.headers);
    assert.equal(response.bodyUsed, false);
    await response.json();
    return state.calls[index].request;
  };
  state.create = () => state.send('/sessions', { workspace_id: 'w' }, 'POST');
  state.prompt = (id, value) => state.send('/sessions/s/prompts/' + id, value);
  return state;
}

test('guide attachment requires a newly authorized smart preference', () => {
  const primary = { id: 'model', provider: 'provider' };
  const config = { primary, mode: 'smart', autoInstructions: true };
  assert.equal(preferences(config).autoInstructions, true);
  assert.equal(preferences(config).forward, false);
  for (const value of [{ primary, mode: 'smart' }, { ...config, primary: undefined }, { ...config, mode: 'timer' }]) {
    assert.equal(preferences(value).autoInstructions, false);
  }
});

test('the new-chat path waits for creation and preserves metadata and attachments over retries', async t => {
  const s = fixture(t);
  assert.deepEqual(await s.prompt('old'), body);
  await s.create();
  assert.equal(s.guide.pending(first), 'first');
  const sent = await s.prompt('p1');
  await setImmediate();
  assert.deepEqual(sent, { ...body, content: [...body.content, { type: 'text', text: '\n\n' + copy.en.ask }] });
  s.language = 'zh';
  assert.deepEqual(await s.prompt('p1'), sent);
  assert.deepEqual(await s.prompt('p2'), body);
  assert.deepEqual(await s.prompt('p3'), body);
  await setImmediate();
  assert.equal(s.calls.length, 6);
  assert.equal(s.seen.length, 4); // A confirmed duplicate PUT must not re-arm the engine.
  assert.equal(s.guide.pending(first), undefined);
  assert.doesNotMatch(s.snapshot(), /private|executor|file-1|XT_ADVISOR/);
});

test('a valid remote receipt is scoped once and cannot affect another host, account or chat', async t => {
  const s = fixture(t);
  const host = remoteHost('account', 'one');
  const other = remoteHost('account', 'two');
  const session = remoteId(host, 's');
  const proxy = '/hosts/' + host + '/proxy/api/v1/sessions';
  const target = s.target = { defaults: host, session };
  s.result = () => Response.json({ code: 0, data: { id: session, host_id: host } });
  await s.send(proxy, {}, 'POST');
  assert.deepEqual(s.changes, [[host, session]]);
  s.result = undefined;
  for (const key of [first, { defaults: 'another', session }, { defaults: host, session: 'elsewhere' }]) {
    s.target = key;
    assert.deepEqual(await s.send(proxy + '/s/prompts/p1'), body);
  }
  s.target = target;
  assert.deepEqual(await s.send('/hosts/' + other + '/proxy/api/v1/sessions/' + session + '/prompts/p1'), body);
  assert.equal((await s.send(proxy + '/s/prompts/p1')).content.length, 3);
  await setImmediate();
  s.guide.observe(frame());
  assert.equal(s.guide.pending(target), undefined);
  s.guide.observe(JSON.stringify(tagRemote(JSON.parse(frame()), host)));
  assert.equal(s.guide.pending(target), 'restore');
  assert.equal((await s.send('/sessions/' + session + '/prompts/p2')).content.length, 3);
  assert.deepEqual(await s.send(proxy + '/s/prompts/p3'), body);
});

const steer = {
  ...body, delivery: 'steer',
  metadata: { ...body.metadata, edit_text: 'draft', kimi_code_composer: {
    ...body.metadata.kimi_code_composer, version: 1, doc: { type: 'doc', content: [{ type: 'paragraph' }] },
  } },
};

test('a remote composer steer can open a turn while background jobs run, and carries the guide only once', async t => {
  const s = fixture(t);
  const host = remoteHost('account', 'one');
  const target = s.target = { defaults: host, session: remoteId(host, 's') };
  const path = '/hosts/' + host + '/proxy/api/v1/sessions/' + target.session + '/prompts/';
  s.guide.arm(target, 'next');
  s.result = () => Response.json({ code: 0, data: { prompt_id: 'msg_1', submitted: true, accepted_as: 'turn' } });
  const sent = await s.send(path + 'msg_1', steer);
  assert.deepEqual(sent, { ...steer, content: [...steer.content, { type: 'text', text: '\n\n' + copy.en.ask }] });
  await setImmediate();
  assert.equal(s.guide.status(target), 'active');
  s.reload();
  s.result = undefined;
  assert.deepEqual(await s.send(path + 'msg_1', steer), sent);
  assert.deepEqual(await s.send(path + 'msg_2', steer), steer);
  assert.deepEqual(await s.send(path + 'msg_3'), body);
  assert.equal(s.calls.length, 4);
  s.guide.observe(JSON.stringify(tagRemote(JSON.parse(frame()), host)));
  assert.equal(s.guide.pending(target), 'restore');
  assert.deepEqual(await s.send(path + 'msg_4', steer), sent);
  await setImmediate();
  s.guide.cancel(target);
  assert.deepEqual(await s.send(path + 'msg_5', steer), steer);
});

test('modern turn, steer and queue receipts settle only the matching submitted prompt', async t => {
  for (const [fields, state] of [
    [{ accepted_as: 'turn' }, 'active'], [{ accepted_as: 'steer' }, 'active'],
    [{ accepted_as: 'queue' }, 'queued'], [{ accepted_as: 'queue', status: 'queued' }, 'queued'],
    [{ accepted_as: 'turn', prompt_id: 'other' }, 'uncertain'], [{ accepted_as: 'unknown' }, 'uncertain'],
    [{ accepted_as: 'steer', submitted: false, aborted: true }, 'pending'],
    [{ status: 'queued', submitted: false, aborted: true }, 'pending'],
  ]) {
    const s = fixture(t);
    s.guide.arm(first, 'next');
    s.result = () => Response.json({ code: 0, data: { prompt_id: 'p1', submitted: true, ...fields } });
    await s.prompt('p1');
    await setImmediate();
    assert.equal(s.guide.status(first), state, JSON.stringify(fields));
    if (state === 'pending') assert.equal(s.guide.pending(first), 'retry');
  }
});

test('only a native main composer steer can attach pending instructions', async t => {
  const s = fixture(t);
  s.guide.arm(first, 'next');
  for (const extra of [{ agent_id: 'side' }, { goal_control: 'pause' }, { metadata: {} },
    { metadata: { ...steer.metadata, 'xtools.advisor': true } }]) {
    const request = { ...steer, ...extra };
    assert.deepEqual(await s.prompt('skip', request), request);
    assert.equal(s.guide.pending(first), 'next');
  }
  const legacy = { ...steer, prompt_id: 'p1' };
  delete legacy.delivery;
  assert.equal((await s.send('/sessions/s/steer', legacy, 'POST')).content.length, 3);
  await setImmediate();
  assert.equal(s.guide.status(first), 'active');
});

test('failed, foreign or SSH creation and non-main traffic cannot arm or consume the guide', async t => {
  const s = fixture(t);
  for (const result of [{ code: 1, data: { id: 's' } }, { code: 0, data: { id: 's', host_id: 'ssh' } },
    { code: 0, data: { id: 's', environment_id: 'ssh' } }, { code: 0, data: {} }]) {
    s.result = () => Response.json(result);
    await s.create();
  }
  s.result = undefined;
  await s.send('/hosts/ssh/proxy/api/v1/sessions', {}, 'POST');
  assert.deepEqual(s.changes, []);
  await s.create();
  for (const extra of [{ agent_id: 'side' }, { metadata: { 'xtools.advisor': true } }, { delivery: 'steer' }]) {
    const payload = { ...body, ...extra };
    assert.deepEqual(await s.prompt('p0', payload), payload);
  }
  assert.equal(s.guide.pending(first), 'first');
  const legacy = await s.send('/sessions/s/prompts', { ...body, prompt_id: 'p1' }, 'POST');
  assert.equal(legacy.content.length, 3);
  assert.equal(legacy.prompt_id, 'p1');
});

test('successful compaction coalesces until the next user prompt, survives reload and ignores replays', async t => {
  const s = fixture(t);
  await s.create();
  await s.prompt('p1');
  await setImmediate();
  s.reload();
  for (const event of [frame({ error: { code: 'compaction.failed' } }), frame({ outcome: 'cancelled' }),
    frame({}, { agent_id: 'agent-1' }), frame({}, { session_id: 'other' }), frame({}, { type: 'turns' }),
    frame({}, { type: 'item.delta' }), frame({ summary: '' }, { type: 'item.started' }), frame({ type: 'tool_call' })]) {
    s.guide.observe(event);
    assert.equal(s.guide.pending(first), undefined);
  }
  s.guide.observe(frame());
  s.guide.observe(frame({ item_id: 'compact-2' }));
  s.reload();
  assert.equal(s.calls.length, 2);
  assert.equal(s.guide.pending(first), 'restore');
  assert.doesNotMatch(s.snapshot(), /private/);
  const [restored, later] = await Promise.all([s.prompt('p2'), s.prompt('p3')]);
  assert.equal(restored.content.length, 3);
  assert.deepEqual(later, body);
  await setImmediate();
  const turn = { turn_id: 'turn-1', items: [JSON.parse(frame()).payload.item] };
  s.guide.observe(frame({}, { type: 'turn.ended', turn }));
  assert.deepEqual(await s.prompt('p4'), body);
  s.guide.observe(frame({}, { type: 'turn.ended', turn: { ...turn, turn_id: 'turn-2' } }));
  assert.equal(s.guide.pending(first), 'restore');
  s.guide.cancel(first);
  assert.deepEqual(await s.prompt('p5'), body);
});

test('cancel on the landing screen skips this chat, explicit instructions are kept verbatim and can be restored', async t => {
  const s = fixture(t);
  s.guide.cancel({ defaults: first.defaults });
  await s.create();
  assert.deepEqual(await s.prompt('p1'), body);
  s.guide.observe(frame());
  assert.deepEqual(await s.prompt('p2'), body);
  const explicit = { ...body, content: [{ type: 'text', text: 'Task\n' + copy.zh.ask }] };
  assert.deepEqual(await s.prompt('p3', explicit), explicit);
  await setImmediate();
  s.guide.observe(frame());
  assert.equal(s.guide.pending(first), 'restore');
  s.guide.reset();
  assert.deepEqual(await s.prompt('p4'), body);
});

test('an unconfirmed prompt cannot restore instructions or cause an independent send', async t => {
  const s = fixture(t);
  await s.create();
  s.result = () => Response.json({ code: 0, data: { prompt_id: 'wrong', status: 'running' } });
  assert.equal((await s.prompt('p1')).content.length, 3);
  await setImmediate();
  s.guide.observe(frame());
  assert.deepEqual(await s.prompt('p2'), body);
  assert.equal(s.calls.length, 3);
});

test('compaction racing a background chat receipt waits for confirmation and belongs only to that chat', async t => {
  const s = fixture(t);
  await s.create();
  const { resolve, promise } = Promise.withResolvers();
  s.result = () => promise;
  const firstSend = s.prompt('p1');
  s.target = { ...first, session: 'another' };
  s.guide.observe(frame());
  assert.equal(s.guide.pending(first), undefined);
  resolve(Response.json({ code: 0, data: { prompt_id: 'p1', status: 'queued' } }));
  await firstSend;
  await setImmediate();
  assert.equal(s.guide.pending(s.target), undefined);
  assert.equal(s.guide.pending(first), 'restore');
  s.target = first;
  s.result = undefined;
  assert.equal((await s.prompt('p2')).content.length, 3);
});

test('existing chats inherit the guide independently, with scoped receipts and persistent cancellation', async t => {
  const s = fixture(t);
  const saved = new Map();
  const settings = advisorSettings({ getItem: k => saved.get(k), setItem: (k,v) => saved.set(k,v) });
  const host = first.defaults;
  const smart = { primary: { id: 'model', provider: 'provider' }, mode: 'smart', autoInstructions: true };
  settings.write(host, smart, undefined, true);
  settings.write('excluded', null);
  const open = session => {
    s.target = { ...first, session };
    if (settings.read(session, host).autoInstructions) s.guide.arm(s.target, 'next');
    return s.guide.status(s.target);
  };
  assert.equal(open('s'), 'pending');
  assert.equal((await s.prompt('continue')).content.length, 3);
  await setImmediate();
  assert.equal(open('s'), 'active');
  assert.equal(open('excluded'), 'missing');
  assert.equal(open('other'), 'pending');
  s.guide.cancel(s.target);
  s.guide.disconnect();
  s.reload();
  assert.equal(open('other'), 'skipped');
  assert.deepEqual(await s.send('/sessions/other/prompts/not-now'), body);
  assert.equal(open('s'), 'active');
  assert.deepEqual(await s.prompt('again'), body);
  assert.equal(s.guide.status({ ...first, defaults: 'other-account/space/local' }), 'missing');
  assert.equal(s.guide.status({ ...first, defaults: 'account/other-space/local' }), 'missing');
  assert.equal(s.guide.status({ ...first, defaults: 'account/space/remote' }), 'missing');
  assert.equal(s.calls.length, 3);
});

test('ineligible main messages do not consume an existing-chat guide, even before a duplicate PUT', async t => {
  const s = fixture(t);
  s.guide.arm(first, 'next');
  for (const data of [{ goal_control: 'pause' }, { goal_objective: 'stop' },
    { content: [body.content[1]] }, { content: [{ type: 'text', text: 'Explain [[XT_ADVISOR]]' }] },
    { agent_id: 'sub' }, { delivery: 'steer' }, { metadata: { 'xtools.advisor': true } }]) {
    const request = { ...body, ...data };
    assert.deepEqual(await s.prompt('skip', request), request);
    assert.equal(s.guide.pending(first), 'next');
  }
  const explicit = { ...body, content: [{ type: 'text', text: copy.zh.ask }] };
  assert.deepEqual(await s.prompt('manual', explicit), explicit);
  await setImmediate();
  assert.equal(s.guide.status(first), 'active');
  assert.deepEqual(await s.prompt('later'), body);
});

test('a rejected guide is retried once on the same or a new ID and is not active until acknowledged', async t => {
  for (const next of ['rejected', 'different', 'failed']) {
    const s = fixture(t);
    s.guide.arm(first, 'next');
    s.result = () => next === 'different' ? Response.json({ code: 40401 }) : next === 'failed' ?
      Response.json({ code: 0, data: { prompt_id: 'rejected', status: 'failed' } }) : Response.json({}, { status: 400 });
    const sent = await s.prompt('rejected');
    await setImmediate();
    assert.equal(s.guide.status(first), 'pending');
    assert.equal(s.guide.pending(first), 'retry');
    s.reload();
    s.language = 'zh';
    s.result = undefined;
    const retried = await s.prompt(next);
    if (next === 'rejected') assert.deepEqual(retried, sent);
    else assert.ok(retried.content.at(-1).text.includes(copy.zh.ask));
    await setImmediate();
    assert.equal(s.guide.status(first), 'active');
    assert.deepEqual(await s.prompt('later'), body);
  }
});

test('lost delivery stays uncertain across reload until a matching retry or explicit re-arm', async t => {
  const s = fixture(t);
  s.guide.arm(first, 'next');
  s.result = () => Promise.reject(new Error('connection lost'));
  await assert.rejects(s.prompt('unknown'), /connection lost/);
  await setImmediate();
  assert.equal(s.calls.length, 1);
  assert.equal(s.guide.status(first), 'uncertain');
  s.reload();
  s.guide.arm(first, 'next');
  s.result = undefined;
  assert.deepEqual(await s.prompt('unrelated'), body);
  assert.equal(s.guide.status(first), 'uncertain');
  assert.deepEqual(await s.prompt('unknown'), s.calls[0].request);
  await setImmediate();
  assert.equal(s.guide.status(first), 'active');
  s.guide.observe(frame());
  s.result = () => Response.json({ code: 0, data: { status: 'running', prompt_id: 'wrong' } });
  await s.prompt('restore');
  await setImmediate();
  assert.equal(s.guide.status(first), 'uncertain');
  s.guide.arm(first, 'retry');
  assert.equal(s.guide.pending(first), 'next');
  s.result = undefined;
  assert.equal((await s.prompt('resend')).content.length, 3);
  await setImmediate();
  assert.equal(s.guide.status(first), 'active');
});

test('queued guide waits for the main prompt and is not appended to later messages in the queue', async t => {
  const s = fixture(t);
  s.guide.arm(first, 'next');
  s.result = () => Response.json({ code: 0, data: { prompt_id: 'q', status: 'queued' } });
  await s.prompt('q');
  await setImmediate();
  assert.equal(s.guide.status(first), 'queued');
  s.reload();
  assert.deepEqual(await s.prompt('q2'), body);
  const user = { type: 'user_message', prompt_ids: ['q'], text: 'private draft' };
  s.guide.observe(frame(user, { agent_id: 'side' }));
  assert.equal(s.guide.status(first), 'queued');
  s.guide.observe(frame(user, { type: 'item.started' }));
  assert.equal(s.guide.status(first), 'active');
  s.guide.observe(frame({}, { type: 'turns.removed', turn_ids: ['turn-1'] }));
  assert.equal(s.guide.status(first), 'pending');
});

test('latest main history restores missed receipts and compaction in order without retaining text', async t => {
  const s = fixture(t);
  const user = { type: 'user_message', prompt_ids: ['one'], text: 'private draft\n' + copy.zh.ask };
  const compact = JSON.parse(frame()).payload.item;
  const history = (...items) => [{ turn_id: 'turn-1', items }];
  s.guide.arm(first, 'next');
  s.guide.reconcile(first, history({ type: 'assistant_message', text: copy.en.ask }));
  assert.equal(s.guide.status(first), 'pending');
  s.guide.observe(frame({}, { type: 'turns', turns: history(user, compact) }));
  assert.equal(s.guide.pending(first), 'restore');
  assert.equal((await s.prompt('restore')).content.length, 3);
  await setImmediate();
  s.reload();
  const restored = { ...user, prompt_ids: ['restore'], text: 'private display text only' };
  s.guide.reconcile(first, history(user, compact, restored));
  assert.equal(s.guide.status(first), 'active');
  s.guide.observe(frame());
  assert.deepEqual(await s.prompt('ordinary'), body);
  await s.guide.check(first, async () => history(restored, { ...compact, item_id: 'new' }));
  assert.equal(s.guide.pending(first), 'restore');
  assert.doesNotMatch(s.snapshot(), /private|XT_ADVISOR|summary/);
  assert.equal(s.calls.length, 2);
});

test('an old history read cannot replace a new receipt or a cancellation', async t => {
  const s = fixture(t);
  s.guide.arm(first, 'next');
  const reading = Promise.withResolvers();
  const check = s.guide.check(first, () => reading.promise);
  s.guide.cancel(first);
  reading.resolve([{ turn_id: 't', items: [{ type: 'user_message', text: copy.en.ask }] }]);
  await check;
  assert.equal(s.guide.status(first), 'skipped');
  s.guide.arm(first, 'next', true);
  const later = Promise.withResolvers();
  const checkAgain = s.guide.check(first, () => later.promise);
  await s.prompt('new');
  await setImmediate();
  later.resolve([{ turn_id: 'old', items: [JSON.parse(frame()).payload.item] }]);
  await checkAgain;
  assert.equal(s.guide.status(first), 'active');
});

test('old window receipts migrate once, survive identity initialization and synchronize between windows', () => {
  const kv = () => {
    const data = new Map();
    return { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) };
  };
  const storage = kv(), legacyStorage = kv();
  const key = 'test.instructions';
  legacyStorage.setItem(key, JSON.stringify([[JSON.stringify([first.defaults, first.session]),
    { prompt: 'old', confirmed: true, locale: 'zh', events: [] }]]));
  const create = () => createAdvisorInstructions({ storage, legacyStorage, key, copy, changed() {},
    language: () => 'en', resolve: () => first });
  const a = create();
  assert.equal(legacyStorage.getItem(key), null);
  a.disconnect();
  a.arm(first, 'next');
  assert.equal(a.status(first), 'active');
  assert.equal(a.prepare(first, 'again', body), undefined);
  const b = create();
  b.observe(frame());
  a.sync();
  assert.equal(a.pending(first), 'restore');
  a.cancel(first);
  b.sync();
  assert.equal(b.status(first), 'skipped');
  b.observe(frame({ item_id: 'later' }));
  assert.equal(create().status(first), 'skipped');
  assert.doesNotMatch(storage.getItem(key), /private|XT_ADVISOR|file-1/);
});

test('a matching main history can resolve an uncertain write; stale snapshots cannot drop newer compaction', async t => {
  const s = fixture(t);
  s.guide.arm(first, 'next');
  s.result = () => Response.json({}, { status: 504 });
  await s.prompt('uncertain');
  await setImmediate();
  assert.equal(s.guide.status(first), 'uncertain');
  const turn = { turn_id: 'turn-1', items: [{ type: 'user_message', prompt_ids: ['uncertain'], text: 'private display text' }] };
  s.guide.reconcile(first, [turn]);
  assert.equal(s.guide.status(first), 'active');
  s.guide.observe(frame());
  s.guide.reconcile(first, [turn]);
  assert.equal(s.guide.pending(first), 'restore');
  s.guide.reconcile(first, [turn, { turn_id: 'turn-2', items: [{ type: 'user_message', prompt_ids: ['manual'], text: copy.en.ask }] }]);
  assert.equal(s.guide.status(first), 'active');
});
