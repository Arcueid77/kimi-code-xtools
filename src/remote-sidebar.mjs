import { remoteHost, remoteIdOrigin } from './remote-identity.mjs';

const messages = {
  zh: {
    title: '远程主机', manage: '管理', refresh: '刷新', connect: '选择要接入的远程主机',
    offline: '离线', ready: '在线', loading: '正在加载…', noDevices: '暂无可接入的设备',
    failure: '无法连接远控后台', terminal: '终端', ssh: 'SSH 地址', save: '保存', cancel: '取消',
    invalidSsh: '请输入 SSH 别名、user@host 或 ssh://user@host:port。',
    cached: (time) => `上次缓存 ${time}`,
    nativeUnavailable: '当前客户端的管理控件不可用。',
    login: '请登录有效的 Kimi 账号',
  },
  en: {
    title: 'Remote hosts', manage: 'Manage', refresh: 'Refresh', connect: 'Select remote hosts to connect',
    offline: 'Offline', ready: 'Online', loading: 'Loading…', noDevices: 'No devices to connect',
    failure: 'Remote Control is unavailable', terminal: 'Terminal', ssh: 'SSH address', save: 'Save', cancel: 'Cancel',
    invalidSsh: 'Enter an SSH alias, user@host, or ssh://user@host:port.',
    cached: (time) => `Last cached at ${time}`,
    nativeUnavailable: 'The native device controls are unavailable on this Desktop build.',
    login: 'Sign in to Kimi to connect devices',
  },
};

