import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createScope } from '../src/feature-manager.mjs';
import { featurePreset, normalizeFeatures } from '../src/feature-config.mjs';
import { createPatchManager } from '../src/patch-manager.mjs';
import { createHistoryImagePool, historyBitmap, installHistoryImages, supportsHistoryImages } from '../src/history-images.mjs';

const bitmap = 'data:image/png;base64,YWJj';

function host() {
  const revoked = [];
  let seq = 0;
  return {
    crypto, Blob, atob, revoked, IntersectionObserver: class {}, MutationObserver: class {}, FileReader: class {},
    URL: { createObjectURL: () => 'blob:' + ++seq, revokeObjectURL: url => revoked.push(url) },
  };
}

function bind(pool, key, resolve = async () => bitmap) {
  const phases = [];
  const binding = pool.bind(key, { current: () => true, resolve, update: (phase, url) => phases.push([phase, url]) });
  return { ...binding, phases, state: () => phases.at(-1)[0] };
}

test('only bounded raster image data from the native resolver can become a blob', async () => {
  const window = host();
  const image = historyBitmap(window, bitmap);
  assert.equal(image.type, 'image/png');
  assert.equal(await image.text(), 'abc');
  for (const bad of ['screen.png', 'https://example.invalid/a', 'data:text/html;base64,YWJj',
    'data:image/svg+xml;base64,YWJj', 'data:image/png;base64,', 'blob:fake', null,
    'data:image/png;base64,' + 'a'.repeat(14 * 1024 * 1024)]) assert.equal(historyBitmap(window, bad), undefined);
});

test('batch requests share duplicate paths, use two concurrent reads, and reuse successful images', async () => {
  const pool = createHistoryImagePool(host());
  const reads = [];
  const delayed = () => new Promise(resolve => reads.push(resolve));
  const [first, duplicate, second, third] = ['one', 'one', 'two', 'three'].map(key => bind(pool, key, delayed));
  for (const item of [first, first, duplicate, second, third]) item.load();
  assert.equal(reads.length, 2);
  reads[0](bitmap);
  await setImmediate();
  assert.equal(reads.length, 3);
  assert.equal(duplicate.original(), first.original());
  first.detach();
  duplicate.detach();
  const again = bind(pool, 'one', assert.fail);
  again.load();
  assert.equal(again.state(), 'ready');
  reads[1](bitmap);
  reads[2](bitmap);
  await setImmediate();
  assert.equal(third.state(), 'ready');
  pool.clear();
});

test('failure is explicit, retry does not refetch successes or request a fallback URL', async () => {
  const window = host();
  const pool = createHistoryImagePool(window);
  let count = 0;
  const item = bind(pool, 'one', async () => ++count === 1 ? 'relative.png' : bitmap);
  item.load();
  await setImmediate();
  assert.equal(item.state(), 'failed');
  assert.equal(count, 1);
  item.load();
  await setImmediate();
  assert.equal(item.state(), 'ready');
  item.failed('blob:stale');
  assert.equal(item.state(), 'ready');
  item.failed('blob:1');
  assert.equal(item.state(), 'failed');
  assert.deepEqual(window.revoked, ['blob:1']);
  item.load();
  await setImmediate();
  assert.equal(item.state(), 'ready');
  pool.clear();
  assert.deepEqual(window.revoked, ['blob:1', 'blob:2']);
});

test('recycling an in-flight row keeps only one read and renders only the mounted row', async () => {
  const pool = createHistoryImagePool(host());
  let finish;
  const first = bind(pool, 'same', () => new Promise(resolve => { finish = resolve; }));
  first.load();
  first.detach();
  const again = bind(pool, 'same', assert.fail);
  again.load();
  finish(bitmap);
  await setImmediate();
  assert.equal(first.state(), 'loading');
  assert.equal(again.state(), 'ready');
  pool.clear();
});

test('session change drops queued reads and ignores late results, including a reused key', async () => {
  const window = host();
  const pool = createHistoryImagePool(window);
  const reads = [];
  const delayed = () => new Promise(resolve => reads.push(resolve));
  const first = bind(pool, 'one', delayed);
  first.load();
  bind(pool, 'two', delayed).load();
  bind(pool, 'three', assert.fail).load();
  pool.clear();
  const old = reads.splice(0);
  const next = bind(pool, 'one', delayed);
  next.load();
  bind(pool, 'two', delayed).load();
  bind(pool, 'three', delayed).load();
  assert.equal(reads.length, 2, 'no waiting for timeouts from the previous session');
  for (const resolve of old) resolve(bitmap);
  await setImmediate();
  assert.equal(first.original(), undefined);
  assert.equal(reads.length, 2, 'late responses cannot free slots in a different session');
  reads[0](bitmap);
  await setImmediate();
  assert.equal(reads.length, 3);
  assert.deepEqual(next.phases.at(-1), ['ready', 'blob:1']);
  pool.clear();
  for (const resolve of reads) resolve(bitmap);
  await setImmediate();
  assert.deepEqual(window.revoked, ['blob:1']);
});

test('limits evict the least recently accessed bytes, including mounted images', async () => {
  for (const limit of [{ maxItems: 2 }, { maxBytes: 6 }]) {
    const window = host();
    const pool = createHistoryImagePool(window, limit);
    const items = ['one', 'two', 'three'].map(key => bind(pool, key));
    items[0].load();
    items[1].load();
    await setImmediate();
    items[0].original();
    items[2].load();
    await setImmediate();
    assert.equal(items[1].state(), 'idle');
    assert.deepEqual(window.revoked, ['blob:2']);
    pool.clear();
    assert.equal(new Set(window.revoked).size, 3);
  }
});

