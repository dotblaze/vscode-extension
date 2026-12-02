'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { packageViews } = require('../blade/packageViews');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dotblaze-packages-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'App.csproj');
  const cache = path.join(root, 'cache');
  const packageRoot = path.join(cache, 'acme.courier/1.0.0');
  const files = ['tools/dotblaze/views/vendor/courier/components/alert.blade.html', 'tools/dotblaze/views/components/ui/button.blade.html'];
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(packageRoot, file)), { recursive: true });
    await fs.writeFile(path.join(packageRoot, file), '<p>Package</p>');
  }
  const assets = { project: { restore: { projectPath: project } }, packageFolders: { [cache]: {} },
    targets: { 'net10.0': { 'Acme.Courier/1.0.0': {} } },
    libraries: { 'Acme.Courier/1.0.0': { type: 'package', path: 'acme.courier/1.0.0', files } } };
  const assetsFile = path.join(root, 'obj/project.assets.json');
  await fs.mkdir(path.dirname(assetsFile));
  const save = () => fs.writeFile(assetsFile, JSON.stringify(assets));
  await save();
  return { root, project, packageRoot, assets, assetsFile, files, save };
}

test('installed component sources provide authoritative names and navigable paths', async t => {
  const f = await fixture(t);
  const views = await packageViews(f.project);
  assert.deepEqual(views.map(v => v.component), ['courier::alert', 'ui.button']);
  assert.equal(views[0].name, 'courier::components.alert');
  assert.equal(views[0].source, await fs.realpath(path.join(f.packageRoot, f.files[0])));
  if (process.platform === 'win32') {
    const lowerDrive = f.project[0].toLowerCase() + f.project.slice(1);
    assert.equal((await packageViews(lowerDrive)).length, 2, 'VS Code URI drive casing matches NuGet restore paths');
  }
});

test('only the selected project and target dependency graph are read, including transitive packages', async t => {
  const f = await fixture(t);
  assert.deepEqual(await packageViews(path.join(f.root, 'Other.csproj')), []);
  f.assets.targets['net9.0'] = {};
  await f.save();
  assert.deepEqual(await packageViews(f.project), []);
  assert.equal((await packageViews(f.project, 'net10.0')).length, 2);
  assert.deepEqual(await packageViews(f.project, 'net9.0'), []);
  delete f.assets.targets['net10.0']['Acme.Courier/1.0.0'];
  await f.save();
  assert.deepEqual(await packageViews(f.project, 'net10.0'), []);
});

test('restore updates are visible without stale cache and missing/malformed assets are harmless', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.assetsFile, '{');
  assert.deepEqual(await packageViews(f.project), []);
  await fs.rm(f.assetsFile);
  assert.deepEqual(await packageViews(f.project), []);
  await f.save();
  assert.equal((await packageViews(f.project)).length, 2);
  await fs.rm(path.join(f.packageRoot, f.files[0]));
  assert.equal((await packageViews(f.project)).length, 1);
});

test('unsafe package and source paths do not escape package roots', async t => {
  const f = await fixture(t);
  f.assets.libraries['Acme.Courier/1.0.0'].files.push('tools/dotblaze/views/../../secret.cshtml', 'tools/dotblaze/views/C:/secret.cshtml', 'tools/dotblaze/views/components/../secret.cshtml');
  await f.save();
  assert.equal((await packageViews(f.project)).length, 2);
  for (const unsafe of ['../outside', '/absolute', 'C:/outside', 'foo\\bar']) {
    f.assets.libraries['Acme.Courier/1.0.0'].path = unsafe;
    await f.save();
    assert.deepEqual(await packageViews(f.project), []);
  }
});

test('symlinked source directories cannot escape the package', async t => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret.blade.html'), '<p>Not a package view</p>');
  const link = path.join(f.packageRoot, 'tools/dotblaze/views/components/escape');
  await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  f.assets.libraries['Acme.Courier/1.0.0'].files.push('tools/dotblaze/views/components/escape/secret.blade.html');
  await f.save();
  assert.equal((await packageViews(f.project)).length, 2);
});
