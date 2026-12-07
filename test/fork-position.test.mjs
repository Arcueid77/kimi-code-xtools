import assert from 'node:assert/strict';
import test from 'node:test';
import { createScope } from '../src/feature-manager.mjs';
import { installForkPosition } from '../src/fork-position.mjs';
import { createPatchManager } from '../src/patch-manager.mjs';

const origin = 'http://127.0.0.1:27900';

function fixture() {
  const app = new EventTarget();
  const scope = createScope();
  const frames = new Map();
  const positions = [];
  const started = [];
  let nowActive = 'source';
  let id = 0;
  const host = {
    controller: { value: {} },
    resolveAnchor: (path) => path.row === 'reply-b',
    navigate(path, options) { positions.push({ path, options }); },
  };
  const props = { sessionId: 'child', sessionLoading: true, turns: [] };
  app._vnode = { children: [
    { component: { type: { __name: 'ChatPane' }, props } },
    { component: { type: { __name: 'ConversationPane' }, props: { sessionId: 'child' },
      provides: { [Symbol('transcript-scroll')]: host } } },
  ] };
  const window = {
    location: { href: 'app://renderer/sessions/source' },
    async fetch(input) {
      started.push(input);
      return Response.json({ code: 0, data: { id: 'child' } });
    },
    requestAnimationFrame(callback) { frames.set(++id, callback); return id; },
    cancelAnimationFrame(frame) { frames.delete(frame); },
    setTimeout() { return 1; },
    clearTimeout() {},
  };
  installForkPosition(window, app, { patches: createPatchManager(window), scope, origin: () => origin,
    activeSession: () => nowActive });
  return { app, scope, frames, positions, started, window, props,
    activate(session) { nowActive = session; },
    tick() { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(); },
  };
}

test('a message fork carries its point to the new transcript after history loads', async (t) => {
  const f = fixture();
  t.after(f.scope.dispose);
  const request = new Request(origin + '/api/v1/hosts/xrc_host/proxy/api/v1/sessions/xrc_source:fork', {
    method: 'POST', body: JSON.stringify({ turn_index: 1 }),
  });
  const response = await f.window.fetch(request);
  assert.equal((await response.json()).data.id, 'child', 'the native client still receives the response');
  assert.deepEqual(f.started, [request]);
  f.tick();
  f.activate('child');
  f.tick();
  assert.deepEqual(f.positions, []);
  f.props.turns = [
    { role: 'assistant', id: 'reply-a', forkTurnIndex: 0 },
    { role: 'assistant', id: 'reply-b', forkTurnIndex: 1 },
    { role: 'assistant', id: 'reply-c', forkTurnIndex: 2 },
  ];
  f.props.sessionLoading = false;
  f.tick();
  assert.deepEqual(f.positions, [], 'the source transcript can still be visible during selection');
  f.props.turns = [...f.props.turns.slice(0, 2), { role: 'system', id: 'fork-boundary' }];
  f.tick();
  assert.deepEqual(f.positions, [{ path: { row: 'reply-b' }, options: { align: 'start', smooth: false } }]);
  f.tick();
  assert.equal(f.frames.size, 0);
});

test('whole-session forks and canceled positioning leave the native scroll untouched', async (t) => {
  const f = fixture();
  t.after(f.scope.dispose);
  await f.window.fetch(origin + '/api/v1/sessions/source:fork', { method: 'POST', body: '{}' });
  assert.equal(f.frames.size, 0);
  await f.window.fetch(origin + '/api/v1/sessions/source:fork', { method: 'POST', body: '{"turn_index":0}' });
  assert.equal(f.frames.size, 1);
  f.app.dispatchEvent(new Event('pointerdown'));
  f.activate('child');
  f.tick();
  assert.equal(f.frames.size, 0);
  assert.deepEqual(f.positions, []);
  assert.equal(f.started.length, 2);
});
