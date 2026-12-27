import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuotaReservation, localQueue } from '../src/quota-continue.mjs';

function platform() {
  const saved = new Map();
  let held = false;
  return {
    locks: { async request(key, options, work) {
      assert.equal(options.ifAvailable, true);
      if (held) return work(null);
      held = true;
      try { return await work({ name: key }); } finally { held = false; }
    } },
    storage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
    saved,
  };
}

function fixture(shared = platform(), id = 'chat') {
  const value = { key: id, id, queue: 'empty', generation: 3, focused: true, connected: true };
  const sample = {
    session: { id, activity: 'idle', archived: false, pending_interaction: 'none', last_turn_outcome: 'failed' },
    turn: { turn_id: 'original', outcome: 'failed', status: 'ended', error: { code: 'provider.rate_limit' } },
    prompts: { active: null, queued: [] },
    auth: { providers_count: 1, models_ready: true, managed_provider: { status: 'authenticated' } },
  };
  const usage = { usedRatio: 1, resetAt: '2026-01-01T05:00:00Z' };
  const usages = { limit5h: usage, limit7d: { usedRatio: 0.2, resetAt: '2026-01-04T00:00:00Z' } };
  const logs = [];
  const api = { ...shared, context: () => value, inspect: async () => sample, read: async () => ({ kind: 'ok', quota: { usages } }),
    submit: async (target, click, valid) => {
      assert.equal(target, id);
      if (click) assert.ok(valid());
      const status = click ? 'submitted' : 'draft';
      logs.push(status);
      return status;
    }, notify: () => logs.push('reminder'), changed() {} };
  const restore = () => Object.assign(usage, { usedRatio: 0.04, resetAt: '2026-01-01T10:00:00Z' });
  return { api, value, sample, usage, usages, logs, restore, make: () => createQuotaReservation(api) };
}

test('idle polling does not inspect a session, read quota or access storage before booking or after cancellation', async t => {
  const { api, make } = fixture();
  const calls = [t.mock.method(api, 'context'), t.mock.method(api, 'inspect'), t.mock.method(api, 'read'),
    t.mock.method(api.storage, 'getItem'), t.mock.method(api.storage, 'setItem')];
  const reserve = make();
  async function pollIdle() {
    assert.equal(reserve.active, false);
    await reserve.poll();
    await reserve.poll();
    for (const fn of calls) assert.equal(fn.mock.callCount(), 0);
  }
  await pollIdle();
  await reserve.start();
  assert.equal(reserve.status, 'waiting');
  reserve.cancel();
  for (const fn of calls) fn.mock.resetCalls();
  await pollIdle();
});

test('native optimistic/in-flight messages, compactions and approvals prevent sending', () => {
  const prompts = { queueBySession: {}, queuedBySession: {}, optimisticMessagesBySession: {}, inFlightBySession: {},
    pendingCompactionBySession: {}, heldFirstPromptBySession: {} };
  const approvals = { approvalsBySession: {}, questionsBySession: {} };
  assert.equal(localQueue('chat', {}, approvals), 'unknown');
  assert.equal(localQueue('chat', prompts, approvals), 'empty');
  for (const field of [...Object.values(prompts), ...Object.values(approvals)]) {
    field.chat = ['pending'];
    assert.equal(localQueue('chat', prompts, approvals), 'busy');
    assert.equal(localQueue('other', prompts, approvals), 'empty');
    delete field.chat;
  }
});

test('a single window lock covers simultaneous sessions, survives polling overlap and consumes before dispatch', async () => {
  const shared = platform();
  const a = fixture(shared), b = fixture(shared, 'different');
  const submit = a.api.submit;
  a.api.submit = (...args) => { assert.equal(shared.saved.size, 1); return submit(...args); };
  const first = a.make(), second = b.make();
  await Promise.all([first.start(), second.start()]);
  assert.equal(first.status, 'waiting');
  assert.equal(second.status, 'occupied');
  await first.poll();
  assert.deepEqual(a.logs, []);
  a.restore();
  await Promise.all([first.poll(), first.poll()]);
  await first.poll();
  assert.deepEqual(a.logs, ['submitted']);
  assert.doesNotMatch(JSON.stringify([...shared.saved]), /chat|original/);
  const reload = b.make();
  await reload.poll();
  await reload.start();
  b.restore();
  await reload.poll();
  assert.equal(reload.status, 'consumed');
  assert.deepEqual(b.logs, []);
});

