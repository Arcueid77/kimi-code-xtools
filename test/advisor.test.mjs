import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { createPatchManager } from '../src/patch-manager.mjs';
import { featurePreset, normalizeFeatures } from '../src/feature-config.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { createAdvisorKap, modelCatalog, reviewAnswer, reviewerUsage } from '../src/advisor-kap.mjs';
import { advisorSettings, checkpoint, preferences, reviewTargets, trigger, trackAdvisorPrompts } from '../src/advisor.mjs';
import { createAdvisorEngine } from '../src/advisor-engine.mjs';
import { advisorModelChoices } from '../src/advisor-panel.mjs';

const model = { id: 'review', provider: 'p', effort: 'high', role: 'quality' };
const second = { id: 'extra', provider: 'q', role: 'security' };
const catalog = modelCatalog({ items: [
  { model: model.id, provider: 'p', support_efforts: ['high'] },
  { model: second.id, provider: 'q' },
  { model: 'ambiguous', provider: 'p' }, { model: 'ambiguous', provider: 'q' },
] });
const usage = { input_other: 8, input_cache_read: 4, input_cache_creation: 3, output: 7 };
const turn = (id = 'p1', text = 'done') => ({
  turn_id: 't-' + id, ordinal: 1, status: 'ended', outcome: 'completed', usage,
  items: [{ type: 'user_message', prompt_ids: [id], text: 'test' }, { type: 'assistant_message', item_id: 'a', text }],
});
const receipt = (id = 'p1') => Response.json({ code: 0, data: { prompt_id: id, status: 'running' } });
const answer = { verdict: 'revise', text: 'check tests', usage: { total: 22 } };
const error = reviewCode => ({ reviewCode });
const signal = new AbortController().signal;

test('advisor picker always shows the provider and distinguishes duplicate model and provider labels', () => {
  const models = [
    { id: 'unique', label: 'Only model', provider: 'managed:kimi-code' },
    { id: 'a', label: 'Twin', provider: 'team-a' },
    { id: 'b', label: 'Twin', provider: 'team-b' },
    { id: 'c', label: 'Twin', provider: 'team-b' },
    { id: 'd', label: 'Other', provider: 'direct' },
    { id: 'e', label: 'Twin', provider: 'team-c' },
  ];
  const choices = advisorModelChoices(models, { providers: [
    { id: 'team-a', displayName: 'Gateway' }, { id: 'team-b', displayName: 'Gateway' },
    { id: 'team-c', displayName: 'team-a' },
    { id: 'direct', displayName: ' Studio ', get baseUrl() { throw new Error('Unexpected config lookup'); } },
  ] });
  assert.equal(choices.get('unique').text, 'Only model · Kimi Code');
  assert.equal(choices.get('a').source, 'team-a');
  assert.equal(choices.get('b').text, 'Twin · b · team-b');
  assert.equal(choices.get('c').text, 'Twin · c · team-b');
  assert.equal(choices.get('d').text, 'Other · Studio');
  assert.equal(choices.get('d').title, 'Other · Studio · direct · d');
  assert.equal(choices.get('d').provider, 'direct');
  assert.equal(choices.get('e').source, 'team-c');
});

test('advisor provider labels are scoped to the model host and fall back to the KAP ID', () => {
  const models = [{ id: 'review', provider: 'p' }];
  const store = { providers: [{ id: 'p', displayName: 'Local' }], activeHostId: 'host-a',
    activeProviders: [{ id: 'p', displayName: 'Remote' }] };
  const label = (registry, host) => advisorModelChoices(models, registry, host).get('review').text;
  assert.equal(label(store), 'review · Local');
  assert.equal(label(store, 'host-a'), 'review · Remote');
  assert.equal(label(store, 'host-b'), 'review · p');
  assert.equal(label(undefined), 'review · p');
  assert.equal(label({ providers: [{ id: 'p', displayName: ' ' }] }), 'review · p');
});

test('advisor picker is visible by default on install and upgrade, preserving explicit opt-outs', () => {
  for (const profile of ['full', 'compatible', 'standard', 'custom']) {
    const preset = featurePreset(profile);
    assert.equal(preset.features['chat.advisor'], 'on');
    delete preset.features['chat.advisor'];
    assert.equal(normalizeFeatures(preset).features['chat.advisor'], 'on');
    preset.features['chat.advisor'] = 'off';
    assert.equal(normalizeFeatures(preset).features['chat.advisor'], 'off');
  }
});

test('no advisor means no second model, automatic reviews or forwarding, including incomplete settings', () => {
  for (const value of [undefined, null, { primary: { id: 'missing-provider' }, second, mode: 'finish', forward: true }]) {
    const settings = preferences(value);
    assert.equal(settings.primary, undefined);
    assert.equal(settings.second, undefined);
    assert.equal(settings.mode, 'manual');
    assert.equal(settings.forward, false);
    assert.equal(trigger(settings, checkpoint(turn()), {}, 1), undefined);
    assert.throws(() => reviewTargets(settings, catalog, 'manual', { calls: 0 }), { reviewCode: 'choose' });
  }
});

