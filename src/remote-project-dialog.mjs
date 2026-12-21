import { icon } from './native-ui.mjs';
import { windowsPath } from './remote-project.mjs';

const messages = {
  zh: {
    title: '新建项目', path: '远程目录路径', up: '返回上级目录', go: '打开目录', drive: '切换盘符',
    folder: '新建文件夹', name: '文件夹名称', create: '创建并进入', cancel: '取消', add: '添加项目',
    empty: '此目录中没有子文件夹', loading: '正在读取目录…', saving: '正在添加…', retry: '重试',
    'device-offline': '远程主机已离线，请在主机上线后重试。',
    'feature-disabled': '远程主机侧栏已停用，请在功能页重新启用。',
    'account-changed': '登录账号已切换，请重新选择主机。',
    'permission-denied': '没有权限访问该主机或目录，请检查远端权限。',
    'directory-missing': '远程目录不存在，请检查路径或盘符。',
    'directory-exists': '该名称已存在，请更换名称或打开已有目录。',
    'invalid-directory': '请检查远程绝对路径或文件夹名称。',
    'invalid-project': '无法确认返回的项目，请刷新主机列表后检查。',
    'project-busy': '该目录正在处理中，请稍后重试。',
    'operation-unsupported': '当前远端或 XTools 后台不支持此操作，请检查版本。',
    'remote-unavailable': '无法连接远程主机，请检查连接并重试。',
  },
  en: {
    title: 'New project', path: 'Remote directory path', up: 'Parent folder', go: 'Open folder', drive: 'Switch drive',
    folder: 'New folder', name: 'Folder name', create: 'Create and open', cancel: 'Cancel', add: 'Add project',
    empty: 'No subfolders here', loading: 'Reading folder…', saving: 'Adding…', retry: 'Retry',
    'device-offline': 'This host is offline. Retry when it comes online.',
    'feature-disabled': 'Enable the remote hosts sidebar in Features to continue.',
    'account-changed': 'The signed-in account changed. Select the host again.',
    'permission-denied': 'Permission denied. Check access to the remote host and folder.',
    'directory-missing': 'Remote folder not found. Check the path or drive.',
    'directory-exists': 'That name already exists. Open the folder or choose another name.',
    'invalid-directory': 'Check the absolute remote path or folder name.',
    'invalid-project': 'Could not confirm the project. Refresh the host list to check.',
    'project-busy': 'This folder is being processed. Try again shortly.',
    'operation-unsupported': 'Check the remote client and XTools service versions. This operation is unavailable.',
    'remote-unavailable': 'Cannot reach the remote host. Check the connection and retry.',
  },
};

