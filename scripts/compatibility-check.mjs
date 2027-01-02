import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { get } from 'node:https';
import { isIPv4 } from 'node:net';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { canaryBuild, desktopPolicy, desktopSupport, isDesktopCanary } from '../src/compatibility.mjs';
import { promptRoute } from './remote-bridge.mjs';
import { inspectResources } from './desktop-contract.mjs';
import { verifyBrowser } from './compatibility-browser.mjs';

const policy = new URL('../src/compatibility.mjs', import.meta.url);
const matrix = new URL('../docs/compatibility.md', import.meta.url);
const dataset = new URL(canaryBuild ? './canary-builds.json' : './desktop-builds.json', import.meta.url);
const cdn = 'https://cdn.kimi.com/kimi-code/desktop/';
const sha = (bytes) => createHash('sha512').update(bytes).digest('base64');
const channels = ['latest', 'canary'].flatMap(name => [name, name + '-mac', name + '-linux']);

export function monitorFeeds(canary) {
  return channels.filter(name => name.startsWith(canary ? 'canary' : 'latest'));
}

export function parseFeed(name, text) {
  if (!channels.includes(name) || text.length > 64 * 1024) throw new Error('Unknown Desktop feed');
  const version = /^version: ([\w.-]+)\r?$/m.exec(text)?.[1];
  if (!/^\d+\.\d+\.\d+(?:-canary\.\d+-[a-z0-9]+)?$/.test(version) ||
      name.startsWith('canary') !== version.includes('-canary.')) throw new Error('Unexpected Desktop version');
  const files = [];
  const entries = text.split(/\r?\n  - url: /).slice(1);
  for (const entry of entries) {
    const path = entry.split(/\r?\n/)[0];
    const digest = /^    sha512: ([A-Za-z0-9+/]{86}==)\r?$/m.exec(entry)?.[1];
    const size = Number(/^    size: (\d+)\r?$/m.exec(entry)?.[1]);
    const arch = /-(x64|arm64|amd64|x86_64)\./.exec(path)?.[1];
    if (!path.startsWith('binaries/' + version + '/') || !/^KimiCode(?:Canary)?-[\w.-]+$/.test(path.split('/').slice(2).join('/')) ||
        !digest || !arch || !Number.isSafeInteger(size) || size < 1 || size > 500_000_000) throw new Error('Invalid Desktop asset');
    files.push({ path, arch, size, digest });
  }
  if (!files.length) throw new Error('Empty Desktop feed');
  return { name, version, files };
}

export function verifyRoutes(rows) {
  const body = { content: [{ type: 'text', text: 'fixture' }], metadata: { test: true } };
  for (const client of rows) for (const host of rows) {
    for (const delivery of ['queue', 'steer']) {
      const legacy = client.method === 'POST';
      const route = legacy ? (delivery === 'queue' ? 'prompts' : 'steer') : 'prompts/fixture';
      const payload = legacy ? { ...body, prompt_id: 'fixture' } : { ...body, delivery };
      const wire = promptRoute('kimi-code-desktop/' + host.version, client.method, '/sessions/chat/' + route, JSON.stringify(payload));
      const actual = JSON.parse(wire.body);
      const target = wire.method === 'PUT' ? 'prompts/fixture' : delivery === 'queue' ? 'prompts' : 'steer';
      assert.equal(wire.pathname, '/sessions/chat/' + target);
      assert.ok((target === 'steer' ? host.steer : host.accepted.includes(wire.method)), client.version + ' → ' + host.version);
      assert.deepEqual(actual, wire.method === 'PUT' ? { ...body, delivery } : { ...body, prompt_id: 'fixture' });
    }
  }
}

const required = ['workspace', 'refresh', 'terminal', 'tray', 'controls', 'composer', 'steer', 'folderDrop', 'undo', 'cancel',
  'sessionUi', 'transport', 'metrics', 'preview'];

export function verifyContract(row) {
  for (const key of required) {
    assert.ok(row[key], row.version + ' missing ' + key);
  }
  assert.ok(['PUT', 'POST'].includes(row.method) && row.accepted.includes(row.method), 'Unexpected prompt route');
}