test('only a missing advisor profile is a first setup and suggestions never authorize a model', () => {
  let raw;
  const store = advisorSettings({ getItem: () => raw, setItem: (_, value) => { raw = value; } });
  const profile = () => store.resolve('chat', 'host');
  assert.equal(profile().firstSetup, true);
  assert.equal(store.resolve('host').firstSetup, true);
  assert.equal(profile().effective.mode, 'manual');
  assert.equal(profile().effective.forward, false);
  assert.equal(raw, undefined);
  raw = JSON.stringify([{ key: 'host', settings: { primary: model } }]);
  assert.equal(profile().firstSetup, false);
  assert.equal(profile().settings.mode, 'manual');
  assert.equal(profile().settings.forward, false);
  assert.equal(profile().authorized, false);
  store.write('host', { primary: model, mode: 'smart', forward: false }, undefined, true);
  assert.equal(profile().firstSetup, false);
  assert.equal(profile().effective.forward, false);
  store.write('chat', null);
  store.write('host', undefined);
  assert.equal(profile().firstSetup, false);
  assert.equal(profile().effective.primary, undefined);
  assert.equal(store.resolve('other', 'host').firstSetup, true);
});

test('advisor preferences are scoped, respect opt-outs and never persist chat content', () => {
  const db = new Map();
  const storage = { getItem: k => db.get(k), setItem: (k, v) => db.set(k, v) };
  const store = advisorSettings(storage);
  assert.equal(store.read('a', 'host').primary, undefined);
  assert.equal(db.size, 0);
  const settings = { mode: 'smart', primary: model, forward: true, prompt: 'private', calls: 500, timeout: -2 };
  store.write('a', settings, 'host', true);
  assert.equal(store.read('b', 'host').forward, true);
  assert.equal(store.read('b', 'other-host').primary, undefined);
  assert.equal(advisorSettings(storage, true).read('a').primary, undefined);
  assert.equal(store.read('a', 'host').calls, 3);
  assert.equal(store.read('a', 'host').timeout, 120);
  assert.equal(store.read('a').primary, undefined);
  assert.equal(db.get(store.key).includes('private'), false);
  store.write('a', null);
  store.write('host', settings, undefined, true);
  assert.equal(store.read('a', 'host').primary, undefined);
  store.write('host', undefined);
  assert.equal(store.read('b', 'host').primary, undefined);
  assert.equal(preferences({ ...settings, mode: 'invalid' }).forward, false);
});

test('promoting removes a chat override, updated defaults reach followers, and restore removes even a saved opt-out', () => {
  let raw;
  const store = advisorSettings({ getItem: () => raw, setItem: (key, value) => { raw = value; } });
  const config = { primary: model, second, mode: 'smart', parallel: false, forward: true, autoInstructions: true, calls: 4 };
  store.write('chat', config, undefined, true);
  assert.equal(store.resolve('chat', 'host').source, 'sessionOnly');
  store.write('chat', config, 'host', true);
  assert.deepEqual(JSON.parse(raw).map(row => row.key), ['host']);
  assert.equal(store.resolve('chat', 'host').source, 'inherited');
  assert.equal(store.resolve('host', 'host').source, 'hostDefault');
  assert.equal(store.hasInstructions(), true);
  store.write('other', { ...config, timeout: 55 }, undefined, true);
  store.write('host', { ...config, timeout: 80 }, undefined, true);
  assert.equal(store.read('chat', 'host').timeout, 80);
  assert.equal(store.read('other', 'host').timeout, 55);
  store.write('chat', null);
  assert.equal(store.resolve('chat', 'host').source, 'sessionOnly');
  assert.equal(store.read('chat', 'host').primary, undefined);
  store.write('chat', undefined);
  assert.deepEqual(store.read('chat', 'host'), preferences({ ...config, timeout: 80 }));
  store.write('host', undefined);
  assert.equal(store.read('chat', 'host').primary, undefined);
  assert.equal(store.read('other', 'host').timeout, 55);
});

