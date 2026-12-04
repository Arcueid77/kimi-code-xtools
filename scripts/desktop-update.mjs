import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { bridgeStatus, isWindowsDesktop, npmCli, profileDirectory } from './desktop-bridge-install.mjs';
import { runDesktop } from './desktop.mjs';
import { checkForRelease, releaseStatus, repositoryOrigin } from './release-updater.mjs';
import { readJson, updateDirectory, writeJson } from './update-state.mjs';

const [action, flag, input, extra] = process.argv.slice(2);
try {
  if (!['enable', 'disable', 'check', 'status'].includes(action) ||
      (flag && (action !== 'enable' || flag !== '--app' || !input || extra))) {
    throw new Error('用法：npm run desktop:update -- enable|disable|check|status。enable 可指定 --app "安装目录"。');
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
    const origin = await repositoryOrigin(process.cwd());
    if (!origin) throw new Error('当前源码目录的 origin 需要指向 GitHub 仓库。');
    const npm = npmCli();
    if (!npm) throw new Error('找不到 npm CLI。请通过 npm run desktop:update 执行此命令。');
    await mkdir(root, { recursive: true });
    await writeJson(settings, { enabled: true, ...origin, app: desktop.directory, npm });
    console.log(`已启用 ${origin.repository} 的正式 Release 自动更新。后台每 6 小时检查一次。`);
  } else if (action === 'disable') {
    const config = await readJson(settings);
    if (config?.enabled) await writeJson(settings, { ...config, enabled: false });
    console.log('已关闭后续的自动更新检查。');
  } else {
    const status = action === 'check' ? await checkForRelease(base, { force: true }) : await releaseStatus(base);
    console.log(JSON.stringify(status, null, 2));
    if (status.phase === 'failed') process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
