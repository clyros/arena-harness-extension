'use strict';

// The result marker is synthetic text the sender types into the composer before pressing send. On a textarea it was
// already invisible; on a contenteditable composer — Arena's and Claude's — nothing matched, so it stayed on screen for
// seconds while the submit was in flight and read as a stuck message.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CSS = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page.css'), 'utf8');

test('the result marker is hidden on both kinds of composer', () => {
  assert.match(CSS, /textarea\[data-dsx-sending\],\s*\n\[contenteditable="true"\]\[data-dsx-sending\] \{/);
  const rule = CSS.slice(CSS.indexOf('[contenteditable="true"][data-dsx-sending]'));
  assert.match(rule.slice(0, 200), /color: transparent !important;/, 'the text is not drawn');
  assert.match(rule.slice(0, 200), /caret-color: transparent !important;/, 'and no caret sits in it');
});
