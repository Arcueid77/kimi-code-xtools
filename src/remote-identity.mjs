const hostPrefix = 'xtools-rc-';
const entityPrefix = 'xrc_';
const legacyPrefix = 'xrc.';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encode(value) {
  let binary = '';
  for (const byte of encoder.encode(JSON.stringify(value))) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value) {
  try {
    const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
    return JSON.parse(decoder.decode(Uint8Array.from(binary, (entry) => entry.charCodeAt(0))));
  } catch {
    return null;
  }
}

export function remoteHost(account, device) {
  return hostPrefix + encode([account, device]);
}

export function remoteHostOrigin(value) {
  if (typeof value !== 'string' || !value.startsWith(hostPrefix)) return null;
  const pair = decode(value.slice(hostPrefix.length));
  return Array.isArray(pair) && pair.length === 2 && pair.every((entry) => typeof entry === 'string' && entry)
    ? { account: pair[0], device: pair[1] } : null;
}

export function remoteId(host, id) {
  return typeof id === 'string' && id ? entityPrefix + encode([host, id]) : id;
}

export function remoteIdOrigin(value) {
  if (typeof value !== 'string' || (!value.startsWith(entityPrefix) && !value.startsWith(legacyPrefix))) return null;
  const pair = decode(value.slice(entityPrefix.length));
  if (!Array.isArray(pair) || pair.length !== 2 || !remoteHostOrigin(pair[0]) || typeof pair[1] !== 'string' || !pair[1]) return null;
  return { host: pair[0], id: pair[1] };
}

const idFields = new Set(['session_id', 'workspace_id', 'source_session_id', 'target_session_id',
  'parent_session_id', 'root_session_id', 'file_id', 'before_id', 'after_id', 'sessionId', 'fileId']);
const idLists = new Set(['ids', 'session_ids', 'workspace_ids', 'file_ids']);
const attachmentFields = new Set(['file_id', 'fileId', 'file_ids', 'before_id', 'after_id']);

function portableComposerSnapshot(value) {
  if (!Array.isArray(value?.attachments)) return value;
  return { ...value, attachments: value.attachments.map((entry) => {
    if (!entry?.fileId || (!entry.path && !String(entry.key).startsWith('file://'))) return entry;
    const { path, ...attachment } = entry;
    return { ...attachment, key: `blob:${entry.attId}` };
  }) };
}

function isWorkspace(value) {
  return typeof value.root === 'string' && (value.kind === 'managed' || value.kind === 'implicit');
}

function isSession(value) {
  return typeof value.id === 'string' && ('workspace_id' in value || 'workspace_root' in value) &&
    ('activity' in value || 'cwd' in value || 'title' in value);
}

export function tagRemote(value, host, hint = '', files = true) {
  if (Array.isArray(value)) return value.map((entry) =>
    tagRemote(entry, host, hint === 'sessions' ? 'session' : hint === 'workspaces' ? 'workspace' : '', files));
  if (!value || typeof value !== 'object') return value;
  const tagged = Object.create(null);
  for (const [key, entry] of Object.entries(value)) {
    if (!files && attachmentFields.has(key)) tagged[key] = entry;
    else if (idFields.has(key)) tagged[key] = remoteId(host, entry);
    else if (idLists.has(key) && Array.isArray(entry)) tagged[key] = entry.map((id) => remoteId(host, id));
    else if (key === 'kimi_code_composer' && files) tagged[key] = tagRemote(portableComposerSnapshot(entry), host);
    else tagged[key] = tagRemote(entry, host, key === 'items' || key === 'data' ? hint : key, files);
  }
  if (isWorkspace(value) || isSession(value) ||
      (typeof value.id === 'string' && (['session', 'workspace'].includes(hint) || (files && ['file', 'files'].includes(hint))))) {
    tagged.id = remoteId(host, value.id);
    if (hint !== 'file' && hint !== 'files') tagged.host_id = host;
  }
  return tagged;
}

export function originalId(host, value) {
  const key = remoteIdOrigin(value);
  if (key && key.host !== host) throw new Error('cross-device-id');
  return key?.id ?? value;
}

// KAP puts the caller's prompt ID in the URL for PUT, in the body for legacy POST.
// Match submissions only. Queue changes, aborts and prompts:steer are separate actions.
export function promptSubmission(method, pathname) {
  let match;
  if (method === 'PUT') match = /^\/sessions\/([^/:?#]+)\/prompts\/([A-Za-z0-9_-]{1,128})$/.exec(pathname);
  if (method === 'POST') match = /^\/sessions\/([^/:?#]+)\/(?:prompts|steer)$/.exec(pathname);
  if (match) return { sessionId: match[1], promptId: match[2] };
}

export function originalBody(value, host, files = true) {
  if (Array.isArray(value)) return value.map((entry) => originalBody(entry, host, files));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    if (!files && attachmentFields.has(key)) return [key, entry];
    if (key === 'id' || idFields.has(key)) return [key, originalId(host, entry)];
    if (idLists.has(key) && Array.isArray(entry)) return [key, entry.map((id) => originalId(host, id))];
    if (key === 'kimi_code_composer' && host && files) return [key, originalBody(portableComposerSnapshot(entry), host)];
    return [key, originalBody(entry, host, files)];
  }));
}

export function originalPath(input, host) {
  const url = new URL(input, 'http://localhost');
  const pathname = url.pathname.split('/').map((segment) => {
    const [id, ...actions] = decodeURIComponent(segment).split(':');
    return [encodeURIComponent(originalId(host, id)), ...actions].join(':');
  }).join('/');
  const params = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (key === 'hosts') continue;
    params.append(key, idFields.has(key) ? originalId(host, value) : value);
  }
  return pathname + (params.size ? `?${params}` : '');
}
