'use strict';

const vscode = require('vscode');
const { references, viewPath } = require('./blade/navigation');
const { provideCompletionItems } = require('./blade/completionProvider');
const { applicationRoot, discoverProjects, resolveContext } = require('./blade/projectContext');
const { packageViews } = require('./blade/packageViews');

async function installedViews(context, document, token) {
  if (!vscode.workspace.isTrusted || document.uri.scheme !== 'file' || token.isCancellationRequested) return [];
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (!folder) return [];
  const root = applicationRoot(document.uri.fsPath, folder.uri.fsPath);
  if (!root) return [];
  try {
    const selected = resolveContext(await discoverProjects(root, folder.uri.fsPath), context.workspaceState.get('dotblaze.projectContext:' + root));
    const views = await packageViews(selected.project, selected.targetFramework);
    return token.isCancellationRequested ? [] : views;
  } catch { return []; }
}

async function definitions(document, position, token, packages) {
  const offset = document.offsetAt(position);
  const ref = references(document.getText()).find(item => offset >= item.start && offset < item.end);
  if (!ref) return [];
  const relative = viewPath(ref.name, ref.component);
  if (!relative) return [];
  const marker = '/resources/views/';
  const index = document.uri.path.lastIndexOf(marker);
  if (index < 0) return [];
  const root = document.uri.with({ path: document.uri.path.slice(0, index) + '/resources/views' });
  const locations = [];
  for (const extension of ['.blade.html', '.cshtml']) {
    if (token.isCancellationRequested) return [];
    const target = vscode.Uri.joinPath(root, relative + extension);
    try {
      if ((await vscode.workspace.fs.stat(target)).type & vscode.FileType.File)
        locations.push(new vscode.Location(target, new vscode.Position(0, 0)));
    } catch (error) {
      if (error.code !== 'FileNotFound') throw error;
    }
  }
  if (locations.length) return locations;
  const views = await packages(document, token);
  return views.filter(view => (ref.component ? view.component : view.name) === ref.name)
    .map(view => new vscode.Location(vscode.Uri.file(view.source), new vscode.Position(0, 0)));
}

function activate(context) {
  require('./blade/csharpProvider').registerCSharp(context);
  const packages = (document, token) => installedViews(context, document, token);
  context.subscriptions.push(vscode.languages.registerDefinitionProvider('dotblaze-blade', {
    provideDefinition: (document, position, token) => definitions(document, position, token, packages)
  }));
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider('dotblaze-blade', {
    provideCompletionItems: (document, position, token) => provideCompletionItems(document, position, token, packages)
  }, '@', '<', '/', '-', '.', ':', "'", '"', ' ', '='));
}

module.exports = { activate };
