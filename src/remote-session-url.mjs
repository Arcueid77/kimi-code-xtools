import { remoteIdOrigin } from './remote-identity.mjs';

const pathPrefix = '/sessions/';
export function readSessionSegment(value) {
  return writeSessionSegment(value);
}

export function writeSessionSegment(value) {
  return remoteIdOrigin(value) ? 'xrc_' + value.slice(4) : value;
}

export function sessionIdAtPath(path) {
  if (!path.startsWith(pathPrefix)) return undefined;
  const segment = path.slice(pathPrefix.length);
  if (!segment || segment.includes('/')) return undefined;
  try { return readSessionSegment(decodeURIComponent(segment)); } catch { return undefined; }
}

export function sessionPath(id) {
  return pathPrefix + encodeURIComponent(writeSessionSegment(id));
}

export function normalizeRemoteSessionUrl(window) {
  const url = new URL(window.location.href);
  const id = sessionIdAtPath(url.pathname);
  if (!remoteIdOrigin(id)) return;
  const path = sessionPath(id);
  if (url.pathname === path) return;
  url.pathname = path;
  window.history.replaceState(window.history.state, '', url);
}

export function installRemoteSessionUrls(window) {
  const migrate = new Set(['kimi-active-workspace', 'kimi-web.pinned-sessions', 'kimi-web.pinned-workspaces', 'kimi-web.workspace-order',
    'kimi-web.pinned-order', 'kimi-web.collapsed-workspaces', 'kimi-web.hidden-workspace-ids', 'kimi-web.permission-by-session',
    'kimi-web.workspace-name-overrides-by-id', 'kimi-web.unread', 'kimi-web.manual-unread']);
  // Settings are retained under the new path-safe scope without touching chat text or credentials.
  try {
    for (const key of migrate) {
      const original = window.localStorage.getItem(key);
      if (!original?.includes('xrc.')) continue;
      const value = original.replace(/xrc\.[A-Za-z0-9_-]+/g, writeSessionSegment);
      if (value !== original) window.localStorage.setItem(key, value);
    }
  } catch {}
  normalizeRemoteSessionUrl(window);
  const normalize = () => normalizeRemoteSessionUrl(window);
  window.addEventListener?.('popstate', normalize, true);
  return () => window.removeEventListener?.('popstate', normalize, true);
}
