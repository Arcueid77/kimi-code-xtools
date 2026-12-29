import { lineIcon } from './native-ui.mjs';
import { featureDefinitions, modes, profiles } from './feature-config.mjs';
import { desktopSupport } from './compatibility.mjs';
import { cliSources } from './cli-sources.mjs';

const words = {
  zh: {
    search: '查找功能', noMatches: '没有匹配的功能。',
    usage: '诊断与用量', conversation: '会话与编辑', devices: '远程主机与提醒', preferences: '外观与配置',
    profile: '预设', standard: '推荐', compatible: '本机增强', custom: '自定义',
    auto: '自动', on: '开启', off: '关闭', recommended: '恢复推荐设置', probe: '重新探测',
    disable: '全部关闭', explainRestart: '更改启动期功能后请重开客户端。', dependencies: '依赖',
    safe: '进入硬安全模式', export: '导出诊断', failedSafe: '请在安装包目录运行 .\\Install.cmd --safe on，源码版用 npm run desktop:safe -- on。',
    failedSafeLauncher: '请从 XTools 启动入口传入 --safe。',
    localOnly: '已保存在客户端。维护后台恢复后可重新保存。',
    running: '运行中', disabled: '已关闭', unsupported: '不兼容', unverified: '未验证', degraded: '降级运行',
    'dependency-disabled': '依赖已停用', superseded: '已有官方功能', failed: '启动失败', 'restart-required': '需要重启',
    'native-account-devices': '当前 Desktop 已提供账号设备。',
    'native-hosts-incompatible': '返回的主机能力与远端适配不匹配。',
    'missing-native-store': '缺少所需的官方 Store 或操作。',
    'missing-network-api': '缺少所需的网络接口。',
    'waiting-for-sidebar': '等待侧栏挂载。',
    'waiting-for-bridge': '等待远控后台。',
    'native-controls-unavailable': '当前客户端的设备管理控件未通过探测。',
    'native-initializing': '等待官方界面初始化。',
    'login-required': '请登录 Kimi 账号。',
    'terminal-apply': '安装包运行 .\\Install.cmd --terminal on，源码版用 npm run desktop:configure -- --terminal on，然后重开客户端。',
    'terminal-remove': '安装包运行 .\\Install.cmd --terminal off，源码版用 npm run desktop:configure -- --terminal off，然后重开客户端。',
    'terminal-hook-missing': '未找到当前客户端的终端初始化结构。',
    'runtime-terminal-unavailable': '启动器模式尚未接入远端原生终端。',
    'missing-native-terminal': '当前客户端未提供原生终端。',
    'missing-local-kap': '缺少本机 KAP。原生字段和历史操作不可用。',
    'missing-native-composer': '当前客户端缺少可用的原生输入框能力。',
    'missing-history-images': '无法接入当前客户端的历史图片组件，沿用原生加载。',
    'history-images': '重新打开会话后生效。少于 5 张时进入视口加载，更多图片可逐张或批量加载。',
    'undo-unverified': '此客户端版本的轮次回退未验证。可继续使用原生分叉。',
    'native-folder-drop': '可将本地文件夹拖到原生项目侧栏。',
    'native-turn-undo': '在可撤回的用户消息旁点击「撤回消息」。确认后原文会放回输入框，文件变更保留。',
    'missing-native-folder-drop': '未确认当前客户端的原生文件夹拖入能力。',
    'unverified-folder-drop': '已找到文件路径接口，当前版本的文件夹拖入尚未验证。',
    'missing-project-refresh': '缺少原生项目刷新接口。远程会话仍可用，项目列表可能需要重载。',
    'missing-native-badge': '当前平台或客户端缺少已确认的原生角标接入。',
    'workflow-helper-unavailable': '新版维护后台未就绪。',
    'secure-storage-unavailable': '本机系统凭据库不可用。请确认凭据库已解锁，Linux 还需可用的 Secret Service。',
    'style-sandbox-unavailable': '此客户端缺少离线样式沙箱。',
    'missing-dialog-api': '当前环境不支持弹窗能力。',
    'session-circuit-open': '连续异常后已停用，可重新探测。',
    'hook-conflict': '网络接口已被其他工具替换。',
  },
  en: {
    search: 'Find a feature', noMatches: 'No matching features.',
    usage: 'Diagnostics and usage', conversation: 'Chat and editing', devices: 'Remote hosts and alerts', preferences: 'Appearance and configuration',
    profile: 'Preset', standard: 'Recommended', compatible: 'Local only', custom: 'Custom',
    auto: 'Auto', on: 'On', off: 'Off', recommended: 'Restore recommended', probe: 'Run compatibility checks',
    disable: 'Turn all off', explainRestart: 'Reopen Desktop after changing startup features.', dependencies: 'Requires',
    safe: 'Enter hard safe mode', export: 'Export diagnostics', failedSafe: 'Run .\\Install.cmd --safe on in the extracted installer folder or npm run desktop:safe -- on from source.',
    failedSafeLauncher: 'Run the XTools launcher with --safe.',
    localOnly: 'Saved in this client. Save again when the helper reconnects.',
    running: 'Running', disabled: 'Disabled', unsupported: 'Unsupported', unverified: 'Unverified', degraded: 'Degraded',
    'dependency-disabled': 'Dependency disabled', superseded: 'Superseded', failed: 'Failed', 'restart-required': 'Restart required',
    'native-account-devices': 'This Desktop has native account devices.',
    'native-hosts-incompatible': 'The native hosts response is incompatible.',
    'missing-native-store': 'A required native store or operation is missing.',
    'missing-network-api': 'A required network interface is missing.',
    'waiting-for-sidebar': 'Waiting for the sidebar to mount.',
    'waiting-for-bridge': 'Waiting for the Remote Control bridge.',
    'native-controls-unavailable': 'Native device controls could not be detected.',
    'native-initializing': 'Waiting for the native interface.',
    'login-required': 'Sign in to your Kimi account.',
    'terminal-apply': 'Run .\\Install.cmd --terminal on in the installer folder or npm run desktop:configure -- --terminal on from source, then reopen Desktop.',
    'terminal-remove': 'Run .\\Install.cmd --terminal off in the installer folder or npm run desktop:configure -- --terminal off from source, then reopen Desktop.',
    'terminal-hook-missing': 'This Desktop terminal initialization was not recognized.',
    'runtime-terminal-unavailable': 'Remote native terminals are unavailable in launcher mode.',
    'missing-native-terminal': 'Native terminal support is unavailable.',
    'missing-local-kap': 'Local KAP is unavailable. Native fields and history actions are limited.',
    'missing-native-composer': 'The native composer capability is unavailable.',
    'missing-history-images': 'The history image component is unavailable. Desktop will load images as usual.',
    'history-images': 'Reopen the chat to apply. Fewer than 5 images load when visible. For larger sets, load one or all.',
    'undo-unverified': 'Turn rewind is unverified for this client. Use the native Fork action.',
    'native-folder-drop': 'Drop a local folder onto the native project sidebar.',
    'native-turn-undo': 'Choose Undo message beside an eligible user message. Confirm to restore the text to the composer. File changes are kept.',
    'missing-native-folder-drop': 'Native folder drop support could not be confirmed.',
    'unverified-folder-drop': 'The file API is present. Folder drop has not been verified on this build.',
    'missing-project-refresh': 'Native project refresh unavailable. Remote sessions remain available, but the list may need a reload.',
    'missing-native-badge': 'A supported native badge integration was not found.',
    'workflow-helper-unavailable': 'The updated maintenance helper is unavailable.',
    'secure-storage-unavailable': 'OS secure storage is unavailable. Unlock the credential store. Linux requires an accessible Secret Service.',
    'style-sandbox-unavailable': 'The local style sandbox is unavailable.',
    'missing-dialog-api': 'Modal dialog support is unavailable.',
    'session-circuit-open': 'Disabled after consecutive errors. Run compatibility checks to retry.',
    'hook-conflict': 'Another tool has replaced the network interface.',
  },
};

