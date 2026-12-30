import { join } from 'node:path';
import { diagnosticsPath, isSafeMode } from './feature-settings.mjs';
import { windowsPowerShell } from './runtime-platform.mjs';
import { isCanaryProfile, readJson, updateDirectory, withProcessLock, writeJson } from './update-state.mjs';

const messages = {
  waiting: ['正在等待适配当前 Kimi Code 的版本。后台将每 30 分钟检查一次。', 'Waiting for a compatible release. XTools will check every 30 minutes.'],
  manual: ['需要兼容版本。自动检查已关闭，稍后可从开始菜单手动修复。', 'A compatible release is required. Automatic checks are off. Try Repair from Start later.'],
  available: ['已有兼容版本。请从开始菜单打开“修复 XTools”确认安装。', 'A compatible release is available. Open Repair XTools from Start to install it.'],
  confirm: ['安装适配当前 Kimi Code 的 XTools 更新并恢复入口？', 'Install the compatible XTools update and restore the entry?'],
  pending: ['已修复，待刷新。空闲时保存草稿，切到新建会话按 Ctrl+R，或退出并重开 Kimi Code。', 'Repaired. When idle, save drafts and press Ctrl+R in New Session, or quit and reopen Kimi Code.'],
  healthy: ['XTools 入口和资源正常。', 'The XTools entry and assets are intact.'],
  loaded: ['已修复，Kimi Code 已加载 XTools。', 'Repaired. Kimi Code has loaded XTools.'],
  busy: ['安装或检查正在进行，请稍后重试。', 'An installation or check is in progress. Try again later.'],
  updating: ['Kimi Code 升级尚未完成，请稍后重试。', 'Kimi Code is still updating. Try again later.'],
  disabled: ['安全模式已开启，未执行修复。', 'Safe mode is on. No repair was attempted.'],
  missing: ['未找到匹配的安装记录。请用对应客户端的安装包重新安装。', 'No matching installation found. Reinstall using the package for this client.'],
  failed: ['未能完成修复。请检查网络和安装权限，再从开始菜单重试。', 'Repair failed. Check connectivity and install permissions, then retry from Start.'],
};

// Only static copy reaches Windows. Never include paths, request errors or credentials.
export async function showRepairNotice(base, kind, { manual = false, key, tag, platform = process.platform,
  shell = windowsPowerShell } = {}) {
  if (platform !== 'win32') return false;
  const root = updateDirectory(base);
  const display = async () => {
    const file = join(root, 'repair-notice.json');
    if (!manual && (!key || await isSafeMode(base) || (await readJson(file))?.key === key)) return false;
    const { language } = await readJson(diagnosticsPath(base)).catch(() => null) ?? {};
    const [zh, en] = messages[kind] ?? messages.failed;
    const confirm = manual && kind === 'confirm';
    const version = ['confirm', 'available'].includes(kind) && /^v\d+\.\d+\.\d+(?:-(?:beta|canary)\.\d+)?$/.test(tag)
      ? ' · ' + tag : '';
    const { stdout } = await shell(`
      $title = $env:XTOOLS_NOTICE_TITLE
      $body = if ($env:XTOOLS_NOTICE_LANG -eq 'zh' -or
        (!$env:XTOOLS_NOTICE_LANG -and (Get-UICulture).TwoLetterISOLanguageName -eq 'zh')) {
        $env:XTOOLS_NOTICE_ZH
      } else { $env:XTOOLS_NOTICE_EN }
      if ($env:XTOOLS_NOTICE_MODE -ne 'background') {
        $style = if ($env:XTOOLS_NOTICE_MODE -eq 'confirm') { 292 } else { 64 }
        $result = (New-Object -ComObject WScript.Shell).Popup($body, 90, $title, $style)
        [Console]::Write($result)
        return
      }
      Add-Type -AssemblyName System.Windows.Forms
      $icon = New-Object System.Windows.Forms.NotifyIcon
      try {
        $icon.Icon = [System.Drawing.SystemIcons]::Information
        $icon.Visible = $true
        $icon.ShowBalloonTip(5000, $title, $body, [System.Windows.Forms.ToolTipIcon]::Info)
        Start-Sleep -Seconds 5
      } finally { $icon.Dispose() }
    `, { timeout: manual ? 100_000 : 15_000, env: { ...process.env,
      XTOOLS_NOTICE_TITLE: (isCanaryProfile(base) ? 'Kimi Code Canary · XTools' : 'Kimi Code · XTools') + version,
      XTOOLS_NOTICE_LANG: ['zh', 'en'].includes(language) ? language : '',
      XTOOLS_NOTICE_ZH: zh, XTOOLS_NOTICE_EN: en, XTOOLS_NOTICE_MODE: confirm ? 'confirm' : manual ? 'manual' : 'background' } });
    if (!manual) await writeJson(file, { key });
    return confirm && stdout.trim() === '6';
  };
  // Notifications must not block a repair or grant consent on error.
  try {
    return manual ? await display() : await withProcessLock(join(root, 'notice.pid'), display);
  } catch { return false; }
}
