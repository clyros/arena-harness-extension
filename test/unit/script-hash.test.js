'use strict';

// A tab keeps the content script it loaded with, and reloading the extension does not touch open tabs. Comparing a
// hash of the file on disk with the one the tab loaded is how a stale tab finds out; it needs to be stable for the
// same text and different for a changed one, and nothing more.
const test = require('node:test');
const assert = require('node:assert/strict');

const { hash } = require('../../extension/lib/script-hash.js');

test('the same text hashes the same, a changed text does not', () => {
  assert.equal(hash('abc'), hash('abc'));
  assert.notEqual(hash('abc'), hash('abd'));
  assert.match(hash('abc'), /^3:[0-9a-f]+$/, 'the length is carried, so a truncation cannot collide');
});

test('a one-character change late in a long text still shows', () => {
  const a = 'x'.repeat(5000) + 'a';
  const b = 'x'.repeat(5000) + 'b';
  assert.notEqual(hash(a), hash(b));
});

test('empty and missing values answer a string, not a throw', () => {
  assert.equal(typeof hash(''), 'string');
  assert.equal(typeof hash(null), 'string');
  assert.equal(typeof hash(undefined), 'string');
});
