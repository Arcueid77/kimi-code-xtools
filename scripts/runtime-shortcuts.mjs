import { realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { windowsPowerShell } from './runtime-platform.mjs';

export function windowsShortcutArguments(values) {
  if (values.some((value) => /["\r\n\0]/.test(value))) throw new Error('无效的快捷方式路径。');
  return values.map((value) => '"' + value.replace(/\\+$/, (trailing) => trailing.repeat(2)) + '"').join(' ');
}

export async function setWindowsShortcut({ wrapper, app, install, startMenu = false, canary = false, shell = windowsPowerShell } = {}) {
  let launch, target, args;
  if (install) {
    if (!wrapper || basename(wrapper).toLowerCase() !== 'launch.cmd') throw new Error('请通过便携包内的 Launch.cmd 创建快捷方式。');
    launch = await realpath(wrapper);
    const root = dirname(launch);
    target = await realpath(join(root, 'runtime', 'bin', 'node.exe'));
    const paths = [join(root, 'payload', 'scripts', 'runtime-launcher.mjs'), '--bundle', join(root, 'runtime', 'runtime.js'),
      '--wrapper', launch, ...(app ? ['--app', resolve(app)] : [])];
    args = windowsShortcutArguments(paths);
  }
  const { stdout } = await shell(`
    $kind = [Environment+SpecialFolder]$env:XTOOLS_SHORTCUT_FOLDER
    $folder = [Environment]::GetFolderPath($kind, [Environment+SpecialFolderOption]::DoNotVerify)
    if (!$folder) { throw 'Current-user shortcut folder is unavailable.' }
    $path = Join-Path $folder $env:XTOOLS_SHORTCUT_NAME
    $mark = 'kimi-code-xtools Windows portable launcher'
    $shell = New-Object -ComObject WScript.Shell
    if (Test-Path -LiteralPath $path) {
      $item = Get-Item -LiteralPath $path -Force
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
          $shell.CreateShortcut($path).Description -ne $mark) { throw 'The shortcut path is already in use.' }
    }
    if ($env:XTOOLS_SHORTCUT_INSTALL -eq '1') {
      [IO.Directory]::CreateDirectory($folder) | Out-Null
      $link = $shell.CreateShortcut($path)
      $link.TargetPath = $env:XTOOLS_SHORTCUT_TARGET
      $link.Arguments = $env:XTOOLS_SHORTCUT_ARGS
      $link.WorkingDirectory = [IO.Path]::GetDirectoryName($env:XTOOLS_SHORTCUT_WRAPPER)
      $link.Description = $mark
      $link.Save()
    } elseif (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path
    }
    [Console]::Write($path)
  `, { env: { ...process.env, XTOOLS_SHORTCUT_FOLDER: startMenu ? 'Programs' : 'DesktopDirectory',
    XTOOLS_SHORTCUT_NAME: canary ? 'Kimi Code Canary XTools Portable.lnk' : 'Kimi Code XTools Portable.lnk',
    XTOOLS_SHORTCUT_INSTALL: install ? '1' : '0', XTOOLS_SHORTCUT_TARGET: target ?? '',
    XTOOLS_SHORTCUT_ARGS: args ?? '', XTOOLS_SHORTCUT_WRAPPER: launch ?? '' } });
  return stdout.trim();
}
