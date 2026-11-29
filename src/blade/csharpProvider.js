'use strict';

const path = require('node:path');
const vscode = require('vscode');
const { projectCSharp, sourceEdit } = require('./csharpProjection');
const { CSharpClient } = require('./csharpClient');
const { registerSemantics } = require('./semanticProviders');
const { applicationRoot, discoverProjects, validateDimension, resolveContext, contextKey } = require('./projectContext');

function registerCSharp(context) {
  const output = vscode.window.createOutputChannel('DotBlaze C#');
  const clients = new Map();
  const warned = new Set();
  function stop() {
    for (const client of clients.values()) client.dispose();
    clients.clear();
  }
  context.subscriptions.push(output, { dispose: stop });
  const selectionKey = root => 'dotblaze.projectContext:' + root;
  context.subscriptions.push(vscode.commands.registerCommand('dotblaze.selectProjectContext', async () => {
    if (!vscode.workspace.isTrusted) return vscode.window.showWarningMessage('Trust this workspace before selecting a C# project.');
    const document = vscode.window.activeTextEditor?.document;
    const folder = document && vscode.workspace.getWorkspaceFolder(document.uri);
    const root = document?.uri.scheme === 'file' && folder && applicationRoot(document.uri.fsPath, folder.uri.fsPath);
    if (!root) return vscode.window.showInformationMessage('Open a Blade file under resources/views in the application to configure.');
    try {
      const projects = await discoverProjects(root, folder.uri.fsPath);
      if (!projects.length) throw new Error('No .csproj was found in the application root.');
      const saved = context.workspaceState.get(selectionKey(root));
      const choice = await vscode.window.showQuickPick(projects.map(project => ({ label: path.basename(project), description: project, project })), { title: 'DotBlaze project' });
      if (!choice) return;
      const configuration = await vscode.window.showInputBox({ title: 'Build configuration', value: saved?.configuration || 'Debug', validateInput: value => validateDimension(value) });
      if (configuration === undefined) return;
      const targetFramework = await vscode.window.showInputBox({ title: 'Target framework (empty: project default)', value: saved?.targetFramework || '', validateInput: value => validateDimension(value, true) });
      if (targetFramework === undefined) return;
      if (!vscode.workspace.isTrusted) return;
      const selected = resolveContext(await discoverProjects(root, folder.uri.fsPath), { project: choice.project, configuration, targetFramework });
      await context.workspaceState.update(selectionKey(root), selected);
      stop();
      warned.clear();
      vscode.window.showInformationMessage(`DotBlaze: ${path.basename(selected.project)} · ${selected.configuration} · ${selected.targetFramework || 'default framework'}`);
    } catch (error) { vscode.window.showErrorMessage(`DotBlaze: ${error.message}`); }
  }));
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{cs,csproj,props,targets,json}');
  const invalidate = uri => {
    if (!/(?:^|\/)(?:obj|bin|node_modules|\.git)(?:\/|$)/.test(uri.path)) stop();
  };
  context.subscriptions.push(watcher, watcher.onDidChange(invalidate), watcher.onDidCreate(invalidate), watcher.onDidDelete(invalidate));
  async function query(document, position, token, operation = 'completion', newName) {
      if (!vscode.workspace.isTrusted || document.uri.scheme !== 'file' || token.isCancellationRequested) return [];
      const folder = vscode.workspace.getWorkspaceFolder(document.uri);
      if (!folder) return [];
      const text = document.getText();
      const offset = document.offsetAt(position);
      if (operation !== 'bladeDiagnostics' && !projectCSharp(text, offset)) return [];
      const version = document.version;
      try {
        const marker = '/resources/views/';
        const index = document.uri.path.lastIndexOf(marker);
        if (index < 0) return [];
        const root = document.uri.with({ path: document.uri.path.slice(0, index) });
        const fromWorkspace = path.relative(folder.uri.fsPath, root.fsPath);
        if (fromWorkspace === '..' || fromWorkspace.startsWith('..' + path.sep) || path.isAbsolute(fromWorkspace)) return [];
        const rootPath = applicationRoot(document.uri.fsPath, folder.uri.fsPath);
        if (!rootPath) return [];
        const selected = resolveContext(await discoverProjects(rootPath, folder.uri.fsPath), context.workspaceState.get(selectionKey(rootPath)));
        const { project, configuration, targetFramework } = selected;
        const key = contextKey(selected);
        let imports = '';
        const relative = path.relative(root.fsPath, path.dirname(document.uri.fsPath));
        let directory = root;
        for (const part of ['', ...relative.split(path.sep)]) {
          if (part) directory = vscode.Uri.joinPath(directory, part);
          const uri = vscode.Uri.joinPath(directory, '_ViewImports.cshtml');
          const open = vscode.workspace.textDocuments.find(doc => doc.uri.toString() === uri.toString());
          try { imports += (open ? open.getText() : Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8')) + '\n'; }
          catch (error) { if (error.code !== 'FileNotFound') throw error; }
        }
        const projection = operation === 'bladeDiagnostics' ? { source: text, position: 0 } : projectCSharp(text, offset, imports);
        if (token.isCancellationRequested) return [];
        let client = clients.get(key);
        if (!client || client.error) {
          client?.dispose();
          client = new CSharpClient(context.asAbsolutePath('server/dist/DotBlaze.LanguageServer.dll'), root.fsPath, value => output.append(value));
          clients.set(key, client);
        }
        const overlays = vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file' && doc.languageId === 'csharp' && vscode.workspace.getWorkspaceFolder(doc.uri)).map(doc => ({ path: doc.uri.fsPath, text: doc.getText() }));
        const items = await client.request({ project, configuration, targetFramework, source: projection.source, position: projection.position, overlays, operation, newName }, token);
        if (token.isCancellationRequested || document.version !== version || clients.get(key) !== client) return [];
        return { items, projection };
      } catch (error) {
        output.appendLine(error.stack || error.message);
        console.error('DotBlaze C#:', error);
        if (!warned.has(error.message)) {
          warned.add(error.message);
          vscode.window.showWarningMessage(`DotBlaze C#: ${error.message} See Output → DotBlaze C#.`);
        }
        return [];
      }
  }

  context.subscriptions.push(vscode.languages.registerCompletionItemProvider('dotblaze-blade', {
    async provideCompletionItems(document, position, token) {
      const result = await query(document, position, token);
      if (!result?.items) return [];
      const { items, projection } = result;
        return items.flatMap(value => {
          const edit = sourceEdit(projection, value.start, value.length);
          if (!edit) return [];
          const kinds = { Property: vscode.CompletionItemKind.Property, Method: vscode.CompletionItemKind.Method, Field: vscode.CompletionItemKind.Field, Class: vscode.CompletionItemKind.Class, Local: vscode.CompletionItemKind.Variable, Parameter: vscode.CompletionItemKind.Variable, Keyword: vscode.CompletionItemKind.Keyword };
          const item = new vscode.CompletionItem(value.label, kinds[value.tags.find(tag => tag in kinds)] ?? vscode.CompletionItemKind.Text);
          item.insertText = value.insertText;
          item.range = new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end));
          item.sortText = value.sortText;
          item.filterText = value.filterText;
          item.detail = value.tags.includes('Route') ? 'DotBlaze named route' : 'C# · Roslyn';
          return [item];
        });
    }
  }, '.', ' ', '"'));
  registerSemantics(context, query);
  require('./diagnostics').registerDiagnostics(context, query);
}

module.exports = { registerCSharp };