export function createRemoteSidebar(adapter, { language, activeSession, schedule, terminal, nativeUi, store }) {
  const collapsed = new Set();
  const headings = new Map();
  const decorated = new Map();
  const keyboardRows = new Set();
  let list;
  let header;
  let headerView;
  let managing = false;
  let account;

  const labels = () => messages[language()] ?? messages.en;
  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function text(node, value) { if (node.textContent !== value) node.textContent = value; }
  function nativeButton(api, label, props) {
    return api.vnode(api.Button, { variant: 'ghost', size: 'xs', ...props }, { default: () => label });
  }

  function createManager({ close } = {}) {
    const root = element('div', 'xtools-rc-manager-mount');
    let editing;
    let draft = '';
    let invalid = false;
    let editorButton;
    let mounted;
    let previousAccount;

    function closeEditor() {
      editing = undefined;
      mounted?.update();
      editorButton?.focus();
      editorButton = undefined;
    }

    function renderView(api) {
      const state = adapter.describe();
      const label = labels();
      const devices = state.inventory?.devices ?? [];
      const h = api.vnode;
      const rows = [h('p', { class: 'xtools-rc-help' }, label.connect)];
      for (const device of devices) {
        const host = remoteHost(state.inventory.account, device.id);
        const selected = state.selection.includes(device.id);
        const online = state.status === 'ready' && device.online;
        const binding = terminal.targetFor(host);
        rows.push(h('div', { class: 'xtools-rc-device', key: device.id }, [
          h(api.Checkbox, {
            modelValue: selected, label: device.name, title: device.name, class: 'xtools-rc-device-choice',
            'onUpdate:modelValue': (value) => {
              adapter.select(device.id, value);
              if (value) {
                collapsed.delete(host);
                if (online) void adapter.load(host).catch(() => {});
              } else if (editing === host) {
                editing = undefined;
                editorButton = undefined;
              }
              mounted?.update();
              schedule();
            },
          }, { default: () => device.name }),
          h('span', { class: 'xtools-rc-status' }, online ? label.ready : label.offline),
          selected && terminal.available ? nativeButton(api, h('span', { class: 'xtools-rc-terminal-label' }, label.terminal), {
            class: 'xtools-rc-terminal-edit', icon: 'terminal', title: binding ?? label.ssh,
            'data-bound': binding ? '' : undefined, 'aria-expanded': editing === host,
            'aria-label': binding ? `${label.terminal} ✓` : label.terminal,
            onClick(event) {
              if (editing === host) return closeEditor();
              editing = host;
              editorButton = event.currentTarget;
              draft = binding ?? '';
              invalid = false;
              mounted?.update();
            },
          }) : null,
        ]));
        if (selected && terminal.available && editing === host) {
          rows.push(h('form', {
            key: host, class: 'xtools-rc-terminal-form', onSubmit(event) {
              event.preventDefault();
              invalid = !terminal.bind(host, draft);
              if (!invalid) closeEditor();
              else mounted?.update();
              schedule();
            },
          }, [
            h(api.Input, { class: 'xtools-rc-ssh-input', size: 'xs', modelValue: draft, placeholder: 'user@host',
              'aria-label': label.ssh, 'aria-invalid': invalid, error: invalid, autocomplete: 'off', spellcheck: false,
              onVnodeMounted: ({ el }) => el?.focus(),
              'onUpdate:modelValue': (value) => { draft = value; invalid = false; mounted?.update(); } }),
            nativeButton(api, label.save, { type: 'submit' }),
            nativeButton(api, label.cancel, { onClick: closeEditor }),
          ]));
          if (invalid) rows.push(h('p', { class: 'xtools-rc-help', role: 'alert' }, label.invalidSsh));
        }
      }
      if (state.status !== 'ready' || !devices.length) rows.push(h('p', { class: 'xtools-rc-help' },
        state.status === 'ready' ? label.noDevices : state.status === 'idle' ? label.loading :
          state.status === 'login-required' ? label.login : label.failure));
      rows.push(nativeButton(api, label.refresh, { onClick: () => void adapter.refresh(true) }));
      const controls = h('div', { class: 'xtools-rc-manager', role: 'group', 'aria-label': label.title }, rows);
      return close ? h(api.Menu, {
        id: 'xtools-rc-sidebar-manager', role: 'dialog', 'aria-label': label.title, class: 'xtools-rc-manager-menu',
        onVnodeMounted: ({ el }) => el?.querySelector('.ui-check__input, .ui-button')?.focus(),
        onKeydown(event) {
          if (event.key !== 'Escape' || event.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          close();
        },
      }, { default: () => controls }) : controls;
    }

    return { root, render() {
      const current = adapter.describe().inventory?.account;
      if (previousAccount !== current) {
        previousAccount = current;
        editing = undefined;
        editorButton = undefined;
      }
      if (mounted) mounted.update();
      else {
        mounted = nativeUi.mount(root, renderView);
        if (!mounted) text(root, labels().nativeUnavailable);
      }
    }, dispose() {
      mounted?.dispose();
      mounted = undefined;
      editing = undefined;
      editorButton = undefined;
      root.replaceChildren();
      root.remove();
    } };
  }

  const sidebarManager = createManager({ close() {
    managing = false;
    header?.querySelector('.xtools-rc-manage')?.focus();
    schedule();
  } });

  function renderScope(state, app) {
    const id = activeSession();
    const owner = remoteIdOrigin(id);
    const target = app.querySelector('.chat-header') ?? app.querySelector('.ws-pill-row');
    for (const old of app.querySelectorAll('.xtools-rc-scope')) if (!owner || old.parentElement !== target) old.remove();
    if (!owner || !target) return;
    const snapshot = state.snapshots.get(owner.host);
    const session = snapshot?.chats.find((chat) => chat.id === id);
    const workspace = snapshot?.projects.find((project) => project.id === session?.workspace_id);
    const detail = [state.hosts.find((host) => host.id === owner.host)?.name, workspace?.root ?? session?.workspace_root]
      .filter(Boolean).join(' · ');
    if (!detail) return;
    let scope = target.querySelector('.xtools-rc-scope');
    if (!scope) { scope = element('div', 'xtools-rc-scope'); target.append(scope); }
    text(scope, detail);
    scope.title = detail;
  }

  function restore(row, order) {
    row.classList.remove('xtools-rc-native-grouped', 'xtools-rc-host-collapsed');
    row.style.order = order;
  }

  function onRowKey(event) {
    if (event.isComposing || event.repeat || !keyboardRows.has(event.target) || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    event.target.click();
  }

  function updateRowFocus(rows) {
    const focusable = new Set();
    for (const row of rows) {
      if (row.matches('[data-session-id]')) focusable.add(row);
      for (const child of row.querySelectorAll('.gh, [data-session-id]')) focusable.add(child);
    }
    for (const row of keyboardRows) if (!focusable.has(row)) {
      row.removeAttribute('tabindex');
      row.classList.remove('xtools-rc-keyboard-row');
      keyboardRows.delete(row);
    }
    for (const row of focusable) if (!row.hasAttribute('tabindex')) {
      row.tabIndex = 0;
      row.classList.add('xtools-rc-keyboard-row');
      keyboardRows.add(row);
    }
  }

  function clearList() {
    sidebarManager.dispose();
    headerView?.dispose();
    headerView = undefined;
    header?.remove();
    header = undefined;
    for (const { heading, note } of headings.values()) {
      heading.remove();
      note.remove();
    }
    headings.clear();
    for (const [row, order] of decorated) restore(row, order);
    decorated.clear();
    updateRowFocus([]);
    list?.removeEventListener('keydown', onRowKey);
    list?.classList.remove('xtools-rc-grouped');
  }

  function render(app) {
    const state = adapter.describe();
    renderScope(state, app);
    const target = app.querySelector('.session-list-panel .sessions');
    if (target !== list) {
      clearList();
      list = target;
      list?.addEventListener('keydown', onRowKey);
    }
    if (!list) return;
    if (account !== state.inventory?.account) {
      account = state.inventory?.account;
      collapsed.clear();
    }
    list.classList.add('xtools-rc-grouped');
    if (!header) {
      header = element('section', 'xtools-rc-sidebar');
      header.style.order = '10';
      const top = element('div', 'xtools-rc-section-head');
      header.append(top);
      const renderHeader = (api) => api.vnode('div', { class: 'xtools-rc-device' }, [
        api.vnode('span', { class: 'xtools-rc-section-title' }, labels().title),
        nativeButton(api, labels().manage, {
          class: 'xtools-rc-manage', 'aria-haspopup': 'dialog', 'aria-expanded': managing,
          'aria-controls': managing ? 'xtools-rc-sidebar-manager' : undefined, onClick() {
            managing = !managing;
            if (managing) void adapter.refresh(true);
            schedule();
          },
        }),
      ]);
      list.append(header);
      headerView = nativeUi.mount(top, renderHeader);
      if (!headerView) text(top, labels().title);
    } else if (!headerView && nativeUi.available) {
      header.remove();
      header = undefined;
      schedule();
    }
    headerView?.update();
    if (managing) {
      if (sidebarManager.root.parentElement !== header) header.append(sidebarManager.root);
      sidebarManager.render();
    } else if (sidebarManager.root.isConnected) sidebarManager.dispose();

    const groups = new Map(state.hosts.map((host, index) => [host.id, { host, index, rows: [] }]));
    const sessions = new Map((store('kimi.sessions')?.sessions ?? []).map((session) => [session.id, session]));
    for (const row of list.querySelectorAll(':scope > :is([data-ws-id], [data-session-id], .done-group)')) {
      const id = row.dataset.wsId ?? row.dataset.sessionId ?? row.querySelector('[data-session-id]')?.dataset.sessionId;
      const host = remoteIdOrigin(id)?.host ?? remoteIdOrigin(sessions.get(id)?.workspaceId)?.host;
      groups.get(host)?.rows.push(row);
    }
    const present = new Set([...groups.values()].flatMap(({ rows }) => rows));
    updateRowFocus(present);
    for (const [row, order] of decorated) if (!present.has(row)) {
      restore(row, order);
      decorated.delete(row);
    }
    for (const [id, { heading, note }] of headings) if (!groups.has(id)) {
      heading.remove();
      note.remove();
      headings.delete(id);
    }
    for (const [id, { host, index, rows }] of groups) {
      let { heading, note } = headings.get(id) ?? {};
      if (!heading) {
        heading = element('button', 'xtools-rc-host-heading');
        heading.type = 'button';
        heading.dataset.xtoolsHost = id;
        heading.append(element('span', 'xtools-rc-device-name'), element('span', 'xtools-rc-status'));
        heading.addEventListener('click', () => {
          if (collapsed.has(id)) collapsed.delete(id);
          else collapsed.add(id);
          if (!collapsed.has(id) && adapter.describe().hosts.some((item) => item.id === id && item.status === 'ready')) {
            void adapter.load(id).catch(() => {});
          }
          schedule();
        });
        note = element('p', 'xtools-rc-cache-note');
        headings.set(id, { heading, note });
        list.append(heading, note);
      }
      const open = !collapsed.has(id);
      const label = labels();
      const cached = state.snapshots.get(id);
      heading.style.order = String(20 + index * 2);
      note.style.order = heading.style.order;
      heading.setAttribute('aria-expanded', String(open));
      text(heading.firstElementChild, host.name);
      text(heading.lastElementChild, host.status === 'ready' ? label.ready : label.offline);
      note.hidden = !open || !cached || host.status === 'ready';
      const cachedText = note.hidden ? '' : label.cached(new Date(cached.updatedAt).toLocaleTimeString(language() === 'zh' ? 'zh-CN' : 'en'));
      text(note, cachedText);
      heading.title = cachedText || host.name;
      for (const row of rows) {
        if (!decorated.has(row)) decorated.set(row, row.style.order);
        row.style.order = String(21 + index * 2);
        row.classList.add('xtools-rc-native-grouped');
        row.classList.toggle('xtools-rc-host-collapsed', !open);
      }
    }
  }

  return { render, createManager, dispose(app) {
    clearList();
    list = undefined;
    managing = false;
    for (const node of app.querySelectorAll('.xtools-rc-scope')) node.remove();
  } };
}
