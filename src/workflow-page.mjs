import { appearanceFonts, appearanceWeights, editorChoices, workflowOptions } from './feature-config.mjs';
import { snippetReplacementLabel } from './prompt-snippets.mjs';

const words = {
  zh: {
    compact: '紧凑间距', bubble: '用户消息着色', reset: '恢复默认颜色', font: '对话字体', weight: '正文粗细',
    editor: '外部编辑器', paste: '长文本转换字符数', system: '跟随客户端', 'sans-serif': '无衬线', serif: '衬线',
    monospace: '等宽', default: '系统默认', code: 'VS Code', cursor: 'Cursor',
    cssNote: '将样式放在 ~/.kimi-code-xtools/appearance/custom.css。',
    scriptNote: '将脚本放在 ~/.kimi-code-xtools/appearance/user.js。脚本可使用 api.setCss 和 api.onCleanup。',
    reloadCss: '重新加载 CSS', reloadScript: '重新加载脚本', inactive: '未启用', loading: '处理中', missing: '未找到文件',
    ready: '已应用', failed: '操作失败', unsupported: '当前客户端不支持沙箱',
    webhookNote: '发送状态和匿名设备、会话代号。系统凭据库保存地址。',
    endpoint: 'HTTPS Webhook 地址', hookType: '消息格式', generic: '通用 JSON', feishu: '飞书', wecom: '企业微信',
    save: '保存连接', test: '测试连接', testSend: '发送测试', configured: '已配置', notConfigured: '未配置',
    backend: '维护后台不可用', storage: '本机安全存储不可用', dav: 'WebDAV 设置同步',
    davNote: '在「功能」页开启。上传包含可移植设置、提示词正文、SSH 别名和书签锚点。使用 HTTPS JSON 文件地址。',
    davEndpoint: 'HTTPS 配置文件地址', user: 'WebDAV 用户名', password: 'WebDAV 密码',
    pull: '下载预览', apply: '应用下载的设置', push: '上传本机设置', conflict: '配置已变化或缺少强 ETag，请重新下载并确认。',
    first: '可创建远端配置文件。', connected: '连接成功。', sent: '测试已发送。', synced: '设置已应用。', uploaded: '已保存到 WebDAV。',
    payload: '待应用字段数', aliases: 'SSH 别名', bookmarks: '书签锚点', limited: '发送过于频繁，请稍后重试。',
    changed: '本机片段已变动，请重新下载预览。', cancel: '取消预览',
  },
  en: {
    compact: 'Compact spacing', bubble: 'User message color', reset: 'Reset color',
    font: 'Conversation font', weight: 'Body weight', editor: 'External editor', paste: 'Long paste threshold in characters',
    system: 'Follow client', 'sans-serif': 'Sans serif', serif: 'Serif', monospace: 'Monospace', default: 'System default',
    code: 'VS Code', cursor: 'Cursor',
    cssNote: 'Place the stylesheet in ~/.kimi-code-xtools/appearance/custom.css.',
    scriptNote: 'Place the script in ~/.kimi-code-xtools/appearance/user.js. Scripts can use api.setCss and api.onCleanup.',
    reloadCss: 'Reload CSS', reloadScript: 'Reload script', inactive: 'Off', loading: 'Working', missing: 'File not found',
    ready: 'Applied', failed: 'Operation failed', unsupported: 'This client does not support the sandbox',
    webhookNote: 'Sends status and anonymous device and chat labels. The address is kept in OS secure storage.',
    endpoint: 'HTTPS webhook URL', hookType: 'Message format', generic: 'Generic JSON', feishu: 'Feishu', wecom: 'WeCom',
    save: 'Save connection', test: 'Test connection', testSend: 'Send test', configured: 'Configured', notConfigured: 'Not configured',
    backend: 'Maintenance helper unavailable', storage: 'OS secure storage unavailable', dav: 'WebDAV settings sync',
    davNote: 'Enable in Features. Uploads include portable settings, prompt text, SSH aliases and bookmark anchors. Use an HTTPS JSON file URL.',
    davEndpoint: 'HTTPS settings file URL', user: 'WebDAV username', password: 'WebDAV password',
    pull: 'Download preview', apply: 'Apply downloaded settings', push: 'Upload local settings',
    conflict: 'The remote settings changed or lack a strong ETag. Download and review again.',
    first: 'The remote settings file can be created.', connected: 'Connected.', sent: 'Test notification sent.', synced: 'Settings applied.', uploaded: 'Saved to WebDAV.',
    payload: 'Feature choices to apply', aliases: 'SSH aliases', bookmarks: 'Bookmark anchors', limited: 'Rate limited. Try again later.',
    changed: 'Local snippets changed. Download a new preview.', cancel: 'Cancel preview',
  },
};