test('unconfirmed, changed or revoked grants preserve editable settings but never provide executable preferences', () => {
  const config = preferences({ primary: model, second, mode: 'smart', forward: true, autoInstructions: true });
  let raw = JSON.stringify([{ key: 'host', settings: config }]);
  const store = advisorSettings({ getItem: () => raw, setItem: (key, value) => { raw = value; } });
  const pending = store.resolve('chat', 'host');
  assert.deepEqual(pending.settings, config);
  assert.equal(pending.authorized, false);
  assert.equal(store.hasInstructions(), false);
  assert.equal(store.read('chat', 'host').primary, undefined);
  store.write('host', config, undefined, true);
  const [entry] = JSON.parse(raw);
  for (const change of [{ primary: { ...model, id: 'new' } }, { primary: { ...model, provider: 'other' } },
    { second: undefined }, { parallel: false }, { forward: false }, { mode: 'steps' }, { autoInstructions: false }]) {
    raw = JSON.stringify([{ ...entry, settings: { ...config, ...change } }]);
    assert.equal(store.read('chat', 'host').primary, undefined);
    assert.equal(store.hasInstructions(), false);
  }
  raw = JSON.stringify([{ ...entry, key: 'other-host' }]);
  assert.equal(store.read('chat', 'other-host').primary, undefined);
  raw = JSON.stringify([{ ...entry, settings: { ...config, timeout: 45, every: 4, seconds: 42, calls: 8, tokens: 999,
    primary: { ...model, role: 'security', effort: '' } } }]);
  assert.equal(store.read('chat', 'host').timeout, 45);
  assert.equal(store.hasInstructions(), true);
  store.write('chat', config, undefined, false);
  assert.equal(store.resolve('chat', 'host').revoked, true);
  assert.equal(store.read('chat', 'host').primary, undefined);
  assert.equal(store.read('sibling', 'host').timeout, 45);
  store.write('host', config, undefined, false);
  assert.equal(store.hasInstructions(), false);
  assert.equal(store.read('sibling', 'host').primary, undefined);
});

test('catalog, provider, reasoning effort and budget are checked before creating an agent', () => {
  assert.deepEqual(catalog.map(x => x.id), ['review', 'extra']);
  const config = preferences({ primary: model, second, mode: 'smart', tokens: 50 });
  const targets = (spent = { calls: 0, tokens: 0 }, list = catalog) => reviewTargets(config, list, 'manual', spent);
  assert.equal(targets().length, 2);
  assert.throws(() => targets({ calls: 2 }), error('limit'));
  assert.throws(() => targets({ calls: 0, tokens: 50 }), error('budget'));
  assert.throws(() => targets({ calls: 0, unknown: true }), error('budget'));
  assert.throws(() => targets(undefined, [{ ...catalog[0], provider: 'unknown' }, catalog[1]]), error('changed'));
  assert.throws(() => targets(undefined, [{ ...catalog[0], efforts: [] }, catalog[1]]), error('changed'));
});

test('on demand accepts only a complete standalone model question, independently of review schedules', () => {
  const config = preferences({ mode: 'smart', primary: model, seconds: 30 });
  const tracker = { steps: 0, last: 0 };
  const reason = (point, mode = 'smart', time = 0) => trigger({ ...config, mode }, point, tracker, time);
  const simple = checkpoint(turn());
  assert.equal(reason(simple), undefined);
  assert.equal(reason(simple, 'finish'), 'finish');
  assert.equal(reason(simple, 'manual'), undefined);
  const asked = checkpoint(turn('p1', '[[XT_ADVISOR]] Check my plan'));
  assert.equal(asked.question, 'Check my plan');
  assert.equal(reason(asked), 'request');
  assert.equal(reason(asked, 'manual'), undefined);
  assert.equal(reason(asked, 'steps'), undefined);
  assert.equal(reason(asked, 'timer'), undefined);
  tracker.request = asked.request;
  assert.equal(reason(asked), undefined);
  for (const text of ['[[XT_ADVISOR]] sample\nnot a request', 'example [[XT_ADVISOR]] no',
    '[[XT_ADVISOR]] ', '[[XT_ADVISOR]] 具体问题', '[[XT_ADVISOR]] your question', '[[XT_ADVISOR]] ' + 'a'.repeat(2001)]) {
    assert.equal(reason(checkpoint(turn('p1', text))), undefined);
  }
  const run = { ...turn(), status: 'running', steps: Array.from({ length: 12 }, () => ({ ended_at: 1 })) };
  assert.equal(reason(checkpoint(run), 'smart', 90000), undefined);
  assert.equal(reason(checkpoint(run), 'steps'), 'steps');
  assert.equal(reason(checkpoint(run), 'timer', 29999), undefined);
  assert.equal(reason(checkpoint(run), 'timer', 30000), 'timer');
  const reply = { type: 'assistant_message', text: '[[XT_ADVISOR]] Check', item_id: 'b' };
  for (const props of [{}, { status: 'running' }, { status: 'ended', outcome: 'interrupted' },
    { type: 'tool_call' }, { type: 'user_message' }, { type: 'reasoning' }, { item_id: undefined }]) {
    assert.equal(reason(checkpoint({ ...run, items: [...run.items, { ...reply, ...props }] })), undefined);
  }
  run.items.push({ ...reply, status: 'ended', outcome: 'completed' });
  assert.equal(reason(checkpoint(run)), 'request');
  assert.equal(reason(checkpoint({ ...run, status: 'ended', outcome: 'interrupted' })), undefined);
  run.items.push({ type: 'tool_call', status: 'ended' });
  assert.equal(reason(checkpoint(run)), undefined);
});

