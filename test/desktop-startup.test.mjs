import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { startControlHost } from '../scripts/control-host.mjs';
import { createDesktopStartup, repairShortcut } from '../scripts/desktop-startup.mjs';
import { setSafeMode } from '../scripts/feature-settings.mjs';
import { cacheSource, offlineCachePath } from '../scripts/repair-state.mjs';
import { windowsPowerShell } from '../scripts/runtime-platform.mjs';
import { writeJson } from '../scripts/update-state.mjs';
import { canaryBuild } from '../src/compatibility.mjs';

const client = canaryBuild ? 'Kimi Code Canary' : 'Kimi Code';

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(join(parent, 'xtools-desktop-startup-'));
  t.after(async () => { if (dirname(root) === parent && await realpath(root) === root) await rm(root, { recursive: true }); });
  const directory = join(root, "自定义 & App's % location");
  const app = join(directory, client + '.exe');
  const renderer = join(directory, 'resources', 'desktop-dist');
  const stateDir = join(root, ...(canaryBuild ? ['canary'] : []), 'remote');
  await mkdir(renderer, { recursive: true });
  await mkdir(dirname(offlineCachePath(stateDir)), { recursive: true });
  await writeFile(app, 'fixture', { mode: 0o755 });
  await writeFile(join(renderer, 'index.html'), '<title>' + client + '</title><script type="module" src="/assets/main-Fixture.js"></script>');
  await writeJson(offlineCachePath(stateDir), { app: renderer });
  return { root, app, renderer, stateDir };
}

test('desktop login startup requires a local renderer and a boolean choice, and is blocked in safe mode', async (t) => {
  const { stateDir, app } = await fixture(t);
  const operations = [];
  const shell = async (_script, { env }) => {
    operations.push(env.XTOOLS_LOGIN_ACTION);
    if (env.XTOOLS_LOGIN_ACTION !== 'disable') assert.equal(env.XTOOLS_LOGIN_TARGET, app);
    return { stdout: env.XTOOLS_LOGIN_ACTION === 'enable' ? 'on' : 'off' };
  };
  const host = await startControlHost({ stateDir, monitorUpdates: false, startupOptions: { platform: 'win32', shell } });
  t.after(() => host.close());
  const url = `http://127.0.0.1:${host.endpoint.port}/desktop-startup`;
  const headers = { origin: 'app://renderer', authorization: 'Bearer ' + host.endpoint.secret };
  const set = (body, auth = headers) => fetch(url, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  assert.equal((await set({ enabled: true }, { ...headers, origin: 'https://example.test' })).status, 403);
  assert.equal((await set({ enabled: true }, { origin: headers.origin })).status, 401);
  assert.equal((await set({ enabled: true, target: app })).status, 400);
  assert.equal((await set({ enabled: 'true' })).status, 400);
  assert.deepEqual(operations, []);
  assert.deepEqual(await (await fetch(url, { headers })).json(), { state: 'off' });
  assert.deepEqual(await (await set({ enabled: true })).json(), { state: 'on' });
  assert.deepEqual(await (await set({ enabled: false })).json(), { state: 'off' });
  await setSafeMode(stateDir, true);
  assert.deepEqual(await (await set({ enabled: true })).json(), { safe: true });
  assert.deepEqual(operations, ['status', 'enable', 'disable']);
});

test('unsupported systems leave startup untouched', async (t) => {
  const { stateDir } = await fixture(t);
  for (const platform of ['darwin', 'linux']) {
    const startup = createDesktopStartup({ stateDir, platform, shell: assert.fail });
    assert.deepEqual(await startup.status(), { state: 'unsupported' });
    assert.deepEqual(await startup.setEnabled(true), { state: 'unsupported' });
  }
});

test('Windows Start menu repair shortcut survives a replaced renderer and respects unrelated links', {
  skip: process.platform !== 'win32',
}, async t => {
  const { root, stateDir, renderer } = await fixture(t);
  const folder = join(root, 'isolated Programs');
  const shell = (script, { env }) => {
    const location = "[Environment]::GetFolderPath('Programs', 'DoNotVerify')";
    assert.ok(script.includes(location));
    if (env.XTOOLS_LOGIN_ACTION === 'enable') {
      assert.equal(env.XTOOLS_LOGIN_TARGET, process.execPath);
      assert.ok(env.XTOOLS_LOGIN_ARGUMENTS.includes(cacheSource(stateDir, cache.id)));
      assert.ok(env.XTOOLS_LOGIN_ARGUMENTS.includes('repair-manual'));
      assert.equal(env.XTOOLS_LOGIN_ARGUMENTS.includes(renderer), false);
    }
    return windowsPowerShell(script.replace(location, '$env:XTOOLS_FIXTURE_PROGRAMS'),
      { env: { ...env, XTOOLS_FIXTURE_PROGRAMS: folder } });
  };
  const cache = { id: 'a'.repeat(16), app: renderer };
  const install = async () => {
    const directory = join(cacheSource(stateDir, cache.id), 'scripts');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'release-updater.mjs'), '// fixture');
    assert.equal((await repairShortcut(stateDir, cache, { shell })).state, 'on');
  };
  await install();
  await writeFile(join(renderer, 'index.html'), '');
  cache.id = 'b'.repeat(16);
  await install();
  const entries = await readdir(folder);
  assert.equal(entries.length, 1);
  assert.match(entries[0], canaryBuild ? /XTools Canary\.lnk$/ : /XTools\.lnk$/);
  assert.equal((await repairShortcut(stateDir, null, { shell })).state, 'off');
  assert.deepEqual(await readdir(folder), []);
  const path = join(folder, entries[0]);
  await writeFile(path, 'unrelated');
  assert.equal((await repairShortcut(stateDir, cache, { shell })).state, 'conflict');
  assert.equal((await repairShortcut(stateDir, null, { shell })).state, 'conflict');
  assert.equal(await readFile(path, 'utf8'), 'unrelated');
});

