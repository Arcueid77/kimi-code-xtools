import test from 'node:test';
import assert from 'node:assert/strict';
import { envTemplate, projectFilePath, accessProjectFiles } from '../src/project-files.mjs';

test('template names are exact leaves, not sensitive configs, directories or path fragments', () => {
  for (const name of ['.env.example', '.env.dev.example', '.env.test.local.sample', '.env.template', '.ENV.DIST']) {
    assert.equal(envTemplate(name), true, name);
    assert.equal(projectFilePath('/app', name), undefined);
    assert.equal(projectFilePath('/app', 'dir/' + name, true), '/app/dir/' + name);
    assert.equal(projectFilePath('/app', name + '/file', true), undefined);
  }
  for (const name of ['.env', '.env.local', '.env.example.local', '.env.dev', '.env.production', '.env.secret',
    '.env.template.txt', '.env..sample', '.env.a/b.dist', '.env.a\\b.dist', '.env.ok:evil.sample', '.env.example\n']) {
    assert.equal(envTemplate(name), false, name);
    assert.equal(projectFilePath('/app', name, true), undefined, name);
  }
});

test('listing filters hidden entries even when KAP returns all and previews mask values', async () => {
  const text = 'PASSWORD=superprivate';
  const signal = new AbortController().signal;
  const kap = async (path, { raw }) => raw ? new Response(text) : {
    items: ['.env', '.env.local', '.env.a.example', '.git', '.env.sample'].map(name => ({
      name, path: name, etag: 'abc', size: text.length, kind: name === '.env.sample' ? 'directory' : 'file',
    })),
  };
  const access = (templates, path) => accessProjectFiles(kap, '/app', { templates, action: path ? 'read' : 'list', path }, signal);
  assert.deepEqual((await access(false)).items, []);
  assert.deepEqual((await access(true)).items.map(e => e.name), ['.env.a.example']);
  await assert.rejects(access(false, '.env.a.example'));
  await assert.rejects(access(true, '.env.local'));
  const view = await access(true, '.env.a.example');
  assert.equal(view.redacted, true);
  assert.doesNotMatch(view.text, /superprivate/);
});
