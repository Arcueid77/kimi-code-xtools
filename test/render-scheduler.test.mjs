import assert from 'node:assert/strict';
import test from 'node:test';
import { createScope } from '../src/feature-manager.mjs';
import { installFileReferences } from '../src/file-references.mjs';
import { createRenderScheduler, routeMutations } from '../src/render-scheduler.mjs';

const selectors = { localeText: '.locale', hostElements: '.composer', sidebarContent: '.sidebar' };

function harness() {
  let frame, current = 'session';
  const calls = [];
  const stores = new Map();
  const scheduler = createRenderScheduler({
    requestAnimationFrame(fn) { assert.equal(frame, undefined); frame = fn; return 0; },
    cancelAnimationFrame(id) { assert.equal(id, 0); frame = undefined; },
  }, { active: () => true, store: key => stores.get(key), context: () => current, shell: () => calls.push('shell') });
  return { scheduler, calls, stores, switch: id => { current = id; }, flush() {
    const run = frame;
    frame = undefined;
    run?.();
    return calls.splice(0);
  } };
}

test('frames coalesce by renderer, share subscriptions, and refresh fully on session or language change', async () => {
  const { scheduler, calls, stores, flush, switch: change } = harness();
  const a = createScope(), b = createScope();
  const events = new Set();
  let releases = 0;
  function createStore() {
    return { $subscribe(fn) {
      events.add(fn);
      return () => { events.delete(fn); releases++; };
    } };
  }
  stores.set('views', createStore());
  scheduler.draw(a, 'metrics', () => calls.push('metrics'), ['views']);
  scheduler.draw(b, 'tray', () => calls.push('tray'), ['views']);
  scheduler.draw(b, 'sidebar', () => calls.push('sidebar'));
  scheduler.request();
  assert.deepEqual(flush(), ['metrics', 'tray', 'sidebar', 'shell']);
  assert.equal(events.size, 1);
  for (const notify of events) notify();
  scheduler.request('metrics');
  assert.deepEqual(flush(), ['metrics', 'tray', 'shell']);
  change('session2');
  scheduler.request('metrics');
  assert.deepEqual(flush(), ['metrics', 'tray', 'sidebar', 'shell']);
  stores.set('views', createStore());
  scheduler.request('tray');
  scheduler.request();
  scheduler.request('metrics');
  assert.deepEqual(flush(), ['metrics', 'tray', 'sidebar', 'shell']);
  assert.equal(events.size, 1);
  assert.equal(releases, 1);
  await a.dispose();
  for (const notify of events) notify();
  assert.deepEqual(flush(), ['tray', 'shell']);
  scheduler.request();
  scheduler.dispose();
  await b.dispose();
  assert.deepEqual(flush(), []);
  assert.equal(events.size, 0);
  assert.equal(releases, 2);
});

test('60 streaming frames never traverse 300 completed blocks, then finish, mutate and remount independently', async () => {
  const { scheduler, calls, flush } = harness();
  const cleanups = [];
  const scope = { listen() {}, own: fn => cleanups.push(fn), guard: fn => fn };
  let visited = 0, discoveries = 0, session = 'first';
  const transcript = { contains: () => true };
  const document = {
    createElement: () => ({ setAttribute() {}, remove() {} }),
    createTreeWalker(md) {
      let i = 0;
      return { nextNode() { const node = md.items[i++]; if (node) visited++; return node; } };
    },
  };
  const children = Array.from({ length: 301 }, (_, n) => {
    const md = { nodeType: 1, matches: () => true, contains: () => false,
      closest: selector => selector.includes('.md') || selector === '.chat-scroll' || selector === '.a-msg .msg' ? md : null };
    md.items = Array.from({ length: 50 }, () => ({ data: 'ordinary text', nodeType: 3, parentElement: md }));
    return { component: { type: { __name: 'Markdown' }, props: { streaming: n === 300, openFile() {} },
      subTree: { type: 'p', el: md } } };
  });
  const app = { ownerDocument: document, get _vnode() { discoveries++; return { children }; }, querySelector: () => transcript };
  const render = installFileReferences(app, { scope, context: () => ({ session }) });
  scheduler.draw(scope, 'file-references', render);
  for (const id of ['bookmarks', 'remote-sidebar', 'preview-tools']) scheduler.draw(scope, id, () => calls.push(id));
  scheduler.request();
  flush();
  assert.equal(visited, 15_000);
  const mutation = i => ({ type: 'characterData', target: children[i].component.subTree.el.items[0] });
  for (let i = 0; i < 60; i++) {
    const change = mutation(300);
    change.target.data += '!';
    routeMutations([change], scheduler, selectors);
    assert.deepEqual(flush(), []);
  }
  assert.equal(visited, 15_000);
  assert.equal(discoveries, 1);
  children[300].component.props.streaming = false;
  scheduler.request('file-references');
  flush();
  assert.equal(visited, 15_050);
  routeMutations([mutation(15), mutation(15), mutation(222)], scheduler, selectors);
  flush();
  assert.equal(visited, 15_150);
  const remount = { target: { nodeType: 1, closest: () => null }, type: 'childList', removedNodes: [],
    addedNodes: [{ nodeType: 1, matches: () => true }] };
  routeMutations([remount, mutation(99)], scheduler, selectors);
  assert.deepEqual(flush(), ['bookmarks', 'remote-sidebar', 'preview-tools', 'shell']);
  assert.equal(visited, 15_200);
  session = 'second';
  scheduler.request();
  flush();
  assert.equal(visited, 30_250);
  assert.equal(discoveries, 2);
  for (const dispose of cleanups) dispose();
  scheduler.dispose();
});
