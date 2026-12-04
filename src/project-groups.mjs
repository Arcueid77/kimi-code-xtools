const lists = new WeakMap();
const sourceClass = 'xtools-rc-project-source';

export function groupRemoteProjects(menu, workspaces, hosts, blocked, pathLabel) {
  const list = menu.querySelector('.ws-list');
  if (!list) return;
  const query = menu.querySelector('.ws-search input')?.value.trim() ?? '';
  const byId = new Map(hosts.map((host) => [host.id, host]));
  const owners = new Map(workspaces.map((workspace) => [workspace.id, workspace.hostId]));
  const definitions = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const visible = new Map();
  for (const workspace of workspaces) {
    const key = JSON.stringify([workspace.name, pathLabel?.(workspace) ?? workspace.shortPath]);
    // Ambiguous native rows keep their original actions and placement.
    visible.set(key, visible.has(key) ? undefined : workspace.id);
  }
  const projects = [...list.querySelectorAll(':scope > .ws-row')].flatMap((row) => {
    const key = JSON.stringify([row.querySelector('.ws-name')?.textContent,
      row.querySelector('.ui-menu-item__description')?.textContent ?? '']);
    const id = row.dataset.xtoolsWorkspace ?? visible.get(key);
    const host = byId.get(owners.get(id));
    return host ? [{ host, row, path: definitions.get(id)?.root, disabled: blocked(host.id) }] : [];
  });
  let state = lists.get(list);
  if (!state && !projects.length) return;
  if (!state) {
    const container = menu.ownerDocument.createElement('div');
    container.className = 'xtools-rc-project-groups';
    list.append(container);
    state = { container, expanded: new Set(), sources: new Map() };
    lists.set(list, state);
  }
  const next = new Set(projects.map(({ row }) => row));
  for (const [row, hostId] of state.sources) {
    if (next.has(row)) continue;
    row.classList.remove(sourceClass);
    row.disabled = blocked(hostId);
    state.sources.delete(row);
  }
  for (const { host, row } of projects) {
    state.sources.set(row, host.id);
    row.classList.add(sourceClass);
    if (!row.disabled) row.disabled = true;
  }
  const signature = JSON.stringify([query, projects.map(({ host, row, disabled }) =>
    [host.id, host.name, row.dataset.xtoolsWorkspace, row.textContent, row.getAttribute('aria-selected'), disabled])]);
  const rows = projects.map(({ row }) => row);
  if (state.signature === signature && rows.every((row, i) => state.rows[i] === row)) return;
  state.signature = signature;
  state.rows = rows;
  state.container.replaceChildren();
  state.container.hidden = projects.length === 0;

  const byHost = new Map();
  for (const project of projects) {
    const items = byHost.get(project.host) ?? [];
    items.push(project);
    byHost.set(project.host, items);
  }
  for (const [host, items] of byHost) {
    const document = menu.ownerDocument;
    const group = document.createElement('div');
    group.dataset.xtoolsProjectHost = host.id;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-menu-item xtools-rc-project-group-button';
    button.textContent = host.name || host.host;
    const body = document.createElement('div');
    body.className = 'xtools-rc-project-group-items';
    body.setAttribute('role', 'group');
    body.setAttribute('aria-label', host.name || host.host);
    const copies = items.map(({ row, path, disabled }) => {
      const copy = row.cloneNode(true);
      copy.classList.remove(sourceClass);
      const description = copy.querySelector('.ui-menu-item__description');
      if (description && path) description.textContent = path;
      copy.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!disabled && row.isConnected) row.dispatchEvent(new document.defaultView.MouseEvent('click', { bubbles: true }));
      });
      body.append(copy);
      return { copy, disabled };
    });
    const show = (open) => {
      body.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      for (const { copy, disabled } of copies) copy.disabled = !open || disabled;
    };
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = body.hidden;
      if (open) state.expanded.add(host.id);
      else state.expanded.delete(host.id);
      show(open);
    });
    show(Boolean(query) || state.expanded.has(host.id));
    group.append(button, body);
    state.container.append(group);
  }
}

export function clearProjectGroups(root, blocked) {
  for (const list of root.querySelectorAll('.ws-list')) {
    const state = lists.get(list);
    if (!state) continue;
    for (const [row, host] of state.sources) {
      row.classList.remove(sourceClass);
      row.disabled = blocked(host);
    }
    state.container.remove();
    lists.delete(list);
  }
}
