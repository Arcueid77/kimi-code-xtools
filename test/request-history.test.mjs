import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createRequestHistory } from '../scripts/request-history.mjs';
import { createRequestObserver } from '../src/request-events.mjs';
import { exportRequests, filterRequests, requestTrendBuckets, requestTrends, summarizeRequests } from '../src/request-page.mjs';
import { formatTps, requestSpeed } from '../src/request-metrics.mjs';
import { createTpsMeter } from '../src/tps.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { createQuotaTracker, quotaWindows } from '../src/quota-card.mjs';
import { observedCompactions, requestAnomalies } from '../src/diagnostic-insights.mjs';

test('preserves explicit model pairs and per-turn compaction totals through capture, disk and export', async (t) => {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'xtools-models-'));
  t.after(async () => { if (dirname(base) === parent) await rm(base, { recursive: true }); });
  const batch = [];
  const observer = createRequestObserver(row => batch.push(row), () => ({ account: 'owner' }));
  const send = event => observer.observe(JSON.stringify({ session_id: 'chat', agent_id: 'main', ...event }));
  const step = { index: 0, model: 'label', requested_model: 'A', returned_model: 'B', response: 'private' };
  const turn = { turn_id: 't', outcome: 'completed', steps: [step, { index: 1, model: 'C' }],
    items: ['a', 'b', 'b'].map(item_id => ({ type: 'system', kind: 'compaction', item_id, step_index: 0 })) };
  send({ type: 'turn.ended', turn });
  send({ type: 'turns', turns: [turn] });
  send({ type: 'turn.updated', turn_id: 'u', step: { index: 0, model: 'alias', returned_model: 'D' } });
  send({ type: 'item.ended', turn_id: 'v', item: { step_index: 0, debug: {
    requestedModel: 'E', returnedModel: 'F', body: 'private',
  } } });
  send({ type: 'turn.ended', turn: { turn_id: 'debug', outcome: 'completed', steps: [{ index: 0 }],
    items: [{ step_index: 0, debug: { requested_model: 'A', response_model: 'B' } },
      { step_index: 0, debug: { output_tokens: 42 } }] } });
  const incomplete = batch.find(row => row.turn === 'u');
  batch.push({ ...incomplete, requestedModel: 'different-attempt' }, { ...incomplete, returnedModel: 'D' });
  await createRequestHistory(base).append(batch);
  const rows = await createRequestHistory(base).read('owner');
  assert.equal(rows.length, 5);
  const first = rows.find(row => row.turn === 't' && row.step === 0);
  assert.deepEqual([first.requestedModel, first.returnedModel], ['A', 'B']);
  assert.equal(requestAnomalies(rows).get(first).includes('model'), true);
  assert.deepEqual(filterRequests(rows, { anomaly: 'model' }).map(r => r.turn).sort(), ['debug', 't', 'v']);
  assert.equal(observedCompactions(rows), 2);
  assert.equal(filterRequests(rows, { anomaly: 'compact' }).length, 1);
  const exported = JSON.parse(exportRequests([first], 'json')).records[0];
  assert.deepEqual([exported.requestedModel, exported.returnedModel, exported.compactionCount], ['A', 'B', 2]);
  assert.match(exportRequests([first], 'csv'), /"requestedModel","returnedModel"/);
  assert.doesNotMatch(await readFile(join(base, 'requests.json'), 'utf8'), /private/);
});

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
  assert.deepEqual(rows.find((r) => r.kind === 'step').first, { value: 300, estimated: false, kind: 'legacy' });
  assert.equal(rows.find((r) => r.kind === 'step').outcome, 'completed');
  assert.deepEqual(summarizeRequests(rows), { steps: 1, failed: 1, tokens: 120, complete: 1, completeInput: 1, cache: 40 });
  assert.equal(filterRequests(rows, { result: 'failed' }, now)[0].kind, 'delivery');
  await ledger.append([{ ...row, kind: 'revert' }]);
  assert.equal((await ledger.read('local')).find((r) => r.kind === 'step').reverted, true);
});

