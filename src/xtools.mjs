import { createTpsMeter, observeKapSocket } from './tps.mjs';
import { findStandaloneWorkspace, openStandaloneSession, standaloneRoot } from './workspace.mjs';
import { installRemoteAdapter } from './remote-adapter.mjs';
import { createRemoteSidebar } from './remote-sidebar.mjs';
import { installCrossDeviceSearch } from './cross-device-search.mjs';
import { remoteHostOrigin, remoteIdOrigin } from './remote-identity.mjs';
import { createRemoteTerminal } from './remote-terminal.mjs';
import { watchReleaseReload } from './desktop-update.mjs';
import { installRemoteSessionUrls, sessionIdAtPath } from './remote-session-url.mjs';
import { groupRemoteProjects } from './project-groups.mjs';

const app = document.querySelector('#app');
const sidebarSearch = '.sidebar-actions > button.search';
const composerToolbar = '.toolbar-right';
const contextUsage = '.ctx-group';
const modelPicker = 'button.model-pill[aria-haspopup="menu"]';
const projectRow = '.ws-pill-row';
const projectMenu = '.ws-panel';
const nativeAddProject = ':scope > .ui-menu-item[role="button"]:not(.xtools-no-project)';
const localeText = '.sidebar-actions .search-input, .ws-ghost, .ws-panel > .ui-menu-item[role="button"]:not(.xtools-no-project)';
const hostElements = [sidebarSearch, composerToolbar, contextUsage, modelPicker, projectRow, projectMenu, '.ws-ghost',
  '.session-list-panel', '.chat-header'].join(', ');
const copy = {
  zh: {
    noProject: '不关联项目', newChat: '新建不关联项目的会话', chooseProject: '选择项目', close: '关闭',
    standaloneGroup: '无项目会话',
    speed: '生成速度', firstToken: '首字延迟', cacheHit: '缓存命中率', waiting: '当前会话还没有速度样本。',
    failure: '无法打开不关联项目的会话。请检查 Kimi 的本地服务和专用目录后重试。',
    opening: '正在打开…',
    measurement: (tokens, ms) => `最近一次模型请求输出 ${tokens} Token，流式生成 ${(ms / 1_000).toFixed(2)} 秒。`,
    estimated: '耗时由会话事件时间估算。',
  },
  en: {
    noProject: 'No project', newChat: 'New chat without a project', chooseProject: 'Select project', close: 'Close',
    standaloneGroup: 'No project',
    speed: 'Generation speed', firstToken: 'Time to first token', cacheHit: 'Cache hit rate', waiting: 'No speed sample for this chat yet.',
    failure: 'Could not open the standalone chat. Check the local Kimi service and the standalone directory, then try again.',
    opening: 'Opening…',
    measurement: (tokens, ms) => `The last model request generated ${tokens} tokens in ${(ms / 1_000).toFixed(2)} seconds.`,
    estimated: 'Duration estimated from conversation events.',
  },
};

function language() {
  const locale = app?.__vue_app__?.config?.globalProperties?.$i18n?.locale ?? document.documentElement.lang;
  return /^zh\b/i.test(locale) ? 'zh' : 'en';
}

function text() {
  return copy[language()];
}

function store(id) {
  return app?.__vue_app__?.config?.globalProperties?.$pinia?._s?.get(id);
}

function button(className, label, action) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.textContent = label;
  el.addEventListener('click', action);
  return el;
}

let scheduled = false;
let opening = false;
let panel;
let lastError = false;
let followingNativeState = false;
let tooltipId = 0;
const meter = createTpsMeter(schedule);
observeKapSocket(window, meter);
installRemoteSessionUrls(window);
const remote = installRemoteAdapter(window, { observeFrame: (data) => meter.observe(data), onChange: schedule });
const terminal = createRemoteTerminal({
  storage: window.localStorage,
  getHost: (id) => remote.describe().hosts.find((host) => host.id === id),
  getContext: terminalContext,
  language,
  onReady: schedule,
});
globalThis[Symbol.for('kimi-code-xtools.native-terminal')] = terminal.integrate;
const remoteSidebar = createRemoteSidebar(remote, { language, activeSession, schedule, terminal });

function activeSession() {
  return store('kimi.sessions')?.activeSessionId;
}

