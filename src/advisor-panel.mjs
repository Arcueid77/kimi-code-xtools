import { lineIcon as glyph, nativeInstances } from './native-ui.mjs';
import { advisorSettings, limits, modes, preferences, roles, trackAdvisorPrompts } from './advisor.mjs';
import { createAdvisorSessions } from './advisor-sessions.mjs';
import { createAdvisorInstructions } from './advisor-instructions.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';
import { insertPlainText } from './editor-flow.mjs';

const copy = {
  zh: {
    title: '顾问', execution: '执行模型', watching: '等待审阅时机', stopWatching: '停止本轮自动审阅', sendBoth: '合并转交两份建议',
    config: '设置', history: '审阅记录', close: '关闭', model: '顾问模型', extra: '第二位顾问', effort: '思考强度', role: '审阅重点',
    choose: '请选择顾问模型', none: '不使用', follow: '默认', unavailable: '当前主机暂时不可用，请检查连接和模型配置。',
    host: '此主机暂不支持顾问。请在本机或已连接的 XTools 远程主机上使用。', session: '请先打开已有会话。',
    local: '本机', native: '跟随原生选择器', loading: '正在读取当前主机的模型…', retry: '重新读取',
    manual: '仅手动', smart: '执行模型按需调用', finish: '完成时', timer: '按时间', steps: '按步骤', mode: '审阅时机',
    general: '综合审阅', architecture: '架构设计', requirements: '需求验收', quality: '代码质量', security: '安全与权限',
    strategy: '协作方式', both: '并行审阅', fallback: '连续失败后若模型提问，由第二位回答',
    advanced: '高级设置', every: '间隔步数', seconds: '间隔秒数', calls: '每轮咨询次数上限',
    tokens: '每轮 Token 软上限', timeout: '单次超时（秒）', running: '正在咨询顾问', cancel: '停止审阅',
    bounds: '每位顾问单独计次。Token 上限为 0 时不限量，超限或缺少用量后停止后续咨询，已发出的请求仍可能产生费用。',
    smartHelp: '仅在执行模型主动提问时咨询。发送说明后，上下文压缩时会随下一条消息补充一次。',
    hostHelp: '仅在执行模型主动提问时咨询。新会话和已有会话缺少说明时，随下一条消息附带一次。压缩后会补充，发送前可取消。',
    first: '首条消息将附带顾问说明', next: '下一条消息将附带顾问说明', restoreGuide: '上下文已压缩，下条消息将补充顾问说明',
    omit: '取消附带顾问说明', preview: '查看顾问说明',
    pending: '顾问说明待发送', checking: '正在核对顾问说明', active: '按需顾问已生效', sendingGuide: '正在发送顾问说明',
    missing: '顾问说明尚未发送', omitted: '已取消自动附带，可手动插入说明', uncertain: '顾问说明送达未确认',
    retryGuide: '说明发送失败，下条消息将重试', resend: '下条消息补发', queued: '顾问说明已排队',
    saveInsert: '保存并插入说明', waiting: '等待执行模型提问',
    handoff: '顾问意见待转交', resuming: '正在核对上次咨询', reconnecting: '连接中断，正在重试',
    delayed: '仍未匹配到本轮消息，正在重试', expired: '监听已过期，请核对本轮提问',
    interrupted: '未能取回上次咨询结果，可能已计费', untracked: '发现提问，无法确认是否已咨询',
    lostAdvice: '上次顾问意见未转交，重载后未保留正文', retryReview: '重新咨询', retryPoll: '立即重试',
    confirmRetry: '仅当原会话仍停在同一条提问时才会重新咨询。上次请求可能已计费，继续将另计用量。是否继续？',
    timerHelp: n => '每 ' + n + ' 秒审阅一次。', stepsHelp: n => '每 ' + n + ' 步审阅一次。',
    auto: '自动回传建议，可能额外开启一轮付费执行',
    defaults: '将应用于此主机上未单独设置的会话。', remember: '设为此主机的默认值',
    two: '双顾问', forwarding: '自动回传', hostDefault: '主机默认',
    consent: providers => '同意与 ' + providers + ' 共享对话上下文',
    disclosure: '可能包含文件、工具结果和图片。每次咨询另计用量。',
    save: '保存', disable: '仅关闭本会话', clear: '清除主机默认值', consult: '立即咨询', question: '想请顾问检查什么？（可选）',
    ready: '审阅完成', ok: '检查通过', revise: '建议修正', unknown: '待查看', empty: '顾问未返回可用的建议。',
    failed: '审阅失败，请检查模型与上下文窗口。', emptyChat: '请先发送一条消息。', stale: '对话已变化，建议已过期，请重新审阅。',
    invalidated: '原咨询请求已失效，本次咨询已停止。', unverified: '暂时无法核对原请求，未发送。请稍后重试。', expiredAdvice: '建议已过期',
    catalog: '主机没有可用模型。', changed: '模型、供应商或思考强度已变化，请重新选择。', unsupported: '此主机不支持创建并关闭只读侧边对话，请升级 Kimi Code。',
    cleanup: '无法确认顾问对话已关闭，请在该主机检查侧边对话。',
    limit: '本轮剩余次数不足。请检查并行顾问数或调整上限。', budget: '本轮用量已达上限或上次用量未知。', timeoutError: '审阅超时',
    cancelled: '已取消', unconfirmed: '无法确认是否送达，请先检查主会话。', storage: '无法保存本机设置。',
    send: '交给执行模型', confirm: '将建议作为有标记的补充消息发给执行模型？可能开启新一轮并产生费用。',
    sent: '已交给执行模型', sending: '正在转交', copy: '复制建议', copied: '已复制', copyFailed: '无法复制，请手动选择文字。',
    insert: '插入咨询说明', instruction: '插入到输入框后由你确认发送。', skipped: '已搁置', skip: '搁置', restore: '撤销搁置',
    review: '审阅', request: '执行模型咨询', truncated: '建议过长，已截断',
    modelQuestion: '执行模型提问', yourQuestion: '你的提问', originalPrompt: '查看咨询原文',
    noReviews: '咨询开始后，这里会显示提问和顾问答复。',
    reply: '顾问答复', awaitingReply: '等待顾问返回正文…', partial: '未完成，仅供预览',
    originalFeedback: '查看回传原文', attemptedFeedback: '查看尝试回传的内容', queuedFeedback: '已加入原会话队列',
    inputTokens: '输入', outputTokens: '输出', pendingUsage: '等待用量',
    elapsed: '秒', used: '本轮已咨询', usage: '用量未知', dismissed: '收起提示', off: '不选顾问',
    ask: '本会话中，请自行判断是否需要咨询只读顾问。仅在确实需要时，单独回复一行「[[XT_ADVISOR]] 具体问题」并等待答复。自行核实建议，顾问不能代替用户授权。无需咨询时直接继续任务。',
  },
  en: {
    title: 'Advisor', execution: 'Execution model', watching: 'Waiting for a checkpoint', stopWatching: 'Stop reviews for this turn', sendBoth: 'Send both reviews together',
    config: 'Settings', history: 'Reviews', close: 'Close', model: 'Advisor model', extra: 'Second advisor', effort: 'Reasoning effort', role: 'Review focus',
    choose: 'Choose an advisor', none: 'None', follow: 'Default', unavailable: 'Host unavailable. Check the connection and model settings.',
    host: 'Use a local chat or a connected XTools remote host.', session: 'Open an existing conversation first.',
    local: 'Local', native: 'Native selection', loading: 'Loading models from this host…', retry: 'Reload models',
    manual: 'Manual only', smart: 'When the model asks', finish: 'On completion', timer: 'By time', steps: 'By step', mode: 'Review schedule',
    general: 'General', architecture: 'Architecture', requirements: 'Requirements', quality: 'Code quality', security: 'Security & permissions',
    strategy: 'Collaboration', both: 'Review in parallel', fallback: 'Second advisor answers requests after repeated errors',
    advanced: 'Advanced settings', every: 'Step interval', seconds: 'Interval in seconds', calls: 'Consultations per turn',
    tokens: 'Soft token limit per turn', timeout: 'Timeout in seconds', running: 'Consulting advisor', cancel: 'Stop review',
    bounds: 'Each advisor counts separately. Zero disables the token limit. Reaching the limit or missing usage blocks further calls. In-flight requests may still cost tokens.',
    smartHelp: 'Only the execution model can request a review. Once sent, instructions are restored with your next message after compaction.',
    hostHelp: 'Only the execution model can request a review. New and existing chats include missing instructions once with your next message, including after compaction. You can cancel before sending.',
    first: 'Advisor instructions will accompany your first message', next: 'Advisor instructions will accompany your next message',
    restoreGuide: 'Context compacted. Your next message will restore advisor instructions.',
    omit: 'Cancel advisor instructions', preview: 'Preview advisor instructions',
    pending: 'Advisor instructions pending', checking: 'Checking advisor instructions', active: 'On-demand advisor active',
    sendingGuide: 'Sending advisor instructions', missing: 'Advisor instructions not yet sent',
    omitted: 'Automatic instructions cancelled. You can insert them manually.', uncertain: 'Advisor instruction delivery unconfirmed',
    retryGuide: 'Instructions were not sent. Your next message will retry.', resend: 'Include with next message', queued: 'Advisor instructions queued',
    saveInsert: 'Save and insert instructions', waiting: 'Waiting for the model to ask',
    handoff: 'Advice ready to send', resuming: 'Checking the previous request', reconnecting: 'Disconnected. Retrying…',
    delayed: 'Waiting for the original prompt. Retrying…', expired: 'Watch expired. Check the last question.',
    interrupted: 'Could not recover the last review. It may have been billed.', untracked: 'Question found. Previous review status unknown.',
    lostAdvice: 'Unsent advice was not retained across reload.', retryReview: 'Ask again', retryPoll: 'Retry now',
    confirmRetry: 'Ask again only if the same question is still current in the original chat? The previous request may have been billed. This review will use additional tokens.',
    timerHelp: n => 'Review every ' + n + ' seconds.', stepsHelp: n => 'Review every ' + n + ' steps.',
    auto: 'Send advice back automatically. This may start another billable turn.',
    defaults: 'Applies to chats on this host without their own settings.', remember: 'Set as default for this host',
    two: 'Two advisors', forwarding: 'Auto-send', hostDefault: 'Host default',
    consent: providers => 'Share chat context with ' + providers,
    disclosure: 'May include files, tool results and images. Each review uses extra tokens.',
    save: 'Save', disable: 'Disable for this chat', clear: 'Clear host default', consult: 'Ask now', question: 'What should the advisor check? (optional)',
    ready: 'Review complete', ok: 'Passed', revise: 'Changes suggested', unknown: 'Review available', empty: 'No usable advice was returned.',
    failed: 'Review failed. Check model access and context size.', emptyChat: 'Send a message first.', stale: 'The chat has changed. Review again before sending.',
    invalidated: 'The original question is no longer current. Consultation stopped.',
    unverified: 'Could not verify the original request. Nothing was sent. Try again later.', expiredAdvice: 'Advice expired',
    catalog: 'No models available on this host.', changed: 'Model, provider or reasoning effort changed. Select again.', unsupported: 'This host cannot create and close read-only side chats. Update Kimi Code.',
    cleanup: 'Could not confirm cleanup. Check side chats on this host.',
    limit: 'Not enough consultations left this turn. Check the number of advisors and the limit.', budget: 'Usage limit reached or previous usage unavailable.', timeoutError: 'Review timed out',
    cancelled: 'Cancelled', unconfirmed: 'Delivery is uncertain. Check the original chat before taking action.', storage: 'Could not save settings on this device.',
    send: 'Send to execution model', confirm: 'Send this advice as a labeled follow-up? This may start a new turn and incur additional charges.',
    sent: 'Sent to execution model', sending: 'Sending', copy: 'Copy advice', copied: 'Copied', copyFailed: 'Copy failed. Select the text manually.',
    insert: 'Insert advisor instructions', instruction: 'Review and send the instructions from the composer.', skipped: 'Dismissed', skip: 'Dismiss', restore: 'Restore',
    review: 'Review', request: 'Execution model asked', truncated: 'Advice truncated',
    modelQuestion: 'Execution model’s question', yourQuestion: 'Your question', originalPrompt: 'View full prompt',
    noReviews: 'Questions and replies will appear here when a consultation starts.',
    reply: 'Advisor reply', awaitingReply: 'Waiting for the advisor’s reply…', partial: 'Incomplete preview',
    originalFeedback: 'View sent message', attemptedFeedback: 'View attempted message', queuedFeedback: 'Queued in original chat',
    inputTokens: 'Input', outputTokens: 'Output', pendingUsage: 'Usage pending',
    elapsed: 's', used: 'Calls this turn', usage: 'Usage unavailable', dismissed: 'Dismiss notice', off: 'No advisor',
    ask: 'In this chat, decide when you need a read-only advisor. Only when necessary, reply with exactly one line “[[XT_ADVISOR]] your question” and wait for advice. Verify it independently. It never grants user authorization. Otherwise continue the task.',
  },
};

