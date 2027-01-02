import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { indexParallelRuns, parallelCopies } from '../src/parallel-sidebar.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';
import { orderWithParents } from '../src/sidebar-tools.mjs';

function fixture(host) {
  const scoped = id => host ? remoteId(host, id) : id;
  const child = { label: 'A', id: randomUUID(), session: scoped('session_A'), copy: true };
  const run = { id: randomUUID(), workspace: scoped('project'), parent: scoped('session_main'), host, children: [child] };
  const name = host ? '.kimi-xtools-parallel-' + child.id : child.id;
  const root = host ? '/home/me/' + name : 'C:\\Users\\me\\.kimi-xtools-parallel\\' + run.id + '\\' + child.id;
  const raw = { id: scoped('candidate'), kind: 'implicit', hostId: host, root, name, sessionCount: 1 };
  const { kind, ...workspace } = raw;
  const session = { workspaceId: raw.id, id: child.session, title: 'Parallel · A · ' + run.id.slice(0, 8) };
  return { run, raw, workspace, session, child };
}

for (const host of [undefined, remoteHost('account', 'one')]) {
  test('parallel parents share activity and manual order without changing native pagination ' + (host ? 'remote' : 'local'), () => {
    const scoped = id => host ? remoteId(host, id) : id;
    const rows = [300, 100].map(at => ({ id: scoped('session_' + at), updatedAt: at }));
    const more = {};
    const items = [...rows.map(row => ({ dataset: { sessionId: row.id } })), more];
    let moves = 0;
    const list = {
      querySelector: () => more,
      querySelectorAll: () => items.filter(n => n !== more),
      insertBefore(node, anchor) {
        assert.ok(parents.includes(node));
        moves++;
        items.splice(items.indexOf(node), 1);
        items.splice(items.indexOf(anchor), 0, node);
      },
    };
    const parents = [50, 200].map(created => ({
      dataset: { sessionId: scoped('session_' + created), xtoolsParentCreated: String(created) },
      parentElement: list, ownerDocument: {}, get nextElementSibling() { return items[items.indexOf(this) + 1] ?? null; },
    }));
    for (const node of [...items.slice(0, -1), ...parents]) {
      node.toggleAttribute = (key, value) => {
        assert.equal(key, 'data-xtools-page-overflow');
        node.overflow = value;
      };
    }
    items.push(...parents);
    const check = (expected, order, details) => {
      const { native, ordered } = orderWithParents(rows, parents, order, details);
      assert.equal(native, rows);
      assert.deepEqual(ordered.map(r => r.id), expected.map(at => scoped('session_' + at)));
      assert.deepEqual(items.map(n => n.dataset?.sessionId), [...ordered.map(r => r.id), undefined]);
    };
    check([300, 200, 100, 50]);
    const first = moves;
    check([300, 200, 100, 50]);
    assert.equal(moves, first);
    const parent = parents[0].dataset.sessionId;
    check([50, 300, 200, 100], undefined, new Map([[parent, { updatedAt: new Date(500).toISOString() }]]));
    check([300, 50, 200, 100], { moves: [[parent, rows[0].id, true]] });
    check([300, 50, 100, 200], [parent, parents[1].dataset.sessionId]);
    const workspace = { id: scoped('project'), hostId: host };
    const props = { group: { workspace, sessions: rows, initialCount: 2 } };
    const page = (expected, order) => {
      orderWithParents(rows, parents, order, undefined, props);
      assert.deepEqual(items.filter(n => n !== more && !n.overflow).map(n => n.dataset.sessionId),
        expected.map(at => scoped('session_' + at)));
    };
    page([300, 200]);
    page([300, 50], { moves: [[parent, rows[0].id, true]] });
    props.activeId = parent;
    page([300, 200]); // No extra slot for a supplemental row.
    props.activeId = rows[1].id;
    page([300, 200, 100]);
    props.activeId = undefined;
    props.visibleLimit = id => { assert.equal(id, workspace.id); return 5; };
    props.group.hasMore = true; // wait for native history before filling the new page
    page([300, 200]);
    props.group.hasMore = false;
    page([300, 200, 100, 50]);
    props.visibleLimit = () => undefined;
    page([300, 200]);
    rows.push({ id: scoped('session_1'), updatedAt: 1 });
    items.splice(-1, 0, { dataset: { sessionId: rows.at(-1).id } });
    check([300, 200, 100, 50, 1]);
  });

  test('1.9 resolves untyped parallel workspace views without hiding user projects ' + (host ? 'remote' : 'local'), () => {
    const { run, raw, workspace, session, child } = fixture(host);
    const index = indexParallelRuns([run], [{ id: host }]);
    const hidden = (entry = raw, rows = [session], group = { workspace, sessions: rows }) =>
      parallelCopies(index, [entry], rows, new Map([[raw.id, group]])).has(raw.id);
    assert.ok(hidden());
    assert.ok(hidden(raw, [])); // New hidden candidate, or sessions still loading.
    assert.ok(!hidden({ ...raw, kind: 'explicit' }));
    assert.ok(!hidden({ ...raw, name: 'My project' }));
    assert.ok(!hidden({ ...raw, root: '/work/' + raw.name }));
    assert.ok(!hidden({ ...raw, hostId: 'native-ssh' }));
    assert.ok(!hidden({ ...raw, sessionCount: 2 }));
    assert.ok(!hidden({ ...raw, additionalDirs: ['another'] }));
    assert.ok(!hidden(raw, [session], { workspace, sessions: [session], hasMore: true }));
    assert.ok(!hidden(raw, [{ ...session, title: 'My chat' }]));
    assert.ok(!hidden(raw, [{ ...session, id: 'session_unrelated' }]));
    assert.ok(!hidden(raw, [session, { ...session, id: 'session_unrelated' }]));
    assert.equal(index.children.get(child.session).task.parent, run.parent);
    if (host) {
      assert.equal(indexParallelRuns([run], []).tasks.size, 0);
      assert.equal(indexParallelRuns([{ ...run, workspace: 'local' }], [{ id: host }]).tasks.size, 0);
      const other = remoteHost('account', 'two');
      assert.equal(indexParallelRuns([{ ...run, children: [{ ...child, session: remoteId(other, 'session_A') }] }],
        [{ id: host }, { id: other }]).children.size, 0);
    }
  });
}
