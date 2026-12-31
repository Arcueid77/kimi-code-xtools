import { handoffFileName } from './cli-import-session.mjs';
import { cliSources, cliSourceCount } from './cli-sources.mjs';
import { pathKey } from './workspace.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';

const labels = {
  zh: {
    orphan: '已隐藏或孤立的本地会话', orphanCreate: '交接为本地草稿', unknownTurns: '预览时统计轮次',
    orphanHint: '仅列出本机项目列表中已没有原 ID 的主会话。原记录只读，不恢复索引，不会自动发送。',
    orphanTarget: '请先打开当前或同路径的本地项目，再重新查找。', changed: '项目列表已变化，请重新查找。',
    title: '导入会话', source: '来源', all: '全部来源（' + cliSourceCount + '）', query: '搜索标题、摘要或路径', cwd: '筛选原目录',
    kimi: 'Kimi Code / Kimi CLI', cline: 'Cline（本地任务）', vibe: 'Mistral Vibe（历史日志）',
    kimiHint: '支持本机主会话与旧版 CLI 记录。交接会新建会话，原记录保持不变。',
    clineHint: '仅读取含 ui_messages.json 的本地任务。',
    coworkHint: '仅读取 Claude Desktop 留在本机的 Cowork 审计记录，不访问云端聊天。',
    agyHint: '仅读取本地导出的 transcript_full.jsonl，未导出的会话不会显示。',
    dshHint: '压缩记录需要当前后台支持 Zstandard 解压。',
    mcodeHint: '仅读取本机数据库中的可见主会话，跳过已归档会话和自动任务。',
    vibeHint: '支持同目录下含 meta.json 和 messages.jsonl 的历史会话。暂不支持新版统一存储。',
    hermesHint: '仅读取本机 CLI 和 TUI 会话。聊天平台消息不参与导入。',
    guide: '从本机读取历史，生成脱敏预览。确认内容后可在本机或已接入的在线主机创建新会话，默认只填入草稿。',
    search: '搜索会话', results: '本机会话', back: '返回列表', empty: '找不到符合条件的会话。', untitled: '未命名会话',
    loading: '正在读取本机会话…', preparing: '正在生成交接…', opening: '正在打开新会话…',
    directory: '目标目录', standalone: '不关联项目', tools: '包含所选轮次的工具动作摘要', files: '包含所选轮次的文件路径摘要',
    host: '目标主机', local: '本机', project: '目标项目', selectProject: '请选择项目或不关联项目',
    remoteDelivery: 'Markdown 将上传到所选主机，并挂在新会话的草稿中。',
    connectHost: '想在另一台电脑继续？先接入在线主机，再回到「导入会话」选择目标。交接预览会保留。',
    remoteUnavailable: '所选主机已断开或未接入。可重新选择目标主机。',
    remoteAttachments: '请先在「功能」页开启远端附件。',
    remoteProject: '所选项目已不可用，请重新选择。',
    remoteDirectory: '无法在远端准备无项目会话目录。请检查远端权限与客户端版本。',
    remoteCreate: '远端未能确认创建会话。请先检查所选主机的会话列表。',
    redacted: (count) => '生成交接时已屏蔽 ' + count.toLocaleString('zh-CN') + ' 处疑似敏感信息。请预览后继续。',
    thinking: '包含源会话中已记录的推理', turns: '最近轮次', mode: '交接方式',
    auto: '自动选择', draft: '输入框草稿', attachment: 'Markdown 附件', prepare: '生成交接预览',
    preview: '交接预览', handoffContent: '交接内容', targetConversation: '目标会话',
    send: '导入并立即发送让 Kimi 总结确认', sendHint: '勾选后，创建会话时会使用当前模型额度。',
    create: '创建会话并保留草稿', sendNow: '创建会话并发送', copy: '复制交接文本', download: '下载 Markdown',
    open: '打开新会话', copied: '已复制交接文本。', copyFailed: '已选中交接文本，可按 Ctrl+C 复制。',
    unavailable: '无法读取本机会话。请确认 XTools 维护后台已更新并运行。',
    missing: '该会话已移走或不再可读。请重新搜索。', noContent: '该会话没有可交接的对话内容。',
    invalidDirectory: '目标目录不存在或不可读取。请选择本机目录或不关联项目。',
    createFailed: 'Kimi 本地服务未能确认会话创建。请先检查会话列表，再重试。',
    fallback: '新会话已创建，未能确认交接已完整填入。请先检查草稿，缺失时可复制文本或下载 Markdown。',
    drafted: '已填入新会话草稿。',
    'draft-needs-send': '未自动发送。请在新会话的输入框核对正文和附件，确认后直接发送。',
    'send-unknown': '未能确认发送结果。请先查看新会话的消息和队列，避免重复发送。',
    'handoff-in-progress': '正在发送另一份交接，请等它结束。',
    submitted: '客户端已接受发送请求。', truncated: '仅包含可读取的最近内容。', omissions: { source: '部分源记录未读取', turns: '已略去较早轮次', message: '单条消息已截短', parts: '单轮部分消息已省略', size: '已达交接长度上限', tools: '摘要已截短' },
    count: (number, estimated) => (estimated ? '约 ' : '') + number + ' 轮',
    stats: (data, mode) => data.chars.toLocaleString() + ' 字符 · ' + data.bytes.toLocaleString() + ' 字节 · ' + mode,
  },
  en: {
    orphan: 'Hidden or orphaned local sessions', orphanCreate: 'Hand off as a local draft', unknownTurns: 'Turns counted on preview',
    orphanHint: 'Local main sessions whose original project ID is missing. No index changes or automatic sends.',
    orphanTarget: 'Open a local project or register the original folder, then search again.', changed: 'Projects changed. Search again.',
    title: 'Import sessions', source: 'Source', all: 'All sources (' + cliSourceCount + ')', query: 'Search titles, summaries or paths', cwd: 'Filter by original directory',
    kimi: 'Kimi Code / Kimi CLI', cline: 'Cline (local tasks)', vibe: 'Mistral Vibe (legacy logs)',
    kimiHint: 'Includes local main sessions and legacy CLI history. A handoff creates a new session and keeps the original intact.',
    clineHint: 'Only local tasks with ui_messages.json are supported.',
    coworkHint: 'Only local Cowork audit logs from Claude Desktop are included. Cloud chats are never accessed.',
    agyHint: 'Only local transcript_full.jsonl exports are included.',
    dshHint: 'Compressed sessions require Zstandard support in the local service.',
    mcodeHint: 'Only visible main sessions in the local database are included. Archived sessions and automated jobs are skipped.',
    vibeHint: 'Requires meta.json and messages.jsonl in the same session folder. The unified store is not supported yet.',
    hermesHint: 'Only local CLI and TUI sessions are included. Messaging platforms are excluded.',
    guide: 'Preview a redacted handoff from local history. Create a new chat here or on a connected online host. The handoff stays in a draft by default.',
    search: 'Search sessions', results: 'Local sessions', back: 'Back to list', empty: 'No matching sessions.', untitled: 'Untitled session',
    loading: 'Reading local sessions…', preparing: 'Preparing handoff…', opening: 'Opening the new session…',
    directory: 'Destination directory', standalone: 'No project', tools: 'Include tool actions from selected turns', files: 'Include file paths from selected turns',
    host: 'Destination host', local: 'This computer', project: 'Destination project', selectProject: 'Choose a project or No project',
    remoteDelivery: 'The Markdown file is uploaded to the selected host and attached to the new draft.',
    connectHost: 'Working on another computer? Connect an online host, then return to Import sessions to choose it. Your preview stays here.',
    remoteUnavailable: 'The selected host is disconnected or no longer selected. Choose a destination host.',
    remoteAttachments: 'Enable Remote attachments on the Features page.',
    remoteProject: 'The selected project is unavailable. Choose another destination.',
    remoteDirectory: 'Could not prepare the standalone directory on the remote host. Check its permissions and Desktop version.',
    remoteCreate: 'The remote host could not confirm creation. Check its session list before retrying.',
    redacted: (count) => 'Masked ' + count.toLocaleString('en') + ' possible secrets while preparing this handoff. Review the preview before continuing.',
    thinking: 'Include reasoning recorded in the source session', turns: 'Recent turns', mode: 'Delivery',
    auto: 'Automatic', draft: 'Composer draft', attachment: 'Markdown attachment', prepare: 'Preview handoff',
    preview: 'Handoff preview', handoffContent: 'Handoff content', targetConversation: 'Destination chat',
    send: 'Import and send immediately for a Kimi summary', sendHint: 'Sending uses your current model allowance.',
    create: 'Create session with draft', sendNow: 'Create session and send', copy: 'Copy handoff text', download: 'Download Markdown',
    open: 'Open new session', copied: 'Handoff copied.', copyFailed: 'Handoff selected. Press Ctrl+C to copy.',
    unavailable: 'Could not read local sessions. Check that the XTools maintenance helper is updated and running.',
    missing: 'This session was moved or is no longer readable. Search again.', noContent: 'This session has no conversation content to import.',
    invalidDirectory: 'Choose a readable local directory or select No project.',
    createFailed: 'The local Kimi service could not confirm creation. Check the session list before retrying.',
    fallback: 'The new chat is open. Check the draft first. If the handoff is missing, copy it or download it as Markdown.',
    drafted: 'Handoff saved as a draft.',
    'draft-needs-send': 'Not sent automatically. Check the text and attachments in the new chat, then send from the composer.',
    'send-unknown': 'Delivery could not be confirmed. Check the new chat and its queue before sending again.',
    'handoff-in-progress': 'Another handoff is in progress. Wait for it to finish.',
    submitted: 'The client accepted the handoff.', truncated: 'Only the latest readable content is included.', omissions: { source: 'Partial source history', turns: 'Older turns omitted', message: 'Long message shortened', parts: 'Messages omitted within a turn', size: 'Handoff size limit reached', tools: 'Summary shortened' },
    count: (number, estimated) => (estimated ? 'About ' : '') + number + ' turns',
    stats: (data, mode) => data.chars.toLocaleString() + ' characters · ' + data.bytes.toLocaleString() + ' bytes · ' + mode,
  },
};

