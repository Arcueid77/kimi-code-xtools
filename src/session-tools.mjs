const copy = {
  zh: { title: '会话工具', export: '批量导出', local: '本机', host: '设备', query: '查找会话', archive: '会话范围', active: '未归档', archived: '已归档',
    next: '加载更多', empty: '没有符合条件的会话。', failed: '无法读取会话。', done: (ok, failed) => `已导出 ${ok} 个会话，失败 ${failed} 个。`,
    download: (count) => `导出 ${count} 个会话`, exporting: '正在导出…', cached: '离线缓存', exportError: '无法生成导出文件。',
  },
  en: { title: 'Conversation tools', export: 'Batch export', local: 'This computer', host: 'Device', query: 'Find chats', archive: 'Conversations', active: 'Active', archived: 'Archived',
    next: 'Load more', empty: 'No matching chats.', failed: 'Could not read chats.', done: (ok, failed) => `Exported ${ok} chats. ${failed} failed.`,
    download: (count) => `Export ${count} chats`, exporting: 'Exporting…', cached: 'Offline cache', exportError: 'Could not build the export file.',
  },
};

export function createSessionTools({ window, language, identity, devices, list, exportBatch }) {
  const document = window.document;
  const root = document.createElement('section');
  root.dataset.xtoolsSection = 'sessions';
  root.setAttribute('aria-labelledby', 'xtools-session-tools-title');
  root.hidden = true;
  root.innerHTML = `<h2 id="xtools-session-tools-title"></h2><h3 data-export-title></h3>
    <div class="xtools-request-filters">
      <label><span data-host-label></span><select name="host"></select></label>
      <label><span data-archive-label></span><select name="archive"><option value="active"></option><option value="archived"></option></select></label>
      <label><span data-query-label></span><input name="query" type="search"></label>
    </div>
    <div class="xtools-workspace-group xtools-export-list"></div>
    <p class="xtools-workspace-note" role="status"></p>
    <div class="xtools-request-footer">
      <button type="button" class="xtools-workspace-button" data-more></button>
      <button type="button" class="xtools-workspace-button xtools-workspace-primary" data-download></button>
    </div>`;
  const find = (selector) => root.querySelector(selector);
  const host = find('select[name="host"]');
  const archive = find('select[name="archive"]');
  const search = find('input[name="query"]');
  const selected = new Map();
  let visible = false;
  let knownHosts;
  let rows = [];
  let cursor;
  let reading;
  let exporting;
  let timer;
  let scopeKey;
  let status;
  let painted;

  function paint() {
    const locale = language();
    const strings = copy[locale] ?? copy.en;
    const hosts = [['', strings.local], ...devices().filter((device) => device.selected).map((device) => [device.hostId, device.name])];
    const encodedHosts = JSON.stringify(hosts);
    if (knownHosts !== encodedHosts) {
      const active = host.value;
      host.replaceChildren(...hosts.map(([value, text]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = text;
        return option;
      }));
      host.value = hosts.some(([id]) => active === id) ? active : '';
      knownHosts = encodedHosts;
      if (visible && active && active !== host.value) void refresh();
    }
    find('h2').textContent = strings.title;
    find('[data-export-title]').textContent = strings.export;
    find('[data-host-label]').textContent = strings.host;
    find('[data-archive-label]').textContent = strings.archive;
    find('[data-query-label]').textContent = strings.query;
    for (const option of archive.options) option.textContent = strings[option.value];
    find('[role="status"]').textContent = status?.results ? strings.done(...status.results) : status?.key ? strings[status.key] : '';
    const more = find('[data-more]');
    more.textContent = strings.next;
    more.hidden = !cursor;
    more.disabled = Boolean(reading);
    const download = find('[data-download]');
    download.textContent = exporting ? strings.exporting : strings.download(selected.size);
    download.disabled = !selected.size || Boolean(exporting);
    const key = JSON.stringify([locale, rows]);
    if (key !== painted) {
      painted = key;
      find('.xtools-export-list').replaceChildren(...rows.map((row) => {
        const label = document.createElement('label');
        label.className = 'xtools-export-row';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = selected.has(row.id);
        const title = document.createElement('span');
        title.textContent = row.title || row.id;
        const detail = [row.project, row.host, row.cached ? strings.cached : ''].filter(Boolean).join(' · ');
        const small = document.createElement('small');
        small.textContent = detail;
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) selected.set(row.id, row);
          else selected.delete(row.id);
          paint();
        });
        label.append(checkbox, title, small);
        return label;
      }));
    }
  }

  async function refresh(next) {
    reading?.abort();
    const pending = new AbortController();
    reading = pending;
    status = undefined;
    if (!next) { rows = []; cursor = undefined; }
    paint();
    try {
      const data = await list({ host: host.value, archived: archive.value === 'archived', query: search.value.trim(), cursor: next, signal: pending.signal });
      if (pending.signal.aborted) return;
      rows = [...new Map([...rows, ...data.rows].map((item) => [item.id, item])).values()];
      cursor = data.next;
      if (!rows.length) status = { key: 'empty' };
    } catch { if (!pending.signal.aborted) status = { key: 'failed' }; }
    finally { if (pending === reading) { reading = undefined; paint(); } }
  }

  async function download() {
    const controller = new AbortController();
    exporting = controller;
    status = undefined;
    paint();
    try {
      const result = await exportBatch([...selected.values()], controller.signal);
      if (!controller.signal.aborted) status = { results: [result.filter((item) => item.file).length, result.filter((item) => !item.file).length] };
    } catch { if (!controller.signal.aborted) status = { key: 'exportError' }; }
    finally { exporting = undefined; paint(); }
  }

  host.onchange = archive.onchange = () => void refresh();
  search.oninput = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void refresh(), 250); };
  find('[data-more]').onclick = () => void refresh(cursor);
  find('[data-download]').onclick = () => void download();
  return { root, visible(open) {
    if (open === visible) return;
    visible = open;
    if (visible) { paint(); void refresh(); }
    else { window.clearTimeout(timer); reading?.abort(); }
  }, render() {
    const next = JSON.stringify(identity());
    if (scopeKey !== next) {
      scopeKey = next;
      selected.clear(); rows = []; cursor = undefined; status = undefined;
      exporting?.abort();
      reading?.abort();
      if (visible) void refresh();
    }
    if (visible) paint();
  }, dispose() {
    window.clearTimeout(timer);
    reading?.abort();
    exporting?.abort();
  } };
}
