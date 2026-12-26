import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createLocalSearchPage } from '../src/local-search.mjs';
import { createQuotaCard } from '../src/quota-card.mjs';
import { createScope } from '../src/feature-manager.mjs';
import { canEnableSearch, quickStartDestination } from '../src/workspace-page.mjs';

test('quick start points at the first missing dependency or opens the selected hosts’ attention list', () => {
  const enabled = new Set();
  const active = id => enabled.has(id);
  const selected = [{ status: 'disconnected' }];
  const snapshot = mode => ({ snapshot: () => ({ settings: { features: { 'chat.full-search': mode } } }) });
  assert.equal(canEnableSearch(snapshot('off')), true);
  assert.equal(canEnableSearch(snapshot('on')), false);
  assert.equal(quickStartDestination('local-search', active).missing, 'chat.full-search');
  assert.equal(quickStartDestination('cli-import', active).missing, 'chat.cli-import');
  for (const id of ['remote.core', 'remote.sessions', 'remote.sidebar']) {
    assert.equal(quickStartDestination('devices', active).missing, id);
    enabled.add(id);
  }
  assert.deepEqual(quickStartDestination('devices', active), { view: 'remote', missing: undefined });
  assert.equal(quickStartDestination('devices', active, selected).missing, 'remote.attention');
  enabled.add('remote.attention');
  assert.deepEqual(quickStartDestination('devices', active, selected), { view: 'attention', missing: undefined });
});

// Only the DOM operations used by these controls, with no Desktop or browser dependency.
function fixture() {
  const elements = [];
  const document = {
    createTextNode: textContent => ({ textContent }),
    createElement(tag) {
      const node = {
        tag, dataset: {}, children: [], value: '', hidden: false,
        setAttribute(key, value) { this[key] = value; },
        append(...children) { this.children.push(...children); },
        replaceChildren(...children) { this.children = children; },
      };
      elements.push(node);
      return node;
    },
  };
  return { document, find: tag => elements.find(el => el.tag === tag),
    button: text => elements.find(el => el.tag === 'button' && el.textContent === text) };
}

