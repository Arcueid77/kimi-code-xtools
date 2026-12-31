import { remoteIdOrigin } from './remote-identity.mjs';
import { localKap } from './local-control.mjs';
import { desktopSupport } from './compatibility.mjs';

const directoryName = '.kimi-code-xtools-standalone';
const preparedRoots = new WeakMap();
const pathNotFound = 40409;

// Keep the previously tested 1.6.0 actions without adding it to the automatic
// installer policy. New builds inherit the same checks as the release matrix.
export function workspaceActionProbe(action, boot, { desktop, workspaces, sessions, api, origin }) {
  const legacy = boot.desktopVersion === '1.6.0' &&
    boot.bundleHash === 'ec10c7dc9e9383a92b270c6de7621cd07a0cf8728c8f52419d6dcf8a79980e7a';
  const verified = legacy || desktopSupport(boot) === 'matched';
  if (action === 'chat.folder-drop') {
    if (typeof desktop?.getPathForFile !== 'function') return { state: 'unsupported', reason: 'missing-native-folder-drop' };
    if (!verified) return { state: 'unsupported', reason: 'unverified-folder-drop' };
    if (typeof workspaces?.takeAddWorkspaceCancelled !== 'function' ||
        (typeof workspaces.addWorkspaceByPath !== 'function' && typeof api?.addWorkspace !== 'function')) {
      return { state: 'unsupported', reason: 'missing-native-folder-drop' };
    }
    return { state: 'superseded', reason: 'native-folder-drop', evidence: 'native-folder-drop' };
  }
  if (action !== 'chat.rewind' || !verified || !origin) return { state: 'unsupported', reason: 'undo-unverified' };
  if (!Array.isArray(sessions?.sessions) || typeof sessions.setActiveSessionId !== 'function') {
    return { state: 'unsupported', reason: 'missing-native-store' };
  }
  if (legacy) return { state: 'supported', reason: 'capabilities-available', evidence: 'native-turn-undo' };
  if (typeof workspaces?.loadWorkspaces !== 'function' &&
      (typeof api?.undoSession !== 'function' || typeof api.getSession !== 'function')) {
    return { state: 'unsupported', reason: 'undo-unverified' };
  }
  // ChatPane owns the confirmation, compaction boundary, turn removal and draft.
  return { state: 'superseded', reason: 'native-turn-undo', evidence: 'native-turn-undo' };
}

export function workspaceLoader(store, nativeUi) {
  if (typeof store?.loadWorkspaces === 'function') return () => store.loadWorkspaces();
  const api = nativeUi?.deviceApi;
  if (typeof store?.removalCheckpoint !== 'function' || typeof store.applyWorkspaceList !== 'function' ||
      typeof api?.listWorkspaces !== 'function') return;
  return async (current) => {
    const checkpoint = store.removalCheckpoint();
    const items = await api.listWorkspaces();
    if (!Array.isArray(items)) throw new Error('invalid-workspace-list');
    if (current()) store.applyWorkspaceList(items, checkpoint);
  };
}

export function pathKey(path) {
  if (/^(?:[a-z]:|[\\/]{2})/i.test(path)) {
    return path.replaceAll('\\', '/').replace(/([^/])\/+/g, '$1/').replace(/\/+$/, '').toLowerCase();
  }
  return path.replace(/\/+/g, '/').replace(/\/$/, '') || (path.startsWith('/') ? '/' : '');
}

export function duplicateWorkspaces(registered, visible = []) {
  const groups = new Map();
  // The native projection adds implicit workspaces and corrects stale counts.
  for (const item of [...registered, ...visible]) {
    if (!item?.id || typeof item.root !== 'string' || !/^(?:[a-z]:[\\/]|\/|\\\\)/i.test(item.root)) continue;
    const origin = remoteIdOrigin(item.id);
    const host = origin?.host ?? item.hostId ?? null;
    if (origin && item.hostId && item.hostId !== host) continue;
    const key = JSON.stringify([host, pathKey(item.root)]);
    if (!groups.has(key)) groups.set(key, { host, root: item.root, records: new Map() });
    const records = groups.get(key).records;
    const id = origin?.id ?? item.id;
    const count = item.sessionCount;
    records.set(id, Number.isSafeInteger(count) && count >= 0 ? count : records.get(id) ?? null);
  }
  return [...groups.values()].filter(group => group.records.size > 1);
}

export function standaloneRoot(home) {
  if (typeof home !== 'string' || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(home)) return null;
  const separator = home.includes('\\') ? '\\' : '/';
  return `${home.replace(/[\\/]+$/, '')}${separator}${directoryName}`;
}

