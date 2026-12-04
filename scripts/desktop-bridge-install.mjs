import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const name = 'KimiCodeXToolsRemote';

export function isWindowsDesktop(renderer) {
  return process.platform === 'win32' && existsSync(join(dirname(dirname(renderer)), 'Kimi Code.exe'));
}

function profileDirectory() { return join(homedir(), '.kimi-code-xtools', 'remote'); }

async function getEndpoint() {
  try {
    const info = JSON.parse(await readFile(join(profileDirectory(), 'endpoint.json'), 'utf8'));
    if (info?.version !== 1 || !Number.isInteger(info.port) || info.port < 1 || info.port > 65535 ||
        typeof info.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(info.secret)) return null;
    return info;
  } catch { return null; }
}

function control(endpoint, path, method = 'GET') {
  return fetch(`http://127.0.0.1:${endpoint.port}${path}`, {
    method, signal: AbortSignal.timeout(1_200), redirect: 'error',
    headers: { origin: 'app://renderer', authorization: `Bearer ${endpoint.secret}` },
  });
}

export async function bridgeReady() {
  const endpoint = await getEndpoint();
  return Boolean(endpoint && (await control(endpoint, '/health').catch(() => null))?.ok);
}

function getWs() {
  const require = createRequire(import.meta.url);
  try {
    return dirname(require.resolve('ws/package.json'));
  } catch {
    const npm = process.env.npm_execpath;
    if (!npm || !existsSync(npm)) throw new Error('请从源码目录运行 npm ci，再安装 XTools。');
    execFileSync(process.execPath, [npm, 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: project, stdio: 'inherit', windowsHide: true,
    });
    return dirname(require.resolve('ws/package.json'));
  }
}

function quote(command) { return `"${command}"`; }

export async function installBridge() {
  const base = profileDirectory();
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (realpathSync(base) !== base) throw new Error('XTools 后台目录指向其他位置。');
  const ws = getWs();
  const scripts = ['remote-auth.mjs', 'remote-bridge.mjs'];
  const modules = scripts.map((name) => readFileSync(join(project, 'scripts', name)));
  const revision = createHash('sha256').update(Buffer.concat([...modules, readFileSync(join(ws, 'package.json'))])).digest('hex').slice(0, 16);
  const deployment = join(base, 'versions', revision);
  mkdirSync(join(deployment, 'node_modules', 'ws'), { recursive: true, mode: 0o700 });
  if (!realpathSync(deployment).startsWith(base + '\\')) throw new Error('XTools 后台版本路径无效。');
  for (const [index, name] of scripts.entries()) writeFileSync(join(deployment, name), modules[index], { mode: 0o600 });
  cpSync(ws, join(deployment, 'node_modules', 'ws'), { recursive: true });

  const entry = join(deployment, 'remote-bridge.mjs');
  const loader = join(base, 'run-remote.vbs');
  const command = `${quote(process.execPath)} ${quote(entry)}`;
  writeFileSync(loader, `Set shell = CreateObject("WScript.Shell")\r\nshell.Run "${command.replaceAll('"', '""')}", 0, False\r\n`, { mode: 0o600 });
  execFileSync('reg.exe', ['add', key, '/v', name, '/t', 'REG_SZ', '/d', `wscript.exe ${quote(loader)}`, '/f'], { windowsHide: true, stdio: 'ignore' });

  const prior = await getEndpoint();
  if (prior) {
    await control(prior, '/shutdown', 'POST').catch(() => {});
    for (let tries = 0; tries < 20 && (await getEndpoint())?.secret === prior.secret; tries += 1) await delay(100);
  }
  const child = spawn(process.execPath, [entry], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  for (let tries = 0; tries < 25; tries += 1) {
    const endpoint = await getEndpoint();
    if (endpoint && (await control(endpoint, '/health').catch(() => null))?.ok) return;
    await delay(100);
  }
  throw new Error('XTools 已加载入口，但远控后台未能启动。');
}

export async function uninstallBridge() {
  try { execFileSync('reg.exe', ['delete', key, '/v', name, '/f'], { windowsHide: true, stdio: 'ignore' }); } catch {}
  const endpoint = await getEndpoint();
  if (endpoint) await control(endpoint, '/shutdown', 'POST').catch(() => {});
}
