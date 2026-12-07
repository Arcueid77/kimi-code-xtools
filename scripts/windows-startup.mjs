import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';

const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const name = 'KimiCodeXToolsRemote';
const quote = (value) => `"${value}"`;

export function windowsLoader(base, entry, revision) {
  const loader = join(base, 'run-remote.vbs');
  const command = [process.execPath, entry, base, revision].map(quote).join(' ');
  const script = `\uFEFFSet shell = CreateObject("WScript.Shell")\r\nshell.Run "${command.replaceAll('"', '""')}", 0, False\r\n`;
  return { loader, contents: Buffer.from(script, 'utf16le') };
}

export const windowsStartup = {
  register(loader) {
    execFileSync('reg.exe', ['add', key, '/v', name, '/t', 'REG_SZ', '/d', `wscript.exe ${quote(loader)}`, '/f'],
      { windowsHide: true, stdio: 'ignore' });
  },
  unregister() {
    try { execFileSync('reg.exe', ['delete', key, '/v', name, '/f'], { windowsHide: true, stdio: 'ignore' }); } catch {}
  },
  restart(loader) {
    const child = spawn('wscript.exe', [loader], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  },
};
