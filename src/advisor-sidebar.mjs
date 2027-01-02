import { lineIcon as glyph, nativeInstances } from './native-ui.mjs';
import { ui, button } from './advisor-ui.mjs';

// PanelTabs only accepts built-in tab types. Share one slot and preserve the
// original native selection and visibility when switching between tools.
const occupants = new WeakMap();
export function advisorSidebar(window, app, scope, { open, close, schedule }) {
  return toolSidebar(window, app, scope, { tool: 'advisor', open, close, schedule });
}
export function toolSidebar(window, app, scope, { tool, open, close, schedule }) {
  const doc = window.document;
  const attr = 'data-xtools-' + tool;
  const pane = ui(doc, 'section', '', 'xtools-' + tool + '-sidebar');
  if (tool === 'advisor') pane.classList.add('xtools-prompt-dialog', 'xtools-advisor-dialog');
  pane.id = 'xtools-' + tool + '-sidebar';
  pane.setAttribute('aria-labelledby', 'xtools-' + tool + '-title');
  const toggle = button(doc, '', () => selected ? close() : open());
  toggle.className = 'xtools-icon-button xtools-' + tool + '-toggle';
  toggle.append(glyph(doc, tool));
  toggle.setAttribute('aria-controls', pane.id);
  toggle.setAttribute('aria-pressed', 'false');
  let host;
  let selected;
  const visibility = new window.MutationObserver(scope.guard(schedule));
  function find() {
    const shell = app.querySelector('.global-preview:not(.mobile) > .pt-shell');
    if (!shell) return;
    const instance = host?.shell === shell && !host.instance.isUnmounted
      ? host.instance : nativeInstances(app, 'PanelTabs', shell).next().value;
    const panel = instance?.props?.panel;
    const tail = shell.querySelector('.ptb-tail');
    if (!tail || !shell.querySelector(':scope > .pt-body') || typeof panel?.showPanel !== 'function' ||
        typeof panel.hidePanel !== 'function' || typeof panel.panelVisible?.value !== 'boolean' ||
        !panel.activeTabId || !Array.isArray(panel.panelTabs?.value)) return;
    // A native browser view can draw above the renderer even if its DOM is hidden.
    if (panel.activeTab?.value?.type === 'browser') return;
    if (host?.instance === instance && host.panel === panel && host.tail === tail) return host;
    return { shell, tail, instance, panel };
  }
  function current() {
    return selected && host.shell.isConnected && !host.instance.isUnmounted && host.panel.panelVisible.value &&
      host.panel.activeTabId.value === selected.id && host.panel.activeTab?.value?.payload === selected.payload;
  }
  function release(restore = true) {
    if (!selected) return;
    const hide = restore && current() && selected.opened;
    selected = undefined;
    visibility.disconnect();
    occupants.delete(host.shell);
    host.shell.removeAttribute(attr);
    pane.remove();
    toggle.setAttribute('aria-pressed', 'false');
    if (hide) host.panel.hidePanel();
  }
  function sync(enabled, title) {
    const next = enabled ? find() : undefined;
    if (selected && (host !== next || !current() || pane.parentNode !== host.shell)) {
      release(false);
      close();
    }
    host = next;
    if (!host) { toggle.remove(); return; }
    toggle.title = title;
    toggle.setAttribute('aria-label', title);
    if (toggle.parentNode !== host.tail) host.tail.prepend(toggle);
  }
  function reveal(automatic) {
    if (selected) return true;
    if (!host?.shell.isConnected || host.shell.closest('[data-xtools-workspace-active]')) return false;
    const { panel, shell } = host;
    const previous = occupants.get(shell);
    if (panel.activeTab?.value?.type === 'browser' ||
        (automatic && (previous || (panel.panelVisible.value && panel.panelTabs.value.length) ||
          doc.querySelector('dialog:modal')))) return false;
    const opened = !panel.panelVisible.value || Boolean(previous?.restoreHidden());
    previous?.dismiss();
    if (!panel.panelVisible.value) panel.showPanel();
    if (!panel.panelVisible.value) return false;
    selected = { id: panel.activeTabId.value, payload: panel.activeTab?.value?.payload, opened };
    occupants.set(shell, {
      restoreHidden: () => current() && selected.opened,
      dismiss() { release(false); close(); },
    });
    shell.setAttribute(attr, '');
    shell.append(pane);
    toggle.setAttribute('aria-pressed', 'true');
    visibility.observe(shell.parentElement, { attributes: true, attributeFilter: ['class', 'aria-hidden'] });
    visibility.observe(shell, { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    return true;
  }
  // Clicking the already active native tab need not change its selection.
  scope.listen(app, 'click', event => {
    if (!selected || !host.shell.contains(event.target) || !event.target.closest('.ptb-tab-main')) return;
    release(false);
    close();
  }, true);
  scope.listen(pane, 'keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || event.target.closest('select')) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  scope.own(() => { release(); toggle.remove(); });
  return { pane, sync, reveal, release, get active() { return Boolean(selected); }, get available() { return Boolean(host); } };
}

// The prompt bar belongs to the main chat only. Side chat composers have a
// separate model and must never start another review of their parent.
