const lists = new WeakMap();
const sourceClass = 'xtools-rc-project-source';

export function groupRemoteProjects(menu, workspaces, hosts, blocked) {
  const list = menu.querySelector('.ws-list');
  if (!list) return;
  const query = menu.querySelector('.ws-search input')?.value.trim() ?? '';
  const byId = new Map(hosts.map((host) => [host.id, host]));
  const owners = new Map(workspaces.map((workspace) => [workspace.id, workspace.hostId]));
  const projects = [...list.querySelectorAll(':scope > .ws-row[data-xtools-workspace]')].flatMap((row) => {
    const host = byId.get(owners.get(row.dataset.xtoolsWorkspace));
    return host ? [{ host, row, disabled: blocked(host.id) }] : [];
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
    const copies = items.map(({ row, disabled }) => {
      const copy = row.cloneNode(true);
      copy.classList.remove(sourceClass);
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