function terminalContext() {
  const routeId = sessionIdAtPath(window.location.pathname);
  const route = remoteIdOrigin(routeId);
  const active = remoteIdOrigin(activeSession());
  const workspace = store('kimi.workspaces')?.visibleWorkspace?.hostId;
  const host = route?.host ?? active?.host ?? (remoteHostOrigin(workspace) ? workspace : undefined);
  return { host, switching: Boolean(route && routeId !== activeSession()) };
}

function cachedSearchMatches(query) {
  const sessions = store('kimi.sessions')?.sessions ?? [];
  const projects = new Map((store('kimi.workspaces')?.workspacesView ?? []).map((project) => [project.id, project]));
  const hosts = store('kimi.hosts');
  const needle = query.toLowerCase();
  return sessions.flatMap((session) => {
    const project = projects.get(session.workspaceId);
    if (![session.title, session.lastPrompt, project?.name].some((value) => value?.toLowerCase().includes(needle))) return [];
    const hostId = session.hostId ?? project?.hostId;
    const host = hostId && hosts?.hostFor(hostId);
    if (hostId && host?.status !== 'ready') return [];
    return [{ id: session.id, title: session.title, snippet: session.lastPrompt,
      timestamp: typeof session.updatedAt === 'number' ? session.updatedAt : Date.parse(session.updatedAt) || 0,
      device: host?.name || host?.host || null }];
  });
}

