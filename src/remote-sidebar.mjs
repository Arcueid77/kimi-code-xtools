import { remoteIdOrigin } from './remote-identity.mjs';
import { icon, iconButton, nativeInstances } from './native-ui.mjs';
import { remoteProjectDialog } from './remote-project-dialog.mjs';

const messages = {
  zh: {
    title: '远程主机', manage: '管理', refresh: '刷新', connect: '选择要接入的远程主机', newProject: '新建项目',
    expandProjects: '展开全部项目会话', collapseProjects: '折叠全部项目会话',
    offline: '离线', online: '在线', disconnected: '未连接', unknown: '状态未知',
    lastOnline: '上次在线', lastOffline: '上次离线', loading: '正在加载…', noDevices: '暂无可接入的设备',
    connecting: '正在获取设备…', failure: '远控后台未连接', terminal: '终端', ssh: 'SSH 地址', save: '保存', cancel: '取消',
    sshBound: '已绑定 SSH',
    loadFailed: '未能加载项目和会话', empty: '暂无项目和会话', noCache: '暂无缓存', retry: '重试',
    invalidSsh: '请输入 SSH 别名、user@host 或 ssh://user@host:port。',
    cached: (time) => `上次缓存 ${time}`,
    nativeUnavailable: '当前客户端的管理控件不可用。',
    login: '请登录有效的 Kimi 账号',
  },
  en: {
    title: 'Remote hosts', manage: 'Manage', refresh: 'Refresh', connect: 'Select remote hosts to connect', newProject: 'New project',
    expandProjects: 'Expand all projects', collapseProjects: 'Collapse all projects',
    offline: 'Offline', online: 'Online', disconnected: 'Disconnected', unknown: 'Status unknown',
    lastOnline: 'Last seen online', lastOffline: 'Last seen offline', loading: 'Loading…', noDevices: 'No devices to connect',
    connecting: 'Finding devices…', failure: 'Remote Control is disconnected', terminal: 'Terminal', ssh: 'SSH address', save: 'Save', cancel: 'Cancel',
    sshBound: 'SSH binding saved',
    loadFailed: 'Could not load projects and chats', empty: 'No projects or chats', noCache: 'No cached projects or chats', retry: 'Retry',
    invalidSsh: 'Enter an SSH alias, user@host, or ssh://user@host:port.',
    cached: (time) => `Last cached at ${time}`,
    nativeUnavailable: 'The native device controls are unavailable on this Desktop build.',
    login: 'Sign in to Kimi to connect devices',
  },
};

