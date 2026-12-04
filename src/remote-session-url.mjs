import { remoteIdOrigin } from './remote-identity.mjs';

const pathPrefix = '/sessions/';
const safePrefix = 'xrc_';

export function readSessionSegment(value) {
  if (typeof value !== 'string' || !value.startsWith(safePrefix)) return value;
  const legacy = 'xrc.' + value.slice(safePrefix.length);
  return remoteIdOrigin(legacy) ? legacy : value;
}

export function writeSessionSegment(value) {
  return remoteIdOrigin(value) ? safePrefix + value.slice(4) : value;
}

export function sessionIdAtPath(path) {
  if (!path.startsWith(pathPrefix)) return undefined;
  const segment = path.slice(pathPrefix.length);
  if (!segment || segment.includes('/')) return undefined;
  try { return readSessionSegment(decodeURIComponent(segment)); } catch { return undefined; }
}

function supportsSafeRoutes(window) {
  return Boolean(window.document?.querySelector('meta[name="kimi-code-xtools-session-route"]'));
}

export function sessionPath(window, id) {
  return pathPrefix + encodeURIComponent(supportsSafeRoutes(window) ? writeSessionSegment(id) : id);
}

export function normalizeRemoteSessionUrl(window) {
  const url = new URL(window.location.href);
  const id = sessionIdAtPath(url.pathname);
  if (!remoteIdOrigin(id)) return;
  const path = sessionPath(window, id);
  if (url.pathname === path) return;
  url.pathname = path;
  window.history.replaceState(window.history.state, '', url);
}

export function installRemoteSessionUrls(window) {
  window[Symbol.for('kimi-code-xtools.read-session-id')] = readSessionSegment;
  window[Symbol.for('kimi-code-xtools.write-session-id')] = writeSessionSegment;
  normalizeRemoteSessionUrl(window);
  window.addEventListener('popstate', () => normalizeRemoteSessionUrl(window), true);
}
