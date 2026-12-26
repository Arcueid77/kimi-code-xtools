import { lineIcon as glyph, nativeInstances } from './native-ui.mjs';
import { ui, button } from './advisor-ui.mjs';

// PanelTabs only accepts built-in tab types. Use its visibility and resize
// controls, leaving its tab list, selection and mounted contents intact.
export function advisorSidebar(window, app, scope, { open, close, schedule }) {
  const doc = window.document;
  const pane = ui(doc, 'section', '', 'xtools-prompt-dialog xtools-advisor-dialog xtools-advisor-sidebar');
  pane.id = 'xtools-advisor-sidebar';
  pane.setAttribute('aria-labelledby', 'xtools-advisor-title');
  const toggle = button(doc, '', () => selected ? close() : open());
  toggle.className = 'xtools-icon-button xtools-advisor-toggle';
  toggle.append(glyph(doc, 'advisor'));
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
    delete host.shell.dataset.xtoolsAdvisor;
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
    const opened = !panel.panelVisible.value;
    if (automatic && ((!opened && panel.panelTabs.value.length) || doc.querySelector('dialog:modal'))) return false;
    if (opened) panel.showPanel();
    if (!panel.panelVisible.value) return false;
    selected = { id: panel.activeTabId.value, payload: panel.activeTab?.value?.payload, opened };
    shell.dataset.xtoolsAdvisor = '';
    shell.append(pane);
    toggle.setAttribute('aria-pressed', 'true');
    visibility.observe(shell.parentElement, { attributes: true, attributeFilter: ['class', 'aria-hidden'] });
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
