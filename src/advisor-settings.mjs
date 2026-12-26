import { lineIcon as glyph } from './native-ui.mjs';
import { ui, button } from './advisor-ui.mjs';
import { limits, modes, preferences, roles } from './advisor.mjs';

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
  const { settings, models, choices } = data;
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
    const grid = group(controls);
    const role = addSelect(grid, t.role, options(roles), value?.role);
    const effort = addSelect(grid, t.effort, []);
    function refresh() {
      const model = models.find(m => m.id === select.value);
      select.title = select.selectedOptions[0]?.title || label;
      grid.hidden = !model;
      effort.replaceChildren(new Option(t.follow, ''));
      for (const level of model?.efforts ?? []) effort.add(new Option(level, level));
      if (model && model.id === value?.id && model.efforts.includes(value.effort)) effort.value = value.effort;
      effort.parentElement.hidden = !model?.efforts.length;
    }
    select.addEventListener('change', refresh);
    refresh();
    return { select, read() {
      const model = models.find(m => m.id === select.value);
      if (model) return { id: model.id, provider: model.provider, role: role.value, effort: effort.value };
    } };
  }
  if (!context.session) form.append(ui(document, 'p', t.defaults));
  const advanced = ui(document, 'details', '', 'xtools-advisor-advanced');
  const summary = ui(document, 'summary', t.advanced, 'xtools-advisor-row');
  const active = ui(document, 'span');
  summary.prepend(glyph(document, 'adjust'));
  summary.append(active, glyph(document, 'down'));
  advanced.append(summary);
  const primary = modelPicker(form, 'model', settings.primary, advanced);
  pickerRow(primary.select, 'model');
  const fields = ui(document, 'fieldset', '', 'xtools-advisor-options');
  form.append(fields);
  const mode = addSelect(fields, t.mode, options(modes), settings.mode);
  pickerRow(mode, 'time');
  const help = ui(document, 'p', '', 'xtools-advisor-hint');
  fields.append(help, advanced);
  const second = modelPicker(advanced, 'extra', settings.second);
  pickerFace(second.select);
  const strategy = addSelect(advanced, t.strategy, options(['both', 'fallback']), settings.parallel ? 'both' : 'fallback');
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
  const auto = check(advanced, t.auto, settings.forward);
  const remember = context.session && check(advanced, t.remember, false);
  const sharing = ui(document, 'span');
  const consent = ui(document, 'span');
  consent.append(sharing, ui(document, 'small', t.disclosure));
  const permission = check(fields, consent, false);
  permission.required = true;
  permission.parentElement.classList.add('xtools-advisor-consent');
  const save = button(document, t.save, null, true);
  save.type = 'submit';
  form.append(save);
  const hostDefault = () => !context.session || remember.checked;
  const insertOnSave = () => !hostDefault() && data.canInsert && mode.value === 'smart' && settings.mode !== 'smart';
  function scheduleHint() {
    if (mode.value === 'smart') {
      help.hidden = false;
      help.textContent = hostDefault() ? t.hostHelp : t.smartHelp;
      return;
    }
    const hint = { steps: t.stepsHelp, timer: t.timerHelp }[mode.value];
    const interval = mode.value === 'timer' ? inputs.seconds : inputs.every;
    help.hidden = !hint || !interval.validity.valid;
    help.textContent = help.hidden ? '' : hint(interval.valueAsNumber);
  }
  function refresh() {
    fields.hidden = fields.disabled = !primary.select.value;
    save.hidden = !primary.select.value && !settings.primary;
    save.textContent = primary.select.value && insertOnSave() ? t.saveInsert : t.save;
    const smart = mode.value === 'smart';
    if (remember && remember.parentElement.parentElement !== (smart ? fields : advanced)) {
      if (smart) help.after(remember.parentElement);
      else advanced.append(remember.parentElement);
    }
    for (const option of second.select.options) option.disabled = Boolean(option.value && option.value === primary.select.value);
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
    active.textContent = [second.select.value && t.two, !auto.parentElement.hidden && auto.checked && t.forwarding,
      remember?.checked && t.hostDefault].filter(Boolean).join(' · ');
    const providers = new Map();
    for (const picker of [primary, second]) {
      const choice = choices.get(picker.select.value);
      if (choice) providers.set(choice.provider, choice.source);
    }
    sharing.title = [...providers.keys()].join(', ');
    sharing.textContent = t.consent([...providers.values()].join(', '));
  }
  form.addEventListener('input', e => {
    if (e.target !== permission) permission.checked = false;
    if (e.target === inputs.every || e.target === inputs.seconds) scheduleHint();
  });
  form.addEventListener('change', e => {
    if (e.target === permission) return;
    permission.checked = false;
    refresh();
  });
  refresh();
  form.onsubmit = event => {
    event.preventDefault();
    if (!primary.select.value) {
      if (settings.primary) apply(context.session ? null : undefined);
      return;
    }
    const config = preferences({
      primary: primary.read(), second: second.read(), parallel: mode.value !== 'smart' || strategy.value === 'both',
      forward: auto.checked, mode: mode.value, autoInstructions: mode.value === 'smart',
      ...Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.valueAsNumber])),
    });
    if (config.primary && permission.checked) apply(config, remember?.checked, insertOnSave());
  };
  box.append(form);
  return primary.select;
}
