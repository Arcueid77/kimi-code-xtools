// These are paths on the selected device. Never resolve them using the OS of
// the renderer or bridge. In particular, "C:" is drive-relative on Windows.
export function windowsPath(path) {
  return /^[a-z]:[\\/]/i.test(path);
}

function validSegment(name, windows) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\x00-\x1f\x7f/\\]/.test(name)) return false;
  return !windows || (!/[<>:"|?*]|[. ]$/.test(name) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name));
}

export function projectPath(path) {
  if (typeof path !== 'string' || path.length > 4096) return;
  const windows = windowsPath(path);
  if (!windows && (!path.startsWith('/') || path.startsWith('//'))) return;
  const parts = path.slice(windows ? 3 : 1).split(windows ? /[\\/]/ : '/').filter(Boolean);
  if (!parts.every((part) => validSegment(part, windows))) return;
  return windows ? path[0].toUpperCase() + ':\\' + parts.join('\\') : '/' + parts.join('/');
}

export function projectFolder(parent, name) {
  const path = projectPath(parent);
  if (path && validSegment(name, windowsPath(path))) return projectPath(path.replace(/[\\/]$/, '') + '/' + name);
}

export function projectKey(path) {
  const normalized = projectPath(path);
  return windowsPath(normalized) ? normalized.toLowerCase() : normalized;
}

export function projectFailure(code, status, reason) {
  if (['device-offline', 'permission-denied', 'account-changed', 'feature-disabled',
    'operation-unsupported', 'project-busy', 'invalid-directory', 'directory-missing'].includes(reason)) return reason;
  if (code === 40411 || code === 40301 || code === 40302 || status === 403) return 'permission-denied';
  if (code === 40409 || code === 40422) return 'directory-missing';
  if (code === 40919) return 'directory-exists';
  if (code === 40001 || status === 400) return 'invalid-directory';
  if (status === 404 || status === 405 || status === 501) return 'operation-unsupported';
  return 'remote-unavailable';
}
