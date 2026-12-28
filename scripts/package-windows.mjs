import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { releaseChannel } from './release-updater.mjs';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const repository = 'Arcueid77/kimi-code-xtools';
const remote = `https://github.com/${repository}.git`;
const node = {
  version: '24.23.0',
  zipSha256: '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772',
  sha256: '1a86b01b32f129527aaf4226c334a8f75a0d318fd021c9f05112f3b8bac08c25',
};
export { node as windowsNode };

const launchers = { 'Install.cmd': 'install', 'Repair.cmd': 'repair', 'Uninstall.cmd': 'uninstall' };
const launcher = (action) => [
  '@echo off',
  'setlocal',
  'set "NODE_OPTIONS="',
  'set "NODE_PATH="',
  'set "npm_execpath="',
  'chcp 65001 > nul',
  `"%~dp0runtime\\node.exe" "%~dp0setup.mjs" ${action} %*`,
  'set "XTOOLS_INSTALL_EXIT=%ERRORLEVEL%"',
  'if "%~1"=="" pause',
  'exit /b %XTOOLS_INSTALL_EXIT%',
  '',
].join('\r\n');

export async function buildWindowsPackage({ tag, archive, destination, commit, release, sourceArchive }) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Build the archive on Windows x64.');
  const sha256 = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');
  const runtimeZip = await realpath(archive);
  if (await sha256(runtimeZip) !== node.zipSha256) throw new Error('Node.js archive checksum did not match the official release.');
  if (!releaseChannel(tag) || !/^[a-f0-9]{40}$/.test(commit) ||
      Boolean(release.prerelease) !== (releaseChannel(tag) !== 'stable') || release.tag_name !== tag ||
      !Number.isSafeInteger(release.id) || release.id < 1 ||
      (!release.draft && !Number.isFinite(Date.parse(release.published_at)))) {
    throw new Error('The Release metadata does not match the build.');
  }

  const output = resolve(destination);
  await mkdir(output, { recursive: true });
  const name = `kimi-code-xtools-${tag}-windows-x64.zip`;
  const target = join(output, name);
  const existing = await stat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing) throw new Error(`Archive already exists: ${target}`);

  const work = await mkdtemp(join(output, 'xtools-package-'));
  const folder = join(work, 'bundle');
  const payload = join(folder, 'payload');
  const runtime = join(folder, 'runtime');
  await mkdir(payload, { recursive: true });
  await Promise.all([
    execute('tar.exe', ['-xf', resolve(sourceArchive), '-C', payload], { windowsHide: true }),
    execute('tar.exe', ['-xf', runtimeZip, '-C', work], { windowsHide: true }),
  ]);

  const project = JSON.parse(await readFile(join(payload, 'package.json'), 'utf8'));
  if (`v${project.version}` !== tag || project.name !== 'kimi-code-xtools' || project.xtoolsReleaseProtocol !== 1) {
    throw new Error('The release tag does not match the installer package.');
  }
  const official = join(work, `node-v${node.version}-win-x64`);
  await mkdir(runtime, { recursive: true });
  for (const file of ['node.exe', 'LICENSE']) await copyFile(join(official, file), join(runtime, file));
  const executable = join(runtime, 'node.exe');
  if (await sha256(executable) !== node.sha256) throw new Error('Bundled node.exe does not match the published checksum.');
  await execute(executable, [join(official, 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'],
    { cwd: payload, windowsHide: true, timeout: 180_000 });

  await copyFile(join(payload, 'scripts', 'windows-package-setup.mjs'), join(folder, 'setup.mjs'));
  await Promise.all(Object.entries(launchers).map(([name, action]) => writeFile(join(folder, name), launcher(action), { flag: 'wx' })));
  await writeFile(join(folder, 'INSTALL.txt'), `XTools ${tag} · Windows x64\r\n\r\n` +
    '将 ZIP 完整解压，然后双击 Install.cmd。安装完成后重开 Kimi Code Desktop。\r\n' +
    '在左侧搜索下方打开 XTools → 概览，可查找历史正文、接续 CLI 会话或查看多台主机的待处理项。\r\n' +
    '在解压目录打开 PowerShell，用 .\\Install.cmd --status 查看状态，--safe on 暂停，--safe off 恢复。\r\n' +
    '原生远程终端需要兼容客户端和远控功能。运行 .\\Install.cmd --terminal on 或 off 后重开客户端。\r\n' +
    '入口丢失时运行 Repair.cmd。恢复官方入口并关闭 XTools 后台时运行 Uninstall.cmd。\r\n' +
    'Kimi Code Desktop 装在自定义目录时，在终端运行 Install.cmd --app "安装目录"。\r\n\r\n' +
    'Extract the entire ZIP and run Install.cmd. Reopen Kimi Code Desktop after installation.\r\n' +
    'Open XTools below Search, then Overview to search history, resume work from a CLI or review pending tasks across hosts.\r\n' +
    'In PowerShell in this folder, run .\\Install.cmd --status to check, --safe on to pause or --safe off to resume.\r\n' +
    'Native remote terminals require compatible Desktop and remote features. Run .\\Install.cmd --terminal on or off and reopen Desktop.\r\n' +
    'Run Repair.cmd to restore XTools or Uninstall.cmd to restore the original Desktop entry and stop the helper.\r\n' +
    'For a custom Desktop installation, run Install.cmd --app "installation directory" from a terminal.\r\n', { flag: 'wx' });
  await writeFile(join(folder, 'release.json'), JSON.stringify({
    repository, remote, commit, node: { version: node.version, sha256: node.sha256 },
    release: { id: String(release.id), tag, publishedAt: release.published_at ?? null },
  }, null, 2) + '\n', { flag: 'wx' });

  await execute('tar.exe', ['-a', '-cf', target, '-C', folder, ...Object.keys(launchers), 'INSTALL.txt', 'setup.mjs', 'release.json', 'payload', 'runtime'],
    { windowsHide: true, timeout: 120_000 });
  return { archive: target, bytes: (await stat(target)).size, sha256: await sha256(target), commit };
}

async function main() {
  const [tag, archive, destination, releaseId, ...extra] = process.argv.slice(2);
  if (!releaseChannel(tag) || !archive || !destination || (releaseId && !/^\d+$/.test(releaseId)) || extra.length) {
    throw new Error('Usage: node scripts/package-windows.mjs <tag> <official Node.js ZIP> <output> [Release ID]');
  }
  const ref = `refs/tags/${tag}`;
  const releasePath = releaseId ? releaseId : `tags/${tag}`;
  const [{ stdout: hash }, { stdout: github }, { stdout: refs }] = await Promise.all([
    execute('git', ['rev-parse', `${ref}^{commit}`], { cwd: root, windowsHide: true }),
    execute('gh', ['api', `repos/${repository}/releases/${releasePath}`], { cwd: root, windowsHide: true }),
    execute('git', ['ls-remote', remote, ref, `${ref}^{}`], { cwd: root, windowsHide: true }),
  ]);
  const commit = hash.trim();
  const remoteRefs = new Map(refs.trim().split(/\r?\n/).filter(Boolean).map((line) => line.split('\t').reverse()));
  if ((remoteRefs.get(`${ref}^{}`) ?? remoteRefs.get(ref)) !== commit) throw new Error('Remote tag does not match the local tag.');
  const release = JSON.parse(github);
  const output = resolve(destination);
  await mkdir(output, { recursive: true });
  const workspace = await mkdtemp(join(output, 'xtools-source-'));
  const sourceArchive = join(workspace, 'payload.zip');
  await execute('git', ['archive', '--format=zip', `--output=${sourceArchive}`, commit, '--',
    'src', 'scripts', 'package.json', 'package-lock.json', 'LICENSE'], { cwd: root, windowsHide: true });
  console.log(JSON.stringify(await buildWindowsPackage({ tag, archive, destination: output, commit, release, sourceArchive })));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await main(); }
  catch (error) {
    console.error(error.message);
    if (error.stderr) console.error(error.stderr.trim());
    process.exitCode = 1;
  }
}
