'use strict';

// Every question the content script asks the host has to survive the background script, which is a switch on the
// message type with a `default: break`. A type that is not listed there is dropped without a word, and the caller
// waits out its timeout — `/skills` answered "The shell host did not answer" while the pill said "Host connected",
// measured live 2026-12-01. This test reads both files so a new question cannot be added without its forward.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const CONTENT = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
const BACKGROUND = fs.readFileSync(path.join(EXTENSION, 'background.js'), 'utf8');

test('every askHost type is forwarded by the background script', () => {
  const asked = [...CONTENT.matchAll(/askHost\(\s*'([a-z0-9-]+)'/g)].map((match) => match[1]);
  assert.ok(asked.length >= 3, 'the questions are still being asked');
  for (const type of asked) {
    assert.ok(
      BACKGROUND.includes(`case '${type}':`),
      `background.js has no case for '${type}': the message would be dropped and the caller would time out`,
    );
  }
});

test('a host that is not connected answers the question instead of dropping it', () => {
  // The other half of the same failure: a dropped message and a missing host look identical to the caller, both
  // ending in a timeout. Every forwarded type must answer with an error when there is no port.
  const block = BACKGROUND.slice(BACKGROUND.indexOf("case 'undo':"));
  assert.ok(
    block.slice(0, 900).includes('port.postMessage({ type: message.type, id: message.id, error:'),
    'the no-host path replies',
  );
});
