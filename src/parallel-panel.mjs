import { lineIcon } from './native-ui.mjs';
import { remoteIdOrigin } from './remote-identity.mjs';

const labels = {
  preparing: ['准备基线', 'Preparing baseline'], implementing: ['并行实现中', 'Implementing'],
  reviewing: ['匿名评审中', 'Blind review'], integrating: ['整合复验中', 'Validating final'],
  choose: ['请选择候选', 'Choose a candidate'], ready: ['待确认应用', 'Ready to apply'],
  applying: ['应用中', 'Applying'], applied: ['已应用', 'Applied'], cleaning: ['清理中', 'Cleaning'],
  archived: ['未应用，已保留副本', 'Copies kept without applying'],
  recovering: ['核对任务中', 'Checking run'], waiting: ['等待中', 'Waiting'], creating: ['隔离工作区', 'Preparing workspace'],
  sending: ['核对回执', 'Checking receipt'], running: ['执行中', 'Running'], queued: ['已排队', 'Queued'],
  approval: ['请在候选会话处理交互', 'Action needed in session'], checking: ['验证中', 'Testing'],
  passed: ['通过', 'Passed'], failed: ['失败', 'Failed'], stopped: ['已停止', 'Stopped'],
  Review: ['评审', 'Review'], Final: ['最终版', 'Final'],
  interrupted: ['执行中断，先检查副本和会话', 'Interrupted. Inspect copies and sessions first'],
  unknown: ['回执未知，仅核对原请求，不会重发', 'Unconfirmed. Check the original request without resending'],
  desktop: ['无法核实本机 KAP 或缺少提交回执能力', 'Local KAP or submission acknowledgements unavailable'],
  disabled: ['并行实现已停用', 'Parallel disabled'], 'feature-disabled': ['请先开启并行实现', 'Enable Parallel first'],
  session: ['需要项目根目录中的空闲会话', 'Use an idle session at the project root'],
  'remote-version': ['远端缺少文件查询或消息回执能力，请升级 Kimi Code', 'Update the remote Kimi Code for file queries and prompt receipts'],
  'remote-changed': ['远端客户端已重启，请重新核对任务', 'Remote Desktop restarted. Reconcile the original run.'],
  'remote-offline': ['设备已离线或远控已关闭，恢复后请核对原请求', 'Device offline or disconnected. Reconcile after reconnecting.'],
  'remote-permission': ['没有远端设备或目录的访问权限', 'Access to the remote device or directory was denied'],
  'remote-operation': ['远端操作失败，请检查客户端版本与目录权限', 'Remote operation failed. Check the Desktop version and folder permissions.'],
  'remote-git': ['远端分支必须干净且可读取，可改用指定文件模式', 'A clean, readable remote branch is required. Try selected files.'],
  'remote-files': ['请指定 1–24 个已有的 UTF-8 文本文件，合计不超过 96 KiB', 'Choose 1–24 existing UTF-8 files, up to 96 KiB in total'],
  'remote-write': ['请下载补丁或交给同一远端项目的新会话', 'Download the patch or hand it off to a new chat in the same remote project'],
  'remote-handoff': ['交接未完成，请检查远端附件功能或下载补丁', 'Handoff incomplete. Check remote attachments or download the patch.'],
  account: ['账号或空间已切换', 'Account or space changed'], busy: ['另一个任务正在执行', 'Another operation is running'],
  invalid: ['请检查任务、验收条件、路径、并发数和预算', 'Check the task, criteria, paths, concurrency and budget'],
  stale: ['状态已变化，请重新打开面板', 'State changed. Reopen the panel'],
  model: ['该模型不可用或有重名', 'Model unavailable or ambiguous'], branches: ['请确认创建工作树分支', 'Confirm worktree branches'],
  baseline: ['工作树与任务快照不同，已停止', 'Worktree differs from the snapshot. Stopped'],
  git: ['需要已检出的 Git 分支和项目根目录，可改用补丁模式', 'Use a checked-out Git branch at the repository root or switch to patch mode'],
  worktree: ['原生工作树未就绪，未在原目录派发', 'Native worktree not ready. Nothing sent in the source directory'],
  sensitive: ['发现疑似凭据，已阻止传递', 'Possible credentials detected. Transfer blocked'],
  'unsafe-path': ['路径、链接或文件类型不安全', 'Unsafe path, link or file type'],
  overlap: ['工作目录重叠', 'Workspace paths overlap'], empty: ['范围内没有文件', 'No files in scope'],
  'no-changes': ['没有可用差异', 'No changes'], binary: ['仅支持小型 UTF-8 文本改动', 'Only small UTF-8 text edits are supported'],
  scope: ['候选改动超出所选路径', 'Changes outside the selected paths'],
  limit: ['范围过大，请缩小文件范围或改动', 'Reduce the file scope or patch size'],
  conflict: ['文件已变化，已阻止覆盖或清理', 'Files changed. Overwrite or cleanup blocked'],
  readonly: ['文件只读，请先在原工作区签出', 'Read-only file. Check it out in the original workspace first'],
  rollback: ['回滚受阻，请检查原目录中的 .xtools-backup 文件', 'Rollback blocked. Inspect .xtools-backup files in the source'],
  tests: ['验证失败或没有通过的测试', 'Validation failed or no tests passed'],
  verdict: ['评审结果不完整，请查看评审会话', 'Incomplete verdict. Inspect the review session'],
  'no-winner': ['没有合格方案，原项目未修改', 'No acceptable result. Source unchanged'],
  rejected: ['提交被拒绝', 'Submission rejected'], cancelled: ['已取消', 'Cancelled'],
  timeout: ['超时', 'Timed out'], budget: ['预算已用尽或缺少用量数据', 'Budget reached or usage unavailable'],
  answer: ['会话未成功完成或缺少回复', 'Session failed or returned no answer'],
  operation: ['操作未完成，请检查后台、会话和目录权限', 'Check the helper, session and file permissions'],
};

