const viewKey = 'kimi-code-xtools.workspace-view';
const guideKey = 'kimi-code-xtools.quick-start-collapsed';
import { createFeaturePage } from './feature-page.mjs';
import { formatGenerationRate, generationRate } from './tps.mjs';
import { timingLabel } from './request-page.mjs';
import { snippetReplacementLabel } from './prompt-snippets.mjs';
import { cliSourceCount } from './cli-sources.mjs';

const views = ['overview', 'requests', 'attention', 'sessions', 'local-search', 'cli-import', 'remote', 'features', 'diagnostics', 'settings'];
const viewIcons = { overview: 'histogram', requests: 'list', attention: 'bell', sessions: 'archive', 'cli-import': 'file-plus',
  'local-search': 'search', remote: 'server', features: 'sliders', diagnostics: 'microscope', settings: 'settings' };
const repository = 'https://github.com/Arcueid77/kimi-code-xtools';

const labels = {
  zh: {
    overview: '概览', remote: '远程主机', features: '功能', diagnostics: '诊断', settings: '设置', back: '返回对话',
    requests: '请求与错误', 'local-search': '本机正文搜索', 'cli-import': '导入会话',
    sessions: '会话工具',
    reloadWaiting: '更新已就绪，待刷新', reloadNow: '立即刷新', completionNotifications: '完成提醒',
    attention: '待处理', refreshAttention: '刷新会话', notifications: '桌面提醒', localDevice: '本机', unnamedChat: '未命名会话',
    navigation: 'XTools 导航',
    guide: '快速上手', enableSearch: '开启并搜索', configure: '设置', hostsOnline: '在线主机',
    importTip: '接续 Claude Code、Codex CLI、GitHub Copilot CLI 等 ' + cliSourceCount + ' 种工具的本地对话，先预览再创建草稿。',
    searchTip: '在普通和归档会话里查找代码、消息及保留的终端输出。',
    remoteTip: '用同一账号登录另一台电脑，保持 Kimi Code 运行并开启远程控制。',
    attentionTip: '查看各台电脑上正在运行、等待回复或审批的会话。',
    approval: '等待审批', question: '等待回复', running: '对话运行中', background: '后台任务运行中', online: '在线', offline: '离线',
    disconnected: '未连接', unknown: '状态未知', attentionEmpty: '暂无待处理或运行中的会话',
    attentionError: '无法获取会话状态', partialAttention: '会话列表未完整读取', partialEmpty: '已读取的会话中暂无待处理',
    completed: '新完成', lastObserved: '上次观察', observed: '观察时间',
    notificationsDenied: '请在系统或客户端设置中允许通知。', notificationsUnavailable: '当前客户端的桌面通知不可用。',
    metrics: '当前会话', speed: '生成速度', firstToken: '主机首响应', cacheHit: '缓存命中率',
    metricHistory: '最近生成记录', timestamp: '时间', outputTokens: '输出 Token',
    chat: '会话', standalone: '新建无项目会话', parallelHistory: '并行任务', parallelSettings: '设置并行实现', opening: '正在打开…',
    exportMarkdown: '导出会话 Markdown', exporting: '正在导出…', exportFailed: '无法导出会话，请检查会话是否可访问。',
    standaloneError: '无法打开无项目会话。请检查 Kimi 的本地服务和专用目录。',
    display: '界面与编辑', interfaceLanguage: '界面语言', followLanguage: '跟随 Kimi Code',
    startup: '开机自启动', startupDescription: '登录 Windows 后打开 Kimi Code。',
    startupPortable: '登录 Windows 后通过当前便携启动器打开 Kimi Code。',
    startupSystem: '如果在 Windows 的「启动应用」中禁用了此项，以系统设置为准。',
    startupOther: '现有启动项指向其他位置。关闭后重新开启可使用当前入口。',
    startupMissing: '未找到当前客户端的启动入口。',
    startupConflict: '同名启动项已被占用。',
    startupSaving: '正在保存启动设置…', startupFailed: '未能确认启动设置，请重试。',
    tps: '显示 TPS', tpsDescription: '在输入框下方显示首字等待、生成速度、上下文占用和缓存命中率。',
    wideReading: '宽屏阅读列', wideReadingDescription: '宽窗口中让对话内容使用更多空间。',
    configuration: '配置迁移', exportPreferences: '导出设置', importPreferences: '导入设置',
    preferencesDescription: '迁移界面语言、功能开关、外观、编辑偏好和书签锚点。导入时默认保留本机提示词。',
    includeSnippets: '导出的 JSON 包含提示词正文', preferencesImported: '设置已导入。', preferencesInvalid: '无法读取这份 XTools 设置。',
    changes: '项功能变动', anchors: '个书签锚点', applyImport: '应用设置', cancelImport: '取消',
    snippetsChanged: '本机片段已变动，请重新选择文件。', importFailed: '设置未能完整应用，请检查后重试。',
    maintenance: '版本与维护', check: '检查更新', installUpdate: '立即更新', automatic: '自动检查更新',
    unverified: '此客户端构建尚未验证，已暂停本次自动安装', incompatible: '不兼容，已保留当前版本',
    rollback: '回退至', tryUpdate: '确认试用', 'desktop-changed': '客户端已更改，请重新检查。',
    'rollback-unavailable': '回退条件已变化或无法检查旧版。', 'rollback-mismatch': '旧版校验失败，已停止回退。',
    automaticDescription: '每 6 小时检查当前频道。', automaticInstall: '发现后自动安装',
    channel: '更新频道', channelDescription: 'Kimi Code 正式版可选 Stable 或 Beta，Kimi Code Canary 请选 Canary。切换不会降级。',
    'manifest-stale': '更新清单比上次检查的版本旧，请稍后重试。',
    'manifest-mismatch': '更新清单与发布记录不匹配。', 'manifest-unavailable': '无法读取版本清单。',
    'beta-discovery-failed': '无法读取 Beta 发布列表。', 'beta-list-invalid': 'Beta 发布列表格式无效。',
    'beta-manifest-missing': 'Beta 版本缺少有效更新清单。', 'beta-manifest-mismatch': 'Beta 清单与发布记录不匹配。',
    'stable-manifest-mismatch': 'Stable 清单与发布频道不匹配。',
    'canary-discovery-failed': '无法读取 Canary 发布列表。', 'canary-list-invalid': 'Canary 发布列表格式无效。',
    'canary-manifest-missing': 'Canary 版本缺少有效更新清单。', 'canary-manifest-mismatch': 'Canary 清单与发布记录不匹配。',
    automaticInstallDescription: '发现新版时自动下载并安装。关闭时可点击「立即更新」。',
    sourceMissing: '运行安装脚本关联当前仓库后，即可检查更新。',
    release: 'Release 状态', repair: '客户端升级修复', version: '已安装版本',
    source: '项目仓库', ready: '等待检查', loading: '正在读取…',
    unavailable: '无法连接 XTools 后台。', actionFailed: '操作未完成，请稍后重试。',
    checking: '正在检查…', installing: '正在安装…', current: '已是最新版本', noRelease: '当前频道暂无 Release',
    rateLimited: 'GitHub API 已限流', retryAfter: 'API 重试时间',
    installed: '已安装', available: '有可用更新', failed: '失败', configChanged: '更新设置已变更', repairIdle: '等待客户端升级', repairUnknown: '客户端构建尚未验证，自动修复已暂停。请手动确认安装。', pendingReload: '已修复，待刷新',
    repaired: '窗口已加载', pendingHint: '如果窗口没有自动重载，请先进入新建会话，再按 Ctrl+R。',
    configRepairTitle: 'Kimi Code 配置检查', configRepairCheck: '检查配置', configRepairChecking: '正在检查…',
    configRepairIdle: '启动时自动检查 [loop_control] 弃用项，确认后先备份再修复。',
    configRepairClean: '未发现已弃用的 [loop_control] 配置项。',
    configRepairIssues: (count) => `发现 ${count} 项可修复的 [loop_control] 弃用配置。`,
    configRepairRepaired: '已备份原配置并完成修复（重启或空闲会话执行 /reload 生效）。',
    configRepairError: '配置检查未能完成。',
  },
  en: {
    overview: 'Overview', remote: 'Remote hosts', features: 'Features', diagnostics: 'Diagnostics', settings: 'Settings', back: 'Back to chat',
    requests: 'Requests & errors', 'local-search': 'Local text search', 'cli-import': 'Import sessions',
    sessions: 'Conversation tools',
    reloadWaiting: 'Update ready, awaiting reload', reloadNow: 'Reload now', completionNotifications: 'Completion reminders',
    attention: 'Attention', refreshAttention: 'Refresh sessions', notifications: 'Desktop reminders', localDevice: 'This computer', unnamedChat: 'Untitled chat',
    navigation: 'XTools navigation',
    guide: 'Quick start', enableSearch: 'Enable and search', configure: 'Set up', hostsOnline: 'Selected hosts online',
    importTip: 'Continue chats from ' + cliSourceCount + ' local tools including Claude Code, Codex CLI and GitHub Copilot CLI. Preview the handoff first.',
    searchTip: 'Find code, messages and saved terminal output in active and archived chats.',
    remoteTip: 'Sign in with the same account on another computer. Keep Desktop running with Remote Control on.',
    attentionTip: 'See which computers have running chats or need a reply or approval.',
    approval: 'Needs approval', question: 'Needs an answer', running: 'Conversation running', background: 'Background tasks running', online: 'Online', offline: 'Offline',
    disconnected: 'Disconnected', unknown: 'Status unknown', attentionEmpty: 'No running sessions or items needing attention',
    attentionError: 'Could not read session status', partialAttention: 'Some sessions were not loaded',
    completed: 'Newly completed', lastObserved: 'Last observed', observed: 'Observed',
    partialEmpty: 'No items needing attention in the sessions checked',
    notificationsDenied: 'Allow notifications in your system or Desktop settings.', notificationsUnavailable: 'Desktop notifications are unavailable.',
    metrics: 'Current conversation', speed: 'Generation speed', firstToken: 'Host first response', cacheHit: 'Cache hit rate',
    metricHistory: 'Recent generations', timestamp: 'Time', outputTokens: 'Output tokens',
    chat: 'Conversation', standalone: 'New chat without a project', parallelHistory: 'Parallel runs', parallelSettings: 'Parallel settings', opening: 'Opening…',
    exportMarkdown: 'Export chat as Markdown', exporting: 'Exporting…', exportFailed: 'Could not export this chat. Check whether the conversation is available.',
    standaloneError: 'Could not open the standalone chat. Check the local Kimi service and working directory.',
    display: 'Interface & editing', interfaceLanguage: 'Interface language', followLanguage: 'Follow Kimi Code',
    startup: 'Start at sign-in', startupDescription: 'Open Kimi Code when you sign in to Windows.',
    startupPortable: 'Open Kimi Code through this portable launcher when you sign in to Windows.',
    startupSystem: 'If this entry is disabled in Windows Startup apps, the Windows setting takes precedence.',
    startupOther: 'The existing entry points elsewhere. Turn it off and on to use the current launcher.',
    startupMissing: 'Could not find the launcher for this installation.',
    startupConflict: 'The startup entry name is already in use.',
    startupSaving: 'Saving startup settings…', startupFailed: 'Could not confirm the startup setting. Try again.',
    tps: 'Show TPS', tpsDescription: 'Show time to first token, generation speed, context usage and cache hit rate below the composer.',
    wideReading: 'Wide conversation column', wideReadingDescription: 'Give conversation content more room in wide windows.',
    configuration: 'Configuration transfer', exportPreferences: 'Export settings', importPreferences: 'Import settings',
    preferencesDescription: 'Transfer language, features, appearance, editing preferences and bookmark anchors. Imports keep local prompts by default.',
    includeSnippets: 'Include prompt text in the exported JSON', preferencesImported: 'Settings imported.', preferencesInvalid: 'Could not read these XTools settings.',
    changes: 'feature changes', anchors: 'bookmark anchors', applyImport: 'Apply settings', cancelImport: 'Cancel',
    snippetsChanged: 'Local snippets changed. Select the file again.', importFailed: 'Could not apply all settings. Check and try again.',
    maintenance: 'Version & maintenance', check: 'Check for updates', installUpdate: 'Update now', automatic: 'Check for updates automatically',
    unverified: 'Unverified Desktop build. Automatic installation skipped', incompatible: 'Incompatible. Current version kept',
    rollback: 'Roll back to', tryUpdate: 'Try update', 'desktop-changed': 'Desktop changed. Check again.',
    'rollback-unavailable': 'The previous build cannot be verified.', 'rollback-mismatch': 'Rollback package verification failed.',
    automaticDescription: 'Check the current channel every six hours.', automaticInstall: 'Install updates when found',
    channel: 'Update channel', channelDescription: 'Choose Stable or Beta for regular Kimi Code, or Canary for Kimi Code Canary. Switching never downgrades.',
    'manifest-stale': 'The update manifest is older than the last version found. Try again later.',
    'manifest-mismatch': 'The update manifest does not match its release.', 'manifest-unavailable': 'Could not read the release manifest.',
    'beta-discovery-failed': 'Could not read the Beta release list.', 'beta-list-invalid': 'Invalid Beta release list.',
    'beta-manifest-missing': 'The Beta release has no valid update manifest.', 'beta-manifest-mismatch': 'The Beta manifest does not match its release.',
    'stable-manifest-mismatch': 'The manifest does not match the Stable channel.',
    'canary-discovery-failed': 'Could not read the Canary release list.', 'canary-list-invalid': 'Invalid Canary release list.',
    'canary-manifest-missing': 'The Canary release has no valid update manifest.', 'canary-manifest-mismatch': 'The Canary manifest does not match its release.',
    automaticInstallDescription: 'Download and install new versions when found. Use Update now when this is off.',
    sourceMissing: 'Run the installer to connect the current repository before checking for updates.',
    release: 'Release status', repair: 'Desktop upgrade repair', version: 'Installed version',
    source: 'Project repository', ready: 'Waiting for a check', loading: 'Loading…',
    unavailable: 'Could not connect to the XTools helper.', actionFailed: 'The action could not complete. Try again shortly.',
    checking: 'Checking…', installing: 'Installing…', current: 'Up to date', noRelease: 'No release in this channel yet',
    rateLimited: 'GitHub API rate limit reached', retryAfter: 'API retry after',
    installed: 'Installed', available: 'Update available', failed: 'Failed', configChanged: 'Update settings changed', repairIdle: 'Waiting for a Desktop upgrade', repairUnknown: 'Automatic repair paused for an unverified Desktop build. Confirm installation manually.',
    pendingReload: 'Repaired, awaiting reload', repaired: 'Window loaded',
    pendingHint: 'If the window stays open, go to New Session and press Ctrl+R.',
    configRepairTitle: 'Kimi Code config check', configRepairCheck: 'Check config', configRepairChecking: 'Checking…',
    configRepairIdle: 'Checks for deprecated [loop_control] keys on startup and repairs with backup after confirmation.',
    configRepairClean: 'No deprecated [loop_control] keys found.',
    configRepairIssues: (count) => `Found ${count} deprecated [loop_control] key(s) ready to repair.`,
    configRepairRepaired: 'Repaired with backup (run /reload in an idle chat or restart to apply).',
    configRepairError: 'Could not complete config check.',
  },
};