function readout() {
  const sample = meter.sample(activeSession());
  const labels = text();
  if (!sample) return { number: '—', detail: labels.waiting, firstToken: '—', cacheHit: '—' };
  const ms = sample.firstTokenMs;
  const latency = ms === undefined ? '—' : ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(2)} s`;
  return {
    number: `${sample.estimated ? '≈ ' : ''}${sample.tps.toFixed(1)}`,
    detail: [labels.measurement(sample.tokens, sample.streamMs), sample.estimated ? labels.estimated : ''].filter(Boolean).join(' '),
    firstToken: ms !== undefined && sample.firstTokenEstimated ? `≈ ${latency}` : latency,
    cacheHit: sample.cacheHitRate === undefined ? '—' : `${sample.cacheHitRate.toFixed(1)}%`,
  };
}

function refreshSpeedBadges() {
  const anchors = new Set();
  for (const toolbar of app.querySelectorAll(composerToolbar)) {
    const control = toolbar.querySelector(contextUsage) ?? toolbar.querySelector(modelPicker);
    const anchor = [...toolbar.children].find((child) => child.contains(control));
    if (anchor) anchors.add(anchor);
  }
  for (const indicator of app.querySelectorAll('.xtools-tps')) {
    if (!anchors.has(indicator.nextElementSibling)) indicator.remove();
  }

  const labels = text();
  const { number, detail, firstToken, cacheHit } = readout();
  for (const anchor of anchors) {
    let indicator = anchor.previousElementSibling;
    if (!indicator?.classList.contains('xtools-tps')) {
      indicator = document.createElement('span');
      indicator.className = 'xtools-tps';
      indicator.tabIndex = 0;
      const id = `xtools-tps-details-${++tooltipId}`;
      indicator.setAttribute('aria-describedby', id);
      indicator.innerHTML = `
        <span class="xtools-tps-value" aria-live="polite"></span>
        <span class="xtools-tps-tooltip" role="tooltip" id="${id}">
          <span class="xtools-tps-metrics">
            <span class="xtools-first-token-label"></span><strong class="xtools-first-token"></strong>
            <span class="xtools-cache-hit-label"></span><strong class="xtools-cache-hit"></strong>
          </span>
          <span class="xtools-tps-detail"></span>
        </span>`;
      anchor.before(indicator);
    }
    const value = indicator.querySelector('.xtools-tps-value');
    const label = `${number} TPS`;
    if (value.textContent !== label) value.textContent = label;
    indicator.querySelector('.xtools-first-token-label').textContent = labels.firstToken;
    indicator.querySelector('.xtools-first-token').textContent = firstToken;
    indicator.querySelector('.xtools-cache-hit-label').textContent = labels.cacheHit;
    indicator.querySelector('.xtools-cache-hit').textContent = cacheHit;
    indicator.querySelector('.xtools-tps-detail').textContent = detail;
  }
}

function refreshPanel() {
  if (!panel) return;
  const { number, detail } = readout();
  panel.querySelector('.xtools-meter-label').textContent = text().speed;
  panel.querySelector('.xtools-panel-speed').textContent = `${number} TPS`;
  panel.querySelector('.xtools-detail').textContent = detail;
  panel.querySelector('.xtools-notice').textContent = lastError ? text().failure : '';
  panel.querySelector('.xtools-close').textContent = text().close;
  const action = panel.querySelector('.xtools-primary');
  action.textContent = opening ? text().opening : text().newChat;
  action.disabled = opening;
}

function showPanel() {
  if (!panel) {
    panel = document.createElement('dialog');
    panel.className = 'xtools-panel';
    panel.setAttribute('aria-labelledby', 'xtools-panel-title');
    panel.innerHTML = `
      <div class="xtools-panel-header"><h2 id="xtools-panel-title">XTools</h2></div>
      <div class="xtools-meter">
        <div class="xtools-meter-label"></div><strong class="xtools-panel-speed"></strong>
        <p class="xtools-detail"></p>
      </div>
      <p class="xtools-notice" role="alert"></p>`;
    panel.querySelector('.xtools-panel-header').append(button('xtools-close', text().close, () => panel.close()));
    panel.append(button('xtools-primary', text().newChat, openNewChat));
    panel.addEventListener('click', (event) => {
      if (event.target !== panel) return;
      const rect = panel.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        panel.close();
      }
    });
    document.body.append(panel);
  }
  refreshPanel();
  if (!panel.open) panel.showModal();
}

async function openNewChat() {
  if (opening) return;
  opening = true;
  lastError = false;
  refresh();
  try {
    const workspaces = store('kimi.workspaces');
    if (!workspaces) throw new Error('native workspace store unavailable');
    await openStandaloneSession(window, workspaces);
    if (panel?.open) panel.close();
    requestAnimationFrame(() => {
      app.querySelector('.empty-composer .ProseMirror[contenteditable="true"]')?.focus();
    });
  } catch {
    lastError = true;
    showPanel();
  } finally {
    opening = false;
    refresh();
  }
}

function emptyProjectMenu(row, nativeAdd) {
  let picker = row.querySelector('.xtools-empty-project-picker');
  if (!picker) {
    picker = document.createElement('details');
    picker.className = 'xtools-empty-project-picker';
    picker.innerHTML = '<summary></summary><div class="xtools-empty-project-menu"></div>';
    const add = button('ui-menu-item xtools-project-menu-item xtools-add-project', '', () => {
      picker.open = false;
      nativeAdd.click();
    });
    const icon = nativeAdd.querySelector('svg');
    if (icon) add.append(icon.cloneNode(true));
    add.append(document.createElement('span'));
    picker.lastElementChild.append(add);
    picker.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !picker.open) return;
      event.stopPropagation();
      picker.open = false;
      picker.firstElementChild.focus();
    });
    picker.addEventListener('focusout', (event) => {
      if (!picker.contains(event.relatedTarget)) picker.open = false;
    });
    nativeAdd.before(picker);
  }
  picker.firstElementChild.textContent = text().chooseProject;
  const menu = picker.lastElementChild;
  menu.querySelector('.xtools-add-project > span').textContent = nativeAdd.textContent.trim();
  return menu;
}

function syncProjectPicker(row, standalone, view, selected) {
  const chip = row.querySelector('button.ws-chip:not(.ws-ghost)');
  const nativeLabel = chip?.querySelector('.ws-chip-name');
  let standaloneLabel = chip?.querySelector('.xtools-standalone-label');
  if (nativeLabel) {
    chip.classList.toggle('xtools-standalone-selected', selected);
    if (selected) {
      if (!standaloneLabel) {
        standaloneLabel = document.createElement('span');
        standaloneLabel.className = 'xtools-standalone-label';
        nativeLabel.after(standaloneLabel);
      }
      standaloneLabel.textContent = text().noProject;
    } else {
      standaloneLabel?.remove();
    }
  }

  const ghost = row.querySelector('button.ws-ghost');
  if (!ghost) row.querySelector('.xtools-empty-project-picker')?.remove();
  const menu = ghost ? emptyProjectMenu(row, ghost) : row.querySelector(projectMenu);
  const hosts = store('kimi.hosts');
  if (menu && hosts) groupRemoteProjects(menu, store('kimi.workspaces').workspacesView, hosts.hosts, (id) => hosts.blocked(id));
  const add = menu?.querySelector(ghost ? '.xtools-add-project' : nativeAddProject);
  if (!add) return;
  let option = menu.querySelector('.xtools-no-project');
  if (!option) {
    option = button('ui-menu-item xtools-project-menu-item xtools-no-project', '', (event) => {
      event.stopPropagation();
      if (ghost) menu.parentElement.open = false;
      else if (chip?.getAttribute('aria-expanded') === 'true') chip.click();
      if (option.getAttribute('aria-pressed') !== 'true') void openNewChat();
    });
    option.innerHTML = `
      <svg class="xtools-no-project-icon" width="16" height="16" viewBox="0 0 16 16" fill="none"
        stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
        <circle cx="8" cy="8" r="5.5"/><path d="m4.2 11.8 7.6-7.6"/>
      </svg>
      <span class="xtools-no-project-label"></span>
      <svg class="xtools-no-project-check" width="14" height="14" viewBox="0 0 16 16" fill="none"
        stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m3 8 3 3 7-7"/>
      </svg>`;
  }
  if (add.nextElementSibling !== option) add.after(option);
  option.disabled = opening;
  option.setAttribute('aria-pressed', String(selected));
  option.querySelector('.xtools-no-project-label').textContent = text().noProject;

  if (!standalone || !view) return;
  for (const nativeOption of menu.querySelectorAll('.ws-row')) {
    const dedicated = nativeOption.querySelector('.ws-name')?.textContent === view.name &&
      nativeOption.querySelector('.ui-menu-item__description')?.textContent === view.shortPath;
    if (dedicated) {
      nativeOption.classList.add('xtools-hidden-standalone-row');
      nativeOption.disabled = true;
    } else if (nativeOption.classList.contains('xtools-hidden-standalone-row')) {
      nativeOption.classList.remove('xtools-hidden-standalone-row');
      nativeOption.disabled = false;
    }
  }
}

function refresh() {
  if (!app) return;
  const sessions = store('kimi.sessions');
  const workspaces = store('kimi.workspaces');
  if (!followingNativeState && sessions && workspaces) {
    sessions.$subscribe(schedule);
    workspaces.$subscribe(schedule);
    followingNativeState = true;
  }
  const search = app.querySelector(sidebarSearch);
  if (search && !search.nextElementSibling?.classList.contains('xtools-entry')) {
    let entry = search.parentElement.querySelector('.xtools-entry');
    if (!entry) {
      entry = button('xtools-entry', '', showPanel);
      entry.setAttribute('aria-haspopup', 'dialog');
      entry.innerHTML = `
        <svg class="xtools-entry-icon" width="16" height="16" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false">
          <path d="M4 7h9m4 0h3M4 17h3m4 0h9"/>
          <circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>
        </svg>
        <span class="xtools-entry-label">XTools</span>`;
    }
    search.after(entry);
  }

  refreshSpeedBadges();

  if (workspaces) {
    const standalone = findStandaloneWorkspace(workspaces, standaloneRoot(workspaces.fsHome));
    const groupName = text().standaloneGroup;
    if (standalone && standalone.name !== groupName &&
        (standalone.name === standalone.root.split(/[\\/]/).filter(Boolean).at(-1) ||
          Object.values(copy).some((labels) => labels.standaloneGroup === standalone.name))) {
      workspaces.applyWorkspaceRename(standalone.id, groupName);
    }
    const view = standalone && workspaces.workspacesView.find((entry) => entry.id === standalone.id);
    const selected = standalone !== undefined && standalone.id === workspaces.activeWorkspaceId;
    for (const row of app.querySelectorAll(projectRow)) {
      syncProjectPicker(row, standalone, view, selected);
    }
  }
  if (panel?.open) refreshPanel();
  remoteSidebar.render(app);
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    refresh();
  });
}

if (app) {
  const uiObserver = new MutationObserver((records) => {
    if (records.some((record) => {
      if (record.type === 'attributes') return true;
      const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
      if (target?.closest(`${localeText}, .ws-list`)) return true;
      return [...record.addedNodes, ...record.removedNodes].some((node) =>
        node.nodeType === Node.ELEMENT_NODE && (node.matches(hostElements) || node.querySelector(hostElements)));
    })) schedule();
  });
  uiObserver.observe(app, { childList: true, characterData: true, subtree: true });
  uiObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  window.addEventListener('popstate', schedule);
  document.addEventListener('visibilitychange', schedule);
  document.addEventListener('input', (event) => { if (event.target?.closest('.ws-search')) schedule(); });
  remote.start();
  watchReleaseReload(window, remote.releaseStatus);
  installCrossDeviceSearch(document, { search: remote.search, openSession: remote.openSession, language, cachedMatches: cachedSearchMatches });
  schedule();
}
