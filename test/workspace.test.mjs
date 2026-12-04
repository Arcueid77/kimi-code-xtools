import assert from 'node:assert/strict';
import test from 'node:test';
import { openStandaloneDraft, standaloneRoot } from '../src/workspace.mjs';

test('registers and opens one dedicated local directory without selecting the current project', async () => {
  const home = 'C:\\Users\\Example';
  const root = standaloneRoot(home);
  const calls = [];
  const store = {
    fsHome: home,
    workspaces: [
      { id: 'default', root: 'D:\\work', additionalDirs: [] },
      { id: 'remote', root, hostId: 'ssh', additionalDirs: [] },
    ],
    async mkdirFs(path) { calls.push(['mkdir', path]); },
    async createWorkspace({ paths, name }) {
      calls.push(['create', paths, name]);
      const workspace = { id: 'xt', root: paths[0], additionalDirs: [] };
      this.workspaces.push(workspace);
      return workspace;
    },
    openWorkspaceDraft(id, settings) {
      calls.push(['draft', id, settings]);
      return true;
    },
  };
  await openStandaloneDraft(store, '无项目');
  await openStandaloneDraft(store, '无项目');
  assert.deepEqual(calls, [
    ['mkdir', root], ['create', [root], '无项目'], ['draft', 'xt', { entry: 'newChat' }],
    ['draft', 'xt', { entry: 'newChat' }],
  ]);
});

test('accepts retry after a previous attempt created the directory', async () => {
  const root = standaloneRoot('/Users/example');
  const store = {
    fsHome: '/Users/example',
    workspaces: [],
    async mkdirFs() { throw new Error('already exists'); },
    async browseFs() { return { path: root }; },
    async createWorkspace() { return { id: 'xt', root, additionalDirs: [] }; },
    openWorkspaceDraft() { return true; },
  };
  assert.equal(await openStandaloneDraft(store, 'No project'), 'xt');
});
