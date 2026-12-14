import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSafeMode } from './feature-settings.mjs';
import { offlineCachePath } from './repair-state.mjs';
import { discoverKimi, verifyPortableEntry, windowsPowerShell } from './runtime-platform.mjs';
import { windowsShortcutArguments } from './runtime-shortcuts.mjs';
import { readJson, withProcessLock } from './update-state.mjs';

const launcherScript = fileURLToPath(new URL('./runtime-launcher.mjs', import.meta.url));
const installerMark = 'kimi-code-xtools desktop login (installer)';
const portableMark = 'kimi-code-xtools desktop login (portable)';

async function installedLaunch(renderer) {
  if (typeof renderer !== 'string' || !isAbsolute(renderer) || basename(renderer).toLowerCase() !== 'desktop-dist' ||
      basename(dirname(renderer)).toLowerCase() !== 'resources') return null;
  const { file } = await discoverKimi({ app: dirname(dirname(renderer)), platform: 'win32' });
  return { file, args: '', icon: file };
}

async function portableLaunch({ app, bundle }) {
  if (!isAbsolute(app) || !isAbsolute(bundle)) return null;
  const installation = await discoverKimi({ app, platform: 'win32' });
  await verifyPortableEntry(installation);
  const [entry, actualBundle] = await Promise.all([realpath(launcherScript), realpath(bundle)]);
  if (!(await stat(actualBundle)).isFile()) return null;
  // WScript.Shell reads back at most 1,023 argument characters. Pass the
  // paths directly to Node and leave an existing shortcut intact if too long.
  const args = windowsShortcutArguments([entry, '--login', '--bundle', actualBundle, '--app', installation.file]);
  if (args.length > 1_023) return null;
  return { file: process.execPath, args, icon: installation.file, minimized: true };
}

async function loginShortcut(shell, action, portable, launch) {
  const { stdout } = await shell(`
    $folder = [Environment]::GetFolderPath('Startup', 'DoNotVerify')
    if (!$folder) { throw 'The current-user Startup folder is unavailable.' }
    $path = Join-Path $folder 'Kimi Code XTools.lnk'
    $action = $env:XTOOLS_LOGIN_ACTION
    $mark = $env:XTOOLS_LOGIN_MARK
    $target = $env:XTOOLS_LOGIN_TARGET
    $arguments = [string]$env:XTOOLS_LOGIN_ARGUMENTS
    $shell = New-Object -ComObject WScript.Shell
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    $entry = $null
    if ($item) {
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        [Console]::Write('conflict')
        return
      }
      $entry = $shell.CreateShortcut($path)
      if ($entry.Description -cne $mark -and $entry.Description -cne $env:XTOOLS_LOGIN_OTHER_MARK) {
        [Console]::Write('conflict')
        return
      }
    }
    function Matches-Launch($link) {
      return $link -and $target -and $link.Description -ceq $mark -and
        $link.TargetPath -eq $target -and [string]$link.Arguments -ceq $arguments
    }
    if ($action -eq 'enable') {
      if (!(Matches-Launch $entry)) {
        [IO.Directory]::CreateDirectory($folder) | Out-Null
        $entry = $shell.CreateShortcut($path)
        $entry.TargetPath = $target
        $entry.Arguments = $arguments
        $entry.Description = $mark
        $entry.IconLocation = $env:XTOOLS_LOGIN_ICON + ',0'
        $entry.WindowStyle = [int]$env:XTOOLS_LOGIN_WINDOW
        $entry.Save()
      }
      if (!(Test-Path -LiteralPath $path -PathType Leaf) -or !(Matches-Launch ($shell.CreateShortcut($path)))) {
        throw 'Could not verify the login shortcut.'
      }
      [Console]::Write('on')
    } elseif ($entry -and ($action -eq 'disable' -or
        ($action -eq 'remove-portable' -and $entry.Description -ceq $mark) -or
        ($action -eq 'cleanup' -and (Matches-Launch $entry)))) {
      Remove-Item -LiteralPath $path
      if (Test-Path -LiteralPath $path) { throw 'Could not remove the login shortcut.' }
      [Console]::Write('off')
    } elseif ($entry) {
      if (Matches-Launch $entry) { [Console]::Write('on') }
      else { [Console]::Write('other-target') }
    } elseif ($target -or $action -eq 'disable') {
      [Console]::Write('off')
    } else {
      [Console]::Write('missing-target')
    }
  `, { env: { ...process.env, XTOOLS_LOGIN_ACTION: action, XTOOLS_LOGIN_MARK: portable ? portableMark : installerMark,
    XTOOLS_LOGIN_OTHER_MARK: portable ? installerMark : portableMark, XTOOLS_LOGIN_TARGET: launch?.file ?? '',
    XTOOLS_LOGIN_ARGUMENTS: launch?.args ?? '', XTOOLS_LOGIN_ICON: launch?.icon ?? '',
    XTOOLS_LOGIN_WINDOW: launch?.minimized ? '7' : '1' } });
  const state = stdout.trim();
  if (!['off', 'on', 'other-target', 'missing-target', 'conflict'].includes(state)) throw new Error('startup-unavailable');
  return { state };
}

export function createDesktopStartup({ stateDir, portable = false, launcher, platform = process.platform, shell = windowsPowerShell }) {
  const root = portable ? dirname(dirname(stateDir)) : dirname(stateDir);
  const lock = join(root, 'desktop-startup.pid');
  const supported = platform === 'win32';

  async function launchTarget() {
    if (portable) return launcher ? portableLaunch(launcher) : null;
    const cache = await readJson(offlineCachePath(stateDir));
    return installedLaunch(cache?.app);
  }

  return {
    async status() {
      if (!supported) return { state: 'unsupported' };
      return loginShortcut(shell, 'status', portable, await launchTarget().catch(() => null));
    },
    async setEnabled(enabled) {
      if (!supported) return { state: 'unsupported' };
      const result = await withProcessLock(lock, async () => {
        if (await isSafeMode(stateDir)) return { state: 'unsupported' };
        const launch = enabled ? await launchTarget().catch(() => null) : null;
        if (enabled && !launch) return { state: 'missing-target' };
        return loginShortcut(shell, enabled ? 'enable' : 'disable', portable, launch);
      });
      return result ?? { state: 'busy' };
    },
    async removeInstalled(renderer) {
      if (!supported || portable) return;
      const launch = await installedLaunch(renderer).catch(() => null);
      if (launch && !await withProcessLock(lock, () => loginShortcut(shell, 'cleanup', false, launch))) {
        throw new Error('XTools 开机启动设置正在修改，请重试。');
      }
    },
    async removePortable() {
      if (supported && portable && !await withProcessLock(lock, () => loginShortcut(shell, 'remove-portable', true))) {
        throw new Error('XTools 开机启动设置正在修改，请重试。');
      }
    },
  };
}
