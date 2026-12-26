import assert from 'node:assert/strict';
import test from 'node:test';
import { createTpsMeter, formatMeasuredTps, generationRate, observeKapSocket } from '../src/tps.mjs';
import { generationReadout } from '../src/feature-runtime.mjs';
import { stripValues } from '../src/tps-strip.mjs';

const firstRequest = '07c5b1d6-fdf5-4bd0-962f-0db9616fc5ea';
const secondRequest = 'ef095139-2be7-449d-be58-3ccc1ee9cb52';
const baseAt = Date.parse('2026-12-04T00:00:00Z');
const timeAt = (ms) => new Date(baseAt + ms).toISOString();

function streamingFixture(meter, setClock, { session = 'a', turn = 'turn-1', request = firstRequest } = {}) {
  const context = { session_id: session, agent_id: 'main', turn_id: turn };
  const send = (ms, event, received = ms) => {
    setClock(received);
    meter.observe(JSON.stringify({ ...context, event_created_at: timeAt(ms), ...event }));
  };
  const item = (type, block) => ({ type, item_id: request + ':' + block, step_index: 1, status: 'running', text: '输出内容' });
  const thought = item('reasoning', 0), answer = item('assistant_message', 1);
  function emit({ arrived = (ms) => ms, debug, tools = false, omitFirstDelta = false, outcome = 'completed' } = {}) {
    const push = (ms, event) => send(ms, event, arrived(ms));
    push(0, { type: 'turn.started', turn: { turn_id: turn, status: 'running' } });
    push(100, { type: 'item.started', item: { ...thought, created_at: timeAt(100) } });
    if (!omitFirstDelta) push(600, { type: 'item.delta', item_id: thought.item_id, field: 'text', delta: thought.text });
    push(900, { type: 'item.ended', item: { ...thought, status: 'ended', text: thought.text.repeat(2) } });
    push(1_100, { type: 'item.started', item: { ...answer, created_at: timeAt(1_100) } });
    push(1_600, { type: 'item.delta', item_id: answer.item_id, field: 'text', delta: answer.text });
    push(2_100, { type: 'item.delta', item_id: answer.item_id, field: 'text', delta: answer.text });
    if (tools) push(2_150, { type: 'item.ended', item: { type: 'tool_call', item_id: 'tool', step_index: 1, status: 'ended' } });
    push(2_210, { type: 'item.ended', item: { ...answer, status: 'ended', text: answer.text.repeat(3), debug } });
    const step = { index: 1, started_at: timeAt(0), ended_at: timeAt(2_220), outcome,
      usage: { output: debug?.usage?.output ?? 100, input_other: 60, input_cache_creation: 0, input_cache_read: 40 } };
    push(2_220, { type: 'turn.updated', step });
    push(2_230, { type: 'turn.ended', turn: { turn_id: turn, status: 'ended', steps: [step] } });
  }
  return { send, thought, answer, emit };
}

function completed({ sessionId = 'a', agent = 'main', turn = 'turn-a', itemId = 'reply', output = 45, stream = 1_500,
  time = '2026-12-04T00:00:01Z', firstTokenMs, input = {} } = {}) {
  return {
    type: 'item.ended', session_id: sessionId, agent_id: agent, turn_id: turn, event_created_at: time,
    item: { item_id: itemId, step_index: 1, created_at: time,
      debug: { usage: { output, ...input }, timing: { stream_ms: stream, first_token_ms: firstTokenMs } } },
  };
}

function replay(meter, session, output, total, first, fields = {}) {
  const step = { index: 1, started_at: timeAt(0), ended_at: timeAt(total), outcome: 'completed',
    usage: { output, input_other: 60, input_cache_creation: 0, input_cache_read: 40 }, ...fields };
  meter.observe(JSON.stringify({ type: 'turns', session_id: session, agent_id: 'main',
    turns: [{ turn_id: 'turn-1', status: 'ended', started_at: timeAt(-30_000), ended_at: timeAt(total + 500),
      steps: [step], items: [{ item_id: firstRequest + ':0', type: 'reasoning', step_index: 1, created_at: timeAt(first) },
        { item_id: firstRequest + ':1', type: 'assistant_message', step_index: 1, created_at: timeAt(first + 10) }] }] }));
}

