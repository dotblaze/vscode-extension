'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { applicationRoot, discoverProjects, resolveContext, contextKey, validateDimension } = require('../blade/projectContext');

test('project contexts require explicit ambiguity resolution and validate dimensions', () => {
  const project = path.resolve('App.csproj');
  const other = path.resolve('Other.csproj');
  assert.deepEqual(resolveContext([project]), { project, configuration: 'Debug', targetFramework: '' });
  assert.throws(() => resolveContext([project, other]), /Multiple projects/);
  assert.throws(() => resolveContext([other], { project, configuration: 'Debug', targetFramework: '' }), /no longer/);
  const selected = resolveContext([project, other], { project: other, configuration: ' Release ', targetFramework: 'net10.0' });
  assert.equal(selected.configuration, 'Release');
  assert.notEqual(contextKey(selected), contextKey({ ...selected, configuration: 'Debug' }));
  for (const value of ['a;b', '../release', '', 'x\nTargetFramework=net8.0']) assert.ok(validateDimension(value));
  assert.ok(validateDimension('net10.0;Foo=bar', true));
  assert.equal(validateDimension('', true), undefined);
});

test('project discovery is contained and independent for each app root', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dotblaze-context-'));
  try {
    const app = path.join(root, 'app');
    await fs.mkdir(app);
    const project = path.join(app, 'App.csproj');
    await fs.writeFile(project, '<Project />');
    await fs.mkdir(path.join(app, 'NotAFile.csproj'));
    assert.deepEqual(await discoverProjects(app, root), [project]);
    assert.equal(applicationRoot(path.join(app, 'resources/views/home.blade.html'), root), app);
    assert.equal(applicationRoot(path.join(root, 'other/resources/views/a.blade.html'), app), undefined);
    await assert.rejects(discoverProjects(root, app), /inside/);
    const outside = path.join(root, 'Outside.csproj');
    await fs.writeFile(outside, '<Project />');
    try { await fs.symlink(outside, path.join(app, 'Linked.csproj')); }
    catch (error) { if (error.code !== 'EPERM') throw error; }
    assert.deepEqual(await discoverProjects(app, root), [project]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('Blade icon assets and context command are packaged manifest contributions', async () => {
  const manifest = require('../../package.json');
  assert.ok(manifest.contributes.commands.some(item => item.command === 'dotblaze.selectProjectContext'));
  for (const theme of ['light', 'dark']) {
    const icon = path.resolve(__dirname, '../..', manifest.contributes.languages[0].icon[theme]);
    assert.match(await fs.readFile(icon, 'utf8'), /<svg\b/);
  }
});
