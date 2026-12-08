export const featureVersion = 1;
export const modes = ['auto', 'on', 'off'];
export const profiles = ['standard', 'compatible', 'full', 'custom'];

export const featureDefinitions = [
  { id: 'metrics.generation', title: ['生成指标', 'Generation metrics'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'metrics.requests', title: ['请求记录', 'Request history'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'metrics.quota', title: ['账号额度与提醒', 'Account quota and reminders'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.standalone', title: ['无项目会话', 'Standalone chats'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.session-tools', title: ['会话工具与书签', 'Conversation tools and bookmarks'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.cli-import', title: ['本机 CLI 会话导入', 'Local CLI session import'], risk: 'medium', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.reading-width', title: ['宽屏阅读列', 'Wide conversation column'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.file-references', title: ['文件名行号跳转', 'File name and line links'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'chat.preview-tools', title: ['文件预览增强', 'File preview tools'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'sidebar.project-activity', title: ['项目任务状态', 'Project activity'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'sidebar.session-order', title: ['同项目会话排序', 'Manual session ordering'], risk: 'low', restartPolicy: 'hot', dependencies: [] },
  { id: 'remote.core', title: ['远控后台', 'Remote Control'], risk: 'medium', restartPolicy: 'hot', dependencies: [] },
  { id: 'remote.sessions', title: ['远端会话', 'Remote sessions'], risk: 'medium', restartPolicy: 'hot', dependencies: ['remote.core'] },
  { id: 'remote.sidebar', title: ['远程主机侧栏', 'Remote hosts sidebar'], risk: 'low', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.attention', title: ['多设备待处理', 'Cross-device attention'], risk: 'low', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.attachments', title: ['远端附件', 'Remote attachments'], risk: 'medium', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.search', title: ['跨设备搜索', 'Cross-device search'], risk: 'low', restartPolicy: 'hot', dependencies: ['remote.sessions'] },
  { id: 'remote.terminal', title: ['远端原生终端', 'Remote native terminal'], risk: 'high', restartPolicy: 'install', dependencies: ['remote.sessions'] },
];

export function featurePreset(profile = 'standard', { terminalInstalled = false, metricsHidden = false } = {}) {
  return {
    version: featureVersion,
    profile,
    updatedAt: 0,
    features: Object.fromEntries(featureDefinitions.map(({ id }) => {
      if (profile === 'compatible' && id.startsWith('remote.')) return [id, 'off'];
      if (profile === 'full') return [id, 'on'];
      if (id === 'chat.reading-width') return [id, 'off'];
      if (id === 'remote.terminal') return [id, terminalInstalled ? 'auto' : 'off'];
      if (id === 'metrics.generation' && metricsHidden) return [id, 'off'];
      return [id, id === 'chat.standalone' ? 'on' : 'auto'];
    })),
  };
}

export function normalizeFeatures(value, previous) {
  if (value?.version !== featureVersion || !profiles.includes(value.profile) ||
      !value.features || typeof value.features !== 'object' || Array.isArray(value.features)) return null;
  const defaults = previous ?? featurePreset(value.profile);
  return {
    version: featureVersion, profile: value.profile,
    updatedAt: Number.isSafeInteger(value.updatedAt) && value.updatedAt >= 0 ? value.updatedAt : 0,
    features: Object.fromEntries(featureDefinitions.map(({ id }) => [
      id, modes.includes(value.features[id]) ? value.features[id] : defaults.features[id],
    ])),
  };
}

export function setFeatureMode(settings, id, mode) {
  if (!Object.hasOwn(settings.features, id) || !modes.includes(mode)) return settings;
  return { ...settings, profile: 'custom', updatedAt: Date.now(), features: { ...settings.features, [id]: mode } };
}

const portableLanguages = ['follow', 'zh', 'en'];

export function exportSettings(settings, language) {
  return { format: 'kimi-code-xtools-settings', version: featureVersion,
    profile: profiles.includes(settings.profile) ? settings.profile : 'custom',
    language: portableLanguages.includes(language) ? language : 'follow',
    features: Object.fromEntries(featureDefinitions.flatMap(({ id }) => modes.includes(settings.features[id]) ? [[id, settings.features[id]]] : [])) };
}

export function importSettings(value, current) {
  if (value?.format !== 'kimi-code-xtools-settings' || !portableLanguages.includes(value.language) ||
      featureDefinitions.some(({ id }) => Object.hasOwn(value?.features ?? {}, id) && !modes.includes(value.features[id]))) return null;
  const settings = normalizeFeatures(value, current);
  return settings && { settings, language: value.language };
}