export function remoteProjectDialog({ adapter, device, language, nativeUi, onClose, onAdded }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'xtools-rc-project-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'xtools-rc-project-title');
  const browser = adapter.projectBrowser(device.hostId);
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let view;
  let directory;
  let path = '';
  let folder;
  let busy;
  let failure;
  let status = device.status;
  let locale = language();
  const writing = () => busy === 'mkdir' || busy === 'add';

  function dispose() {
    if (signal.aborted) return;
    lifetime.abort();
    dialog.close();
    view?.dispose();
    dialog.remove();
    onClose();
  }
  function cancel() { if (!writing()) dispose(); }
  function update() { if (!signal.aborted) view?.update(); }

  async function run(action, task) {
    if (busy || signal.aborted) return;
    busy = action;
    failure = undefined;
    update();
    try { await task(); }
    catch (error) { failure = error.message; }
    finally {
      busy = undefined;
      update();
    }
  }

  async function navigate(target) {
    folder = undefined;
    path = target ?? '';
    directory = undefined;
    busy = 'browse';
    update();
    directory = await browser.browse(target, signal);
    path = directory.path;
    const list = dialog.querySelector('.xtools-rc-folders');
    if (list) list.scrollTop = 0;
  }
  function browse(target) {
    const input = /^[a-z]:$/i.test(target) ? target + '/' : target;
    return run('browse', () => navigate(input));
  }
  function create() {
    if (!folder?.trim()) return;
    void run('mkdir', async () => navigate(await browser.mkdir(directory.path, folder.trim(), signal)));
  }
  function add() {
    if (!directory || directory.path !== path || folder !== undefined) return;
    void run('add', async () => {
      const id = await browser.add(path, signal);
      if (signal.aborted) return;
      dispose();
      onAdded(id);
    });
  }

  function render(api) {
    const t = messages[locale] ?? messages.en;
    const h = api.vnode;
    const editing = folder !== undefined;
    const online = status === 'online';
    const blocked = Boolean(busy) || !online;
    const ready = directory && directory.path === path;
    const problem = online ? failure : status === 'offline' ? 'device-offline' : 'remote-unavailable';
    const button = (text, onClick, disabled, variant = 'secondary', props = {}) =>
      h(api.Button, { type: 'button', size: 'sm', variant, onClick, disabled, ...props }, { default: () => text });
    const action = (name, label, onClick, disabled) => h(api.IconButton ?? api.Button, {
      type: 'button', variant: 'ghost', size: 'sm', label, title: label, 'aria-label': label, onClick, disabled,
    }, { default: () => icon(api, name, 'md') ?? label });
    const field = (label, value, change, enter, props) => h(api.Input, {
      size: 'sm', 'aria-label': label, placeholder: label, modelValue: value, readonly: blocked,
      autocomplete: 'off', spellcheck: false, 'onUpdate:modelValue': (v) => { change(v); failure = undefined; update(); },
      onKeydown(event) {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!blocked) enter();
      }, ...props,
    });
    const openPath = () => browse(path || undefined);
    const windows = windowsPath(directory?.path ?? path) || /^win/i.test(device.platform);
    const retry = () => run('browse', async () => {
      await adapter.refresh(true);
      if (!signal.aborted) await navigate(path || undefined);
    });
    return [
      h('header', null, [
        h('h2', { id: 'xtools-rc-project-title', title: device.name }, t.title + ' · ' + device.name),
        action('close', t.cancel, cancel, writing()),
      ]),
      h('div', { class: 'xtools-rc-browse' }, [
        action('arrow-up', t.up, () => browse(directory.parent), blocked || !directory?.parent || editing),
        windows ? h('select', {
          'aria-label': t.drive, title: t.drive, disabled: blocked || editing, value: '',
          onChange(event) { const drive = event.target.value; event.target.value = ''; void browse(drive); },
        }, [
          h('option', { value: '', disabled: true }, windowsPath(path) ? path.slice(0, 2) : t.drive),
          ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => h('option', { value: letter + ':' }, letter + ':\\')),
        ]) : null,
        field(t.path, path, (v) => { path = v; }, openPath, { autofocus: true, readonly: blocked || editing,
          onFocus: (event) => event.target.select() }),
        action('arrow-right', t.go, openPath, blocked || editing || !path),
        button(t.folder, () => { folder = ''; failure = undefined; update(); }, blocked || editing || !ready,
          'secondary', { icon: 'folder-plus', 'aria-expanded': editing }),
      ]),
      editing ? h('div', { class: 'xtools-rc-browse', key: 'folder' }, [
        field(t.name, folder, (v) => { folder = v; }, create, { onVnodeMounted: ({ el }) => el.focus() }),
        button(t.cancel, () => { folder = undefined; failure = undefined; update(); }, writing()),
        button(t.create, create, blocked || !folder.trim(), 'primary'),
      ]) : null,
      problem ? h('div', { class: 'xtools-rc-project-error', role: 'alert' }, [
        h('span', null, t[problem] ?? t['remote-unavailable']),
        !online || !directory || problem === 'remote-unavailable' ? button(t.retry, retry, Boolean(busy)) : null,
      ]) : null,
      h('div', { class: 'xtools-rc-folders', 'aria-busy': busy === 'browse', role: 'group', 'aria-label': path || t.path },
        busy === 'browse' || (directory && !directory.entries.length)
          ? [h('p', { role: 'status' }, busy === 'browse' ? t.loading : t.empty)]
          : directory?.entries.map((item) => h(api.MenuItem ?? api.Button, {
            key: item.path, variant: 'ghost', role: 'button', title: item.path, disabled: blocked || editing,
            onClick: () => browse(item.path),
          }, { default: () => [icon(api, 'folder-closed'), h('span', null, item.name)] }))),
      h('footer', null, [
        button(t.cancel, cancel, writing()),
        button(ready ? busy === 'add' ? t.saving : t.add : t.go, ready ? add : openPath,
          blocked || editing || !path, 'primary'),
      ]),
    ];
  }
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (writing()) return;
    if (folder !== undefined) { folder = undefined; failure = undefined; update(); }
    else dispose();
  });
  document.body.append(dialog);
  view = nativeUi.mount(dialog, render);
  if (!view) { dispose(); return; }
  dialog.showModal();
  void browse();
  return { dispose, sync(devices) {
    const owner = devices.find((item) => item.selected && item.hostId === device.hostId);
    if (!owner) return dispose();
    if (status !== owner.status || locale !== language()) {
      const reconnected = status !== 'online' && owner.status === 'online';
      status = owner.status;
      locale = language();
      if (reconnected && !busy && !directory) void browse(path || undefined);
      update();
    }
  } };
}
