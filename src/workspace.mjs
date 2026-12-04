import { remoteIdOrigin } from './remote-identity.mjs';

const directoryName = '.kimi-code-xtools-standalone';
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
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

function sessionEndpoint(window) {
  const page = new URL(window.location.href);
  const origin = new URL(page.searchParams.get('kimi_origin') ??
    window.sessionStorage.getItem('kimi-desktop-server-origin') ?? page.origin);
  if (!loopbackHosts.has(origin.hostname) || !['http:', 'https:'].includes(origin.protocol) ||
      origin.username || origin.password) {
    throw new Error('local Kimi service unavailable');
  }
  return new URL('/api/v1/sessions', origin);
}

function sessionHeaders(window) {
  const headers = { 'content-type': 'application/json' };
  const stored = JSON.parse(window.localStorage.getItem('kimi-web.server-credential') ?? 'null');
  if (stored?.version === 1 && stored.expiresAt > Date.now() && typeof stored.credential === 'string') {
    headers.authorization = `Bearer ${stored.credential}`;
  }
  return headers;
}

export async function openStandaloneSession(window, workspaces, { signal, nativeFetch = window.fetch.bind(window) } = {}) {
  const endpoint = sessionEndpoint(window);
  const headers = sessionHeaders(window);
  const home = workspaces.fsHome || (await workspaces.getFsHome())?.home;
  const root = standaloneRoot(home);
  if (!root) throw new Error('local home unavailable');

  const workspace = findStandaloneWorkspace(workspaces, root);
  if (workspace?.additionalDirs.length > 0 ||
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
      await workspaces.mkdirFs(root);
    } catch (error) {
      signal?.throwIfAborted();
      const existing = await workspaces.browseFs(root);
      if (!existing.path || pathKey(existing.path) !== key) throw error;
    }
    prepared.add(key);
  }

  // A root-only create lets Kimi register its own implicit workspace.
  async function create() {
    signal?.throwIfAborted();
    const response = await nativeFetch(endpoint, {
      method: 'POST', headers, signal, redirect: 'error',
      body: JSON.stringify({ workspace_root: root, environment_id: 'local' }),
    });
    return { response, result: await response.json() };
  }
  const known = Boolean(workspace || prepared.has(key));
  if (!known) await prepareDirectory();
  let { response, result } = await create();
  if (known && result.code === pathNotFound) {
    prepared.delete(key);
    // KAP reports a missing work directory before it creates a session.
    await prepareDirectory();
    ({ response, result } = await create());
  }
  if (!response.ok || result.code !== 0 || typeof result.data?.id !== 'string' || !result.data.id ||
      typeof result.data.workspace_root !== 'string' || pathKey(result.data.workspace_root) !== key) {
    throw new Error('standalone session unavailable');
  }
  const page = new URL(window.location.href);
  signal?.throwIfAborted();
  prepared.add(key);
  page.pathname = `/sessions/${encodeURIComponent(result.data.id)}`;
  page.hash = '';
  window.history.pushState(null, '', page);
  window.dispatchEvent(new window.PopStateEvent('popstate'));
  return result.data.id;
}