test('does not mix sent-only timings, observed estimates, or incomplete token sets in aggregates', () => {
  const rows = [];
  const observer = createRequestObserver((value) => rows.push(value), () => ({ account: 'local' }));
  for (const [turn_id, usage, timing] of [
    ['with-timing', { input_other: 10, output: 20 }, { server_first_token_ms: 200, stream_ms: 500 }],
    ['no-timing', { input_other: 20, input_cache_read: 10, input_cache_creation: 0 }, undefined],
  ]) {
    observer.observe(JSON.stringify({ type: 'item.ended', session_id: 's', agent_id: 'main', turn_id,
      item: { step_index: 1, debug: { usage, timing } } }));
  }
  const [sent, absent] = rows;
  assert.equal(sent.first, undefined);
  assert.deepEqual(sent.sentFirst, { value: 200, estimated: false, kind: 'sent-first' });
  assert.equal(sent.attempt, undefined);
  assert.equal(absent.stream, undefined);
  assert.deepEqual(summarizeRequests(rows), { steps: 2, failed: 0, tokens: 60, complete: 0, completeInput: 1, cache: 100 / 3 });
  assert.equal(requestTrends(rows).first.find((entry) => entry.kind === 'attempt-first').count, 0);
  assert.equal(requestTrends(rows).streams[0].speed, 40);
  assert.equal(JSON.parse(exportRequests(rows, 'json')).records[0].usage.input_cache_read, null);
  assert.match(exportRequests([{ ...sent, project: '=formula()' }], 'csv'), /'\=formula\(\)/);
});

test('requires live stream evidence in the composer and retains recorded request measurements', async (t) => {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'xtools-streaming-'));
  t.after(async () => { if (dirname(base) === parent && await realpath(base) === base) await rm(base, { recursive: true }); });
  const now = Date.parse('2026-12-07T00:00:10Z');
  const records = [];
  const observer = createRequestObserver((entry) => records.push(entry), () => ({ account: 'local' }));
  let receivedAt;
  const meter = createTpsMeter(() => {}, { clock: () => receivedAt });
  const replay = createTpsMeter(() => {});
  const context = { session_id: 's', agent_id: 'main' };
  const send = (event) => {
    receivedAt = Date.parse(event.event_created_at ?? event.item?.created_at ?? event.step?.ended_at);
    const message = JSON.stringify({ ...context, ...event });
    observer.observe(message);
    meter.observe(message);
  };
  const cases = [[548, 104], [1190, 92], [100, 2000]];
  for (const [index, [output, interval]] of cases.entries()) {
    const start = now - 10_000 + index * 3000;
    const started_at = new Date(start).toISOString();
    const created_at = new Date(start + 400).toISOString();
    const ended_at = new Date(start + 400 + interval).toISOString();
    const turn_id = 'turn-' + index;
    const item = { type: 'assistant_message', item_id: `07c5b1d6-fdf5-4bd0-962f-0db9616fc5e${index}:0`,
      step_index: 1, created_at, text: 'abcd' };
    const step = { index: 1, started_at, ended_at, outcome: 'completed', usage: { output } };
    send({ type: 'item.started', turn_id, item });
    if (index === 2) {
      for (const elapsed of [500, 1_000, 1_500, 2_000]) {
        send({ type: 'item.delta', turn_id, item_id: item.item_id, field: 'text', delta: 'abcd',
          event_created_at: new Date(start + 400 + elapsed).toISOString() });
      }
      item.text = 'abcd'.repeat(5);
      item.debug = { usage: { output }, timing: { stream_ms: interval, first_token_ms: 300 } };
      send({ type: 'item.ended', turn_id, event_created_at: ended_at, item });
    }
    send({ type: 'turn.updated', turn_id, step });
    replay.observe(JSON.stringify({ ...context, type: 'turns', turns: [{ turn_id, items: [item], steps: [step] }] }));
  }
  const live = meter.history('s');
  assert.deepEqual(live.map((row) => [row.tokens, row.tps, row.firstTokenMs, row.firstTokenEstimated]),
    [[100, 50, 300, false], [1190, undefined, 400, true], [548, undefined, 400, true]]);
  assert.deepEqual(replay.history('s').map((row) => [row.tokens, row.tps, row.firstTokenMs, row.firstTokenEstimated]),
    [[100, undefined, 300, false], [1190, undefined, 400, true], [548, undefined, 400, true]]);
  assert.deepEqual(live.map((row) => formatTps(row.tps, 'zh')), ['50', '—', '—']);

  const ledger = createRequestHistory(base, () => now);
  await ledger.append(records);
  const history = await createRequestHistory(base, () => now).read('local');
  assert.deepEqual(history.map((row) => [row.usage.output, requestSpeed(row.stream), row.first.value, row.first.estimated]),
    [[100, 50, 300, false], [1190, undefined, 400, true], [548, undefined, 400, true]]);
  assert.deepEqual(requestTrends(history).streams, [{ kind: 'attempt-stream', count: 1, speed: 50 }]);
  assert.deepEqual(requestTrends(history).first.map(({ count }) => count), [1, 0]);
  assert.deepEqual(requestTrendBuckets(history.slice(1), 1, now), []);
  assert.equal(JSON.parse(exportRequests(history, 'json')).records[0].stream.output, 100);
});