const groupByModule = {
  metrics: 'usage', chat: 'conversation', sidebar: 'conversation',
  remote: 'devices', attention: 'devices', appearance: 'preferences', settings: 'preferences',
};

const featureKeywords = {
  'metrics.generation': 'TPS tok/s TTFT 生成速度 首响应 首字等待 上下文占用 缓存命中率 first response context usage cache hit speed',
  'metrics.requests': '请求与错误 失败 request errors',
  'metrics.insights': '缓存骤降 上下文压缩 额度曲线 热力图 cache drops context compaction quota heatmap',
  'metrics.quota': '用量 剩余 10% usage',
  'chat.standalone': '不关联项目 no project',
  'chat.cli-import': '导入会话 交接 import sessions handoff Kimi Code ' +
    Object.entries(cliSources).map(([id, name]) => [id, name, name.replaceAll(' ', '')].join(' ')).join(' '),
  'chat.project-handoff': '跨项目 交接 handoff',
  'chat.parallel': '并行 多模型 并行实现 评审 工作树 parallel worktree',
  'chat.advisor': '双模型 顾问模型 自动审阅 复核 咨询 advisor review second opinion',
  'chat.preview-tools': 'Git Diff 查找 搜索 Ctrl+F Command+F find search',
  'chat.history-images': '历史图片 懒加载 按需加载 远端卡顿 截图 lazy load images screenshots',
  'chat.full-search': '本机正文搜索 搜索本机正文 历史搜索 全文搜索 local text search history',
  'chat.rewind': '撤销 undo',
  'remote.attention': '等待审批 跨设备待处理 approvals',
  'remote.sidebar': '远程主机 管理 remote hosts',
  'remote.terminal': '远程终端 SSH',
  'attention.webhook': 'Webhook 飞书 企业微信',
  'settings.config-repair': 'config.toml loop_control max_retries_per_step max_attempts_per_step max_steps_per_run max_steps_per_turn 配置 告警 修复 弃用 deprecated',
};

