import { remoteIdOrigin } from './remote-identity.mjs';
import { localKap } from './local-control.mjs';

const directoryName = '.kimi-code-xtools-standalone';
const preparedRoots = new WeakMap();
const pathNotFound = 40409;

function pathKey(path) {
  const normalized = path.replaceAll('\\', '/').replace(/\/+$/, '');
  return /^([a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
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

export async function openStandaloneSession(window, workspaces, { signal, nativeFetch = window.fetch.bind(window) } = {}) {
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
  page.pathname = `/sessions/${encodeURIComponent(session.id)}`;
  page.hash = '';
  window.history.pushState(null, '', page);
  window.dispatchEvent(new window.PopStateEvent('popstate'));
  return session.id;
}
