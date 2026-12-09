import assert from 'node:assert/strict';
import test from 'node:test';
import { createTpsMeter, observeKapSocket } from '../src/tps.mjs';

function completed({ sessionId = 'a', agent = 'main', turn = 'turn-a', itemId = 'reply', output = 45, stream = 1_500,
  time = '2026-12-04T00:00:01Z', firstTokenMs, input = {} } = {}) {
  return {
    type: 'item.ended', session_id: sessionId, agent_id: agent, turn_id: turn, event_created_at: time,
    item: { item_id: itemId, step_index: 1, created_at: time,
      debug: { usage: { output, ...input }, timing: { stream_ms: stream, first_token_ms: firstTokenMs } } },
  };
}

test('isolates histories, excludes subagent samples and removes deleted turns', () => {
  const meter = createTpsMeter(() => {});
  meter.observe(JSON.stringify(completed()));
  meter.observe(JSON.stringify(completed({ agent: 'worker', itemId: 'worker-reply', output: 9_000 })));
  meter.observe(JSON.stringify(completed({ sessionId: 'b', output: 60 })));
  meter.observe(JSON.stringify({ type: 'turns', session_id: 'a', agent_id: 'main',
    turns: [{ turn_id: 'old', items: [completed({ output: 150, time: '2026-12-03T00:00:00Z' }).item] }] }));
  assert.equal(meter.sample('a').tps, 30);
  assert.equal(meter.sample('b').tps, 40);
  meter.observe(JSON.stringify(completed({ itemId: 'another-item' })));
  assert.deepEqual(meter.history('a').map((item) => item.tps), [30, 100]);
  assert.deepEqual(meter.history('b').map((item) => item.tps), [40]);
  meter.observe(JSON.stringify({ type: 'turns.removed', session_id: 'a', agent_id: 'main', turn_ids: ['turn-a'] }));
  assert.equal(meter.sample('a').tps, 100);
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
  assert.equal(meter.sample('a').tps, 30);
  assert.ok(local instanceof Socket);
});

test('retains ordinary KAP metrics and adds TPS only when a measured pair arrives', () => {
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
  meter.observe(JSON.stringify(completed({ time: '2026-12-04T00:00:02Z' })));
  assert.equal(meter.sample('a').tps, 30);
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
  const meter = createTpsMeter(() => {});
  const first = '07c5b1d6-fdf5-4bd0-962f-0db9616fc5ea', second = 'ef095139-2be7-449d-be58-3ccc1ee9cb52';
  const measured = { usage: { output: 100 }, timing: { stream_ms: 2_000, first_token_ms: 110 } };
  function turn(session, request, endedAt) {
    meter.observe(JSON.stringify({ type: 'turn.ended', session_id: session, agent_id: 'main',
      turn: { turn_id: 'turn-1', ended_at: endedAt,
        steps: [{ index: 1, started_at: '2026-12-04T00:00:00Z', ended_at: endedAt,
          usage: { output: 100, input_other: 60, input_cache_creation: 0, input_cache_read: 40 } }],
        items: [{ type: 'assistant_message', item_id: request + ':0', step_index: 1, created_at: '2026-12-04T00:00:00.300Z' }],
      },
    }));
  }
  turn('b', second, '2026-12-04T00:00:03Z');
  turn('a', first, '2026-12-04T00:00:03Z');
  meter.applyTiming('b', first, measured);
  meter.applyTiming('a', first, { ...measured, usage: { output: 101 } });
  assert.equal(meter.sample('b').tps, undefined);
  assert.equal(meter.sample('a').tps, undefined);
  meter.applyTiming('a', first, measured);
  assert.equal(meter.sample('a').tps, 50);
  assert.equal(meter.sample('a').cacheHitRate, 40);
  assert.equal(meter.sample('a').firstTokenMs, 110);
  turn('a', second, '2026-12-04T00:00:06Z');
  meter.applyTiming('a', first, measured);
  assert.equal(meter.sample('a').tps, undefined);
  assert.equal(meter.sample('a').firstTokenMs, 300);
});