// Compare interfaces to a reviewed build, not to the last (possibly broken) hourly result.
// The report is informational. Renderer approval is always checked separately.
export function contractDelta(previous, current) {
  const missing = required.filter(key => !current[key]);
  if (!['PUT', 'POST'].includes(current.method)) missing.push('method');
  if (!current.accepted?.includes(current.method)) missing.push('accepted');
  const changes = [...required, 'method', 'accepted']
    .filter(key => JSON.stringify(previous[key]) !== JSON.stringify(current[key]))
    .map(key => ({ key, from: previous[key] ?? null, to: current[key] ?? null }));
  return { baseline: previous.version, changes, missing };
}

function approved(row) {
  return desktopSupport({ desktopVersion: row.version, bundleHash: row.hash }) === 'matched';
}

export function verifyMatrix(rows, policy = desktopPolicy) {
  const canary = Boolean(policy.canary?.length);
  const expected = canary ? policy.canary : policy.tested;
  assert.ok(expected.length && !(canary && policy.tested.length), 'Expected one Desktop family');
  if (!canary) assert.ok(expected.length >= 3, 'Keep the historical Stable regression set');
  for (const row of rows) {
    assert.equal(isDesktopCanary(row.version), canary, 'Unexpected Desktop family: ' + row.version);
    verifyContract(row);
  }
  const pinned = canary ? rows.filter(row => desktopSupport({
    desktopVersion: row.version, bundleHash: row.hash,
  }, policy) === 'matched') : rows;
  assert.deepEqual(pinned.map(({ version, hash }) => ({ version, hash })), expected);
  verifyRoutes(rows);
  return pinned;
}

function generate(rows) {
  const target = canaryBuild ? 'Canary' : 'Stable / Beta';
  const lines = [
    '# Kimi Code Desktop 兼容矩阵 / Compatibility · ' + target,
    '',
    '由官方 Windows x64 资源生成。自动安装要求完整版本和主模块摘要同时匹配。未勾选的历史构建仅用于对照。',
    'Generated from Windows x64 resources. Automatic installation requires the exact version and renderer digest. Unchecked historical builds are for reference only.',
    '',
    '[Stable / Beta](https://github.com/Arcueid77/kimi-code-xtools/blob/main/docs/compatibility.md) · [Canary](https://github.com/Arcueid77/kimi-code-xtools/blob/canary/docs/compatibility.md) · [发布规范 / Release policy](releasing.md)',
    '',
    '| Desktop | 入口摘要 / SHA-256 | 项目列表 / Projects | 刷新 / Refresh | 发送 / Send | 接收 / Accept | 原生拖入 / Drop | 撤回 / Undo | 取消 / Cancel | 终端接入 / Hook | 自动安装 / Auto |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(r => `| ${r.version} | ${r.hash.slice(0, 12)} | ${r.workspace} | ${r.refresh} | ${r.method} | ${r.accepted.join(', ')} | ${[r.folderDrop, r.undo, r.cancel, r.terminal].map(ok => ok ? '✓' : '—').join(' | ')} | ${approved(r) ? '✓' : '—'} |`),
    '',
    `验证 ${rows.length ** 2} 组发送路由，每组覆盖排队和插队。终端接入仅指安装版匹配到唯一入口。便携版不改入口。`,
    `The ${rows.length ** 2} simulated pairs cover queue and steer. The terminal column denotes a unique installer hook. Launchers leave the app untouched.`,
    '',
    '检查覆盖原生组件与 Store、消息路由、事件订阅、指标字段、文件与 Diff 预览入口，以及终端和托盘接口。隔离浏览器对所有功能执行兼容探测，用模拟请求验证目录拖入、撤回历史、主机状态变化和重复挂载。',
    'Checks cover native components and stores, message routing, subscriptions, metrics, file and diff previews, terminal and tray APIs. Browser fixtures probe every feature and exercise folder drops, undo, host transitions and remounting with simulated I/O.',
    '',
    '这些结果覆盖静态接口和隔离测试。真实设备投递、SSH 登录、跨平台桌面操作及性能验收范围见[支持说明](support.md)。',
    'These results cover interface checks and isolated tests. See [support](support.md) for live device, SSH, platform and performance limits.',
    '',
    '[每小时检测 / Hourly checks](https://github.com/Arcueid77/kimi-code-xtools/actions/workflows/compatibility.yml) · [构建记录 / Build records](../scripts/' + (canaryBuild ? 'canary' : 'desktop') + '-builds.json)',
    '',
  ];
  return lines.join('\n');
}

