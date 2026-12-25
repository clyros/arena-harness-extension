'use strict';

// The sender retries a result after fifteen seconds without an acknowledgement, and the hook only acknowledged when it
// read the marker out of the outgoing request — which never happens on Arena's agent surface. So every result was sent
// twice, the second one arriving while the model had already moved on: the late duplicates.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('a press without confirmation stays uncertain',()=>{assert.ok(!HOOK.includes('if (accepted) {'));assert.ok(HOOK.includes('delivered:consumedKeys.has(entry.key)'));assert.ok(HOOK.includes('return { uncertain: true, interrupted: true };'));});

test('the acknowledgement is what stops the retry', () => {
  assert.match(CONTENT, /case 'result-delivered':\s*rememberDurableDelivery\(message\)/);
  assert.match(CONTENT, /const ACK_TIMEOUT_MS = 15000;/, 'and fifteen seconds is how long it waits');
});

test('a result the hook has taken is not typed a second time by the retry', () => {
  // The sender retries after fifteen seconds; a send may take forty. Any send that was merely slow was therefore typed
  // a second time while the first was still running. The hook claims the entry the moment it starts on it, and every
  // branch that does not deliver still reports its own outcome.
  const pick = HOOK.indexOf('const [entry] = resultQueue.splice(index, 1);');
  assert.notEqual(pick, -1, 'the entry is taken off the queue');
  const body = HOOK.slice(pick, pick + 2600);
  assert.match(body, /for \(const id of entry\.ids \|\| \[\]\) post\(\{ type: 'result-taken', id \}\)/, 'the sender is told');
  assert.ok(body.indexOf("type: 'result-taken'") < body.indexOf('const gap = lastResultAt'), 'before the send begins');
  // Not `result-delivered`: nothing has been delivered yet, and a card that says so cannot report the failure the
  // branches below exist for.
  assert.doesNotMatch(body, /type: 'result-delivered'/, 'and it is not called a delivery');
  assert.match(CONTENT, /case 'result-taken':[\s\S]{0,700}clearTimeout\(pendingAcks\.get\(message\.id\)\)/);
});
