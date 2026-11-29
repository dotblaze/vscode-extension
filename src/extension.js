'use strict';

const vscode = require('vscode');
const { references, viewPath } = require('./blade/navigation');
const { provideCompletionItems } = require('./blade/completionProvider');

async function definitions(document, position, token) {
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
  return locations;
}

function activate(context) {
  require('./blade/csharpProvider').registerCSharp(context);
  context.subscriptions.push(vscode.languages.registerDefinitionProvider('dotblaze-blade', {
    provideDefinition: definitions
  }));
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider('dotblaze-blade', {
    provideCompletionItems
  }, '@', '<', '/', '-', '.', ':', "'", '"', ' ', '='));
}

module.exports = { activate };