// Only extract data files, never execute a downloaded installer. Strip the NSIS
// prefix and signature so that 7-Zip cannot select the outer installer format.
export async function inspectInstaller(bytes, file, browser = false) {
  if (bytes.length !== file.size || sha(bytes) !== file.digest) throw new Error('Official installer integrity mismatch');
  const offset = bytes.indexOf(Buffer.from('377abcaf271c', 'hex'));
  if (offset < 0) throw new Error('Missing 7-Zip payload');
  const end = offset + 32 + Number(bytes.readBigUInt64LE(offset + 12) + bytes.readBigUInt64LE(offset + 20));
  if (end > bytes.length) throw new Error('Truncated archive');
  const dir = await mkdtemp(join(tmpdir(), 'xtools-resources-'));
  try {
    await writeFile(join(dir, 'resources.7z'), bytes.subarray(offset, end));
    const files = ['resources/app.asar', 'resources/desktop-dist/assets/*.js'];
    if (browser) files.push('resources/desktop-dist/assets/*.css');
    const options = { cwd: dir, timeout: 120_000, windowsHide: true, stdio: 'pipe' };
    try {
      execFileSync(process.env.XTOOLS_7Z || '7z', ['x', '-y', 'resources.7z', ...files], options);
    } catch (error) {
      // Windows ships bsdtar. Only fall back when the default extractor is absent.
      if (process.platform !== 'win32' || process.env.XTOOLS_7Z || error.code !== 'ENOENT') throw error;
      execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', 'resources.7z', ...files], options);
    }
    const resources = join(dir, 'resources');
    const contract = inspectResources(resources);
    if (browser) {
      assert.equal(contract.version, file.version);
      assert.equal(contract.hash, file.hash);
      await verifyBrowser(dir, resources, contract);
    }
    return contract;
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 6 }); }
}

async function installerBytes(path, size) {
  return process.env.XTOOLS_DESKTOP_FIXTURES ? readFile(join(process.env.XTOOLS_DESKTOP_FIXTURES, path.split('/').pop())) :
    downloadInstaller(path, size);
}

export async function pinnedInstaller(path, record, cache, load = installerBytes) {
  if (!cache) return load(path, record.size);
  const target = join(cache, path.split('/').pop());
  const bytes = await readFile(target).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (bytes?.length === record.size && sha(bytes) === record.digest) return bytes;
  const downloaded = await load(path, record.size);
  if (downloaded.length !== record.size || sha(downloaded) !== record.digest) {
    throw new Error('Official installer integrity mismatch');
  }
  await mkdir(cache, { recursive: true });
  await writeFile(target, downloaded);
  return downloaded;
}

function installerPath(version) {
  const file = `KimiCode${version.includes('canary') ? 'Canary' : ''}-${version}-win-x64.exe`;
  return `binaries/${version}/${file}`;
}

// A maintainer can supply a different public DNS answer for one cache job.
// Keep the HTTPS authority, certificate check and installer digest fixed.
export function desktopEdge(edge) {
  const [a, b, c] = edge.split('.').map(Number);
  if (!isIPv4(edge) || a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b < 32) || (a === 192 && [0, 88, 168].includes(b)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)) throw new Error('Expected public CDN IPv4');
  return (url, { headers, signal }) => new Promise((resolve, reject) => {
    assert.equal(new URL(url).origin, new URL(cdn).origin);
    get(url, {
      headers, signal, family: 4, agent: false,
      lookup: (_host, _options, done) => done(null, edge, 4),
    }, res => resolve({
      ok: res.statusCode === 200 || res.statusCode === 206,
      status: res.statusCode, headers: new Headers(res.headers), body: Readable.toWeb(res),
    })).on('error', reject);
  });
}

async function prefetchInstallers(rows) {
  const cache = process.env.XTOOLS_INSTALLER_CACHE;
  assert.ok(cache, 'Expected a CI installer cache directory');
  const edge = process.env.XTOOLS_CDN_EDGE;
  const fetcher = edge ? desktopEdge(edge) : fetch;
  for (const row of rows) {
    await pinnedInstaller(installerPath(row.version), row, cache, (path, size) => downloadInstaller(path, size, fetcher));
    console.log('Cached verified installer', row.version);
  }
}

