'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { regionAt, completions } = require('../blade/embedded');

test('JavaScript and CSS completion stays inside pure embedded regions', () => {
  for (const [text, marker, expected] of [
    ['<script>const user = { name: "Ada" }; user.</script>', 'user.', 'name'],
    ['<style>.card { col }</style>', 'col', 'color']
  ]) {
    const offset = text.lastIndexOf(marker) + marker.length;
    const region = regionAt(text, offset);
    assert.ok(region);
    const item = completions(region).find(item => item.label === expected);
    assert.ok(item, expected);
    assert.ok(item.start >= 0 && item.end <= region.source.length);
    assert.equal(text.slice(region.start, region.end), region.source);
  }
});

test('mixed regions, comments, external scripts and JSON are not JavaScript completion contexts', () => {
  for (const text of [
    '<script>const name = {{ Model.Name }}; name.</script>',
    '<!-- <script>user.</script> -->',
    '<script type="application/json">{"name":1}</script>',
    '<script src="app.js">user.</script>',
    '@verbatim<script>user.</script>@endverbatim'
  ]) assert.equal(regionAt(text, text.indexOf('</script>')), undefined, text);
});