test('composer metrics distinguish the native context window from the last request and preserve zero cache hits', () => {
  const meter = createTpsMeter(() => {});
  meter.observe(JSON.stringify(completed({ firstTokenMs: 3500, stream: null,
    input: { input_other: 1200, input_cache_creation: 42, input_cache_read: 0 } })));
  const view = { ...generationReadout(meter, 'a', 'zh'), contextTokens: 27136, contextLimit: 1048576 };
  assert.deepEqual(stripValues(view, 'zh'), {
    ttft: 'TTFT 3.5s', speed: '— tok/s', context: '26.5K', cache: '缓存命中 0%',
    contextDetail: '27,136 / 1,048,576 (3%)', input: '1,242', cacheTokens: '0 / 42',
  });
  const empty = { ...generationReadout(meter, 'b', 'en'), contextTokens: 0, contextLimit: 0 };
  assert.deepEqual(stripValues(empty, 'en'), {
    ttft: 'TTFT —', speed: '— tok/s', context: '—', cache: 'Cache hit —',
    contextDetail: '—', input: '—', cacheTokens: '— / —',
  });
  assert.equal(stripValues({ ...empty, contextLimit: 128000 }, 'en').context, '0');
});

test('measured, previous, average and live values stay distinct on the strip without stale request statistics', () => {
  let now = 0;
  const meter = createTpsMeter(() => {}, { clock: () => now });
  streamingFixture(meter, ms => { now = ms; }).emit({ debug: {
    timing: { first_token_ms: 100, stream_ms: 2000 }, usage: { output: 100 },
  } });
  const view = generationReadout(meter, 'a', 'zh');
  assert.equal(stripValues(view, 'zh').speed, '50 tok/s');
  assert.equal(stripValues(view, 'zh').ttft, 'TTFT 100ms');
  assert.equal(stripValues(view, 'zh').cache, '缓存命中 40%');
  assert.equal(stripValues(generationReadout(meter, 'a', 'en', true), 'en').speed, 'Previous request · 50 tok/s');
  replay(meter, 'remote', 500, 10000, 2000);
  const remote = stripValues(generationReadout(meter, 'remote', 'zh'), 'zh');
  assert.equal(remote.speed, '≈ 50 tok/s · 均速');
  assert.equal(remote.ttft, 'TTFT ≈ 2s');
  const liveMeter = { ...meter, live: () => ({ tps: 42.1 }) };
  const live = stripValues({ ...generationReadout(liveMeter, 'a', 'en'), contextTokens: 5400 }, 'en');
  assert.equal(live.speed, '≈ 42.1 tok/s');
  assert.equal(live.ttft, 'TTFT —');
  assert.equal(live.cache, 'Cache hit —');
  assert.equal(live.context, '5.3K');
  assert.equal(live.input, '—');
});

test('a local history lookup requires the same output and a matching recorded span before upgrading the average', () => {
  const meter = createTpsMeter(() => {});
  replay(meter, 'local', 2_203, 93_697, 12_078);
  const debug = { usage: { output: 2_203 }, timing: { first_token_ms: 12_044 }, receivedStreamMs: 81_605 };
  for (const bad of [debug, { ...debug, contentSpanMs: 2_000 },
    { ...debug, contentSpanMs: 81_607, usage: { output: 2_204 } }]) {
    meter.applyTiming('local', firstRequest, bad);
    assert.deepEqual(generationRate(meter.sample('local')), { kind: 'average', tps: 2_203 / 93_697 * 1_000, ms: 93_697 });
  }
  meter.applyTiming('local', firstRequest, { ...debug, contentSpanMs: 81_607 });
  replay(meter, 'local', 2_203, 93_697, 12_078);
  const view = generationReadout(meter, 'local', 'zh');
  assert.equal(view.badge, '27 TPS');
  assert.equal(view.speed, view.badge);
  assert.equal(view.speedLabel, '生成速度');
  assert.equal(view.firstToken, '12.04 s');
  assert.equal(view.cacheHit, '40.0%');
  assert.equal(view.tokens, '2,203');
  assert.match(view.sampleDetail, /Kimi.*81\.61/);
  assert.equal(generationRate(view.history[0]).kind, 'recorded');
});