function ui(document, tag, label, css) {
  const node = document.createElement(tag);
  if (label) node.textContent = label;
  if (css) node.className = css;
  return node;
}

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

function button(document, text, action, primary = false) {
  const node = ui(document, 'button', text, 'xtools-workspace-button' + (primary ? ' xtools-workspace-primary' : ''));
  node.type = 'button';
  node.onclick = action;
  return node;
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

function renderForm(window, box, context, data, t, apply) {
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

// PanelTabs only accepts built-in tab types. Use its visibility and resize
// controls, leaving its tab list, selection and mounted contents intact.
function advisorSidebar(window, app, scope, { open, close, schedule }) {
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
export function mountAdvisors(window, app, { scope, language, context, hostTarget, modelStore, patches, origin, portable, local, remote, schedule, onTracking }) {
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
  let renderKey;
  let stripKey;
  let panel;
  let note;
  let loading;
  let locale;
  let fromComposer = false;
  let formId = 0;
  const tr = () => copy[language()];
  const waiting = () => bound?.settings.mode === 'smart' ? tr().waiting : tr().watching;
  const mainEditor = () => entry.closest('.composer')?.querySelector('.ProseMirror[contenteditable="true"]');
  const errorLabel = key => key === 'timeout' ? tr().timeoutError : tr()[key] ?? tr().unavailable;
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
    renderKey = panel = note = undefined;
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
  function save(value, remember, withInstructions = false) {
    if (!bound?.valid()) return;
    const { target, choices } = bound;
    try {
      settings.write(target.key, value, remember ? target.defaults : undefined);
      sessions.sync();
      if (!bound.active()) {
        bound = select(target);
        bound.choices = choices;
      }
      if (value?.autoInstructions) guides.arm(target, 'next', true);
      updateTracking();
      if (withInstructions && guides.status(target) !== 'active') insert();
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
    const { target, settings: options, kap } = current;
    const t = tr();
    loading?.abort();
    loading = new AbortController();
    const signal = loading.signal;
    content.replaceChildren(ui(doc, 'p', t.loading));
    try {
      const models = await kap.catalog(signal);
      if (!current.valid() || seq !== formId) return;
      content.replaceChildren();
      if (models.length) {
        const choices = advisorModelChoices(models, modelStore?.(), target.host);
        current.choices = choices;
        const canInsert = fromComposer && Boolean(mainEditor());
        const model = renderForm(window, content, target, { settings: options, models, choices, canInsert }, t, save);
        if (doc.activeElement === dismiss || doc.activeElement === dialog) model.focus({ preventScroll: true });
      } else content.append(ui(doc, 'p', t.catalog));
    } catch (error) {
      if (!current.valid() || seq !== formId) return;
      content.replaceChildren(ui(doc, 'p', errorLabel(error?.reviewCode)), button(doc, t.retry, configure));
    }
    const foot = ui(doc, 'div', '', 'xtools-workflow-actions');
    if (target.session && options.primary && !content.querySelector('form')) foot.append(button(doc, t.disable, () => save(null)));
    if (settings.read(target.defaults).primary) foot.append(button(doc, t.clear, () => {
      try { settings.write(target.defaults, undefined); sessions.sync(); detach(); schedule(); } catch { note = 'storage'; schedule(); }
    }));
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
    const next = values.primary && target.session ? tab ?? 'results' : 'config';
    const docked = anchor && (sidebar.active || next === 'results' && sidebar.reveal(automatic));
    if (automatic && !docked) return;
    if (docked && dialog.open) dialog.close();
    if (!docked) sidebar.release();
    const surface = docked ? sidebar.pane : dialog;
    loading?.abort();
    locale = language();
    note = renderKey = undefined;
    panel = next;
    fromComposer = anchor;
    surface.dataset.panel = panel;
    title.textContent = t.title;
    dismiss.setAttribute('aria-label', t.close);
    dismiss.title = t.close;
    meta.textContent = target.name || t.local;
    meta.title = [meta.textContent, t.execution + ' · ' + (context().model || t.native)].join(' / ');
    header.replaceChildren(badge, title, meta, actions, dismiss);
    actions.replaceChildren();
    if (values.primary && target.session) {
      actions.append(button(doc, panel === 'config' ? t.history : t.config, () => show(panel === 'config' ? 'results' : 'config')));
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
  function labelKey(row) {
    if (row.expired) return 'expiredAdvice';
    if (row.sent === 'queue' || row.sent === 'queued') return 'queuedFeedback';
    return row.uncertain ? 'unconfirmed' : row.sent ? 'sent' : row.sending ? 'sending' : row.skipped ? 'skipped' :
      row.state === 'ready' ? row.verdict : row.state;
  }
  const label = row => errorLabel(labelKey(row));
  function retryButton(engine) {
    const t = tr();
    const kind = engine.retryKind;
    const retry = button(doc, kind === 'poll' ? t.retryPoll : t.retryReview, () => {
      if (bound?.engine !== engine || !bound.valid() || kind !== engine.retryKind) return;
      if (kind === 'review' && !window.confirm(t.confirmRetry)) return;
      note = undefined;
      engine.retry();
    });
    retry.dataset.advisorRetry = kind;
    return retry;
  }
  function renderRecords(engine) {
    const t = tr();
    const key = JSON.stringify(engine.history.map(row => [row.started, label(row), row.duration])) + engine.busy + engine.retryKind;
    if (key === renderKey) {
      // Keep focus, selection and open disclosures intact during streaming.
      for (const body of records.querySelectorAll('[data-preview]')) {
        const preview = engine.history[Number(body.dataset.preview)]?.preview;
        const value = preview || t.awaitingReply;
        if (body.textContent !== value) body.textContent = value;
        body.classList.toggle('is-waiting', !preview);
      }
      return;
    }
    renderKey = key;
    const expanded = new Map([...records.querySelectorAll('details')].map(x => [x.dataset.row, x.open]));
    function original(id, title, text) {
      const details = ui(doc, 'details', '', 'xtools-advisor-original');
      details.dataset.row = id;
      details.open = expanded.get(id) ?? false;
      const toggle = ui(doc, 'summary', title);
      toggle.append(glyph(doc, 'down'));
      details.append(toggle, ui(doc, 'div', text));
      return details;
    }
    records.replaceChildren();
    if (engine.retryKind) records.append(retryButton(engine));
    if (!engine.history.length) {
      if (sidebar.active && !engine.retryKind) records.append(ui(doc, 'p', t.noReviews, 'xtools-advisor-empty'));
      return;
    }
    const batch = engine.latestBatch;
    if (!engine.busy && batch.length > 1 && batch.every(row => row.text && !row.expired && !row.sent && !row.uncertain && !row.truncated && !row.skipped)) {
      records.append(button(doc, t.sendBoth, () => {
        if (bound?.engine === engine && window.confirm(t.confirm)) { note = undefined; void engine.forwardBatch(); }
      }));
    }
    for (const [index, row] of engine.history.entries()) {
      const item = ui(doc, 'details');
      const id = row.batch + '/' + row.started + '/' + row.model;
      item.dataset.row = id;
      item.open = expanded.get(id) ?? index === 0;
      const top = ui(doc, 'summary');
      top.append(glyph(doc, 'down'), ui(doc, 'strong', row.model), ui(doc, 'span', label(row)));
      item.dataset.verdict = row.expired ? 'expired' : row.verdict ?? row.state;
      item.append(top);
      const usage = row.usage ? t.inputTokens + ' ' + row.usage.input.toLocaleString() + ' · ' +
        t.outputTokens + ' ' + row.usage.output.toLocaleString() + ' Token' : t.usage;
      item.append(ui(doc, 'p', [t[row.role], !row.question && t[row.reason],
        row.duration != null && (row.duration / 1000).toFixed(1) + ' ' + t.elapsed, row.duration != null && usage].filter(Boolean).join(' · ')));
      if (row.question || row.prompt) {
        const request = ui(doc, 'div', '', 'xtools-advisor-question');
        if (row.question) request.append(ui(doc, 'strong', row.reason === 'request' ? t.modelQuestion : t.yourQuestion),
          ui(doc, 'div', row.question));
        if (row.prompt) request.append(original(id + '/prompt', t.originalPrompt, row.prompt));
        item.append(request);
      }
      if (row.text || row.preview || row.state === 'running') {
        const incomplete = !row.text && row.state !== 'running';
        item.append(ui(doc, 'strong', incomplete ? t.reply + ' · ' + t.partial : t.reply, 'xtools-advisor-reply'));
        const body = ui(doc, 'div', row.text || row.preview || t.awaitingReply, 'xtools-advisor-text');
        if (row.state === 'running') {
          body.dataset.preview = index;
          body.classList.toggle('is-waiting', !row.preview);
        }
        item.append(body);
      }
      if (row.feedback) item.append(original(id + '/feedback', row.uncertain ? t.attemptedFeedback : t.originalFeedback, row.feedback));
      if (row.text) {
        if (row.truncated) item.append(ui(doc, 'p', t.truncated));
        const controls = ui(doc, 'div', '', 'xtools-workflow-actions');
        if (!row.expired && !row.sent && !row.uncertain && !row.truncated && !row.skipped) {
          const send = button(doc, t.send, () => {
            if (bound?.engine === engine && window.confirm(t.confirm)) { note = undefined; void engine.forward(row); }
          });
          send.disabled = engine.busy;
          controls.append(send);
        }
        if (!row.expired && !row.sent) controls.append(button(doc, row.skipped ? t.restore : t.skip, () => { row.skipped = !row.skipped; schedule(); }));
        controls.append(button(doc, t.copy, async () => {
          try { await window.navigator.clipboard.writeText(row.text); note = 'copied'; }
          catch { note = 'copyFailed'; }
          schedule();
        }));
        item.append(controls);
      }
      records.append(item);
    }
  }
  function advisorState() {
    if (!bound) return 'unavailable';
    if (!bound.settings.primary) return 'off';
    if (bound.engine.busy) return 'consulting';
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
      consult.disabled = engine.busy;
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
    const status = [config?.primary?.id, config?.mode === 'smart' && t.smart, stateLabel(state, t)];
    entry.disabled = !bound;
    entry.title = [t.title, ...(bound ? status : [t.host]), engine?.pending ? t.handoff :
      engine?.watching && state === 'active' && waiting()].filter(Boolean).join(' · ');
    entry.setAttribute('aria-label', entry.title);
    entry.dataset.state = state;
    entry.dataset.enabled = String(Boolean(config?.primary && (config.mode !== 'smart' ||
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
      if (!bound?.settings.primary) return 'picker-no-advisor';
      return bound.settings.mode === 'smart' ? 'advisor-' + advisorState() : 'advisor-selected';
    },
    get tracking() { return Boolean(stopTracking); },
    observe(raw) {
      if (!stopTracking) return;
      guides.observe(raw);
      sessions.observe(raw);
    },
  };
}