const phases = {
  unverified: 'unverified', incompatible: 'incompatible',
  checking: 'checking', installing: 'installing', current: 'current', 'no-release': 'noRelease',
  installed: 'installed', available: 'available', failed: 'failed', 'rate-limited': 'rateLimited', 'config-changed': 'configChanged',
};
const recoveryWords = {
  zh: { heading: '维护后台', ready: '已就绪', offline: '未连接', working: '正在恢复…', action: '恢复后台',
    failed: '恢复失败', unavailable: '恢复入口未连接', exited: '上次退出', code: '退出码', recovered: '已恢复' },
  en: { heading: 'Maintenance service', ready: 'Ready', offline: 'Disconnected', working: 'Recovering…', action: 'Recover service',
    failed: 'Recovery failed', unavailable: 'Recovery launcher unavailable', exited: 'Last exit', code: 'Exit code', recovered: 'Recovered' },
};

const shortcuts = {
  'cli-import': ['chat.cli-import'], 'local-search': ['chat.full-search'],
  remote: ['remote.core', 'remote.sessions', 'remote.sidebar'],
  attention: ['remote.core', 'remote.sessions', 'remote.attention'],
};

export function canEnableSearch(features) {
  return features?.snapshot().settings.features['chat.full-search'] === 'off';
}

