import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configRevisionReader } from '../scripts/kimi-config-repair.mjs';
import { watchModelConfig } from '../src/config-repair.mjs';
import { createScope } from '../src/feature-manager.mjs';

test('local config fingerprint handles deletion, partial saves and identical rewrites without writing', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'xtools-models-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.toml');
  const revision = configRevisionReader(dir);
  assert.equal(await revision(), 'missing');
  await writeFile(path, 'model = "a"');
  const before = await revision();
  await writeFile(path, 'model = "a"');
  assert.equal(await revision(), before);
  await writeFile(path, 'model = ');
  await assert.rejects(revision());
  await writeFile(path, 'model = "b"');
  assert.notEqual(await revision(), before);
  assert.equal(await readFile(path, 'utf8'), 'model = "b"');
  await rm(path);
  assert.equal(await revision(), 'missing');
});

test('focus bursts coalesce, host switches and teardown cannot update the wrong catalog', async () => {
  const scope = createScope();
  const timers = new Set();
  const window = Object.assign(new EventTarget(), { document: new EventTarget(),
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    setInterval() {}, clearInterval() {} });
  const flush = async () => {
    const callbacks = [...timers]; timers.clear();
    for (const fn of callbacks) await fn();
  };
  let version = 'a';
  let count = 0;
  let changed;
  let resolve;
  const updated = [];
  const store = { activeHostId: undefined, setModels: list => updated.push(list),
    $subscribe(fn) { changed = fn; return () => {}; } };
  const check = watchModelConfig(window, scope, { models: () => store, revision: async () => ({ revision: version }),
    api: () => ({ listModels() { count++; return resolve ? new Promise(done => { resolve = done; }) : [version]; } }) });
  await Promise.resolve();
  await check();
  assert.equal(count, 0);
  version = 'b';
  for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('focus'));
  assert.equal(timers.size, 1);
  await flush();
  version = 'c';
  await flush();
  await flush();
  await check();
  assert.deepEqual(updated, [['c']]);
  store.activeHostId = 'ssh-host'; changed();
  version = 'd';
  await check(); await check();
  assert.equal(count, 1);
  store.activeHostId = undefined; changed();
  await flush(); await flush();
  assert.deepEqual(updated, [['c'], ['d']]);
  version = 'e';
  await check();
  resolve = true;
  const read = flush();
  await Promise.resolve();
  store.activeHostId = 'rc-host';
  resolve(['e']); await read;
  assert.equal(updated.length, 2);
  await scope.dispose();
  window.dispatchEvent(new Event('focus'));
  assert.equal(timers.size, 0);
});