function renderer() {
  const component = {
    __name: 'Markdown', props: { text: {}, stateKey: {}, streaming: {}, resolveImage: {} },
    setup(props) { return props; },
  };
  return { component, vnode: (type, props) => ({ type, props }) };
}

test('history images migrate to auto, require native capability and do not hook the file transport', async () => {
  const settings = featurePreset();
  delete settings.features['chat.history-images'];
  assert.equal(normalizeFeatures(settings).features['chat.history-images'], 'auto');
  const ui = renderer();
  const window = host();
  assert.equal(supportsHistoryImages(window, ui), true);
  assert.equal(supportsHistoryImages({ ...window, FileReader: undefined }, ui), false);
  assert.equal(supportsHistoryImages(window, null), false);
  assert.equal(supportsHistoryImages(window, { ...ui, component: { ...ui.component, props: {} } }), false);
  const scope = createScope(), patches = createPatchManager(window);
  const original = ui.component.setup;
  installHistoryImages(window, { renderer: ui, patches, scope, activeSession: () => 'rc-id', language: () => 'zh' });
  const options = { text: '![test](a.png)', resolveImage: assert.fail, stateKey: 'text-0', streaming: false };
  for (const props of [{ ...options, streaming: true }, { ...options, stateKey: 'tool-1' }, { ...options, text: 'text' }]) {
    assert.equal(ui.component.setup(props), props);
  }
  const render = ui.component.setup(options);
  const cache = Symbol('history-images');
  const provides = { [Symbol('openMarkdownImage')]: () => {}, [cache]: {} };
  const vm = { $: { parent: { type: { __name: 'ChatPane' }, props: { sessionId: 'rc-id' } }, provides } };
  const child = render(vm);
  assert.equal(child.type.setup, original);
  assert.equal(vm.$.provides[cache], undefined);
  assert.ok(provides[cache]);
  assert.equal(child.props.text, options.text);
  const marker = await child.props.resolveImage('a.png');
  assert.ok(marker.startsWith('data:image/gif;base64,') && marker.length < 200);
  assert.equal(window.fetch, undefined);
  await scope.dispose();
  assert.equal(ui.component.setup, original);
  assert.equal(render(vm).props.resolveImage, options.resolveImage);
});

test('removal preserves a later renderer replacement', async () => {
  const ui = renderer(), window = host(), scope = createScope(), patches = createPatchManager(window);
  installHistoryImages(window, { renderer: ui, patches, scope, activeSession: () => undefined });
  const other = () => {};
  ui.component.setup = other;
  await scope.dispose();
  assert.equal(ui.component.setup, other);
  assert.deepEqual(patches.conflicts(), ['chat.history-images']);
});

test('history thumbnails wait for visibility, large sets require a click, and preview uses the native viewer', async () => {
  for (const count of [4, 5, 24]) {
    const ui = renderer(), window = host(), scope = createScope(assert.fail);
    const buttons = [], reads = [], images = [];
    let intersect, toolbar, preview, locale = 'zh';
    window.IntersectionObserver = class {
      constructor(fn) { intersect = fn; }
      observe(button) { buttons.push(button); }
      unobserve() {}
      disconnect() {}
    };
    window.MutationObserver = class { observe() {} disconnect() {} };
    window.FileReader = class {
      readAsDataURL(blob) {
        assert.equal(blob.type, 'image/png');
        this.result = bitmap;
        this.onload();
      }
    };
    window.document = { createElement: () => ({
      dataset: {}, isConnected: true,
      setAttribute(name, value) { this[name] = value; },
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children = children; },
      querySelector() { return this.children[0]; },
      remove() { this.isConnected = false; },
    }) };
    const render = installHistoryImages(window, { renderer: ui, patches: createPatchManager(window), scope,
      activeSession: () => 'host-a', language: () => locale });
    const paths = Array.from({ length: count }, (_, i) => 'img-' + i + '.png');
    const markdown = ui.component.setup({ stateKey: 'text-1', text: paths.map(path => '![](' + path + ')').join('\n'),
      resolveImage: async path => { reads.push(path); return bitmap; } });
    const child = markdown({ $: { parent: { type: { __name: 'ChatPane' }, props: { sessionId: 'host-a' } },
      provides: { [Symbol('openMarkdownImage')]: value => { preview = value; } } } });
    for (const path of paths) {
      const src = await child.props.resolveImage(path);
      images.push({ alt: path, getAttribute: () => src, closest: () => null, setAttribute() {}, removeAttribute() {}, after() {} });
    }
    child.props.onVnodeMounted({ el: { isConnected: true, closest: () => ({ dataset: { turnId: 'turn-1' } }),
      querySelectorAll: () => images, before: bar => { toolbar = bar; } } });
    assert.equal(buttons.length, count);
    assert.equal(reads.length, 0);
    const [total, batch] = toolbar.children;
    const click = button => button.onclick({ stopPropagation() {} });
    assert.equal(batch.textContent, '加载全部');
    intersect([{ target: buttons[0], isIntersecting: true }, { target: buttons[1], isIntersecting: false }]);
    if (count >= 5) {
      assert.equal(reads.length, 0);
      click(buttons[0]);
    }
    await setImmediate();
    assert.deepEqual(reads, [paths[0]]);
    locale = 'en';
    render();
    assert.equal(total.textContent, 'Images 1 / ' + count);
    assert.equal(batch.textContent, 'Load all');
    click(buttons[0]);
    assert.deepEqual(preview, { src: bitmap, path: paths[0], alt: paths[0], originImg: buttons[0].children[0] });
    click(batch);
    await setImmediate();
    assert.deepEqual(reads, paths);
    assert.equal(batch.hidden, true);
    child.props.onVnodeBeforeUnmount();
    assert.ok(buttons.every(button => !button.isConnected));
    await scope.dispose();
    assert.equal(window.revoked.length, count);
  }
});
