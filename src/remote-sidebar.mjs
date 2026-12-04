import { remoteHost, remoteIdOrigin } from './remote-identity.mjs';

const messages = {
  zh: {
    title: '远程主机', manage: '管理', refresh: '刷新', connect: '选择要接入的远程主机', add: '新建会话',
    offline: '离线', ready: '在线', loading: '正在加载…', waiting: '待确认', running: '运行中', more: '加载更多',
    empty: '展开主机以加载项目与会话', noDevices: '暂无可接入的设备', untitled: '新会话', updated: '更新时间',
    error: '远程操作失败。请刷新后检查会话状态。',
    terminal: '终端', ssh: 'SSH 地址', save: '保存',
    invalidSsh: '请输入 SSH 别名、user@host 或 ssh://user@host:port。',
    failures: {
      idle: '打开管理以连接设备', 'bridge-unavailable': '远控后台未启动', 'desktop-unavailable': '桌面服务尚未连接',
      'login-required': '请登录有效的 Kimi 账号', 'permission-denied': '当前账号没有远控权限',
      'version-unsupported': '当前客户端的远控接口不兼容', 'relay-unavailable': '远控服务暂不可用',
      'connection-lost': '远控连接已断开',
    },
  },
  en: {
    title: 'Remote hosts', manage: 'Manage', refresh: 'Refresh', connect: 'Select remote hosts to connect', add: 'New chat',
    offline: 'Offline', ready: 'Online', loading: 'Loading…', waiting: 'Needs input', running: 'Running', more: 'Load more',
    empty: 'Expand a host to load its projects and chats', noDevices: 'No devices to connect', untitled: 'New chat', updated: 'Updated',
    error: 'The remote operation did not complete. Refresh and check the chat before trying again.',
    terminal: 'Terminal', ssh: 'SSH address', save: 'Save',
    invalidSsh: 'Enter an SSH alias, user@host, or ssh://user@host:port.',
    failures: {
      idle: 'Open Manage to connect devices', 'bridge-unavailable': 'Remote bridge is unavailable', 'desktop-unavailable': 'Desktop service is unavailable',
      'login-required': 'Sign in to Kimi to connect devices', 'permission-denied': 'Remote Control access is unavailable for this account',
      'version-unsupported': 'This Desktop version is incompatible', 'relay-unavailable': 'Remote Control service is unavailable',
      'connection-lost': 'Remote connection lost',
    },
  },
};

