import { createTpsMeter, observeKapSocket } from './tps.mjs';
import { findStandaloneWorkspace, openStandaloneSession, standaloneRoot } from './workspace.mjs';
import { createRemoteAdapter } from './remote-adapter.mjs';
import { createRemoteSidebar } from './remote-sidebar.mjs';
import { installCrossDeviceSearch } from './cross-device-search.mjs';
import { remoteHostOrigin, remoteIdOrigin } from './remote-identity.mjs';
import { createRemoteTerminal } from './remote-terminal.mjs';
import { watchReleaseReload } from './desktop-update.mjs';
import { sessionIdAtPath } from './remote-session-url.mjs';
import { clearProjectGroups, groupRemoteProjects } from './project-groups.mjs';
import { createWorkspacePage } from './workspace-page.mjs';
import { createFeatureManager, createScope, defineFeature } from './feature-manager.mjs';
import { createPatchManager } from './patch-manager.mjs';
import { featureDefinitions, featurePreset, normalizeFeatures, setFeatureMode } from './feature-config.mjs';
import { kapOrigin } from './local-control.mjs';
import { createNativeUi } from './native-ui.mjs';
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
    noProject: '不关联项目', chooseProject: '选择项目',
    standaloneGroup: '无项目会话',
    speed: '生成速度', firstToken: '首字延迟', cacheHit: '缓存命中率', waiting: '当前会话还没有速度样本。',
    measurement: (tokens, ms) => `最近一次模型请求输出 ${tokens} Token，流式生成 ${(ms / 1_000).toFixed(2)} 秒。`,
    estimated: '耗时由会话事件时间估算。',
  },
  en: {
    noProject: 'No project', chooseProject: 'Select project',
    standaloneGroup: 'No project',
    speed: 'Generation speed', firstToken: 'Time to first token', cacheHit: 'Cache hit rate', waiting: 'No speed sample for this chat yet.',
    measurement: (tokens, ms) => `The last model request generated ${tokens} tokens in ${(ms / 1_000).toFixed(2)} seconds.`,
    estimated: 'Duration estimated from conversation events.',
  },
};