export function findStandaloneWorkspace(workspaces, root) {
  if (!root) return undefined;
  return workspaces.workspaces.find((entry) =>
    entry.kind === 'implicit' && entry.hostId == null && pathKey(entry.root) === pathKey(root));
}

export function isRemoteStandaloneWorkspace(workspace) {
  const owner = remoteIdOrigin(workspace.id);
  return Boolean(owner && owner.host === workspace.hostId && workspace.kind === 'implicit' &&
    !workspace.additionalDirs?.length && standaloneRoot(workspace.root) && pathKey(workspace.root).split('/').at(-1) === directoryName);
}

export function hasStandaloneDefaultName({ name, root }) {
  return !name || name === root.split(/[\\/]/).filter(Boolean).at(-1) || pathKey(name) === pathKey(root);
}

// Older clients expose unwrapped Pinia getters. 1.7.1 shares Vue computed
// refs separately. The raw catalog is safe for labels, never for saving order.
export function workspacePresentation(store, views) {
  try {
    const native = store?.workspacesView !== undefined ? store : undefined;
    const ordered = native ? native.workspacesView : views?.workspacesView?.value;
    if (Array.isArray(ordered)) {
      return { items: ordered, ordered, activeId: native ? native.activeWorkspaceId : views.activeWorkspaceId.value,
        visible: native ? native.visibleWorkspace : views.visibleWorkspace?.value };
    }
  } catch { /* The app can still be initializing the shared projection. */ }
  const items = Array.isArray(store?.workspaces) ? store.workspaces : [];
  return { items, activeId: store?.activeWorkspaceId ?? store?.storedActiveWorkspaceId };
}

export function syncStandaloneNames(workspaces, groupName, aliases, originalNames) {
  if (!Array.isArray(workspaces?.workspaces)) return;
  const standalone = findStandaloneWorkspace(workspaces, standaloneRoot(workspaces.fsHome));
  for (const workspace of workspaces.workspaces) {
    if (workspace !== standalone && !isRemoteStandaloneWorkspace(workspace)) continue;
    const { id, name } = workspace;
    if (name === groupName || (!hasStandaloneDefaultName(workspace) && !aliases.includes(name))) continue;
    const prior = originalNames.get(id);
    originalNames.set(id, { name: prior && prior.applied === name ? prior.name : name, applied: groupName });
    workspaces.applyWorkspaceRename(id, groupName);
  }
  return standalone;
}

export async function openStandaloneSession(window, workspaces, { signal, nativeFetch = window.fetch.bind(window), onCreated } = {}) {
  const kap = (path, body) => localKap(window, nativeFetch, path, { body, signal });
  const home = workspaces.fsHome || (await kap('/fs:home'))?.home;
  const root = standaloneRoot(home);
  if (!root) throw new Error('local home unavailable');

  const workspace = findStandaloneWorkspace(workspaces, root);
  if (workspace?.additionalDirs?.length ||
      workspaces.workspaces.some((entry) => entry.kind !== 'implicit' &&
        entry.hostId == null && pathKey(entry.root) === pathKey(root))) {
    throw new Error('standalone directory is already in use by a project');
  }

  let prepared = preparedRoots.get(window);
  if (!prepared) preparedRoots.set(window, prepared = new Set());
  const key = pathKey(root);
  async function prepareDirectory() {
    signal?.throwIfAborted();
    try {
      await kap('/fs:mkdir', { path: root });
    } catch (error) {
      signal?.throwIfAborted();
      const existing = await kap('/fs:browse?' + new URLSearchParams({ path: root }));
      if (typeof existing?.path !== 'string' || pathKey(existing.path) !== key) throw error;
    }
    prepared.add(key);
  }

  // A root-only create lets Kimi register its own implicit workspace.
  const create = () => kap('/sessions', { workspace_root: root, environment_id: 'local' });
  const known = Boolean(workspace || prepared.has(key));
  if (!known) await prepareDirectory();
  let session;
  try {
    session = await create();
  } catch (error) {
    if (!known || error?.code !== pathNotFound) throw error;
    prepared.delete(key);
    // KAP reports a missing work directory before it creates a session.
    await prepareDirectory();
    session = await create();
  }
  const cwd = session?.workspace_root ?? session?.cwd;
  if (typeof session?.id !== 'string' || !session.id || typeof cwd !== 'string' || pathKey(cwd) !== key) {
    throw new Error('standalone session unavailable');
  }
  const page = new URL(window.location.href);
  signal?.throwIfAborted();
  prepared.add(key);
  onCreated?.(session);
  page.pathname = `/sessions/${encodeURIComponent(session.id)}`;
  page.hash = '';
  window.history.pushState(null, '', page);
  window.dispatchEvent(new window.PopStateEvent('popstate'));
  return session.id;
}
