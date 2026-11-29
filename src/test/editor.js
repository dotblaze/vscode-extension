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
  const completionView = vscode.Uri.joinPath(root, 'resources/views/completion.blade.html');
  const examples = ['@inc', "@include('layouts.", '<x-forms.', '<x-courier::', '<di', '<input ty', '<input type="', '<div></'];
  for (const [index, label] of ['@include', 'layouts.app', 'forms.input', 'courier::alert', 'div', 'type', 'email', '/div'].entries()) {
    const content = examples[index];
    await vscode.workspace.fs.writeFile(completionView, Buffer.from(content));
    const completionDocument = await vscode.workspace.openTextDocument(completionView);
    // Update the in-memory document as well when it was already opened in a previous iteration.
    const edit = new vscode.WorkspaceEdit();
    edit.replace(completionView, new vscode.Range(completionDocument.positionAt(0), completionDocument.positionAt(completionDocument.getText().length)), content);
    await vscode.workspace.applyEdit(edit);
    const result = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', completionView, completionDocument.positionAt(content.length));
    const item = result.items.find(item => (typeof item.label === 'string' ? item.label : item.label.label) === label);
    assert.ok(item, `${content} completes ${label}`);
    assert.ok(item.range, 'completion has an explicit replacement range');
  }
  const { provideCompletionItems } = require('../blade/completionProvider');
  for (const content of ['{{-- @inc', '@verbatim\n<x-', '{{ Model.', '@csharp\n<di']) {
    const doc = await vscode.workspace.openTextDocument({ language: 'dotblaze-blade', content });
    assert.deepEqual(await provideCompletionItems(doc, doc.positionAt(content.length), { isCancellationRequested: false }), []);
  }
  const cancelled = await provideCompletionItems(document, new vscode.Position(0, 0), { isCancellationRequested: true });
  assert.deepEqual(cancelled, []);
  const csharpView = vscode.Uri.joinPath(root, 'resources/views/semantic.blade.html');
  const csharpText = '@model Post\r\n<p>{{ Model.Ti }}</p>';
  await vscode.workspace.fs.writeFile(csharpView, Buffer.from(csharpText));
  const csharpDoc = await vscode.workspace.openTextDocument(csharpView);
  const result = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', csharpView, csharpDoc.positionAt(csharpText.indexOf('Ti') + 2));
  const title = result.items.find(item => item.label === 'Title');
  assert.ok(title, `Roslyn completion reaches the editor through inherited view imports (trusted=${vscode.workspace.isTrusted}, items=${JSON.stringify(result.items.map(item => item.label))})`);
  assert.equal(csharpDoc.getText(title.range), 'Ti', 'Roslyn replacement span maps back to Blade');
  assert.equal(title.insertText, 'Title');
  console.log('DotBlaze VS Code: grammar, activation, navigation, Blade/HTML/C# completion, settings and folding passed.');
}

module.exports = { run };