export function mountParallel(window, app, { scope, language, context, request, openSession, createParent, nativeUi, savePatch, handoff: transfer }) {
  const doc = window.document;
  const t = (zh, en) => language() === 'zh' ? zh : en;
  const tr = value => labels[value]?.[language() === 'zh' ? 0 : 1] ?? value;
  const errorText = e => tr(Object.hasOwn(labels, e.message) ? e.message : 'operation');
  const name = () => t('并行实现', 'Parallel');
  function el(tag, text, cls) {
    const node = doc.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(text, callback, cls = 'xtools-workspace-button') {
    const b = el('button', text, cls);
    b.type = 'button';
    b.onclick = e => {
      e.stopPropagation();
      if (e.isTrusted && !scope.signal.aborted) callback(e);
    };
    return b;
  }
  function toggle(text) {
    const wrap = el('label', null, 'xtools-parallel-check');
    const input = el('input');
    input.type = 'checkbox';
    wrap.append(input, el('span', text));
    return { wrap, input };
  }
  const entry = button('', show, 'xtools-parallel-trigger');
  const caption = el('span');
  entry.append(lineIcon(doc, 'parallel'), caption);
  entry.setAttribute('aria-haspopup', 'dialog');
  const card = el('details', null, 'xtools-parallel-card');
  const summary = el('summary');
  const compact = el('div');
  card.append(summary, compact);
  const dialog = scope.mount(doc.body, el('dialog', null, 'xtools-prompt-dialog xtools-parallel'));
  const heading = el('header'), title = el('h2'), pane = el('div'), notice = el('p');
  heading.append(title, button('×', () => dialog.close(), 'xtools-icon-button'));
  notice.setAttribute('role', 'alert');
  dialog.append(heading, notice, pane);
  let binding, job, page, busy, pending, last, view, lost, handoff;
  function clear() {
    view?.dispose();
    view = undefined;
    pane.replaceChildren();
    notice.textContent = '';
  }
  function primary(label, action) {
    const b = button(label, action, 'xtools-workspace-button xtools-parallel-primary');
    pane.append(b);
    view = nativeUi?.replace(b, 'Button', api => api.vnode(api.Button, {
      type: 'button', size: 'md', variant: 'primary', onClick: b.onclick,
    }, { default: () => label }));
  }
  function target() {
    const current = context();
    if (createParent && current?.project && current.project.host === current.host && !current.session) return current;
    if (current?.host && remoteIdOrigin(current.session)?.host === current.host) return current;
    if (current?.session && !current.host && /^session_[\w-]+$/.test(current.session)) return current;
  }
  function current(captured) {
    return !scope.signal.aborted && captured === binding && captured?.key === target()?.key;
  }
  async function invoke(action, args = {}) {
    const captured = binding;
    if (!captured || !current(captured)) return;
    const ticket = {};
    pending = ticket;
    try {
      if (captured.host && target()?.offline && !['status', 'cancel'].includes(action)) throw new Error('remote-offline');
      const value = await request({ action, parent: captured.session, host: captured.host, scope: captured.key, ...args }, scope.signal);
      if (pending !== ticket || !current(captured)) return;
      if (value.job && value.job.host !== captured.host) throw new Error('stale');
      lost = false;
      if (Object.hasOwn(value, 'job')) job = value.job;
      return value;
    } catch (error) {
      if (pending === ticket && current(captured)) {
        lost = true;
        notice.textContent = errorText(error);
      }
    } finally { if (pending === ticket) pending = undefined; }
  }
  function setPage(value) {
    clear();
    page = value;
    title.textContent = name();
    dialog.setAttribute('aria-label', name());
    heading.lastElementChild.setAttribute('aria-label', t('关闭', 'Close'));
    if (!dialog.open) dialog.showModal();
    entry.setAttribute('aria-expanded', 'true');
  }
  async function show() {
    if (busy || !binding) return;
    if (binding.project) {
      const captured = binding;
      setPage('draft');
      pane.append(el('p', [captured.name, captured.project.root].filter(Boolean).join(' · ')), el('p', t(
        '在此项目创建一个空白主会话以存放任务卡。下一步配置任务，不会发送消息。',
        'Create an empty chat in this project for the task card. Configure the run next. No prompt will be sent.')));
      primary(t('创建主会话并配置', 'Create chat and configure'), async () => {
        if (busy || !current(captured)) return;
        const token = busy = {};
        const draft = entry.closest('.composer')?.querySelector('.ProseMirror')?.innerText?.trim() ?? '';
        const valid = () => current(captured) && busy === token && page === 'draft' && dialog.open;
        try {
          const created = await createParent(captured.project, valid);
          if (!valid() || !created?.session) return;
          handoff = { key: created.key, draft, expires: Date.now() + 15000 };
          dialog.close();
          openSession(created.session);
        } catch (error) {
          if (valid()) notice.textContent = errorText(error);
        } finally { if (busy === token) busy = undefined; }
      });
      return;
    }
    setPage('loading');
    notice.textContent = t('读取任务…', 'Reading run…');
    if (!await invoke('status') || page !== 'loading') return;
    if (job) inspect();
    else await configure();
  }
  async function configure(draft) {
    setPage('loading');
    notice.textContent = binding.host ? t('读取远端模型…', 'Loading remote models…') : t('读取本机模型…', 'Loading local models…');
    const data = await invoke('catalog');
    if (!data || page !== 'loading') return;
    setPage('config');
    if (!data.idle || !data.models.length) { notice.textContent = tr(!data.idle ? 'session' : 'model'); return; }
    const grid = () => el('div', null, 'xtools-parallel-grid');
    function field(container, label, options, initial, type = 'number') {
      const wrap = el('label', label);
      const input = el(options ? 'select' : type === 'textarea' ? 'textarea' : 'input');
      if (options) for (const [value, name] of options) input.add(new window.Option(name, value));
      else if (type === 'textarea') input.rows = 3;
      else { input.type = type; input.min = '0'; }
      if (initial != null) input.value = initial;
      wrap.append(input);
      container.append(wrap);
      return input;
    }
    const remote = Boolean(binding.host);
    if (data.host !== binding.host) { notice.textContent = tr('stale'); return; }
    pane.append(el('p', [binding.name, data.root].filter(Boolean).join(' · ')));
    if (remote) pane.append(el('p', t(
      '通过远控在此设备运行，无需远端安装 XTools。完成后下载补丁或交给同项目新会话，不自动写回。',
      'Runs on this device via Remote Control. No remote XTools required. Download the patch or hand it off to a new chat in this project. No automatic write-back.')));
    const composer = entry.closest('.composer');
    const task = field(pane, t('同一完整任务', 'Full task for every candidate'), null,
      draft ?? composer?.querySelector('.ProseMirror')?.innerText?.trim() ?? '', 'textarea');
    const acceptance = field(pane, t('统一验收条件', 'Acceptance criteria'), null, '', 'textarea');
    const context = field(pane, t('共用上下文（可选，不自动附带历史）', 'Shared context (optional, no history included)'), null, '', 'textarea');
    const settings = grid(), agents = grid(), bottom = grid();
    pane.append(settings, agents, bottom);
    const count = field(settings, t('并行数量', 'Candidates'), [2, 3, 4].map(n => [n, '×' + n]));
    const models = data.models.map(m => [m.id, m.label + ' · ' + m.provider]);
    const initial = data.models.find(m => m.id === binding.model)?.id ?? data.models[0].id;
    const judge = field(settings, t('独立评审与整合模型', 'Review and integration model'), models, initial);
    const choices = Array.from('ABCD', label => {
      const model = field(agents, t('候选 ', 'Candidate ') + label, models, initial);
      const strategy = field(agents, label + t(' 的策略', ' strategy'), [
        ['same', t('独立尝试', 'Independent')], ['small', t('最小改动', 'Minimal changes')],
        ['design', t('架构优化', 'Design')], ['speed', t('性能优先', 'Performance')],
      ]);
      return { model, strategy };
    });
    const merge = field(bottom, t('选择方式', 'Selection'), [
      ['auto', t('自动综合', 'Synthesize')], ['best', t('采用最佳候选', 'Best candidate')], ['manual', t('手动指定', 'Manual choice')],
    ]);
    const mode = field(bottom, t('工作区隔离', 'Isolation'), [
      ...(!remote || data.git ? [['git', t('原生 Git 工作树', 'Native Git worktrees')]] : []),
      ['patch', remote ? t('远端指定文件', 'Selected remote files') : t('轻量补丁', 'Scoped copies')],
      ['p4', remote ? t('P4 指定文件', 'Selected P4 files') : t('P4 独立物理副本', 'P4 physical copies')],
    ]);
    const test = field(bottom, remote ? t('远端验证依据', 'Remote verification') : t('每份实现和最终版均执行', 'Validate each candidate and final'), [
      ...(remote ? [['diff', t('仅核对实际 Diff，不运行测试', 'Verify diff only, no tests')]] : []),
      ['node', 'node --test --test-concurrency=1'], ['python', 'python -B -m unittest discover'], ['go', 'go test ./...'], ['rust', 'cargo test --offline'],
    ]);
    const concurrency = field(bottom, t('同时执行上限', 'Concurrency'), null, 2);
    const minutes = field(bottom, t('每次超时（分钟）', 'Minutes per attempt'), null, 30);
    const calls = field(bottom, t('提交次数上限（含评审与重试）', 'Prompt cap including retries'), null, 8);
    const tokens = field(bottom, t('Token 软上限（0 不限）', 'Soft token cap (0 unlimited)'), null, 0);
    const paths = field(pane, remote ? tr('remote-files') + t('，每行一个相对路径', '. One relative path per line.') :
      t('相对路径，每行一个。留空复制整个目录（最多 192 MiB）', 'Relative paths, one per line. Blank copies the directory (192 MiB max)'), null, '', 'textarea');
    const branches = toggle(t('允许 Kimi 为候选、评审和整合创建所需的独立 Git 分支与工作树。', 'Allow Kimi to create separate Git branches and worktrees as needed for candidates, review and integration.'));
    const consent = toggle(remote ? t(
      '我信任此设备和项目，允许创建远端会话与工作目录、按选择验证，并向所选模型发送任务、指定文件、差异和验证摘要。消耗远端额度，副本不是系统沙箱。',
      'I trust this device and project. Create remote chats and folders, run the selected checks and send the task, selected files, diffs and check summaries to the models. Uses remote quota. Copies are not OS sandboxes.') :
      t('我信任此项目，允许在副本运行测试，并向所选模型发送任务、差异和验证摘要。会消耗额度，副本不提供系统级沙箱。', 'I trust this project. Run its tests and send the task, diffs and test summaries to the selected models. Uses quota. Copies are not OS sandboxes.'));
    const hint = el('p');
    function update() {
      choices.forEach(({ model, strategy }, i) => { model.parentNode.hidden = strategy.parentNode.hidden = i >= +count.value; });
      concurrency.max = count.value;
      if (+concurrency.value > +count.value) concurrency.value = count.value;
      branches.wrap.hidden = mode.value !== 'git';
      paths.parentNode.hidden = mode.value === 'git';
      if (remote) {
        hint.textContent = (mode.value === 'git' ? t('须保持远端 Git 分支干净。', 'Keep the remote Git branch clean.') :
          t('仅发送指定文件内容。每个候选在远端独立空目录中重建改动文件，目录和会话会保留。', 'Only selected file contents are shared. Each candidate recreates changed files in a separate empty folder on the device. Chats and folders are retained.')) +
          (test.value === 'diff' ? '' : t(' 选择测试时会核对远端 Shell 调用与输出，请在候选会话处理审批。', ' Checks use remote Shell calls and output. Handle approvals in each chat.'));
        return;
      }
      hint.textContent = mode.value === 'p4' ? t('复制可见文件，不连接 P4 服务器。写回前请自行签出只读文件。', 'Copies visible files without a P4 server connection. Check out read-only files before applying.') :
        t('可在候选会话审批工具。用量按已上报数据累计，运行中可能超出。', 'Handle approvals in each session. Reported usage may lag behind running turns.');
    }
    count.onchange = mode.onchange = test.onchange = update;
    update();
    pane.append(hint, branches.wrap, consent.wrap);
    primary(t('开始并行实现', 'Start Parallel'), () => {
      if (mode.value === 'git' && !branches.input.checked) { notice.textContent = tr('branches'); return; }
      if (remote && mode.value !== 'git' && !paths.value.trim()) { notice.textContent = tr('remote-files'); return; }
      if (!consent.input.checked || !task.value.trim() || !acceptance.value.trim()) {
        notice.textContent = t('请填写任务、验收条件并确认授权。', 'Enter the task and criteria, then confirm consent.');
        return;
      }
      void act('start', { run: window.crypto.randomUUID(), previous: job?.id ?? null, config: {
        ...(remote && { remote, workspace: data.workspace, root: data.root }),
        task: task.value, context: context.value, acceptance: acceptance.value, paths: mode.value === 'git' ? '' : paths.value,
        candidates: choices.slice(0, +count.value).map(c => ({ model: c.model.value, strategy: c.strategy.value })),
        judge: judge.value, merge: merge.value, mode: mode.value, test: test.value, concurrency: +concurrency.value,
        minutes: +minutes.value, calls: +calls.value, tokens: +tokens.value, branches: branches.input.checked, confirm: true, zh: language() === 'zh',
      } });
    });
    task.focus();
  }
  async function act(action, args = {}) {
    if (busy || !binding) return;
    const captured = binding;
    const token = busy = {};
    notice.textContent = t('正在处理…', 'Working…');
    const result = await invoke(action, { run: job?.id, epoch: job?.epoch, ...args });
    if (busy !== token) return;
    if (action === 'handoff' && result?.verified) {
      const valid = () => current(captured) && busy === token && page === 'confirm' && dialog.open && !target()?.offline;
      try {
        if (valid()) await transfer(job, captured.session, valid);
      } catch {
        if (valid()) notice.textContent = tr('remote-handoff');
      } finally { if (busy === token) busy = undefined; }
      return;
    }
    busy = undefined;
    if (result) {
      if (action === 'start') card.open = true;
      if (dialog.open) inspect();
      refresh();
    } else if (!dialog.open && lost) { page = 'error'; dialog.showModal(); }
  }
  function confirm(action, row, text) {
    setPage('confirm');
    const git = job.mode === 'git' && ['review', 'retry', 'choose'].includes(action);
    pane.append(el('h3', text), el('p', [binding.name, job.root].filter(Boolean).join(' · ')));
    if (action === 'apply') pane.append(el('pre', job.final.diff), el('p', t('只写入以上改动，保留 Git 暂存区，不提交。', 'Apply only these changes. Leave the index untouched. No commit.')));
    else if (action === 'handoff') pane.append(el('pre', job.final.diff), el('p', t(
      '将重新核对源项目和最终差异，在同一远端项目新建会话并附上补丁草稿。由你检查并发送。',
      'Recheck the source and final diff, then attach the patch to a draft in a new chat in this remote project. Review and send it yourself.')));
    else if (action === 'archive') pane.append(el('p', t('结束本次选择，不写回原项目。保留任务记录和工作副本。', 'Finish without applying changes. Keep the run record and working copies.')));
    else if (action === 'clean') pane.append(el('p', t('仅清理已验证且内容未变的普通副本。保留快照、未确认改动和原生工作树。', 'Remove only unchanged verified copies. Keep snapshots, uncertain work and native worktrees.')));
    else pane.append(el('p', t('重试或重新评审将消耗额外额度。恢复仅核对原请求并复验。', 'Retries and new reviews use quota. Recovery checks the original request and reruns validation only.')));
    if (git) pane.append(el('p', t('此次操作允许创建新的原生 Git 分支和工作树。', 'This allows new native Git branches and worktrees.')));
    pane.append(button(t('返回', 'Back'), inspect));
    primary(t('确认', 'Confirm') + ' · ' + text, () => act(action, { confirm: true, id: row?.id, branches: git, digest: job.final?.digest }));
  }

  function phaseLabel() {
    return job.host && job.phase === 'ready' ? t('远端补丁待查看', 'Remote patch ready') : tr(job.phase);
  }
  function inspect() {
    setPage('detail');
    render(pane, true);
  }
  function render(container, full) {
    const passed = job.candidates.filter(r => r.state === 'passed');
    const uncertain = [...job.candidates, job.judge, job.final].some(row => row?.state === 'unknown');
    const choice = (action, row, label) => button(label, () => confirm(action, row, label));
    if (full) {
      container.append(el('h3', job.task), el('p', job.acceptance), el('p', [binding.name, job.root].filter(Boolean).join(' · ')),
        el('p', [phaseLabel(), job.used + '/' + job.calls + t(' 次提交', ' prompts'), job.total + (job.tokens ? '/' + job.tokens : '') + ' tokens'].join(' · ')));
      if (job.verdict) {
        container.append(el('strong', t('评审推荐 ', 'Review recommendation ') + (job.verdict.winner || '—') + ' · ' + job.verdict.reason));
        if (job.selected) container.append(el('p', (job.merge === 'manual' ? t('手动选择 ', 'Manual choice ') :
          t('整合基线 ', 'Integration base ')) + job.selected));
        container.append(el('p', job.verdict.borrow), el('p', t('评分顺序为正确性、覆盖、回归安全、可维护性、性能、范围', 'Scores cover correctness, coverage, regression safety, maintainability, performance and scope')));
      }
    }
    if (job.error) container.append(el('p', tr(job.error), 'xtools-parallel-error'));
    const rows = [...job.candidates, job.judge, job.final, ...(full ? job.history : [])].filter(Boolean);
    for (const row of rows) {
      const line = el('section');
      const elapsed = row.started ? Math.max(0, Math.round(((row.finished ?? Date.now()) - row.started) / 1000)) + 's' : '';
      const historical = job.history.includes(row);
      const label = (historical ? t('上次 ', 'Previous ') : '') + tr(row.label);
      const state = row.state === 'passed' && row.validation?.kind === 'diff' ? t('已核对 Diff，未测试', 'Diff checked, untested') :
        row.state === 'passed' && row.validation?.kind === 'remote-tool' ? t('已核对远端测试记录', 'Remote test record checked') : tr(row.state);
      const title = el('strong', label + ' · ' + state);
      line.dataset.state = row.state;
      line.append(title, el('span', [row.model, row.steps != null && (row.steps + t(' 步', ' steps')),
        elapsed, (row.usage?.total ?? '—') + ' tokens'].filter(Boolean).join(' · ')));
      if (row.session) line.append(button(t('打开会话', 'Open chat'), () => { dialog.close(); openSession(row.session); }));
      if (job.candidates.includes(row)) {
        if (job.active && !['failed', 'passed', 'unknown', 'stopped'].includes(row.state)) {
          line.append(button(t('取消', 'Cancel'), () => act('cancel', { id: row.id })));
        } else if (full && !job.active && !uncertain && ['ready', 'failed', 'choose'].includes(job.phase)) {
          if (['failed', 'stopped'].includes(row.state)) line.append(choice('retry', row, t('重试 ', 'Retry ') + label));
          if (row.state === 'passed' && job.verdict?.winner) line.append(choice('choose', row, t('采用 ', 'Use ') + label));
        }
      }
      if (row.error) line.append(el('p', tr(row.error), 'xtools-parallel-error'));
      if (full && (row.root || row.answer || row.diff || row.validation)) {
        const detail = el('details');
        detail.dataset.id = row.id;
        detail.append(el('summary', row === job.final ? t('最终 Diff 与复验', 'Final diff and checks') : t('说明、Diff 与验证', 'Notes, diff and checks')));
        const scores = !historical && job.verdict?.scores[row.label];
        if (scores) detail.append(el('strong', scores.join(' / ')));
        if (row.root) detail.append(el('p', row.root));
        if (row.tools?.length) detail.append(el('pre', row.tools.map(item =>
          [item.step ?? '–', item.name, item.status].join(' · ')).join('\n')));
        if (row.answer) detail.append(el('p', row.answer));
        if (row.diff) detail.append(el('pre', row.diff));
        if (row.validation) detail.append(el('pre', row.validation.command + (row.validation.ms == null ? '' : ' · ' + row.validation.ms + 'ms') + '\n' + row.validation.log));
        line.append(detail);
      }
      container.append(line);
    }
    if (!full) container.append(button(t('查看详情', 'Details'), show));
    if (job.phase === 'implementing' && passed.length) container.append(button(t('停止其余并评审', 'Stop others and review'), () => act('finish')));
    if (full && !job.active) {
      if (job.phase === 'ready' && job.host) {
        container.append(button(t('下载补丁', 'Download patch'), () => savePatch(job)));
        primary(t('交给远端新会话', 'Hand off to remote chat'), () => confirm('handoff', null, t('在远端创建交接草稿', 'Create remote draft')));
      } else if (job.phase === 'ready') primary(t('查看并应用最终 Diff', 'Review and apply final diff'), () => confirm('apply', null, t('应用到原项目', 'Apply to source')));
      if (job.phase === 'interrupted' || uncertain) container.append(choice('recover', null, t('核对原请求', 'Check original requests')));
      else if (job.phase === 'failed' && passed.length) container.append(choice('review', null, t('重新评审', 'Review again')));
      if (job.phase === 'applied' && !job.cleaned) container.append(choice('clean', null, t('清理副本', 'Clean copies')));
      if (['choose', 'ready'].includes(job.phase)) container.append(choice('archive', null, t('保留副本并结束', 'Finish without applying')));
      if (!uncertain && ['failed', 'applied', 'archived'].includes(job.phase)) container.append(button(t('新任务', 'New run'), () => configure()));
    }
  }
  function refresh() {
    if (!job) { card.remove(); return; }
    summary.textContent = [name(), binding.name, phaseLabel(), job.task.slice(0, 90)].filter(Boolean).join(' · ');
    compact.replaceChildren();
    render(compact, false);
    if (page === 'detail' && dialog.open && !busy) {
      const open = [...pane.querySelectorAll('details[open]')].map(d => d.dataset.id);
      const focus = [...pane.querySelectorAll('button')].indexOf(doc.activeElement);
      const scroll = dialog.scrollTop;
      inspect();
      for (const d of pane.querySelectorAll('details')) d.open = open.includes(d.dataset.id);
      if (focus >= 0) pane.querySelectorAll('button')[focus]?.focus({ preventScroll: true });
      dialog.scrollTop = scroll;
    }
    paint();
  }
  async function sync() {
    if (binding?.session && !busy && !pending && await invoke('status')) refresh();
  }
  function paint() {
    const next = target();
    if (next?.key !== binding?.key) {
      binding = next;
      pending = busy = job = lost = undefined;
      if (dialog.open) dialog.close();
      card.remove();
      card.open = false;
      void sync();
    }
    const toolbar = [...app.querySelectorAll('.composer .toolbar-right')].find(node => !node.closest('.sc-composer'));
    if (!toolbar || !binding) { entry.remove(); card.remove(); return; }
    if (entry.parentNode !== toolbar) toolbar.prepend(entry);
    if (handoff && (handoff.expires < Date.now() || binding.session && handoff.key !== binding.key)) handoff = undefined;
    if (handoff && handoff.key === binding.key && !dialog.open) {
      const { draft } = handoff;
      handoff = undefined;
      void configure(draft);
    }
    const composer = toolbar.closest('.composer');
    const compactMode = composer.clientWidth < 700;
    const label = t('并行', 'Parallel') + ' ×' + (job?.candidates.length ?? 2);
    entry.title = label;
    entry.setAttribute('aria-label', label);
    const value = compactMode ? '×' + (job?.candidates.length ?? 2) : label;
    if (caption.textContent !== value) caption.textContent = value;
    if (job && card.parentNode !== composer) composer.prepend(card);
    if (last !== language()) { last = language(); if (job) refresh(); }
  }
  scope.listen(dialog, 'keydown', e => e.stopPropagation());
  scope.listen(dialog, 'close', () => {
    if (dialog.open) return;
    entry.setAttribute('aria-expanded', 'false');
    page = undefined;
    clear();
  });
  scope.listen(window, 'resize', paint);
  if (window.ResizeObserver) {
    const observer = new window.ResizeObserver(paint);
    observer.observe(app);
    scope.own(() => observer.disconnect());
  }
  scope.interval(window, () => { if (job?.active || lost) return sync(); }, 2000);
  scope.own(() => { clear(); entry.remove(); card.remove(); });
  return { paint, open: show };
}