test('remote history with batched output uses only the same step average, including first-token wait', () => {
  const meter = createTpsMeter(() => {});
  replay(meter, 'remote-a', 1_297, 24_781, 24_584);
  replay(meter, 'remote-b', 1_316, 23_032, 22_844);
  const view = generationReadout(meter, 'remote-b', 'zh');
  assert.equal(view.badge, '≈ 57.1 TPS · 均速');
  assert.equal(view.speed, view.badge);
  assert.equal(view.firstToken, '≈ 22.84 s');
  assert.equal(view.tokens, '1,316');
  assert.match(view.detail, /23\.03.*首字等待/);
  assert.equal(view.history[0].tps, undefined);
  const en = generationReadout(meter, 'remote-a', 'en');
  assert.equal(en.badge, '≈ 52.3 TPS · Avg');
  assert.match(en.detail, /24\.78.*first token/);
  assert.equal(generationReadout(meter, 'other', 'zh').badge, '— TPS');
  const waiting = generationReadout(meter, 'remote-b', 'zh', true);
  assert.equal(waiting.badge, '上一请求 · ' + view.badge);
  assert.equal(waiting.speedLabel, '上一请求生成速度');
  assert.equal(waiting.speed, view.speed);
});

test('missing debug timing keeps a completed stream estimate only for complete continuous observations', () => {
  for (const [options, kind] of [[{}, 'stream'], [{ arrived: () => 2_250 }, 'average'],
    [{ omitFirstDelta: true }, 'average'], [{ tools: true }, 'average']]) {
    let now = 0;
    const meter = createTpsMeter(() => {}, { clock: () => now });
    streamingFixture(meter, (time) => { now = time; }).emit(options);
    replay(meter, 'a', 100, 2_220, 100);
    const sample = meter.sample('a');
    assert.equal(sample.tps, undefined);
    assert.equal(generationRate(sample).kind, kind);
    const view = generationReadout(meter, 'a', 'zh');
    assert.equal(view.speed, kind === 'stream' ? '≈ 47.2 TPS' : '≈ 45 TPS · 均速');
    assert.equal(view.badge, view.speed);
    assert.equal(view.cacheHit, '40.0%');
  }
});

test('averages reject invalid counts and timing, missing step boundaries and unsuccessful replies', () => {
  for (const fields of [{ started_at: undefined }, { ended_at: undefined }, { started_at: timeAt(2_000) },
    { ended_at: timeAt(0) }, { usage: { output: 0 } }, { usage: { output: 0.5 } }, { usage: { output: 20_001 } },
    { outcome: 'failed' }, { outcome: 'interrupted' }]) {
    const meter = createTpsMeter(() => {});
    replay(meter, 's', 100, 2_000, 100, fields);
    assert.equal(generationRate(meter.sample('s')), undefined);
    assert.equal(generationReadout(meter, 's', 'zh').badge, '生成速度不可测');
  }
});

