import { createTpsMeter, observeKapSocket } from './tps.mjs';
import { generationReadout, createTpsStrip } from './tps-strip.mjs';
import { duplicateWorkspaces, openStandaloneSession, syncStandaloneNames, workspaceActionProbe, workspaceLoader, workspacePresentation } from './workspace.mjs';
import { createRemoteAdapter } from './remote-adapter.mjs';
import { createRemoteSidebar } from './remote-sidebar.mjs';
import { installCrossDeviceSearch } from './cross-device-search.mjs';
import { remoteHost, remoteHostOrigin, remoteIdOrigin } from './remote-identity.mjs';
import { createRemoteTerminal } from './remote-terminal.mjs';
import { watchReleaseReload } from './desktop-update.mjs';
import { sessionIdAtPath } from './remote-session-url.mjs';
import { clearProjectGroups, groupRemoteProjects } from './project-groups.mjs';
import { installNativeWorkspaceHosts } from './native-workspace-hosts.mjs';
import { installRemoteWorkspaceOrder } from './remote-workspace-order.mjs';
import { createCliImportPage, importDeliveryNotice } from './cli-import-page.mjs';
import { createLocalSession, createRemoteSession, importCliSession } from './cli-import-session.mjs';
import { installProjectHandoff, projectCopyTargets } from './project-handoff.mjs';
import { createWorkspacePage } from './workspace-page.mjs';
import { createRenderScheduler, routeMutations } from './render-scheduler.mjs';
import { createFeatureManager, createScope, defineFeature } from './feature-manager.mjs';
import { createPatchManager } from './patch-manager.mjs';
import { exportSettings, featureDefinitions, featurePreset, featureStorageKey, importSettings, normalizeFeatures,
  portableBookmarkAnchors, setFeatureMode, workflowOptions } from './feature-config.mjs';
import { kapOrigin, localKap, readSafetyMarker, xtoolsDirectory } from './local-control.mjs';
import { createNativeUi, icon } from './native-ui.mjs';
import { createAttention, liveOutboundRows, projectActivity } from './attention.mjs';
import { syncTray, trayInput } from './tray-attention.mjs';
import { exportConversationBatch, exportSessionMarkdown } from './session-markdown.mjs';
import { createRequestObserver, observePromptDelivery } from './request-events.mjs';
import { createRequestPage } from './request-page.mjs';
import { createQuotaCard } from './quota-card.mjs';
import { installQuotaContinue } from './quota-continue.mjs';
import { createDiagnosticInsights } from './diagnostic-insights.mjs';
import { createSessionTools } from './session-tools.mjs';
import { createTurnBookmarks } from './bookmarks.mjs';
import { installProjectReferences } from './project-references.mjs';
import { installDraftFiles, draftProject } from './project-file-panel.mjs';
import { listParallelFiles } from './parallel-file-picker.mjs';
import { installFileReferences, suggestReferenceFiles } from './file-references.mjs';
import { installPreviewTools } from './preview-tools.mjs';
import { installHistoryImages, supportsHistoryImages } from './history-images.mjs';
import { installExternalEditor, installPlainPaste, installRewind } from './editor-flow.mjs';
import { createLocalSearchPage } from './local-search.mjs';
import { applyTuning, centerDisplayMath, createAppearance } from './appearance.mjs';
import { createWorkflowPage } from './workflow-page.mjs';
import { createSnippetLibrary, installPromptSnippets, previewSnippetImport } from './prompt-snippets.mjs';
import { mountParallel } from './parallel-panel.mjs';
import { desktopSupport } from './compatibility.mjs';
import { mountAdvisors } from './advisor-panel.mjs';
import { installProjectActivity, installSessionOrder } from './sidebar-tools.mjs';
import { createConfigRepair, watchModelConfig } from './config-repair.mjs';
export { generationReadout };

const sidebarSearch = '.sidebar-actions > button.search:not(.xtools-entry)';
const projectRow = '.ws-pill-row';
const projectMenu = '.ws-panel';
const nativeAddProject = ':scope > .ui-menu-item[role="button"]:not(.xtools-no-project)';
const localeText = '.sidebar-actions .search-input, .ws-ghost, .ws-panel > .ui-menu-item[role="button"]:not(.xtools-no-project)';
const hostElements = [sidebarSearch, '.composer-card', '.toolbar-right', '.ctx-group', '.model-pill', projectRow, projectMenu, '.ws-ghost',
  '.session-list-panel', '.chat-scroll', '.chat-header', '[data-turn-id]', '.ws-dir', '.file-preview', '.fp-body', '.ptb-tab-main',
  '.pt-shell', '.ptb-tail', '.dv-detail-body', '.dv-lines-wrap', '.td-body', '.td-body .hl-code'].join(', ');
const sidebarContent = '.sessions, [data-ws-id], [data-session-id], .show-more-row, .done-group, .gh';
const bridgeFeatures = ['remote.core', 'remote.sessions', 'remote.attachments', 'remote.search',
  'appearance.user-css', 'appearance.user-scripts', 'attention.webhook', 'settings.webdav'];
const languageKey = 'kimi-code-xtools.language.v1';
const languageModes = ['follow', 'zh', 'en'];
const copy = {
  zh: {
    noProject: '不关联项目', chooseProject: '选择项目', addProject: '添加项目',
    standaloneGroup: '无项目会话',
  },
  en: {
    noProject: 'No project', chooseProject: 'Select project', addProject: 'New project',
    standaloneGroup: 'No project',
  },
};

export function prepareRemoteStartup(window, initial) {
  const url = new URL(window.location.href);
  const id = sessionIdAtPath(url.pathname);
  const host = remoteIdOrigin(id)?.host;
  if (!host || ['remote.core', 'remote.sessions'].some((feature) => initial.features[feature] === 'off')) return undefined;
  // Defer the scoped route until the native startup has a connection to its owner.
  url.pathname = '/';
  window.history.replaceState(window.history.state, '', url);
  return { id, host, deadline: Date.now() + 12_000 };
}

