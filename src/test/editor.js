'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const vscode = require('vscode');
const { checkGrammar } = require('./grammar');

async function run() {
  await checkGrammar(vscode.extensions.all);
  const extension = vscode.extensions.getExtension('dotblaze.dotblaze-vscode');
  assert.ok(extension, 'extension is installed in the development host');
  await extension.activate();
  const root = vscode.workspace.workspaceFolders[0].uri;
  const view = vscode.Uri.joinPath(root, 'resources/views/home/Index.blade.html');
  const document = await vscode.workspace.openTextDocument(view);
  await vscode.window.showTextDocument(document);
  assert.equal(document.languageId, 'dotblaze-blade', 'filename activates the language');
  const text = document.getText();
  for (const [reference, target] of [
    ['layouts.app', 'layouts/app.blade.html'],
    ['forms.input', 'components/forms/input.cshtml'],
    ['courier::alert', 'vendor/courier/components/alert.blade.html']
  ]) {
    const found = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', view, document.positionAt(text.indexOf(reference) + 1));
    assert.equal(found.length, 1, reference);
    assert.equal(found[0].uri.fsPath, vscode.Uri.joinPath(root, 'resources/views', target).fsPath);
  }
  const missing = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', view, document.positionAt(text.indexOf('missing') + 1));
  assert.equal(missing.length, 0);
  const config = vscode.workspace.getConfiguration('', document);
  assert.equal(config.get('emmet.includeLanguages')['dotblaze-blade'], 'html');
  const folds = await vscode.commands.executeCommand('vscode.executeFoldingRangeProvider', view);
  assert.ok(folds.some(fold => fold.start === 4), 'Blade directive folding is registered');
  console.log('DotBlaze VS Code: grammar, activation, navigation, settings and folding passed.');
}

module.exports = { run };
