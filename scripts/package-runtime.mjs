import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { dependencyRoots } from './desktop-bridge-install.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { buildRuntime } from './build-runtime.mjs';
import { windowsNode } from './package-windows.mjs';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const run = promisify(execFile);
export const runtimeNodeVersion = '24.23.0';
const officialArchives = {
  'win32-x64': windowsNode.zipSha256,
  'darwin-x64': '8013a7c72370838f725c1bd38ca6929b80c55feec57a0503b0eae0ed979558b0',
  'darwin-arm64': '4826b81554389e505b393282725544a0dbf3604701d6a1f3701810632200c017',
  'linux-x64': '2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369',
  'linux-arm64': '2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b',
};
const scripts = ['control-host.mjs', 'maintenance-supervisor.mjs', 'cli-import.mjs', 'cli-import-formats.mjs', 'cli-adapters.mjs', 'cli-handoff.mjs', 'feature-settings.mjs', 'native-ui.mjs', 'release-updater.mjs', 'remote-auth.mjs',
  'remote-bridge.mjs', 'repair-state.mjs', 'repair-notice.mjs', 'request-history.mjs', 'runtime-cdp.mjs', 'runtime-launcher.mjs', 'runtime-platform.mjs', 'runtime-shortcuts.mjs',
  'update-state.mjs', 'parallel.mjs', 'parallel-kap.mjs', 'parallel-files.mjs', 'parallel-runner.mjs', 'parallel-review.mjs', 'parallel-remote.mjs',
  'parallel-source.mjs', 'parallel-validation.mjs',
  'workflow-services.mjs', 'session-timing.mjs', 'kimi-config-repair.mjs', 'desktop-startup.mjs'];

const hash = (value) => createHash('sha256').update(value).digest('hex');
const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';

function mtreePath(path) {
  return [...Buffer.from(path)].map((byte) => byte <= 32 || byte >= 127 || byte === 35 || byte === 92
    ? '\\' + byte.toString(8).padStart(3, '0') : String.fromCharCode(byte)).join('');
}

async function portableArchive(work, app, artifact, mac) {
  const lines = ['#mtree'];
  async function walk(path) {
    const directory = join(work, path);
    const escaped = mtreePath(path);
    lines.push('./' + escaped + ' type=dir mode=0755');
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const name = path + '/' + entry.name;
      if (entry.isDirectory()) await walk(name);
      else if (entry.isFile()) {
        const mode = /\/(?:kimi-xtools|Kimi XTools|runtime\/bin\/node)$/.test(name) ? '0755' : '0644';
        const size = (await stat(join(work, name))).size;
        const file = mtreePath(name);
        lines.push('./' + file + ' type=file mode=' + mode + ' size=' + size + ' contents=' + file);
      } else throw new Error('Unexpected archive entry: ' + name);
    }
  }
  await walk(basename(app));
  await writeFile(join(work, 'package.mtree'), lines.join('\n') + '\n');
  await run(tar, [mac ? '-acf' : '-czf', artifact, '@package.mtree'], { cwd: work });
}
const launcher = (relative) => [
  '#!/bin/sh',
  'set -eu',
  'dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)',
  'payload="$dir/' + relative + '"',
  'exec "$payload/runtime/bin/node" "$payload/payload/scripts/runtime-launcher.mjs" --bundle "$payload/runtime/runtime.js" --wrapper "$dir/' +
    (relative === '.' ? 'kimi-xtools' : 'Kimi XTools') + '" "$@"',
  '',
].join('\n');

const windowsLauncher = [
  '@echo off',
  'setlocal',
  'set "NODE_OPTIONS="',
  'set "NODE_PATH="',
  'set "ELECTRON_RUN_AS_NODE="',
  'chcp 65001 > nul',
  '"%~dp0runtime\\bin\\node.exe" "%~dp0payload\\scripts\\runtime-launcher.mjs" --bundle "%~dp0runtime\\runtime.js" --wrapper "%~f0" %*',
  'set "XTOOLS_LAUNCH_EXIT=%ERRORLEVEL%"',
  'if not "%XTOOLS_LAUNCH_EXIT%"=="0" pause',
  'exit /b %XTOOLS_LAUNCH_EXIT%',
  '',
].join('\r\n');