export function matchesFeature({ id, title }, query, detail) {
  const normalize = text => text.normalize('NFKC').toLowerCase();
  const haystack = normalize([id, ...title, featureKeywords[id], detail].join(' '));
  return normalize(query).trim().split(/\s+/).every(term => haystack.includes(term));
}

export function createFeaturePage(document, api, language, nativeUi, details = {}) {
  const definitions = new Map(featureDefinitions.map((feature) => [feature.id, feature]));
  const root = document.createElement('div');
  const summary = document.createElement('div');
  const compatibility = document.createElement('p');
  compatibility.className = 'xtools-workspace-note';
  const info = document.createElement('p');
  info.className = 'xtools-workspace-note';
  info.setAttribute('role', 'status');
  const table = document.createElement('div');
  table.className = 'xtools-feature-catalog';
  const searchField = document.createElement('label');
  searchField.className = 'xtools-feature-search';
  const searchLabel = document.createElement('span');
  const search = document.createElement('input');
  search.type = 'search';
  search.maxLength = 120;
  searchField.append(searchLabel, lineIcon(document, 'search'), search);
  const noMatches = document.createElement('p');
  noMatches.className = 'xtools-workspace-note xtools-empty-state';
  noMatches.setAttribute('role', 'status');
  const groups = new Map();
  const diagnostics = document.createElement('div');
  const output = document.createElement('pre');
  output.className = 'xtools-feature-diagnostics';
  const rows = new Map();
  const buttons = [];
  let updated = '';
  let note = '';

  function button(action) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'xtools-workspace-button';
    node.addEventListener('click', action);
    buttons.push({ node, action });
    return node;
  }

  function select(options, action) {
    const control = document.createElement('select');
    control.className = 'xtools-feature-select';
    for (const value of options) {
      const option = document.createElement('option');
      option.value = value;
      control.append(option);
    }
    control.addEventListener('change', () => { note = ''; action(control.value); });
    return control;
  }

  // Keep reading legacy "full" profiles without silently changing any flags.
  const preset = select(profiles.filter(value => value !== 'full'), value => void api.preset(value));
  const profile = document.createElement('label');
  const profileLabel = document.createElement('span');
  profile.append(profileLabel, preset);
  const recommended = button(() => { note = ''; void api.preset('standard'); });
  const probe = button(() => { note = ''; void api.probe(); });
  const disable = button(() => { note = ''; void api.disableAll(); });
  const safe = button(async () => { if (!(await api.safe())) { note = 'failedSafe'; render(); } });
  summary.className = 'xtools-feature-actions';
  disable.classList.add('xtools-danger');
  summary.append(profile, recommended, probe, disable);
  root.append(searchField, summary, compatibility, info, table, noMatches);
  const download = button(() => {
    const url = URL.createObjectURL(new Blob([output.textContent], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'xtools-diagnostics.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const actions = document.createElement('div');
  actions.className = 'xtools-feature-actions';
  actions.append(download, safe);
  diagnostics.append(actions, output);

  for (const group of new Set(Object.values(groupByModule))) {
    const section = document.createElement('section');
    const heading = document.createElement('h3');
    heading.id = 'xtools-feature-group-' + group;
    section.setAttribute('aria-labelledby', heading.id);
    const list = document.createElement('div');
    list.className = 'xtools-workspace-group xtools-feature-list';
    section.append(heading, list);
    table.append(section);
    groups.set(group, { section, heading, list });
  }

  const advisor = document.createElement('div');
  advisor.className = 'xtools-workflow-actions xtools-advisor-settings';
  const configure = button(() => {
    advisorStatus.textContent = api.openAdvisor?.() ? '' : language() === 'zh'
      ? '请确认账号已就绪，并选择本机或已连接的 XTools 远程主机。'
      : 'Check the account and choose a local or connected XTools remote host.';
  });
  const advisorStatus = document.createElement('span');
  advisorStatus.setAttribute('role', 'status');
  advisor.append(configure, advisorStatus);
  for (const { id } of featureDefinitions) {
    const row = document.createElement('div');
    row.className = 'xtools-workspace-row';
    const caption = document.createElement('div');
    const title = document.createElement('span');
    title.id = 'xtools-feature-' + id;
    const detail = document.createElement('p');
    caption.append(title, detail);
    const mode = select(modes, (value) => void api.mode(id, value));
    row.append(caption, mode);
    let entry = row;
    const extra = id === 'chat.advisor' ? advisor : details[id];
    if (extra) {
      const panel = document.createElement('section');
      panel.className = 'xtools-feature-panel';
      panel.dataset.xtoolsFeature = id;
      panel.setAttribute('aria-labelledby', title.id);
      panel.append(row, extra);
      entry = panel;
    }
    groups.get(groupByModule[id.split('.')[0]] ?? 'preferences').list.append(entry);
    rows.set(id, { title, detail, mode, entry });
  }

  function filter(copy) {
    for (const [id, { detail, entry }] of rows) {
      entry.hidden = !matchesFeature(definitions.get(id), search.value, detail.textContent);
    }
    for (const { section, list } of groups.values()) section.hidden = ![...list.children].some((child) => !child.hidden);
    noMatches.hidden = [...groups.values()].some(({ section }) => !section.hidden);
    noMatches.textContent = noMatches.hidden ? '' : copy.noMatches;
  }
  search.oninput = () => filter(words[language()] ?? words.en);

  function render() {
    const value = api.snapshot();
    const zh = language() === 'zh';
    const copy = words[zh ? 'zh' : 'en'];
    const key = JSON.stringify([value, zh, note]);
    if (updated === key && (!nativeUi.available || buttons.every(({ view }) => view))) return;
    updated = key;
    const match = desktopSupport(value.boot);
    const statusLabel = {
      matched: zh ? '前端构建已匹配' : 'Renderer build matched',
      incompatible: zh ? '已知不兼容' : 'Known incompatibility',
      unverified: zh ? '此构建未验证，按功能探测' : 'Unverified build. Probing each feature',
    };
    compatibility.textContent = [`Kimi Code ${value.boot.desktopVersion || '—'}`, statusLabel[match],
      zh ? '「运行中」表示模块已启动，实际操作需另行验证。' : 'Running means the module started. Live operations require separate verification.'].join(' · ');
    searchLabel.textContent = search.placeholder = copy.search;
    for (const [group, { heading }] of groups) heading.textContent = copy[group];
    profileLabel.textContent = copy.profile;
    preset.value = value.settings.profile === 'full' ? 'custom' : value.settings.profile;
    for (const option of preset.options) option.textContent = copy[option.value];
    recommended.textContent = copy.recommended;
    probe.textContent = copy.probe;
    disable.textContent = copy.disable;
    safe.textContent = copy.safe;
    configure.textContent = zh ? '配置顾问' : 'Configure advisors';
    advisor.hidden = value.states['chat.advisor']?.state !== 'running';
    advisorStatus.textContent = '';
    download.textContent = copy.export;
    info.textContent = copy[note === 'failedSafe' && value.boot.runtime ? 'failedSafeLauncher' : note] ??
      (!value.stored ? copy.localOnly : '');
    for (const [id, { title, detail, mode }] of rows) {
      const meta = definitions.get(id);
      const status = value.states[id];
      title.textContent = meta.title[zh ? 0 : 1];
      mode.setAttribute('aria-label', title.textContent);
      for (const option of mode.options) option.textContent = copy[option.value];
      mode.value = value.settings.features[id];
      const launcherTerminal = id === 'remote.terminal' && value.boot.runtime;
      mode.disabled = Boolean(launcherTerminal);
      const remove = id === 'remote.terminal' && value.boot.terminal && mode.value === 'off';
      const deps = meta.dependencies.map((dependency) => definitions.get(dependency).title[zh ? 0 : 1]).join(', ');
      detail.dataset.state = launcherTerminal ? 'unsupported' : status.state;
      const unverified = ['undo-unverified', 'unverified-folder-drop', 'parallel-unverified'].includes(status.reason);
      detail.textContent = [unverified ? copy.unverified : copy[detail.dataset.state],
      copy[launcherTerminal ? 'runtime-terminal-unavailable' : remove ? 'terminal-remove' : status.reason] ??
        (status.state === 'restart-required' ? copy.explainRestart : ''),
      meta.description?.[zh ? 0 : 1], deps ? `${copy.dependencies} ${deps}` : '',
      id === 'chat.advisor' && (zh ? '在输入框的模型旁显示「顾问」。默认不选顾问。咨询时会共享对话上下文并额外消耗用量。'
        : 'Show Advisor beside the model picker. No advisor is selected by default. Reviews share context and use extra tokens.')].filter(Boolean).join(' · ');
    }
    filter(copy);
    const { desktopVersion, bundle, bundleHash, revision, terminal } = value.boot;
    output.textContent = JSON.stringify({ desktopVersion, bundle, bundleHash, compatibility: match, revision, terminal,
      profile: value.settings.profile, features: value.states, hookConflicts: value.hookConflicts }, null, 2);
    for (const entry of buttons) {
      if (!entry.view) entry.view = nativeUi.replace(entry.node, 'Button', (ui) => ui.vnode(ui.Button, {
        size: 'md', variant: 'secondary', onClick: entry.action,
        icon: entry.node === download ? 'download' : entry.node === probe ? 'refresh' : undefined,
        danger: entry.node === disable,
      }, { default: () => entry.node.textContent }));
      else entry.view.update();
    }
  }
  function focusFeature(id) {
    const row = rows.get(id);
    if (!row) return;
    search.value = row.title.textContent;
    filter(words[language()] ?? words.en);
    row.mode.focus();
  }
  return { root, diagnostics, render, focusFeature, dispose() { for (const { view } of buttons) view?.dispose(); } };
}