export function createRemoteSidebar(adapter, { language, activeSession, schedule, terminal }) {
  const expanded = new Set();
  const projects = new Set();
  const loading = new Set();
  let managing = false;
  let error;
  let panel;
  let previous;
  let account;

  function element(tag, className, value) {
    const node = document.createElement(tag);
    node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function button(className, label, onClick) {
    const node = element('button', className, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function perform(work, host) {
    if (loading.has(host)) return;
    error = undefined;
    loading.add(host);
    schedule();
    void work().catch(() => { error = host; }).finally(() => { loading.delete(host); schedule(); });
  }

  function remoteProject(label, host, project, sessions) {
    const section = element('div', 'xtools-rc-project');
    const shown = projects.has(project.id);
    const head = element('div', 'xtools-rc-project-head');
    const projectButton = button('xtools-rc-row xtools-rc-disclosure', project.name || project.root, () => {
      if (projects.has(project.id)) projects.delete(project.id);
      else projects.add(project.id);
      schedule();
    });
    projectButton.setAttribute('aria-expanded', String(shown));
    projectButton.title = project.root;
    const add = button('xtools-rc-icon-action', '+', () => perform(() => adapter.create(host.id, project.id), host.id));
    add.setAttribute('aria-label', label.add);
    add.title = label.add;
    add.disabled = host.status !== 'ready' || loading.has(host.id);
    head.append(projectButton, add);
    section.append(head);
    if (shown) for (const chat of sessions) {
      const row = button('xtools-rc-row xtools-rc-chat', '', () => adapter.openSession(chat.id));
      row.dataset.xtoolsSession = chat.id;
      row.setAttribute('aria-current', String(activeSession() === chat.id));
      const activity = chat.pending_interaction && chat.pending_interaction !== 'none' ? label.waiting
        : chat.activity === 'turn' ? label.running : '';
      row.append(element('span', 'xtools-rc-chat-title', chat.title || label.untitled));
      if (activity) row.append(element('span', 'xtools-rc-status', activity));
      row.disabled = host.status !== 'ready';
      section.append(row);
    }
    return section;
  }

  function renderScope(state, app) {
    const owner = remoteIdOrigin(activeSession());
    app.classList.toggle('xtools-rc-active', Boolean(owner));
    app.classList.toggle('xtools-rc-terminal-ready', terminal.available);
    const header = app.querySelector('.chat-header') ?? app.querySelector('.ws-pill-row');
    for (const old of app.querySelectorAll('.xtools-rc-scope')) if (!owner || old.parentElement !== header) old.remove();
    if (!owner || !header) return;
    const host = state.hosts.find((entry) => entry.id === owner.host);
    const snapshot = state.snapshots.get(owner.host);
    const chat = snapshot?.chats.find((entry) => entry.id === activeSession());
    const project = snapshot?.projects.find((entry) => entry.id === chat?.workspace_id);
    const detail = [host?.name, project?.root ?? chat?.workspace_root].filter(Boolean).join(' · ');
    if (!detail) return;
    let scope = header.querySelector('.xtools-rc-scope');
    if (!scope) {
      scope = element('div', 'xtools-rc-scope');
      header.append(scope);
    }
    if (scope.textContent !== detail) scope.textContent = detail;
    scope.title = detail;
  }

  function createManager() {
    const root = element('div', 'xtools-rc-manager');
    let editingTerminal;
    let sshDraft = '';
    let previous;
    let account;

    function terminalEditor(label, host) {
      const form = element('form', 'xtools-rc-terminal-form');
      const field = element('input', 'xtools-rc-ssh-input');
      field.type = 'text';
      field.autocomplete = 'off';
      field.spellcheck = false;
      field.setAttribute('aria-label', label.ssh);
      field.placeholder = 'user@host';
      field.value = sshDraft;
      field.addEventListener('input', () => {
        sshDraft = field.value;
        field.setCustomValidity('');
      });
      const save = element('button', 'xtools-rc-link', label.save);
      save.type = 'submit';
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!terminal.bind(host, field.value)) {
          field.setCustomValidity(label.invalidSsh);
          field.reportValidity();
          return;
        }
        editingTerminal = undefined;
        sshDraft = '';
        render();
        [...root.querySelectorAll('.xtools-rc-terminal-edit')].find((edit) => edit.dataset.xtoolsTerminal === host)?.focus();
        schedule();
      });
      form.append(field, save);
      return form;
    }

    function render(state = adapter.describe()) {
      if (account !== state.inventory?.account) {
        account = state.inventory?.account;
        editingTerminal = undefined;
      }
      const lang = language();
      const label = messages[lang] ?? messages.en;
      const devices = state.inventory?.devices ?? [];
      const bindings = devices.map((device) => terminal.targetFor(remoteHost(account, device.id)));
      const fingerprint = JSON.stringify([lang, account, state.status, devices, state.selection, bindings, terminal.available, editingTerminal]);
      if (previous === fingerprint) return;
      previous = fingerprint;
      const previousField = root.querySelector('.xtools-rc-ssh-input');
      const restoreFocus = previousField && document.activeElement === previousField;
      root.replaceChildren(element('p', 'xtools-rc-help', label.connect));
      devices.forEach((device, index) => {
        const host = remoteHost(account, device.id);
        const deviceRow = element('div', 'xtools-rc-device');
        const row = element('label', 'xtools-rc-device-choice');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = state.selection.includes(device.id);
        input.addEventListener('change', () => {
          adapter.select(device.id, input.checked);
          if (input.checked) {
            expanded.add(host);
            if (device.online) perform(() => adapter.load(host), host);
          } else if (editingTerminal === host) editingTerminal = undefined;
          render();
        });
        row.append(input, element('span', 'xtools-rc-device-name', device.name),
          element('span', 'xtools-rc-status', device.online ? label.ready : label.offline));
        deviceRow.append(row);
        if (input.checked && terminal.available) {
          const bound = bindings[index];
          const edit = button('xtools-rc-link xtools-rc-terminal-edit', bound ? `${label.terminal} ✓` : label.terminal, () => {
            editingTerminal = editingTerminal === host ? undefined : host;
            sshDraft = bound ?? '';
            render();
            const field = root.querySelector('.xtools-rc-ssh-input');
            (field ?? [...root.querySelectorAll('.xtools-rc-terminal-edit')].find((control) => control.dataset.xtoolsTerminal === host))?.focus();
          });
          edit.dataset.xtoolsTerminal = host;
          edit.setAttribute('aria-expanded', String(editingTerminal === host));
          edit.title = bound ?? label.ssh;
          deviceRow.append(edit);
        }
        root.append(deviceRow);
        if (input.checked && editingTerminal === host) root.append(terminalEditor(label, host));
      });
      if (state.status !== 'ready' || !devices.length) root.append(element('p', 'xtools-rc-help',
        state.status === 'ready' ? label.noDevices
          : state.status === 'idle' ? label.loading : label.failures[state.status] ?? label.error));
      root.append(button('xtools-rc-link', label.refresh, () => void adapter.refresh(true)));
      if (restoreFocus) {
        const field = root.querySelector('.xtools-rc-ssh-input');
        field?.focus();
        field?.setSelectionRange(previousField.selectionStart, previousField.selectionEnd);
      }
    }

    return { root, render };
  }

  const sidebarManager = createManager();

  function render(app) {
    const state = adapter.describe();
    renderScope(state, app);
    for (const row of app.querySelectorAll('.session-list-panel [data-session-id]')) {
      const remote = remoteIdOrigin(row.dataset.sessionId);
      row.classList.toggle('xtools-rc-native-row', Boolean(remote));
    }
    for (const group of app.querySelectorAll('.session-list-panel .group')) {
      const rows = [...group.querySelectorAll('[data-session-id]')];
      if (rows.length) group.classList.toggle('xtools-rc-native-row', rows.every((row) => remoteIdOrigin(row.dataset.sessionId)));
    }
    const list = app.querySelector('.session-list-panel .sessions');
    if (!list) return;
    if (panel?.parentElement !== list) {
      panel = element('section', 'xtools-rc-sidebar');
      list.append(panel);
      previous = undefined;
    }
    if (account !== state.inventory?.account) {
      account = state.inventory?.account;
      expanded.clear();
      projects.clear();
    }
    const lang = language();
    const label = messages[lang] ?? messages.en;
    const current = JSON.stringify([lang, state.status, state.inventory, state.selection, [...state.snapshots],
      [...expanded], [...projects], [...loading], error, managing, activeSession(), terminal.available]);
    if (current === previous) {
      if (managing) sidebarManager.render(state);
      return;
    }
    previous = current;
    panel.setAttribute('aria-label', label.title);
    const head = element('div', 'xtools-rc-section-head');
    head.append(element('span', 'xtools-rc-section-title', label.title), button('xtools-rc-link', label.manage, () => {
      managing = !managing;
      if (managing) void adapter.refresh(true);
      schedule();
    }));
    const focused = sidebarManager.root.contains(document.activeElement) ? document.activeElement : null;
    panel.replaceChildren(head);

    if (managing) {
      panel.append(sidebarManager.root);
      focused?.focus();
      sidebarManager.render(state);
    }

    if (!managing && state.status !== 'ready' && state.hosts.length) {
      panel.append(element('p', 'xtools-rc-help', label.failures[state.status] ?? label.error));
    }
    for (const host of state.hosts) {
      const shown = expanded.has(host.id);
      const group = element('div', 'xtools-rc-host');
      const row = button('xtools-rc-row xtools-rc-disclosure', '', () => {
        if (expanded.has(host.id)) expanded.delete(host.id);
        else {
          expanded.add(host.id);
          if (host.status === 'ready') perform(() => adapter.load(host.id), host.id);
        }
        schedule();
      });
      row.dataset.xtoolsHost = host.id;
      row.setAttribute('aria-expanded', String(shown));
      row.append(element('span', 'xtools-rc-device-name', host.name),
        element('span', 'xtools-rc-status', host.status === 'ready' ? label.ready : label.offline));
      group.append(row);
      if (shown) {
        const cache = state.snapshots.get(host.id);
        if (cache) {
          for (const project of cache.projects) group.append(remoteProject(label, host, project,
            cache.chats.filter((chat) => chat.workspace_id === project.id)));
          if (host.status !== 'ready') group.append(element('p', 'xtools-rc-help',
            `${label.updated} ${new Date(cache.updatedAt).toLocaleTimeString()}`));
          if (cache.next && host.status === 'ready') group.append(button('xtools-rc-link', label.more,
            () => perform(() => adapter.load(host.id, true), host.id)));
        } else {
          group.append(element('p', 'xtools-rc-help', loading.has(host.id) ? label.loading : label.empty));
        }
        if (error === host.id) group.append(element('p', 'xtools-rc-help', label.error));
      }
      panel.append(group);
    }
  }
  return { render, createManager };
}