export function launcherVersion(version) {
  const parts = typeof version === 'string' && /^(\d+\.\d+\.\d+)(?:-(beta|canary)\.(\d+))?$/.exec(version);
  if (!parts) throw new Error('Invalid project version.');
  // Keep the full release version in payload/package.json. Only the macOS
  // bundle uses a numeric marketing version and short development or beta suffix.
  const short = parts[1];
  const sequence = Number(parts[3]);
  const suffix = parts[2] === 'canary' ? 'd' : 'b';
  return { short, build: sequence >= 1 && sequence <= 255 ? short + suffix + sequence : short };
}

function plist(version, arch) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '<key>CFBundleName</key><string>Kimi XTools</string>',
    '<key>CFBundleDisplayName</key><string>Kimi XTools</string>',
    '<key>CFBundleExecutable</key><string>Kimi XTools</string>',
    '<key>CFBundleIdentifier</key><string>io.github.arcueid77.kimi-code-xtools</string>',
    '<key>CFBundlePackageType</key><string>APPL</string>',
    '<key>CFBundleShortVersionString</key><string>' + version.short + '</string>',
    '<key>CFBundleVersion</key><string>' + version.build + '</string>',
    '<key>LSArchitecturePriority</key><array><string>' + (arch === 'x64' ? 'x86_64' : 'arm64') + '</string></array>',
    '<key>LSMinimumSystemVersion</key><string>13.0</string>',
    '<key>LSUIElement</key><true/>',
    '</dict></plist>',
    '',
  ].join('\n');
}