async function verifyInstallers(rows) {
  for (const record of rows) {
    const { version, size, digest, ...expected } = record;
    const relative = installerPath(version);
    const input = await pinnedInstaller(relative, record, process.env.XTOOLS_INSTALLER_CACHE);
    const observed = await inspectInstaller(input, record, true);
    assert.deepEqual(observed, { version, ...expected });
    await summary(`✓ ${version} · official package, feature probes, native stores, drop, undo, reconnect, bilingual selection and remount`);
  }
}

async function readDownload(response, max) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Desktop CDN ' + response.status);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new Error('Desktop CDN response exceeded size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

// Some CDN edges stall repeatedly on the same full installer. Only request
// ranges for pinned-size binaries. inspectInstaller still checks the whole SHA-512.
export async function downloadInstaller(path, size, fetcher = fetch) {
  assert.ok(Number.isSafeInteger(size) && size > 0 && size <= 500_000_000, 'Invalid Desktop installer size');
  try {
    const response = await fetcher(cdn + path, { redirect: 'error', signal: AbortSignal.timeout(45_000) });
    const bytes = await readDownload(response, size);
    if (bytes.length !== size) throw new Error('Truncated Desktop installer');
    return bytes;
  } catch (error) {
    console.warn(`Desktop CDN ${path}: ${error.message}. Retrying in ranges.`);
  }
  const block = 8 * 1024 * 1024;
  const bytes = Buffer.alloc(size);
  async function part(start, end) {
    for (let attempt = 1; ; attempt++) {
      try {
        const suffix = attempt === 1 ? '' : '?part=' + start + '&attempt=' + attempt;
        const response = await fetcher(cdn + path + suffix, {
          headers: { Range: `bytes=${start}-${end}` }, redirect: 'error', signal: AbortSignal.timeout(25_000),
        });
        if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${size}`) {
          await response.body?.cancel();
          throw new Error('Invalid Desktop CDN range response ' + response.status);
        }
        const data = await readDownload(response, end - start + 1);
        if (data.length !== end - start + 1) throw new Error('Truncated Desktop CDN range');
        data.copy(bytes, start);
        return;
      } catch (error) {
        // Retry a stalled block in smaller pieces, without multiplying concurrency.
        const piece = 1024 * 1024;
        if (end - start + 1 > piece) {
          for (let at = start; at <= end; at += piece) await part(at, Math.min(at + piece - 1, end));
          return;
        }
        if (attempt >= 3) throw new Error(`Desktop CDN ${path} bytes ${start}-${end}: ${error.message}`, { cause: error });
      }
    }
  }
  for (let start = 0; start < size; start += 3 * block) {
    await Promise.all([start, start + block, start + 2 * block].filter(at => at < size)
      .map(at => part(at, Math.min(at + block, size) - 1)));
  }
  return bytes;
}

async function downloadFeed(name) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(cdn + name + '.yml', { redirect: 'error', signal: AbortSignal.timeout(20_000) });
      return await readDownload(response, 65536);
    } catch (error) { if (attempt >= 3) throw error; }
  }
}

async function summary(content) {
  console.log(content);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, content + '\n');
}

// A browser pass is evidence for review, never an approval. Keep it separate
// from the static contract so a failed probe is retried on the next run.
export async function preflightRenderer(cache, key, feed, check) {
  if (feed.name !== 'canary' || feed.support !== 'unverified') return;
  const id = createHash('sha256').update(key).update(feed.contract.hash).digest('hex');
  const file = join(cache, 'preflight-' + id + '.json');
  const prior = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  if (prior?.id === id && prior.passed === true) return { passed: true, cached: true };
  await check();
  await writeFile(file, JSON.stringify({ id, passed: true }));
  return { passed: true, cached: false };
}

async function monitor(rows) {
  const cache = process.env.XTOOLS_COMPAT_CACHE || join(tmpdir(), 'xtools-contracts');
  await mkdir(cache, { recursive: true });
  const names = monitorFeeds(canaryBuild);
  const feeds = await Promise.allSettled(names.map(async name =>
    parseFeed(name, (await downloadFeed(name)).toString('utf8'))));
  const report = [];
  let failed = false;
  const signature = createHash('sha256');
  for (const url of [import.meta.url, './desktop-contract.mjs', './terminal-entry.mjs', './native-ui.mjs', policy]) {
    signature.update(await readFile(new URL(url, import.meta.url)));
  }
  const revision = signature.digest('hex');
  for (const [i, item] of feeds.entries()) {
    const name = names[i];
    try {
      if (item.status === 'rejected') throw item.reason;
      const feed = item.value;
      report.push(feed);
      await summary('### ' + name + ' · ' + feed.version + '\n' + feed.files.map(f => '- ' + f.path.split('/').pop() + ' · SHA-512 ' + f.digest).join('\n'));
      const lastPath = join(cache, name + '.json');
      const previous = await readFile(lastPath, 'utf8').catch(() => null);
      const snapshot = JSON.stringify(feed);
      if (previous && previous !== snapshot) console.warn('::warning::Desktop feed changed: ' + name + ' ' + feed.version);
      if (previous !== snapshot) await writeFile(lastPath, snapshot);
      if (name.includes('-')) continue;
      const file = feed.files.find(f => f.path.endsWith('-win-x64.exe'));
      const key = createHash('sha256').update(file.digest + revision).digest('hex');
      const path = join(cache, key + '.json');
      const hit = await readFile(path, 'utf8').catch(() => null);
      let bytes;
      const installer = () => bytes ??= installerBytes(file.path, file.size);
      const row = hit ? JSON.parse(hit) : await inspectInstaller(await installer(), file);
      assert.equal(row.version, feed.version);
      if (!hit) await writeFile(path, JSON.stringify(row));
      feed.contract = row;
      feed.support = desktopSupport({ desktopVersion: row.version, bundleHash: row.hash });
      feed.delta = contractDelta(rows.filter(approved).at(-1), row);
      const { baseline, changes, missing } = feed.delta;
      await summary(`Compared with ${baseline} · ${feed.support}\n` +
        (changes.map(c => `- ${c.key}: \`${JSON.stringify(c.from)}\` → \`${JSON.stringify(c.to)}\``).join('\n') ||
          'No measured interface changes.') + '\n\nMissing: ' + (missing.join(', ') || 'none'));
      await summary('Renderer · ' + JSON.stringify(row));
      verifyContract(row);
      verifyRoutes([...rows, row]);
      if (name === 'latest' && desktopSupport({ desktopVersion: row.version, bundleHash: row.hash }) !== 'matched') {
        throw new Error('New stable renderer. Review before allowing automatic installation.');
      }
      if (name === 'canary' && !approved(row)) {
        console.warn('::warning::New Canary renderer. Review the contract report.');
        const probes = process.env.XTOOLS_PROBE_REVISION || await readFile(new URL('./compatibility-browser.mjs', import.meta.url));
        const probeKey = createHash('sha256').update(key).update(probes).digest('hex');
        feed.browser = await preflightRenderer(cache, probeKey, feed, async () => {
          feed.browser = { passed: false };
          await inspectInstaller(await installer(), { ...file, hash: row.hash, version: row.version }, true);
        });
        if (feed.browser?.passed) await summary('Isolated Canary browser checks passed. Manual review is still required.');
      }
    } catch (error) {
      const feed = report.find(f => f.name === name);
      if (feed) feed.problem = error.message.split('\n')[0];
      await summary(`**${name}** · ${error.message.split('\n')[0]}`);
      if (name.startsWith('latest')) failed = true;
      console.error('::' + (name.startsWith('latest') ? 'error' : 'warning') + '::' + name + ' · ' + error.message.split('\n')[0]);
    }
  }
  if (process.env.XTOOLS_COMPAT_REPORT) await writeFile(process.env.XTOOLS_COMPAT_REPORT, JSON.stringify(report, null, 2));
  if (failed) throw new Error('Stable Desktop compatibility needs review');
}

async function main(action) {
  const rows = JSON.parse(await readFile(dataset, 'utf8'));
  if (action === '--monitor') return monitor(rows);
  if (action === '--inspect') return summary(JSON.stringify(inspectResources(process.argv[3])));
  const pinned = verifyMatrix(rows);
  const content = generate(rows);
  if (action === '--prefetch') return prefetchInstallers(pinned);
  if (action === '--verify') await verifyInstallers(pinned);
  else if (action === '--write') await writeFile(matrix, content);
  else if (action === '--check') assert.equal((await readFile(matrix, 'utf8')).replaceAll('\r\n', '\n'), content, 'Regenerate docs/compatibility.md');
  else throw new Error('Expected --monitor, --inspect, --verify, --write or --check');
  await summary(content);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main(process.argv[2]);
