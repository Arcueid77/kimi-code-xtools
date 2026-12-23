import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createPatchManager } from '../src/patch-manager.mjs';
import { remoteHost, remoteId, tagRemote } from '../src/remote-identity.mjs';
import { preferences, trackAdvisorPrompts } from '../src/advisor.mjs';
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
    state.seen.push([session, prompt, (await (await receipt).json()).code]);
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

test('only an actual creation unlocks the first message, preserving metadata and attachments over retries', async t => {
  const s = fixture(t);
  assert.deepEqual(await s.prompt('old'), body);
  await s.create();
  assert.equal(s.guide.pending(first), 'first');
  const sent = await s.prompt('p1');
  assert.deepEqual(sent, { ...body, content: [...body.content, { type: 'text', text: '\n\n' + copy.en.ask }] });
  s.language = 'zh';
  assert.deepEqual(await s.prompt('p1'), sent);
  assert.deepEqual(await s.prompt('p2'), body);
  assert.deepEqual(await s.prompt('p3'), body);
  await setImmediate();
  assert.equal(s.calls.length, 6);
  assert.equal(s.seen.length, 5);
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
