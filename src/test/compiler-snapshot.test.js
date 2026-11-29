'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

test('bundled compiler matches its framework provenance', () => {
  const root = path.resolve(__dirname, '../..');
  const provenance = require('../../server/Compiler/provenance.json');
  const source = fs.readFileSync(path.join(root, 'server/Compiler/BladeCompiler.cs'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(source).digest('hex'), provenance.normalizedSha256);
  const framework = path.resolve(root, '../framework', provenance.source);
  if (fs.existsSync(framework)) assert.equal(source, fs.readFileSync(framework, 'utf8').replace(/\r\n/g, '\n'), 'update compiler snapshot and provenance after framework changes');
});