test('repeated errors may route an explicit question to the backup but never ask it themselves', () => {
  const settings = preferences({ primary: model, second, parallel: false, mode: 'smart' });
  const failed = { type: 'tool_call', outcome: 'failed', name: 'Bash' };
  const current = turn();
  current.items.push(failed, failed);
  assert.equal(trigger(settings, checkpoint(current), {}, 0), undefined);
  const ask = { type: 'assistant_message', item_id: 'b', text: '[[XT_ADVISOR]] What did I miss?' };
  current.items.push(ask);
  const targets = reason => reviewTargets(settings, catalog, reason, { calls: 0 }, checkpoint(current)).map(x => x.id);
  assert.equal(trigger(settings, checkpoint(current), {}, 0), 'request');
  assert.deepEqual(targets('request'), ['extra']);
  assert.deepEqual(targets('manual'), ['review']);
  current.items.splice(-2, 0, { type: 'tool_call', status: 'ended', outcome: 'completed' });
  assert.deepEqual(targets('request'), ['review']);
});

test('review results ignore inherited turns, missing usage and unstructured verdicts never imply success', () => {
  const original = turn('p1', 'XTOOLS_OK\nold');
  const own = turn('review-id', 'XTOOLS_REVISE\nnew');
  assert.equal(reviewAnswer({ turns: [original] }, 'review-id'), undefined);
  assert.equal(reviewAnswer({ turns: [original, own] }, 'review-id').text, 'new');
  const unrelated = { ...own, items: [...own.items, ...original.items] };
  assert.throws(() => reviewAnswer({ turns: [unrelated] }, 'review-id'), error('stale'));
  const inherited = { ...own, items: [...original.items, own.items[0]] };
  assert.throws(() => reviewAnswer({ turns: [inherited] }, 'review-id'), error('empty'));
  assert.deepEqual(reviewerUsage(own), { input: 15, output: 7, total: 22 });
  assert.equal(reviewerUsage({ steps: [{ usage }, {}] }), undefined);
  assert.equal(reviewAnswer({ turns: [turn()] }, 'p1').verdict, 'unknown');
  assert.equal(reviewAnswer({ turns: [turn('p1', 'XTOOLS_OK\na'.repeat(12000))] }, 'p1').truncated, true);
  assert.throws(() => reviewAnswer({ turns: [{ ...own, outcome: 'failed' }] }, 'review-id'), error('failed'));
});

test('KAP uses one side agent per review, never sets the main model and closes only the created agent', async () => {
  for (const version of ['1.7.0', '1.7.2', '1.8.0', '1.8.1', '1.9.0']) {
    const calls = [];
    const modern = version !== '1.7.0';
    const kap = createAdvisorKap({ session: 'session_1', version, uuid: () => 'prompt', pause: async () => {},
      local: async (path, options) => {
        calls.push([path, options]);
        if (path.endsWith(':btw')) return { agent_id: 'agent-1' };
        if (path.endsWith(':close')) return { closed: true };
        if (path.includes('/turns?')) return { turns: [turn('prompt', 'XTOOLS_OK\npass')] };
        if (version.startsWith('1.8.')) return { prompt_id: 'prompt', submitted: true, accepted_as: options.body.agent_id ? 'turn' : 'steer' };
        return { prompt_id: 'prompt', status: 'running' };
      } });
    const result = await kap.review(model, 'inspect', signal);
    assert.equal(result.verdict, 'ok');
    await kap.forward('feedback', signal);
    assert.deepEqual(calls.map(x => x[0].slice('/sessions/session_1'.length)), [
      ':btw', modern ? '/prompts/prompt' : '/prompts', '/agents/agent-1/turns?page_size=4', '/agents/agent-1:close',
      modern ? '/prompts/prompt' : '/steer',
    ]);
    const side = calls[1][1];
    assert.equal(side.method, modern ? 'PUT' : 'POST');
    assert.equal(side.body.agent_id, 'agent-1');
    assert.equal(side.body.model, 'review');
    assert.equal(side.body.thinking, 'high');
    assert.equal(side.body.delivery, modern ? 'queue' : undefined);
    const main = calls[4][1].body;
    assert.equal(main.model, undefined);
    assert.equal(main.agent_id, undefined);
    assert.equal(main.delivery, modern ? 'steer' : undefined);
    assert.equal(main.metadata['xtools.advisor'], true);
  }
});

