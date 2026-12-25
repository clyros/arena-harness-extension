'use strict';

// The reminder to carry on was gated on the list having been written *this turn*. On a long job the model writes the
// list once and then works through it, so every later turn — the ones that actually stall — had no reminder at all.
// Seen live: "Let me grep for global markers… Go." with no tag, nothing running, and the chat idle for two minutes.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('a list written recently owns the reminder, not only one written this turn', () => {
  assert.match(CONTENT, /let todoTouchedAt = 0;/, 'when it was written is remembered');
  assert.match(CONTENT, /const TODO_RECENT_MS = 15 \* 60 \* 1000;/);
  assert.match(CONTENT, /const listRecent = Date\.now\(\) - todoTouchedAt < TODO_RECENT_MS;/);
  assert.match(CONTENT, /if \(!todoTouchedThisTurn && !listStale && !listRecent\) return false;/, 'and the gate accepts it');
});

test('the policy is told the same thing, or it says no anyway', () => {
  assert.match(CONTENT, /listTouched: todoTouchedThisTurn \|\| listRecent,/, 'recovery.allowNudge checks it too');
  assert.match(CONTENT, /todoTouchedAt = Date\.now\(\);/, 'the time is set where the flag is');
});
