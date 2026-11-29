'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');
const { execFileSync } = require('node:child_process');

async function main() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dotblaze-editor-'));
  const workspace = path.join(temporary, 'app');
  try {
    const files = {
      'home/Index.blade.html': "@extends('layouts.app')\n<x-forms.input />\n<x-courier::alert />\n@include('missing')\n@if (true)\n<p>Hello</p>\n@endif\n",
      'layouts/app.blade.html': "<main>@yield('content')</main>",
      'components/forms/input.cshtml': '<input />',
      'vendor/courier/components/alert.blade.html': '<p>Alert</p>'
    };
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(workspace, 'resources/views', name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    }
    await fs.writeFile(path.join(workspace, 'Demo.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>');
    await fs.writeFile(path.join(workspace, 'Post.cs'), 'namespace Demo; public class Post { public string Title {get;set;} = ""; } public class Page<T> { public T Model {get;set;} = default!; }');
    await fs.copyFile(path.join(__dirname, 'routes-fixture.cs'), path.join(workspace, 'Routes.cs'));
    await fs.writeFile(path.join(workspace, 'resources/views/_ViewImports.cshtml'), '@using Demo\n@inherits Demo.Page<TModel>');
    execFileSync('dotnet', ['restore', path.join(workspace, 'Demo.csproj'), '--nologo'], { cwd: workspace, stdio: 'pipe', timeout: 60000 });
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH || undefined,
      extensionDevelopmentPath: path.resolve(__dirname, '../..'),
      extensionTestsPath: path.resolve(__dirname, 'editor.js'),
      launchArgs: [workspace, '--disable-extensions', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust',
        '--user-data-dir', path.join(temporary, 'user'), '--extensions-dir', path.join(temporary, 'extensions')]
    });
  } finally {
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
