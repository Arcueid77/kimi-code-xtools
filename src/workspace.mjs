const directoryName = '.kimi-code-xtools-chat';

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
  return workspaces.workspaces.find((entry) => entry.hostId == null && pathKey(entry.root) === pathKey(root));
}

export async function openStandaloneDraft(workspaces, name) {
  const home = workspaces.fsHome || (await workspaces.getFsHome())?.home;
  const root = standaloneRoot(home);
  if (!root) throw new Error('local home unavailable');

  let workspace = findStandaloneWorkspace(workspaces, root);
  if (!workspace) {
    try {
      await workspaces.mkdirFs(root);
    } catch (error) {
      // Kimi can already have the folder after a failed registration or restore.
      const existing = await workspaces.browseFs(root);
      if (!existing.path || pathKey(existing.path) !== pathKey(root)) throw error;
    }
    workspace = await workspaces.createWorkspace({ paths: [root], name });
  }
  if (!workspace || workspace.hostId != null || pathKey(workspace.root) !== pathKey(root) || workspace.additionalDirs.length > 0) {
    throw new Error('standalone workspace unavailable');
  }
  if (!workspaces.openWorkspaceDraft(workspace.id, { entry: 'newChat' })) {
    throw new Error('draft unavailable');
  }
  return workspace.id;
}