test('history search pages all 150 matches and keeps earlier pages after scanning beyond 500', async () => {
  const { document, find, button } = fixture();
  let count = 3;
  const page = createLocalSearchPage({ clearTimeout }, { ownerDocument: document }, {
    language: () => 'zh',
    list: async ({ archived }) => ({ items: archived ? [] : Array.from({ length: count }, (_, i) => ({ id: 's' + i })) }),
    turns: async id => ({ turns: Array.from({ length: 50 }, (_, i) => ({
      ordinal: i, turn_id: id + '-' + i, items: [{ type: 'user_message', text: 'match ' + id + '-' + i }],
    })) }),
  });
  const scope = createScope();
  page.start(scope);
  page.root.hidden = false;
  page.render();
  const search = async () => {
    find('input').value = 'match';
    find('form').onsubmit({ preventDefault() {} });
    await flush();
  };
  const hits = () => page.root.children.find(el => el.children[0]?.className === 'xtools-local-search-hit').children;
  await search();
  for (const expected of [150, 650]) {
    const visited = new Set();
    const firstResult = hits()[0];
    for (let i = 0; i < 150 && button('暂停') && !button('暂停').hidden; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(hits()[0], firstResult);
    for (let i = 0; i < 30; i++) {
      assert.ok(hits().length <= 50);
      for (const row of hits()) visited.add(row.children.at(-1).textContent);
      if (!button('下一页').disabled) button('下一页').onclick();
      else break;
    }
    assert.equal(visited.size, expected);
    for (let i = 0; i < 30 && !button('上一页').disabled; i++) button('上一页').onclick();
    assert.equal(hits()[0].children.at(-1).textContent, ' s0-0');
    if (expected === 150) { count = 13; await search(); }
  }
  await scope.dispose();
  assert.equal(find('input').value, '');
});

test('leaving mid-scan keeps completed turns, and editing the query discards late results', async () => {
  const { document, find, button } = fixture();
  const scope = createScope();
  const turn = id => ({ turns: [{ ordinal: 0, turn_id: id, items: [{ type: 'user_message', text: 'needle ' + id }] }] });
  let release, block = true;
  const page = createLocalSearchPage({ clearTimeout }, { ownerDocument: document }, {
    language: () => 'en',
    list: async ({ archived }) => ({ items: archived ? [] : [{ id: 'one' }, { id: 'two' }] }),
    turns: async id => id === 'two' && block ? new Promise(resolve => { release = () => resolve(turn(id)); }) : turn(id),
  });
  page.start(scope);
  page.root.hidden = false;
  page.render();
  const input = find('input');
  const begin = async () => {
    input.value = 'needle';
    find('form').onsubmit({ preventDefault() {} });
    await flush();
  };
  const results = page.root.children.at(-1);
  await begin();
  page.visible(false);
  block = false;
  page.visible(true);
  button('Resume search').onclick();
  await flush();
  release();
  await flush();
  assert.deepEqual(results.children.map(row => row.children.at(-1).textContent), [' one', ' two']);
  block = true;
  await begin();
  input.value = 'new query';
  input.oninput();
  release();
  await flush();
  assert.equal(results.children.length, 0);
  assert.equal(button('Resume search').hidden, true);
  await scope.dispose();
});

test('quota checks while chatting require an enabled reminder and stop on feature disposal', async () => {
  const { document, find } = fixture();
  let tick, usedRatio = 0.4, alerts = 0, account = 'one';
  const storage = new Map();
  const window = { document,
    setInterval(cb) { tick = cb; return 1; }, clearInterval() { tick = undefined; },
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    Notification: class { static permission = 'granted'; constructor() { alerts++; } },
  };
  const resetAt = new Date(Date.now() + 60_000).toISOString();
  const card = createQuotaCard(window, { identity: () => account && { account }, language: () => 'zh',
    read: async () => ({ kind: 'ok', quota: { usages: { limit5h: { usedRatio, resetAt } } } }) });
  const scope = createScope();
  card.start(scope);
  assert.equal(tick, undefined);
  card.visible(true);
  await flush();
  await find('button').onclick();
  card.visible(false);
  usedRatio = 0.94;
  await tick();
  await tick();
  assert.equal(alerts, 1);
  account = null;
  card.render();
  await tick();
  assert.equal(alerts, 1);
  account = 'two';
  card.render();
  await flush();
  assert.equal(alerts, 2);
  account = 'one';
  card.render();
  await flush();
  assert.equal(alerts, 2);
  await scope.dispose();
  assert.equal(tick, undefined);
  const restart = createScope();
  card.start(restart);
  assert.ok(tick);
  card.visible(true);
  await find('button').onclick();
  card.visible(false);
  assert.equal(tick, undefined);
  card.visible(true);
  await find('button').onclick();
  card.visible(false);
  assert.ok(tick);
  window.Notification.permission = 'denied';
  card.render();
  assert.equal(tick, undefined);
  await restart.dispose();
});

test('a single search scans 1000 sessions, yields, can pause and cancel, and finds the oldest hit', async () => {
  const { document, find, button } = fixture();
  const scope = createScope();
  let reads = 0;
  const page = createLocalSearchPage({ clearTimeout }, { ownerDocument: document }, {
    language: () => 'en',
    list: async ({ archived, cursor = 0 }) => ({ items: archived ? [] :
      Array.from({ length: 50 }, (_, i) => ({ id: 's' + (cursor + i) })),
      next: !archived && cursor < 950 ? cursor + 50 : null }),
    turns: async id => {
      reads++;
      return { turns: [{ ordinal: 1, turn_id: id, items: [{ type: 'assistant_message', text: id === 's999' ? 'needle' : 'x' }] }] };
    },
  });
  page.start(scope);
  page.root.hidden = false;
  page.render();
  find('input').value = 'needle';
  const start = () => find('form').onsubmit({ preventDefault() {} });
  start();
  await flush();
  button('Pause').onclick();
  const snapshot = reads;
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(reads, snapshot);
  button('Resume search').onclick();
  await flush();
  button('Cancel search').onclick();
  assert.equal(page.root.children.at(-1).children.length, 0);
  reads = 0;
  start();
  for (let i = 0; i < 300 && reads < 1000; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(reads, 1000);
  assert.equal(page.root.children.at(-1).children.length, 1);
  await scope.dispose();
});
