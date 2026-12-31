import { containsSecrets } from './secret-redaction.mjs';

export const featureVersion = 1;
export const featureStorageKey = (portable, canary) => 'kimi-code-xtools.' + (canary ? 'canary.' : '') +
  (portable ? 'portable.' : '') + 'features.v1';
export const modes = ['auto', 'on', 'off'];
export const profiles = ['standard', 'compatible', 'full', 'custom'];

export const featureDefinitions = [
  { id: 'metrics.generation', title: ['生成指标', 'Generation metrics'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'metrics.requests', title: ['请求记录', 'Request history'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'metrics.quota', title: ['账号额度与提醒', 'Account quota and reminders'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'metrics.insights', title: ['诊断与用量分析', 'Diagnostics and usage insights'], risk: 'low', restartPolicy: 'hot', dependencies: ['metrics.requests'], added: true },
  { id: 'metrics.duplicate-projects', title: ['重复项目诊断', 'Duplicate project diagnostics'], risk: 'low', restartPolicy: 'hot', dependencies: [], added: true,
    description: ['在概览和诊断中按主机列出路径重复的项目，不修改记录。', 'Show matching project paths per host in Overview and Diagnostics. Read-only.'] },
  { id: 'metrics.devices', title: ['已观察的多设备统计', 'Observed usage by device'], risk: 'low', restartPolicy: 'hot', dependencies: ['metrics.insights'], optIn: true, added: true },
  { id: 'chat.standalone', title: ['无项目会话', 'Standalone chats'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.session-tools', title: ['会话工具与书签', 'Conversation tools and bookmarks'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.cli-import', title: ['本机 CLI 会话导入', 'Local CLI session import'], risk: 'medium', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.quota-continue', title: ['额度恢复后继续', 'Continue after a quota reset'], risk: 'high', restartPolicy: 'hot', dependencies: ['metrics.quota'], added: true,
    description: ['失败会话的预约框默认未勾选，一次只能预约一个会话。仅在本机窗口聚焦、确认限流、额度换窗且队列为空时发送一次“继续”，会消耗额度。远控或状态不明时仅提醒。', 'The box starts unchecked. Select one failed chat at a time. Sending “Continue” once uses quota and requires a focused local window, a confirmed rate limit and reset, and empty queues. Remote or uncertain cases get reminders only.'] },
  { id: 'chat.orphan-sessions', title: ['孤立本地会话', 'Orphaned local sessions'], risk: 'medium', restartPolicy: 'hot', dependencies: ['chat.cli-import'], added: true,
    description: ['在「导入会话 → 来源」选择「已隐藏或孤立的本地会话」后才只读查找记录。预览会遮盖疑似密钥，仅交接为本地草稿。', 'Select “Hidden or orphaned local sessions” under Import sessions → Source for a read-only scan. Preview redacted content and hand it off as a local draft only.'] },
  { id: 'chat.project-handoff', title: ['复制对话到其他项目', 'Copy conversations to another project'], risk: 'medium', restartPolicy: 'hot', dependencies: [], added: true },
  { id: 'chat.prompt-snippets', title: ['提示词片段', 'Prompt snippets'], risk: 'low', restartPolicy: 'hot', dependencies: [], added: true },
  { id: 'chat.parallel', title: ['并行实现', 'Parallel'], risk: 'high', restartPolicy: 'hot', dependencies: [], optIn: true, added: true,
    description: ['在模型左侧点「并行 ×2」，让多个候选独立完成同一任务，比较实际差异并综合方案。本机可按需复制和自动识别验证命令。确认启动后会额外消耗额度和磁盘空间。', 'Choose Parallel ×2 beside the model to compare independent solutions and synthesize a final diff. Local projects support on-demand copies and automatic check discovery. Confirmed runs use extra quota and disk space.'] },
  { id: 'chat.advisor', title: ['执行模型与顾问', 'Execution model and advisors'], risk: 'high', restartPolicy: 'hot', dependencies: [], added: true },
  { id: 'chat.reading-width', title: ['宽屏阅读列', 'Wide conversation column'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.draft-files', title: ['草稿浏览文件', 'Browse files before sending'], risk: 'low', restartPolicy: 'hot', dependencies: [], added: true,
    description: ['在新会话输入框旁浏览所选项目。仅预览 128 KiB 以内的 UTF-8 文件。', 'Browse the selected project from a new chat. Preview UTF-8 files up to 128 KiB.'] },
  { id: 'chat.env-templates', title: ['显示环境变量模板', 'Show environment templates'], risk: 'low', restartPolicy: 'hot', dependencies: ['chat.draft-files'], added: true,
    description: ['只在草稿文件浏览器显示 .env 示例模板。预览会遮盖疑似密钥。', 'Show .env templates only in the draft browser. Mask potential secrets in previews.'] },
  { id: 'chat.project-files', title: ['引用项目文件', 'Reference project files'], risk: 'low', restartPolicy: 'hot', dependencies: [], added: true,
    description: ['从同一主机、同一项目的近期会话插入 @相对路径。只在打开时查询。', 'Insert @relative/path from recent chats on this host and project. Scans only on demand.'] },
  { id: 'chat.file-references', title: ['文件名行号跳转', 'File name and line links'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.preview-tools', title: ['文件预览增强', 'File preview tools'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.history-images', title: ['历史图片按需加载', 'On-demand history images'], risk: 'medium', restartPolicy: 'hot', dependencies: [], added: true },
  { id: 'chat.rewind', title: ['回退历史轮次', 'Rewind a conversation turn'], risk: 'high', restartPolicy: 'hot', dependencies: ['chat.session-tools'], optIn: true, added: true },
  { id: 'chat.paste', title: ['纯文本粘贴与长文本附件', 'Plain paste and long text attachments'], risk: 'medium', restartPolicy: 'hot', dependencies: [], optIn: true, added: true },
  { id: 'chat.editor-actions', title: ['文件预览外部编辑器', 'External editors from file preview'], risk: 'medium', restartPolicy: 'hot', dependencies: ['chat.preview-tools'], added: true },
  { id: 'chat.folder-drop', title: ['拖入本地项目文件夹', 'Drop a local project folder'], risk: 'medium', restartPolicy: 'hot', dependencies: [], added: true },
  { id: 'chat.full-search', title: ['本机正文与终端搜索', 'Local text and terminal search'], risk: 'medium', restartPolicy: 'hot', dependencies: [], optIn: true, added: true },
  { id: 'sidebar.project-activity', title: ['项目任务状态', 'Project activity'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'sidebar.session-order', title: ['同项目会话排序', 'Manual session ordering'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'remote.core', title: ['远控后台', 'Remote Control'], risk: 'medium', restartPolicy: 'hot', dependencies: [] },
  { id: 'remote.sessions', title: ['远端会话', 'Remote sessions'], risk: 'medium', restartPolicy: 'hot', dependencies: ['remote.core'] },
  { id: 'remote.sidebar', title: ['远程主机侧栏', 'Remote hosts sidebar'], risk: 'low', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.attention', title: ['多设备待处理', 'Cross-device attention'], risk: 'low', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.attachments', title: ['远端附件', 'Remote attachments'], risk: 'medium', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.search', title: ['跨设备搜索', 'Cross-device search'], risk: 'low', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.terminal', title: ['远端原生终端', 'Remote native terminal'], risk: 'high', restartPolicy: 'install', dependencies: ['remote.sessions'] },
  { id: 'attention.badge', title: ['任务栏与托盘状态', 'Taskbar and tray activity'], risk: 'low', restartPolicy: 'hot', dependencies: ['remote.attention'], optIn: true, added: true,
    description: ['在原生托盘显示已接入的在线主机及其待处理和最近会话。点击会话即可打开。', 'Include pending and recent chats from selected online hosts in the native tray menu. Click a chat to open it.'] },
  { id: 'attention.webhook', title: ['出站状态通知', 'Outbound status notifications'], risk: 'high', restartPolicy: 'hot', dependencies: ['remote.attention'], optIn: true, added: true },
  { id: 'appearance.tuning', title: ['紧凑排版与文字样式', 'Compact layout and typography'], risk: 'low', restartPolicy: 'hot', dependencies: [], added: true },
  { id: 'appearance.math-center', title: ['行间公式居中', 'Center display math'], risk: 'low', restartPolicy: 'hot', dependencies: [], optIn: true, added: true,
    description: ['只调整独立的 KaTeX 公式。长公式可横向滚动。', 'Center KaTeX display equations and keep wide formulas scrollable.'] },
  { id: 'appearance.user-css', title: ['本地自定义 CSS', 'Local custom CSS'], risk: 'medium', restartPolicy: 'hot', dependencies: [], optIn: true, added: true },
  { id: 'appearance.user-scripts', title: ['本地外观脚本', 'Local appearance scripts'], risk: 'high', restartPolicy: 'hot', dependencies: [], optIn: true, added: true },
  { id: 'settings.model-refresh', title: ['配置变化后刷新本机模型', 'Refresh local models on config changes'], risk: 'low', restartPolicy: 'hot', dependencies: [], added: true,
    description: ['返回窗口或定期检查 config.toml。仅更新本机模型列表，不切换所选主机。', 'Check config.toml on focus and periodically. Refresh only the local catalog without switching hosts.'] },
  { id: 'settings.config-repair', title: ['配置异常检测与修复', 'Config deprecation repair'], risk: 'low', restartPolicy: 'hot', dependencies: [], added: true },
  { id: 'settings.webdav', title: ['WebDAV 设置同步', 'WebDAV settings sync'], risk: 'high', restartPolicy: 'hot', dependencies: [], optIn: true, added: true },
];

export const editorChoices = ['default', 'code', 'cursor'];
export const appearanceFonts = ['system', 'sans-serif', 'serif', 'monospace'];
export const appearanceWeights = ['system', 400, 450, 500, 550, 600, 650, 700];
export function workflowOptions(value) {
  return {
    pasteLimit: Number.isInteger(value?.pasteLimit) ? Math.min(100_000, Math.max(500, value.pasteLimit)) : 8_000,
    editor: editorChoices.includes(value?.editor) ? value.editor : 'default',
    compact: value?.compact === true,
    bubble: typeof value?.bubble === 'string' && /^#[0-9a-f]{6}$/i.test(value.bubble) ? value.bubble.toLowerCase() : '',
    font: appearanceFonts.includes(value?.font) ? value.font : 'system',
    weight: appearanceWeights.includes(value?.weight) ? value.weight : 'system',
  };
}

export function featurePreset(profile = 'standard', { terminalInstalled = false, metricsHidden = false } = {}) {
  return {
    version: featureVersion,
    profile,
    updatedAt: 0,
    features: Object.fromEntries(featureDefinitions.map(({ id, optIn }) => {
      if (optIn) return [id, 'off'];
      if (profile === 'compatible' && id.startsWith('remote.')) return [id, 'off'];
      if (profile === 'full') return [id, 'on'];
      if (id === 'chat.reading-width') return [id, 'off'];
      if (id === 'remote.terminal') return [id, terminalInstalled ? 'auto' : 'off'];
      if (id === 'metrics.generation' && metricsHidden) return [id, 'off'];
      return [id, ['chat.standalone', 'chat.advisor'].includes(id) ? 'on' : 'auto'];
    })),
  };
}

export function normalizeFeatures(value, previous) {
  if (value?.version !== featureVersion || !profiles.includes(value.profile) ||
      !value.features || typeof value.features !== 'object' || Array.isArray(value.features)) return null;
  const defaults = featurePreset(value.profile);
  return {
    version: featureVersion, profile: value.profile,
    updatedAt: Number.isSafeInteger(value.updatedAt) && value.updatedAt >= 0 ? value.updatedAt : 0,
    features: Object.fromEntries(featureDefinitions.map(({ id }) => [
      id, modes.includes(value.features[id]) ? value.features[id] : previous?.features?.[id] ?? defaults.features[id],
    ])),
    ...(value.options || previous?.options ? { options: workflowOptions(value.options ?? previous.options) } : {}),
  };
}

export function setFeatureMode(settings, id, mode) {
  if (!Object.hasOwn(settings.features, id) || !modes.includes(mode)) return settings;
  return { ...settings, profile: 'custom', updatedAt: Date.now(), features: { ...settings.features, [id]: mode } };
}

const portableLanguages = ['follow', 'zh', 'en'];

export const snippetLimits = { count: 20, title: 64, content: 800, bytes: 16 * 1024 };

const anchorPart = /^[\w.@:+/-]{1,180}$/;
export function portableBookmarkAnchors(value) {
  return (Array.isArray(value) ? value : []).filter((item) => typeof item?.session === 'string' &&
    typeof item.turn === 'string' && anchorPart.test(item.session) && anchorPart.test(item.turn))
    .slice(0, 250).map(({ session, turn }) => ({ session, turn }));
}

export function validateSnippetText({ title, content } = {}) {
  if (typeof title !== 'string' || !title.trim() || title.length > snippetLimits.title || /[\x00-\x1f\x7f]/.test(title) ||
      typeof content !== 'string' || !content.trim() || content.length > snippetLimits.content || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)) {
    return 'invalid';
  }
  if (containsSecrets(title) || containsSecrets(content)) return 'secret';
}

export function normalizeSnippets(value) {
  if (!Array.isArray(value) || value.length > snippetLimits.count) return null;
  const result = [];
  const seen = new Set();
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.id) ||
        !Number.isSafeInteger(item.updatedAt) || item.updatedAt < 0 || validateSnippetText(item)) return null;
    const id = item.id.toLowerCase();
    if (seen.has(id)) return null;
    seen.add(id);
    result.push({ id, title: item.title.trim(), content: item.content, updatedAt: item.updatedAt });
  }
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > snippetLimits.bytes) return null;
  return result.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

export function exportSettings(settings, language, snippets) {
  return { format: 'kimi-code-xtools-settings', version: featureVersion,
    profile: profiles.includes(settings.profile) ? settings.profile : 'custom',
    language: portableLanguages.includes(language) ? language : 'follow',
    features: Object.fromEntries(featureDefinitions.flatMap(({ id }) => modes.includes(settings.features[id]) ? [[id, settings.features[id]]] : [])),
    ...(settings.options ? { options: workflowOptions(settings.options) } : {}),
    ...(snippets === undefined ? {} : { snippets: normalizeSnippets(snippets) ?? [] }) };
}

export function importSettings(value, current) {
  if (value?.format !== 'kimi-code-xtools-settings' || !portableLanguages.includes(value.language) ||
      featureDefinitions.some(({ id }) => Object.hasOwn(value?.features ?? {}, id) && !modes.includes(value.features[id]))) return null;
  const settings = normalizeFeatures(value, current);
  const snippets = Object.hasOwn(value, 'snippets') ? normalizeSnippets(value.snippets) : undefined;
  return settings && snippets !== null ? { settings, language: value.language, ...(snippets === undefined ? {} : { snippets }) } : null;
}