export function importDeliveryNotice(status, language) {
  return (labels[language] ?? labels.en)[status];
}

export function setImportOptions(control, options, value) {
  control.replaceChildren(...options.map(({ id, name, disabled }) => {
    const option = control.ownerDocument.createElement('option');
    option.value = id;
    option.textContent = name;
    option.disabled = Boolean(disabled);
    return option;
  }));
  control.value = value;
}

export function orphanTargets(entry, view, registered) {
  const original = entry?.cwd && !entry.cwd.includes('[REDACTED:') && pathKey(entry.cwd);
  const local = new Map(registered.filter(item => item.host_id == null && item.root).map(item => [item.id, item.root]));
  return view.items.filter(item => item.hostId == null && !remoteIdOrigin(item.id) && item.root &&
    local.has(item.id) && pathKey(item.root) === pathKey(local.get(item.id)) &&
    (item.id === view.activeId || (original && pathKey(item.root) === original)));
}

export function createCliImportPage(window, { language, nativeUi, control, createSession, openSession, download, targets = () => [], workspaceView, kap }) {
  const document = window.document;
  const root = document.createElement('section');
  root.dataset.xtoolsSection = 'cli-import';
  root.setAttribute('aria-labelledby', 'xtools-cli-import-title');
  root.hidden = true;
  root.innerHTML =
    '<h2 id="xtools-cli-import-title" data-label="title"></h2>' +
    '<p class="xtools-workspace-note" data-label="guide"></p>' +
    '<form class="xtools-cli-filters">' +
      '<label><span data-label="source"></span><select data-field="source"><option value="all" data-label="all"></option>' +
        '<option value="orphan" data-label="orphan" hidden disabled></option>' +
        Object.entries(cliSources).map(([id, name]) => '<option value="' + id + '"' +
          (Object.hasOwn(labels.en, id) ? ' data-label="' + id + '"' : '') + '>' + name + '</option>').join('') + '</select></label>' +
      '<label><span data-label="query"></span><input data-field="query" type="search" maxlength="240"></label>' +
      '<label><span data-label="cwd"></span><input data-field="cwd" maxlength="2048"></label>' +
      '<button type="submit" class="xtools-workspace-button" data-action="search"></button>' +
    '</form>' +
    '<p class="xtools-workspace-note" data-source-hint hidden></p>' +
    '<p class="xtools-workspace-note" data-status role="status" aria-live="polite"></p>' +
    '<div class="xtools-cli-layout">' +
      '<div class="xtools-cli-results" role="group" data-results></div>' +
      '<section class="xtools-cli-detail" data-detail aria-labelledby="xtools-cli-selection-title" hidden>' +
        '<header class="xtools-cli-detail-header">' +
          '<button type="button" class="xtools-workspace-button" data-action="back"></button>' +
          '<h3 id="xtools-cli-selection-title" data-selection-title tabindex="-1"></h3>' +
          '<p class="xtools-workspace-note" data-selection-path hidden></p>' +
        '</header>' +
        '<section class="xtools-cli-flow" aria-labelledby="xtools-cli-handoff-content">' +
          '<h4 id="xtools-cli-handoff-content" data-label="handoffContent"></h4>' +
          '<div class="xtools-cli-options">' +
            '<label><span data-label="turns"></span><input data-field="turns" type="number" min="1" max="60" value="12"></label>' +
          '</div>' +
          '<label class="xtools-cli-check"><input type="checkbox" data-field="tools" checked><span data-label="tools"></span></label>' +
          '<label class="xtools-cli-check"><input type="checkbox" data-field="files" checked><span data-label="files"></span></label>' +
          '<label class="xtools-cli-check"><input type="checkbox" data-field="thinking"><span data-label="thinking"></span></label>' +
          '<button type="button" class="xtools-workspace-button" data-action="prepare"></button>' +
        '</section>' +
        '<div class="xtools-cli-preview" data-preview hidden>' +
          '<p class="xtools-cli-redacted" data-redacted role="status" hidden></p>' +
          '<label><span data-label="preview"></span><textarea data-text readonly wrap="soft"></textarea></label>' +
          '<p class="xtools-workspace-note" data-stats></p>' +
        '</div>' +
        '<section class="xtools-cli-flow xtools-cli-target" aria-labelledby="xtools-cli-target-conversation">' +
          '<h4 id="xtools-cli-target-conversation" data-label="targetConversation"></h4>' +
          '<label data-host-choice hidden><span id="xtools-cli-host" data-label="host"></span><select data-field="host" aria-labelledby="xtools-cli-host"></select></label>' +
          '<label data-project-choice hidden><span id="xtools-cli-project" data-label="project"></span><select data-field="project" aria-labelledby="xtools-cli-project"></select></label>' +
          '<label data-local-choice><span data-label="directory"></span><input data-field="directory" maxlength="2048"></label>' +
          '<label class="xtools-cli-check" data-local-choice><input type="checkbox" data-field="standalone"><span data-label="standalone"></span></label>' +
          '<label><span data-label="mode"></span><select data-field="mode"><option value="auto" data-label="auto"></option><option value="draft" data-label="draft"></option><option value="attachment" data-label="attachment"></option></select></label>' +
          '<p class="xtools-workspace-note" data-target-note hidden></p>' +
          '<div class="xtools-workflow-actions" data-connect-host hidden>' +
            '<p class="xtools-workspace-note" data-label="connectHost"></p>' +
            '<button type="button" class="xtools-workspace-button" data-guide="remote"></button>' +
          '</div>' +
        '</section>' +
        '<div class="xtools-cli-submit" data-delivery hidden>' +
          '<label class="xtools-cli-check"><input type="checkbox" data-field="send" aria-describedby="xtools-cli-send-hint"><span data-label="send"></span></label>' +
          '<p id="xtools-cli-send-hint" class="xtools-workspace-note" data-label="sendHint"></p>' +
          '<div class="xtools-cli-options">' +
            '<button type="button" class="xtools-workspace-button xtools-workspace-primary" data-action="create"></button>' +
            '<button type="button" class="xtools-workspace-button" data-action="copy"></button>' +
            '<button type="button" class="xtools-workspace-button" data-action="download"></button>' +
            '<button type="button" class="xtools-workspace-button" data-action="open"></button>' +
          '</div>' +
        '</div>' +
      '</section>' +
    '</div>';

  const el = (selector) => root.querySelector(selector);
  const field = (key) => el('[data-field="' + key + '"]');
  const box = el('[data-results]');
  const preview = el('[data-text]');
  const detail = el('[data-detail]');
  const selectionTitle = el('[data-selection-title]');
  const selectionPath = el('[data-selection-path]');
  const copy = () => labels[language()] ?? labels.en;
  const noProject = 'standalone';
  let scopeSignal, current, prepared, created, pending, list = [], rendered, renderedLocale, status, searched = false;
  let listTop = 0, pageTop = 0;
  let host = '', project = '', labelForHost = '', renderedTargets, renderedProjects;
  let orphansEnabled = false, registered = [];
  async function registry(signal, entry) {
    const response = await kap('/workspaces', { signal });
    signal.throwIfAborted();
    if (!orphansEnabled || !Array.isArray(response?.items) || response.items.some(item => !item?.id)) throw new Error('invalid-registry');
    const view = workspaceView();
    const ids = new Set([...response.items, ...view.items].filter(item => !remoteIdOrigin(item.id)).map(item => item.id));
    if (entry && ids.has(entry.orphanWorkspace)) throw new Error('project-changed');
    registered = response.items;
    return [...ids];
  }

  function destinations() {
    return current?.orphanWorkspace && orphansEnabled ? orphanTargets(current, workspaceView(), registered) : [];
  }

  function resetPreview() {
    prepared = created = undefined;
    field('send').checked = false;
  }

  function select(entry) {
    current = entry;
    field('directory').value = entry?.cwd && !entry.cwd.includes('[REDACTED:') ? entry.cwd : '';
    field('standalone').checked = false;
    host = project = labelForHost = '';
    const choices = destinations();
    if (choices.length === 1) project = choices[0].id;
    resetPreview();
    status = undefined;
    render();
  }

  function pick(entry) {
    listTop = box.scrollTop;
    pageTop = root.closest('.xtools-workspace')?.scrollTop ?? 0;
    select(entry);
    selectionTitle.focus();
  }

  box.addEventListener('scroll', () => {
    if (box.clientHeight) listTop = box.scrollTop;
  });

  function backToList() {
    const index = list.indexOf(current);
    const position = listTop;
    select(undefined);
    box.scrollTop = position;
    const workspace = root.closest('.xtools-workspace');
    if (workspace) workspace.scrollTop = pageTop;
    box.children[index]?.focus({ preventScroll: true });
  }

  async function run(kind, work) {
    if (pending || !scopeSignal || scopeSignal.aborted) return;
    const owner = scopeSignal;
    const operation = new AbortController();
    pending = { kind, operation };
    status = kind;
    render();
    try { await work(AbortSignal.any([owner, operation.signal])); }
    catch (error) {
      if (scopeSignal === owner && !owner.aborted && !operation.signal.aborted) {
        status = {
          'cli-session-not-found': 'missing', 'empty-cli-session': 'noContent',
          'handoff-in-progress': 'handoff-in-progress',
          'project-changed': 'changed', 'import-project-unavailable': 'changed',
          'invalid-import-directory': 'invalidDirectory', 'import-session-create-failed': 'createFailed',
          'remote-import-unavailable': 'remoteUnavailable', 'remote-import-project': 'remoteProject',
          'remote-import-directory': 'remoteDirectory', 'remote-import-create': 'remoteCreate',
        }[error?.message] ?? (kind === 'opening' ? 'createFailed' : 'unavailable');
      }
    } finally {
      if (pending?.operation === operation) { pending = undefined; render(); }
    }
  }

  function search() {
    void run('loading', async (signal) => {
      const filters = {
        source: field('source').value, query: field('query').value.trim(), cwd: field('cwd').value.trim(), limit: 40,
      };
      const result = filters.source === 'orphan'
        ? await control.orphanSessions({ ...filters, visibleIds: await registry(signal) }, signal)
        : await control.listCliSessions(filters, signal);
      signal.throwIfAborted();
      list = Array.isArray(result?.sessions) ? result.sessions : [];
      searched = true;
      select(undefined);
      listTop = box.scrollTop = 0;
      status = list.length ? undefined : 'empty';
    });
  }

  function prepare() {
    if (pending || !current || !field('turns').reportValidity()) return;
    resetPreview();
    void run('preparing', async (signal) => {
      const input = {
        source: current.source, sessionId: current.sessionId, maxRecentTurns: Number(field('turns').value),
        includeToolsSummary: field('tools').checked, includeFilePaths: field('files').checked, includeThinking: field('thinking').checked,
        mode: 'auto', language: language(),
      };
      const result = current.orphanWorkspace
        ? await control.orphanSessions({ ...input, orphanWorkspace: current.orphanWorkspace, visibleIds: await registry(signal, current) }, signal)
        : await control.prepareCliImport(input, signal);
      signal.throwIfAborted();
      if (!result?.text || !['draft', 'attachment'].includes(result.mode)) throw new Error('invalid-cli-import');
      if (current.orphanWorkspace && Number.isSafeInteger(result.turns)) {
        current.turns = result.turns;
        current.estimated = false;
        rendered = undefined;
      }
      prepared = result;
      status = undefined;
    }).then(() => { if (prepared && !root.hidden) preview.focus(); });
  }

  function deliveryMode() {
    const choice = field('mode').value;
    return host ? 'attachment' : choice === 'auto' ? prepared?.mode : choice;
  }

  function create() {
    if (!prepared) return;
    if (current?.orphanWorkspace) {
      const choice = destinations().find(item => item.id === project);
      if (!choice || host) return;
      const { id, root } = choice;
      void run('opening', async signal => {
        await registry(signal, current);
        if (!destinations().some(item => item.id === id && item.root === root)) throw new Error('project-changed');
        const result = await createSession({ prepared: { ...prepared, mode: deliveryMode() }, directory: root,
          workspace: id, sourceId: current.sessionId, sendImmediately: false, signal });
        signal.throwIfAborted();
        created = result.id;
        status = result.status === 'draft' ? 'drafted' : result.status;
      });
      return;
    }
    const directory = field('directory').value.trim();
    const standalone = host ? project === noProject : field('standalone').checked;
    if (!host && !directory && !standalone) { status = 'invalidDirectory'; field('directory').focus(); render(); return; }
    if (host && !targetAvailable(targets().find((entry) => entry.id === host))) return;
    const sendImmediately = field('send').checked;
    field('send').checked = false;
    void run('opening', async (signal) => {
      const result = await createSession({ prepared: { ...prepared, mode: deliveryMode() },
        directory, standalone, sendImmediately, signal, host, workspace: project });
      signal.throwIfAborted();
      created = result.id;
      status = result.status === 'draft' ? 'drafted' : result.status;
    });
  }

  el('form').addEventListener('submit', (event) => { event.preventDefault(); search(); });
  field('source').addEventListener('change', () => {
    list = [];
    select(undefined);
    search();
  });
  for (const key of ['turns', 'tools', 'files', 'thinking']) field(key).addEventListener('change', () => { resetPreview(); render(); });
  for (const key of ['mode', 'standalone', 'directory', 'send']) field(key).addEventListener('change', () => {
    if (key !== 'send') { field('send').checked = false; created = undefined; }
    render();
  });
  field('host').addEventListener('change', () => {
    host = field('host').value;
    labelForHost = targets().find((target) => target.id === host)?.name ?? '';
    project = '';
    created = undefined;
    field('send').checked = false;
    render();
  });
  field('project').addEventListener('change', () => {
    project = field('project').value;
    created = undefined;
    field('send').checked = false;
    render();
  });

  function targetAvailable(target) {
    return target?.attachments && (project === noProject || target.projects.some((item) => item.id === project));
  }

  function renderTarget(words) {
    const orphan = Boolean(current?.orphanWorkspace);
    field('send').closest('label').hidden = el('#xtools-cli-send-hint').hidden = orphan;
    if (orphan) {
      field('send').checked = false;
      el('[data-host-choice]').hidden = el('[data-connect-host]').hidden = true;
      for (const node of root.querySelectorAll('[data-local-choice]')) node.hidden = true;
      field('mode').closest('label').hidden = el('[data-project-choice]').hidden = false;
      const local = destinations().map(({ id, root }) => ({ id, name: root + ' · ' + id }));
      const options = [{ id: '', name: words.selectProject }, ...local];
      if (renderedProjects !== JSON.stringify(options)) {
        renderedProjects = JSON.stringify(options);
        setImportOptions(field('project'), options, project);
      } else field('project').value = project;
      el('[data-target-note]').hidden = Boolean(local.length);
      el('[data-target-note]').textContent = words.orphanTarget;
      return !local.some(item => item.id === project);
    }
    const choices = targets();
    const target = choices.find((item) => item.id === host);
    const hostChoices = [{ id: '', name: words.local }, ...choices.map(({ id, name }) => ({ id, name }))];
    if (host && !target) hostChoices.push({ id: host, name: labelForHost, disabled: true });
    const hostsKey = JSON.stringify(hostChoices);
    if (hostsKey !== renderedTargets) {
      renderedTargets = hostsKey;
      setImportOptions(field('host'), hostChoices, host);
    } else field('host').value = host;
    const projectChoices = [{ id: '', name: words.selectProject }, { id: noProject, name: words.standalone },
      ...(target?.projects ?? []).map(({ id, name, root }) => ({ id, name: name || root || words.untitled }))];
    const projectsKey = JSON.stringify(projectChoices);
    if (projectsKey !== renderedProjects) {
      renderedProjects = projectsKey;
      setImportOptions(field('project'), projectChoices, project);
    } else field('project').value = project;
    el('[data-host-choice]').hidden = !host && choices.length === 0;
    el('[data-connect-host]').hidden = Boolean(pending || choices.length);
    el('[data-project-choice]').hidden = !host;
    for (const node of root.querySelectorAll('[data-local-choice]')) node.hidden = Boolean(host);
    field('mode').closest('label').hidden = Boolean(host);
    const note = el('[data-target-note]');
    note.hidden = !host;
    note.textContent = !host ? '' : !target ? words.remoteUnavailable :
      !target.attachments ? words.remoteAttachments : project && !targetAvailable(target) ? words.remoteProject : words.remoteDelivery;
    return Boolean(host && !targetAvailable(target));
  }

  const actions = {
    search: [() => {}, (value) => value.search],
    back: [backToList, (value) => value.back],
    prepare: [prepare, (value) => value.prepare],
    create: [create, (value) => current?.orphanWorkspace ? value.orphanCreate : field('send').checked ? value.sendNow : value.create],
    copy: [async () => {
      if (!prepared) return;
      try { await window.navigator.clipboard.writeText(prepared.text); status = 'copied'; }
      catch { preview.focus(); preview.select(); status = 'copyFailed'; }
      render();
    }, (value) => value.copy],
    download: [() => { if (prepared) download(prepared.text, handoffFileName); }, (value) => value.download],
    open: [() => { if (created) openSession(created); }, (value) => value.open],
  };
  const controls = Object.entries(actions).map(([key, [action, label]]) => {
    const node = el('[data-action="' + key + '"]');
    if (key !== 'search') node.addEventListener('click', action);
    return { key, node, action, label };
  });

  function render() {
    const words = copy();
    const destinationUnavailable = renderTarget(words);
    for (const node of root.querySelectorAll('[data-label]')) {
      const value = words[node.dataset.label];
      if (node.textContent !== value) node.textContent = value;
    }
    el('[data-status]').textContent = words[status] ?? '';
    const hint = words[field('source').value + 'Hint'];
    el('[data-source-hint]').textContent = hint ?? '';
    el('[data-source-hint]').hidden = !hint;
    box.setAttribute('aria-label', words.results);
    root.toggleAttribute('data-xtools-cli-selected', Boolean(current));
    detail.hidden = !current;
    const titleText = current ? current.fullTitle || current.title || words.untitled : '';
    const pathText = current?.cwd ?? '';
    if (selectionTitle.textContent !== titleText) selectionTitle.textContent = titleText;
    if (selectionPath.textContent !== pathText) selectionPath.textContent = pathText;
    selectionPath.hidden = !current?.cwd;
    el('[data-preview]').hidden = !prepared;
    el('[data-delivery]').hidden = !prepared;
    const redacted = el('[data-redacted]');
    const count = Number.isSafeInteger(prepared?.redactedCount) ? prepared.redactedCount : 0;
    redacted.hidden = count < 1;
    redacted.textContent = count > 0 ? words.redacted(count) : '';
    if (preview.value !== (prepared?.text ?? '')) preview.value = prepared?.text ?? '';
    el('[data-stats]').textContent = prepared ?
      (current?.orphanWorkspace && Number.isSafeInteger(prepared.turns) ? words.count(prepared.turns, false) + ' · ' : '') +
      words.stats(prepared, words[deliveryMode()]) + (prepared.truncated
        ? ' · ' + (prepared.omissions?.map(key => words.omissions[key]).filter(Boolean).join(' · ') || words.truncated) : '') : '';
    for (const input of root.querySelectorAll('[data-field]')) input.disabled = Boolean(pending) ||
      (input === field('directory') && field('standalone').checked) || (input === field('send') && (!prepared || destinationUnavailable));
    for (const control of controls) {
      const { key, node, action, label } = control;
      const hidden = key === 'open' && !created;
      const primary = key === 'create' || (key === 'prepare' && !prepared);
      const disabled = Boolean(pending) || (key === 'create' && (Boolean(created) || destinationUnavailable));
      control.disabled = disabled;
      control.variant = primary ? 'primary' : 'secondary';
      if (!control.view && nativeUi.available && node.isConnected && key !== 'search') {
        control.view = nativeUi.replace(node, 'Button', (api) => api.vnode(api.Button, {
          type: 'button', size: 'md', variant: control.variant,
          icon: { back: 'arrow-left', create: 'chat-new', copy: 'copy', download: 'download' }[key],
          class: 'xtools-workspace-button', 'data-action': key, hidden: key === 'open' && !created,
          disabled: control.disabled, onClick: action,
        }, { default: () => label(copy()) }));
      }
      if (control.view) control.view.update();
      else {
        node.textContent = label(words);
        node.hidden = hidden;
        node.disabled = disabled;
        node.classList.toggle('xtools-workspace-primary', primary);
      }
    }
    if (rendered !== list || renderedLocale !== language()) {
      rendered = list;
      renderedLocale = language();
      box.replaceChildren(...list.map((entry) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'xtools-cli-session';
        const title = document.createElement('span');
        title.className = 'xtools-cli-session-title';
        title.textContent = entry.fullTitle || entry.title || words.untitled;
        title.title = title.textContent;
        const details = document.createElement('small');
        details.textContent = [words[entry.source] ?? cliSources[entry.source],
          Number.isFinite(entry.turns) ? words.count(entry.turns, entry.estimated) : entry.orphanWorkspace ? words.unknownTurns : '',
          entry.updatedAt ? new Date(entry.updatedAt).toLocaleString(language()) : ''].filter(Boolean).join(' · ');
        button.append(title, details);
        if (entry.cwd) {
          const path = document.createElement('small');
          path.className = 'xtools-cli-session-path';
          path.textContent = path.title = entry.cwd;
          button.append(path);
        }
        button.addEventListener('click', () => pick(entry));
        return button;
      }));
    }
    [...box.children].forEach((node, index) => {
      node.setAttribute('aria-pressed', String(list[index] === current));
      node.disabled = Boolean(pending);
    });
  }

  return {
    root,
    get importing() { return pending?.kind === 'opening'; },
    enableOrphans(scope) {
      const option = el('[value="orphan"]');
      orphansEnabled = true;
      option.hidden = option.disabled = false;
      scope.own(() => {
        orphansEnabled = false;
        registered = [];
        if (field('source').value === 'orphan') {
          pending?.operation.abort();
          pending = undefined;
          field('source').value = 'all';
          list = [];
          searched = false;
          select(undefined);
        }
        option.hidden = option.disabled = true;
      });
    },
    enable(signal) { scopeSignal = signal; },
    disable() {
      scopeSignal = undefined;
      pending?.operation.abort();
      pending = undefined;
      current = undefined;
      host = project = labelForHost = '';
      resetPreview();
      status = undefined;
      list = [];
      listTop = pageTop = 0;
      searched = false;
      render();
    },
    visible(value) {
      if (value) {
        if (!searched && !pending && status !== 'unavailable') search();
        render();
      } else {
        field('send').checked = false;
        if (pending && pending.kind !== 'opening') {
          pending.operation.abort();
          pending = undefined;
          status = undefined;
        }
      }
    },
    dispose() {
      this.disable();
      for (const control of controls) control.view?.dispose();
    },
  };
}
