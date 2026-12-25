'use strict';

// Everything the page world posts has to be handled in the switch for page messages — not the one for the host, which
// is a different channel and a different function. The two look alike, and putting a case in the wrong one is silent:
// the message arrives nowhere, the case never runs, and whatever reads the state it should have set never sees it.
// Measured 2026-12-01: `/skills` reported "Not sent yet" for ever because its report sat in the host switch.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const CONTENT = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
const HOOK = fs.readFileSync(path.join(EXTENSION, 'page-hook.js'), 'utf8');

// The page messages are handled in the window message listener; the host messages in the port listener, which is a
// different function earlier in the file. That boundary is what this test is about.
const PAGE_SWITCH = CONTENT.indexOf("window.addEventListener('message', (event) => {");

test('every message the page posts is handled in the page switch', () => {
  assert.ok(PAGE_SWITCH > 0, 'the page switch is still there');
  const posted = [...HOOK.matchAll(/post\(\{[ ]*type:[ ]*'([a-z0-9-]+)'/g)].map((match) => match[1]);
  const types = [...new Set(posted)];
  assert.ok(types.length >= 10, 'the page still reports a good number of things');
  // Posted by the page and read by nobody: the delivery stages a result goes through are not shown anywhere. It is
  // listed here rather than silently skipped, so the list stays short and each entry is a known gap.
  const NOT_READ = new Set(['delivery-status']);
  for (const type of types) {
    if (NOT_READ.has(type)) continue;
    const at = CONTENT.lastIndexOf(`case '${type}':`);
    assert.ok(at > 0, `content.js has no case for '${type}', which the page posts`);
    assert.ok(at > PAGE_SWITCH, `'${type}' is handled before the page switch: it would never run`);
  }
});