export function createFeatureRuntime(window, app, boot, initial, preparation = {}) {
  const document = window.document;
  const lifecycle = createScope();
  let started = false;
  let renderedLanguage;
  const scheduler = createRenderScheduler(window, {
    active: () => started && !lifecycle.signal.aborted, store, shell: renderShell,
    context: () => {
      renderedLanguage = language();
      return JSON.stringify([renderedLanguage, activeSession()]);
    },
  });
  const { draw, refresh } = scheduler;
  function schedule() { scheduler.request(); }
  const featureKey = featureStorageKey(boot.portable, boot.canary);
  let settings = initial;
  let manager;
  let stored = true;
  let sync = Promise.resolve();
  let savingPreferences;
  let standaloneScope;
  let meter;
  const originalNames = new Map();
  const standaloneControls = new Map();
  let entryIcon;
  let entryNode;
  let entrySizing;
  let languageMode = readLanguageMode();
  let startupSession = preparation.startupSession ?? prepareRemoteStartup(window, initial);

  function readLanguageMode() {
    try {
      const mode = window.localStorage.getItem(languageKey);
      if (languageModes.includes(mode)) return mode;
    } catch {}
    return 'follow';
  }

  function setLanguageMode(mode) {
    if (!languageModes.includes(mode) || mode === languageMode) return;
    languageMode = mode;
    try { window.localStorage.setItem(languageKey, mode); } catch {}
    scheduleActivity();
  }

  function language() {
    if (languageMode !== 'follow') return languageMode;
    const locale = app?.__vue_app__?.config?.globalProperties?.$i18n?.locale ?? document.documentElement.lang;
    return /^zh(?:[-_]|$)/i.test(locale) ? 'zh' : 'en';
  }

  function text() {
    return copy[language()];
  }

  function store(id) {
    return app?.__vue_app__?.config?.globalProperties?.$pinia?._s?.get(id);
  }

  const nativeUi = createNativeUi(window, app, boot.nativeUi);
  function workspaceView(workspaces = store('kimi.workspaces')) {
    return workspacePresentation(workspaces, nativeUi.workspaceViews);
  }

  function button(className, label, action) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className;
    el.textContent = label;
    el.addEventListener('click', action);
    return el;
  }

  let opening = false;
  let lastError = false;
  let nativeFeedPending = false;
  const patchEvents = {
    onError: (id, reason) => manager?.runtimeError(id, reason),
    onHealthy: (id) => manager?.healthy(id),
    onConflict: schedule,
  };
  preparation.setEvents?.(patchEvents);
  const patches = preparation.patches ?? createPatchManager(window, patchEvents);
  let requestCapture;
  let knownIdentity;
  let reload;
  let updateWaiting = false;
  let localMetrics;
  let attention;
  let trayChanged;
  let trayHasRemote = false;
  function scheduleActivity() {
    trayChanged?.();
    schedule();
  }
  let attentionEvents = false;
  const nativeCompletions = new Map();
  let advisors;
  let parallelPanel;
  const metricsFeed = { observe(data) {
    meter?.observe(data); requestCapture?.observe(data); attention?.observe(data); advisors?.observe(data);
  } };
  function observeLocalMetrics() { localMetrics ??= observeKapSocket(window, metricsFeed, patches); }
  function releaseLocalMetrics() {
    if (meter || requestCapture || attentionEvents || advisors?.tracking) return;
    localMetrics?.();
    localMetrics = undefined;
  }
  // The native app can connect before the helper's settings request resolves.
  if (['metrics.generation', 'metrics.requests'].some((id) => initial.features[id] !== 'off')) observeLocalMetrics();
  lifecycle.own(() => localMetrics?.());
  const remote = createRemoteAdapter(window, { patches, language, observeFrame: metricsFeed.observe, onChange: scheduleActivity, portable: boot.portable, canary: boot.canary,
    onCapability: () => { void manager?.inspect(); },
    onStatus: () => { void manager?.inspect(); },
    onSessionsClosed: clearNativeRemoteState,
  });
  const control = remote.control;
  const appearance = createAppearance(window, { read: control.appearance, changed: schedule });
  const kap = (path, options) => localKap(window, patches.fetch, path, options);
  function isLocal(id) {
    if (!id || remoteIdOrigin(id)) return false;
    const session = store('kimi.sessions')?.sessions?.find(entry => entry.id === id);
    return Boolean(session && !session.hostId);
  }

  const localSearch = createLocalSearchPage(window, app, {
    language, turns: remote.readTurnPage, activeSession,
    async list(options) {
      const page = await remote.listConversations(options);
      if (options.archived || options.cursor) return page;
      const native = (store('kimi.sessions')?.sessions ?? []).filter(item => !item.archived && item.id && !item.hostId && !remoteIdOrigin(item.id))
        .slice(0, 50).map(({ id, title }) => ({ id, title, environment_id: 'local' }));
      const active = store('kimi.sessions')?.sessions?.find(item => item.id === activeSession());
      if (active && isLocal(active.id) && !active.archived) native.unshift({ id: active.id, title: active.title, environment_id: 'local' });
      return { ...page, items: [...native, ...page.items] };
    },
    openSession(id) { workspacePage.close(); return remote.openSession(id); },
  });
  let identityStamp;
  let identityRead;
  let historyWriteFailed = false;
  let bufferedDrops = 0;
  function observeIdentity() {
    const auth = store('kimi.auth');
    const user = auth?.managedUserInfo;
    const stamp = JSON.stringify([auth?.managedProviderStatus, user?.globalId ?? user?.userId,
      auth?.currentManagedWorkspace?.key, auth?.switchingWorkspaceKey]);
    if (identityStamp !== stamp) {
      identityStamp = stamp;
      identityRead = undefined;
      knownIdentity = undefined;
      advisors?.reset();
      meter?.clear();
      nativeCompletions.clear();
      historyWriteFailed = false;
      bufferedDrops = 0;
      schedule();
    }
    return stamp;
  }
  async function updateIdentity() {
    const stamp = observeIdentity();
    const auth = store('kimi.auth');
    if (identityRead || auth?.switchingWorkspaceKey) return;
    const read = {};
    identityRead = read;
    try {
      const value = await control.requestIdentity();
      const expectedSpace = auth?.currentManagedWorkspace?.key;
      if (lifecycle.signal.aborted || identityRead !== read || stamp !== observeIdentity() ||
          (expectedSpace && expectedSpace !== value.space) || (auth?.signedIn && value.account === 'local')) return;
      if (JSON.stringify(value) !== JSON.stringify(knownIdentity)) { knownIdentity = value; attention?.identityChanged(); schedule(); }
    } catch {} finally { if (identityRead === read) identityRead = undefined; }
  }
  function requestIdentity() {
    observeIdentity();
    const account = remote.describe().inventory?.account;
    if (account && account !== knownIdentity?.account) return null;
    return knownIdentity ?? (store('kimi.auth')?.authChecked && !store('kimi.auth')?.signedIn && !account ? { account: 'local' } : null);
  }

  function requestContext(sessionId) {
    const scope = requestIdentity();
    if (!scope) return null;
    const { devices, snapshots } = remote.describe();
    const origin = remoteIdOrigin(sessionId);
    const device = origin && devices.find((entry) => entry.hostId === origin.host && entry.selected);
    if (origin && !device) return null;
    const session = store('kimi.sessions')?.sessions?.find((entry) => entry.id === sessionId);
    const snapshot = origin && snapshots.get(origin.host);
    const raw = snapshot?.chats.find((entry) => entry.id === sessionId);
    const workspaceId = session?.workspaceId ?? raw?.workspace_id;
    const project = workspaceView().items.find((entry) => entry.id === workspaceId) ??
      snapshot?.projects.find((entry) => entry.id === workspaceId);
    return { ...scope, deviceName: device?.name, project: project?.name };
  }

  const requestPage = createRequestPage({ window, language, identity: requestIdentity, read: control.requestHistory,
    insights: () => manager?.active('metrics.insights'),
    writeStatus: () => ({ failed: historyWriteFailed, dropped: bufferedDrops }),
    describeDevice(row) {
      if (!row.device) return { online: true };
      const host = remoteHost(row.account, row.device);
      const device = remote.describe().devices.find((entry) => entry.hostId === host);
      return { name: device?.name ?? row.deviceName ?? row.device, online: Boolean(device?.selected && device.status === 'online') };
    }, openSession: remote.openSession,
  });
  const sessionTools = createSessionTools({ window, language, identity: requestIdentity, devices: () => remote.describe().devices,
    async list(options) {
      const page = await remote.listConversations(options);
      const projects = new Map(workspaceView().items.map((project) => [project.id, project.name]));
      return { next: page.next, rows: page.items.filter((item) => !item.parent_session_id).map((item) => ({ id: item.id,
        title: item.title, project: projects.get(item.workspace_id), host: page.device, cached: page.cached })) };
    },
    async exportBatch(sessions, signal) {
      const account = JSON.stringify(requestIdentity());
      const result = await exportConversationBatch(sessions, { language: language(),
        signal: AbortSignal.any([signal, lifecycle.signal]), request: remote.readTurnPage });
      signal.throwIfAborted();
      lifecycle.signal.throwIfAborted();
      if (account !== JSON.stringify(requestIdentity())) throw new Error('account-changed');
      download(result.parts, 'application/zip', 'XTools - conversations.zip');
      return result.results;
    },
  });
  const bookmarks = createTurnBookmarks(window, app, { language, identity: requestIdentity, activeSession, signal: lifecycle.signal,
    titleFor: (id) => store('kimi.sessions')?.sessions?.find((session) => session.id === id)?.title,
    canOpen(id) {
      const source = remoteIdOrigin(id);
      return !source || remote.describe().devices.some((device) => device.hostId === source.host && device.selected && device.status === 'online');
    }, openSession: remote.openSession, onChange: schedule,
  });
  sessionTools.root.append(bookmarks.root);
  const diagnostics = createDiagnosticInsights(window, { language, identity: requestIdentity, read: control.requestHistory,
    deviceSummary: () => manager?.active('metrics.devices'),
    session() {
      const id = activeSession();
      const scoped = remoteIdOrigin(id);
      return id && { session: scoped?.id ?? id, device: remoteHostOrigin(scoped?.host)?.device ?? null,
        host: scoped?.host ?? store('kimi.sessions')?.sessions?.find(entry => entry.id === id)?.hostId };
    },
    readContext: (target, signal) => target && !target.host && localKap(window, patches.fetch,
      '/sessions/' + encodeURIComponent(target.session) + '/context/summary', { signal, timeout: 4_000 }),
  });
  const quotaCard = createQuotaCard(window, { nativeUi, read: remote.readQuota, identity: requestIdentity, language, capture: diagnostics.capture });
  attention = createAttention(window, { language, onChange: scheduleActivity, openSession: remote.openSession,
    identity: requestIdentity, verify: (id, signal) => remote.readTurnPage(id, undefined, signal),
    hostOf: (id) => remoteIdOrigin(id)?.host,
    watching: (row) => row.id === activeSession() && !document.hidden && document.hasFocus() && !workspacePage.isOpen,
    lookup(id) {
      const context = requestContext(id);
      return { title: store('kimi.sessions')?.sessions?.find((entry) => entry.id === id)?.title,
        host: context?.deviceName, project: context?.project };
    },
    nativeCovers(row) {
      if (!store('kimi.notifications')?.notifyEnabled) return false;
      const received = store('kimi.approvals');
      if (row.kind === 'approval') return Boolean(received?.approvalsBySession?.[row.id]?.length);
      if (row.kind === 'question') return Boolean(received?.questionsBySession?.[row.id]?.length);
      if (row.kind !== 'completed') return false;
      const observed = nativeCompletions.get(row.id);
      return Boolean(observed && Date.now() - observed.at < 2_500 && (!observed.id || !row.turn || row.turn === observed.id));
    },
    devices: () => remote.describe().devices,
    async load(signal) {
      const groups = await remote.attentionSessions(signal);
      const local = groups.find((group) => group.hostId === null && group.status === 'ready');
      if (local) local.projects = new Map(workspaceView().items.map((project) => [project.id, project]));
      return groups;
    },
  });

  function hostReady(host, readyHosts) {
    if (!host) return true;
    if (remoteHostOrigin(host)) return readyHosts ? readyHosts.has(host) :
      remote.describe().hosts.some((entry) => entry.id === host && entry.status === 'ready');
    return !store('kimi.hosts')?.unavailable?.(host);
  }

  function projectCounts() {
    const workspaces = store('kimi.workspaces');
    const views = store('kimi.sessionViews');
    const workspaceHosts = new Map(workspaceView(workspaces).items.map(({ id, hostId }) => [id, hostId]));
    const readyHosts = new Set(remote.describe().hosts.filter(({ status }) => status === 'ready').map(({ id }) => id));
    return projectActivity(store('kimi.sessions')?.sessions ?? [], attention.describe().groups, {
      workspaceOf: (session) => workspaces?.workspaceIdForSession?.(session) ?? session.workspaceId,
      hostOf: (session) => session.hostId ?? remoteIdOrigin(session.id)?.host ?? workspaceHosts.get(session.workspaceId),
      hostReady: (host) => hostReady(host, readyHosts),
      pending(id) {
        const value = views?.pendingBySession?.[id];
        return Boolean(value?.approvals || value?.questions);
      },
      running: (session) => views?.isMainTurnActive?.(session.id, session.mainTurnActive) ||
        session.busy || ['turn', 'background'].includes(session.activity),
    });
  }

  function selectedDraftProject() {
    const project = draftProject(workspaceView(), activeSession(), sessionIdAtPath(window.location.pathname));
    if (!project || !hostReady(project.host)) return;
    const host = project.host && store('kimi.hosts')?.hostFor?.(project.host);
    return { ...project, label: host?.name || host?.host || project.host };
  }

  function referenceProject() {
    if (workspacePage.isOpen) return;
    const id = activeSession();
    if (!id) return selectedDraftProject();
    const route = sessionIdAtPath(window.location.pathname);
    const row = store('kimi.sessions')?.sessions?.find(item => item.id === id);
    if (!row || (route && route !== id)) return;
    const ws = store('kimi.workspaces');
    const activeId = ws?.workspaceIdForSession?.(row) ?? row.workspaceId;
    const project = draftProject({ activeId, items: workspaceView(ws).items });
    if (!project || project.host !== remoteIdOrigin(id)?.host || (row.hostId && row.hostId !== project.host) ||
        !hostReady(project.host)) return;
    return { ...project, session: id };
  }

  function fileReferenceContext() {
    const session = activeSession();
    const source = store('kimi.sessions')?.sessions?.find((entry) => entry.id === session);
    if (!source) return null;
    const workspaces = store('kimi.workspaces');
    const workspaceId = workspaces?.workspaceIdForSession?.(source) ?? source.workspaceId;
    const project = workspaceView(workspaces).items.find((item) => item.id === workspaceId);
    const host = remoteIdOrigin(session)?.host ?? source.hostId ?? project?.hostId;
    if (!hostReady(host)) return null;
    const roots = workspaces?.sessionPanelRoots?.(source)?.roots ??
      [source.cwd, project?.root, ...(project?.additionalDirs ?? [])];
    const files = store('kimi.files');
    const useNativeSearch = typeof files?.searchFiles === 'function';
    if (!Array.isArray(roots) || (!useNativeSearch && !kapOrigin(window))) return null;
    // Use the same host proxy as the native client for its filesystem requests.
    const request = host ? (path, options) => localKap(window, window.fetch.bind(window), path, options) : kap;
    return {
      session,
      roots: [...new Set(roots.filter((root) => typeof root === 'string' && /^(?:[a-z]:[\\/]|[\\/])/i.test(root)))],
      search: useNativeSearch ? (name, options) => files.searchFiles(name, options)
        : (name, options) => suggestReferenceFiles(request, name, { ...options, host }),
    };
  }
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
  const snippets = createSnippetLibrary(window.localStorage);
  const remoteSidebar = createRemoteSidebar(remote, { language, activeSession, schedule, terminal, nativeUi, store });
  const remoteManager = remoteSidebar.createManager();
  let projectHandoff;
  function createHandoffSession({ beforeOpen, ...options }) {
    return importCliSession(window, app, {
      ...options, language: language(), workspaces: store('kimi.workspaces'), sessions: store('kimi.sessions'),
      patches, nativeFetch: patches.fetch, activeSession,
      openSession: remote.openSession, remoteRequest: remote.requestImport,
      showChat() { beforeOpen?.(); workspacePage.close(); },
    });
  }
  const cliImportPage = createCliImportPage(window, {
    language, nativeUi, control, kap, workspaceView,
    targets: remote.importTargets,
    download: (text, name) => download([text], 'text/markdown;charset=utf-8', name),
    openSession(id) { workspacePage.close(); remote.openSession(id); },
    async createSession(options) {
      const result = await createHandoffSession(options);
      if (options.signal.aborted) return result;
      if (result.status === 'fallback') workspacePage.show('cli-import');
      if (result.status === 'draft-needs-send' || result.status === 'send-unknown') {
        const notice = button('xtools-standalone-opening', importDeliveryNotice(result.status, language()), () => notice.remove());
        app.append(notice);
        const end = window.setTimeout(() => notice.remove(), 8_000);
        lifecycle.own(() => { window.clearTimeout(end); notice.remove(); });
      }
      return result;
    },
  });
  async function aliases() {
    const devices = remote.describe().devices.filter(({ hostId }) => hostId);
    return Promise.all(devices.map(async ({ hostId }) => {
      const bytes = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(hostId));
      return [hostId, [...new Uint8Array(bytes)].slice(0, 16).map(byte => byte.toString(16).padStart(2, '0')).join('')];
    }));
  }
  function previewPreferences(value, webdav = false) {
    const parse = () => importSettings(webdav ? {
      ...value, profile: 'custom', features: { ...settings.features, ...value.features },
    } : value, settings);
    const incoming = parse();
    if (!incoming) throw new Error('invalid-settings-import');
    const library = previewSnippetImport(snippets, incoming.snippets);
    const anchors = portableBookmarkAnchors(value.bookmarks);
    return {
      library, language: incoming.language, bookmarks: anchors.length,
      changes: featureDefinitions.filter(({ id }) => settings.features[id] !== incoming.settings.features[id]).length,
      async apply(replace) {
        if (webdav && !manager.active('settings.webdav')) throw new Error('feature-disabled');
        const next = parse();
        library.apply(replace);
        setLanguageMode(next.language);
        await save(next.settings);
        if (webdav) {
          if (!manager.active('settings.webdav')) return;
          for (const [host, key] of await aliases()) if (value.ssh?.[key]) terminal.importAlias(host, value.ssh[key]);
        }
        bookmarks.mergeAnchors(anchors);
        schedule();
      },
    };
  }
  const workflowPage = createWorkflowPage(window, {
    directory: xtoolsDirectory(boot.portable, boot.canary),
    language, control, appearance, nativeUi, active: (id) => manager?.active(id),
    options: () => workflowOptions(settings.options),
    saveOptions: (options) => save({ ...settings, options: workflowOptions(options) }),
    async exportPortable() {
      const ssh = Object.fromEntries((await aliases()).flatMap(([host, key]) => {
        const destination = terminal.targetFor(host);
        return destination && /^[a-zA-Z][\w-]{0,63}$/.test(destination) ? [[key, destination]] : [];
      }));
      return { ...exportSettings(settings, languageMode, snippets.list()), ssh, bookmarks: bookmarks.exportAnchors() };
    },
    previewPortable: value => previewPreferences(value, true),
  });
  const configRepair = createConfigRepair(window, app, {
    language,
    inspect: control.inspectConfigRepair,
    apply: control.applyConfigRepair,
    warningsStore: () => store('kimi.warnings'),
    onStatusChange: schedule,
  });
  const workspacePage = createWorkspacePage({
    app, language, nativeUi, remote: { ...control, refresh: remote.refresh, hosts: () => remote.describe().hosts }, manager: remoteManager,
    onChange: schedule,
    languageMode: () => languageMode, setLanguageMode,
    overview: () => ({ ...readout(), opening, failed: lastError, tpsVisible: manager.active('metrics.generation'),
      wideReading: manager.active('chat.reading-width') }),
    activeSession, exportConversation, attention, requestPage, sessionTools, cliImportPage, localSearch, bookmarks, quotaCard,
    duplicateProjects() {
      const workspaces = store('kimi.workspaces');
      return duplicateWorkspaces(workspaces?.workspaces ?? [], workspaceView(workspaces).items).map(group => {
        const host = group.host && store('kimi.hosts')?.hostFor?.(group.host);
        return { ...group, host: host?.name || host?.host || group.host };
      });
    },
    insights: diagnostics, workflowPage, configRepair, openSession: remote.openSession,
    revision: boot.revision, runtimeMode: boot.runtime,
    updateWaiting: () => updateWaiting, reloadNow: () => reload?.reloadNow(),
    openStandalone: openNewChat,
    toggleTps: (visible) => save(setFeatureMode(settings, 'metrics.generation', visible ? 'on' : 'off')),
    toggleWideReading: (visible) => save(setFeatureMode(settings, 'chat.reading-width', visible ? 'on' : 'off')),
    exportPreferences: include => download([JSON.stringify({ ...exportSettings(settings, languageMode, include ? snippets.list() : undefined),
      bookmarks: portableBookmarkAnchors(bookmarks.exportAnchors()) }, null, 2)], 'application/json', 'XTools - settings.json'),
    previewPreferences,
    features: {
      active: (id) => manager.active(id),
      openAdvisor: () => advisors?.open(),
      openParallelHistory: () => parallelPanel?.openHistory(),
      snapshot: () => ({ settings, states: manager.describe(), stored, boot, hookConflicts: patches.conflicts() }),
      mode: (id, mode) => save(setFeatureMode(settings, id, mode)),
      preset: (profile) => save(profile === 'custom' ? { ...settings, profile }
        : { ...featurePreset(profile, { terminalInstalled: boot.terminal }), options: settings.options }),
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

  function advisorTarget(host, session, allowOffline = false) {
    const identity = requestIdentity();
    if (!identity?.account || store('kimi.auth')?.switchingWorkspaceKey) return;
    const device = host && remote.describe().devices.find(row => row.hostId === host && row.selected &&
      (row.status === 'online' || (allowOffline && row.version)));
    if (host && (!device || remoteHostOrigin(host)?.account !== identity.account)) return;
    const key = id => JSON.stringify([identity.account, identity.space, host || null, id || null]);
    return { session, host, name: device?.name, key: key(session), defaults: key(), offline: Boolean(host && device.status !== 'online'),
      version: host ? device.version : boot.desktopVersion };
  }

  function advisorContext() {
    const session = activeSession();
    const source = store('kimi.sessions')?.sessions?.find(row => row.id === session);
    const route = sessionIdAtPath(window.location.pathname);
    if ((route && route !== session) || (session && !source)) return;
    const scoped = remoteIdOrigin(session);
    const host = session ? scoped?.host : workspaceView().visible?.hostId;
    if (session && ((!scoped && (!isLocal(session) || /^xrc[_.]/.test(session))) ||
        (source.hostId && source.hostId !== host))) return;
    // Keep the review history and retry controls visible during an outage.
    // KAP requests still require the selected host to be online.
    const target = advisorTarget(host, session, Boolean(session));
    if (target && typeof source?.model === 'string') target.model = source.model;
    return target;
  }

  function canReload() {
    if (cliImportPage.importing || projectHandoff?.busy || advisors?.busy) return false;
    const sessions = store('kimi.sessions');
    if (!sessions) return false;
    const chat = sessions.sessions?.find((session) => session.id === sessions.activeSessionId);
    if (chat?.busy || chat?.mainTurnActive || ['turn', 'background'].includes(chat?.activity)) return false;
    for (const editor of app.querySelectorAll('.ProseMirror[contenteditable="true"]')) {
      if (editor.textContent?.trim() || editor.querySelector('[data-type], img') ||
          editor.closest('.composer, .empty-composer')?.querySelector('.attachment-pill')) return false;
    }
    return !app.querySelector('.composer-attachments .attachment, .composer-attachment, .attachment-chip');
  }

  async function exportConversation() {
    const id = activeSession();
    if (!id) throw new Error('session-export-unavailable');
    const title = store('kimi.sessions')?.sessions?.find((session) => session.id === id)?.title;
    const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(120_000)]);
    const result = await exportSessionMarkdown({ title, language: language(), signal,
      request: (cursor) => remote.readTurnPage(id, cursor, signal) });
    signal.throwIfAborted();
    download([result.text], 'text/markdown;charset=utf-8', result.name);
  }

  function download(parts, type, name) {
    const url = window.URL.createObjectURL(new window.Blob(parts, { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => window.URL.revokeObjectURL(url), 1_000);
  }

  function terminalContext() {
    const routeId = sessionIdAtPath(window.location.pathname);
    const route = remoteIdOrigin(routeId);
    const active = remoteIdOrigin(activeSession());
    const workspace = workspaceView().visible?.hostId;
    const host = route?.host ?? active?.host ?? (remoteHostOrigin(workspace) ? workspace : undefined);
    return { host, switching: Boolean(route && routeId !== activeSession()) };
  }

  function cachedSearchMatches(query) {
    const sessions = store('kimi.sessions')?.sessions ?? [];
    const projects = new Map(workspaceView().items.map((project) => [project.id, project]));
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
    const id = activeSession();
    const active = store('kimi.sessions')?.sessions?.find((entry) => entry.id === id);
    const generating = active?.activity === 'turn' || active?.mainTurnActive ||
      (id && store('kimi.sessionViews')?.isMainTurnActive?.(id, active?.mainTurnActive));
    return { ...generationReadout(meter, id, language(), generating),
      contextTokens: active?.usage?.contextTokens, contextLimit: active?.usage?.contextLimit };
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
      const created = advisors?.beginCreation();
      const id = await openStandaloneSession(window, workspaces, { signal, nativeFetch: patches.fetch });
      created?.(id);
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
      picker.innerHTML = '<summary class="ws-chip" role="button"></summary><div class="xtools-empty-project-menu"></div>';
      for (const name of nativeAdd.getAttributeNames()) if (name.startsWith('data-v-')) picker.firstElementChild.setAttribute(name, '');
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
    menu.querySelector('.xtools-add-project > span').textContent = text().addProject;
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
    let control = standaloneControls.get(menu);
    if (!control) {
      const choose = (event) => {
        event.stopPropagation();
        if (ghost) menu.parentElement.open = false;
        else {
          const trigger = row.querySelector('button.ws-chip:not(.ws-ghost)');
          if (trigger?.getAttribute('aria-expanded') === 'true') trigger.click();
        }
        if (!control.selected) void openNewChat();
      };
      const slot = document.createElement('div');
      slot.className = 'xtools-native-control xtools-no-project-slot';
      const fallback = button('ui-menu-item xtools-project-menu-item xtools-no-project', '', choose);
      fallback.innerHTML = `
        <svg class="xtools-no-project-icon" width="16" height="16" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5"/><path d="m4.2 11.8 7.6-7.6"/>
        </svg>
        <span class="xtools-no-project-label"></span>
        <svg class="xtools-no-project-check" width="14" height="14" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m3 8 3 3 7-7"/>
        </svg>`;
      slot.append(fallback);
      control = { slot, fallback, choose };
      standaloneControls.set(menu, control);
    }
    if (add.nextElementSibling !== control.slot) add.after(control.slot);
    control.selected = selected;
    if (!control.view) control.view = nativeUi.replace(control.fallback, 'MenuItem', (api) => api.vnode(api.MenuItem, {
      class: 'xtools-no-project', role: 'button', selected: control.selected, disabled: opening,
      'aria-pressed': control.selected, onClick: control.choose,
    }, { icon: () => icon(api, 'message'), default: () => text().noProject }));
    if (control.view) control.view.update();
    else {
      control.fallback.disabled = opening;
      control.fallback.setAttribute('aria-pressed', String(selected));
      control.fallback.querySelector('.xtools-no-project-label').textContent = text().noProject;
    }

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
    if (entryNode && !entryNode.isConnected) {
      entryIcon?.dispose();
      entrySizing?.disconnect();
      entryIcon = undefined;
      entryNode = undefined;
    }
    if (search && !search.nextElementSibling?.classList.contains('xtools-entry')) {
      let entry = search.parentElement.querySelector('.xtools-entry');
      if (!entry) {
        entry = search.cloneNode(false);
        for (const name of entry.getAttributeNames()) if (name.startsWith('aria-') || name === 'title') entry.removeAttribute(name);
        entry.classList.add('xtools-entry');
        entry.addEventListener('click', () => {
          workspacePage.toggle();
          schedule();
        });
        entry.innerHTML = `
          <svg class="xtools-entry-icon" width="16" height="16" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false">
            <path d="M4 7h9m4 0h3M4 17h3m4 0h9"/>
            <circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>
          </svg>
          `;
        const label = search.querySelector('.search-input')?.cloneNode(false) ?? document.createElement('span');
        label.classList.add('search-input');
        label.textContent = 'XTools';
        entry.append(label);
      }
      search.after(entry);
      entryNode = entry;
      entrySizing?.disconnect();
      const resize = () => { entry.style.minBlockSize = window.getComputedStyle(search).blockSize; };
      resize();
      if (typeof window.ResizeObserver === 'function') {
        entrySizing = new window.ResizeObserver(resize);
        entrySizing.observe(search);
      }
    }
    if (!entryIcon && entryNode) entryIcon = nativeUi.replace(entryNode.querySelector('.xtools-entry-icon'), 'Icon',
      (api) => icon(api, 'sliders', 'md', { class: 'xtools-entry-icon' }));

    workspacePage.render();
    const entry = app.querySelector('.xtools-entry');
    if (workspacePage.isOpen) entry?.setAttribute('aria-current', 'page');
    else entry?.removeAttribute('aria-current');
  }

  function renderStandalone() {
    clearStandaloneControls(true);
    const workspaces = store('kimi.workspaces');
    if (!Array.isArray(workspaces?.workspaces)) return;
    const standalone = syncStandaloneNames(workspaces, text().standaloneGroup,
      Object.values(copy).map((labels) => labels.standaloneGroup), originalNames);
    const { ordered, activeId } = workspaceView(workspaces);
    const view = standalone && ordered?.find((entry) => entry.id === standalone.id);
    const selected = standalone !== undefined && standalone.id === activeId;
    for (const row of app.querySelectorAll(projectRow)) syncProjectPicker(row, standalone, view, selected);
  }

  function clearStandaloneControls(detachedOnly = false) {
    for (const [menu, control] of standaloneControls) {
      if (detachedOnly && app.contains(menu)) continue;
      control.view?.dispose();
      control.slot.remove();
      standaloneControls.delete(menu);
    }
  }

  function projectPathLabel(hosts) {
    const t = app.__vue_app__?.config?.globalProperties?.$t;
    return t && typeof hosts?.workspacePathLabel === 'function' ? (entry) => hosts.workspacePathLabel(entry, t) : undefined;
  }

  function renderRemoteGroups() {
    const hosts = store('kimi.hosts');
    const workspaces = store('kimi.workspaces');
    clearProjectGroups(app, (id) => Boolean(hosts?.blocked?.(id)), true);
    if (hosts && workspaces) {
      for (const menu of app.querySelectorAll(projectMenu)) {
        groupRemoteProjects(menu, workspaceView(workspaces).ordered ?? [], hosts.hosts, (id) => hosts.blocked(id),
          projectPathLabel(hosts), nativeUi);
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
    // A cached project list is still visible while reconnecting. Wait for
    // the fresh snapshot before marking a host's first pages synchronized.
    const loaded = (view, host) => view.devices.some(d => d.hostId === host.id && d.load === 'loaded');
    const signatureOf = view => JSON.stringify([view.catalogRevision,
      ...view.hosts.map(host => [host.id, host.status, loaded(view, host)])]);
    return scope.guard(async () => {
      const hostStore = store('kimi.hosts');
      const workspaces = store('kimi.workspaces');
      const sessions = store('kimi.sessionList');
      if (nativeFeedPending || typeof hostStore?.load !== 'function') return;
      const loadProjects = workspaceLoader(workspaces, nativeUi);
      if (!loadProjects) return;
      const view = remote.describe();
      const { hosts } = view;
      const next = signatureOf(view);
      if (next === signature || (signature === undefined && hosts.length === 0)) return;
      signature = next;
      nativeFeedPending = true;
      try {
        const current = new Set(hosts.filter(host => host.status === 'ready' && loaded(view, host)).map(host => host.id));
        const existing = new Set(workspaces.workspaces?.map(item => item.id));
        const stillCurrent = () => !scope.signal.aborted && store('kimi.workspaces') === workspaces &&
          signatureOf(remote.describe()) === next;
        await hostStore.load();
        if (!stillCurrent()) return;
        await loadProjects(stillCurrent);
        if (!stillCurrent()) return;
        const added = workspaces.workspaces.filter(item => current.has(item.hostId) && (!ready.has(item.hostId) || !existing.has(item.id)));
        ready = current;
        for (const workspace of added) {
          if (!stillCurrent()) break;
          await sessions?.loadFirstWorkspacePage?.(workspace.id);
        }
      } finally {
        nativeFeedPending = false;
        if (scope.signal.aborted && !manager.active('remote.sessions')) clearNativeRemoteState();
        schedule();
      }
    });
  }

  function restoreStartupSession() {
    if (!startupSession || nativeFeedPending) return;
    if (Date.now() > startupSession.deadline) {
      startupSession = undefined;
      return;
    }
    const { id, host } = startupSession;
    if (sessionIdAtPath(new URL(window.location.href).pathname) === id) return;
    const { hosts, snapshots } = remote.describe();
    if (!snapshots.has(host) || !hosts.some((device) => device.id === host && device.status === 'ready')) return;
    startupSession = undefined;
    remote.openSession(id, { replace: true });
  }

  function storeProbe(id, methods, evidence) {
    if (!app.__vue_app__) return { state: 'degraded', reason: 'native-initializing' };
    const value = store(id);
    if (!value || methods.some((name) => typeof value[name] !== 'function')) return { state: 'unsupported', reason: 'missing-native-store' };
    return { state: 'supported', reason: 'capabilities-available', evidence };
  }

  function workspaceProbe(action) {
    return workspaceActionProbe(action, boot, { desktop: window.kimiDesktop, origin: kapOrigin(window),
      workspaces: store('kimi.workspaces'), sessions: store('kimi.sessions'), api: nativeUi.deviceApi });
  }

  function networkProbe(kind) {
    return patches.available(kind)
      ? { state: 'supported', reason: 'capabilities-available' }
      : { state: 'unsupported', reason: patches.conflicts().includes(kind) ? 'hook-conflict' : 'missing-network-api' };
  }

  async function secureProbe() {
    const result = await control.workflowStatus().catch(() => null);
    if (!result) return { state: 'unsupported', reason: 'workflow-helper-unavailable' };
    return result.secure ? { state: 'supported', reason: 'capabilities-available', evidence: 'os-secure-storage' } :
      { state: 'unsupported', reason: 'secure-storage-unavailable' };
  }

  function appearanceProbe(script) {
    return window.CSSStyleSheet?.prototype?.replaceSync && (!script || window.Worker && window.crypto?.randomUUID)
      ? { state: 'supported', reason: 'capabilities-available', evidence: 'local-style-sandbox' }
      : { state: 'unsupported', reason: 'style-sandbox-unavailable' };
  }

  const implementations = {
    'metrics.generation': {
      probe: () => networkProbe('WebSocket'),
      start({ scope }) {
        const generation = createTpsMeter(() => scheduler.request('metrics', 'shell'));
        const renderStrip = createTpsStrip(app, scope);
        let lastLookup;
        let pending;
        meter = generation;
        observeLocalMetrics();
        scope.interval(window, generation.expireLive, 500);
        draw(scope, 'metrics', () => {
          renderStrip(readout(), language());
          const session = activeSession();
          const sample = generation.sample(session);
          const needsTiming = sample && (sample.tps === undefined || sample.firstTokenMs === undefined || sample.firstTokenEstimated);
          const workspace = sample?.requestId && needsTiming && isLocal(session)
            ? store('kimi.sessions')?.sessions?.find((entry) => entry.id === session)?.workspaceId : undefined;
          const key = workspace && JSON.stringify([session, workspace, sample.stepIndex, sample.requestId]);
          if (lastLookup === key) return;
          lastLookup = key;
          pending?.abort();
          if (!workspace) return;
          pending = new AbortController();
          const signal = AbortSignal.any([scope.signal, pending.signal]);
          const request = sample.requestId;
          const query = { session, workspace, request, step: sample.stepIndex };
          void (async () => {
            let value = await control.sessionTiming(query, signal);
            if (!value && !signal.aborted) {
              await new Promise((resolve) => window.setTimeout(resolve, 400));
              if (!signal.aborted) value = await control.sessionTiming(query, signal);
            }
            if (value && !signal.aborted && activeSession() === session) generation.applyTiming(session, request, value);
          })().catch(() => {});
        }, ['kimi.sessions', 'kimi.sessionViews']);
        scope.own(() => {
          pending?.abort();
          meter = undefined;
          releaseLocalMetrics();
        });
      },
    },
    'metrics.requests': {
      probe: () => networkProbe('WebSocket'),
      start({ scope }) {
        const records = [];
        let writing = false;
        const recorder = createRequestObserver((row) => {
          records.push(row);
          if (records.length > 2048) {
            records.splice(writing ? 100 : 0, records.length - 2048);
            bufferedDrops++;
          }
          if (row.kind === 'turn') queueMicrotask(flush);
        }, requestContext, { lateAttach: boot.runtime === true });
        requestCapture = recorder;
        async function flush() {
          if (!records.length || writing || scope.signal.aborted) return;
          writing = true;
          const batch = records.slice(0, 100);
          try { await control.saveRequests(batch); records.splice(0, batch.length); historyWriteFailed = false; }
          catch { historyWriteFailed = true; } finally { writing = false; schedule(); }
        }
        scope.interval(window, flush, 500);
        observeLocalMetrics();
        scope.own(observePromptDelivery(patches, () => kapOrigin(window), recorder));
        scope.own(() => { requestCapture = undefined; releaseLocalMetrics(); requestPage.visible(false); });
      },
    },
    'metrics.quota': {
      probe: () => storeProbe('kimi.auth', [], 'native-account-quota'),
      start({ scope }) {
        quotaCard.start(scope);
        draw(scope, 'quota', quotaCard.render, ['kimi.auth']);
      },
    },
    'metrics.insights': {
      probe: () => kapOrigin(window) ? storeProbe('kimi.sessions', [], 'native-session-history') :
        { state: 'degraded', reason: 'missing-local-kap' },
      start: ({ scope }) => diagnostics.start(scope),
    },
    'metrics.duplicate-projects': {
      probe: () => storeProbe('kimi.workspaces', [], 'native-workspaces'),
      start({ scope }) { scope.subscribe(store('kimi.workspaces'), schedule); },
    },
    'metrics.devices': {
      probe: () => ({ state: 'supported', reason: 'capabilities-available', evidence: 'observed-request-history' }),
      start() {},
    },
    'chat.session-tools': {
      probe: () => storeProbe('kimi.sessions', [], 'native-session-history'),
      start({ scope }) {
        draw(scope, 'bookmarks', bookmarks.decorate, ['kimi.sessions', 'kimi.auth']);
        scope.own(() => { sessionTools.visible(false); sessionTools.dispose(); bookmarks.dispose(); });
      },
    },
    'chat.cli-import': {
      probe: () => kapOrigin(window)
        ? storeProbe('kimi.sessions', [], 'native-composer')
        : { state: 'unsupported', reason: 'missing-local-kap' },
      start({ scope }) {
        cliImportPage.enable(scope.signal);
        scope.own(() => cliImportPage.disable());
      },
    },
    'chat.quota-continue': {
      probe: () => kapOrigin(window) ? storeProbe('kimi.sessions', [], 'native-composer')
        : { state: 'unsupported', reason: 'missing-local-kap' },
      start({ scope }) {
        draw(scope, 'quota-continue', installQuotaContinue(window, app, {
          scope, store, language, identity: requestIdentity, remote, workspaceOpen: () => workspacePage.isOpen,
        }), ['kimi.sessions', 'kimi.auth', 'kimi.prompt', 'kimi.approvals', 'kimi.connection']);
      },
    },
    'chat.orphan-sessions': {
      probe: () => storeProbe('kimi.workspaces', [], 'native-workspaces'),
      start({ scope }) { cliImportPage.enableOrphans(scope); },
    },
    'chat.project-handoff': {
      probe: () => kapOrigin(window) && window.HTMLDialogElement?.prototype?.showModal
        ? storeProbe('kimi.workspaces', ['workspaceIdForSession'], 'native-projects-and-session-history')
        : { state: 'unsupported', reason: 'missing-local-kap' },
      start({ scope }) {
        projectHandoff = installProjectHandoff(window, app, {
          scope, language, nativeUi, readTurns: remote.readTurnPage, createSession: createHandoffSession,
          targets(source, localName) {
            const workspaces = store('kimi.workspaces');
            const native = store('kimi.sessions')?.sessions?.find((session) => session.id === source.id);
            const cwd = native?.cwd ?? source.cwd;
            const workspaceId = source.workspaceId ?? native?.workspaceId ??
              (typeof cwd === 'string' ? workspaces?.workspaceIdForSession?.({ cwd }) : undefined);
            return projectCopyTargets(workspaces, remote.importTargets(), { ...source, workspaceId }, localName);
          },
        });
        scope.own(() => { projectHandoff = undefined; });
      },
    },
    'chat.history-images': {
      probe: () => supportsHistoryImages(window, nativeUi.historyRenderer)
        ? { state: 'supported', reason: 'history-images', evidence: 'native-markdown' }
        : { state: 'unsupported', reason: 'missing-history-images' },
      start({ scope }) {
        draw(scope, 'history-images', installHistoryImages(window, {
          renderer: nativeUi.historyRenderer, patches, scope, activeSession, language, account: () => identityStamp,
        }), ['kimi.sessions', 'kimi.auth']);
      },
    },
    'chat.prompt-snippets': {
      probe: () => typeof document.execCommand === 'function' && window.HTMLDialogElement?.prototype?.showModal &&
        typeof window.crypto?.randomUUID === 'function'
        ? storeProbe('kimi.sessions', [], 'native-composer-text') : { state: 'unsupported', reason: 'missing-native-composer' },
      start({ scope }) {
        draw(scope, 'prompt-snippets', installPromptSnippets(window, app, {
          scope, language, library: snippets,
          context: () => workspacePage.isOpen ? undefined : JSON.stringify([activeSession(), window.location.pathname,
            workspaceView().activeId]),
        }), ['kimi.sessions', 'kimi.workspaces']);
      },
    },
    'chat.parallel': {
      probe() {
        if (desktopSupport(boot) !== 'matched' || !/^1\.(?:[89]|[1-9]\d)\./.test(boot.desktopVersion)) {
          return { state: 'unsupported', reason: 'parallel-unverified' };
        }
        if (!kapOrigin(window)) return { state: 'unsupported', reason: 'missing-local-kap' };
        if (!window.HTMLDialogElement?.prototype?.showModal || !window.crypto?.randomUUID) {
          return { state: 'unsupported', reason: 'missing-native-composer' };
        }
        return storeProbe('kimi.sessions', [], 'local-parallel');
      },
      start({ scope }) {
        const panel = mountParallel(window, app, {
          scope, language, nativeUi, request: control.parallel,
          listFiles(target, path, signal) {
            return listParallelFiles({ context: referenceProject, kap, remote }, target, path, signal);
          },
          changed: () => scheduler.request('parallel', 'session-order', 'remote-groups'),
          sidebarContext() {
            const ws = store('kimi.workspaces');
            return { sortable: manager.active('sidebar.session-order'),
              workspaces: ws?.workspaces ?? [], sessions: store('kimi.sessions')?.sessions ?? [],
              active: activeSession(), ordered: workspaceView(ws).items, pathLabel: projectPathLabel(store('kimi.hosts')) };
          },
          openSession(id) { workspacePage.close(); remote.openSession(id); },
          historyContext() {
            const profile = advisorTarget()?.defaults;
            if (!profile) return;
            const devices = manager.active('remote.sessions') ? remote.describe().devices : [];
            return { profile, hosts: devices.filter(d => d.selected && d.hostId)
              .map(d => ({ id: d.hostId, name: d.name, online: d.status === 'online' })) };
          },
          context() {
            const current = advisorContext();
            if (!current || current.session) return current;
            const project = selectedDraftProject();
            if (!project || project.host !== (current.host ?? undefined)) return;
            return { ...current, host: project.host, project, key: JSON.stringify([current.key, project.id, project.root]) };
          },
          async createParent(project, stillCurrent) {
            if (project.host) {
              const session = await createRemoteSession((path, options) =>
                remote.requestImport(project.host, path, options, scope.signal, true),
              project.host, project.id, false, language() === 'zh' ? '并行实现' : 'Parallel', project.root,
              () => { if (!stillCurrent()) throw new Error('stale'); });
              return advisorTarget(project.host, session);
            }
            const session = await createLocalSession((path, options) => kap(path, { ...options, signal: scope.signal }),
              store('kimi.workspaces'), project.root, language() === 'zh' ? '并行实现' : 'Parallel', project.id, () => {
                if (!stillCurrent()) throw new Error('stale');
              });
            return advisorTarget(undefined, session);
          },
          savePatch: job => download([job.final.diff], 'text/x-diff;charset=utf-8', 'parallel-' + job.id + '.patch'),
          async handoff(job, parent, stillCurrent) {
            if (!job.host || remoteIdOrigin(parent)?.host !== job.host || remoteIdOrigin(job.workspace)?.host !== job.host ||
                !stillCurrent()) throw new Error('stale');
            const text = job.acceptance + '\n\n' + job.final.diff;
            const result = await importCliSession(window, app, {
              prepared: { mode: 'attachment', title: 'Parallel · ' + job.task.slice(0, 56), text }, sourceId: parent, parallelPatch: true,
              language: language(), workspaces: store('kimi.workspaces'), activeSession, showChat() {}, openSession: remote.openSession,
              directory: job.root, host: job.host, workspace: job.workspace, signal: scope.signal,
              remoteRequest: (...args) => {
                if (!stillCurrent()) throw new Error('stale');
                return remote.requestImport(...args);
              },
            });
            if (result.status === 'fallback') download([job.final.diff], 'text/x-diff;charset=utf-8', 'parallel-' + job.id + '.patch');
          },
        });
        parallelPanel = panel;
        scope.own(() => { parallelPanel = undefined; });
        draw(scope, 'parallel', panel.paint, ['kimi.sessions', 'kimi.workspaces', 'kimi.auth']);
      },
    },
    'chat.advisor': {
      probe() {
        if (!kapOrigin(window)) return { state: 'unsupported', reason: 'missing-local-kap' };
        if (!window.HTMLDialogElement?.prototype?.showModal || typeof window.crypto?.randomUUID !== 'function' ||
            !window.AbortSignal?.any) return { state: 'unsupported', reason: 'missing-native-composer' };
        return patches.available('fetch') ? storeProbe('kimi.sessions', [], 'kap-side-chat') : networkProbe('fetch');
      },
      start({ scope }) {
        const panel = mountAdvisors(window, app, { scope, language, nativeUi, context: advisorContext, hostTarget: advisorTarget,
          modelStore: () => store('kimi.models'),
          onTracking: enabled => enabled ? observeLocalMetrics() : releaseLocalMetrics(),
          patches, origin: () => kapOrigin(window), portable: boot.portable, local: kap, remote: remote.requestAdvisor, schedule: () => scheduler.request('advisor') });
        advisors = panel;
        scope.own(() => { advisors = undefined; releaseLocalMetrics(); });
        draw(scope, 'advisor', panel.paint, ['kimi.sessions', 'kimi.workspaces', 'kimi.auth']);
      },
    },
    'chat.standalone': {
      probe: () => storeProbe('kimi.workspaces', ['applyWorkspaceRename'], 'native-workspaces'),
      start({ scope }) {
        standaloneScope = scope;
        draw(scope, 'standalone', renderStandalone, ['kimi.sessions', 'kimi.workspaces']);
        scope.own(() => {
          standaloneScope = undefined;
          lastError = false;
          clearStandaloneControls();
          for (const node of app.querySelectorAll('.xtools-no-project, .xtools-empty-project-picker, .xtools-standalone-label, .xtools-standalone-opening')) node.remove();
          for (const node of app.querySelectorAll('.xtools-standalone-selected')) node.classList.remove('xtools-standalone-selected');
          for (const row of app.querySelectorAll('.xtools-hidden-standalone-row')) {
            row.classList.remove('xtools-hidden-standalone-row');
            row.disabled = false;
          }
          const workspaces = store('kimi.workspaces');
          for (const [id, { name, applied }] of originalNames) {
            if (workspaces?.workspaces?.some((entry) => entry.id === id && entry.name === applied)) {
              workspaces.applyWorkspaceRename(id, name);
            }
          }
          originalNames.clear();
        });
      },
    },
    'chat.reading-width': {
      probe: () => storeProbe('kimi.sessions', [], 'native-conversation'),
      start({ scope }) {
        app.setAttribute('data-xtools-wide-reader', '');
        scope.own(() => app.removeAttribute('data-xtools-wide-reader'));
      },
    },
    'chat.draft-files': {
      probe: () => kapOrigin(window) && window.HTMLDialogElement?.prototype?.showModal
        ? storeProbe('kimi.workspaces', [], 'native-workspaces') : { state: 'unsupported', reason: 'missing-local-kap' },
      start({ scope }) {
        draw(scope, 'draft-files', installDraftFiles(window, app, { scope, language, kap, remote, context: selectedDraftProject,
          templates: () => manager.active('chat.env-templates'),
          inDraft: () => !workspacePage.isOpen && !activeSession() && !sessionIdAtPath(window.location.pathname),
        }), ['kimi.sessions', 'kimi.workspaces', 'kimi.hosts']);
      },
    },
    'chat.env-templates': {
      probe: () => ({ state: 'supported', reason: 'capabilities-available', evidence: 'draft-file-filter' }),
      start() {},
    },
    'chat.project-files': {
      probe: () => kapOrigin(window) && window.HTMLDialogElement?.prototype?.showModal && typeof document.execCommand === 'function'
        ? storeProbe('kimi.workspaces', [], 'native-workspaces') : { state: 'unsupported', reason: 'missing-native-composer' },
      start({ scope }) {
        draw(scope, 'project-files', installProjectReferences(window, app, { scope, language, kap, remote, context: referenceProject }),
          ['kimi.sessions', 'kimi.workspaces', 'kimi.hosts']);
      },
    },
    'chat.file-references': {
      probe() {
        const useLegacySearch = typeof store('kimi.files')?.searchFiles === 'function' || !kapOrigin(window);
        return storeProbe('kimi.files', [useLegacySearch ? 'searchFiles' : 'filePreviewTargetOf'], 'native-file-search');
      },
      start({ scope }) {
        draw(scope, 'file-references', installFileReferences(app, { scope, context: fileReferenceContext, language }),
          ['kimi.sessions', 'kimi.workspaces']);
      },
    },
    'chat.preview-tools': {
      probe: () => storeProbe('kimi.files', ['filePreviewTargetOf'], 'native-file-preview'),
      start({ scope }) {
        draw(scope, 'preview-tools', installPreviewTools(window, app, { scope, nativeUi, activeSession, language }),
          ['kimi.files', 'kimi.sessions']);
      },
    },
    'chat.rewind': {
      probe: () => workspaceProbe('chat.rewind'),
      start({ scope }) {
        draw(scope, 'rewind', installRewind(app, { scope, language, activeSession, isLocal, kap,
          readTurns: remote.readTurnPage,
          pending: (id) => {
            const value = store('kimi.approvals');
            return [value?.approvalsBySession?.[id]?.length, value?.questionsBySession?.[id]?.length];
          },
        }), ['kimi.sessions', 'kimi.approvals']);
      },
    },
    'chat.paste': {
      probe: () => window.DataTransfer && window.ClipboardEvent
        ? storeProbe('kimi.sessions', [], 'native-composer') : { state: 'unsupported', reason: 'missing-native-composer' },
      start({ scope }) {
        installPlainPaste(window, app, { scope, language, activeSession, isLocal,
          limit: () => workflowOptions(settings.options).pasteLimit });
      },
    },
    'chat.folder-drop': {
      probe: () => workspaceProbe('chat.folder-drop'),
      start() {},
    },
    'chat.editor-actions': {
      probe: () => kapOrigin(window) ? storeProbe('kimi.files', ['filePreviewTargetOf'], 'native-file-preview')
        : { state: 'unsupported', reason: 'missing-local-kap' },
      start({ scope }) {
        draw(scope, 'open-editor', installExternalEditor(window, app, { scope, language, activeSession, isLocal, kap,
          editor: () => workflowOptions(settings.options).editor, openEditor: control.openEditor,
        }), ['kimi.sessions', 'kimi.files']);
      },
    },
    'chat.full-search': {
      probe: () => kapOrigin(window) ? storeProbe('kimi.sessions', [], 'native-session-history')
        : { state: 'unsupported', reason: 'missing-local-kap' },
      start({ scope }) {
        localSearch.start(scope);
        let active = activeSession();
        let identity = JSON.stringify(requestIdentity());
        let trigger;
        scope.own(() => trigger?.remove());
        draw(scope, 'native-local-search', () => {
          const key = JSON.stringify(requestIdentity());
          if (identity !== key) { identity = key; localSearch.reset(); }
          const field = app.querySelector('.sd-search');
          if (!field) { trigger?.remove(); trigger = undefined; return; }
          if (!trigger || trigger.parentElement !== field) {
            trigger?.remove();
            trigger = button('xtools-workspace-button xtools-local-search-entry', '', () => {
              field.closest('[role="dialog"]')?.querySelector('.ui-dialog__close')?.click();
              workspacePage.show('local-search');
            });
            field.append(trigger);
          }
          trigger.textContent = language() === 'zh' ? '搜索本机正文' : 'Search local history';
        }, ['kimi.auth', 'kimi.sessions']);
        scope.subscribe(store('kimi.sessions'), () => {
          if (active !== activeSession()) { active = activeSession(); localSearch.clear(); }
        });
      },
    },
    'sidebar.project-activity': {
      probe: () => storeProbe('kimi.workspaces', ['workspaceIdForSession'], 'native-workspace-groups'),
      start({ scope }) {
        const paint = installProjectActivity(app, { scope, counts: projectCounts, language });
        draw(scope, 'project-activity', () => {
          attention.projectsVisible(!document.hidden && Boolean(app.querySelector('.session-list-panel')));
          paint();
        }, ['kimi.sessions', 'kimi.approvals', 'kimi.workspaces', 'kimi.hosts']);
        scope.own(() => attention.projectsVisible(false));
      },
    },
    'sidebar.session-order': {
      probe: () => storeProbe('kimi.sessionViews', [], 'native-session-rows'),
      start({ scope }) {
        draw(scope, 'session-order', installSessionOrder(window, app, {
          scope, nativeUi, language, changed: schedule, getSessions: () => store('kimi.sessions')?.sessions,
        }), ['kimi.sessions', 'kimi.workspaces']);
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
        const socket = networkProbe('WebSocket');
        if (socket.state !== 'supported') return socket;
        return typeof store('kimi.hosts')?.load === 'function' && workspaceLoader(store('kimi.workspaces'), nativeUi)
          ? socket : { state: 'degraded', reason: 'missing-project-refresh' };
      },
      start({ scope }) {
        remote.startSessions(scope);
        draw(scope, 'native-workspace-hosts', installNativeWorkspaceHosts(window, app, {
          scope, getWorkspaces: () => store('kimi.workspaces'),
        }));
        draw(scope, 'remote-workspace-order', installRemoteWorkspaceOrder(window, {
          scope, getWorkspaces: () => store('kimi.workspaces'), changed: schedule,
          getOrdered: (workspaces) => workspaceView(workspaces).ordered,
          preferencesReady: () => store('kimi.uiPreferences')?.synced !== false,
          initialOrder: preparation.nativeWorkspaceOrder,
        }), ['kimi.workspaces', 'kimi.uiPreferences']);
        draw(scope, 'remote-groups', renderRemoteGroups, ['kimi.workspaces', 'kimi.sessions', 'kimi.hosts']);
        draw(scope, 'remote-native-feed', nativeRemoteFeed(scope));
        draw(scope, 'remote-startup-session', restoreStartupSession, ['kimi.sessions']);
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
        draw(scope, 'remote-sidebar', () => remoteSidebar.render(app), ['kimi.sessions', 'kimi.workspaces']);
        scope.own(() => { remoteSidebar.dispose(app); remoteManager.dispose(); });
      },
    },
    'remote.attention': {
      probe: () => networkProbe('fetch'),
      start({ scope }) {
        attentionEvents = true;
        observeLocalMetrics();
        attention.enable(true);
        scope.own(() => { attentionEvents = false; releaseLocalMetrics(); attention.enable(false); });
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
        if (boot.runtime) return { state: 'unsupported', reason: 'runtime-terminal-unavailable' };
        if (!boot.terminal) return boot.terminalRequested ? { state: 'unsupported', reason: 'terminal-hook-missing' } :
          { state: 'restart-required', reason: 'terminal-apply' };
        if (!terminal.detected && typeof window.kimiDesktop?.createNativeTerminal !== 'function') {
          return { state: 'unsupported', reason: 'missing-native-terminal' };
        }
        return { state: 'supported', reason: 'capabilities-available', evidence: 'terminal-installed' };
      },
      start({ scope }) { scope.own(() => terminal.dispose()); },
    },
    'attention.badge': {
      probe: () => typeof window.kimiDesktop?.setTrayAttention === 'function' && /Windows|Macintosh/i.test(window.navigator.userAgent)
        ? { state: 'supported', reason: 'capabilities-available', evidence: 'native-tray-attention' }
        : { state: 'unsupported', reason: 'missing-native-badge' },
      start({ scope }) {
        scope.own(attention.subscribe('tray-badge'));
        trayChanged = syncTray(window, scope, {
          store, input: () => trayInput(store, nativeUi.sessionViews, workspaceView().items),
          groups() {
            const account = requestIdentity()?.account;
            if (!account || store('kimi.auth')?.switchingWorkspaceKey) return [];
            const current = !document.hidden && document.hasFocus() && !workspacePage.isOpen ? activeSession() : null;
            return attention.trayGroups(current).filter(group => remoteHostOrigin(group.hostId)?.account === account);
          },
          options: () => ({ language: language(), standalone: text().standaloneGroup }),
          onPublish(includesRemote) { trayHasRemote = includesRemote; },
          // Desktop owns navigation. Close our overlay, never dispatch a second selection.
          onSelect() { startupSession = undefined; workspacePage.close(); },
        });
        scope.own(() => { trayChanged = undefined; trayHasRemote = false; });
        void nativeUi.load().then(scope.guard(() => {
          const views = nativeUi.sessionViews;
          const vm = app._vnode?.component?.proxy;
          if (views && vm?.$watch) {
            scope.own(vm.$watch(() => [views.sessions?.value, views.sessionsForView?.value, views.pendingBySession?.value],
              trayChanged, { flush: 'post' }));
          }
          trayChanged();
        }));
      },
    },
    'attention.webhook': {
      probe: secureProbe,
      start({ scope }) {
        const since = Date.now();
        let pending;
        scope.own(attention.subscribe('webhook'));
        scope.interval(window, async () => {
          if (pending) return;
          const rows = liveOutboundRows(attention.describe().groups, since);
          if (!rows.length) return;
          pending = true;
          try {
            if ((await control.workflowStatus(scope.signal)).webhook && !scope.signal.aborted) {
              await control.workflowAction('webhook', 'events', { rows, language: language() }, scope.signal);
            }
          } finally { pending = false; }
        }, 15_000);
      },
    },
    'appearance.math-center': {
      probe: () => typeof app.setAttribute === 'function' && typeof app.removeAttribute === 'function'
        ? { state: 'supported', reason: 'capabilities-available', evidence: 'renderer-surface' }
        : { state: 'unsupported', reason: 'missing-native-control' },
      start: () => centerDisplayMath(app),
    },
    'appearance.tuning': {
      probe: () => ({ state: 'supported', reason: 'capabilities-available', evidence: 'renderer-surface' }),
      start({ scope }) {
        draw(scope, 'appearance', () => applyTuning(app, workflowOptions(settings.options)));
        scope.own(() => applyTuning(app, workflowOptions()));
      },
    },
    'appearance.user-css': { probe: () => appearanceProbe(false), start: ({ scope }) => appearance.start('css', scope) },
    'appearance.user-scripts': { probe: () => appearanceProbe(true), start: ({ scope }) => appearance.start('script', scope) },
    'settings.model-refresh': {
      probe: () => typeof nativeUi.deviceApi?.listModels === 'function'
        ? storeProbe('kimi.models', ['setModels'], 'native-local-models')
        : { state: 'unsupported', reason: 'missing-native-store' },
      start({ scope }) {
        watchModelConfig(window, scope, { revision: control.configRevision, models: () => store('kimi.models'), api: () => nativeUi.deviceApi });
      },
    },
    'settings.config-repair': {
      probe: () => typeof window.HTMLDialogElement?.prototype?.showModal === 'function'
        ? { state: 'supported', reason: 'capabilities-available', evidence: 'local-config-repair' }
        : { state: 'unsupported', reason: 'missing-dialog-api' },
      start({ scope }) { configRepair.start(scope); },
    },
    'settings.webdav': { probe: secureProbe, start() {} },
  };
  manager = createFeatureManager(featureDefinitions.map((feature) => defineFeature({ ...feature, ...implementations[feature.id] })), initial, { changed: schedule });

  let lastReport;
  async function syncSettings() {
    try {
      const value = await control.settings();
      if (value.safe) { await close(); return; }
      const candidate = normalizeFeatures(value.settings);
      if (!savingPreferences && candidate && candidate.updatedAt > settings.updatedAt) {
        settings = candidate;
        await manager.update(settings);
      }
      // A background reload can leave the first animation frame suspended.
      // Attach missing controls on the existing settings tick without flushing the entire frame.
      if (scheduler.scheduled) {
        if (advisors && !advisors.pickerReady) scheduler.render('advisor');
        if (manager.active('chat.parallel') && !app.querySelector('.composer .xtools-parallel-trigger')) {
          scheduler.render('parallel');
        }
      }
      const diagnostics = { revision: boot.revision, desktopVersion: boot.desktopVersion, bundle: boot.bundle, language: language(),
        bundleHash: boot.bundleHash, features: manager.describe(), hookConflicts: patches.conflicts() };
      const advisor = diagnostics.features['chat.advisor'];
      if (advisors && advisor?.state === 'running') advisor.evidence = advisors.pickerEvidence;
      const tray = diagnostics.features['attention.badge'];
      if (trayHasRemote && tray?.state === 'running') tray.evidence = 'remote-tray-published';
      const parallel = diagnostics.features['chat.parallel'];
      if (parallel?.state === 'running') {
        const entry = app.querySelector('.composer .xtools-parallel-trigger');
        parallel.evidence = entry ? (entry.getClientRects().length ? 'parallel-trigger-visible' : 'parallel-trigger-hidden')
          : app.querySelector('.composer .toolbar-right') ? 'awaiting-project' : 'awaiting-composer';
        const sidebar = app.querySelector('.session-list-panel');
        if (app.querySelector('.pt-shell > .xtools-parallel-sidebar')) parallel.evidence += '-docked';
        if (sidebar?.querySelector('.xtools-run-icon')) parallel.evidence += '-parent';
        if (sidebar?.querySelector('[data-xtools-parallel-copy]')) parallel.evidence += '-copies-hidden';
      }
      const current = JSON.stringify(diagnostics);
      if (current !== lastReport) {
        await control.report(diagnostics);
        lastReport = current;
      }
    } catch {
      if (started && await readSafetyMarker(window, patches.fetch, boot.portable, boot.canary)) await close();
    }
  }

  function save(next) {
    settings = { ...next, updatedAt: Date.now() };
    try { window.localStorage.setItem(featureKey, JSON.stringify(settings)); } catch {}
    const snapshot = settings;
    savingPreferences = snapshot;
    const current = manager.describe();
    // Apply shutdowns immediately. A new remote scope waits until the helper accepts its settings.
    const enabling = bridgeFeatures.filter((id) => current[id].mode === 'off' && snapshot.features[id] !== 'off');
    const effective = { ...snapshot, features: { ...snapshot.features } };
    for (const id of enabling) effective.features[id] = 'off';
    const changed = manager.update(effective);
    sync = sync.then(async () => {
      try {
        const response = await control.save(snapshot);
        if (response.safe) { await close(); return; }
        if (settings === snapshot) {
          settings = response.settings ?? snapshot;
          try { window.localStorage.setItem(featureKey, JSON.stringify(settings)); } catch {}
          stored = true;
          if (enabling.length) await manager.update(settings);
        }
      } catch { if (settings === snapshot) stored = false; }
      finally { if (savingPreferences === snapshot) savingPreferences = undefined; }
      schedule();
      void syncSettings();
    });
    return enabling.length ? sync : changed;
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
    let authBinding;
    let notificationBinding;
    function bindIdentity() {
      const notifications = store('kimi.notifications');
      if (!notificationBinding && typeof notifications?.$onAction === 'function') {
        notificationBinding = true;
        lifecycle.own(notifications.$onAction(({ name, args }) => {
          if (name !== 'maybeNotifyCompletion' || args[1]?.isUserWatching) return;
          nativeCompletions.set(args[0], { id: args[1]?.promptId, at: Date.now() });
          if (nativeCompletions.size > 128) nativeCompletions.delete(nativeCompletions.keys().next().value);
        }, true));
      }
      if (authBinding) return;
      const auth = store('kimi.auth');
      if (!auth) return;
      authBinding = true;
      lifecycle.own(auth.$subscribe(lifecycle.guard(() => {
        const before = identityStamp;
        if (before !== observeIdentity()) void updateIdentity();
      }), { detached: true, flush: 'sync' }));
    }
    attention.start(lifecycle, false);
    bindIdentity();
    lifecycle.observe(window.MutationObserver, app, {
      childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['aria-selected', 'data-file-path'],
    }, (records) => {
      bindIdentity();
      if (app.__vue_app__ && nativeRoot !== app.__vue_app__) {
        nativeRoot = app.__vue_app__;
        void manager.inspect();
      }
      routeMutations(records, scheduler, { localeText, hostElements, sidebarContent });
      if (language() !== renderedLanguage) scheduleActivity();
    });
    lifecycle.observe(window.MutationObserver, document.documentElement, { attributes: true, attributeFilter: ['lang'] }, scheduleActivity);
    lifecycle.listen(window, 'storage', (event) => {
      if (event.key !== languageKey && event.key !== null) return;
      languageMode = readLanguageMode();
      scheduleActivity();
    });
    lifecycle.listen(window, 'popstate', () => {
      workspacePage.close();
      schedule();
    });
    if (startupSession) {
      const cancel = (event) => { if (event.isTrusted) startupSession = undefined; };
      lifecycle.listen(document, 'pointerdown', cancel, true);
      lifecycle.listen(document, 'keydown', cancel, true);
      lifecycle.listen(window, 'popstate', cancel);
    }
    lifecycle.listen(app, 'click', (event) => {
      if (!workspacePage.isOpen) return;
      if (event.target?.closest('.sidebar-actions > button:not(.xtools-entry), .side :is([data-session-id], .gh-add)')) {
        workspacePage.close();
        schedule();
      }
    }, true);
    lifecycle.own(window.kimiDesktop?.onMenuAction?.((action) => {
      if (action === 'new-chat') {
        startupSession = undefined;
        workspacePage.close();
        schedule();
      }
    }));
    lifecycle.listen(document, 'visibilitychange', schedule);
    lifecycle.listen(document, 'input', (event) => { if (event.target?.closest('.ws-search')) schedule(); });
    lifecycle.listen(window, 'pagehide', () => { void close(); }, { once: true });
    lifecycle.interval(window, syncSettings, 5000);
    void updateIdentity();
    lifecycle.interval(window, updateIdentity, 12_000);
    reload = watchReleaseReload(window, control.releaseStatus, { canReload, onWaiting(value) { updateWaiting = value; schedule(); } });
    lifecycle.own(reload);
    lifecycle.own(() => {
      scheduler.dispose();
      entryIcon?.dispose();
      entrySizing?.disconnect();
      workspacePage.dispose();
      for (const node of app.querySelectorAll('.xtools-entry')) node.remove();
    });
    void nativeUi.load().then(() => { if (!lifecycle.signal.aborted) { schedule(); void manager.inspect(); } });
    void manager.reconcile().then(() => { releaseLocalMetrics(); return syncSettings(); });
    schedule();
  }

  return { start, close, control, async preferences(next) { settings = next; await manager.update(next, { boot: !started }); } };
}