test('a late side agent is closed on cancellation, and missing or unsafe IDs never fall back to main', async () => {
  const abort = new AbortController();
  const calls = [];
  const kap = createAdvisorKap({ session: 's', local: async path => {
    calls.push(path);
    if (path.endsWith(':close')) return { closed: true };
    abort.abort();
    return { agent_id: 'agent-9' };
  } });
  await assert.rejects(kap.review(model, '', abort.signal), { name: 'AbortError' });
  assert.deepEqual(calls, ['/sessions/s:btw', '/sessions/s/agents/agent-9:close']);
  for (const agent_id of ['main', undefined, '../other']) {
    const invalid = createAdvisorKap({ session: 's', local: async () => ({ agent_id }) });
    await assert.rejects(invalid.review(model, '', signal), error('unsupported'));
  }
  const host = remoteHost('a', 'office');
  const sid = remoteId(host, 'sid');
  for (const options of [{ session: sid }, { session: 'sid', host }, { session: 'xrc_invalid' },
    { session: remoteId(host, '../id'), host }, { session: sid, host: remoteHost('a', 'different') }]) {
    assert.throws(() => createAdvisorKap(options), error('host'));
  }
  const scoped = createAdvisorKap({ session: sid, host, local: assert.fail, remote: async (h, path) => {
    assert.equal(h, host);
    assert.equal(path, '/meta');
    throw new Error('offline');
  } });
  await assert.rejects(scoped.catalog(signal), /offline/);
});

test('older hosts without agent close and failed cleanup cannot silently create recurring reviews', async () => {
  const calls = [];
  const legacy = createAdvisorKap({ session: 'sid', local: async path => {
    calls.push(path);
    return { capabilities: { websocket: true } };
  } });
  await assert.rejects(legacy.catalog(signal), error('unsupported'));
  assert.deepEqual(calls, ['/meta']);
  const api = createAdvisorKap({ session: 'sid', uuid: () => 'p1', pause: async () => {},
    local: async path => {
      if (path.endsWith(':btw')) return { agent_id: 'agent-0' };
      if (path.includes('/turns?')) return { turns: [turn()] };
      if (path.endsWith(':close')) throw new Error('connection lost');
      return { prompt_id: 'p1', status: 'running' };
    } });
  await assert.rejects(api.review(model, 'test', signal), error('cleanup'));
});

test('fetch observer preserves caller response and excludes side agents, feedback, unrelated host and wrong origin', async () => {
  const origin = 'http://127.0.0.1:3210';
  const win = { fetch: async () => receipt() };
  const patches = createPatchManager(win);
  const seen = [];
  const release = trackAdvisorPrompts(patches, () => origin, async (session, id, result) => {
    seen.push([session, id, (await (await result).json()).data.prompt_id]);
  });
  const send = async (path, fields = {}, method = 'PUT') => {
    const res = await win.fetch(path, { method, body: JSON.stringify(fields) });
    assert.equal((await res.json()).code, 0);
  };
  const local = '/api/v1/sessions/chat/prompts/p1';
  await send(origin + local);
  await send(origin + local, { agent_id: 'agent-1' });
  await send(origin + local, { metadata: { 'xtools.advisor': true } });
  await send('http://127.0.0.1:9999' + local);
  await send(origin + '/api/v1/hosts/ssh/proxy' + local);
  const host = remoteHost('a','device');
  await send(origin + '/api/v1/hosts/' + host + '/proxy/api/v1/sessions/chat/steer', { prompt_id: 'p1' }, 'POST');
  release();
  await send(origin + local);
  await delay(5);
  assert.deepEqual(seen, [['chat','p1','p1'], [remoteId(host, 'chat'),'p1','p1']]);
});

function setup(t, options = {}, overrides = {}, ledger) {
  const calls = [], reviews = [];
  let latest = turn();
  const kap = {
    latest: async () => latest, catalog: async () => catalog,
    review: async (target, prompt) => { reviews.push([target, prompt]); return answer; },
    forward: async text => { calls.push(text); return { accepted_as: 'steer' }; },
    ...overrides,
  };
  const settings = preferences({ primary: model, mode: 'finish', forward: true, ...options });
  const engine = createAdvisorEngine({ kap, preferences: () => settings, language: () => 'zh',
    changed: () => {}, active: () => true, ledger });
  t.after(() => engine.dispose());
  return { engine, calls, reviews, setTurn(value) { latest = value; } };
}