export function createWorkflowPage(window, { language, nativeUi, options, saveOptions, active, control, appearance, exportPortable, previewPortable, directory = '.kimi-code-xtools' }) {
  const document = window.document;
  const labels = [], updates = [];
  let view, capability, loading, operation, preview, etag, connection;
  let epoch = 0;
  let messages = {};
  const copy = () => words[language()] ?? words.en;
  const element = (tag, key) => {
    const node = document.createElement(tag);
    if (key) labels.push(() => { node.textContent = copy()[key]; });
    return node;
  };
  const button = (key, action) => {
    const node = element('button', key);
    node.type = 'button';
    node.className = 'xtools-workspace-button';
    node.onclick = action;
    return node;
  };
  function field(box, key, input, row = false) {
    const label = element('label');
    const caption = element('span', key);
    caption.id = 'xtools-workflow-field-' + key;
    label.className = row ? 'xtools-workflow-field xtools-workspace-row' : 'xtools-workflow-field';
    input.setAttribute('aria-labelledby', caption.id);
    label.append(caption, input);
    box.append(label);
    return input;
  }
  function actions(...buttons) {
    const row = element('div');
    row.className = 'xtools-workflow-actions';
    row.append(...buttons);
    return row;
  }
  function select(values) {
    const input = element('select');
    for (const value of values) {
      const item = element('option', typeof value === 'string' ? value : undefined);
      item.value = value;
      if (typeof value === 'number') item.textContent = String(value);
      input.append(item);
    }
    return input;
  }
  const layout = document.createDocumentFragment();
  let compactView;
  const compact = element('input');
  compact.type = 'checkbox';
  compact.setAttribute('role', 'switch');
  const bubble = element('input');
  bubble.type = 'color';
  const paste = element('input');
  paste.type = 'number';
  Object.assign(paste, { min: 500, max: 100_000, step: 100 });
  const font = select(appearanceFonts), weight = select(appearanceWeights), editor = select(editorChoices);
  for (const [key, property, input, read, feature] of [
    ['compact', 'compact', compact, () => compact.checked, 'appearance.tuning'],
    ['bubble', 'bubble', bubble, () => bubble.value, 'appearance.tuning'],
    ['font', 'font', font, () => font.value, 'appearance.tuning'],
    ['weight', 'weight', weight, () => weight.value === 'system' ? 'system' : Number(weight.value), 'appearance.tuning'],
    ['editor', 'editor', editor, () => editor.value, 'chat.editor-actions'],
    ['paste', 'pasteLimit', paste, () => Number(paste.value), 'chat.paste'],
  ]) {
    field(layout, key, input, true);
    input.onchange = () => saveOptions(workflowOptions({ ...options(), [property]: read() }));
    updates.push(() => {
      const value = options()[property];
      if (input === compact) compact.checked = value;
      else if (document.activeElement !== input) input.value = value || '#2f78d5';
      input.disabled = !active(feature);
    });
  }
  const resetColor = button('reset', () => saveOptions({ ...options(), bubble: '' }));
  resetColor.classList.add('xtools-quiet');
  const colorRow = element('div');
  colorRow.className = 'xtools-workspace-row xtools-color-reset';
  const colorLabel = bubble.parentElement;
  colorLabel.replaceWith(colorRow);
  colorLabel.className = '';
  colorLabel.htmlFor = bubble.id = 'xtools-workflow-bubble';
  colorRow.append(colorLabel, actions(bubble, resetColor));
  updates.push(() => { resetColor.disabled = !active('appearance.tuning') || !options().bubble; });

  const featureDetails = {};
  for (const [kind, id, note, reloadLabel] of [
    ['css', 'appearance.user-css', 'cssNote', 'reloadCss'],
    ['script', 'appearance.user-scripts', 'scriptNote', 'reloadScript'],
  ]) {
    const panel = element('div'), detail = element('p');
    panel.className = 'xtools-workflow-group';
    detail.setAttribute('role', 'status');
    const reload = button(reloadLabel, () => void appearance.reload(kind));
    const hint = element('p');
    labels.push(() => { hint.textContent = copy()[note].replace('.kimi-code-xtools', directory); });
    panel.append(hint, actions(reload), detail);
    featureDetails[id] = panel;
    updates.push(() => {
      const status = appearance.status()[kind];
      detail.textContent = copy()[status ?? 'inactive'];
      reload.disabled = !active(id) || status === 'loading';
    });
  }

  function configured(which) { return capability?.secure && capability[which]; }
  const hook = element('div'), dav = element('section');
  hook.className = 'xtools-workflow-group';
  hook.append(element('p', 'webhookNote'));
  featureDetails['attention.webhook'] = hook;
  dav.className = 'xtools-workspace-group xtools-workflow-group';
  const davHeading = element('h4', 'dav');
  davHeading.id = 'xtools-workflow-dav';
  dav.setAttribute('aria-labelledby', davHeading.id);
  dav.append(davHeading, element('p', 'davNote'));
  const hookStatus = element('p'), davStatus = element('p');
  const hookUrl = field(hook, 'endpoint', element('input')), hookType = field(hook, 'hookType', select(['generic', 'feishu', 'wecom']));
  const davUrl = field(dav, 'davEndpoint', element('input')), user = field(dav, 'user', element('input'));
  const password = field(dav, 'password', element('input'));
  for (const input of [hookUrl, davUrl, user, password]) input.autocomplete = 'off';
  hookUrl.type = davUrl.type = password.type = 'password';
  hookUrl.maxLength = davUrl.maxLength = 4096;
  password.maxLength = 2048;
  user.maxLength = 256;
  const pendingNotice = element('p');
  for (const item of [hookStatus, davStatus, pendingNotice]) item.setAttribute('role', 'status');
  dav.append(pendingNotice);
  const choice = element('label'), replace = element('input'), caption = element('span');
  choice.className = 'xtools-cli-check';
  replace.type = 'checkbox';
  choice.append(replace, caption);
  dav.append(choice);

  async function readCapability() {
    if (!view || loading) return;
    const current = new AbortController();
    loading = current;
    try {
      const value = await control.workflowStatus(current.signal);
      if (loading === current) capability = value;
    } catch { if (loading === current) capability = null; }
    finally { if (loading === current) { loading = undefined; render(); } }
  }

  async function run(family, action, input, success) {
    if (view !== (family === 'webdav' ? 'settings' : 'features') || operation || !capability?.secure ||
        !active(family === 'webdav' ? 'settings.webdav' : 'attention.webhook')) return;
    const controller = new AbortController(), revision = epoch;
    operation = controller;
    messages[family] = 'loading';
    render();
    try {
      const data = await control.workflowAction(family, action, input, controller.signal);
      if (controller.signal.aborted || revision !== epoch) return;
      const next = await success(data);
      if (!controller.signal.aborted) messages[family] = next ?? 'connected';
    } catch (error) {
      if (!controller.signal.aborted) messages[family] = {
        'sync-conflict': 'conflict', 'secure-storage-unavailable': 'storage',
      }[error.message] ?? 'failed';
    } finally {
      if (operation === controller) operation = undefined;
      render();
    }
  }

  const hookSave = button('save', () => void run('webhook', 'configure', { url: hookUrl.value, mode: hookType.value }, () => {
    hookUrl.value = '';
    capability.webhook = true;
    return 'configured';
  }));
  const hookTest = button('testSend', () => void run('webhook', 'test', { language: language() }, (data) => data.sent ? 'sent' : 'limited'));
  hook.append(actions(hookSave, hookTest), hookStatus);
  const davSave = button('save', () => void run('webdav', 'configure',
    { url: davUrl.value, user: user.value, password: password.value }, () => {
      davUrl.value = user.value = password.value = '';
      capability.webdav = true;
      preview = etag = connection = undefined;
      return 'configured';
    }));
  const davTest = button('test', () => void run('webdav', 'test', {}, (result) => {
    if (!result.exists) { etag = null; connection = result.connection; return 'first'; }
    return 'connected';
  }));
  const pull = button('pull', () => void run('webdav', 'pull', {}, (result) => {
    replace.checked = false;
    preview = etag = connection = undefined;
    if (!result.exists) { preview = undefined; etag = null; connection = result.connection; return 'first'; }
    preview = { ...result, plan: previewPortable(result.value) };
    return 'connected';
  }));
  const cancel = button('cancel', () => { preview = undefined; replace.checked = false; render(); });
  const apply = button('apply', async () => {
    if (view !== 'settings' || !active('settings.webdav') || !preview || operation) return;
    const source = preview;
    const request = new AbortController();
    operation = request;
    render();
    try {
      await source.plan.apply(replace.checked);
      if (source !== preview) return;
      etag = source.etag ?? undefined;
      connection = source.connection;
      preview = undefined;
      messages.webdav = 'synced';
    } catch (error) {
      if (source === preview) messages.webdav = error.message === 'snippets-changed' ? 'changed' : 'failed';
    } finally {
      if (operation === request) { operation = undefined; render(); }
    }
  });
  const push = button('push', async () => {
    if (etag === undefined || preview || operation) return;
    let value;
    try { value = await exportPortable(); } catch { messages.webdav = 'failed'; render(); return; }
    void run('webdav', 'push', { value, etag, connection }, (result) => { etag = result.etag ?? undefined; return 'uploaded'; });
  });
  dav.append(actions(davSave, davTest, pull, apply, cancel, push), davStatus);

  function render() {
    const label = copy();
    for (const translate of labels) translate();
    for (const update of updates) update();
    if (view === 'settings' && !compactView) {
      compactView = nativeUi?.replace(compact, 'Switch', api => api.vnode(api.Switch, {
        modelValue: compact.checked, disabled: compact.disabled, label: copy().compact,
        'onUpdate:modelValue': checked => { compact.checked = checked; compact.onchange(); },
      }));
    } else compactView?.update();
    const allowed = Boolean(capability?.secure) && !operation;
    const hookActive = allowed && active('attention.webhook');
    const davActive = allowed && active('settings.webdav');
    for (const item of [hookUrl, hookType, hookSave]) item.disabled = !hookActive;
    hookTest.disabled = !hookActive || !configured('webhook');
    for (const item of [davUrl, user, password, davSave]) item.disabled = !davActive;
    davTest.disabled = pull.disabled = !davActive || !configured('webdav');
    apply.disabled = !davActive || !preview;
    cancel.hidden = !preview;
    cancel.disabled = Boolean(operation);
    choice.hidden = preview?.plan.library.incoming === undefined;
    replace.disabled = !davActive || choice.hidden;
    caption.textContent = choice.hidden ? '' : snippetReplacementLabel(preview.plan.library, language());
    push.disabled = !davActive || !configured('webdav') || etag === undefined || !!preview;
    const state = (kind) => !capability ? label[loading ? 'loading' : 'backend'] :
      !capability.secure ? label.storage : label[configured(kind) ? 'configured' : 'notConfigured'];
    hookStatus.textContent = label[messages.webhook] ?? state('webhook');
    davStatus.textContent = label[messages.webdav] ?? state('webdav');
    const previewMessage = preview?.value && [label.payload + ' ' + Object.keys(preview.value.features ?? {}).length,
      label.aliases + ' ' + Object.keys(preview.value.ssh ?? {}).length, label.bookmarks + ' ' + preview.plan.bookmarks].join(' · ');
    pendingNotice.textContent = previewMessage ?? '';
  }

  return { groups: { layout, dav }, featureDetails, render, visible(value) {
    if (value === view) return;
    ++epoch;
    compactView?.dispose();
    compactView = undefined;
    view = value;
    loading?.abort();
    operation?.abort();
    loading = operation = capability = preview = etag = connection = undefined;
    replace.checked = false;
    messages = {};
    hookUrl.value = davUrl.value = user.value = password.value = '';
    if (view) { void readCapability(); render(); }
  } };
}
