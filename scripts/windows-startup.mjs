import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';

const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const name = canary => canary ? 'KimiCodeXToolsRemoteCanary' : 'KimiCodeXToolsRemote';
const quote = (value) => `"${value}"`;

export function windowsLoader(base, entry, revision) {
  const loader = join(base, 'run-remote.vbs');
  const command = [process.execPath, entry, base, revision].map(quote).join(' ');
  const script = `\uFEFFSet shell = CreateObject("WScript.Shell")\r\nshell.Run "${command.replaceAll('"', '""')}", 0, False\r\n`;
  return { loader, contents: Buffer.from(script, 'utf16le') };
}

export const windowsStartup = {
  register(loader, canary) {
    execFileSync('reg.exe', ['add', key, '/v', name(canary), '/t', 'REG_SZ', '/d', `wscript.exe ${quote(loader)}`, '/f'],
      { windowsHide: true, stdio: 'ignore' });
  },
  unregister(canary) {
    try { execFileSync('reg.exe', ['delete', key, '/v', name(canary), '/f'], { windowsHide: true, stdio: 'ignore' }); } catch {}
  },
  restart(loader) {
    const child = spawn('wscript.exe', [loader], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  },
};
