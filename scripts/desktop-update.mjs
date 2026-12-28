import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { bridgeStatus, isWindowsDesktop, profileDirectory } from './desktop-bridge-install.mjs';
import { runDesktop } from './desktop.mjs';
import { checkForRelease, defaultUpdateOrigin, releaseStatus, repositoryOrigin } from './release-updater.mjs';
import { readJson, updateDirectory, writeJson } from './update-state.mjs';
import { canaryBuild } from '../src/compatibility.mjs';

const [action, flag, input, extra] = process.argv.slice(2);
try {
  if (!['enable', 'disable', 'check', 'install', 'status'].includes(action) ||
      (flag && (action !== 'enable' || flag !== '--app' || !input || extra))) {
    throw new Error('用法：npm run desktop:update -- enable|disable|check|install|status。enable 可指定 --app "安装目录"。');
  }
  if (process.platform !== 'win32') throw new Error('自动更新仅支持 Windows。');
  const base = profileDirectory();
  const root = updateDirectory(base);
  const settings = join(root, 'config.json');
  if (action === 'enable') {
    const desktop = runDesktop('status', input);
    if (!desktop.installed || !isWindowsDesktop(desktop.directory) || !(await bridgeStatus(base))?.releaseUpdates) {
      throw new Error('请先运行 npm run desktop:install，安装支持自动更新的 XTools 后台。');
    }
    const prior = await readJson(settings);
    const localOrigin = prior?.repository && prior.remote ? { repository: prior.repository, remote: prior.remote } : null;
    const origin = localOrigin ?? await repositoryOrigin(process.cwd()).catch(() => null) ?? defaultUpdateOrigin;
    await mkdir(root, { recursive: true });
    await writeJson(settings, { enabled: true, autoInstall: true, ...origin, app: desktop.directory,
      channel: prior?.channel ?? (canaryBuild ? 'canary' : 'stable') });
    console.log(`已为 ${origin.repository} 开启自动检查和自动安装。后台每 6 小时检查一次。`);
  } else if (action === 'disable') {
    const config = await readJson(settings);
    if (config) await writeJson(settings, { ...config, enabled: false, autoInstall: false });
    console.log('已关闭定时检查和自动安装。');
  } else {
    const status = action === 'status' ? await releaseStatus(base) : await checkForRelease(base, { mode: action });
    console.log(JSON.stringify(status, null, 2));
    if (['failed', 'rate-limited'].includes(status.phase)) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