test('isolates histories, excludes subagent samples and removes deleted turns', () => {
  const meter = createTpsMeter(() => {});
  meter.observe(JSON.stringify(completed()));
  meter.observe(JSON.stringify(completed({ agent: 'worker', itemId: 'worker-reply', output: 9_000 })));
  meter.observe(JSON.stringify(completed({ sessionId: 'b', output: 60 })));
  meter.observe(JSON.stringify({ type: 'turns', session_id: 'a', agent_id: 'main',
    turns: [{ turn_id: 'old', items: [completed({ output: 150, time: '2026-12-03T00:00:00Z' }).item] }] }));
  assert.equal(meter.sample('a').tokens, 45);
  assert.equal(meter.sample('b').tokens, 60);
  meter.observe(JSON.stringify(completed({ itemId: 'another-item' })));
  assert.deepEqual(meter.history('a').map((item) => item.tokens), [45, 150]);
  assert.deepEqual(meter.history('b').map((item) => item.tokens), [60]);
  meter.observe(JSON.stringify({ type: 'turns.removed', session_id: 'a', agent_id: 'main', turn_ids: ['turn-a'] }));
  assert.equal(meter.sample('a').tokens, 150);
  meter.observe(JSON.stringify({ type: 'turns.removed', session_id: 'a', agent_id: 'main', turn_ids: ['old'] }));
  assert.deepEqual(meter.history('a'), []);
});

test('reads completed requests only on the native local WebSocket', () => {
  class Socket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
    }
  }
  const window = { WebSocket: Socket };
  const meter = createTpsMeter(() => {});
  observeKapSocket(window, meter);
  const frame = JSON.stringify({ type: 'event', payload: completed() });
  const remote = new window.WebSocket('wss://example.test/api/v1/ws');
  remote.dispatchEvent(new MessageEvent('message', { data: frame }));
  assert.equal(meter.sample('a'), undefined);
  const local = new window.WebSocket('ws://127.0.0.1:9999/api/v1/ws?client_id=test');
  local.dispatchEvent(new MessageEvent('message', { data: frame }));
  assert.equal(meter.sample('a').tokens, 45);
  assert.equal(meter.sample('a').tps, undefined);
  assert.ok(local instanceof Socket);
});

test('updates the live estimate from fresh deltas and drops it at the end of the request', () => {
  let elapsed = 0;
  const meter = createTpsMeter(() => {}, { clock: () => elapsed });
  const context = { session_id: 'a', agent_id: 'main', turn_id: 'turn-a' };
  const item = { type: 'reasoning', item_id: 'thought', step_index: 1, created_at: '2026-12-04T00:00:00Z' };
  const push = (event) => meter.observe(JSON.stringify({ ...context, ...event }));
  function delta(at, text, fields = {}) {
    elapsed = at;
    push({ type: 'item.delta', item_id: item.item_id, field: 'text', delta: text,
      event_created_at: new Date(Date.parse(item.created_at) + at).toISOString(), ...fields });
  }
  push({ type: 'item.started', item });
  delta(0, 'x'.repeat(2_192)); // A buffered first chunk is excluded from the timing interval.
  delta(104, '字'.repeat(15));
  assert.equal(meter.live('a')?.tps, undefined);
  delta(800, 'text', { agent_id: 'worker' });
  delta(900, 'x'.repeat(4_000), { field: 'output' });
  delta(1_000, 'x'.repeat(20));
  assert.equal(meter.live('a').tps, 20);
  assert.equal(generationReadout(meter, 'a', 'zh').badge, '≈ 20 TPS');
  delta(1_250, 'x'.repeat(80));
  assert.equal(meter.live('a').tps, 32);
  assert.equal(meter.live('b'), undefined);
  assert.deepEqual(meter.history('a'), []);
  elapsed = 4_250;
  meter.expireLive();
  assert.equal(meter.live('a')?.tps, undefined);
  delta(4_500, 'x'.repeat(80));
  delta(5_000, 'x'.repeat(40));
  delta(5_500, 'x'.repeat(80));
  assert.equal(meter.live('a').tps, 30);
  push({ type: 'turn.updated', step: { index: 1, ended_at: '2026-12-04T00:00:06Z', usage: { output: 100 } } });
  assert.equal(meter.live('a'), undefined);
  assert.equal(meter.sample('a').tps, undefined);
  push(completed({ output: 100, stream: 2_000, time: '2026-12-04T00:00:06Z' }));
  assert.equal(meter.sample('a').tokens, 100);
  assert.equal(meter.sample('a').tps, undefined);
});