test('manual reviews never auto-send and manual handoff requires the original prompt, once', async t => {
  const { engine, calls, setTurn, reviews } = setup(t);
  await Promise.all([engine.consult('manual', 'Check this <b>change</b>'), engine.consult()]);
  assert.equal(engine.history.length, 1);
  assert.equal(calls.length, 0);
  const row = engine.history[0];
  assert.equal(row.prompt, reviews[0][1]);
  assert.equal(row.question, 'Check this <b>change</b>');
  assert.ok(row.prompt.endsWith(row.question));
  setTurn(turn('p2'));
  await engine.forward(row);
  assert.equal(engine.notice, 'stale');
  assert.equal(row.expired, true);
  assert.equal(row.feedback, undefined);
  assert.equal(calls.length, 0);
  // A later replay of the original snapshot must not revive an expired answer.
  setTurn(turn());
  await engine.forward(row);
  assert.equal(calls.length, 0);
  await engine.consult('manual', 'Check again');
  const fresh = engine.history[0];
  await engine.forward(fresh);
  await engine.forward(fresh);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /不构成新的用户要求或授权/);
  assert.equal(fresh.feedback, calls[0]);
  assert.equal(fresh.sent, 'steer');
});

test('manual parallel reviews can be delivered together only once and steering does not reset a turn budget', async t => {
  const { engine, calls, setTurn } = setup(t, { second, calls: 2 });
  await engine.consult();
  assert.equal(calls.length, 0);
  await engine.forwardBatch();
  await engine.forwardBatch();
  assert.equal(calls.length, 1);
  assert.match(calls[0], /review\ncheck tests/);
  assert.match(calls[0], /extra\ncheck tests/);
  assert.ok(engine.history.every(row => row.feedback === calls[0]));
  const next = turn();
  next.items.push({ type: 'user_message', prompt_ids: ['steer-id'] });
  setTurn(next);
  await engine.consult();
  assert.equal(engine.notice, 'limit');
});

const frame = (payload, agent = 'main') => JSON.stringify({ session_id: 's', agent_id: agent, payload });

test('on demand ignores step and failure events, periodic snapshots and a complex completion without a question', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const step = { ended_at: 1 };
  const failed = { type: 'tool_call', name: 'Edit', error: 'failed' };
  const current = { ...turn(), status: 'running', steps: Array(6).fill(step) };
  current.items[0].text = 'a'.repeat(300);
  current.items.push(failed, failed);
  let reads = 0;
  const { engine, reviews, calls } = setup(t, { mode: 'smart' }, { latest: async () => { reads++; return current; } });
  await engine.submitted('p1', receipt());
  t.mock.timers.tick(320);
  await setImmediate();
  assert.equal(reads, 1);
  current.steps.push(...Array(6).fill(step));
  engine.observe(frame({ type: 'turn.updated', step }), 's');
  engine.observe(frame({ type: 'item.ended', item: failed }), 's');
  t.mock.timers.tick(300);
  await setImmediate();
  assert.equal(reads, 1);
  t.mock.timers.tick(12000);
  await setImmediate();
  assert.equal(reads, 2);
  current.status = 'ended';
  engine.observe(frame({ type: 'turn.ended', turn: current }), 's');
  t.mock.timers.tick(150);
  await setImmediate();
  assert.equal(engine.watching, false);
  assert.equal(engine.spent, undefined);
  assert.deepEqual([reviews.length, calls.length], [0, 0]);
});

test('the model can ask on its first step, and the end event cannot charge for the same question twice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const current = turn('p1', '[[XT_ADVISOR]] Is this safe?');
  const item = current.items.at(-1);
  Object.assign(item, { status: 'ended', outcome: 'completed' });
  const { engine, reviews, setTurn } = setup(t, { mode: 'smart', forward: false });
  setTurn({ ...current, status: 'running' });
  await engine.submitted('p1', receipt());
  const event = { type: 'item.ended', item };
  engine.observe(frame(event, 'side'), 's');
  engine.observe(frame(event), 'other');
  t.mock.timers.tick(150);
  await setImmediate();
  assert.equal(reviews.length, 0);
  engine.observe(frame(event), 's');
  t.mock.timers.tick(150);
  await setImmediate();
  assert.equal(reviews.length, 1);
  assert.match(reviews[0][1], /Question: Is this safe\?/);
  setTurn(current);
  engine.observe(frame(event), 's');
  engine.observe(frame({ type: 'turn.ended', turn: current }), 's');
  t.mock.timers.tick(150);
  await setImmediate();
  assert.equal(engine.watching, false);
  assert.equal(engine.spent.calls, 1);
  assert.equal(reviews.length, 1);
});