test('Windows startup creates and verifies one owned shortcut for the installed app or portable launcher', {
  skip: process.platform !== 'win32',
}, async (t) => {
  const { root, app, renderer, stateDir } = await fixture(t);
  const folder = join(root, 'isolated Startup');
  const link = join(folder, client + ' XTools.lnk');
  const unrelated = join(folder, 'Other App.lnk');
  const shell = (script, { env }) => windowsPowerShell(
    script.replace("[Environment]::GetFolderPath('Startup', 'DoNotVerify')", '$env:XTOOLS_FIXTURE_STARTUP'),
    { env: { ...env, XTOOLS_FIXTURE_STARTUP: folder } },
  );
  const installed = createDesktopStartup({ stateDir, shell });
  const createLink = (mark) => windowsPowerShell(`
    $entry = (New-Object -ComObject WScript.Shell).CreateShortcut($env:XTOOLS_FIXTURE_LINK)
    $entry.TargetPath = $env:ComSpec
    $entry.Description = $env:XTOOLS_FIXTURE_DESCRIPTION
    $entry.Save()
  `, { env: { ...process.env, XTOOLS_FIXTURE_LINK: link, XTOOLS_FIXTURE_DESCRIPTION: mark } });
  const inspect = async () => JSON.parse((await windowsPowerShell(`
    $folder = (New-Object -ComObject Shell.Application).NameSpace([IO.Path]::GetDirectoryName($env:XTOOLS_FIXTURE_LINK))
    $entry = $folder.ParseName([IO.Path]::GetFileName($env:XTOOLS_FIXTURE_LINK)).GetLink
    @{ target=$entry.Path; window=$entry.ShowCommand } | ConvertTo-Json -Compress
  `, { env: { ...process.env, XTOOLS_FIXTURE_LINK: link } })).stdout);
  await mkdir(folder);
  await writeFile(unrelated, 'unrelated');
  await writeFile(link, 'unreadable shortcut');
  assert.deepEqual(await installed.setEnabled(true), { state: 'conflict' });
  assert.equal(await readFile(link, 'utf8'), 'unreadable shortcut');
  await rm(link);
  await createLink('another owner');
  const existing = await readFile(link);
  assert.deepEqual(await installed.setEnabled(true), { state: 'conflict' });
  assert.deepEqual(await installed.setEnabled(false), { state: 'conflict' });
  assert.deepEqual(await readFile(link), existing);
  await rm(link);

  assert.deepEqual(await installed.status(), { state: 'off' });
  assert.deepEqual(await installed.setEnabled(true), { state: 'on' });
  assert.deepEqual(await inspect(), { target: app, window: 1 });
  assert.deepEqual(await installed.setEnabled(true), { state: 'on' });
  assert.deepEqual(await createDesktopStartup({ stateDir, shell }).status(), { state: 'on' });

  // This path made the previous encoded command exceed WScript's readback limit.
  const bundle = join(root, 'long portable path '.repeat(5) + '目录', 'current bundle.js');
  await mkdir(dirname(bundle));
  await writeFile(bundle, '');
  const portable = createDesktopStartup({ stateDir: join(dirname(stateDir), 'portable', 'remote'), portable: true, launcher: { app, bundle }, shell });
  assert.deepEqual(await portable.status(), { state: 'other-target' });
  assert.deepEqual(await portable.setEnabled(true), { state: 'on' });
  const launched = await inspect();
  assert.equal(launched.target.toLowerCase(), process.execPath.toLowerCase());
  assert.equal(launched.window, 7);
  const launcher = fileURLToPath(new URL('../scripts/runtime-launcher.mjs', import.meta.url));
  const inspectTarget = target => promisify(execFile)(process.execPath, [launcher, '--inspect', '--app', target],
    { windowsHide: true, timeout: 10_000 });
  assert.equal(JSON.parse((await inspectTarget(app)).stdout).file, app);
  const other = join(dirname(app), canaryBuild ? 'Kimi Code.exe' : 'Kimi Code Canary.exe');
  await writeFile(other, 'fixture');
  await assert.rejects(inspectTarget(other), /Kimi Code/);
  await rm(other);
  // Shell.Application truncates long arguments. Check the complete Unicode
  // string in the file as well as the launcher's own readback.
  const args = `"${launcher}" "--login" "--bundle" "${bundle}" "--app" "${app}"`;
  assert.ok(args.length > 260 && args.length <= 1_023);
  assert.ok((await readFile(link)).includes(Buffer.from(args, 'utf16le')));
  assert.deepEqual(await portable.status(), { state: 'on' });

  // Exercise the handoff with a temporary user profile. The launcher prepares
  // its directory before checking the safety marker and never starts Desktop.
  const user = join(root, 'login user');
  const portableRoot = join(user, '.kimi-code-xtools', ...(canaryBuild ? ['canary'] : []), 'portable');
  await mkdir(portableRoot, { recursive: true });
  await writeFile(join(portableRoot, 'disabled'), 'safe');
  await promisify(execFile)(launched.target, [launcher, '--login', '--bundle', bundle, '--app', app], {
    env: { ...process.env, USERPROFILE: user }, windowsHide: true, timeout: 10_000,
  });
  for (let i = 0; i < 100 && !(await readdir(portableRoot)).includes('remote'); i++) await delay(50);
  assert.deepEqual(await readdir(join(portableRoot, 'remote')), []);

  await installed.removeInstalled(renderer);
  assert.deepEqual(await portable.status(), { state: 'on' });
  await portable.removePortable();
  assert.deepEqual(await installed.status(), { state: 'off' });
  assert.deepEqual(await installed.setEnabled(true), { state: 'on' });
  await portable.removePortable();
  assert.deepEqual(await installed.status(), { state: 'on' });
  await installed.removeInstalled(renderer);
  assert.deepEqual(await readdir(folder), ['Other App.lnk']);
  assert.equal(await readFile(unrelated, 'utf8'), 'unrelated');
});
