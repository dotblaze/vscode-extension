'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { CSharpClient } = require('../blade/csharpClient');
const { projectCSharp, sourceEdit } = require('../blade/csharpProjection');

const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };

test('Roslyn completes actual project types, inheritance, locals and unsaved source', { timeout: 120000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dotblaze-roslyn-'));
  let client;
  try {
    const project = path.join(root, 'Demo.csproj');
    await fs.writeFile(project, '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>');
    const modelPath = path.join(root, 'Post.cs');
    const model = 'namespace Demo; public class Base { public int Id {get;set;} } public class Post : Base { public string Title {get;set;} = ""; public Post[] Items {get;set;} = []; public string Render() => Title; private int Secret; } public class Page<T> { public T Model {get;set;} = default!; }';
    await fs.writeFile(modelPath, model);
    await fs.writeFile(path.join(root, 'ContextModel.cs'), 'namespace Demo; public class ContextModel {\n#if DEBUG\npublic int DebugOnly {get;set;}\n#else\npublic int ReleaseOnly {get;set;}\n#endif\n}');
    const routesPath = path.join(root, 'Routes.cs');
    const routesText = await fs.readFile(path.join(__dirname, 'routes-fixture.cs'), 'utf8');
    await fs.writeFile(routesPath, routesText);
    execFileSync('dotnet', ['restore', project, '--nologo'], { cwd: root, stdio: 'pipe', timeout: 60000 });
    client = new CSharpClient(path.resolve(__dirname, '../../server/dist/DotBlaze.LanguageServer.dll'), root, value => process.stderr.write(value));
    async function complete(template, overlays = [], operation = 'completion', newName) {
      const offset = template.indexOf('|');
      const projection = projectCSharp(template.replace('|', ''), offset, '@using Demo\n@inherits Demo.Page<TModel>');
      assert.ok(projection);
      const items = await client.request({ project, source: projection.source, position: projection.position, overlays, operation, newName }, token);
      return { items, projection };
    }
    const first = await complete('@model Post\n{{ Model.| }}');
    for (const label of ['Title', 'Id', 'Render', 'Items']) assert.ok(first.items.some(item => item.label === label), label);
    assert.ok(!first.items.some(item => item.label === 'Secret'));
    const title = first.items.find(item => item.label === 'Title');
    assert.ok(sourceEdit(first.projection, title.start, title.length));
    for (const template of ['@model Post\n{{ Model.Title.| }}', '@model Post\n@foreach (var item in Model.Items)\n{{ item.Title.| }}\n@endforeach', '@model Post\n@csharp\nvar local = Model.Title;\nlocal.|\n@endcsharp']) {
      const result = await complete(template);
      assert.ok(result.items.some(item => item.label === 'Length'), template);
    }
    const changed = await complete('@model Post\n{{ Model.| }}', [{ path: modelPath, text: model.replace('public string Title', 'public int Unsaved {get;set;} public string Title') }]);
    assert.ok(changed.items.some(item => item.label === 'Unsaved'));
    const partial = await complete('@model Post\n{{ Model.Ti| }}');
    const item = partial.items.find(item => item.label === 'Title');
    assert.ok(item);
    assert.equal(item.length, 2);
    const hover = await complete('@model Post\n{{ Model.Ti|tle }}', [], 'hover');
    assert.ok(hover.items[0].sections.some(section => section.text.includes('Title')));
    const definition = await complete('@model Post\n{{ Model.Ti|tle }}', [], 'definition');
    assert.equal(path.resolve(definition.items[0].path), modelPath);
    const metadata = await complete('@model Post\n{{ Model.Title.Len|gth }}', [], 'definition');
    assert.ok(metadata.items[0].metadata);
    assert.match(metadata.items[0].content, /string.Length/);
    const highlights = await complete('@model Post\n{{ Model.Ti|tle }}\n{{ Model.Title }}\n{{-- Model.Title --}}', [], 'highlights');
    assert.equal(highlights.items.length, 2);
    for (const value of highlights.items) assert.ok(sourceEdit(highlights.projection, value.start, value.length, true));
    const signature = await complete('@model Post\n{{ Model.Title.Substring(0, |1) }}', [], 'signature');
    assert.ok(signature.items.some(value => value.parameters.length === 2 && value.activeParameter === 1));
    const local = '@model Post\n@foreach (var entry in Model.Items)\n{{ en|try.Title }} {{ entry.Id }}\n@endforeach';
    const renamed = await complete(local, [], 'localRename');
    assert.equal(renamed.items.length, 3);
    await assert.rejects(complete(local, [], 'localRename', 'class'), /Invalid C# identifier/);
    await assert.rejects(complete(local, [], 'localRename', 'Model'), /conflicts/);
    assert.equal((await complete(local, [], 'localRename', 'row')).items.length, 3);
    const scoped = await complete('@model Post\n@foreach (var entry in Model.Items)\n{{ en|try.Title }}\n@endforeach\n@foreach (var entry in Model.Items)\n{{ entry.Title }}\n@endforeach', [], 'highlights');
    assert.equal(scoped.items.length, 2, 'same spelling in another scope is not highlighted');
    const localDefinition = await complete(local, [], 'definition');
    assert.ok(localDefinition.items[0].generated);
    assert.ok(sourceEdit(localDefinition.projection, localDefinition.items[0].start, localDefinition.items[0].length, true));
    assert.equal((await complete('@model Post\n{{ Model.Ti|tle }}', [], 'localRename')).items.length, 0);
    const routeTemplate = '@model Post\n@inherits DotBlaze.DotBlazePage<Post>\n{{ Route("us|ers.index") }}';
    const routeResult = await complete(routeTemplate);
    assert.deepEqual(routeResult.items.map(item => item.label).sort(), ['admin.staff.posts.index', 'admin.staff.posts.show', 'admin.staff.reports.index', 'new', 'users.edit', 'users.index'].sort());
    const routeItem = routeResult.items.find(item => item.label === 'users.index');
    const routeEdit = sourceEdit(routeResult.projection, routeItem.start, routeItem.length);
    assert.equal(routeTemplate.replace('|', '').slice(routeEdit.start, routeEdit.end), 'users.index');
    const routeDefinition = await complete(routeTemplate, [], 'definition');
    assert.equal(path.resolve(routeDefinition.items[0].path), routesPath);
    const unfinished = await complete('@model Post\n@inherits DotBlaze.DotBlazePage<Post>\n{{ Route("|');
    assert.ok(unfinished.items.some(item => item.label === 'users.index'));
    const url = await complete('@model Post\n{{ DotBlaze.Url.Route("|") }}');
    assert.ok(url.items.some(item => item.label === 'users.index'));
    const other = await complete('@model Post\n{{ Demo.Other.Route("|") }}');
    assert.ok(!other.items.some(item => item.tags.includes('Route')));
    const changedRoutes = await complete(routeTemplate, [{ path: routesPath, text: routesText.replace('"users.index"', '"users.changed"') }]);
    assert.ok(changedRoutes.items.some(item => item.label === 'users.changed'));
    assert.ok(!changedRoutes.items.some(item => item.label === 'users.index'));
    const contextText = '@model ContextModel\n{{ Model. }}';
    const contextProjection = projectCSharp(contextText, contextText.indexOf('Model.') + 6, '@using Demo');
    for (const configuration of ['Debug', 'Release', 'Debug']) {
      const results = await client.request({ project, configuration, targetFramework: 'net10.0', source: contextProjection.source, position: contextProjection.position, overlays: [] }, token);
      assert.ok(results.some(item => item.label === configuration + 'Only'), 'MSBuild context is reloaded for ' + configuration);
      assert.ok(!results.some(item => item.label === (configuration === 'Debug' ? 'ReleaseOnly' : 'DebugOnly')));
    }
    const invalidBlade = '😀\r\n  @endif';
    const bladeErrors = await client.request({ project, source: invalidBlade, position: 0, overlays: [], operation: 'bladeDiagnostics' }, token);
    assert.equal(bladeErrors.length, 1);
    assert.equal(bladeErrors[0].start, invalidBlade.indexOf('@endif'));
    assert.equal(bladeErrors[0].code, 'BLADE001');
    assert.deepEqual(await client.request({ project, source: '@if (true)\n<p>OK</p>\n@endif', position: 0, overlays: [], operation: 'bladeDiagnostics' }, token), []);
    const cancelled = await client.request({}, { isCancellationRequested: true });
    assert.deepEqual(cancelled, []);
  } finally {
    client?.dispose();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
