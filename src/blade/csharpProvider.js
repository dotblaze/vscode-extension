'use strict';

const path = require('node:path');
const vscode = require('vscode');
const { projectCSharp, sourceEdit } = require('./csharpProjection');
const { CSharpClient } = require('./csharpClient');
const { registerSemantics } = require('./semanticProviders');

function registerCSharp(context) {
  const output = vscode.window.createOutputChannel('DotBlaze C#');
  const clients = new Map();
  const warned = new Set();
  function stop() {
    for (const client of clients.values()) client.dispose();
    clients.clear();
  }
  context.subscriptions.push(output, { dispose: stop });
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
      if (!projectCSharp(text, offset)) return [];
      const version = document.version;
      try {
        const marker = '/resources/views/';
        const index = document.uri.path.lastIndexOf(marker);
        if (index < 0) return [];
        const root = document.uri.with({ path: document.uri.path.slice(0, index) });
        const fromWorkspace = path.relative(folder.uri.fsPath, root.fsPath);
        if (fromWorkspace === '..' || fromWorkspace.startsWith('..' + path.sep) || path.isAbsolute(fromWorkspace)) return [];
        const projects = (await vscode.workspace.fs.readDirectory(root)).filter(([name, type]) => name.endsWith('.csproj') && type & vscode.FileType.File);
        if (projects.length !== 1) throw new Error('C# completion requires exactly one .csproj in the application root.');
        const project = vscode.Uri.joinPath(root, projects[0][0]).fsPath;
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
        const projection = projectCSharp(text, offset, imports);
        if (token.isCancellationRequested) return [];
        let client = clients.get(project);
        if (!client || client.error) {
          client?.dispose();
          client = new CSharpClient(context.asAbsolutePath('server/dist/DotBlaze.LanguageServer.dll'), root.fsPath, value => output.append(value));
          clients.set(project, client);
        }
        const overlays = vscode.workspace.textDocuments.filter(doc => doc.uri.scheme === 'file' && doc.languageId === 'csharp' && vscode.workspace.getWorkspaceFolder(doc.uri)).map(doc => ({ path: doc.uri.fsPath, text: doc.getText() }));
        const items = await client.request({ project, source: projection.source, position: projection.position, overlays, operation, newName }, token);
        if (token.isCancellationRequested || document.version !== version) return [];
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
          item.detail = 'C# · Roslyn';
          return [item];
        });
    }
  }, '.', ' '));
  registerSemantics(context, query);
}

module.exports = { registerCSharp };
