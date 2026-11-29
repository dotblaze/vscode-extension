'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Registry, parseRawGrammar, INITIAL } = require('vscode-textmate');
const { loadWASM, OnigScanner, OnigString } = require('vscode-oniguruma');

async function checkGrammar(extensions) {
  await loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')));
  const grammars = new Map();
  for (const extension of extensions)
    for (const grammar of extension.packageJSON.contributes?.grammars ?? [])
      grammars.set(grammar.scopeName, path.join(extension.extensionPath, grammar.path));
  grammars.set('text.html.dotblaze', path.resolve(__dirname, '../../syntaxes/dotblaze.tmLanguage.json'));
  assert.ok(grammars.has('source.cs'), 'VS Code built-in C# grammar is available');
  assert.ok(grammars.has('text.html.basic'), 'VS Code built-in HTML grammar is available');
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner: sources => new OnigScanner(sources), createOnigString: text => new OnigString(text) }),
    loadGrammar: async scope => {
      const file = grammars.get(scope);
      return file ? parseRawGrammar(fs.readFileSync(file, 'utf8'), file) : null;
    }
  });
  try {
    const grammar = await registry.loadGrammar('text.html.dotblaze');
    function tokenize(text) {
      let state = INITIAL;
      return text.split('\n').map(line => {
        const result = grammar.tokenizeLine(line, state);
        state = result.ruleStack;
        return result.tokens.map(token => ({ text: line.slice(token.startIndex, token.endIndex), scopes: token.scopes }));
      });
    }
    function has(tokens, text, scope) {
      return tokens.some(token => token.text.includes(text) && token.scopes.some(s => s.startsWith(scope)));
    }
    let lines = tokenize('<h1>{{ Model.Name }}</h1>\n<div title="{{ Model.Title }}">{!! Model.Html !!}</div>');
    assert.ok(has(lines[0], 'Model', 'meta.embedded.inline.csharp'), 'C# echo');
    assert.ok(has(lines[0], 'h1', 'entity.name.tag'), 'HTML outside echo');
    assert.ok(has(lines[1], 'Title', 'meta.embedded.inline.csharp'), 'echo inside an HTML attribute');
    assert.ok(!lines.flat().some(token => token.scopes.some(scope => scope.includes('php'))));

    lines = tokenize('@if (Model.Items.Any(item => item.Active))\n<p>Visible</p>\n@endif');
    assert.ok(has(lines[0], 'if', 'keyword.control.dotblaze'));
    assert.ok(has(lines[0], 'Model', 'meta.embedded.inline.csharp'));
    assert.ok(has(lines[1], 'p', 'entity.name.tag'), 'nested parentheses do not leak C# into HTML');
    assert.ok(has(lines[2], '@endif', 'keyword.control.dotblaze'));

    lines = tokenize('@csharp\nvar count = 42;\n@endcsharp\n<p>Done</p>\n@php\nvar other = 1;\n@endphp');
    assert.ok(has(lines[1], '42', 'constant.numeric'), 'real C# tokenization');
    assert.ok(has(lines[1], 'count', 'meta.embedded.block.csharp'));
    assert.ok(has(lines[3], 'p', 'entity.name.tag'));
    assert.ok(has(lines[5], 'other', 'meta.embedded.block.csharp'), 'legacy php directive still embeds C#');

    lines = tokenize('{{-- {{ Model.Secret }} --}}\n@verbatim\n{{ Model.Name }} @if (true)\n@endverbatim\n@@if (true)\n@{{ clientValue }}\n<button @click="open = true">Hi</button>');
    assert.ok(has(lines[0], 'Model', 'comment.block.dotblaze'));
    assert.ok(!lines.flat().some(token => token.scopes.includes('meta.embedded.inline.csharp')), 'literal/escaped/Alpine text is not C#');

    lines = tokenize('{{ "}}" + Model.Name }}\n@csharp(var name = Model.Name)\n<p>Done</p>');
    assert.ok(has(lines[0], 'Model', 'meta.embedded.inline.csharp'), 'echo terminator inside a string');
    assert.ok(has(lines[2], 'p', 'entity.name.tag'), 'inline csharp does not open a block');
  } finally {
    registry.dispose();
  }
}

module.exports = { checkGrammar };