export async function packageRuntime({ archive, output, platform = process.platform, arch = process.arch, assembleOnly = false,
  signingIdentity = process.env.XTOOLS_MAC_SIGN_IDENTITY, notaryProfile = process.env.XTOOLS_MAC_NOTARY_PROFILE } = {}) {
  const target = platform + '-' + arch;
  const checksum = officialArchives[target];
  if (!checksum || (!assembleOnly && (platform !== process.platform || arch !== process.arch))) throw new Error('Build on the target platform or use unsigned assembly mode.');
  const windows = platform === 'win32';
  if (windows && assembleOnly) throw new Error('Build the portable launcher on Windows x64.');
  if (assembleOnly && (signingIdentity || notaryProfile)) throw new Error('Sign and notarize on the target macOS platform.');
  if ((signingIdentity || notaryProfile) && platform !== 'darwin') throw new Error('Signing flags apply to the macOS launcher.');
  if (notaryProfile && !signingIdentity) throw new Error('Notarization requires a Developer ID identity.');
  const nodeArchive = await realpath(archive);
  if (hash(await readFile(nodeArchive)) !== checksum) throw new Error('The bundled Node archive did not match its official checksum.');
  const destination = resolve(output);
  await mkdir(destination, { recursive: true });
  const work = await mkdtemp(join(destination, 'runtime-build-'));
  const pkg = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
  const version = launcherVersion(pkg.version);
  const mac = platform === 'darwin';
  const app = join(work, mac ? 'Kimi XTools.app' : 'Kimi XTools');
  const content = mac ? join(app, 'Contents', 'Resources') : app;
  const runtime = join(content, 'runtime');
  const payload = join(content, 'payload');
  const nodeFile = windows ? 'node.exe' : 'bin/node';
  const node = join(runtime, 'bin', windows ? 'node.exe' : 'node');
  await mkdir(join(runtime, 'bin'), { recursive: true });
  await mkdir(join(payload, 'scripts'), { recursive: true });

  const official = 'node-v' + runtimeNodeVersion + '-' + (windows ? 'win-x64' : target);
  await run(tar, ['-xf', nodeArchive, '-C', work, official + '/' + nodeFile, official + '/LICENSE'], { windowsHide: true });
  await cp(join(work, official, nodeFile), node);
  await cp(join(work, official, 'LICENSE'), join(runtime, 'NODE-LICENSE'));
  if (windows && hash(await readFile(node)) !== windowsNode.sha256) throw new Error('Bundled node.exe checksum did not match.');
  if (!assembleOnly) {
    const versionCheck = await run(node, ['--version']);
    if (versionCheck.stdout.trim() !== 'v' + runtimeNodeVersion) throw new Error('Unexpected bundled Node version.');
  }
  await cp(join(project, 'src'), join(payload, 'src'), { recursive: true });
  for (const [name, source] of Object.entries(dependencyRoots())) {
    await cp(source, join(payload, 'node_modules', name), { recursive: true });
  }
  for (const file of scripts) await cp(join(project, 'scripts', file), join(payload, 'scripts', file));
  // A published launcher is bound to one Desktop family, including explicit --app paths.
  pkg.xtoolsDesktopTarget = pkg.version.includes('-canary.') ? 'canary' : 'stable';
  await writeFile(join(payload, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  await cp(join(project, 'LICENSE'), join(content, 'LICENSE'));

  const bundle = join(runtime, 'runtime.js');
  await buildRuntime(bundle);
  const revision = hash(await readFile(bundle)).slice(0, 16);
  if (windows) {
    await writeFile(join(app, 'Launch.cmd'), windowsLauncher);
    await writeFile(join(app, 'START.txt'), [
      '先正常退出 Kimi Code Desktop，再双击 Launch.cmd。便携启动器不修改官方安装目录。',
      '打开左侧搜索下方的 XTools → 概览，查找历史正文、接续 CLI 会话或查看多台主机的待处理项。',
      '在解压目录打开 PowerShell，用 .\\Launch.cmd --status 查看状态，--safe 暂停增强，--enable 恢复。',
      '',
      'Quit Kimi Code Desktop, then open Launch.cmd. The portable launcher leaves the official installation files intact.',
      'Open XTools below Search, then Overview to search history, resume work from a CLI or review pending tasks across hosts.',
      'In PowerShell in this folder, run .\\Launch.cmd --status to check, --safe to pause or --enable to resume.',
      '',
    ].join('\r\n'), 'utf8');
  } else if (mac) {
    const binaries = join(app, 'Contents', 'MacOS');
    await mkdir(binaries);
    await writeFile(join(binaries, 'Kimi XTools'), launcher('../Resources'), { mode: 0o755 });
    await writeFile(join(app, 'Contents', 'Info.plist'), plist(version, arch));
  } else {
    await writeFile(join(app, 'kimi-xtools'), launcher('.'), { mode: 0o755 });
  }
  const verify = await run(assembleOnly ? process.execPath : node,
    [join(payload, 'scripts', 'runtime-launcher.mjs'), '--bundle', bundle, '--verify-package']);
  if (JSON.parse(verify.stdout).revision !== revision) throw new Error('The staged launcher could not read its runtime bundle.');
  if (signingIdentity) {
    const flags = ['--force', '--options', 'runtime', '--timestamp', '--sign', signingIdentity];
    const entitlements = join(work, 'node-entitlements.plist');
    await writeFile(entitlements, '<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>');
    await run('/usr/bin/codesign', [...flags, '--entitlements', entitlements, node]);
    await run('/usr/bin/codesign', [...flags, app]);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    await run(node, ['--version']);
  }

  const artifact = join(destination, 'kimi-code-xtools-dev-' + target + '-' + revision + (mac || windows ? '.zip' : '.tar.gz'));
  if (await stat(artifact).catch(() => null)) throw new Error('Artifact already exists: ' + artifact);
  if (assembleOnly) await portableArchive(work, app, artifact, mac);
  else if (windows) await run(tar, ['-acf', artifact, '-C', work, basename(app)], { windowsHide: true, timeout: 120_000 });
  else if (mac) {
    await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, artifact]);
    if (notaryProfile) {
      const response = await run('xcrun', ['notarytool', 'submit', artifact, '--keychain-profile', notaryProfile, '--wait', '--output-format', 'json']);
      if (JSON.parse(response.stdout).status !== 'Accepted') throw new Error('The notarization service did not accept this launcher.');
      await run('xcrun', ['stapler', 'staple', app]);
      await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, artifact]);
    }
  } else {
    await run(tar, ['-czf', artifact, '-C', work, 'Kimi XTools']);
  }
  return { artifact, app, revision, targetRuntimeExecuted: !assembleOnly, signed: Boolean(signingIdentity), notarized: Boolean(notaryProfile) };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [archive, output = 'dist', flag, target] = process.argv.slice(2);
    if (!archive || (flag && (flag !== '--assemble-target' || !officialArchives[target]))) {
      throw new Error('Usage: npm run runtime:package -- <official Node archive> [output directory] [--assemble-target darwin-arm64]');
    }
    const [platform, arch] = target ? target.split('-') : [process.platform, process.arch];
    console.log(JSON.stringify(await packageRuntime({ archive, output, platform, arch, assembleOnly: Boolean(target) })));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
