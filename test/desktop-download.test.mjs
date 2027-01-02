import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { desktopEdge, downloadInstaller, inspectInstaller, pinnedInstaller } from '../scripts/compatibility-check.mjs';

const path = 'binaries/1.7.0/KimiCode-1.7.0-win-x64.exe';
const partial = (data, range) => new Response(data, { status: 206, headers: { 'Content-Range': range } });

test('cache warmup cannot point at local or reserved addresses or change the HTTPS origin', async () => {
  for (const address of ['localhost', '127.0.0.1', '::1', '10.0.0.1', '169.254.169.254', '172.16.3.4',
    '192.168.0.1', '100.64.0.1', '192.0.2.55', '198.51.100.4', '203.0.113.2', '224.0.0.1', '8.8.8.8:443']) {
    assert.throws(() => desktopEdge(address), /public CDN/);
  }
  const request = desktopEdge('8.8.8.8');
  for (const url of ['http://cdn.kimi.com/', 'https://cdn.kimi.com:444/', 'https://example.com/']) {
    await assert.rejects(request(url, {}), { name: 'AssertionError' });
  }
});

test('an intact installer only needs one request and still requires a matching digest', async () => {
  let calls = 0;
  const data = await downloadInstaller(path, 3, async (url, options) => {
    calls++;
    assert.equal(url, 'https://cdn.kimi.com/kimi-code/desktop/' + path);
    assert.equal(options.redirect, 'error');
    return new Response('abc');
  });
  assert.equal(calls, 1);
  await assert.rejects(inspectInstaller(data, { size: 3, digest: 'incorrect' }), /integrity mismatch/);
});

test('a stalled Desktop download retries only failed ranges and restores bytes in file order', async () => {
  const block = 8 * 1024 * 1024;
  const size = block * 2 + 3;
  const seen = [];
  const data = await downloadInstaller(path, size, async (url, options) => {
    if (!options.headers) throw new DOMException('fixture', 'TimeoutError');
    assert.equal(options.redirect, 'error');
    assert.equal(new URL(url).origin, 'https://cdn.kimi.com');
    const [start, end] = options.headers.Range.slice(6).split('-').map(Number);
    seen.push(start);
    const range = 'bytes ' + start + '-' + end + '/' + size;
    if (start === block && seen.filter(i => i === block).length <= 2) return partial('short', range);
    return partial(Buffer.alloc(end - start + 1, Math.floor(start / block)), range);
  });
  const pieces = Array.from({ length: 8 }, (_, i) => block + i * 1024 * 1024);
  assert.deepEqual(seen.sort((a, b) => a - b), [0, block, block, ...pieces, block * 2]);
  assert.equal(data.length, size);
  assert.deepEqual([data[block - 1], data[block], data.at(-1)], [0, 1, 2]);
  await assert.rejects(inspectInstaller(data, { size, digest: 'incorrect' }), /integrity mismatch/);
});

test('only verified installer bytes enter the CI cache and every hit is rechecked', async t => {
  const cache = await mkdtemp(join(tmpdir(), 'xtools-pinned-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const file = join(cache, path.split('/').pop());
  const record = { size: 3, digest: createHash('sha512').update('abc').digest('base64') };
  let requests = 0;
  const load = async () => { requests++; return Buffer.from('abc'); };
  await assert.rejects(pinnedInstaller(path, record, cache, async () => Buffer.from('xyz')), /integrity mismatch/);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await pinnedInstaller(path, record, cache, load);
  const cached = await pinnedInstaller(path, record, cache, load);
  assert.equal(cached.toString(), 'abc');
  assert.equal(requests, 1);
  await writeFile(file, 'xyz');
  await pinnedInstaller(path, record, cache, load);
  assert.equal(requests, 2);
  assert.equal(await readFile(file, 'utf8'), 'abc');
});

test('partial downloads reject ignored ranges, mismatched offsets and short or oversized bodies', async () => {
  for (const invalid of [
    () => new Response('abc'), () => partial('abc', 'bytes 1-3/4'),
    () => partial('ab', 'bytes 0-2/3'), () => partial('abcd', 'bytes 0-2/3'),
  ]) {
    let requests = 0;
    await assert.rejects(downloadInstaller(path, 3, async () => ++requests === 1 ? new Response('a') : invalid()),
      /Desktop CDN .* bytes 0-2/);
    assert.equal(requests, 4);
  }
});
