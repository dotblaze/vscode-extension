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
  const packed = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', view, document.positionAt(text.indexOf('courier::packed') + 1));
  assert.equal(packed.length, 1, 'package-only component has a definition');
  assert.equal(packed[0].uri.fsPath, vscode.Uri.joinPath(root, '.packages/acme.courier/1.0.0/tools/dotblaze/views/vendor/courier/components/packed.blade.html').fsPath);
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
    if (content === '<x-courier::') {
      const labels = result.items.map(item => typeof item.label === 'string' ? item.label : item.label.label);
      assert.ok(labels.includes('courier::packed'), 'installed-only component completes');
      assert.equal(labels.filter(label => label === 'courier::alert').length, 1, 'local override deduplicates package completion');
    }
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
  const semanticText = '@model Post\n@csharp\nvar local = Model.Title;\n@endcsharp\n{{ local }} {{ Model.Title }} {{ Model.Title.Substring(0, 1) }}';
  const change = new vscode.WorkspaceEdit();
  change.replace(csharpView, new vscode.Range(csharpDoc.positionAt(0), csharpDoc.positionAt(csharpDoc.getText().length)), semanticText);
  await vscode.workspace.applyEdit(change);
  const htmlDoc = await vscode.workspace.openTextDocument({ language: 'dotblaze-blade', content: '<article>{{ Model.Title }}</article>' });
  const htmlHighlights = await vscode.commands.executeCommand('vscode.executeDocumentHighlights', htmlDoc.uri, new vscode.Position(0, 3));
  assert.equal(htmlHighlights.length, 2, 'HTML opening and closing tag highlight');
  const currentSemanticText = csharpDoc.getText();
  const titlePosition = csharpDoc.positionAt(currentSemanticText.indexOf('Title') + 2);
  const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', csharpView, titlePosition);
  assert.ok(hovers.some(hover => hover.contents.some(content => content.value?.includes('Title'))), 'C# hover');
  const definitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', csharpView, titlePosition);
  assert.ok(definitions.some(location => location.uri.fsPath === vscode.Uri.joinPath(root, 'Post.cs').fsPath), 'Ctrl+click resolves C# source');
  const highlights = await vscode.commands.executeCommand('vscode.executeDocumentHighlights', csharpView, titlePosition);
  assert.equal(highlights.length, 3, 'click highlights all mapped references, including across C# regions');
  const signature = await vscode.commands.executeCommand('vscode.executeSignatureHelpProvider', csharpView, csharpDoc.positionAt(currentSemanticText.indexOf('0, 1') + 3));
  assert.ok(signature.signatures.some(item => item.label.includes('Substring') && item.parameters.length === 2), 'method signature help');
  const metadataLocations = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', csharpView, csharpDoc.positionAt(currentSemanticText.indexOf('Substring') + 3));
  const metadataLocation = metadataLocations.find(location => location.uri.scheme === 'dotblaze-metadata');
  assert.ok(metadataLocation, 'library symbol opens a metadata document');
  const metadataDocument = await vscode.workspace.openTextDocument(metadataLocation.uri);
  assert.match(metadataDocument.getText(), /Substring/);
  assert.match(metadataDocument.getText(), /not decompiled implementation/);
  const localPosition = csharpDoc.positionAt(currentSemanticText.indexOf('{{ local') + 4);
  const localDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', csharpView, localPosition);
  assert.ok(localDefinitions.some(location => location.uri.toString() === csharpView.toString() && csharpDoc.getText(location.range) === 'local'));
  const rename = await vscode.commands.executeCommand('vscode.executeDocumentRenameProvider', csharpView, localPosition, 'renamed');
  const renames = rename.get(csharpView);
  assert.equal(renames.length, 2);
  assert.ok(renames.every(edit => csharpDoc.getText(edit.range) === 'local' && edit.newText === 'renamed'));
  const routeView = vscode.Uri.joinPath(root, 'resources/views/routes.blade.html');
  await vscode.workspace.fs.writeFile(routeView, Buffer.from('@model Post\n@inherits DotBlaze.DotBlazePage<Post>\n<a href="{{ Route("users.index") }}">Users</a>'));
  const routeDocument = await vscode.workspace.openTextDocument(routeView);
  const routePosition = routeDocument.positionAt(routeDocument.getText().indexOf('users.index') + 3);
  const routeCompletions = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', routeView, routePosition);
  const routeItem = routeCompletions.items.find(item => item.label === 'users.index');
  assert.ok(routeItem, 'named route completion inside HTML attribute');
  assert.equal(routeDocument.getText(routeItem.range), 'users.index');
  const routeDefinitions = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', routeView, routePosition);
  assert.equal(routeDefinitions.length, 1);
  assert.equal(routeDefinitions[0].uri.fsPath, vscode.Uri.joinPath(root, 'Routes.cs').fsPath);
  const routeSource = await vscode.workspace.openTextDocument(routeDefinitions[0].uri);
  assert.equal(routeSource.getText(routeDefinitions[0].range), '"users.index"', 'F12 selects the actual route declaration');
  for (const [content, marker, label] of [
    ['<script>const user = { name: "Ada" }; user.</script>', 'user.', 'name'],
    ['<style>.card { col }</style>', 'col', 'color']
  ]) {
    const embeddedDoc = await vscode.workspace.openTextDocument({ language: 'dotblaze-blade', content });
    const values = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', embeddedDoc.uri, embeddedDoc.positionAt(content.lastIndexOf(marker) + marker.length));
    assert.ok(values.items.some(item => item.label === label), 'embedded completion: ' + label);
  }
  const diagnosticUri = vscode.Uri.joinPath(root, 'resources/views/invalid.blade.html');
  await vscode.workspace.fs.writeFile(diagnosticUri, Buffer.from('😀\r\n  @endif'));
  function waitDiagnostics(predicate) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { listener.dispose(); reject(new Error('Timed out waiting for Blade diagnostics')); }, 15000);
      const listener = vscode.languages.onDidChangeDiagnostics(event => {
        if (!event.uris.some(uri => uri.toString() === diagnosticUri.toString())) return;
        const items = vscode.languages.getDiagnostics(diagnosticUri).filter(item => item.source === 'DotBlaze Blade');
        if (predicate(items)) { clearTimeout(timer); listener.dispose(); resolve(items); }
      });
    });
  }
  const errorsPending = waitDiagnostics(items => items.length === 1);
  const diagnosticDoc = await vscode.workspace.openTextDocument(diagnosticUri);
  const errors = await errorsPending;
  assert.equal(errors[0].code, 'BLADE001');
  assert.equal(errors[0].range.start.line, 1);
  assert.equal(errors[0].range.start.character, 2);
  const cleared = waitDiagnostics(items => items.length === 0);
  const fix = new vscode.WorkspaceEdit();
  fix.replace(diagnosticUri, new vscode.Range(diagnosticDoc.positionAt(0), diagnosticDoc.positionAt(diagnosticDoc.getText().length)), '@if (true)\n<p>Fixed</p>\n@endif');
  await vscode.workspace.applyEdit(fix);
  await cleared;
  console.log('DotBlaze VS Code: Blade diagnostics, named routes, completion, hover, navigation and existing language features passed.');
}

module.exports = { run };