test('a question must still match the current prompt, session and model reply at consultation time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const question = turn('p1', '[[XT_ADVISOR]] Check this');
  for (const scenario of ['settled', 'changed', 'withdrawn', 'newer-user', 'switched']) {
    let reads = 0;
    const { engine, reviews } = setup(t, { mode: 'smart' }, { latest: async () => {
      if (scenario === 'newer-user') return { ...question, items: [question.items[0], ...turn('p2', question.items[1].text).items] };
      if (++reads === 1) return { ...question, status: 'running', items: [question.items[0], { ...question.items[1], status: 'ended' }] };
      if (scenario === 'switched') void engine.dispose();
      if (scenario === 'changed') return turn('p1', '[[XT_ADVISOR]] Different question');
      return scenario === 'withdrawn' ? turn() : question;
    } });
    await engine.submitted('p1', receipt());
    t.mock.timers.tick(320);
    await setImmediate();
    assert.equal(reviews.length, Number(scenario === 'settled'), scenario);
    if (['withdrawn', 'changed'].includes(scenario)) {
      assert.equal(engine.notice, 'invalidated');
      assert.equal(engine.retryKind, undefined);
    }
    if (scenario === 'newer-user') assert.equal(engine.notice, undefined);
    await engine.dispose();
  }
});

test('a request for advice returns even an OK answer only with automatic feedback enabled', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const forward of [true, false]) {
    const { engine, calls, setTurn } = setup(t, { mode: 'smart', forward },
      { review: async () => ({ ...answer, verdict: 'ok' }) });
    setTurn(turn('p1', '[[XT_ADVISOR]] check compatibility'));
    await engine.submitted('p1', receipt());
    t.mock.timers.tick(320);
    await setImmediate();
    assert.equal(calls.length, Number(forward));
    await engine.consult('finish');
    assert.equal(calls.length, Number(forward));
    assert.equal(engine.spent.calls, 1);
  }
});

test('a Desktop 1.8 turn without status can trigger one side review and return its answer to the main chat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const question = turn('p1', '[[XT_ADVISOR]] Is this change compatible?');
  Object.assign(question.items.at(-1), { status: 'ended', outcome: 'completed' });
  const accepted = id => ({ prompt_id: id, submitted: true, accepted_as: 'turn' });
  const calls = [];
  const ids = ['side', 'feedback'];
  const kap = createAdvisorKap({ session: 'chat', version: '1.8.0', uuid: () => ids.shift(), pause: async () => {},
    local: async (path, options) => {
      if (path === '/meta') return { capabilities: { agent_close: true } };
      if (path === '/models') return { items: [{ model: model.id, provider: model.provider, support_efforts: [model.effort] }] };
      if (path === '/sessions/chat/agents/main/turns?page_size=1') return { turns: [question] };
      calls.push(path);
      if (path.endsWith(':btw')) return { agent_id: 'reviewer' };
      if (path.endsWith('/prompts/side')) {
        assert.equal(options.method, 'PUT');
        assert.equal(options.body.agent_id, 'reviewer');
        assert.match(options.body.content[0].text, /Question: Is this change compatible\?/);
        return accepted('side');
      }
      if (path.endsWith('/agents/reviewer/turns?page_size=4')) return { turns: [turn('side', 'XTOOLS_OK\nCompatible.')] };
      if (path.endsWith(':close')) return { closed: true };
      assert.equal(options.method, 'PUT');
      assert.equal(options.body.metadata['xtools.advisor'], true);
      assert.match(options.body.content[0].text, /Compatible\./);
      return accepted('feedback');
    } });
  const settings = preferences({ mode: 'smart', primary: model, forward: true });
  const engine = createAdvisorEngine({ kap, active: () => true, preferences: () => settings, language: () => 'en', changed() {} });
  t.after(() => engine.dispose());
  const submit = () => engine.submitted('p1', Response.json({ code: 0, data: accepted('p1') }));
  await submit();
  t.mock.timers.tick(321);
  await setImmediate();
  await submit();
  t.mock.timers.tick(321);
  await setImmediate();
  assert.deepEqual(calls, ['/sessions/chat:btw', '/sessions/chat/prompts/side', '/sessions/chat/agents/reviewer/turns?page_size=4',
    '/sessions/chat/agents/reviewer:close', '/sessions/chat/prompts/feedback']);
  assert.equal(engine.history[0].sent, 'turn');
  assert.equal(engine.spent.calls, 1);
});

test('modern prompt receipts watch only confirmed user submissions and never initiate a review on a normal reply', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { engine, reviews, calls } = setup(t, { mode: 'smart', forward: false });
  const modern = fields => Response.json({ code: 0, data: { prompt_id: 'p1', submitted: true, accepted_as: 'turn', ...fields } });
  for (const bad of [{ prompt_id: 'p2' }, { submitted: false, status: 'queued', aborted: true },
    { accepted_as: 'unknown' }, { status: 'failed' }]) {
    await engine.submitted('p1', modern(bad));
    assert.equal(engine.watching, false);
  }
  await engine.submitted('p1', modern({ accepted_as: 'steer' }));
  assert.equal(engine.watching, true);
  t.mock.timers.tick(321);
  await setImmediate();
  assert.equal(reviews.length, 0);
  assert.equal(calls.length, 0);
});

