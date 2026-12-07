import { nativeInstances } from './native-ui.mjs';
import { remoteHostOrigin } from './remote-identity.mjs';

const sshSettings = 'data-xtools-native-ssh';
const editorPanel = '.we-panel';

function bindCreateChoices(dialog) {
  const { props, proxy } = dialog;
  let original;
  let filtered;
  function restore() {
    if (filtered && props.hosts === filtered) props.hosts = original;
    filtered = undefined;
  }

  function update() {
    if (props.mode !== 'create') { restore(); return; }
    const hosts = props.hosts;
    if (!Array.isArray(hosts) || hosts === filtered) return;
    const nativeHosts = hosts.filter((host) => !remoteHostOrigin(host.id));
    if (nativeHosts.length === hosts.length) return;
    original = hosts;
    filtered = nativeHosts;
    props.hosts = filtered;
  }

  const unwatch = proxy?.$watch?.(() => [props.mode, props.hosts], update);
  update();
  return () => { unwatch?.(); restore(); };
}

export function installNativeWorkspaceHosts(window, app, { scope, getWorkspaces }) {
  const { document } = window;
  document.documentElement.setAttribute(sshSettings, '');
  let workspaces;
  let restoreDefault;
  let dialog;
  let restoreChoices;

  function updateDialog() {
    const next = document.querySelector(editorPanel) ? nativeInstances(app, 'WorkspaceEditDialog').next().value : undefined;
    if (next === dialog) return;
    restoreChoices?.();
    dialog = next;
    restoreChoices = dialog && bindCreateChoices(dialog);
  }

  scope.observe(window.MutationObserver, document.body, { childList: true, subtree: true }, (records) => {
    if (records.some(({ addedNodes, removedNodes }) => [...addedNodes, ...removedNodes].some((node) =>
      node.matches?.(editorPanel) || node.querySelector?.(editorPanel)))) updateDialog();
  });
  updateDialog();

  scope.own(() => {
    document.documentElement.removeAttribute(sshSettings);
    restoreChoices?.();
    restoreDefault?.();
  });

  return function updateDefault() {
    const next = getWorkspaces();
    if (next === workspaces) return;
    restoreDefault?.();
    restoreDefault = undefined;
    workspaces = next;
    const original = next?.defaultCreateHostId;
    if (typeof original !== 'function') return;
    // Keep the merged host inventory for remote sessions, while limiting project creation to writable hosts.
    function defaultCreateHostId(...args) {
      const id = original.apply(this, args);
      return remoteHostOrigin(id) ? undefined : id;
    }
    next.defaultCreateHostId = defaultCreateHostId;
    restoreDefault = () => {
      if (next.defaultCreateHostId === defaultCreateHostId) next.defaultCreateHostId = original;
    };
  };
}
