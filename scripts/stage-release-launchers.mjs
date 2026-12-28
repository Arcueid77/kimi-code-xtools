import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { releaseChannel } from './release-updater.mjs';

const run = promisify(execFile);
const launchers = [
  { target: 'win32-x64', name: 'windows-x64-portable.zip', label: 'Windows x64 portable' },
  { target: 'darwin-arm64', name: 'macos-arm64.zip', label: 'macOS Apple Silicon' },
  { target: 'darwin-x64', name: 'macos-x64.zip', label: 'macOS Intel' },
  { target: 'linux-x64', name: 'linux-x64.tar.gz', label: 'Linux x64' },
  { target: 'linux-arm64', name: 'linux-arm64.tar.gz', label: 'Linux ARM64' },
];

async function archiveEntry(archive, entry) {
  const tar = process.platform === 'win32' ? 'tar.exe' : 'tar';
  const unzip = process.platform === 'linux' && archive.endsWith('.zip');
  const { stdout } = await run(unzip ? 'unzip' : tar, [unzip ? '-p' : '-xOf', archive, entry], {
    encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, windowsHide: true,
  });
  return stdout;
}

async function verify(archive, root, version) {
  const [metadata, bundle] = await Promise.all([
    archiveEntry(archive, root + '/payload/package.json'),
    archiveEntry(archive, root + '/runtime/runtime.js'),
  ]);
  const pkg = JSON.parse(metadata.toString('utf8'));
  if (pkg.name !== 'kimi-code-xtools' || pkg.version !== version || !bundle.length ||
      pkg.xtoolsDesktopTarget !== (version.includes('-canary.') ? 'canary' : 'stable')) {
    throw new Error('Launcher package does not match v' + version + ': ' + archive);
  }
  return createHash('sha256').update(bundle).digest('hex');
}

async function stageLaunchers(tag, builds, output) {
  if (!releaseChannel(tag) || !builds || !output) throw new Error('Expected a release tag, artifact directory, and staging directory.');
  await mkdir(output, { recursive: true });
  const verified = [];
  for (const launcher of launchers) {
    const directory = join(builds, 'kimi-xtools-' + launcher.target + '-development');
    const files = await readdir(directory);
    const [file] = files;
    const mac = launcher.target.startsWith('darwin-');
    const prefix = 'kimi-code-xtools-dev-' + launcher.target + '-';
    const suffix = launcher.name.endsWith('.zip') ? '.zip' : '.tar.gz';
    const revision = file?.slice(prefix.length, -suffix.length);
    if (files.length !== 1 || !file.startsWith(prefix) || !file.endsWith(suffix) || !/^[a-f0-9]{16}$/.test(revision)) {
      throw new Error('Expected one launcher build for ' + launcher.target);
    }
    const root = mac ? 'Kimi XTools.app/Contents/Resources' : 'Kimi XTools';
    const archive = resolve(directory, file);
    const digest = await verify(archive, root, tag.slice(1));
    if (!digest.startsWith(revision)) throw new Error('Launcher bundle did not match its build revision: ' + file);
    if (launcher.target === 'win32-x64') {
      const launch = (await archiveEntry(archive, root + '/Launch.cmd')).toString('utf8');
      if (!launch.includes('runtime\\bin\\node.exe') || !launch.includes('runtime-launcher.mjs')) {
        throw new Error('Windows portable archive is missing its launcher command.');
      }
    }
    const name = 'kimi-code-xtools-' + tag + '-' + launcher.name;
    const path = resolve(output, name);
    const existing = await stat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing) {
      if (await verify(path, root, tag.slice(1)) !== digest) throw new Error('Existing asset does not match this build: ' + name);
    } else {
      await copyFile(archive, path, constants.COPYFILE_EXCL);
    }
    verified.push({ name, path, label: launcher.label });
  }
  return verified;
}

try {
  console.log(JSON.stringify(await stageLaunchers(...process.argv.slice(2))));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
