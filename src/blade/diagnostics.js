'use strict';

const vscode = require('vscode');

function registerDiagnostics(context, query) {
  const collection = vscode.languages.createDiagnosticCollection('dotblaze');
  const pending = new Map();
  function clear(document) {
    const key = document.uri.toString();
    const task = pending.get(key);
    if (task) { clearTimeout(task.timer); task.source.cancel(); task.source.dispose(); pending.delete(key); }
  }
  function schedule(document) {
    if (document.languageId !== 'dotblaze-blade') return;
    clear(document);
    const key = document.uri.toString();
    const version = document.version;
    const source = new vscode.CancellationTokenSource();
    const task = { source, timer: setTimeout(async () => {
      try {
        const result = await query(document, new vscode.Position(0, 0), source.token, 'bladeDiagnostics');
        if (source.token.isCancellationRequested || document.isClosed || document.version !== version || pending.get(key) !== task) return;
        const diagnostics = (result?.items || []).map(value => {
          const start = Math.max(0, Math.min(document.getText().length, value.start));
          const end = Math.min(document.getText().length, start + value.length);
          const item = new vscode.Diagnostic(new vscode.Range(document.positionAt(start), document.positionAt(end)), value.message, vscode.DiagnosticSeverity.Error);
          item.source = 'DotBlaze Blade';
          item.code = value.code;
          return item;
        });
        collection.set(document.uri, diagnostics);
      } finally {
        if (pending.get(key) === task) { pending.delete(key); source.dispose(); }
      }
    }, 350) };
    pending.set(key, task);
  }
  context.subscriptions.push(collection,
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument(event => schedule(event.document)),
    vscode.workspace.onDidCloseTextDocument(document => { clear(document); collection.delete(document.uri); }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => vscode.workspace.textDocuments.forEach(schedule)),
    { dispose() { for (const task of pending.values()) { clearTimeout(task.timer); task.source.cancel(); task.source.dispose(); } pending.clear(); } });
  vscode.workspace.textDocuments.forEach(schedule);
}

module.exports = { registerDiagnostics };