export function quickStartDestination(key, active, hosts = []) {
  const view = key === 'devices' ? (hosts.length ? 'attention' : 'remote') : key;
  const missing = shortcuts[view].find(id => active && !active(id));
  return { view, missing };
}

export function createWorkspacePage({ app, language, languageMode, setLanguageMode, nativeUi, remote, manager, overview,
  activeSession, exportConversation, attention, requestPage, sessionTools, cliImportPage, localSearch, bookmarks, quotaCard, insights,
  workflowPage, configRepair, duplicateProjects, revision, runtimeMode,
  updateWaiting = () => false, reloadNow, openSession, openStandalone, toggleTps, toggleWideReading,
  exportPreferences, previewPreferences, onChange, features }) {
  const build = revision?.slice(0, 8);
  const showStartup = /^Win/i.test(window.navigator?.platform ?? '');
  let current;
  try {
    const saved = window.sessionStorage.getItem(viewKey);
    if (views.includes(saved)) current = saved;
  } catch {}
  let page;
  let host;
  let refreshTimer;
  let status;
  let statusUnavailable = false;
  let actionError = false;
  let requesting = false;
  let requestedAt = 0;
  let requestedAction;
  let loadingStatus, maintenance;
  let startupState, startupLoad, startupNextCheck = 0, startupSaving = false, startupError = false;
  let disposed = false;
  let recovering = false, recoveryFailed = false;
  let previousLanguage;
  let renderedView;
  let featurePage;
  let attentionView;
  let attentionListKey;
  let historyKey;
  let exporting = false;
  let exportError;
  let settingsImport, importPlan, applying = false;
  let importRevision = 0;
  const controls = [];

  function storeView() {
    try {
      if (current) window.sessionStorage.setItem(viewKey, current);
      else window.sessionStorage.removeItem(viewKey);
    } catch {}
  }

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function renderDuplicates(locale, enabled) {
    const zh = locale === 'zh';
    const rows = enabled && (current === 'overview' || current === 'diagnostics') ? duplicateProjects?.() : [];
    for (const panel of page.querySelectorAll('[data-duplicates]')) {
      panel.hidden = panel.parentElement.dataset.xtoolsSection !== current || !rows?.length;
      if (panel.hidden) {
        if (panel.childElementCount) panel.replaceChildren();
        continue;
      }
      const lines = rows.map(({ host, root, records }) => [
        (host || (zh ? '本机' : 'Local')) + ' · ' + root,
        ...Array.from(records, ([id, count]) => 'ID ' + id + ' · ' +
          (count === null ? (zh ? '会话数未知' : 'Count unknown') : zh ? count + ' 个会话' : 'Sessions: ' + count)),
      ].join('\n'));
      lines.unshift(zh ? '同一主机有多个项目指向相同路径。请保留有会话的条目。' :
        'Multiple projects on the same host share a path. Keep entries that contain sessions.');
      lines.unshift(zh ? '重复项目' : 'Duplicate projects');
      if (panel.textContent === lines.join('')) continue;
      panel.replaceChildren(...lines.map((text, i) => {
        const part = document.createElement(i ? 'p' : 'h4');
        part.style.whiteSpace = 'pre-line';
        part.textContent = text;
        return part;
      }));
    }
  }

  function select(key, focus = false) {
    if (current !== key) {
      current = key;
      storeView();
      render();
      onChange();
    }
    if (focus) {
      const heading = node('[data-xtools-section="' + current + '"] h2');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }
  }

  function close(restoreFocus = false) {
    if (!current) return;
    current = undefined;
    storeView();
    render();
    onChange();
    if (restoreFocus) app.querySelector('.xtools-entry')?.focus();
  }

  function node(selector) {
    return page?.querySelector(selector);
  }

  function buildPage() {
    const main = document.createElement('main');
    main.className = 'xtools-workspace';
    main.setAttribute('aria-labelledby', 'xtools-workspace-title');
    main.innerHTML = `
      <div class="xtools-workspace-inner">
        <header class="xtools-workspace-header">
          <h1 id="xtools-workspace-title">XTools</h1>
          <button type="button" class="xtools-workspace-back"></button>
        </header>
        <div class="xtools-workspace-layout">
          <nav class="xtools-workspace-nav">
            <div class="xtools-workspace-nav-group">
              <button type="button" data-xtools-view="overview"></button>
              <button type="button" data-xtools-view="requests"></button>
              <button type="button" data-xtools-view="attention"></button>
            </div>
            <div class="xtools-workspace-nav-group">
              <button type="button" data-xtools-view="sessions"></button>
              <button type="button" data-xtools-view="local-search" data-requires="chat.full-search"></button>
              <button type="button" data-xtools-view="cli-import"></button>
              <button type="button" data-xtools-view="remote"></button>
            </div>
            <div class="xtools-workspace-nav-group">
              <button type="button" data-xtools-view="features"></button>
              <button type="button" data-xtools-view="diagnostics"></button>
              <button type="button" data-xtools-view="settings"></button>
            </div>
          </nav>
          <div class="xtools-workspace-content">
            <section data-xtools-section="overview" aria-labelledby="xtools-overview-title">
              <h2 id="xtools-overview-title" data-copy="overview"></h2>
              <section class="xtools-insight-panel" data-duplicates hidden></section>
              <details class="xtools-quick-start">
                <summary data-copy="guide"></summary>
                <div class="xtools-workspace-group">
                  <div class="xtools-workspace-row"><p data-copy="importTip"></p><button type="button" class="xtools-workspace-button" data-guide="cli-import"></button></div>
                  <div class="xtools-workspace-row"><p data-copy="searchTip"></p><button type="button" class="xtools-workspace-button" data-guide="local-search"></button></div>
                  <div class="xtools-workspace-row"><p data-guide-tip></p><button type="button" class="xtools-workspace-button" data-guide="devices"></button></div>
                </div>
              </details>
              <h3 data-copy="metrics" data-requires="metrics.generation"></h3>
              <dl class="xtools-workspace-metrics" data-requires="metrics.generation">
                <div><dt data-copy="speed"></dt><dd data-value="speed"></dd></div>
                <div><dt data-copy="firstToken"></dt><dd data-value="firstToken"></dd></div>
                <div><dt data-copy="cacheHit"></dt><dd data-value="cacheHit"></dd></div>
              </dl>
              <p class="xtools-workspace-note" data-value="detail" data-requires="metrics.generation"></p>
              <div data-requires="metrics.generation">
                <div class="xtools-workspace-group xtools-metric-history" data-value="metricHistory" hidden>
                  <table>
                    <caption data-copy="metricHistory"></caption>
                    <thead><tr>
                      <th data-copy="timestamp"></th><th data-copy="speed"></th><th data-copy="firstToken"></th>
                      <th data-copy="cacheHit"></th><th data-copy="outputTokens"></th>
                    </tr></thead><tbody></tbody>
                  </table>
                </div>
              </div>
              <h3 data-copy="chat"></h3>
              <div class="xtools-workspace-group">
                <div class="xtools-workspace-row xtools-chat-actions">
                  <button type="button" class="xtools-workspace-button xtools-workspace-primary" data-action="standalone" data-requires="chat.standalone"></button>
                  <button type="button" class="xtools-workspace-button" data-action="parallel-history"></button>
                  <button type="button" class="xtools-workspace-button" data-action="parallel-settings"></button>
                  <button type="button" class="xtools-workspace-button" data-action="export"></button>
                </div>
                <div data-requires="chat.standalone"><p class="xtools-workspace-notice" data-value="standaloneError" role="alert" hidden></p></div>
                <p class="xtools-workspace-notice" data-value="exportError" role="alert" hidden></p>
              </div>
            </section>
            <section data-xtools-section="attention" aria-labelledby="xtools-attention-title" hidden>
              <h2 id="xtools-attention-title" data-copy="attention"></h2>
              <div class="xtools-workspace-group">
                <div class="xtools-workspace-row xtools-attention-controls">
                  <div class="xtools-attention-reminder">
                    <span id="xtools-attention-notifications" data-copy="notifications"></span>
                    <button type="button" class="xtools-switch" data-action="notifications" role="switch" aria-labelledby="xtools-attention-notifications"></button>
                  </div>
                  <div class="xtools-attention-reminder">
                    <span id="xtools-completion-notifications" data-copy="completionNotifications"></span>
                    <button type="button" class="xtools-switch" data-action="completionNotifications" role="switch" aria-labelledby="xtools-completion-notifications"></button>
                  </div>
                  <button type="button" class="xtools-workspace-button" data-guide="remote"></button>
                  <button type="button" class="xtools-workspace-button" data-action="refreshAttention"></button>
                </div>
              </div>
              <p class="xtools-workspace-note" role="status" data-value="attentionStatus"></p>
              <div class="xtools-attention-list" data-value="attentionList"></div>
            </section>
            <section data-xtools-section="remote" aria-labelledby="xtools-remote-title" hidden>
              <h2 id="xtools-remote-title" data-copy="remote"></h2>
              <p class="xtools-workspace-note" data-copy="remoteTip"></p>
              <div class="xtools-workspace-group xtools-workspace-hosts"></div>
            </section>
            <section data-xtools-section="features" aria-labelledby="xtools-features-title" hidden>
              <h2 id="xtools-features-title" data-copy="features"></h2>
            </section>
            <section data-xtools-section="diagnostics" aria-labelledby="xtools-diagnostics-title" hidden>
              <h2 id="xtools-diagnostics-title" data-copy="diagnostics"></h2>
              <section class="xtools-insight-panel" data-duplicates hidden></section>
            </section>
            <section data-xtools-section="settings" aria-labelledby="xtools-settings-title" hidden>
              <h2 id="xtools-settings-title" data-copy="settings"></h2>
              <section class="xtools-settings-block" aria-labelledby="xtools-display-heading">
                <h3 id="xtools-display-heading" data-copy="display"></h3>
                <div class="xtools-workspace-group" data-settings-slot="layout">
                  <div class="xtools-workspace-row xtools-language-row">
                    <span id="xtools-interface-language" data-copy="interfaceLanguage"></span>
                    <select data-action="language" aria-labelledby="xtools-interface-language">
                      <option value="follow"></option>
                      <option value="zh">简体中文</option>
                      <option value="en">English</option>
                    </select>
                  </div>
                  <div class="xtools-workspace-row" data-desktop-startup${showStartup ? '' : ' hidden'}>
                    <div><span id="xtools-startup-label" data-copy="startup"></span>
                      <p id="xtools-startup-description" data-copy="${runtimeMode ? 'startupPortable' : 'startupDescription'}"></p>
                      <p data-value="startup" role="status" hidden></p></div>
                    <button type="button" class="xtools-switch" data-action="startup" role="switch"
                      aria-labelledby="xtools-startup-label" aria-describedby="xtools-startup-description"></button>
                  </div>
                  <div class="xtools-workspace-row">
                    <div><span id="xtools-tps-setting" data-copy="tps"></span><p data-copy="tpsDescription"></p></div>
                    <button type="button" class="xtools-switch" data-action="tps" role="switch" aria-labelledby="xtools-tps-setting"></button>
                  </div>
                  <div class="xtools-workspace-row">
                    <div><span id="xtools-wide-reading-setting" data-copy="wideReading"></span><p data-copy="wideReadingDescription"></p></div>
                    <button type="button" class="xtools-switch" data-action="wideReading" role="switch" aria-labelledby="xtools-wide-reading-setting"></button>
                  </div>
                </div>
              </section>
              <section class="xtools-settings-block" aria-labelledby="xtools-configuration-heading">
                <h3 id="xtools-configuration-heading" data-copy="configuration"></h3>
                <div class="xtools-workspace-group">
                  <div class="xtools-workspace-row">
                    <div><p data-copy="preferencesDescription"></p>
                      <label class="xtools-cli-check"><input type="checkbox" data-include-snippets checked><span data-copy="includeSnippets"></span></label>
                      <p data-value="settingsImport" role="status"></p></div>
                    <div class="xtools-workflow-actions">
                      <button type="button" class="xtools-workspace-button" data-action="exportPreferences"></button>
                      <button type="button" class="xtools-workspace-button" data-action="importPreferences"></button>
                    </div>
                    <input type="file" accept="application/json,.json" data-settings-file hidden>
                  </div>
                  <div class="xtools-workspace-row" data-import-preview hidden>
                    <div><p data-import-summary role="status"></p>
                      <label class="xtools-cli-check"><input type="checkbox" data-replace-snippets><span></span></label></div>
                    <div class="xtools-workflow-actions">
                      <button type="button" class="xtools-workspace-button" data-action="cancelImport"></button>
                      <button type="button" class="xtools-workspace-button xtools-workspace-primary" data-action="applyImport"></button>
                    </div>
                  </div>
                </div>
                <div data-settings-slot="dav"></div>
              </section>
              <section class="xtools-settings-block" aria-labelledby="xtools-maintenance-heading">
                <h3 id="xtools-maintenance-heading" data-copy="maintenance"></h3>
                <div class="xtools-workspace-group">
                  <div class="xtools-workspace-row">
                    <div><span data-copy="version"></span><p><code data-value="version"></code></p></div>
                    <a class="xtools-workspace-link" href="${repository}" target="_blank" rel="noopener noreferrer" data-copy="source"></a>
                  </div>
                  <div class="xtools-workspace-row" data-maintenance-recovery hidden>
                    <div><span data-value="maintenanceTitle"></span><p data-value="maintenanceState" role="status"></p>
                      <p data-value="maintenanceExit" hidden></p></div>
                    <button type="button" class="xtools-workspace-button" data-action="recover"></button>
                  </div>
                  <div class="xtools-workspace-row" data-requires="settings.config-repair">
                    <div><span data-copy="configRepairTitle"></span><p data-value="configRepair" role="status"></p></div>
                    <button type="button" class="xtools-workspace-button" data-action="checkConfig"></button>
                  </div>
                  <div class="xtools-maintenance-settings"${runtimeMode ? ' hidden' : ''}>
                    <div class="xtools-workspace-row">
                      <div><span data-copy="release"></span><p data-value="release" role="status"></p></div>
                      <button type="button" class="xtools-workspace-button" data-action="check"></button>
                      <button type="button" class="xtools-workspace-button" data-action="tryUpdate"></button>
                      <button type="button" class="xtools-workspace-button" data-action="rollback"></button>
                    </div>
                    <div class="xtools-workspace-row">
                      <div><label for="xtools-update-channel" data-copy="channel"></label><p data-copy="channelDescription"></p></div>
                      <select id="xtools-update-channel" class="xtools-workflow-select" data-action="channel">
                        <option value="stable">Stable</option><option value="beta">Beta</option><option value="canary">Canary</option>
                      </select>
                    </div>
                    <div class="xtools-workspace-row">
                      <div><span id="xtools-automatic-setting" data-copy="automatic"></span><p data-copy="automaticDescription"></p></div>
                      <button type="button" class="xtools-switch" data-action="automatic" role="switch" aria-labelledby="xtools-automatic-setting"></button>
                    </div>
                    <div class="xtools-workspace-row">
                      <div><span id="xtools-automatic-install-setting" data-copy="automaticInstall"></span><p data-copy="automaticInstallDescription"></p></div>
                      <button type="button" class="xtools-switch" data-action="automaticInstall" role="switch" aria-labelledby="xtools-automatic-install-setting"></button>
                    </div>
                    <div class="xtools-workspace-row">
                      <div><span data-copy="repair"></span><p data-value="repair" role="status"></p></div>
                    </div>
                    <p class="xtools-workspace-notice" data-value="actionError" role="alert" hidden></p>
                  </div>
                </div>
              </section>
            </section>
          </div>
        </div>
      </div>`;
    if (requestPage) main.querySelector('.xtools-workspace-content').append(requestPage.root);
    if (sessionTools) main.querySelector('.xtools-workspace-content').append(sessionTools.root);
    if (cliImportPage) main.querySelector('.xtools-workspace-content').append(cliImportPage.root);
    if (localSearch) main.querySelector('.xtools-workspace-content').append(localSearch.root);
    for (const [name, group] of Object.entries(workflowPage?.groups ?? {})) {
      main.querySelector('[data-settings-slot="' + name + '"]').append(group);
    }
    if (quotaCard) main.querySelector('[data-xtools-section="overview"]').append(quotaCard.root);
    if (insights) main.querySelector('[data-xtools-section="overview"]').append(insights.root);
    if (features) {
      featurePage = createFeaturePage(document, features, language, nativeUi, workflowPage?.featureDetails);
      main.querySelector('[data-xtools-section="features"]').append(featurePage.root);
      main.querySelector('[data-xtools-section="diagnostics"]').append(featurePage.diagnostics);
    }
    function register(fallback, activate, details) {
      if (fallback.tagName === 'SELECT') fallback.addEventListener('change', () => activate(fallback.value));
      else fallback.addEventListener('click', activate);
      const attributes = Object.fromEntries([...fallback.attributes].filter(({ name }) =>
        name === 'class' || name.startsWith('data-') || ['aria-labelledby', 'aria-describedby'].includes(name)).map(({ name, value }) => [name, value]));
      controls.push({ fallback, activate, details, attributes });
    }
    register(main.querySelector('.xtools-workspace-back'), () => close(true), (copy) => ({ label: copy.back, icon: 'chevron-left' }));
    const guide = main.querySelector('.xtools-quick-start');
    try { guide.open = window.localStorage.getItem(guideKey) !== '1'; } catch { guide.open = true; }
    guide.ontoggle = () => {
      try { window.localStorage.setItem(guideKey, guide.open ? '0' : '1'); } catch {}
    };
    for (const item of main.querySelectorAll('[data-guide]')) {
      const key = item.dataset.guide;
      const destination = () => {
        const hosts = key === 'devices' ? remote.hosts?.() ?? [] : [];
        return { ...quickStartDestination(key, features?.active, hosts), hosts };
      };
      register(item, async () => {
        const { view, missing } = destination();
        if (missing === 'chat.full-search' && canEnableSearch(features)) {
          await features.mode(missing, 'on');
          if (current !== 'overview') return;
        }
        const blocked = missing && !features?.active(missing);
        select(blocked ? 'features' : view, true);
        if (blocked) featurePage?.focusFeature(missing);
        else if (view === 'local-search') localSearch?.focus();
      }, copy => {
        const { view, missing, hosts } = destination();
        if (key === 'devices') {
          const online = hosts.filter(host => host.status === 'ready').length;
          setText(main.querySelector('[data-guide-tip]'), hosts.length
            ? copy.hostsOnline + ' ' + online + '/' + hosts.length + ' · ' + copy.attentionTip : copy.remoteTip);
        }
        const enable = missing === 'chat.full-search' && canEnableSearch(features);
        return { label: enable ? copy.enableSearch : missing ? copy.configure + ' ' + copy[view] : copy[view],
          icon: viewIcons[view], variant: 'secondary' };
      });
    }
    for (const item of main.querySelectorAll('[data-xtools-view]')) {
      const key = item.dataset.xtoolsView;
      register(item, () => select(key, true), (copy) => ({ label: copy[key], icon: viewIcons[key], selected: key === current,
        hidden: (key === 'local-search' && !features?.active('chat.full-search')) ||
          (key === 'cli-import' && (!cliImportPage || (features && !features.active('chat.cli-import')))) ||
          (key === 'requests' && !requestPage) || (key === 'sessions' && (!sessionTools || (features && !features.active('chat.session-tools')))) || (features && ((key === 'remote' && !features.active('remote.sidebar')) ||
          (key === 'attention' && !features.active('remote.attention')) || (key === 'requests' && !features.active('metrics.requests')))) }));
    }
    register(main.querySelector('[data-action="standalone"]'), openStandalone, (copy) => ({
      label: overview().opening ? copy.opening : copy.standalone, disabled: overview().opening, variant: 'primary',
      hidden: Boolean(features && !features.active('chat.standalone')), icon: 'chat-new',
    }));
    register(main.querySelector('[data-action="parallel-history"]'), () => features?.openParallelHistory?.(),
      copy => ({ label: copy.parallelHistory, hidden: !features?.active('chat.parallel'), icon: 'parallel' }));
    register(main.querySelector('[data-action="parallel-settings"]'), () => {
      select('features', true);
      featurePage?.focusFeature('chat.parallel');
    }, copy => ({ label: copy.parallelSettings, hidden: !features, icon: 'sliders' }));
    register(main.querySelector('[data-action="export"]'), () => void runExport(), (copy) => ({
      label: exporting ? copy.exporting : copy.exportMarkdown, disabled: exporting || !activeSession(), variant: 'secondary', icon: 'download',
    }));
    register(main.querySelector('[data-action="refreshAttention"]'), () => void attention.refresh(), (copy) => ({
      label: copy.refreshAttention, disabled: attention.describe().loading, variant: 'secondary', icon: 'refresh',
    }));
    register(main.querySelector('[data-action="notifications"]'), (value) => void attention.notifications(
      typeof value === 'boolean' ? value : !attention.describe().notify), (copy) => ({
      label: copy.notifications, modelValue: attention.describe().notify,
    }));
    register(main.querySelector('[data-action="completionNotifications"]'), (value) => void attention.completionNotifications(
      typeof value === 'boolean' ? value : !attention.describe().completion), (copy) => ({
      label: copy.completionNotifications, modelValue: attention.describe().completion,
    }));
    register(main.querySelector('[data-action="language"]'), setLanguageMode, (copy) => ({
      modelValue: languageMode(), options: [
        { value: 'follow', label: copy.followLanguage },
        { value: 'zh', label: '简体中文' },
        { value: 'en', label: 'English' },
      ],
    }));
    if (showStartup) register(main.querySelector('[data-action="startup"]'), () => void runStartup(), (copy) => ({
      label: copy.startup, modelValue: startupEnabled(), disabled: startupUnavailable(),
    }));
    register(main.querySelector('[data-action="tps"]'), (value) => {
      toggleTps(typeof value === 'boolean' ? value : !overview().tpsVisible);
      render();
    }, (copy) => ({ label: copy.tps, modelValue: overview().tpsVisible }));
    register(main.querySelector('[data-action="wideReading"]'), (value) => {
      toggleWideReading(typeof value === 'boolean' ? value : !overview().wideReading);
    }, (copy) => ({ label: copy.wideReading, modelValue: Boolean(overview().wideReading) }));
    const picker = main.querySelector('[data-settings-file]');
    const replace = main.querySelector('[data-replace-snippets]');
    register(main.querySelector('[data-action="exportPreferences"]'), () => exportPreferences(main.querySelector('[data-include-snippets]').checked),
      copy => ({ label: copy.exportPreferences }));
    register(main.querySelector('[data-action="importPreferences"]'), () => picker.click(), copy => ({ label: copy.importPreferences, disabled: applying }));
    register(main.querySelector('[data-action="cancelImport"]'), () => {
      importPlan = undefined;
      render();
      node('[data-action="importPreferences"]')?.focus();
    }, copy => ({ label: copy.cancelImport, disabled: applying }));
    register(main.querySelector('[data-action="applyImport"]'), async () => {
      if (!importPlan || applying || current !== 'settings') return;
      const revision = ++importRevision;
      const plan = importPlan;
      applying = true;
      render();
      try {
        await plan.apply(replace.checked);
        if (revision === importRevision) settingsImport = 'preferencesImported';
      } catch (error) {
        if (revision === importRevision) settingsImport = error.message === 'snippets-changed' ? 'snippetsChanged' : 'importFailed';
      } finally {
        applying = false;
        if (revision === importRevision) {
          importPlan = undefined;
          render();
          node('[data-action="importPreferences"]')?.focus();
        }
      }
    }, copy => ({ label: copy.applyImport, variant: 'primary', disabled: applying }));
    picker.onchange = async () => {
      const file = picker.files[0];
      picker.value = '';
      if (!file || applying || current !== 'settings') return;
      const revision = ++importRevision;
      settingsImport = importPlan = undefined;
      replace.checked = false;
      render();
      try {
        if (file.size > 128 * 1024) throw new Error('invalid-settings-import');
        const text = await file.text();
        if (revision !== importRevision || current !== 'settings') return;
        importPlan = previewPreferences(JSON.parse(text));
      } catch { if (revision === importRevision) settingsImport = 'preferencesInvalid'; }
      render();
      if (importPlan) node('[data-action="cancelImport"]')?.focus();
    };
    register(main.querySelector('[data-action="check"]'), () => updateWaiting() ? reloadNow?.() : void runUpdateAction(canInstallUpdate() ? 'install' : 'check'), (copy) => ({
      label: updateWaiting() ? copy.reloadNow : canInstallUpdate() ? copy.installUpdate : copy.check,
      disabled: !updateWaiting() && (updateUnavailable() || updatePending() ||
        ['checking', 'installing'].includes(status?.phase)),
      variant: 'secondary',
    }));
    for (const action of ['tryUpdate', 'rollback']) {
      const rollback = action === 'rollback';
      register(main.querySelector(`[data-action="${action}"]`), () => {
        const tag = rollback ? status?.rollbackTag : status?.tag;
        if (!tag || updateUnavailable() || updatePending() || updateWaiting()) return;
        const zh = language() === 'zh';
        const message = rollback
          ? (zh ? `回退到 ${tag}？安装前会关闭自动安装，之后可手动开启。`
            : `Roll back to ${tag}? Automatic installation will be turned off before installing. You can enable it again later.`)
          : (zh ? `${tag} 尚未验证当前客户端，部分功能可能不可用。仍要安装吗？`
            : `${tag} is unverified on this build. Some features may be unavailable. Install anyway?`);
        if (window.confirm(message)) void runUpdateAction(rollback ? 'rollback' : 'install', tag);
      }, copy => ({
        label: rollback ? `${copy.rollback} ${status?.rollbackTag ?? ''}` : copy.tryUpdate,
        disabled: updateUnavailable() || updatePending() || ['checking', 'installing'].includes(status?.phase),
        hidden: updateWaiting() || statusUnavailable || (rollback ? !status?.rollbackTag : status?.phase !== 'unverified'),
        variant: 'secondary',
      }));
    }
    register(main.querySelector('[data-action="recover"]'), () => void runRecovery(), () => ({
      label: recoveryWords[language()].action, disabled: recovering,
      hidden: !recovering && (!maintenance || maintenance.healthy), variant: 'secondary',
    }));
    register(main.querySelector('[data-action="checkConfig"]'), () => void configRepair?.checkManually(), (copy) => {
      const state = configRepair?.describe();
      return {
        label: state?.checking ? copy.configRepairChecking : copy.configRepairCheck,
        disabled: !configRepair || Boolean(state?.checking || state?.busy),
        hidden: Boolean(features && !features.active('settings.config-repair')),
        variant: 'secondary',
      };
    });
    register(main.querySelector('[data-action="automatic"]'), () => void runUpdateAction('automatic'), (copy) => ({
      label: copy.automatic, modelValue: Boolean(status?.enabled), disabled: updateUnavailable(),
    }));
    register(main.querySelector('[data-action="automaticInstall"]'), () => void runUpdateAction('automaticInstall'), (copy) => ({
      label: copy.automaticInstall, modelValue: Boolean(status?.autoInstall), disabled: updateUnavailable() || typeof status?.autoInstall !== 'boolean',
    }));
    main.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    return main;
  }

  function paintControls(copy) {
    for (const control of controls) {
      const { attributes, details, fallback, activate } = control;
      const data = details(copy);
      const toggle = typeof data.modelValue === 'boolean';
      const component = data.options ? 'SegmentedControl' : toggle ? 'Switch' : 'Button';
      control.data = data;
      if (!control.view) control.view = nativeUi.replace(fallback, component, (api) => {
        const { label, hidden, disabled, modelValue, options, variant, selected, icon } = control.data;
        const props = { ...attributes, hidden, disabled };
        if (options) return api.vnode(api.SegmentedControl, { ...props, size: 'sm', modelValue, options, 'onUpdate:modelValue': activate });
        if (toggle) return api.vnode(api.Switch, { ...props, label, modelValue, 'onUpdate:modelValue': activate });
        // Desktop 1.7 has xs/md/lg buttons. Quiet actions use the same spacing as the native settings list.
        return api.vnode(api.Button, { ...props, size: 'md', variant: variant ?? 'secondary', icon,
          class: [props.class, { 'xtools-quiet': !variant }], 'aria-current': selected ? 'page' : undefined,
          onClick: activate }, { default: () => label });
      });
      if (control.view) control.view.update();
      else {
        fallback.hidden = data.hidden;
        fallback.disabled = data.disabled;
        if (data.options) {
          for (const [index, option] of data.options.entries()) setText(fallback.options[index], option.label);
          fallback.value = data.modelValue;
        } else if (toggle) fallback.setAttribute('aria-checked', String(data.modelValue));
        else {
          setText(fallback, data.label);
          fallback.classList.toggle('xtools-quiet', !data.variant);
        }
        if (data.selected) fallback.setAttribute('aria-current', 'page');
        else fallback.removeAttribute('aria-current');
      }
    }
  }

  function updateUnavailable() { return !status?.configured || statusUnavailable || requesting || recovering; }
  function updatePending() { return Boolean(requestedAt && Date.now() - requestedAt < 15_000); }
  function canInstallUpdate() { return Boolean(!statusUnavailable && status?.manualInstall && status.tag && ['available', 'failed', 'rate-limited'].includes(status.phase)); }

  async function runExport() {
    const id = activeSession();
    if (!id || exporting) return;
    exporting = true;
    exportError = undefined;
    render();
    try { await exportConversation(); }
    catch { exportError = id; }
    finally { exporting = false; render(); }
  }

  function paintHistory(history) {
    const block = node('[data-value="metricHistory"]');
    block.hidden = !history.length;
    const locale = language();
    const key = JSON.stringify([locale, history]);
    if (historyKey === key) return;
    historyKey = key;
    const rows = history.map((sample) => {
      const row = document.createElement('tr');
      const at = sample.at ? new Date(sample.at).toLocaleString(locale === 'zh' ? 'zh-CN' : 'en') : '—';
      const first = sample.firstTokenMs === undefined ? '—' :
        `${sample.firstTokenEstimated ? '≈ ' : ''}${Math.round(sample.firstTokenMs)} ms · ${timingLabel(sample.firstKind, locale) ?? ''}`;
      const cache = sample.cacheHitRate === undefined ? '—' : `${sample.cacheHitRate.toFixed(1)}%`;
      const speed = formatGenerationRate(generationRate(sample), locale);
      for (const value of [at, speed, first, cache, String(sample.tokens ?? '—')]) {
        const cell = document.createElement('td');
        setText(cell, value);
        row.append(cell);
      }
      return row;
    });
    block.querySelector('tbody').replaceChildren(...rows);
  }

  function attentionDevice(group, copy) {
    const unavailable = ['offline', 'disconnected', 'unknown'].includes(group.status);
    const name = group.name || copy.localDevice;
    const status = group.hostId ? (unavailable ? copy[group.status] : copy.online) : '';
    let note;
    if (group.status === 'loading') note = copy.loading;
    else if (group.status === 'failed') note = copy.attentionError;
    else if (group.status === 'ready' && !group.rows.length) note = group.partial ? copy.partialEmpty : copy.attentionEmpty;
    else if (group.partial) note = copy.partialAttention;
    return { name, status, note, tone: unavailable ? 'muted' : 'online' };
  }

  function paintAttention(copy) {
    const state = attention.describe();
    const list = node('[data-value="attentionList"]');
    const summary = state.notice ? copy[state.notice] : state.loading ? copy.loading : '';
    setText(node('[data-value="attentionStatus"]'), summary);

    const rowDescription = (row, strings) => [row.project,
      row.observedAt ? (row.stale ? strings.lastObserved : strings.observed) + ' ' + new Date(row.observedAt).toLocaleString(language()) : '',
    ].filter(Boolean).join(' · ');
    const key = JSON.stringify([language(), state.groups]);
    if (!attentionView && nativeUi.has('MenuItem')) attentionView = nativeUi.mount(list, ({ vnode: h, MenuItem }) => {
      const strings = labels[language()] ?? labels.en;
      return attention.describe().groups.map((group) => {
        const { name, status, note, tone } = attentionDevice(group, strings);
        return h('section', { key: group.hostId ?? 'local', class: 'xtools-attention-group', 'aria-label': name }, [
          h('div', { class: 'xtools-attention-device' }, [h('h3', null, name),
            status && h('span', { class: 'xtools-device-status', 'data-tone': tone }, status)]),
          group.rows.length ? h('div', null, group.rows.map((row) => h(MenuItem, {
            key: row.id + ':' + row.kind, role: 'button', class: 'xtools-attention-item',
            description: rowDescription(row, strings), disabled: row.stale, onClick: () => attention.open(row),
          }, { default: () => [
            h('span', { class: 'xtools-attention-title', title: row.title }, row.title || strings.unnamedChat),
            h('span', { class: 'xtools-status-label', 'data-tone': row.stale ? 'muted' : row.kind }, strings[row.kind]),
          ] }))) : null,
          note && h('p', { class: 'xtools-workspace-note' }, note),
        ]);
      });
    });
    if (key === attentionListKey && attentionView) return;
    if (attentionView) attentionView.update();
    else if (attentionListKey !== key) list.replaceChildren(...state.groups.map((group) => {
      const { name, status, note, tone } = attentionDevice(group, copy);
      const device = document.createElement('section');
      device.className = 'xtools-attention-group';
      device.setAttribute('aria-label', name);
      const header = document.createElement('div');
      header.className = 'xtools-attention-device';
      const title = document.createElement('h3');
      title.textContent = name;
      header.append(title);
      if (status) {
        const badge = document.createElement('span');
        badge.className = 'xtools-device-status';
        badge.dataset.tone = tone;
        badge.textContent = status;
        header.append(badge);
      }
      device.append(header);
      for (const item of group.rows) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'xtools-attention-item xtools-project-menu-item';
        const heading = document.createElement('span');
        heading.className = 'xtools-attention-title';
        heading.textContent = item.title || copy.unnamedChat;
        const badge = document.createElement('span');
        badge.className = 'xtools-status-label';
        badge.dataset.tone = item.stale ? 'muted' : item.kind;
        badge.textContent = copy[item.kind];
        const description = document.createElement('small');
        description.textContent = rowDescription(item, copy);
        row.append(heading, badge, description);
        row.disabled = item.stale;
        row.addEventListener('click', () => attention.open(item));
        device.append(row);
      }
      if (note) {
        const message = document.createElement('p');
        message.className = 'xtools-workspace-note';
        message.textContent = note;
        device.append(message);
      }
      return device;
    }));
    attentionListKey = key;
  }

  function paintSettings(copy) {
    const startupMessage = startupSaving ? 'startupSaving' : startupError ? 'startupFailed' : {
      on: 'startupSystem', 'other-target': 'startupOther', 'missing-target': 'startupMissing',
      conflict: 'startupConflict', unavailable: 'unavailable', unsupported: 'startupMissing',
    }[startupState] ?? (startupState === undefined ? 'loading' : undefined);
    const startupNotice = node('[data-value="startup"]');
    startupNotice.hidden = !startupMessage;
    setText(startupNotice, copy[startupMessage] ?? '');
    setText(node('[data-value="settingsImport"]'), settingsImport ? copy[settingsImport] : '');
    node('[data-import-preview]').hidden = !importPlan;
    if (importPlan) {
      const { library, changes, bookmarks: count, language: mode } = importPlan;
      setText(node('[data-import-summary]'), [mode === 'follow' ? copy.followLanguage : mode === 'zh' ? '简体中文' : 'English',
        changes + ' ' + copy.changes, count + ' ' + copy.anchors].join(' · '));
      const replace = node('[data-replace-snippets]');
      replace.disabled = applying;
      replace.parentElement.hidden = library.incoming === undefined;
      setText(replace.nextElementSibling, library.incoming === undefined ? '' : snippetReplacementLabel(library, language()));
    }
    const channel = node('[data-action="channel"]');
    channel.value = ['beta', 'canary'].includes(status?.channel) ? status.channel : 'stable';
    channel.disabled = updateUnavailable() || ['checking', 'installing'].includes(status?.phase);
    channel.onchange = () => void runUpdateAction('channel', channel.value);
    const version = status?.installedVersion ?? document.querySelector('meta[name="kimi-code-xtools-version"]')?.content;
    const installed = (version && `v${version}`) || (status?.readyRelease && status.installed?.tag) || build;
    const retry = status?.phase === 'rate-limited' && Number.isSafeInteger(status.retryAt)
      ? new Date(status.retryAt).toLocaleString(language() === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'short', timeStyle: 'medium' })
      : undefined;
    const checkFailed = statusUnavailable || ['failed', 'rate-limited'].includes(status?.phase);
    const releaseText = statusUnavailable ? copy.unavailable : !status ? copy.loading : !status.configured ? copy.sourceMissing
      : updatePending() ? copy[requestedAction === 'check' ? 'checking' : 'installing']
      : [copy[phases[status.phase]] ?? copy.ready, status.tag, retry && `${copy.retryAfter} ${retry}`, copy[status.reason] ?? status.reason].filter(Boolean).join(' · ');
    setText(node('[data-value="release"]'), updateWaiting() ? copy.reloadWaiting
      : [releaseText, checkFailed && installed && `${copy.version} ${installed}`].filter(Boolean).join(' · '));
    const repair = status?.repair;
    const repairText = repair?.phase === 'pending-refresh' ? `${copy.pendingReload} · ${copy.pendingHint}`
      : repair?.phase === 'refreshed' ? copy.repaired
      : repair?.phase === 'unverified' ? copy.repairUnknown
      : repair?.phase === 'incompatible' ? copy.incompatible
      : repair?.phase === 'failed' ? `${copy.failed} · ${repair.reason ?? ''}` : copy.repairIdle;
    setText(node('[data-value="repair"]'), repairText);
    setText(node('[data-value="version"]'), installed || '—');
    const words = recoveryWords[language()];
    node('[data-maintenance-recovery]').hidden = !maintenance && !statusUnavailable;
    setText(node('[data-value="maintenanceTitle"]'), words.heading);
    setText(node('[data-value="maintenanceState"]'), recovering || maintenance?.recovering && !maintenance.healthy ? words.working
      : maintenance?.healthy ? words.ready : recoveryFailed ? words.failed : maintenance ? words.offline : words.unavailable);
    const last = maintenance?.lastExit;
    const lastExit = node('[data-value="maintenanceExit"]');
    lastExit.hidden = !Number.isSafeInteger(last?.exitedAt);
    if (!lastExit.hidden) {
      const when = new Date(last.exitedAt).toLocaleString(language() === 'zh' ? 'zh-CN' : 'en',
        { dateStyle: 'short', timeStyle: 'medium' });
      setText(lastExit, [words.exited + ' ' + when, words.code + ' ' + (last.exitCode ?? '—'),
        last.result === 'ready' ? words.recovered : last.result === 'failed' ? words.failed : ''].filter(Boolean).join(' · '));
    }
    const repairStatus = configRepair?.describe();
    const repairTextValue = !repairStatus ? ''
      : repairStatus.checking ? copy.configRepairChecking
      : repairStatus.mode === 'repaired' ? copy.configRepairRepaired
      : repairStatus.mode === 'issues' ? copy.configRepairIssues(repairStatus.report?.issues?.length ?? 1)
      : repairStatus.mode === 'clean' ? copy.configRepairClean
      : repairStatus.mode === 'error' ? copy.configRepairError
      : copy.configRepairIdle;
    setText(node('[data-value="configRepair"]'), repairTextValue);
    const notice = node('[data-value="actionError"]');
    notice.hidden = !actionError;
    setText(notice, actionError ? copy.actionFailed : '');
  }

  function startupEnabled() { return startupState === 'on' || startupState === 'other-target'; }
  function startupUnavailable() { return startupSaving || (!startupEnabled() && startupState !== 'off'); }

  function loadStartup() {
    if (disposed || !showStartup || startupSaving || startupLoad || Date.now() < startupNextCheck) return;
    const request = remote.desktopStartup();
    startupLoad = request;
    void request.then(({ state }) => state, () => 'unavailable').then((state) => {
      if (startupLoad !== request) return;
      startupLoad = undefined;
      startupState = state ?? 'unavailable';
      startupNextCheck = Date.now() + (state === 'unavailable' ? 5_000 : 30_000);
      render();
    });
  }

  async function runStartup() {
    if (startupUnavailable()) return;
    const enabled = !startupEnabled();
    startupLoad = undefined;
    startupSaving = true;
    startupError = false;
    render();
    try {
      const { state } = await remote.setDesktopStartup(enabled);
      if (state === 'busy') startupError = true;
      else startupState = state;
    } catch { startupError = true; }
    finally {
      startupSaving = false;
      startupNextCheck = startupError ? 0 : Date.now() + 30_000;
      if (!disposed) {
        render();
        if (startupError && current === 'settings') loadStartup();
      }
    }
  }

  function loadStatus() {
    if (current !== 'settings') return;
    loadStartup();
    if (loadingStatus) return loadingStatus;
    loadingStatus = Promise.allSettled([remote.releaseStatus(), remote.maintenanceStatus()]).then(([release, service]) => {
      maintenance = service.status === 'fulfilled' ? service.value : undefined;
      statusUnavailable = release.status === 'rejected' || maintenance?.healthy === false;
      if (release.status === 'fulfilled') {
        status = release.value;
        if (status.checkedAt >= requestedAt) requestedAt = 0;
      }
      if (maintenance?.healthy) recoveryFailed = false;
    }).finally(() => {
      loadingStatus = undefined;
      render();
    });
    return loadingStatus;
  }

  async function runRecovery() {
    if (recovering || maintenance?.healthy || !maintenance) return;
    recovering = true;
    recoveryFailed = false;
    render();
    try {
      const result = await remote.recoverMaintenance();
      startupNextCheck = 0;
      await loadingStatus;
      await loadStatus();
      recoveryFailed = !result.healthy && !maintenance?.healthy;
    } catch { recoveryFailed = true; }
    finally { recovering = false; render(); }
  }

  async function runUpdateAction(action, value) {
    if (updateUnavailable()) return;
    requesting = true;
    actionError = false;
    render();
    try {
      if (['check', 'install', 'rollback'].includes(action)) {
        requestedAt = Date.now();
        requestedAction = action;
        if (action === 'rollback') await remote.rollbackUpdate(value);
        else if (action === 'install') await remote.installUpdate(value);
        else await remote.checkForUpdate();
      } else if (action === 'channel') status = await remote.setUpdateChannel(value);
      else if (action === 'automatic') status = await remote.setAutomaticUpdates(!status.enabled);
      else status = await remote.setAutomaticInstallation(!status.autoInstall);
    } catch {
      actionError = true;
      requestedAt = 0;
    } finally {
      requesting = false;
      render();
      await loadStatus();
    }
  }

  function render() {
    const next = current && app.querySelector('.app-shell > .app');
    if (renderedView === 'settings' && (!next || current !== 'settings')) {
      ++importRevision;
      importPlan = settingsImport = undefined;
    }
    if (!next) {
      attention.visible(false);
      requestPage?.visible(false);
      sessionTools?.visible(false);
      cliImportPage?.visible(false);
      quotaCard?.visible(false);
      insights?.visible(false);
      localSearch?.visible(false);
      workflowPage?.visible();
      host?.removeAttribute('data-xtools-workspace-active');
      host = undefined;
      if (page) page.hidden = true;
    } else {
      if (!page) page = buildPage();
      if (host !== next) {
        host?.removeAttribute('data-xtools-workspace-active');
        host = next;
        host.append(page);
      }
      host.setAttribute('data-xtools-workspace-active', '');
      page.hidden = false;
      const locale = language();
      const copy = labels[locale] ?? labels.en;
      const remoteVisible = !features || features.active('remote.sidebar');
      const attentionVisible = !features || features.active('remote.attention');
      const requestsVisible = Boolean(requestPage && (!features || features.active('metrics.requests')));
      const toolsVisible = Boolean(sessionTools && (!features || features.active('chat.session-tools')));
      const importVisible = Boolean(cliImportPage && (!features || features.active('chat.cli-import')));
      if ((!remoteVisible && current === 'remote') || (!attentionVisible && current === 'attention') ||
          (!requestsVisible && current === 'requests') || (!toolsVisible && current === 'sessions') ||
          (!importVisible && current === 'cli-import') || (current === 'local-search' && !features?.active('chat.full-search'))) {
        current = 'overview'; storeView();
      }
      attention.visible(current === 'attention');
      requestPage?.visible(current === 'requests');
      sessionTools?.visible(current === 'sessions');
      cliImportPage?.visible(current === 'cli-import');
      quotaCard?.visible(current === 'overview' && (!features || features.active('metrics.quota')));
      insights?.visible(current === 'overview' && features?.active('metrics.insights'));
      localSearch?.visible(current === 'local-search');
      workflowPage?.visible(current === 'settings' || current === 'features' ? current : undefined);
      for (const element of page.querySelectorAll('[data-requires]')) {
        element.hidden = Boolean(features && !features.active(element.dataset.requires));
      }
      if (locale !== previousLanguage) {
        previousLanguage = locale;
        page.lang = locale === 'zh' ? 'zh-CN' : 'en';
        node('.xtools-workspace-nav').setAttribute('aria-label', copy.navigation);
        for (const element of page.querySelectorAll('[data-copy]')) setText(element, copy[element.dataset.copy]);
      }
      paintControls(copy);
      renderDuplicates(locale, features?.active('metrics.duplicate-projects'));
      for (const section of page.querySelectorAll('[data-xtools-section]')) section.hidden = section.dataset.xtoolsSection !== current;
      if (current === 'overview') {
        const { badge, detail, firstToken, firstTokenLabel, cacheHit, failed, history } = overview();
        setText(node('[data-copy="firstToken"]'), firstTokenLabel ?? copy.firstToken);
        setText(node('[data-value="speed"]'), badge);
        setText(node('[data-value="firstToken"]'), firstToken);
        setText(node('[data-value="cacheHit"]'), cacheHit);
        setText(node('[data-value="detail"]'), detail);
        const notice = node('[data-value="standaloneError"]');
        notice.hidden = !failed;
        setText(notice, failed ? copy.standaloneError : '');
        const exportNotice = node('[data-value="exportError"]');
        exportNotice.hidden = !exportError || exportError !== activeSession();
        setText(exportNotice, exportNotice.hidden ? '' : copy.exportFailed);
        paintHistory(history);
        quotaCard?.render();
        insights?.render();
      } else if (current === 'requests') {
        requestPage.render();
      } else if (current === 'local-search') {
        localSearch?.render();
      } else if (current === 'sessions') {
        sessionTools.render();
        bookmarks?.render();
      } else if (current === 'attention') {
        paintAttention(copy);
      } else if (current === 'remote') {
        const hostList = node('.xtools-workspace-hosts');
        if (manager.root.parentElement !== hostList) hostList.append(manager.root);
        if (renderedView !== 'remote') void remote.refresh(true);
        manager.render();
      } else if (current === 'features' || current === 'diagnostics') {
        featurePage?.render();
        if (current === 'features') workflowPage?.render();
      } else if (current === 'settings') {
        paintSettings(copy);
        workflowPage?.render();
      }
    }
    renderedView = next ? current : undefined;
    if (next && current === 'settings') {
      if (!refreshTimer) {
        startupNextCheck = 0;
        refreshTimer = window.setInterval(loadStatus, 2_500);
        void loadStatus();
      }
    } else if (refreshTimer) {
      window.clearInterval(refreshTimer);
      refreshTimer = undefined;
    }
  }

  return {
    render,
    close,
    show: select,
    dispose() {
      disposed = true;
      importRevision++;
      startupLoad = undefined;
      window.clearInterval(refreshTimer);
      refreshTimer = undefined;
      for (const { view } of controls) view?.dispose();
      attentionView?.dispose();
      requestPage?.visible(false);
      sessionTools?.dispose();
      cliImportPage?.dispose();
      quotaCard?.visible(false);
      insights?.visible(false);
      localSearch?.visible(false);
      workflowPage?.visible();
      featurePage?.dispose();
      host?.removeAttribute('data-xtools-workspace-active');
      page?.remove();
    },
    get isOpen() { return Boolean(current); },
    toggle() {
      if (current) close();
      else {
        select('overview');
        node('[data-xtools-view="overview"]')?.focus();
      }
    },
  };
}
