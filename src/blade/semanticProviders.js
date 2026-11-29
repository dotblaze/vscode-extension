'use strict';

const vscode = require('vscode');
const path = require('node:path');
const { sourceEdit } = require('./csharpProjection');
const { provideDocumentHighlights: htmlHighlights } = require('./completionProvider');

function mappedRange(document, projection, value) {
  const span = sourceEdit(projection, value.start, value.length, true);
  return span && new vscode.Range(document.positionAt(span.start), document.positionAt(span.end));
}

function registerSemantics(context, query) {
  const language = 'dotblaze-blade';
  const metadata = new Map();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('dotblaze-metadata', {
    provideTextDocumentContent: uri => metadata.get(uri.toString()) || '// Metadata unavailable. Request the definition again.'
  }), vscode.workspace.onDidCloseTextDocument(document => { if (document.uri.scheme === 'dotblaze-metadata') metadata.delete(document.uri.toString()); }), { dispose: () => metadata.clear() });
  context.subscriptions.push(vscode.languages.registerHoverProvider(language, {
    async provideHover(document, position, token) {
      const result = await query(document, position, token, 'hover');
      if (!result?.items?.length) return;
      const value = result.items[0];
      const range = mappedRange(document, result.projection, value);
      if (!range) return;
      const content = new vscode.MarkdownString();
      for (const section of value.sections) {
        if (section.kind === 'Description') content.appendCodeblock(section.text, 'csharp');
        else content.appendText('\n\n' + section.text);
      }
      return new vscode.Hover(content, range);
    }
  }), vscode.languages.registerDefinitionProvider(language, {
    async provideDefinition(document, position, token) {
      const result = await query(document, position, token, 'definition');
      if (!result?.items) return [];
      return result.items.flatMap(value => {
        if (value.metadata) {
          const hash = require('node:crypto').createHash('sha256').update(value.content).digest('hex');
          const uri = vscode.Uri.from({ scheme: 'dotblaze-metadata', path: '/' + hash + '/' + value.name.replace(/[^A-Za-z0-9_.-]/g, '_') + '.cs' });
          metadata.set(uri.toString(), value.content);
          return [new vscode.Location(uri, new vscode.Range(value.startLine, value.startCharacter, value.endLine, value.endCharacter))];
        }
        if (value.generated) {
          const range = mappedRange(document, result.projection, value);
          return range ? [new vscode.Location(document.uri, range)] : [];
        }
        if (!path.isAbsolute(value.path)) return [];
        return [new vscode.Location(vscode.Uri.file(value.path), new vscode.Range(value.startLine, value.startCharacter, value.endLine, value.endCharacter))];
      });
    }
  }), vscode.languages.registerDocumentHighlightProvider(language, {
    async provideDocumentHighlights(document, position, token) {
      const tags = htmlHighlights(document, position, token);
      if (tags.length) return tags;
      const result = await query(document, position, token, 'highlights');
      if (!result?.items) return [];
      return result.items.flatMap(value => {
        const range = mappedRange(document, result.projection, value);
        return range ? [new vscode.DocumentHighlight(range, vscode.DocumentHighlightKind.Text)] : [];
      });
    }
  }), vscode.languages.registerSignatureHelpProvider(language, {
    async provideSignatureHelp(document, position, token) {
      const result = await query(document, position, token, 'signature');
      if (!result?.items?.length) return;
      const help = new vscode.SignatureHelp();
      help.signatures = result.items.map(value => {
        const signature = new vscode.SignatureInformation(value.label);
        signature.parameters = value.parameters.map(label => new vscode.ParameterInformation(label));
        signature.activeParameter = Math.min(value.activeParameter, Math.max(0, signature.parameters.length - 1));
        return signature;
      });
      help.activeSignature = Math.max(0, result.items.findIndex(value => value.selected));
      help.activeParameter = help.signatures[help.activeSignature].activeParameter;
      return help;
    }
  }, '(', ','), vscode.languages.registerRenameProvider(language, {
    async prepareRename(document, position, token) {
      const result = await query(document, position, token, 'localRename');
      const ranges = result?.items?.map(value => mappedRange(document, result.projection, value));
      if (!ranges?.length || ranges.some(range => !range)) throw new Error('Only mapped local C# variables can be renamed safely.');
      const range = ranges.find(range => range.contains(position));
      if (!range) throw new Error('Select a local C# variable.');
      return { range, placeholder: document.getText(range) };
    },
    async provideRenameEdits(document, position, newName, token) {
      // shortcut: local identifiers only; project-wide rename needs mappings for every Blade view.
      if (!/^@?[A-Za-z_][A-Za-z0-9_]*$/.test(newName)) throw new Error('Use a valid C# identifier (prefix keywords with @).');
      const result = await query(document, position, token, 'localRename', newName);
      if (!result?.items?.length) throw new Error('Only local C# variables can be renamed.');
      const edits = result.items.map(value => mappedRange(document, result.projection, value));
      if (edits.some(range => !range)) throw new Error('Rename would modify unmapped generated code.');
      const edit = new vscode.WorkspaceEdit();
      for (const range of edits) edit.replace(document.uri, range, newName);
      return edit;
    }
  }));
}

module.exports = { registerSemantics };
