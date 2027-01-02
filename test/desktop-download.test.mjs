import assert from 'node:assert/strict';
import test from 'node:test';
import { downloadInstaller, inspectInstaller } from '../scripts/compatibility-check.mjs';

const path = 'binaries/1.7.0/KimiCode-1.7.0-win-x64.exe';
const partial = (data, range) => new Response(data, { status: 206, headers: { 'Content-Range': range } });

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
    if (start === block && seen.filter(i => i === block).length === 1) return partial('short', range);
    return partial(Buffer.alloc(end - start + 1, start / block), range);
  });
  assert.deepEqual(seen.sort((a, b) => a - b), [0, block, block, block * 2]);
  assert.equal(data.length, size);
  assert.deepEqual([data[block - 1], data[block], data.at(-1)], [0, 1, 2]);
  await assert.rejects(inspectInstaller(data, { size, digest: 'incorrect' }), /integrity mismatch/);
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
