'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { context, htmlProjection, viewName, directives, directiveSnippets } = require('../blade/completion');
const { getLanguageService, TextDocument } = require('vscode-html-languageservice');

const atEnd = text => context(text, text.length);

test('completion contexts preserve replacement offsets', () => {
  assert.deepEqual(atEnd('😀 @inc'), { kind: 'directive', prefix: 'inc', start: 3 });
  assert.deepEqual(atEnd("@include(\n 'partials.al"), { kind: 'view', prefix: 'partials.al', start: 12 });
  assert.equal(atEnd('@extends("layouts.').kind, 'view');
  assert.equal(atEnd("@includeIf('foo").kind, 'view');
  assert.deepEqual(atEnd('</x-forms.in'), { kind: 'component', prefix: 'forms.in', start: 4 });
  assert.equal(atEnd('<x-courier::').kind, 'component');
  assert.ok(directives.includes('endforelse'));
  assert.ok(directiveSnippets.get('foreach').body.endsWith('@endforeach'));
});

test('comments, escaped directives, verbatim and C# suppress completion', () => {
  for (const text of ['{{-- @inc', '<!-- <x-', '@verbatim\n@inc', '@@inc', '{{ Model.', '{{ ', '{!! ', '@csharp\n ', '@php\n<', '@if (Model.', '@model Foo', '@include(Model.', '@{{ '])
    assert.equal(atEnd(text), undefined, text);
  assert.notEqual(atEnd('{{-- hidden --}}\n@inc'), undefined);
  assert.notEqual(atEnd('@csharp\nvar x = 1;\n@endcsharp\n<di'), undefined);
});

test('view names match navigation and reject unsafe names', () => {
  assert.equal(viewName('layouts/app.blade.html'), 'layouts.app');
  assert.equal(viewName('components/forms/input.cshtml', true), 'forms.input');
  assert.equal(viewName('vendor/courier/components/alert.blade.html', true), 'courier::alert');
  assert.equal(viewName('vendor/courier/mail/receipt.cshtml'), 'courier::mail.receipt');
  for (const name of ['../secret.cshtml', 'a..b.cshtml', 'foo.bar.cshtml', '_ViewImports.cshtml', 'foo.txt'])
    assert.equal(viewName(name), undefined, name);
  assert.equal(viewName('layouts/app.cshtml', true), undefined);
});

test('HTML projection preserves positions and completes tags, attributes and values', () => {
  const source = '@model Foo\r\n@if (Model.Items.Any(x => x.Name == ")"))\n{{ Model.Name }}\n<input ty';
  const projected = htmlProjection(source);
  assert.equal(projected.length, source.length);
  assert.deepEqual([...projected.matchAll(/\n/g)].map(m => m.index), [...source.matchAll(/\n/g)].map(m => m.index));
  assert.ok(!projected.includes('Model'));
  const service = getLanguageService();
  for (const [text, label] of [['<di', 'div'], ['<input ty', 'type'], ['<input type="', 'email'], ['<div></', '/div']]) {
    const doc = TextDocument.create('file:///test.blade.html', 'html', 1, htmlProjection(text));
    const result = service.doComplete(doc, doc.positionAt(text.length), service.parseHTMLDocument(doc));
    assert.ok(result.items.some(item => item.label === label), label);
  }
});
