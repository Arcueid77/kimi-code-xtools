import test from 'node:test';
import assert from 'node:assert/strict';
import { duplicateWorkspaces, pathKey } from '../src/workspace.mjs';
import { remoteHost, remoteId } from '../src/remote-identity.mjs';

test('duplicate groups distinguish hosts, drives, UNC roots and case-sensitive POSIX paths', () => {
  const a = remoteHost('account', 'a');
  const b = remoteHost('account', 'b');
  const input = [
    { id: 'one', root: 'C:\\Users\\Example\\', sessionCount: 40 },
    { id: 'two', root: 'c:/users/EXAMPLE', sessionCount: 0 },
    { id: 'three', root: 'D:/users/Example' },
    { id: 'ssh', hostId: 'ssh', root: 'C:/users/example' },
    { id: remoteId(a, 'one'), root: '/home/Demo/' },
    { id: remoteId(a, 'two'), hostId: a, root: '/home/Demo', sessionCount: 2 },
    { id: remoteId(a, 'three'), hostId: a, root: '/home/demo' },
    { id: remoteId(b, 'one'), hostId: b, root: '/home/Demo' },
  ].map(Object.freeze);
  const [local, remote, extra] = duplicateWorkspaces(input, [input[0], input[4]]);
  assert.equal(extra, undefined);
  assert.equal(local.host, null);
  assert.deepEqual([...local.records], [['one', 40], ['two', 0]]);
  assert.equal(remote.host, a);
  assert.deepEqual([...remote.records], [['one', null], ['two', 2]]);
  assert.equal(pathKey('\\\\HOST\\Repo\\'), pathKey('//host/repo'));
  assert.notEqual(pathKey('/home/a\\b'), pathKey('/home/a/b'));
  assert.equal(pathKey('/'), '/');
});

test('count an implicit workspace once and prefer native counts over loaded pages', () => {
  const first = Object.freeze({ id: 'a', root: '/pkg', sessionCount: 4 });
  assert.deepEqual(duplicateWorkspaces([first], [first]), []);
  const rows = duplicateWorkspaces([first], [{ ...first, sessionCount: 12 }, { id: 'b', root: '/pkg/', kind: 'implicit' }]);
  assert.deepEqual([...rows[0].records], [['a', 12], ['b', null]]);
});
