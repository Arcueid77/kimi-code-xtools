import { lineIcon as glyph } from './native-ui.mjs';
import { ui, button, copy } from './advisor-ui.mjs';
import { advisorModelChoices, renderForm } from './advisor-settings.mjs';
import { advisorSidebar } from './advisor-sidebar.mjs';
import { createAdvisorRecords, labelKey } from './advisor-records.mjs';
import { advisorSettings, trackAdvisorPrompts } from './advisor.mjs';
import { createAdvisorSessions } from './advisor-sessions.mjs';
import { createAdvisorInstructions } from './advisor-instructions.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';
import { insertPlainText } from './editor-flow.mjs';

export { advisorModelChoices };

export function mountAdvisors(window, app, { scope, language, context, hostTarget, modelStore, nativeUi, patches, origin, portable, local, remote, schedule, onTracking }) {
  const doc = window.document;
  const settings = advisorSettings(window.localStorage, portable);
  const guides = createAdvisorInstructions({ storage: window.localStorage, legacyStorage: window.sessionStorage, key: settings.instructionsKey,
    copy, language, changed: schedule, resolve(session) {
      const target = hostTarget(remoteIdOrigin(session)?.host, session);
      if (target && settings.read(target.key, target.defaults).mode === 'smart') return target;
    } });
  const dialog = ui(doc, 'dialog', '', 'xtools-prompt-dialog xtools-advisor-dialog');
  dialog.id = 'xtools-advisor-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'xtools-advisor-title');
  scope.mount(doc.body, dialog);
  const header = ui(doc, 'header');
  const title = ui(doc, 'h2');
  title.id = 'xtools-advisor-title';
  const meta = ui(doc, 'span', '', 'xtools-advisor-host');
  const actions = ui(doc, 'div', '', 'xtools-workflow-actions');
  const badge = glyph(doc, 'advisor');
  const dismiss = button(doc, '', close);
  dismiss.append(glyph(doc, 'close'));
  dismiss.className = 'xtools-icon-button';
  const notice = ui(doc, 'p', '', 'xtools-advisor-notice');
  notice.setAttribute('role', 'status');
  const content = ui(doc, 'div');
  const records = ui(doc, 'div', '', 'xtools-advisor-records');
  const subtitle = ui(doc, 'div', '', 'xtools-advisor-models');
  const entry = ui(doc, 'button', '', 'xtools-advisor-trigger');
  entry.type = 'button';
  entry.setAttribute('aria-haspopup', 'dialog');
  entry.setAttribute('aria-controls', dialog.id);
  entry.setAttribute('aria-expanded', 'false');
  entry.append(glyph(doc, 'advisor'), ui(doc, 'span'));
  const strip = ui(doc, 'div', '', 'xtools-advisor-strip');
  strip.setAttribute('aria-live', 'polite');
  const guide = ui(doc, 'div', '', 'xtools-advisor-strip xtools-advisor-guide');
  guide.setAttribute('aria-live', 'polite');
  let guideKey;
  const ask = ui(doc, 'textarea');
  ask.rows = 2; ask.maxLength = 2000;
  const sidebar = advisorSidebar(window, app, scope, { open: () => show('results', true), close, schedule });
  const presented = new WeakSet();
  const consult = button(doc, '', () => {
    const question = ask.value.trim();
    if (!bound?.valid() || !bound.settings.primary) return;
    note = undefined;
    void bound.engine.consult('manual', question);
  }, true);
  const stop = button(doc, '', () => bound?.engine.cancel());
  const sessions = createAdvisorSessions({ storage: window.sessionStorage, settings, hostTarget, guides,
    local, remote, language, changed() {
      if (!bound?.settings.primary) updateTracking();
      schedule();
    } });
  let bound;
  let stopTracking;
  let stripKey;
  let panel;
  let note;
  let loading;
  let locale;
  let fromComposer = false;
  let formId = 0;
  const tr = () => copy[language()];
  const sourceLabel = (profile, t) => profile.source === 'inherited' && !profile.hasDefault ? t.noDefault : t[profile.source];
  const waiting = () => bound?.settings.mode === 'smart' ? tr().waiting : tr().watching;
  const mainEditor = () => entry.closest('.composer')?.querySelector('.ProseMirror[contenteditable="true"]');
  const errorLabel = key => key === 'timeout' ? tr().timeoutError : tr()[key] ?? tr().unavailable;
  const { renderRecords, retryButton, reset } = createAdvisorRecords(window, records, {
    tr, errorLabel, current: engine => bound?.engine === engine && bound.valid(),
    notify: value => { note = value; }, schedule, sidebar,
  });

  function close() {
    const restoreFocus = sidebar.pane.contains(doc.activeElement);
    sidebar.release();
    if (dialog.open) dialog.close();
    entry.setAttribute('aria-expanded', 'false');
    fromComposer = false;
    loading?.abort();
    formId++;
    ask.value = '';
    records.replaceChildren();
    content.replaceChildren();
    reset();
    panel = note = undefined;
    if (restoreFocus && entry.isConnected) entry.focus({ preventScroll: true });
  }
  dialog.oncancel = e => { e.preventDefault(); close(); };
  function positionDialog() {
    if (!dialog.open) return;
    // Keep the near edge fixed as the form grows. The Features page has no
    // composer anchor, so it uses the normal centered dialog.
    if (!fromComposer || !entry.isConnected) {
      delete dialog.dataset.side;
      return;
    }
    const rect = entry.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    if (!rect.width || Math.max(rect.top, below) < 300) {
      delete dialog.dataset.side;
      return;
    }
    const above = rect.top >= below;
    dialog.dataset.side = above ? 'above' : 'below';
    const left = Math.min(rect.right, window.innerWidth - 8) - dialog.offsetWidth;
    dialog.style.setProperty('--advisor-left', Math.max(8, left) + 'px');
    dialog.style.setProperty('--advisor-offset', (above ? window.innerHeight - rect.top : rect.bottom) + 8 + 'px');
    dialog.style.setProperty('--advisor-room', Math.max(rect.top, below) - 16 + 'px');
  }
  scope.listen(window, 'resize', positionDialog);
  function beginCreation(host) {
    const owner = hostTarget(host);
    if (!owner || !settings.read(owner.defaults).autoInstructions) return;
    return session => {
      if (scope.signal.aborted) return;
      const target = hostTarget(host, session);
      if (target?.defaults === owner.defaults && settings.read(target.defaults).autoInstructions &&
          settings.read(target.key, target.defaults).autoInstructions) guides.arm(target);
    };
  }
  function current(session) {
    if (scope.signal.aborted) return;
    const target = context();
    if (!target || target.offline || target.session !== session) return;
    const options = settings.read(target.key, target.defaults);
    if (!options.primary) return;
    if (bound?.target.key !== target.key) bind(target);
    const slot = bound;
    if (!slot || slot.target.key !== target.key) return;
    const owner = { target, options, checking: slot.checking, slot,
      refresh: () => !scope.signal.aborted && slot.active() && slot.matches() ? owner : undefined };
    return owner;
  }
  // A visible picker alone must not inspect the user's outgoing prompts.
  function updateTracking() {
    const enabled = !scope.signal.aborted && (Boolean(bound?.settings.primary) || sessions.listening || settings.hasInstructions());
    if (enabled === Boolean(stopTracking)) return;
    if (enabled) {
      stopTracking = trackAdvisorPrompts(patches, origin, (session, prompt, response, owner) => {
        if (scope.signal.aborted || owner?.target.session !== session || !owner.slot.active()) return;
        return owner.slot.engine.submitted(prompt, response);
      }, {
        beginCreation, active: current,
        prepare({ target, options }, prompt, body) {
          if (options.mode !== 'smart') return;
          // A prompt can precede the next paint, especially when changing chats.
          if (options.autoInstructions) guides.arm(target, 'next');
          return guides.prepare(target, prompt, body, options.autoInstructions);
        },
      });
    } else {
      stopTracking();
      stopTracking = undefined;
    }
    onTracking?.(enabled);
  }
  function detach() {
    close();
    sidebar.sync(false);
    bound = undefined;
    updateTracking();
    stripKey = guideKey = undefined;
    strip.remove();
    guide.remove();
    entry.remove();
  }
  function select(target) {
    const slot = sessions.acquire(target);
    if (slot) {
      slot.target = target;
      slot.profile = settings.resolve(target.key, target.defaults);
      slot.valid = () => !scope.signal.aborted && bound === slot && slot.active() && context()?.key === target.key;
    }
    return slot;
  }
  function bind(target) {
    detach();
    if (!target) return;
    const { session } = target;
    const slot = select(target);
    if (!slot) return;
    bound = slot;
    const { settings: options, kap } = slot;
    sessions.trim(slot);
    if (options.mode === 'smart' && !target.offline) {
      if (options.autoInstructions) guides.arm(target, 'next');
      if (!slot.checking && session && guides.pending(target) !== 'first' &&
          ['active', 'pending', 'queued', 'uncertain'].includes(guides.status(target))) {
        slot.read = new AbortController();
        const signal = AbortSignal.any([slot.read.signal, AbortSignal.timeout(1500)]);
        const noticeId = slot.engine.noticeId;
        let turns;
        slot.checking = guides.check(target, async () => {
          turns = await kap.recent(signal);
          if (!signal.aborted && slot.active()) return turns;
        }).finally(() => {
          slot.checking = undefined;
          // A history read started before a review must not invalidate its result.
          if (!signal.aborted && slot.active() && slot.engine.noticeId === noticeId && Array.isArray(turns)) slot.engine.inspect(turns);
          if (slot.active()) schedule();
        });
      }
    }
    updateTracking();
  }
  function save(value, remember, withInstructions = false, approved = false) {
    if (!bound?.valid()) return;
    const { target, choices, profile, settings: previous } = bound;
    try {
      if (JSON.stringify(settings.resolve(target.key, target.defaults)) !== JSON.stringify(profile)) {
        sessions.sync();
        bind(target);
        schedule();
        return;
      }
      settings.write(target.key, value, remember ? target.defaults : undefined, approved);
      sessions.sync();
      bound = select(target);
      bound.choices = choices;
      if (bound.settings.autoInstructions && !previous.autoInstructions) guides.arm(target, 'next', true);
      updateTracking();
      if (withInstructions && bound.settings.autoInstructions && guides.status(target) !== 'active') insert();
      else {
        const editor = fromComposer && mainEditor();
        close();
        if (editor) editor.focus({ preventScroll: true });
      }
    } catch { note = 'storage'; }
    schedule();
  }
  async function configure() {
    const current = bound;
    if (!current?.valid()) return;
    const seq = ++formId;
    const { target, profile, kap } = current;
    const options = profile.settings;
    const t = tr();
    const valid = () => current.valid() && seq === formId;
    const apply = (...args) => {
      if (!valid() || content.querySelector('[data-confirm]')) return;
      if (!target.session && args[0] === undefined && profile.hasDefault) return confirmClear();
      save(...args);
    };
    const source = ui(doc, 'div', '', 'xtools-advisor-source');
    source.dataset.source = profile.source;
    const label = ui(doc, 'span', sourceLabel(profile, t));
    if (target.session) label.prepend(glyph(doc, profile.source === 'inherited' ? 'link' : 'edit'));
    source.append(label);
    if (!target.session) source.append(ui(doc, 'small', t.defaults));
    if (profile.source === 'sessionOnly') source.append(button(doc, t.inherit, () => apply(undefined)));
    const clear = button(doc, '', confirmClear);
    clear.classList.add('xtools-advisor-clear');
    clear.append(glyph(doc, 'trash'), ui(doc, 'span', t.clear));
    clear.title = t.clear;
    clear.setAttribute('aria-label', t.clear);
    if (profile.hasDefault && target.session) source.append(clear);
    function confirmClear() {
      if (!valid() || !clear.isConnected) return;
      const area = clear.parentElement;
      const previous = doc.activeElement;
      const message = ui(doc, 'p', t.clearHint);
      message.setAttribute('role', 'alert');
      const cancel = button(doc, t.keep, () => {
        area.replaceChildren(...items);
        area.removeAttribute('data-confirm');
        area.onkeydown = null;
        if (previous?.isConnected) previous.focus();
      });
      const confirm = button(doc, t.confirmClear, () => {
        if (!valid()) return;
        try { settings.write(target.defaults, undefined); sessions.sync(); detach(); schedule(); } catch { note = 'storage'; schedule(); }
      });
      confirm.classList.add('xtools-danger');
      const items = [...area.children];
      area.dataset.confirm = '';
      // Keep the destructive action away from a double click on the clear icon.
      area.replaceChildren(message, confirm, cancel);
      area.onkeydown = event => {
        if (event.key !== 'Escape' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancel.click();
      };
      cancel.focus();
    }
    loading?.abort();
    loading = new AbortController();
    const signal = loading.signal;
    content.replaceChildren(source, ui(doc, 'p', t.loading));
    try {
      const models = await kap.catalog(signal);
      if (!valid()) return;
      content.replaceChildren(source);
      if (models.length || options.primary) {
        const choices = advisorModelChoices(models, modelStore?.(), target.host);
        current.choices = choices;
        current.unavailable = [options.primary, options.second].some(recipient => recipient &&
          !models.some(m => m.id === recipient.id && m.provider === recipient.provider &&
            (!recipient.effort || m.efforts.includes(recipient.effort))));
        const canInsert = fromComposer && Boolean(mainEditor());
        const clearDefault = !target.session && profile.hasDefault ? clear : undefined;
        const model = renderForm(window, content, target, { ...profile, models, choices, canInsert, nativeUi, signal, clearDefault }, t, apply);
        schedule();
        if (doc.activeElement === dismiss || doc.activeElement === dialog) model.focus({ preventScroll: true });
      } else content.append(ui(doc, 'p', t.catalog));
    } catch (error) {
      if (!valid()) return;
      content.replaceChildren(source, ui(doc, 'p', errorLabel(error?.reviewCode)), button(doc, t.retry, configure));
    }
    if (profile.hasDefault && !target.session && !content.querySelector('form')) source.append(clear);
    const foot = ui(doc, 'div', '', 'xtools-workflow-actions');
    if (options.primary && (current.unavailable || !content.querySelector('form'))) {
      if (profile.authorized) foot.append(button(doc, target.session ? t.revokeSession : t.revokeHost, () => apply(options)));
      if (target.session) foot.append(button(doc, t.disable, () => apply(null)));
    }
    if (foot.childElementCount) content.append(foot);
  }
  function insert() {
    if (!bound?.valid()) return;
    const editor = mainEditor();
    const text = tr().ask;
    close();
    if (editor?.isConnected && bound?.valid()) {
      editor.focus({ preventScroll: true });
      if (Object.values(copy).some(locale => editor.textContent.includes(locale.ask))) return;
      const range = doc.createRange();
      range.selectNodeContents(editor); range.collapse(false);
      const selection = doc.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      if (insertPlainText(editor, (editor.textContent.trim() ? '\n' : '') + text)) {
        // A user may edit or remove the visible instructions before sending.
        if (guides.status(bound.target) !== 'active') guides.manual(bound.target);
        return;
      }
    }
    show('results');
    notice.after(ui(doc, 'p', text, 'xtools-advisor-text'));
  }
  function show(tab, anchor = fromComposer, automatic = false) {
    if (!bound?.valid()) return;
    const t = tr();
    const { target, settings: values, engine } = bound;
    const next = values.primary && target.session ? tab ?? (bound.unavailable ? 'config' : 'results') : 'config';
    const docked = anchor && (sidebar.active || next === 'results' && sidebar.reveal(automatic));
    if (automatic && !docked) return;
    if (docked && dialog.open) dialog.close();
    if (!docked) sidebar.release();
    const surface = docked ? sidebar.pane : dialog;
    loading?.abort();
    locale = language();
    reset();
    note = undefined;
    panel = next;
    fromComposer = anchor;
    surface.lang = locale;
    surface.dataset.panel = panel;
    surface.toggleAttribute('data-defaults', !target.session);
    title.textContent = panel === 'config' ? t.settingsTitle : t.title;
    dismiss.setAttribute('aria-label', t.close);
    dismiss.title = t.close;
    meta.textContent = target.name || t.local;
    meta.title = [meta.textContent, t.execution + ' · ' + (context().model || t.native)].join(' / ');
    header.replaceChildren(badge, title, meta, actions, dismiss);
    actions.replaceChildren();
    if (values.primary && target.session) {
      const switchView = button(doc, '', () => show(panel === 'config' ? 'results' : 'config'));
      switchView.title = panel === 'config' ? t.history : t.config;
      switchView.setAttribute('aria-label', switchView.title);
      switchView.append(glyph(doc, panel === 'config' ? 'history' : 'adjust'), ui(doc, 'span', switchView.title));
      actions.append(switchView);
    }
    content.replaceChildren();
    if (panel === 'config') void configure();
    else {
      const names = [values.primary, values.second].filter(Boolean);
      const choices = bound.choices ?? advisorModelChoices(names, modelStore?.(), target.host);
      const label = ui(doc, 'span', names.map(model => {
        const choice = choices.get(model.id);
        return choice?.provider === model.provider ? choice.text : model.id + ' · ' + model.provider;
      }).join(' + '));
      label.title = names.map(model => model.provider + ' · ' + model.id).join('\n');
      subtitle.replaceChildren(glyph(doc, 'model'), label, glyph(doc, 'time'), t[values.mode]);
      ask.placeholder = t.question;
      ask.setAttribute('aria-label', t.question);
      consult.textContent = t.consult;
      consult.append(glyph(doc, 'send'));
      stop.textContent = t.cancel;
      const input = ui(doc, 'div', '', 'xtools-advisor-input');
      const controls = ui(doc, 'div', '', 'xtools-workflow-actions');
      if (values.mode === 'smart') {
        const add = button(doc, t.insert, insert);
        add.prepend(glyph(doc, 'insert'));
        add.title = t.instruction;
        add.disabled = !entry.isConnected || !entry.getClientRects().length;
        controls.append(add);
      }
      controls.append(stop, consult);
      input.append(ask, controls);
      if (docked) content.append(subtitle, records, input);
      else content.append(subtitle, input, records);
    }
    surface.replaceChildren(header, notice, content);
    renderStatus(engine);
    if (!docked && !dialog.open) dialog.showModal();
    entry.setAttribute('aria-expanded', String(fromComposer));
    positionDialog();
    surface.scrollTop = 0;
    if (panel === 'results' && !engine.busy && !automatic) ask.focus({ preventScroll: true });
  }
  function advisorState() {
    if (!bound) return 'unavailable';
    if (!bound.settings.primary) return bound.profile.revoked ? 'revoked' : bound.profile.settings.primary ? 'needsConsent' : 'off';
    if (bound.engine.busy) return 'consulting';
    if (bound.target.offline) return 'unavailable';
    if (bound.unavailable) return 'changed';
    if (bound.settings.mode !== 'smart') return 'configured';
    if (bound.checking) return 'checking';
    return guides.status(bound.target);
  }
  function stateLabel(state, t) {
    if (state === 'configured') return t[bound.settings.mode];
    if (state === 'consulting') return t.running;
    if (state === 'skipped') return t.omitted;
    if (state === 'sending') return t.sendingGuide;
    return t[state];
  }
  function renderStatus(engine) {
    const t = tr();
    const time = engine.busy ? ' · ' + Math.floor((Date.now() - engine.started) / 1000) + ' ' + t.elapsed : '';
    const sending = engine.history.some(row => row.sending);
    const status = sending ? 'sending' : engine.busy ? 'running' : note ?? engine.notice ?? (engine.pending && 'handoff');
    const spent = engine.spent;
    const smart = panel === 'results' && bound.settings.mode === 'smart';
    const pending = engine.history.some(row => row.state === 'running');
    const usage = pending ? t.pendingUsage : spent?.unknown ? t.usage : spent?.tokens.toLocaleString() + ' Token';
    const message = [status ? errorLabel(status) + time : smart ? stateLabel(advisorState(), t) : engine.watching && waiting(), panel === 'results' && spent &&
      t.used + ' ' + spent.calls + '/' + bound.settings.calls + ' · ' + usage].filter(Boolean).join('   /   ');
    if (notice.textContent !== message) notice.textContent = message;
    if (panel === 'results') {
      consult.disabled = engine.busy || Boolean(bound.unavailable || bound.target.offline);
      consult.hidden = engine.busy;
      stop.hidden = !engine.busy && !engine.watching;
      stop.textContent = engine.busy ? t.cancel : t.stopWatching;
      renderRecords(engine);
    }
  }
  entry.onclick = () => sidebar.active ? close() : show(undefined, true);
  const resize = window.ResizeObserver && new window.ResizeObserver(([size]) => {
    entry.dataset.compact = String(size.contentRect.width < 600);
    if (fromComposer) positionDialog();
  });
  let observed;
  scope.own(() => resize?.disconnect());
  scope.listen(window, 'storage', event => {
    if (event.key === settings.instructionsKey) guides.sync();
    if (event.key === null || event.key === settings.key) { sessions.sync(); detach(); schedule(); }
  });
  scope.listen(window, 'online', () => sessions.wake());
  scope.listen(doc, 'visibilitychange', () => { if (!doc.hidden) sessions.wake(); });
  scope.listen(window, 'pagehide', () => sessions.dispose(true), { capture: true });
  scope.interval(window, sessions.restore, 2500);
  scope.interval(window, () => { if (bound?.engine.busy && panel) renderStatus(bound.engine); }, 250);
  scope.own(() => { detach(); sessions.dispose(); });

  function paintGuide(composer, target, config, t) {
    const state = advisorState();
    const pending = config?.autoInstructions && composer &&
      (guides.pending(target) || (state === 'uncertain' && 'uncertain'));
    if (!pending) {
      guideKey = undefined;
      guide.remove();
      return;
    }
    const key = JSON.stringify([target.key, pending, language()]);
    if (guideKey !== key) {
      guideKey = key;
      const details = ui(doc, 'details');
      const summary = ui(doc, 'summary', pending === 'restore' ? t.restoreGuide : pending === 'retry' ? t.retryGuide : t[pending]);
      summary.title = t.preview;
      details.append(summary, ui(doc, 'p', t.ask));
      const omit = button(doc, '', () => {
        if (bound?.valid() && bound.target.key === target.key) {
          guides.cancel(target);
          mainEditor()?.focus({ preventScroll: true });
        }
      });
      omit.className = 'xtools-icon-button';
      omit.append(glyph(doc, 'close'));
      omit.title = t.omit;
      omit.setAttribute('aria-label', t.omit);
      guide.replaceChildren(details, omit);
      if (pending === 'uncertain') {
        const retry = button(doc, t.resend, () => {
          if (bound?.valid() && bound.target.key === target.key) guides.arm(target, 'retry');
        });
        guide.insertBefore(retry, omit);
      }
    }
    if (guide.parentNode !== composer) composer.prepend(guide);
  }

  function paint() {
    const target = context();
    if (target?.key !== bound?.target.key || target?.offline !== bound?.target.offline) bind(target);
    const { engine, settings: config } = bound ?? {};
    const t = tr();
    const toolbar = [...app.querySelectorAll('.composer .toolbar-right')].find(x => !x.closest('.sc-composer'));
    // Desktop can render Send before it adds the model picker.
    const picker = toolbar?.querySelector('button.model-pill');
    const anchor = picker ?? toolbar?.querySelector('button.stop, button.send');
    const slot = anchor && [...toolbar.children].find(el => el.contains(anchor));
    if (!slot) entry.remove();
    else if (picker) {
      if (slot.nextElementSibling !== entry) slot.after(entry);
    } else if (slot.previousElementSibling !== entry) slot.before(entry);
    const state = advisorState();
    const status = [bound && sourceLabel(bound.profile, t), bound?.profile.settings.primary?.id, config?.mode === 'smart' && t.smart, stateLabel(state, t)];
    entry.disabled = !bound;
    entry.title = [t.title, ...(bound ? status : [t.host]), engine?.pending ? t.handoff :
      engine?.watching && state === 'active' && waiting()].filter(Boolean).join(' · ');
    entry.setAttribute('aria-label', entry.title);
    entry.dataset.state = state;
    entry.dataset.enabled = String(Boolean(config?.primary && !bound.unavailable && !target.offline && (config.mode !== 'smart' ||
      (!bound.checking && guides.status(target) === 'active'))));
    entry.dataset.busy = String(Boolean(engine?.busy));
    const name = entry.lastElementChild;
    if (name.textContent !== t.title) name.textContent = t.title;
    const composer = toolbar?.closest('.composer');
    if (observed !== composer) {
      resize?.disconnect();
      observed = composer;
      if (composer) resize?.observe(composer);
    }
    paintGuide(composer, target, config, t);
    if (!bound) return;
    sidebar.sync(Boolean(config.primary && target.session), t.title);
    if (sidebar.available) entry.removeAttribute('aria-haspopup');
    else entry.setAttribute('aria-haspopup', 'dialog');
    entry.setAttribute('aria-controls', sidebar.available ? sidebar.pane.id : dialog.id);
    const batch = engine.latestBatch;
    // Once per consultation, never reclaim a panel the user has switched away from.
    if (batch.some(item => item.state === 'running') && !presented.has(batch[0])) {
      presented.add(batch[0]);
      if (!panel && composer?.getClientRects().length) show('results', true, true);
    }
    const row = batch.find(r => r.uncertain || r.state !== 'ready') ??
      batch.find(r => !r.skipped && !r.sent && r.verdict !== 'ok') ?? batch.find(r => r.sent) ?? batch[0];
    const statusKey = engine.busy ? 'running' : engine.notice ?? (engine.pending ? 'handoff' :
      row && engine.hasCurrentBatch && labelKey(row));
    const event = JSON.stringify([engine.noticeId, statusKey, row?.batch, engine.retryKind]);
    const key = JSON.stringify([event, language()]);
    if (!config.primary || !composer || !statusKey || bound.dismissedBanner === event) strip.remove();
    else {
      if (stripKey !== key) {
        stripKey = key;
        const owner = bound;
        const view = button(doc, t.title + ' · ' + errorLabel(statusKey), () => show('results', true));
        const action = button(doc, engine.busy ? t.cancel : '', () => {
          if (bound !== owner || stripKey !== key || !owner.valid()) return;
          if (engine.busy) engine.cancel();
          else { owner.dismissedBanner = event; strip.remove(); }
        });
        if (!engine.busy) {
          action.className = 'xtools-icon-button';
          action.append(glyph(doc, 'close'));
          action.title = t.dismissed;
          action.setAttribute('aria-label', t.dismissed);
        }
        strip.replaceChildren(view, action);
        if (engine.retryKind) strip.insertBefore(retryButton(engine), action);
      }
      if (strip.parentNode !== composer) composer.prepend(strip);
    }
    if (panel) {
      if (language() !== locale) show(panel);
      else renderStatus(engine);
    }
  }
  return {
    paint, beginCreation, reset() { detach(); sessions.reset(); guides.disconnect(); }, get busy() { return sessions.busy; },
    open() { paint(); if (!bound) return false; show('config', false); return true; },
    get pickerReady() { return entry.isConnected && !entry.disabled; },
    get pickerEvidence() {
      if (!entry.isConnected) return 'awaiting-composer';
      if (entry.disabled) return 'advisor-host-unavailable';
      const state = advisorState();
      if (state === 'needsConsent') return 'advisor-needs-consent';
      if (['revoked', 'unavailable', 'changed'].includes(state)) return 'advisor-' + state;
      if (!bound?.settings.primary) return 'picker-no-advisor';
      return bound.settings.mode === 'smart' ? 'advisor-' + state : 'advisor-selected';
    },
    get tracking() { return Boolean(stopTracking); },
    observe(raw) {
      if (!stopTracking) return;
      guides.observe(raw);
      sessions.observe(raw);
    },
  };
}
