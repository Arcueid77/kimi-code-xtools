import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createRequestHistory } from '../scripts/request-history.mjs';
import { createRequestObserver } from '../src/request-events.mjs';
import { filterRequests, summarizeRequests } from '../src/request-page.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { quotaWindows } from '../src/quota-card.mjs';

test('quota only shows periods returned by the active managed account', () => {
  const quota = quotaWindows({ kind: 'ok', quota: { usages: { limit5h: { usedRatio: 0.25 }, monthTotal: { usedRatio: 1.07 } } } });
  assert.deepEqual(quota.map(({ key, remaining }) => [key, remaining]), [['limit5h', 0.75], ['monthTotal', 0]]);
  assert.deepEqual(quotaWindows({ kind: 'error' }), []);
});

test('records failed steps without output, reconciles observed replay, and skips copied history', async (t) => {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'xtools-history-'));
  t.after(async () => { if (dirname(base) === parent && await realpath(base) === base) await rm(base, { recursive: true }); });
  const now = Date.parse('2026-12-06T00:00:05Z');
  const ledger = createRequestHistory(base, () => now);
  const batch = [];
  const observer = createRequestObserver((entry) => batch.push(entry), () => ({ account: 'owner', space: 'personal', project: 'Fixture' }));
  const session = remoteId(remoteHost('owner', 'device'), 'session');
  const send = (data, sessionId = session) => observer.observe(JSON.stringify({ session_id: sessionId, agent_id: 'main', ...data }));
  const started_at = '2026-12-06T00:00:00Z';
  const ended_at = '2026-12-06T00:00:01Z';
  const turn = { turn_id: 't1', started_at, ended_at, outcome: 'failed', end_reason: 'error',
    error: { code: 'provider-error', status_code: 400, message: 'private text must never be written' },
    items: [{ type: 'user_message', text: 'private prompt must never be written' }],
    steps: [{ index: 1, started_at, ended_at, outcome: 'failed' }],
  };
  send({ type: 'turn.started', turn: { turn_id: 't1', started_at } });
  await ledger.append(batch.splice(0));
  send({ type: 'turns', turns: [turn] });
  send({ type: 'turns', turns: [turn] }, 'copied-fork');
  await ledger.append(batch.splice(0));
  send({ type: 'turn.ended', turn });
  await ledger.append(batch.splice(0));
  const rows = await createRequestHistory(base, () => now).read('owner', 'personal');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].device, 'device');
  assert.equal(rows[0].outcome, 'failed');
  assert.equal(rows[0].errorCode, 'provider-error');
  assert.deepEqual(rows[0].usage, {});
  assert.equal(rows[0].first, undefined);
  assert.doesNotMatch(await readFile(join(base, 'requests.json'), 'utf8'), /private/);
  assert.deepEqual(await ledger.read('owner', 'work'), []);
});

test('keeps exact timing and raw zero values, and excludes delivery failures from model totals', async (t) => {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'xtools-history-'));
  t.after(async () => { if (dirname(base) === parent && await realpath(base) === base) await rm(base, { recursive: true }); });
  const now = 50000;
  const ledger = createRequestHistory(base, () => now);
  const row = { account: 'local', device: null, kind: 'step', session: 's', agent: 'assistant', turn: 't', step: 1, at: now,
    usage: { input_other: 60, input_cache_creation: 0, input_cache_read: 40, output: 20 } };
  await Promise.all([
    ledger.append([{ ...row, outcome: 'completed', first: { value: 300, estimated: false } }]),
    ledger.append([{ ...row, outcome: 'running', replay: true, first: { value: 500, estimated: true } }]),
    ledger.append([{ ...row, kind: 'delivery', turn: 'prompt', usage: undefined, outcome: 'failed', error: { http: 503 } }]),
  ]);
  const rows = await ledger.read('local');
  assert.deepEqual(rows.find((r) => r.kind === 'step').first, { value: 300, estimated: false });
  assert.equal(rows.find((r) => r.kind === 'step').outcome, 'completed');
  assert.deepEqual(summarizeRequests(rows), { steps: 1, failed: 1, tokens: 120, cache: 40 });
  assert.equal(filterRequests(rows, { result: 'failed' }, now)[0].kind, 'delivery');
  await ledger.append([{ ...row, kind: 'revert' }]);
  assert.equal((await ledger.read('local')).find((r) => r.kind === 'step').reverted, true);
});
