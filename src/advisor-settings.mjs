import { lineIcon as glyph } from './native-ui.mjs';
import { ui, button } from './advisor-ui.mjs';
import { limits, modes, preferences, roles, sharingScope } from './advisor.mjs';

// Keep native keyboard handling and let the browser mirror the chosen option.
function pickerFace(select) {
  const doc = select.ownerDocument;
  if (!doc.defaultView?.HTMLSelectedContentElement) return;
  const face = ui(doc, 'button');
  face.type = 'button';
  face.append(ui(doc, 'selectedcontent'));
  select.prepend(face);
}

function pickerRow(select, icon) {
  const row = select.parentElement;
  const doc = row.ownerDocument;
  row.className = 'xtools-advisor-row';
  row.prepend(glyph(doc, icon));
  row.append(glyph(doc, 'down'));
  pickerFace(select);
  row.addEventListener('click', event => {
    if (event.target !== row || !select.showPicker) return;
    try { select.showPicker(); event.preventDefault(); } catch { /* Retain native label focus. */ }
  });
}

function addSelect(box, label, options, value) {
  const doc = box.ownerDocument;
  const wrap = ui(doc, 'label', label);
  const select = ui(doc, 'select');
  for (const [id, text] of options) select.add(new Option(text, id));
  if (value !== undefined) select.value = value;
  wrap.append(select);
  box.append(wrap);
  return select;
}

function check(box, label, value) {
  const wrap = ui(box.ownerDocument, 'label', '', 'xtools-advisor-check');
  const input = ui(box.ownerDocument, 'input');
  input.type = 'checkbox';
  input.checked = Boolean(value);
  wrap.append(input, label);
  box.append(wrap);
  return input;
}

// The save destination is a choice for this edit, independent of the source
// of the displayed values. Opening a chat must never preselect a host write.
function saveDestination(actions, { nativeUi, signal }, t, onChange) {
  const doc = actions.ownerDocument;
  const row = ui(doc, 'div', '', 'xtools-advisor-destination');
  const fallback = ui(doc, 'div', '', 'xtools-advisor-segments');
  fallback.setAttribute('role', 'group');
  fallback.setAttribute('aria-label', t.saveTo);
  row.append(ui(doc, 'span', t.saveTo), fallback);
  actions.append(row);
  const options = [{ value: 'chat', label: t.thisChat }, { value: 'host', label: t.hostDefault }];
  let selected = 'chat';
  function select(value) {
    if (selected === value || signal.aborted) return;
    selected = value;
    if (view) view.update();
    else for (const el of fallback.children) el.setAttribute('aria-pressed', String(el.value === value));
    onChange(value === 'host');
  }
  const view = nativeUi?.replace(fallback, 'SegmentedControl', api => api.vnode(api.SegmentedControl, {
    'aria-label': t.saveTo, size: 'sm', modelValue: selected, options, 'onUpdate:modelValue': select,
  }));
  if (view) signal.addEventListener('abort', () => view.dispose(), { once: true });
  else for (const { value, label } of options) {
    const item = button(doc, label, () => select(value));
    item.value = value;
    item.setAttribute('aria-pressed', String(value === selected));
    fallback.append(item);
  }
  return row;
}

export function advisorModelChoices(models, store, host) {
  // Provider IDs are host-local. Never label a remote model using the local registry.
  const registry = !host ? store?.providers : store?.activeHostId === host ? store.activeProviders : undefined;
  const aliases = new Map();
  for (const item of Array.isArray(registry) ? registry : []) {
    if (typeof item?.displayName === 'string' && item.displayName.trim()) aliases.set(item.id, item.displayName.trim());
  }
  const sources = new Map();
  for (const { provider } of models) {
    sources.set(provider, aliases.get(provider) ?? (provider === 'managed:kimi-code' ? 'Kimi Code' : provider));
  }
  // Reserve raw IDs as well, so a display name cannot mask another provider's fallback ID.
  const owners = new Map();
  for (const [id, name] of sources) owners.set(name, owners.has(name) ? null : id);
  for (const id of sources.keys()) owners.set(id, id);
  const counts = new Map();
  for (const { id, label = id, provider } of models) {
    if (!counts.has(label)) counts.set(label, new Map());
    const providers = counts.get(label);
    providers.set(provider, (providers.get(provider) ?? 0) + 1);
  }
  return new Map(models.map(({ id, label = id, provider }) => {
    const alias = sources.get(provider);
    const source = owners.get(alias) === provider ? alias : provider;
    const name = counts.get(label).get(provider) > 1 && label !== id ? label + ' · ' + id : label;
    const title = [...new Set([label, alias, provider, id])].join(' · ');
    return [id, { name, source, provider, text: name + ' · ' + source, title }];
  }));
}

