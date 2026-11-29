'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

test('C# completion never reads projects or starts processes in restricted/virtual workspaces', async () => {
  const original = Module._load;
  let provider;
  const disposable = { dispose() {} };
  const watcher = { ...disposable, onDidChange: () => disposable, onDidCreate: () => disposable, onDidDelete: () => disposable };
  const vscode = {
    window: { createOutputChannel: () => disposable },
    commands: { registerCommand: () => disposable },
    workspace: {
      isTrusted: false,
      textDocuments: [],
      registerTextDocumentContentProvider: () => disposable,
      onDidOpenTextDocument: () => disposable,
      onDidChangeTextDocument: () => disposable,
      onDidCloseTextDocument: () => disposable,
      onDidGrantWorkspaceTrust: () => disposable,
      createFileSystemWatcher: () => watcher,
      getWorkspaceFolder: () => { throw new Error('must not access workspace'); }
    },
    languages: {
      createDiagnosticCollection: () => disposable,
      registerCompletionItemProvider: (_, value) => { provider = value; return disposable; },
      registerHoverProvider: () => disposable,
      registerDefinitionProvider: () => disposable,
      registerDocumentHighlightProvider: () => disposable,
      registerSignatureHelpProvider: () => disposable,
      registerRenameProvider: () => disposable
    }
  };
  Module._load = function(name, ...args) { return name === 'vscode' ? vscode : original.call(this, name, ...args); };
  try {
    const { registerCSharp } = require('../blade/csharpProvider');
    registerCSharp({ subscriptions: [] });
  } finally { Module._load = original; }
  assert.deepEqual(await provider.provideCompletionItems({ uri: { scheme: 'file' } }, {}, {}), []);
  vscode.workspace.isTrusted = true;
  assert.deepEqual(await provider.provideCompletionItems({ uri: { scheme: 'vscode-vfs' } }, {}, {}), []);
  assert.deepEqual(await provider.provideCompletionItems({ uri: { scheme: 'file' } }, {}, { isCancellationRequested: true }), []);
});