test('legacy or separately reported counters and timings do not form a persisted pair', async (t) => {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'xtools-legacy-streaming-'));
  t.after(async () => { if (dirname(base) === parent && await realpath(base) === base) await rm(base, { recursive: true }); });
  const now = 1000;
  const row = { account: 'local', device: null, kind: 'step', session: 's', agent: 'main', step: 1, at: now };
  await writeFile(join(base, 'requests.json'), JSON.stringify({ version: 1, rows: [{
    ...row, turn: 'legacy', usage: { output: 548 }, usageSources: { output: 'debug' }, timings: { stream_ms: 104 },
    first: { kind: 'observed-first', value: 400, estimated: true },
    stream: { kind: 'attempt-stream', value: 104, estimated: false },
  }] }));
  const ledger = createRequestHistory(base, () => now);
  const records = [];
  const observer = createRequestObserver((entry) => records.push(entry), () => ({ account: 'local' }));
  const items = [
    { step_index: 1, debug: { usage: { output: 1190 } } },
    { step_index: 1, debug: { timing: { stream_ms: 92 } } },
  ];
  for (const item of items) observer.observe(JSON.stringify({ type: 'item.ended', session_id: 's', agent_id: 'main', turn_id: 'split', item }));
  await ledger.append(records);
  const history = await ledger.read('local');
  assert.deepEqual(history.map((entry) => [entry.usage.output, entry.timings.stream_ms, entry.stream]),
    [[548, 104, undefined], [1190, 92, undefined]]);
  assert.equal(history[0].first.estimated, true);
  assert.equal(requestTrends(history).streams[0].count, 0);
});

test('clears quota on space switch, ignores late replies and aborts when hidden', async () => {
  let space = 'one';
  let expire = 0;
  const requests = [];
  const tracker = createQuotaTracker({ window: { setInterval, clearInterval }, identity: () => ({ account: 'a', space }),
    read: (signal) => new Promise((resolve) => requests.push({ signal, resolve })), changed() {}, clock: () => expire });
  const response = (usedRatio) => ({ kind: 'ok', quota: { usages: { limit5h: { usedRatio } } } });
  tracker.visible(true);
  await Promise.resolve();
  space = 'two';
  assert.equal(tracker.describe().entries, undefined);
  await Promise.resolve();
  assert.equal(requests[0].signal.aborted, true);
  requests[0].resolve(response(0.95));
  assert.equal(tracker.describe().entries, undefined);
  const settled = tracker.refresh();
  requests[1].resolve(response(0.2));
  await settled;
  assert.equal(tracker.describe().entries[0].remaining, 0.8);
  expire += 120_000;
  assert.equal(tracker.describe().state, 'stale');
  const pending = tracker.refresh();
  await Promise.resolve();
  tracker.visible(false);
  assert.equal(requests[2].signal.aborted, true);
  requests[2].resolve(response(0.6));
  await pending;
  assert.equal(tracker.describe().entries, undefined);
});

test('reconciles an uncertain send only when its prompt ID is observed on the same session and host', async (t) => {
  const parent = await realpath(tmpdir());
  const base = await mkdtemp(join(parent, 'xtools-receipt-'));
  t.after(async () => { if (dirname(base) === parent && await realpath(base) === base) await rm(base, { recursive: true }); });
  const ledger = createRequestHistory(base, () => 2500);
  const rows = [];
  const observer = createRequestObserver((row) => rows.push(row), () => ({ account: 'owner', space: 'one' }));
  const remote = (host) => remoteId(remoteHost('owner', host), 's');
  observer.delivery(remote('correct'), 'intent', { uncertain: true, code: 'connection-lost' });
  const send = (session_id) => observer.observe(JSON.stringify({ type: 'item.started', session_id, agent_id: 'main',
    item: { type: 'user_message', prompt_ids: ['intent'], text: 'body is not telemetry' } }));
  send(remote('other'));
  await ledger.append(rows.splice(0));
  assert.equal((await ledger.read('owner', 'one'))[0].outcome, 'unknown');
  send(remote('correct'));
  await ledger.append(rows.splice(0));
  const [entry] = await ledger.read('owner', 'one');
  assert.equal(entry.outcome, 'completed');
  assert.equal(entry.confirmedAt, 2500);
  assert.equal(entry.errorCode, 'connection-lost');
  assert.doesNotMatch(await readFile(join(base, 'requests.json'), 'utf8'), /body is not telemetry/);
});
