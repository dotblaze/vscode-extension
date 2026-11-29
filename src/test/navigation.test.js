'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { references, viewPath } = require('../blade/navigation');

test('literal view and component references keep exact offsets', () => {
  const text = `@extends('layouts.app')\r\n@include(\"partials.alert\", Model)\n@includeIf('optional')\n<x-forms.input /> <x-courier::alert></x-courier::alert>`;
  const refs = references(text);
  assert.deepEqual(refs.map(ref => ref.name), ['layouts.app', 'partials.alert', 'optional', 'forms.input', 'courier::alert', 'courier::alert']);
  for (const ref of refs) assert.equal(text.slice(ref.start, ref.end), ref.name);
  assert.equal(viewPath(refs[0].name), 'layouts/app');
  assert.equal(viewPath('forms.input', true), 'components/forms/input');
  assert.equal(viewPath('courier::alert', true), 'vendor/courier/components/alert');
  assert.equal(viewPath('courier::mail.receipt'), 'vendor/courier/mail/receipt');
  assert.equal(viewPath('partials/alert'), 'partials/alert');
});

test('comments, verbatim, escaped, dynamic references and slots are not navigation targets', () => {
  assert.deepEqual(references(`{{-- @include('hidden') <x-hidden /> --}}\n<!-- <x-hidden /> -->
@verbatim @include('hidden') @endverbatim
@@include('hidden') user@include('hidden') @include(Model.View) @include('part' + suffix)
<x-slot:title>Title</x-slot:title> <x-slot name="footer">Footer</x-slot>`), []);
  assert.deepEqual(references("{{-- @include('hidden')"), []);
});

test('paths cannot escape views or inject glob/URI syntax', () => {
  for (const name of ['', '..', '../secret', '/root', 'a..b', 'a//b', 'a\\b', 'a?b', 'a*b', 'file:///secret', 'a::b::c', '..::secret', 'a/%2e%2e/b'])
    assert.equal(viewPath(name), undefined, name);
});

test('manifest, language configuration and snippets are wired together', () => {
  const root = path.resolve(__dirname, '../..');
  const manifest = require('../../package.json');
  assert.equal(manifest.contributes.languages[0].id, 'dotblaze-blade');
  for (const file of [manifest.main, manifest.contributes.languages[0].configuration, manifest.contributes.grammars[0].path, manifest.contributes.snippets[0].path])
    assert.ok(fs.existsSync(path.join(root, file)), file);
  const snippets = require('../../snippets/blade.json');
  assert.ok(Object.values(snippets).some(s => s.prefix === 'db-foreach'));
  const config = require('../../blade.configuration.json');
  assert.ok(new RegExp(config.folding.markers.start).test('@foreach (var item in Model.Items)'));
  assert.ok(new RegExp(config.folding.markers.end).test('@endforeach'));
  assert.ok(!new RegExp(config.folding.markers.start).test('@@if (true)'));
  assert.equal(manifest.contributes.configurationDefaults['emmet.includeLanguages']['dotblaze-blade'], 'html');
  assert.equal(manifest.contributes.configurationDefaults['tailwindCSS.includeLanguages']['dotblaze-blade'], 'html');
});