test('reconnect uses fresh deltas without counting replayed text and retries clear the old estimate', () => {
  let elapsed = 0;
  const meter = createTpsMeter(() => {}, { clock: () => elapsed });
  const item = { type: 'assistant_message', status: 'running', item_id: 'reply', step_index: 1, text: 'x'.repeat(7_200) };
  const push = (type, fields) => meter.observe(JSON.stringify({ type: 'event', payload: {
    type, session_id: 'remote-chat', agent_id: 'main', turn_id: 'turn-a', ...fields,
  } }));
  push('turns', { turns: [{ turn_id: 'turn-a', status: 'running', items: [item] }] });
  const delta = (text) => push('item.delta', { item_id: 'reply', field: 'text', delta: text,
    event_created_at: new Date(Date.parse('2026-12-04T00:00:00Z') + elapsed).toISOString() });
  delta('abcd');
  elapsed = 500;
  delta('x'.repeat(20));
  elapsed = 1_000;
  delta('x'.repeat(20));
  assert.equal(meter.live('remote-chat')?.tps, 10);
  push('turn.updated', { retry: { attempt: 1 } });
  assert.equal(meter.live('remote-chat'), undefined);
  elapsed = 2_000;
  delta('x'.repeat(40));
  assert.equal(meter.live('remote-chat'), undefined);
  assert.deepEqual(meter.history('remote-chat'), []);
});

test('preserves ordinary KAP output, first response and cache without a corroborated stream', () => {
  const meter = createTpsMeter(() => {});
  const context = { session_id: 'a', agent_id: 'main', turn_id: 'turn-a' };
  const requestId = '07c5b1d6-fdf5-4bd0-962f-0db9616fc5ea';
  meter.observe(JSON.stringify({ type: 'item.started', ...context,
    item: { type: 'assistant_message', item_id: requestId + ':0', step_index: 1, created_at: '2026-12-04T00:00:01Z' } }));
  meter.observe(JSON.stringify({ type: 'turn.updated', ...context,
    step: { index: 1, started_at: '2026-12-04T00:00:00.600Z', ended_at: '2026-12-04T00:00:02Z',
      usage: { output: 45, input_other: 50, input_cache_creation: 30, input_cache_read: 120 } } }));
  assert.equal(meter.sample('a').tokens, 45);
  assert.equal(meter.sample('a').requestId, requestId);
  assert.equal(meter.sample('a').tps, undefined);
  assert.equal(meter.sample('a').firstTokenMs, 400);
  assert.equal(meter.sample('a').firstTokenEstimated, true);
  assert.equal(meter.sample('a').cacheHitRate, 60);
  assert.equal(generationReadout(meter, 'a', 'en').badge, '≈ 32.1 TPS · Avg');
  meter.observe(JSON.stringify(completed({ time: '2026-12-04T00:00:02Z' })));
  assert.equal(meter.sample('a').tps, undefined);
  assert.equal(meter.sample('a').firstTokenMs, 400);
  assert.equal(meter.sample('a').cacheHitRate, 60);
  meter.observe(JSON.stringify(completed({ time: '2026-12-04T00:00:02Z', firstTokenMs: 256 })));
  assert.equal(meter.sample('a').firstTokenMs, 256);
  assert.equal(meter.sample('a').firstTokenEstimated, false);
});

