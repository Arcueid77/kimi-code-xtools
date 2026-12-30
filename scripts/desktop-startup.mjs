import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSafeMode } from './feature-settings.mjs';
import { cacheSource, offlineCachePath } from './repair-state.mjs';
import { discoverKimi, verifyPortableEntry, windowsPowerShell } from './runtime-platform.mjs';
import { windowsShortcutArguments } from './runtime-shortcuts.mjs';
import { isCanaryProfile, readJson, withProcessLock } from './update-state.mjs';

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
  // Keep the arguments readable by WScript.Shell as well as the Windows shell.
  const args = windowsShortcutArguments([entry, '--login', '--bundle', actualBundle, '--app', installation.file]);
  if (args.length > 1_023) return null;
  return { file: process.execPath, args, icon: installation.file, minimized: true };
}

// WScript.Shell can reject paths outside the machine's ANSI code page.
// Use the Unicode shell link interface, without resolving or launching a target.
const shellLink = `
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

[ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellLinkW {
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr data, int flags);
    void GetIDList(out IntPtr id);
    void SetIDList(IntPtr id);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(out short key);
    void SetHotkey(short key);
    void GetShowCmd(out int cmd);
    void SetShowCmd(int cmd);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, int reserved);
    void Resolve(IntPtr window, int flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
}

public class LoginLink {
    public string TargetPath, Arguments, Description;
    static IShellLinkW Create() {
        return (IShellLinkW)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
    }
    public static LoginLink Read(string path) {
        var link = Create();
        ((IPersistFile)link).Load(path, 0);
        var target = new StringBuilder(32768);
        var args = new StringBuilder(32768);
        var mark = new StringBuilder(1024);
        link.GetPath(target, target.Capacity, IntPtr.Zero, 4); // SLGP_RAWPATH
        link.GetArguments(args, args.Capacity);
        link.GetDescription(mark, mark.Capacity);
        return new LoginLink { TargetPath = target.ToString(), Arguments = args.ToString(), Description = mark.ToString() };
    }
    public static void Write(string path, string target, string args, string mark, string icon, int window) {
        var link = Create();
        link.SetPath(target);
        link.SetArguments(args);
        link.SetDescription(mark);
        link.SetIconLocation(icon, 0);
        link.SetShowCmd(window);
        ((IPersistFile)link).Save(path, true);
    }
}
'@
`;

async function windowsLink(shell, action, portable, launch, canary, repair = false) {
  const label = canary ? 'XTools Canary' : 'XTools';
  const repairMark = 'kimi-code-xtools repair ' + (canary ? 'canary' : 'stable');
  const { stdout } = await shell(`
    $folder = [Environment]::GetFolderPath('${repair ? 'Programs' : 'Startup'}', 'DoNotVerify')
    if (!$folder) { throw 'The current-user shortcut folder is unavailable.' }
    $path = Join-Path $folder $env:XTOOLS_LOGIN_NAME
    if ($env:XTOOLS_REPAIR_ZH) {
      $zh = Join-Path $folder $env:XTOOLS_REPAIR_ZH
      if ((Test-Path -LiteralPath $zh) -or
          ((Get-UICulture).TwoLetterISOLanguageName -eq 'zh' -and !(Test-Path -LiteralPath $path))) {
        $path = $zh
      }
    }
    $action = $env:XTOOLS_LOGIN_ACTION
    $mark = $env:XTOOLS_LOGIN_MARK
    $target = $env:XTOOLS_LOGIN_TARGET
    $arguments = [string]$env:XTOOLS_LOGIN_ARGUMENTS
    $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    $entry = $null
    if ($item -or $action -eq 'enable') {
      ${shellLink}
    }
    if ($item) {
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        [Console]::Write('conflict')
        return
      }
      try { $entry = [LoginLink]::Read($path) }
      catch {
        [Console]::Write('conflict')
        return
      }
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
        [LoginLink]::Write($path, $target, $arguments, $mark, $env:XTOOLS_LOGIN_ICON, [int]$env:XTOOLS_LOGIN_WINDOW)
      }
      if (!(Test-Path -LiteralPath $path -PathType Leaf) -or !(Matches-Launch ([LoginLink]::Read($path)))) {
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
  `, { env: { ...process.env, XTOOLS_LOGIN_ACTION: action,
    XTOOLS_LOGIN_NAME: repair ? 'Repair ' + label + '.lnk' : canary ? 'Kimi Code Canary XTools.lnk' : 'Kimi Code XTools.lnk',
    XTOOLS_REPAIR_ZH: repair ? '修复 ' + label + '.lnk' : '',
    XTOOLS_LOGIN_MARK: repair ? repairMark : portable ? portableMark : installerMark,
    XTOOLS_LOGIN_OTHER_MARK: repair ? repairMark : portable ? installerMark : portableMark, XTOOLS_LOGIN_TARGET: launch?.file ?? '',
    XTOOLS_LOGIN_ARGUMENTS: launch?.args ?? '', XTOOLS_LOGIN_ICON: launch?.icon ?? '',
    XTOOLS_LOGIN_WINDOW: launch?.minimized ? '7' : '1' } });
  const state = stdout.trim();
  if (!['off', 'on', 'other-target', 'missing-target', 'conflict'].includes(state)) throw new Error('startup-unavailable');
  return { state };
}

// Installed clients only. Both the worker and the runtime survive replacement
// of the official resources directory and deletion of the extracted installer.
export async function repairShortcut(stateDir, cache, { shell = windowsPowerShell } = {}) {
  const canary = isCanaryProfile(stateDir);
  if (!cache) return windowsLink(shell, 'disable', false, null, canary, true);
  if (!/^[0-9a-f]{16}$/.test(cache.id)) throw new Error('invalid-recovery-cache');
  const script = join(cacheSource(stateDir, cache.id), 'scripts', 'release-updater.mjs');
  if (await realpath(script) !== script) throw new Error('invalid-recovery-cache');
  const args = windowsShortcutArguments([script, stateDir, 'repair-manual']);
  if (args.length > 1023) throw new Error('shortcut-arguments-too-long');
  const icon = join(dirname(dirname(cache.app)), canary ? 'Kimi Code Canary.exe' : 'Kimi Code.exe');
  return windowsLink(shell, 'enable', false, { file: process.execPath, args, icon, minimized: true }, canary, true);
}

export function createDesktopStartup({ stateDir, portable = false, launcher, platform = process.platform, shell = windowsPowerShell }) {
  const shortcut = (action, launch) => windowsLink(shell, action, portable, launch, isCanaryProfile(stateDir));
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
      return shortcut('status', await launchTarget().catch(() => null));
    },
    async setEnabled(enabled) {
      if (!supported) return { state: 'unsupported' };
      const result = await withProcessLock(lock, async () => {
        if (await isSafeMode(stateDir)) return { state: 'unsupported' };
        const launch = enabled ? await launchTarget().catch(() => null) : null;
        if (enabled && !launch) return { state: 'missing-target' };
        return shortcut(enabled ? 'enable' : 'disable', launch);
      });
      return result ?? { state: 'busy' };
    },
    async removeInstalled(renderer) {
      if (!supported || portable) return;
      const launch = await installedLaunch(renderer).catch(() => null);
      if (launch && !await withProcessLock(lock, () => shortcut('cleanup', launch))) {
        throw new Error('XTools 开机启动设置正在修改，请重试。');
      }
    },
    async removePortable() {
      if (supported && portable && !await withProcessLock(lock, () => shortcut('remove-portable'))) {
        throw new Error('XTools 开机启动设置正在修改，请重试。');
      }
    },
  };
}
