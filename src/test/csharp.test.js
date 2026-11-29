'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { projectCSharp, sourceEdit } = require('../blade/csharpProjection');

test('C# projection maps UTF-16 offsets, partial identifiers and CRLF exactly', () => {
  const text = '@model Demo.Post\r\n😀 {{ Model.Ti }}';
  const offset = text.indexOf('Ti') + 2;
  const projection = projectCSharp(text, offset);
  assert.ok(projection.source.includes('Demo.Post Model'));
  assert.equal(projection.source.slice(projection.position - 8, projection.position), 'Model.Ti');
  assert.deepEqual(sourceEdit(projection, projection.position - 2, 2), { start: offset - 2, end: offset });
  assert.equal(sourceEdit(projection, 0, 4), undefined);
  assert.equal(sourceEdit(projection, projection.position, 100), undefined);
});

test('imports, base page, injection and local scope are projected', () => {
  const text = '@model Post\n@inject Demo.Service Service\n@foreach (var item in Model.Items)\n{{ item. }}\n@endforeach';
  const result = projectCSharp(text, text.indexOf('item. }') + 5, '@using Demo\n@inherits Demo.Page<TModel>');
  assert.ok(result.source.includes('using Demo;'));
  assert.ok(result.source.includes(': Demo.Page<Post>'));
  assert.ok(result.source.includes('Demo.Service Service { get; set; }'));
  assert.ok(result.source.includes('foreach (var item in Model.Items) {'));
  assert.ok(!result.source.includes('Post Model {'));
});

test('comments, escaped expressions, HTML and verbatim are not C#', () => {
  for (const text of ['{{-- {{ Model.', '<!-- {{ Model.', '@verbatim {{ Model.', '@{{ Model.', '<p>Model.', '@@csharp Model.', "@include('layouts."])
    assert.equal(projectCSharp(text, text.length), undefined, text);
});

test('C# delimiters inside strings and comments do not terminate expressions', () => {
  for (const text of ['{{ "}}" + Model.', '{{ /* }} */ Model.', '{{ @"}}" + Model.', '{{ """}}""" + Model.', '@if (Model.Title == ")" && Model.', '@csharp\nvar s = "@endcsharp"; Model.']) {
    const result = projectCSharp(text, text.length);
    assert.ok(result, text);
    assert.equal(result.source.slice(result.position - 6, result.position), 'Model.');
  }
});