test('never combines output and timing from separate debug items for the same step', () => {
  const meter = createTpsMeter(() => {});
  const output = completed({ output: 1190 });
  const timing = completed({ itemId: 'other', stream: 92 });
  delete output.item.debug.timing;
  delete timing.item.debug.usage;
  for (const event of [output, timing]) meter.observe(JSON.stringify(event));
  assert.equal(meter.sample('a').tokens, 1190);
  assert.equal(meter.sample('a').tps, undefined);
  assert.equal(generationRate(meter.sample('a')), undefined);
  meter.clear();
  meter.observe(JSON.stringify({ type: 'turns', session_id: 'a', agent_id: 'main',
    turns: [{ turn_id: 'turn-a', items: [output.item, timing.item] }] }));
  assert.equal(meter.sample('a').tokens, 1190);
  assert.equal(meter.sample('a').tps, undefined);
});

test('distinguishes a cache miss from missing input metrics', () => {
  const meter = createTpsMeter(() => {});
  meter.observe(JSON.stringify(completed({ firstTokenMs: 150, input: { input_other: 40, input_cache_creation: 60, input_cache_read: 0 } })));
  meter.observe(JSON.stringify(completed({ sessionId: 'b' })));
  assert.equal(meter.sample('a').firstTokenMs, 150);
  assert.equal(meter.sample('a').cacheHitRate, 0);
  assert.equal(meter.sample('b').cacheHitRate, undefined);
});

test('a local timing lookup only fills the current matching request in its own session', () => {
  let clock = 0;
  const meter = createTpsMeter(() => {}, { clock: () => clock });
  const measured = { usage: { output: 100 }, timing: { first_token_ms: 110 }, receivedStreamMs: 2_000 };
  const setClock = (now) => { clock = now; };
  streamingFixture(meter, setClock, { session: 'b', request: secondRequest }).emit();
  streamingFixture(meter, setClock).emit();
  meter.applyTiming('b', firstRequest, measured);
  meter.applyTiming('a', firstRequest, { ...measured, usage: { output: 101 } });
  assert.equal(meter.sample('b').tps, undefined);
  assert.equal(meter.sample('a').tps, undefined);
  meter.applyTiming('a', firstRequest, measured);
  assert.equal(meter.sample('a').tps, 50);
  assert.equal(generationReadout(meter, 'a', 'zh').badge, '50 TPS');
  assert.equal(generationRate(meter.sample('a')).kind, 'measured');
  assert.equal(meter.sample('a').cacheHitRate, 40);
  assert.equal(meter.sample('a').firstTokenMs, 110);
  streamingFixture(meter, setClock, { request: secondRequest, turn: 'turn-2' }).emit();
  meter.applyTiming('a', firstRequest, measured);
  assert.equal(meter.sample('a').tps, undefined);
  assert.equal(meter.sample('a').firstTokenMs, 100);
});

test('does not turn nearly simultaneous reasoning and answer batches into measured TPS', () => {
  for (const [output, receivedStreamMs] of [[516, 202], [497, 76]]) {
    let clock = 0;
    const meter = createTpsMeter(() => {}, { clock: () => clock });
    const fixture = streamingFixture(meter, (now) => { clock = now; });
    const debug = { usage: { output }, timing: { first_token_ms: 930, stream_ms: receivedStreamMs } };
    fixture.send(0, { type: 'turn.started', turn: { turn_id: 'turn-1', status: 'running' } });
    fixture.send(930, { type: 'item.started', item: { ...fixture.thought, created_at: timeAt(930) } });
    fixture.send(940, { type: 'item.started', item: { ...fixture.answer, created_at: timeAt(940) } });
    assert.equal(meter.live('a')?.tps, undefined);
    fixture.send(945, { type: 'item.ended', item: { ...fixture.thought, status: 'ended' } });
    fixture.send(950, { type: 'item.ended', item: { ...fixture.answer, status: 'ended', debug } });
    fixture.send(1_200, { type: 'turn.ended', turn: { turn_id: 'turn-1', status: 'ended' } });
    meter.applyTiming('a', firstRequest, debug);
    meter.applyTiming('a', firstRequest, { usage: debug.usage, timing: { first_token_ms: 930 }, receivedStreamMs });
    assert.equal(meter.sample('a').tps, undefined);
    assert.equal(meter.sample('a').tokens, output);
    assert.equal(meter.sample('a').firstTokenMs, 930);
    assert.deepEqual(generationRate(meter.sample('a')), {
      kind: 'average', tps: output / (930 + receivedStreamMs) * 1_000, ms: 930 + receivedStreamMs,
    });
    assert.match(generationReadout(meter, 'a', 'zh').badge, /^≈ .* TPS · 均速$/);
    assert.equal(meter.running('a'), false);
  }
});