export function createFeatureRuntime(window, app, boot, initial) {
  const document = window.document;
  const lifecycle = createScope();
  const renderers = new Map();
  const featureKey = 'kimi-code-xtools.features.v1';
  let settings = initial;
  let manager;
  let stored = true;
  let sync = Promise.resolve();
  let standaloneScope;
  let meter;
  let frame;
  const originalNames = new Map();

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
  let lastError = false;
  let tooltipId = 0;
  const patches = createPatchManager(window, {
    onError: (id, reason) => manager?.runtimeError(id, reason),
    onHealthy: (id) => manager?.healthy(id),
    onConflict: schedule,
  });
  const remote = createRemoteAdapter(window, { patches, observeFrame: (data) => meter?.observe(data), onChange: schedule,
    onCapability: () => { void manager?.inspect(); },
    onStatus: () => { void manager?.inspect(); },
    onSessionsClosed: clearNativeRemoteState,
  });
  const control = remote.control;
  const terminal = createRemoteTerminal({
    storage: window.localStorage,
    getHost: (id) => remote.describe().hosts.find((host) => host.id === id),
    getContext: terminalContext,
    language,
    onReady: schedule,
    enabled: () => manager?.active('remote.terminal') ?? false,
  });
  const terminalHook = Symbol.for('kimi-code-xtools.native-terminal');
  if (boot.terminal) {
    const old = window[terminalHook];
    window[terminalHook] = terminal.integrate;
    lifecycle.own(() => {
      if (window[terminalHook] !== terminal.integrate) return;
      if (old) window[terminalHook] = old;
      else delete window[terminalHook];
    });
  }
  const nativeUi = createNativeUi(window, app, boot.nativeUi);
  const remoteSidebar = createRemoteSidebar(remote, { language, activeSession, schedule, terminal, nativeUi, store });
  const remoteManager = remoteSidebar.createManager();
  const workspacePage = createWorkspacePage({
    app, language, remote: { ...control, refresh: remote.refresh }, manager: remoteManager,
    onChange: schedule,
    overview: () => ({ ...readout(), opening, failed: lastError, tpsVisible: manager.active('metrics.generation') }),
    openStandalone: openNewChat,
    toggleTps: (visible) => save(setFeatureMode(settings, 'metrics.generation', visible ? 'on' : 'off')),
    features: {
      active: (id) => manager.active(id),
      snapshot: () => ({ settings, states: manager.describe(), stored, boot, hookConflicts: patches.conflicts() }),
      mode: (id, mode) => save(setFeatureMode(settings, id, mode)),
      preset: (profile) => save(featurePreset(profile, { terminalInstalled: boot.terminal })),
      disableAll: () => save({ ...settings, profile: 'custom', features: Object.fromEntries(featureDefinitions.map(({ id }) => [id, 'off'])) }),
      probe: () => { remote.resetCapability(); return manager.reprobe(); },
      async safe() {
        try { await control.safe(); } catch { return false; }
        await close();
        return true;
      },
    },
  });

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
    const sample = meter?.sample(activeSession());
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

  async function openNewChat() {
    if (opening || !standaloneScope) return;
    opening = true;
    lastError = false;
    refresh();
    const pending = document.createElement('div');
    pending.className = 'xtools-standalone-opening';
    pending.setAttribute('role', 'status');
    pending.textContent = language() === 'zh' ? '正在打开…' : 'Opening…';
    app.append(pending);
    const signal = standaloneScope.signal;
    try {
      const workspaces = store('kimi.workspaces');
      if (!workspaces) throw new Error('native workspace store unavailable');
      const id = await openStandaloneSession(window, workspaces, { signal, nativeFetch: patches.fetch });
      workspacePage.close();
      await waitForEditor(id, signal);
      window.requestAnimationFrame(() => {
        if (!signal.aborted) app.querySelector('.empty-composer .ProseMirror[contenteditable="true"]')?.focus();
      });
    } catch {
      if (standaloneScope) {
        lastError = true;
        workspacePage.show('overview');
      }
    } finally {
      pending.remove();
      opening = false;
      refresh();
    }
  }

  function waitForEditor(id, signal) {
    return new Promise((resolve) => {
      const deadline = Date.now() + 10_000;
      let next;
      const done = () => {
        window.cancelAnimationFrame(next);
        signal.removeEventListener('abort', done);
        resolve();
      };
      function check() {
        if (signal.aborted || Date.now() >= deadline || (activeSession() === id &&
            [...app.querySelectorAll('.composer .ProseMirror[contenteditable="true"]')].some((element) => element.getClientRects().length))) {
          done();
        } else next = window.requestAnimationFrame(check);
      }
      signal.addEventListener('abort', done, { once: true });
      check();
    });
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

  function renderShell() {
    const search = app.querySelector(sidebarSearch);
    if (search && !search.nextElementSibling?.classList.contains('xtools-entry')) {
      let entry = search.parentElement.querySelector('.xtools-entry');
      if (!entry) {
        entry = button('xtools-entry', '', () => {
          workspacePage.toggle();
          schedule();
        });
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

    workspacePage.render();
    const entry = app.querySelector('.xtools-entry');
    if (workspacePage.isOpen) entry?.setAttribute('aria-current', 'page');
    else entry?.removeAttribute('aria-current');
  }

  function renderStandalone() {
    const workspaces = store('kimi.workspaces');
    if (!workspaces) return;
    const standalone = findStandaloneWorkspace(workspaces, standaloneRoot(workspaces.fsHome));
    const groupName = text().standaloneGroup;
    if (standalone && standalone.name !== groupName &&
        (standalone.name === standalone.root.split(/[\\/]/).filter(Boolean).at(-1) ||
          Object.values(copy).some((labels) => labels.standaloneGroup === standalone.name))) {
      if (!originalNames.has(standalone.id)) originalNames.set(standalone.id, standalone.name);
      workspaces.applyWorkspaceRename(standalone.id, groupName);
    }
    const view = standalone && workspaces.workspacesView.find((entry) => entry.id === standalone.id);
    const selected = standalone !== undefined && standalone.id === workspaces.activeWorkspaceId;
    for (const row of app.querySelectorAll(projectRow)) syncProjectPicker(row, standalone, view, selected);
  }

  function renderRemoteGroups() {
    const hosts = store('kimi.hosts');
    const workspaces = store('kimi.workspaces');
    const t = app.__vue_app__?.config?.globalProperties?.$t;
    if (hosts && workspaces) {
      for (const menu of app.querySelectorAll(projectMenu)) {
        groupRemoteProjects(menu, workspaces.workspacesView, hosts.hosts, (id) => hosts.blocked(id),
          t && typeof hosts.workspacePathLabel === 'function' ? (entry) => hosts.workspacePathLabel(entry, t) : undefined);
      }
    }
    app.classList.toggle('xtools-rc-active', Boolean(remoteIdOrigin(activeSession())));
    app.classList.toggle('xtools-rc-terminal-ready', terminal.available);
    app.classList.toggle('xtools-rc-sidebar-disabled', !manager.active('remote.sidebar'));
  }

  function clearNativeRemoteState() {
    const sessions = store('kimi.sessions');
    const workspaces = store('kimi.workspaces');
    const hosts = store('kimi.hosts');
    if (Array.isArray(sessions?.sessions)) {
      const local = sessions.sessions.filter((entry) => !remoteIdOrigin(entry.id));
      if (typeof sessions.setSessions === 'function') sessions.setSessions(local);
      else sessions.sessions = local;
    }
    if (Array.isArray(workspaces?.workspaces)) workspaces.workspaces = workspaces.workspaces.filter((entry) => !remoteIdOrigin(entry.id));
    if (Array.isArray(hosts?.hosts)) hosts.applySnapshot?.(hosts.hosts.filter((entry) => !remoteHostOrigin(entry.id)));
  }

  function nativeRemoteFeed(scope) {
    let signature;
    let ready = new Set();
    let pending = false;
    return scope.guard(async () => {
      const hostStore = store('kimi.hosts');
      const workspaces = store('kimi.workspaces');
      const sessions = store('kimi.sessionList');
      if (pending || typeof hostStore?.load !== 'function' || typeof workspaces?.loadWorkspaces !== 'function') return;
      const { hosts, snapshots } = remote.describe();
      const next = JSON.stringify(hosts.map((host) => [host.id, host.status, snapshots.has(host.id)]));
      if (next === signature || (signature === undefined && hosts.length === 0)) return;
      signature = next;
      pending = true;
      try {
        const current = new Set(hosts.filter((host) => host.status === 'ready' && snapshots.has(host.id)).map((host) => host.id));
        const additions = [...current].filter((host) => !ready.has(host));
        ready = current;
        await hostStore.load();
        if (scope.signal.aborted) return clearNativeRemoteState();
        await workspaces.loadWorkspaces();
        if (scope.signal.aborted) return clearNativeRemoteState();
        for (const workspace of workspaces.workspaces.filter((item) => additions.includes(item.hostId))) {
          if (scope.signal.aborted) break;
          await sessions?.loadFirstWorkspacePage?.(workspace.id);
        }
        if (scope.signal.aborted) clearNativeRemoteState();
      } finally { pending = false; schedule(); }
    });
  }

  function draw(scope, id, callback, keys = []) {
    let stores = [];
    let binding;
    renderers.set(id, scope.guard(() => {
      const next = keys.map(store);
      if (next.some((entry, index) => stores[index] !== entry)) {
        void binding?.dispose();
        binding = createScope();
        for (const target of next) binding.subscribe(target, schedule);
        stores = next;
      }
      callback();
    }));
    scope.own(() => { renderers.delete(id); return binding?.dispose(); });
  }

  function storeProbe(id, methods, evidence) {
    if (!app.__vue_app__) return { state: 'degraded', reason: 'native-initializing' };
    const value = store(id);
    if (!value || methods.some((name) => typeof value[name] !== 'function')) return { state: 'unsupported', reason: 'missing-native-store' };
    return { state: 'supported', reason: 'capabilities-available', evidence };
  }

  function networkProbe(kind) {
    return patches.available(kind)
      ? { state: 'supported', reason: 'capabilities-available' }
      : { state: 'unsupported', reason: patches.conflicts().includes(kind) ? 'hook-conflict' : 'missing-network-api' };
  }

  const implementations = {
    'metrics.generation': {
      probe: () => networkProbe('WebSocket'),
      start({ scope }) {
        meter = createTpsMeter(schedule);
        scope.own(observeKapSocket(window, meter, patches));
        draw(scope, 'metrics', refreshSpeedBadges, ['kimi.sessions']);
        scope.own(() => {
          meter = undefined;
          for (const indicator of app.querySelectorAll('.xtools-tps')) indicator.remove();
        });
      },
    },
    'chat.standalone': {
      probe: () => storeProbe('kimi.workspaces', ['mkdirFs', 'browseFs', 'applyWorkspaceRename'], 'native-workspaces'),
      start({ scope }) {
        standaloneScope = scope;
        draw(scope, 'standalone', renderStandalone, ['kimi.sessions', 'kimi.workspaces']);
        scope.own(() => {
          standaloneScope = undefined;
          lastError = false;
          for (const node of app.querySelectorAll('.xtools-no-project, .xtools-empty-project-picker, .xtools-standalone-label, .xtools-standalone-opening')) node.remove();
          for (const node of app.querySelectorAll('.xtools-standalone-selected')) node.classList.remove('xtools-standalone-selected');
          for (const row of app.querySelectorAll('.xtools-hidden-standalone-row')) {
            row.classList.remove('xtools-hidden-standalone-row');
            row.disabled = false;
          }
          const workspaces = store('kimi.workspaces');
          for (const [id, name] of originalNames) {
            if (workspaces?.workspaces.some((entry) => entry.id === id && entry.name === text().standaloneGroup)) {
              workspaces.applyWorkspaceRename(id, name);
            }
          }
          originalNames.clear();
        });
      },
    },
    'remote.core': {
      probe() {
        if (remote.describe().capability === 'superseded') return { state: 'superseded', reason: 'native-account-devices' };
        if (!kapOrigin(window)) return { state: 'unsupported', reason: 'missing-local-kap' };
        const { status } = remote.describe();
        return status === 'ready' ? { state: 'supported', reason: 'capabilities-available', evidence: 'bridge-ready' } :
          { state: 'degraded', reason: status === 'idle' ? 'waiting-for-bridge' : status };
      },
      start({ scope }) { remote.startCore(scope); },
    },
    'remote.sessions': {
      probe() {
        const { capability } = remote.describe();
        if (capability === 'superseded') return { state: 'superseded', reason: 'native-account-devices' };
        if (capability === 'unsupported') return { state: 'unsupported', reason: 'native-hosts-incompatible' };
        const http = networkProbe('fetch');
        if (http.state !== 'supported') return http;
        return networkProbe('WebSocket');
      },
      start({ scope }) {
        remote.startSessions(scope);
        draw(scope, 'remote-groups', renderRemoteGroups, ['kimi.workspaces', 'kimi.sessions', 'kimi.hosts']);
        draw(scope, 'remote-native-feed', nativeRemoteFeed(scope));
        scope.own(() => {
          clearProjectGroups(app, (id) => Boolean(store('kimi.hosts')?.blocked?.(id)));
          app.classList.remove('xtools-rc-active', 'xtools-rc-terminal-ready', 'xtools-rc-sidebar-disabled');
        });
      },
    },
    'remote.sidebar': {
      probe() {
        if (!app.querySelector('.session-list-panel .sessions')) return { state: 'degraded', reason: 'waiting-for-sidebar' };
        return nativeUi.available ? { state: 'supported', reason: 'capabilities-available', evidence: 'native-vue-controls' } :
          { state: 'degraded', reason: 'native-controls-unavailable' };
      },
      start({ scope }) {
        void nativeUi.load().then(() => { if (!scope.signal.aborted) { schedule(); void manager.inspect(); } });
        draw(scope, 'remote-sidebar', () => remoteSidebar.render(app), ['kimi.sessions', 'kimi.workspaces']);
        scope.own(() => { remoteSidebar.dispose(app); remoteManager.dispose(); });
      },
    },
    'remote.attachments': {
      probe: () => networkProbe('XMLHttpRequest'),
      start({ scope }) { remote.startAttachments(scope); },
    },
    'remote.search': {
      probe: () => storeProbe('kimi.sessions', [], 'native-sessions'),
      start({ scope }) {
        remote.startSearch(scope);
        scope.own(installCrossDeviceSearch(document, { search: remote.search, openSession: remote.openSession, language, cachedMatches: cachedSearchMatches,
          onError: () => manager.runtimeError('remote.search') }));
      },
    },
    'remote.terminal': {
      probe() {
        if (!boot.terminal) return boot.terminalRequested ? { state: 'unsupported', reason: 'terminal-hook-missing' } :
          { state: 'restart-required', reason: 'terminal-apply' };
        if (!terminal.detected && typeof window.kimiDesktop?.createNativeTerminal !== 'function') {
          return { state: 'unsupported', reason: 'missing-native-terminal' };
        }
        return { state: 'supported', reason: 'capabilities-available', evidence: 'terminal-installed' };
      },
      start({ scope }) { scope.own(() => terminal.dispose()); },
    },
  };
  manager = createFeatureManager(featureDefinitions.map((feature) => defineFeature({ ...feature, ...implementations[feature.id] })), initial, { changed: schedule });

  let started = false;
  function refresh() {
    if (!started || lifecycle.signal.aborted) return;
    for (const render of renderers.values()) render();
    renderShell();
  }

  function schedule() {
    if (scheduled || !started || lifecycle.signal.aborted) return;
    scheduled = true;
    frame = window.requestAnimationFrame(() => {
      scheduled = false;
      refresh();
    });
  }

  let lastReport;
  async function syncSettings() {
    try {
      const value = await control.settings();
      if (value.safe) { await close(); return; }
      const candidate = normalizeFeatures(value.settings);
      if (candidate && candidate.updatedAt > settings.updatedAt) {
        settings = candidate;
        await manager.update(settings);
      }
      const diagnostics = { revision: boot.revision, desktopVersion: boot.desktopVersion, bundle: boot.bundle,
        bundleHash: boot.bundleHash, features: manager.describe(), hookConflicts: patches.conflicts() };
      const current = JSON.stringify(diagnostics);
      if (current !== lastReport) {
        await control.report(diagnostics);
        lastReport = current;
      }
    } catch {}
  }

  function save(next) {
    settings = { ...next, updatedAt: Date.now() };
    try { window.localStorage.setItem(featureKey, JSON.stringify(settings)); } catch {}
    const changed = manager.update(settings);
    const snapshot = settings;
    sync = sync.then(async () => {
      try {
        const response = await control.save(snapshot);
        if (settings === snapshot) {
          settings = response.settings ?? snapshot;
          window.localStorage.setItem(featureKey, JSON.stringify(settings));
          stored = true;
        }
      } catch { if (settings === snapshot) stored = false; }
      schedule();
      void syncSettings();
    });
    return changed;
  }

  async function close() {
    started = false;
    await manager.close();
    await lifecycle.dispose();
  }

  function start() {
    if (started) return;
    started = true;
    if (app.parentElement) lifecycle.observe(window.MutationObserver, app.parentElement, { childList: true }, () => {
      if (!app.isConnected) void close();
    });
    let nativeRoot;
    lifecycle.observe(window.MutationObserver, app, { childList: true, characterData: true, subtree: true }, (records) => {
      if (app.__vue_app__ && nativeRoot !== app.__vue_app__) {
        nativeRoot = app.__vue_app__;
        void manager.inspect();
      }
      if (records.some((record) => {
        if (record.type === 'attributes') return true;
        const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
        if (target?.closest(`${localeText}, .ws-list`)) return true;
        return [...record.addedNodes, ...record.removedNodes].some((node) =>
          node.nodeType === Node.ELEMENT_NODE && (node.matches(hostElements) || node.querySelector(hostElements)));
      })) schedule();
    });
    lifecycle.observe(window.MutationObserver, document.documentElement, { attributes: true, attributeFilter: ['lang'] }, schedule);
    lifecycle.listen(window, 'popstate', () => {
      workspacePage.close();
      schedule();
    });
    lifecycle.listen(app, 'click', (event) => {
      if (!workspacePage.isOpen) return;
      if (event.target?.closest('.sidebar-actions > button:not(.xtools-entry), .side :is([data-session-id], .gh-add)')) {
        workspacePage.close();
        schedule();
      }
    }, true);
    lifecycle.own(window.kimiDesktop?.onMenuAction?.((action) => {
      if (action === 'new-chat') {
        workspacePage.close();
        schedule();
      }
    }));
    lifecycle.listen(document, 'visibilitychange', schedule);
    lifecycle.listen(document, 'input', (event) => { if (event.target?.closest('.ws-search')) schedule(); });
    lifecycle.listen(window, 'pagehide', () => { void close(); }, { once: true });
    lifecycle.interval(window, syncSettings, 5000);
    lifecycle.own(watchReleaseReload(window, control.releaseStatus));
    lifecycle.own(() => {
      window.cancelAnimationFrame(frame);
      workspacePage.dispose();
      for (const node of app.querySelectorAll('.xtools-entry')) node.remove();
    });
    void manager.reconcile().then(syncSettings);
    schedule();
  }

  return { start, close, control, async preferences(next) { settings = next; await manager.update(next, { boot: !started }); } };
}