test('a rejected submit does not open a retry on reconnect, and a new confirmed window can be armed', async () => {
  const shared = platform(), a = fixture(shared);
  a.api.submit = async () => { throw new Error('delivery unknown'); };
  const first = a.make();
  await first.start(); a.restore(); await first.poll();
  assert.equal(first.status, 'unsafe');
  const b = fixture(shared), reload = b.make();
  await reload.start(); b.restore(); await reload.poll();
  assert.equal(reload.status, 'consumed');
  b.usage.usedRatio = 1;
  await reload.start();
  Object.assign(b.usage, { resetAt: '2026-01-01T15:00:00Z', usedRatio: 0.1 });
  await reload.poll();
  assert.deepEqual(b.logs, ['submitted']);
});

test('cancellation, changing chat, user input, connection changes and approval invalidate pending checks', async () => {
  for (const change of [(f, r) => r.cancel(), f => { f.value.key = 'other'; }, f => { f.value.blocked = true; },
    f => { f.value.generation++; }, f => { f.sample.session.pending_interaction = 'approval'; },
    f => { f.sample.turn.turn_id = 'later'; }, f => { f.sample.prompts.active = {}; },
    f => { f.sample.prompts.queued.push({}); }, f => { f.value.queue = 'busy'; }]) {
    const f = fixture(), reserve = f.make();
    await reserve.start();
    f.restore();
    change(f, reserve);
    reserve.sync();
    await reserve.poll();
    assert.ok(!f.logs.includes('submitted'));
    assert.equal(reserve.active, false);
  }
  const f = fixture();
  let resume;
  const inspect = f.api.inspect;
  f.api.inspect = () => f.usage.usedRatio === 1 ? inspect() : new Promise(resolve => { resume = resolve; });
  const reserve = f.make();
  await reserve.start();
  f.restore();
  const inFlight = reserve.poll();
  await Promise.resolve();
  reserve.cancel();
  resume(f.sample);
  await inFlight;
  assert.deepEqual(f.logs, []);
});

test('ambiguous quota, unchanged reset, multiple providers, missing queues, focus loss and persistence failures only remind', async () => {
  for (const change of [f => { f.usage.resetAt = '2026-01-01T05:00:00Z'; }, f => { f.usage.resetAt = 'unknown'; },
    f => { delete f.usages.limit7d; }, f => { f.usages.newCap = { usedRatio: 1 }; },
    f => { f.sample.turn.error.code = 'provider.connection_error'; },
    f => { f.sample.auth.providers_count++; }, f => { f.value.focused = false; }, f => { f.value.connected = false; },
    f => { f.sample.prompts = {}; }, f => { f.value.queue = 'unknown'; },
    f => { f.api.storage.setItem = () => {}; }, f => { f.api.storage.setItem = () => { throw new Error('full'); }; }]) {
    const f = fixture(), reserve = f.make();
    await reserve.start();
    f.restore();
    change(f);
    await reserve.poll();
    assert.deepEqual(f.logs, ['reminder']);
    assert.equal(reserve.active, false);
  }
  const f = fixture(), reserve = f.make();
  f.usage.usedRatio = 0.92;
  await reserve.start();
  f.restore();
  await reserve.poll();
  assert.deepEqual(f.logs, ['reminder']);
});

test('other exhausted windows keep the task waiting. Remote unknown queues allow only a user-requested draft', async () => {
  const f = fixture();
  f.value.host = f.sample.session.host_id = 'rc';
  f.sample.prompts = undefined;
  f.usages.limit7d.usedRatio = 1;
  const reserve = f.make();
  await reserve.start();
  assert.equal(reserve.status, 'watching');
  f.restore();
  await reserve.poll();
  assert.deepEqual(f.logs, []);
  Object.assign(f.usages.limit7d, { resetAt: '2026-01-11T00:00:00Z', usedRatio: 0 });
  await reserve.poll();
  assert.deepEqual(f.logs, ['reminder']);
  await reserve.start(true);
  assert.deepEqual(f.logs, ['reminder', 'draft']);
});

test('explicit one-click continuation rechecks a known empty queue, and missing locks never auto-send', async () => {
  const f = fixture(), reserve = f.make();
  await reserve.start();
  f.restore();
  f.value.focused = false;
  await reserve.poll();
  f.value.focused = true;
  await reserve.start(true);
  assert.deepEqual(f.logs, ['reminder', 'submitted']);
  const second = fixture();
  delete second.api.locks;
  const unprotected = second.make();
  await unprotected.start(); second.restore(); await unprotected.poll();
  assert.deepEqual(second.logs, ['reminder']);
});
