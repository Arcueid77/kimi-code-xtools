import { lineIcon } from './native-ui.mjs';
import { projectReader } from './project-file-panel.mjs';
import { projectKey } from './remote-project.mjs';

// KAP may canonicalize a Windows root. Pass the original project record to
// the reader, which rechecks the host, session and workspace after the read.
export async function listParallelFiles(options, target, path, signal) {
  const project = options.context();
  if (!project?.session || project.session !== target.session || project.id !== target.id ||
      project.host !== target.host || !projectKey(project.root) || projectKey(project.root) !== projectKey(target.root)) {
    throw new Error('project-changed');
  }
  return projectReader(options, project, signal)({ action: 'list', path });
}

// Keep paths project-relative on either OS. KAP still validates each file's
// identity, contents and size when the user confirms the run.
export function selectedPaths(text) {
  return [...new Set(text.split(/\r?\n/).map(s => s.trim().replaceAll('\\', '/')).filter(Boolean))];
}

export function parallelFilePicker(container, { el, button, field, t, target, listFiles, signal, initial }) {
  const doc = container.ownerDocument;
  const remote = Boolean(target.host);
  const root = el('div', null, 'xtools-parallel-files');
  const bar = el('div', null, 'xtools-parallel-pathbar');
  const count = el('span');
  const browser = el('div', null, 'xtools-parallel-browser');
  const location = el('div', null, 'xtools-parallel-pathbar');
  const message = el('p');
  message.setAttribute('role', 'status');
  const list = el('div', null, 'xtools-project-file-list');
  browser.append(location, list, message);
  root.append(bar, browser);
  container.append(root);
  const input = field(root, '', null, initial, 'textarea');
  input.rows = 2;
  input.placeholder = 'src/main.ts\nREADME.md';
  input.spellcheck = false;
  input.setAttribute('aria-label', t('项目相对路径，每行一个', 'Project-relative paths, one per line'));
  const help = el('p', remote ?
    t('只处理选中的文件。每行一个相对路径，限已有的 UTF-8 文件，合计不超过 96 KiB。', 'Only selected files can change. One relative path per line. Existing UTF-8 files only, 96 KiB total.') :
    t('每行一个文件或子目录的相对路径。留空时按需复制。', 'One relative file or folder path per line. Leave empty to copy on demand.'));
  help.id = 'xtools-parallel-path-help';
  input.setAttribute('aria-describedby', help.id);
  root.append(help);
  const max = remote ? 24 : 128;
  const browse = button('', () => browser.hidden ? show('') : close());
  browse.hidden = !listFiles || !target.id;
  bar.append(count, browse);
  let pending;
  function close() {
    pending?.abort();
    pending = undefined;
    browser.hidden = true;
    list.replaceChildren();
    browse.textContent = t('浏览项目', 'Browse project');
    browse.setAttribute('aria-expanded', 'false');
  }
  function update() {
    const chosen = new Set(selectedPaths(input.value));
    count.textContent = t('已选路径 ', 'Paths ') + chosen.size + ' / ' + max;
    for (const box of list.querySelectorAll('input')) {
      box.checked = chosen.has(box.value);
      box.disabled = !box.checked && (chosen.size >= max || box.hasAttribute('data-oversize'));
    }
  }
  async function show(path) {
    pending?.abort();
    pending = new AbortController();
    const readSignal = AbortSignal.any([signal, pending.signal]);
    browser.hidden = false;
    browse.textContent = t('完成选择', 'Done');
    browse.setAttribute('aria-expanded', 'true');
    location.replaceChildren();
    if (path) location.append(button(t('上一级', 'Up'), () => show(path.split('/').slice(0, -1).join('/'))));
    location.append(el('span', path || t('项目根目录', 'Project root')));
    list.replaceChildren();
    message.textContent = t('正在读取目录…', 'Loading folder…');
    try {
      const { items, truncated } = await listFiles(target, path, readSignal);
      if (readSignal.aborted) return;
      const rows = items.filter(item => item.path.trim() === item.path).sort((a, b) =>
        a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
      const search = el('input');
      search.type = 'search';
      search.placeholder = t('筛选当前目录', 'Filter this folder');
      search.setAttribute('aria-label', search.placeholder);
      if (rows.length > 10) location.append(search);
      function render() {
        const query = search.value.trim().toLowerCase();
        const found = rows.filter(item => item.name.toLowerCase().includes(query));
        list.replaceChildren();
        for (const { name, kind, path, size } of found.slice(0, 100)) {
          if (kind === 'directory') {
            const folder = button(name, () => show(path), '');
            folder.prepend(lineIcon(doc, 'folder'));
            folder.setAttribute('aria-label', t('打开目录 ', 'Open folder ') + name);
            list.append(folder);
          } else if (kind === 'file') {
            const row = el('label', null, 'xtools-parallel-check');
            const box = el('input');
            box.type = 'checkbox';
            box.value = path;
            row.append(box, el('span', name));
            if (remote && size > 98304) {
              box.dataset.oversize = '';
              row.append(el('span', '> 96 KiB'));
            }
            box.onchange = () => {
              const next = new Set(selectedPaths(input.value));
              if (box.checked) next.add(path);
              else next.delete(path);
              input.value = [...next].join('\n');
              input.dispatchEvent(new Event('input', { bubbles: true }));
            };
            list.append(row);
          }
        }
        update();
        message.textContent = truncated || found.length > 100 ?
          t('仅显示部分条目，也可直接输入路径。', 'Partial listing. You can also enter paths below.') :
          found.length ? '' : t('没有匹配项。', 'No matching entries.');
      }
      search.oninput = render;
      render();
    } catch (error) {
      if (readSignal.aborted) return;
      message.textContent = error.message === 'feature-disabled' ?
        t('请启用「草稿浏览文件」，或直接输入路径。', 'Enable Browse files before sending or enter paths below.') :
        t('无法浏览此目录。请核对连接和权限，或在下方输入路径。',
          'Cannot list this folder. Check the connection and permissions or enter paths below.');
    }
  }
  input.oninput = update;
  close();
  update();
  return { root, input, close };
}
