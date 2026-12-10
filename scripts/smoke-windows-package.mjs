import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(import.meta.url);
const original = '<title>Kimi Code</title><script type="module" src="/assets/main-fixture.js"></script>';

async function exercise(bundle, app) {
  const from = (file) => import(pathToFileURL(join(bundle, 'payload', 'scripts', file)).href);
  const [{ installPackage, removePackage }, { profileDirectory }, { inspectDesktop }, { probeRepair },
    { liveBridge, bridgeRequest }, { checkForRelease }, { liveSupervisor, stopSupervisor }] =
    await Promise.all([import(pathToFileURL(join(bundle, 'setup.mjs')).href), from('desktop-bridge-install.mjs'), from('desktop.mjs'),
      from('repair-state.mjs'), from('update-state.mjs'), from('release-updater.mjs'), from('maintenance-supervisor.mjs')]);
  const manifest = JSON.parse(await readFile(join(bundle, 'release.json'), 'utf8'));
  const base = profileDirectory();
  assert.equal(dirname(base), join(process.env.USERPROFILE, '.kimi-code-xtools'));
  const index = join(app, 'resources', 'desktop-dist', 'index.html');
  const registrations = new Set();
  const startup = {
    register(loader) { registrations.add(loader); },
    unregister() { registrations.clear(); },
  };
  try {
    const installed = await installPackage(app, { base, startup });
    assert.equal(inspectDesktop(app).releaseId, manifest.release.id);
    assert.equal((await probeRepair(base)).phase, 'healthy');
    assert.equal((await checkForRelease(base, { lookup: async () => manifest.release, force: true })).phase, 'current');
    const helper = await liveBridge(base);
    assert.equal(helper?.health.build, installed.bridgeBuild);
    assert.equal((await liveSupervisor(base))?.build, installed.bridgeBuild);
    assert.ok((await readFile([...registrations][0], 'utf16le')).includes(process.execPath));

    await writeFile(index, original);
    await installPackage(undefined, { base, startup, repair: true });
    assert.equal(inspectDesktop(app).revision, installed.revision);
    assert.equal((await liveBridge(base)).endpoint.pid, helper.endpoint.pid);

    await removePackage(undefined, { base, startup });
    assert.equal(await readFile(index, 'utf8'), original);
    assert.equal(await liveBridge(base), null);
    assert.equal(await liveSupervisor(base), null);
    assert.equal(registrations.size, 0);
  } finally {
    const supervisor = await liveSupervisor(base);
    if (supervisor) await stopSupervisor(base, supervisor);
    const helper = await liveBridge(base);
    if (helper) await bridgeRequest(helper.endpoint, '/shutdown', 'POST').catch(() => {});
    for (let attempt = 0; helper && attempt < 20; attempt++) {
      try { process.kill(helper.endpoint.pid, 0); } catch { break; }
      await delay(100);
    }
  }
}

async function smoke(archive) {
  const parent = await realpath(tmpdir());
  const folder = await mkdtemp(join(parent, 'xtools-package-test-'));
  try {
    const bundle = join(folder, 'installer');
    const user = join(folder, 'test-user');
    const app = join(folder, 'Kimi Code');
    const renderer = join(app, 'resources', 'desktop-dist');
    const assets = join(renderer, 'assets');
    await Promise.all([bundle, user, assets].map((directory) => mkdir(directory, { recursive: true })));
    await run('tar.exe', ['-xf', resolve(archive), '-C', bundle], { windowsHide: true });
    for (const [name, action] of [['Install.cmd', 'install'], ['Repair.cmd', 'repair'], ['Uninstall.cmd', 'uninstall']]) {
      assert.ok((await readFile(join(bundle, name), 'utf8')).includes(`setup.mjs" ${action}`));
    }
    await writeFile(join(renderer, 'index.html'), original);
    await writeFile(join(assets, 'main-fixture.js'), 'export {};');
    await writeFile(join(app, 'Kimi Code.exe'), 'fixture');
    const env = { ...process.env, USERPROFILE: user, APPDATA: join(user, 'AppData', 'Roaming'),
      LOCALAPPDATA: join(user, 'AppData', 'Local') };
    const bundled = join(bundle, 'runtime', 'node.exe');
    const { stdout } = await run(bundled, [script, '--prepare', bundle], { env, windowsHide: true });
    const stable = stdout.trim();
    assert.ok(stable.startsWith(join(user, '.kimi-code-xtools', 'runtime')));
    await run(stable, [script, '--exercise', bundle, app], { env, windowsHide: true, timeout: 90_000 });
    console.log('Windows package smoke passed: install, repair, uninstall, and same-release update detection.');
  } finally {
    if (await realpath(folder).catch(() => null) === folder && dirname(folder) === parent) {
      await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

try {
  const [mode, bundle, app] = process.argv.slice(2);
  if (mode === '--prepare') {
    const { prepareRuntime } = await import(pathToFileURL(join(bundle, 'setup.mjs')).href);
    console.log(await prepareRuntime());
  } else if (mode === '--exercise') await exercise(bundle, app);
  else if (mode && process.platform === 'win32') await smoke(mode);
  else throw new Error('Usage: node scripts/smoke-windows-package.mjs <Windows installer ZIP>');
} catch (error) {
  console.error(error.stderr || error.stack || error.message);
  process.exitCode = 1;
}
