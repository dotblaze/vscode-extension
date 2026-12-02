'use strict';

const vscode = require('vscode');
const { getLanguageService, TextDocument } = require('vscode-html-languageservice');
const { directives, directiveSnippets, context, htmlProjection, viewName } = require('./completion');

const html = getLanguageService();

function range(value) {
  return new vscode.Range(value.start.line, value.start.character, value.end.line, value.end.character);
}

async function provideCompletionItems(document, position, token, packages = async () => []) {
  if (token.isCancellationRequested) return [];
  const text = document.getText();
  const offset = document.offsetAt(position);
  const current = context(text, offset);
  if (!current) return [];
  const embedded = require('./embedded');
  const region = embedded.regionAt(text, offset);
  if (region) return embedded.completions(region).flatMap(value => {
    if (value.start < 0 || value.end > region.source.length) return [];
    const item = new vscode.CompletionItem(value.label);
    item.insertText = value.snippet ? new vscode.SnippetString(value.text) : value.text;
    item.range = new vscode.Range(document.positionAt(region.start + value.start), document.positionAt(region.start + value.end));
    item.detail = region.language === 'javascript' ? 'JavaScript' : 'CSS';
    return [item];
  });
  if (current.kind === 'directive') {
    return directives.filter(name => name.startsWith(current.prefix)).map(name => {
      const item = new vscode.CompletionItem('@' + name, vscode.CompletionItemKind.Keyword);
      const snippet = directiveSnippets.get(name);
      item.insertText = snippet ? new vscode.SnippetString(snippet.body) : '@' + name;
      item.documentation = snippet?.description;
      item.range = new vscode.Range(document.positionAt(current.start), position);
      return item;
    });
  }
  if (current.kind === 'view' || current.kind === 'component') {
    const marker = '/resources/views/';
    const index = document.uri.path.lastIndexOf(marker);
    if (index < 0) return [];
    const root = document.uri.with({ path: document.uri.path.slice(0, index) + '/resources/views' });
    const files = await vscode.workspace.findFiles(new vscode.RelativePattern(root, '**/*.{blade.html,cshtml}'), '**/{bin,obj,node_modules,.git}/**', undefined, token);
    if (token.isCancellationRequested) return [];
    const names = new Set(files.map(file => viewName(file.path.slice(root.path.length + 1), current.kind === 'component')).filter(Boolean));
    for (const view of await packages(document, token)) {
      const name = current.kind === 'component' ? view.component : view.name;
      if (name) names.add(name);
    }
    if (token.isCancellationRequested) return [];
    return [...names].sort().filter(name => name.startsWith(current.prefix)).map(name => {
      const item = new vscode.CompletionItem(name, current.kind === 'view' ? vscode.CompletionItemKind.File : vscode.CompletionItemKind.Class);
      item.range = new vscode.Range(document.positionAt(current.start), position);
      item.insertText = name;
      return item;
    });
  }
  const projected = TextDocument.create(document.uri.toString(), 'html', document.version, htmlProjection(text));
  const result = html.doComplete(projected, position, html.parseHTMLDocument(projected));
  return new vscode.CompletionList(result.items.map(value => {
    const item = new vscode.CompletionItem(value.label, value.kind === undefined ? undefined : value.kind - 1);
    const edit = value.textEdit;
    const insert = edit?.newText ?? value.insertText ?? value.label;
    item.insertText = value.insertTextFormat === 2 ? new vscode.SnippetString(insert) : insert;
    if (edit) item.range = range(edit.range ?? edit.replace);
    item.detail = value.detail;
    item.documentation = typeof value.documentation === 'string' ? value.documentation : value.documentation?.kind === 'markdown'
      ? new vscode.MarkdownString(value.documentation.value) : value.documentation?.value;
    item.filterText = value.filterText;
    item.sortText = value.sortText;
    item.additionalTextEdits = value.additionalTextEdits?.map(edit => new vscode.TextEdit(range(edit.range), edit.newText));
    return item;
  }), result.isIncomplete);
}

function provideDocumentHighlights(document, position, token) {
  if (token.isCancellationRequested || context(document.getText(), document.offsetAt(position))?.kind !== 'html') return [];
  const projected = TextDocument.create(document.uri.toString(), 'html', document.version, htmlProjection(document.getText()));
  return html.findDocumentHighlights(projected, position, html.parseHTMLDocument(projected))
    .map(value => new vscode.DocumentHighlight(range(value.range), vscode.DocumentHighlightKind.Text));
}

module.exports = { provideCompletionItems, provideDocumentHighlights };