// SessionListPanel's global toggle replaces the entire set of collapsed IDs.
// Use the same reactive state and groupClick event as each native project row.
export function hostProjectToggle(host, projects) {
  function belongs(group, id) {
    const props = group.props;
    return !group.isUnmounted && !props.inPinnedSection && props.group?.workspace?.id === id &&
      props.group.workspace.hostId === host && typeof props.isCollapsed === 'function' && typeof group.emit === 'function';
  }
  const groups = [...projects].filter(([id, group]) => belongs(group, id));
  if (!groups.length) return;
  const expand = groups.every(([id, group]) => group.props.isCollapsed(id));
  return {
    expand,
    onClick(event) {
      event.stopPropagation();
      for (const [id, group] of groups) {
        if (belongs(group, id) && group.props.isCollapsed(id) === expand) group.emit('groupClick', id, event);
      }
    },
  };
}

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
  let picker;
  let reveal;

  const labels = () => messages[language()] ?? messages.en;
  function element(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function text(node, value) { if (node.textContent !== value) node.textContent = value; }
  function nativeButton(api, label, props) {
    return api.vnode(api.Button, { size: 'xs', variant: 'secondary', ...props,
      class: [props.class, { 'xtools-quiet': !props.variant }] }, { default: () => label });
  }

  function statusBadge(api, device, label) {
    const last = device.lastStatus === 'online' ? label.lastOnline : device.lastStatus === 'offline' ? label.lastOffline : '';
    return api.vnode('span', { class: 'xtools-rc-status', 'data-device-status': device.status }, [
      api.vnode('span', { class: 'xtools-rc-current-status' }, label[device.status]),
      last ? api.vnode('span', { class: 'xtools-rc-last-status' }, last) : null,
    ]);
  }

  function feedback(api, message, { loading = false, retry, cached } = {}) {
    const h = api.vnode;
    return h('div', { class: 'xtools-rc-feedback', role: 'status' }, [
      h('div', { class: 'xtools-rc-feedback-content' }, [
        loading && api.Spinner ? h(api.Spinner, { size: 'sm' }) : null,
        h('span', null, message),
        retry ? nativeButton(api, labels().retry, { onClick: retry }) : null,
      ]),
      cached ? h('span', { class: 'xtools-rc-cache-note' }, cached) : null,
    ]);
  }

  function loadDevice(host) { void adapter.load(host).catch(() => {}); }

  function newProject(device) {
    if (picker) return;
    reveal = undefined;
    picker = remoteProjectDialog({
      adapter, device, language, nativeUi,
      onClose() { picker = undefined; },
      onAdded(id) {
        collapsed.delete(device.hostId);
        reveal = { id, host: device.hostId, until: Date.now() + 15_000 };
        schedule();
      },
    });
  }

  function locateProject(app, groups) {
    if (!reveal) return;
    const { host, id, until } = reveal;
    if (!groups.has(host) || Date.now() > until || collapsed.has(host)) { reveal = undefined; return; }
    if (!store('kimi.workspaces')?.workspaces?.some((item) => item.id === id && item.hostId === host)) return;
    const panel = nativeInstances(app, 'SessionListPanel', list).next().value;
    if (typeof panel?.exposed?.locateWorkspace === 'function') {
      reveal = undefined;
      panel.exposed.locateWorkspace(id);
      return;
    }
    const row = groups.get(host).rows.find((item) => item.dataset.wsId === id);
    if (!row) return;
    reveal = undefined;
    row.scrollIntoView({ block: 'nearest' });
    row.querySelector('.gh')?.focus({ preventScroll: true });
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
      const { devices } = state;
      const h = api.vnode;
      const rows = [h('p', { class: 'xtools-rc-help' }, label.connect)];
      for (const device of devices) {
        const { hostId: host, selected, status } = device;
        const binding = terminal.targetFor(host);
        rows.push(h('div', { class: 'xtools-rc-device', key: device.id, 'data-xtools-device': host }, [
          h(api.Checkbox, {
            modelValue: selected, disabled: state.status !== 'ready', label: device.name, title: device.name, class: 'xtools-rc-device-choice',
            'onUpdate:modelValue': (value) => {
              adapter.select(device.id, value);
              if (value) {
                collapsed.delete(host);
                if (status === 'online') loadDevice(host);
              } else if (editing === host) {
                editing = undefined;
                editorButton = undefined;
              }
              mounted?.update();
              schedule();
            },
          }, { default: () => device.name }),
          statusBadge(api, device, label),
          selected && terminal.available ? nativeButton(api, h('span', { class: 'xtools-rc-terminal-label' }, label.terminal), {
            class: 'xtools-rc-terminal-edit', icon: 'terminal', title: binding ?? label.ssh,
            'data-bound': binding ? '' : undefined, 'aria-expanded': editing === host,
            'aria-label': binding ? `${label.terminal} · ${label.sshBound}` : label.terminal,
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
            nativeButton(api, label.save, { type: 'submit', variant: 'primary' }),
            nativeButton(api, label.cancel, { onClick: closeEditor }),
          ]));
          if (invalid) rows.push(h('p', { class: 'xtools-rc-help', role: 'alert' }, label.invalidSsh));
        }
      }
      if (state.status !== 'ready' || !devices.length) rows.push(feedback(api,
        state.status === 'ready' ? label.noDevices : state.status === 'idle' ? label.connecting :
          state.status === 'login-required' ? label.login : label.failure, { loading: state.status === 'idle' }));
      rows.push(nativeButton(api, label.refresh, { loading: state.checking, icon: 'refresh', disabled: state.checking, onClick: () => void adapter.refresh(true) }));
      const controls = h('div', { class: 'xtools-rc-manager', role: 'group', 'aria-label': label.title }, rows);
      return close ? h(api.Menu, {
        id: 'xtools-rc-sidebar-manager', role: 'dialog', 'aria-label': label.title, class: 'xtools-rc-manager-menu',
        onVnodeMounted: ({ el }) => el?.querySelector('.ui-check__input:not([disabled]), .ui-button:not([disabled])')?.focus(),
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
  const popover = typeof sidebarManager.root.showPopover === 'function';
  if (popover) {
    sidebarManager.root.setAttribute('popover', 'auto');
    sidebarManager.root.classList.add('xtools-rc-manager-popover');
    sidebarManager.root.addEventListener('toggle', (event) => {
      if (event.newState === 'closed' && managing) { managing = false; schedule(); }
    });
  }

  function positionManager() {
    const anchor = header?.querySelector('.xtools-rc-manage');
    if (!popover || !anchor) return;
    const doc = anchor.ownerDocument;
    const { width, right, top } = header.getBoundingClientRect();
    const viewport = doc.documentElement;
    const panelWidth = Math.min(Math.max(width + 16, 210), viewport.clientWidth - 16);
    const left = right + panelWidth + 4 <= viewport.clientWidth ? right + 4 : Math.max(8, right - panelWidth);
    const panel = sidebarManager.root;
    panel.style.width = `${panelWidth}px`;
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(8, Math.min(top, viewport.clientHeight - panel.offsetHeight - 8))}px`;
  }

  function dismissManager() {
    if (!managing) return;
    managing = false;
    schedule();
  }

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
    row.removeAttribute('data-xtools-rc-host-row');
    row.removeAttribute('data-xtools-rc-host-collapsed');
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
      row.removeAttribute('data-xtools-rc-keyboard-row');
      keyboardRows.delete(row);
    }
    for (const row of focusable) if (!row.hasAttribute('tabindex')) {
      row.tabIndex = 0;
      row.toggleAttribute('data-xtools-rc-keyboard-row', true);
      keyboardRows.add(row);
    }
  }

  function clearList() {
    managing = false;
    sidebarManager.dispose();
    headerView?.dispose();
    headerView = undefined;
    header?.remove();
    header = undefined;
    for (const { root, view } of headings.values()) {
      view?.dispose();
      root.remove();
    }
    headings.clear();
    for (const [row, order] of decorated) restore(row, order);
    decorated.clear();
    updateRowFocus([]);
    list?.removeEventListener('keydown', onRowKey);
    list?.removeEventListener('scroll', dismissManager);
    list?.removeAttribute('data-xtools-rc-grouped');
  }

  function render(app) {
    const state = adapter.describe();
    picker?.sync(state.devices);
    renderScope(state, app);
    const target = app.querySelector('.session-list-panel .sessions');
    if (target !== list) {
      clearList();
      list = target;
      list?.addEventListener('keydown', onRowKey);
      list?.addEventListener('scroll', dismissManager);
    }
    if (!list) return;
    if (account !== state.inventory?.account) {
      account = state.inventory?.account;
      collapsed.clear();
    }
    // Vue replaces the native class string when the projects section is folded.
    list.toggleAttribute('data-xtools-rc-grouped', true);
    if (!header) {
      header = element('section', 'xtools-rc-sidebar');
      header.style.order = '10';
      const top = element('div', 'xtools-rc-section-head');
      header.append(top);
      const renderHeader = (api) => [
        api.vnode('span', { class: 'xtools-rc-section-title' }, labels().title),
        nativeButton(api, labels().manage, {
          class: 'xtools-rc-manage', 'aria-haspopup': 'dialog', 'aria-expanded': managing,
          'aria-controls': managing ? 'xtools-rc-sidebar-manager' : undefined, onClick() {
            managing = !managing;
            if (managing) void adapter.refresh(true);
            schedule();
          },
        }),
      ];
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
      if (popover) {
        if (!sidebarManager.root.matches(':popover-open')) {
          sidebarManager.root.showPopover();
          sidebarManager.root.querySelector('.ui-check__input:not([disabled]), .ui-button:not([disabled])')?.focus();
        }
        positionManager();
      }
    } else if (sidebarManager.root.isConnected) sidebarManager.dispose();

    const groups = new Map(state.devices.filter((device) => device.selected).map((device, index) =>
      [device.hostId, { device, index, rows: [], projects: new Map() }]));
    const sessions = new Map((store('kimi.sessions')?.sessions ?? []).map((session) => [session.id, session]));
    for (const row of list.querySelectorAll(':scope > :is([data-ws-id], [data-session-id], .done-group)')) {
      const id = row.dataset.wsId ?? row.dataset.sessionId ?? row.querySelector('[data-session-id]')?.dataset.sessionId;
      const host = remoteIdOrigin(id)?.host ?? remoteIdOrigin(sessions.get(id)?.workspaceId)?.host;
      groups.get(host)?.rows.push(row);
    }
    const present = new Set([...groups.values()].flatMap(({ rows }) => rows));
    if (present.size) {
      for (const group of nativeInstances(app, 'WorkspaceGroup', list)) {
        const row = group.subTree?.el?.closest?.('[data-ws-id]');
        if (!present.has(row)) continue;
        const id = row.dataset.wsId;
        groups.get(remoteIdOrigin(id)?.host)?.projects.set(id, group);
      }
    }
    updateRowFocus(present);
    for (const [row, order] of decorated) if (!present.has(row)) {
      restore(row, order);
      decorated.delete(row);
    }
    for (const [id, { root, view }] of headings) if (!groups.has(id)) {
      view?.dispose();
      root.remove();
      headings.delete(id);
    }
    for (const [id, { device, index, rows, projects }] of groups) {
      const open = !collapsed.has(id);
      let card = headings.get(id);
      if (!card) {
        card = { root: element('div', 'xtools-rc-host') };
        headings.set(id, card);
        list.append(card.root);
      }
      card.device = device;
      card.projects = projects;
      card.cache = state.snapshots.get(id);
      card.root.style.order = String(20 + index * 2);
      if (card.view) card.view.update();
      else card.view = nativeUi.mount(card.root, (api) => renderHost(api, card));
      for (const row of rows) {
        if (!decorated.has(row)) decorated.set(row, row.style.order);
        row.style.order = String(21 + index * 2);
        row.setAttribute('data-xtools-rc-host-row', id);
        row.toggleAttribute('data-xtools-rc-host-collapsed', !open);
      }
    }
    locateProject(app, groups);
  }

  function renderHost(api, { device, cache, projects }) {
    const h = api.vnode;
    const label = labels();
    const { hostId, status, load } = device;
    const open = !collapsed.has(hostId);
    const toggle = open && hostProjectToggle(hostId, projects);
    const cached = cache && status !== 'online' ? label.cached(new Date(cache.updatedAt).toLocaleTimeString(language() === 'zh' ? 'zh-CN' : 'en')) : '';
    const tooltip = label.newProject + ' · ' + device.name;
    const controls = [h('div', {
      class: 'xtools-rc-host-line',
      onClick() {
        if (open) collapsed.add(hostId);
        else {
          collapsed.delete(hostId);
          if (status === 'online') loadDevice(hostId);
        }
        schedule();
      },
    }, [
      h(api.MenuItem ?? api.Button, {
        class: api.MenuItem ? 'xtools-rc-host-heading' : 'xtools-rc-host-heading xtools-quiet',
        variant: api.MenuItem ? undefined : 'secondary', role: 'button', 'data-xtools-host': hostId,
        title: cached || device.name, expanded: open, 'aria-expanded': open,
      }, { default: () => [icon(api, open ? 'chevron-down' : 'chevron-right'),
        h('span', { class: 'xtools-rc-device-name' }, device.name)] }),
      toggle ? iconButton(api, toggle.expand ? 'expand' : 'collapse',
        (toggle.expand ? label.expandProjects : label.collapseProjects) + ' · ' + device.name, {
          class: 'side-section-toggle xtools-rc-host-action xtools-rc-toggle-projects',
          fallback: toggle.expand ? '↗' : '↙', onClick: toggle.onClick,
        }) : null,
      iconButton(api, 'folder-plus', tooltip, {
        class: 'side-section-toggle xtools-rc-host-action xtools-rc-new-project', fallback: '+', 'aria-haspopup': 'dialog',
        onClick(event) { event.stopPropagation(); newProject(device); },
      }),
      statusBadge(api, device, label),
    ])];
    if (open && status !== 'online') {
      controls.push(h('p', { class: 'xtools-rc-cache-note' }, cached || label.noCache));
    } else if (open && (load === 'loading' || load === 'idle')) {
      controls.push(feedback(api, label.loading, { loading: true }));
    } else if (open && load === 'failed') {
      controls.push(feedback(api, label.loadFailed, { retry: () => loadDevice(hostId) }));
    } else if (open && cache?.projects.length === 0 && cache.chats.length === 0) controls.push(feedback(api, label.empty));
    return controls;
  }

  return { render, createManager, dispose(app) {
    picker?.dispose();
    reveal = undefined;
    clearList();
    list = undefined;
    managing = false;
    for (const node of app.querySelectorAll('.xtools-rc-scope')) node.remove();
  } };
}