test('corroborates a native 100-token, two-second sample and refuses late delivery, missing text, and tool output', () => {
  const debug = { usage: { output: 100 }, timing: { stream_ms: 2_000, first_token_ms: 100 } };
  for (const [options, expected] of [
    [{}, 50], [{ arrived: () => 2_250 }, undefined], [{ arrived: (ms) => ms < 1_100 ? 100 : 2_100 }, undefined],
    [{ tools: true }, undefined],
    [{ omitFirstDelta: true }, undefined], [{ debug: { ...debug, timing: { ...debug.timing, stream_ms: 4_000 } } }, undefined],
  ]) {
    let clock = 0;
    const meter = createTpsMeter(() => {}, { clock: () => clock });
    streamingFixture(meter, (now) => { clock = now; }).emit({ debug, ...options });
    assert.equal(meter.sample('a').tps, expected);
    assert.equal(meter.sample('a').tokens, 100);
  }
});

test('uses the post-first-token interval and CC Switch output and rate limits for measured speed', () => {
  for (const [output, firstTokenMs, speed] of [
    [99, 100, undefined],
    [100, 100, 50],
    [100, 0, 50],
    [100, undefined, undefined],
    [20_000, 100, 10_000],
    [20_001, 100, undefined],
  ]) {
    let clock = 0;
    const meter = createTpsMeter(() => {}, { clock: () => clock });
    streamingFixture(meter, (now) => { clock = now; }).emit({
      debug: { usage: { output }, timing: { first_token_ms: firstTokenMs, stream_ms: 2_000 } },
    });
    assert.equal(meter.sample('a').tps, speed);
    assert.equal(meter.sample('a').firstTokenMs, firstTokenMs ?? 100);
    assert.equal(meter.sample('a').tokens, output);
    assert.equal(meter.sample('a').cacheHitRate, 40);
  }
  assert.equal(formatMeasuredTps(50.6), '51');
  assert.equal(formatMeasuredTps(0.43), '0.4');
});

test('keeps counts and first response but removes speed when the same request fails or is interrupted', () => {
  const debug = { usage: { output: 100 }, timing: { first_token_ms: 100, stream_ms: 2_000 } };
  for (const [completion, wireFailure] of [
    [{ outcome: 'failed' }, false], [{ outcome: 'interrupted' }, false],
    [{ debug: { ...debug, finish_reason: 'error' } }, false], [{}, true],
  ]) {
    let clock = 0;
    const meter = createTpsMeter(() => {}, { clock: () => clock });
    streamingFixture(meter, (now) => { clock = now; }).emit({ debug, ...completion });
    if (wireFailure) {
      assert.equal(meter.sample('a').tps, 50);
      meter.applyTiming('a', firstRequest, { usage: debug.usage, timing: debug.timing, unsuccessful: true });
    }
    // A late helper response without outcome cannot restore this request's speed.
    meter.applyTiming('a', firstRequest, debug);
    assert.equal(meter.sample('a').tps, undefined);
    assert.equal(meter.sample('a').streamMs, undefined);
    assert.equal(generationRate(meter.sample('a')), undefined);
    assert.equal(meter.sample('a').tokens, 100);
    assert.equal(meter.sample('a').firstTokenMs, 100);
  }
});