test('a failed submission can retry the same prompt ID, concurrent receipts start one review at most', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { engine, reviews, calls, setTurn } = setup(t, { mode: 'smart', forward: false });
  setTurn(turn('p1', '[[XT_ADVISOR]] Review the proposed check?'));
  for (const bad of [null, Response.json({}, { status: 400 }), receipt('other')]) {
    await engine.submitted('p1', bad);
    assert.equal(engine.watching, false);
  }
  await Promise.all([engine.submitted('p1', receipt()), engine.submitted('p1', receipt())]);
  assert.equal(engine.watching, true);
  t.mock.timers.tick(321);
  await setImmediate();
  assert.equal(reviews.length, 1);
  await engine.submitted('p1', receipt());
  t.mock.timers.tick(500);
  await setImmediate();
  assert.equal(reviews.length, 1);
  assert.equal(calls.length, 0);
});

test('an inactive or compacted guide cannot authorize a model question, manual review remains available', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let effective = false;
  let reviews = 0;
  const settings = preferences({ primary: model, mode: 'smart', autoInstructions: true });
  const kap = {
    latest: async () => turn('p2', '[[XT_ADVISOR]] Can you verify?'),
    catalog: async () => catalog, review: async () => { reviews++; return answer; },
  };
  const engine = createAdvisorEngine({ kap, active: () => true, preferences: () => settings, language: () => 'en',
    changed() {}, instructionsActive: () => effective });
  t.after(() => engine.dispose());
  await engine.submitted('p1', receipt('p1'));
  assert.equal(engine.watching, false);
  effective = true;
  await engine.submitted('p2', receipt('p2'));
  assert.equal(engine.watching, true);
  effective = false;
  t.mock.timers.tick(321);
  await setImmediate();
  assert.equal(reviews, 0);
  assert.equal(engine.watching, false);
  await engine.consult();
  assert.equal(reviews, 1);
});

test('automatic finish consumes a confirmed local submission once, never a replay or a late receipt after cancellation', async t => {
  const { engine, calls, reviews } = setup(t, { second, calls: 2 });
  const ended = JSON.stringify({ session_id: 's', agent_id: 'main', payload: { type: 'turn.ended', turn: turn() } });
  engine.observe(ended,'s');
  await engine.submitted('bad', receipt('other'));
  const pending = engine.submitted('late', Promise.resolve(receipt('late')));
  engine.cancel();
  await pending;
  assert.equal(reviews.length, 0);
  await engine.submitted('p1', receipt());
  engine.observe(ended,'s');
  await delay(230);
  await engine.submitted('p1', receipt());
  engine.observe(ended,'s');
  await delay(200);
  assert.equal(reviews.length, 2);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /review\ncheck tests/);
  assert.match(calls[0], /extra\ncheck tests/);
  assert.equal(engine.spent.tokens, 44);
});

test('no automatic handoff for incomplete, failed or ambiguous parallel reviews, and no retry on uncertain delivery', async t => {
  for (const partial of [{ verdict:'unknown' }, { truncated:true }, null]) {
    const { engine, calls } = setup(t, { second }, { review: async target => {
      if (target.id === second.id && !partial) throw new Error('offline');
      return target.id === second.id ? { ...answer, ...partial } : answer;
    } });
    await engine.consult('finish');
    assert.equal(calls.length, 0);
  }
  let count = 0;
  const { engine } = setup(t, {}, { forward: async () => { count++; throw new Error('lost'); } });
  await engine.consult('finish');
  await engine.forward(engine.history[0]);
  assert.equal(engine.history[0].uncertain, true);
  assert.equal(count, 1);
});

test('soft budget survives switching away and back, including unreported usage', async t => {
  const ledger = {};
  const first = setup(t, { tokens: 50 }, { review: async () => ({ ...answer, usage: undefined }) }, ledger);
  await first.engine.consult();
  await first.engine.dispose();
  const next = setup(t, { tokens: 50 }, {}, ledger);
  await next.engine.consult();
  assert.equal(next.engine.notice, 'budget');
  assert.equal(next.reviews.length, 0);
  next.setTurn(turn('another'));
  await next.engine.consult();
  assert.equal(next.reviews.length, 1);
});

test('interrupt and disposal abort in-flight jobs and invalidate pending handoffs', async t => {
  for (const dispose of [false,true]) {
    const start = Promise.withResolvers();
    const { engine, calls } = setup(t, {}, { review: async (target, prompt, signal) => {
      start.resolve();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    } });
    const job = engine.consult('finish');
    await start.promise;
    if (dispose) await engine.dispose();
    else engine.observe(JSON.stringify({ type:'turn.ended', session_id:'s', agent_id:'main', turn:{outcome:'interrupted'} }), 's');
    await job;
    assert.equal(engine.history[0].state, 'cancelled');
    assert.equal(calls.length, 0);
  }
});