export function renderForm(window, box, context, data, t, apply) {
  const { document } = window;
  const { settings, models, choices, source, authorized } = data;
  const form = ui(document, 'form');
  const group = parent => {
    const grid = ui(document, 'div', '', 'xtools-advisor-grid');
    parent.append(grid);
    return grid;
  };
  const options = list => list.map(id => [id, t[id]]);
  function modelPicker(parent, name, value, controls = parent) {
    const label = name === 'model' ? t.off : t.none;
    const select = addSelect(parent, t[name], [['', label], ...models.map(m => [m.id, choices.get(m.id).text])],
      models.some(m => m.id === value?.id && m.provider === value.provider) ? value.id : '');
    select.className = 'xtools-advisor-model';
    for (const [index, model] of models.entries()) {
      const option = select.options[index + 1];
      const choice = choices.get(model.id);
      option.title = choice.title;
      if (window.HTMLSelectedContentElement) {
        option.setAttribute('aria-label', choice.text);
        option.replaceChildren(ui(document, 'span', choice.name, 'xtools-advisor-model-name'),
          ui(document, 'span', ' · ', 'xtools-advisor-separator'), ui(document, 'span', choice.source, 'xtools-advisor-provider'));
      }
    }
    // A missing model or a reused ID must not turn into "No advisor", or
    // silently bind the saved settings to a different provider.
    if (value && !select.value) {
      const missing = new Option(value.id + ' · ' + value.provider + ' · ' + t.missingModel, 'unavailable:' + value.id);
      missing.disabled = true;
      select.add(missing);
      missing.selected = true;
    }
    const grid = group(controls);
    const role = addSelect(grid, t.role, options(roles), value?.role);
    const effort = addSelect(grid, t.effort, []);
    function refresh() {
      const model = select.selectedOptions[0]?.disabled ? null : models.find(m => m.id === select.value);
      select.title = select.selectedOptions[0]?.title || label;
      grid.hidden = !model;
      effort.replaceChildren(new Option(t.follow, ''));
      for (const level of model?.efforts ?? []) effort.add(new Option(level, level));
      if (model?.id === value?.id && model?.provider === value?.provider && value?.effort) {
        if (!model.efforts.includes(value.effort)) {
          const missing = new Option(value.effort + ' · ' + t.missingModel, value.effort);
          missing.disabled = true;
          effort.add(missing);
        }
        effort.value = value.effort;
      }
      effort.parentElement.hidden = !model?.efforts.length && !effort.value;
    }
    select.addEventListener('change', refresh);
    refresh();
    return { select, get missing() {
      return Boolean(select.selectedOptions[0]?.disabled || select.value && effort.selectedOptions[0]?.disabled);
    }, read() {
      if (select.selectedOptions[0]?.disabled) return value;
      const model = models.find(m => m.id === select.value);
      if (model) return { id: model.id, provider: model.provider, role: role.value, effort: effort.value };
    } };
  }
  // The new-chat popover grows towards the edge of the window. Keep its
  // actions outside the scrolling fields even when advanced options are open.
  const body = context.session ? form : ui(document, 'div', '', 'xtools-advisor-scroll');
  if (body !== form) form.append(body);
  const review = ui(document, 'div', '', 'xtools-advisor-review');
  body.append(review);
  const advanced = ui(document, 'details', '', 'xtools-advisor-advanced');
  const summary = ui(document, 'summary', t.advanced, 'xtools-advisor-row');
  const active = ui(document, 'span');
  summary.prepend(glyph(document, 'adjust'));
  summary.append(active, glyph(document, 'down'));
  advanced.append(summary);
  const primary = modelPicker(review, 'model', settings.primary, advanced);
  pickerRow(primary.select, 'model');
  const fields = ui(document, 'fieldset', '', 'xtools-advisor-options');
  review.append(fields);
  // Suggestions belong to a fresh form only. Never fill missing fields in a
  // saved profile or turn them into effective settings before approval.
  const mode = addSelect(fields, t.mode, options(modes), data.firstSetup ? 'smart' : settings.mode);
  pickerRow(mode, 'time');
  const help = ui(document, 'p', '', 'xtools-advisor-hint');
  fields.append(help, advanced);
  const second = modelPicker(advanced, 'extra', settings.second);
  pickerFace(second.select);
  const strategy = addSelect(advanced, t.strategy, options(['both', 'fallback']), settings.parallel ? 'both' : 'fallback');
  advanced.append(ui(document, 'div', t.limits, 'xtools-advisor-limits'));
  const grid = group(advanced);
  const inputs = {};
  for (const name of ['every', 'seconds', 'calls', 'timeout', 'tokens']) {
    const [min, max] = limits[name];
    const label = ui(document, 'label', t[name]);
    const el = ui(document, 'input');
    el.type = 'number'; el.min = min; el.max = max; el.required = true;
    el.value = settings[name];
    el.oninvalid = () => { advanced.open = true; };
    label.append(el);
    grid.append(label);
    inputs[name] = el;
  }
  advanced.append(ui(document, 'p', t.bounds));
  const auto = check(advanced, t.auto, data.firstSetup || settings.forward);
  const sharing = ui(document, 'span', '', 'xtools-advisor-sharing');
  const consent = ui(document, 'span');
  const hint = ui(document, 'span', '', 'xtools-advisor-grant');
  hint.setAttribute('role', 'status');
  const detail = ui(document, 'small');
  const cost = ui(document, 'small', t.forwardCost, 'xtools-advisor-forward-cost');
  consent.append(sharing, hint, ui(document, 'small', t.disclosure), cost, detail);
  const permission = check(body, consent, authorized);
  permission.parentElement.classList.add('xtools-advisor-consent');
  const actions = ui(document, 'div', '', 'xtools-advisor-actions');
  if (data.clearDefault) actions.append(data.clearDefault);
  let remember = false;
  const destination = context.session && saveDestination(actions, data, t, host => {
    remember = host;
    refresh();
  });
  const save = button(document, t.save, null, true);
  save.type = 'submit';
  actions.append(save);
  form.append(actions);
  const hostDefault = () => !context.session || remember;
  const insertOnSave = () => !hostDefault() && data.canInsert && mode.value === 'smart' && settings.mode !== 'smart';
  function read() {
    return preferences({
      primary: primary.read(), second: second.read(), parallel: mode.value !== 'smart' || strategy.value === 'both',
      forward: auto.checked, mode: mode.value,
      autoInstructions: mode.value === 'smart' && (settings.mode !== 'smart' || settings.autoInstructions),
      ...Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.valueAsNumber])),
    });
  }
  const owner = source === 'sessionOnly' ? context.key : context.defaults;
  const savedScope = authorized && sharingScope(owner, settings);
  let checkedScope = savedScope;
  let withdrawn = false;
  function scopeOf(config) {
    // An inherited host grant also covers narrower changes in this chat.
    // A chat grant can never authorize a host-wide default.
    const hostScope = sharingScope(context.defaults, config);
    return hostDefault() || hostScope === savedScope ? hostScope : sharingScope(context.key, config);
  }
  function scheduleHint() {
    if (mode.value === 'smart') {
      help.hidden = false;
      help.textContent = hostDefault() || source === 'inherited' ? t.hostHelp : t.smartHelp;
      return;
    }
    const hint = { steps: t.stepsHelp, timer: t.timerHelp }[mode.value];
    const interval = mode.value === 'timer' ? inputs.seconds : inputs.every;
    help.hidden = !hint || !interval.validity.valid;
    help.textContent = help.hidden ? '' : hint(interval.valueAsNumber);
  }
  function refresh() {
    fields.hidden = fields.disabled = !primary.select.value;
    permission.parentElement.hidden = fields.hidden;
    if (destination) destination.hidden = fields.hidden;
    if (data.clearDefault) data.clearDefault.hidden = fields.hidden;
    actions.hidden = fields.hidden && !settings.primary;
    const smart = mode.value === 'smart';
    for (const [index, option] of [...second.select.options].entries()) {
      if (index <= models.length) option.disabled = Boolean(option.value && option.value === primary.select.value);
    }
    if (primary.select.value && primary.select.value === second.select.value) {
      second.select.value = '';
      second.select.dispatchEvent(new Event('change'));
    }
    strategy.parentElement.hidden = !second.select.value || !smart;
    const parallel = second.select.value && (!smart || strategy.value === 'both');
    inputs.calls.min = parallel ? 2 : 1;
    inputs.every.disabled = inputs.every.parentElement.hidden = mode.value !== 'steps';
    inputs.seconds.disabled = inputs.seconds.parentElement.hidden = mode.value !== 'timer';
    auto.parentElement.hidden = mode.value === 'manual';
    scheduleHint();
    active.textContent = [second.select.value && t.two, !auto.parentElement.hidden && auto.checked && t.forwarding].filter(Boolean).join(' · ');
    const providers = new Map();
    const config = read();
    cost.hidden = !config.forward;
    for (const recipient of [config.primary, config.second].filter(Boolean)) {
      const choice = choices.get(recipient.id);
      providers.set(recipient.provider, choice?.provider === recipient.provider ? choice.source : recipient.provider);
    }
    sharing.title = [...providers.keys()].join(', ');
    sharing.textContent = t.consent([...providers.values()].join(', '));
    const scope = scopeOf(config);
    const missing = primary.missing || second.missing;
    const existing = Boolean(scope && scope === savedScope);
    if (checkedScope !== scope) checkedScope = existing && !withdrawn ? scope : undefined;
    permission.checked = Boolean(scope && checkedScope === scope && !missing);
    permission.required = !existing;
    permission.disabled = fields.disabled || missing;
    const revoking = existing && !permission.checked && !missing;
    const promoting = remember && source === 'sessionOnly';
    const changed = JSON.stringify(config) !== JSON.stringify(settings);
    if (!config.primary) {
      save.disabled = !settings.primary;
      save.textContent = context.session ? t.disable : t.clear;
    } else {
      save.disabled = missing || form.matches(':invalid') || !(changed || promoting || revoking || !existing && permission.checked);
      save.textContent = revoking ? (hostDefault() ? t.revokeHost : t.revokeSession) :
        hostDefault() ? t.saveDefault : insertOnSave() ? t.saveInsert : t.save;
    }
    const status = missing ? 'missingModel' : revoking ? 'revoking' :
      permission.checked ? (existing ? 'granted' : 'approveOnSave') : data.revoked && !changed ? 'paused' : 'consentPending';
    hint.dataset.state = status;
    hint.textContent = t[status];
    permission.parentElement.title = status === 'granted' ? t.withdraw : '';
    if (status === 'granted') permission.setAttribute('aria-description', t.withdraw);
    else permission.removeAttribute('aria-description');
    detail.textContent = missing ? t.changed : revoking ? t.revokeHint : status === 'paused' ? t.revoked : '';
    detail.hidden = !detail.textContent;
    return { config, revoking };
  }
  form.addEventListener('input', e => {
    if (e.target.type === 'number') refresh();
  });
  form.addEventListener('change', e => {
    if (e.target === permission) {
      const scope = scopeOf(read());
      if (scope === savedScope) withdrawn = !permission.checked;
      checkedScope = permission.checked ? scope : undefined;
    }
    refresh();
  });
  refresh();
  form.onsubmit = event => {
    event.preventDefault();
    const { config, revoking } = refresh();
    if (save.disabled) return;
    if (!config.primary) return apply(context.session ? null : undefined);
    if (revoking) return apply(settings, remember, false, false);
    if (permission.checked) apply(config, remember, insertOnSave(), true);
  };
  box.append(form);
  return primary.select;
}
