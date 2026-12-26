import { projectFolder, projectPath } from './remote-project.mjs';
import { redactSecrets } from './secret-redaction.mjs';

export const previewLimit = 128 * 1024;
const denied = () => Object.assign(new Error('unsafe-project-file'), { status: 403, kind: 'unsafe-project-file' });

export function envTemplate(name) {
  return typeof name === 'string' && /^\.env(?:\.[^/\\]+)?\.(?:example|sample|template|dist)$/i.test(name) &&
    !/[\x00-\x1f\x7f:]/.test(name);
}

export function projectFilePath(root, path, templates = false) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.length > 4096) return;
  let result = projectPath(root);
  const parts = path.split('/');
  for (const [i, name] of parts.entries()) {
    if (!result || name.includes(':') ||
        (name.startsWith('.') && !(templates && i === parts.length - 1 && envTemplate(name)))) return;
    result = projectFolder(result, name);
  }
  return result;
}

async function readText(response, size) {
  const reader = response.body?.getReader();
  if (!reader) throw denied();
  try {
    if (!response.ok || response.status !== 200 || Number(response.headers.get('content-length')) > previewLimit) throw denied();
    const bytes = new Uint8Array(size);
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > size || value.includes(0)) throw denied();
      bytes.set(value, length);
      length += value.length;
    }
    if (length !== size) throw denied();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally { await reader.cancel().catch(() => {}); }
}

// Only follow a chain of exact, ordinary directory entries. Directory listings
// report paths relative to workspace, including for nested directories.
export async function accessProjectFiles(kap, root, { action, path = '', templates = false }, signal) {
  const workspace = projectPath(root);
  const absolute = path === '' ? workspace : projectFilePath(workspace, path, templates && action === 'read');
  if (!workspace || !absolute || !['list', 'read', 'exists'].includes(action) || (action !== 'list' && !path)) throw denied();
  const parts = path ? path.split('/') : [];
  if (parts.length > 40) throw denied();
  async function list(parent) {
    signal.throwIfAborted();
    const page = await kap('/workspace/fs:list', { signal, body: {
      workspace, path: parent || '.', depth: 1, show_hidden: templates, allow_external_symlinks: false,
    } });
    if (!Array.isArray(page?.items)) throw denied();
    const items = [];
    for (const item of page.items) {
      if (!['directory', 'file'].includes(item?.kind) || typeof item.name !== 'string' || item.name.includes('/') ||
          item.path !== (parent ? parent + '/' : '') + item.name ||
          !projectFilePath(workspace, item.path, templates && item.kind === 'file')) continue;
      const { name, path, kind, size, etag } = item;
      items.push({ name, path, kind, size, etag });
    }
    return { items, truncated: Boolean(page.truncated) };
  }
  async function walk() {
    let parent = '';
    for (const [index, name] of parts.entries()) {
      const entry = (await list(parent)).items.find(item => item.name === name);
      const leaf = action !== 'list' && index === parts.length - 1;
      if (entry?.kind !== (leaf ? 'file' : 'directory')) throw denied();
      if (leaf) return entry;
      parent = entry.path;
    }
    return list(parent);
  }
  const item = await walk();
  signal.throwIfAborted();
  if (action === 'list') return item;
  if (action === 'exists') return { exists: true };
  if (!Number.isSafeInteger(item.size) || item.size < 0 || item.size > previewLimit || !item.etag) throw denied();
  const response = await kap('/fs:content?' + new URLSearchParams({ path: absolute }), { signal, raw: true });
  const value = await readText(response, item.size);
  if ((await walk()).etag !== item.etag) throw denied();
  const text = redactSecrets(value);
  return { text, redacted: text !== value };
}
